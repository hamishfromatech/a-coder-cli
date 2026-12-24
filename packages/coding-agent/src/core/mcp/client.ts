import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { CallToolResult, ListToolsResult, ReadResourceResult } from "@modelcontextprotocol/sdk/types.js";
import { ListRootsRequestSchema, ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { getMcpLogsDir, VERSION } from "../../config.ts";
import { FileOAuthProvider } from "./oauth.ts";
import type { McpServerConfig } from "./types.ts";

/**
 * Defensive cap on listTools() pagination so a misbehaving server cannot keep
 * us looping on cursors forever. Mirrors the SDK v2 default (listMaxPages).
 */
const MAX_LIST_PAGES = 64;

/** Connect timeout for the handshake (initialize request). SDK default timeout only covers requests. */
const DEFAULT_CONNECT_TIMEOUT_MS = 30_000;

function getMcpConnectTimeoutMs(): number {
	const raw = process.env.A_CODER_CLI_MCP_CONNECT_TIMEOUT ?? process.env.MCP_CONNECT_TIMEOUT;
	const parsed = Number.parseInt(raw ?? "", 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_CONNECT_TIMEOUT_MS;
}

/** Cap on the raw server stderr tail appended to connect-failure errors. */
const STDERR_TAIL_BYTES = 64 * 1024;

interface TransportBundle {
	transport: Transport;
	/** Returns the last chunk of raw server stderr (stdio only) for error reporting. */
	getStderrTail?: () => string;
}

export interface McpDiscoveredTool {
	serverName: string;
	name: string;
	description?: string;
	inputSchema: Record<string, unknown>;
	/** MCP `outputSchema`: JSON Schema of `structuredContent` in the tool's results. */
	outputSchema?: Record<string, unknown>;
	/** MCP tool annotations (hints from the server, not verified). */
	annotations?: {
		title?: string;
		readOnlyHint?: boolean;
		destructiveHint?: boolean;
		idempotentHint?: boolean;
		openWorldHint?: boolean;
	};
}

export interface McpResourceInfo {
	serverName: string;
	uri: string;
	name?: string;
	description?: string;
	mimeType?: string;
}

export interface McpProgress {
	progress: number;
	total?: number;
	message?: string;
}

export interface McpCallToolOptions {
	/**
	 * Abort signal from the calling tool execution. Aborting cancels the
	 * in-flight MCP request instead of letting it run to the timeout.
	 */
	signal?: AbortSignal;
	/** Request timeout in ms. Defaults to the SDK's 60s request timeout. */
	timeoutMs?: number;
	/**
	 * Opt into MCP `notifications/progress` for this call. The SDK attaches a
	 * progress token only when this callback is present.
	 */
	onProgress?: (progress: McpProgress) => void;
}

export interface McpClientOptions {
	/** Test seam: inject a pre-configured Client instead of creating one. */
	client?: Client;
	/** Test seam: use this transport instead of building one from the config. */
	transport?: Transport;
	/**
	 * Workspace roots reported to the server via the MCP `roots` capability
	 * (the server may request them with `roots/list`). Roots-aware servers
	 * (e.g. chrome-devtools-mcp) confine their file writes to these directories.
	 * Defaults to the process working directory.
	 */
	workspaceRoots?: string[];
}

export class McpClient {
	private client: Client;
	private transport?: Transport;
	private readonly transportOverride?: Transport;
	/** Directories reported to roots-aware servers via the `roots` capability. */
	private readonly workspaceRoots: string[];
	readonly serverName: string;
	private _connected = false;
	readonly config: McpServerConfig;
	/**
	 * In-flight connect() promise, shared by all concurrent callers so the eager
	 * background connect and a first tool call never race two handshakes on the
	 * same Client. Reset on failure so the next call retries.
	 */
	private connectPromise?: Promise<void>;
	/** Set while a deliberate close() is in flight so onclose is not reported as an unexpected disconnect. */
	private closing = false;
	/** Last transport-level error seen (e.g. stdio process crash detail), surfaced via onDisconnected. */
	private lastTransportError?: Error;

	/**
	 * Invoked when the connection drops unexpectedly (server process exit,
	 * transport failure). Never called for a deliberate close().
	 */
	onDisconnected?: (error?: Error) => void;
	/** Invoked when the server sends `notifications/tools/list_changed`. */
	onToolsChanged?: () => void;

	constructor(config: McpServerConfig, options: McpClientOptions = {}) {
		this.serverName = config.name;
		this.config = config;
		this.transportOverride = options.transport;
		this.workspaceRoots = options.workspaceRoots ?? [process.cwd()];
		this.client =
			options.client ??
			new Client(
				{ name: `a-coder-cli-mcp-${config.name}`, version: VERSION },
				// Advertise the roots capability so servers can learn the session's
				// workspace directory. Roots-aware servers (chrome-devtools-mcp) use
				// it to scope their file-writing tools to the project instead of
				// falling back to the OS temp directory.
				{ capabilities: { roots: { listChanged: false } } },
			);
		this.client.onerror = (error) => {
			this.lastTransportError = error;
		};
		this.client.onclose = () => {
			this._connected = false;
			this.connectPromise = undefined;
			if (!this.closing) this.onDisconnected?.(this.lastTransportError);
		};
		this.client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
			this.onToolsChanged?.();
		});
		// Answer roots/list from the session's workspace directories. Registered
		// defensively: an injected test client may lack the roots capability, and
		// the SDK's capability assertion would throw on registration.
		try {
			this.client.setRequestHandler(ListRootsRequestSchema, () => ({
				roots: this.workspaceRoots.map((root) => ({
					uri: pathToFileURL(root).href,
					name: root.split("/").filter(Boolean).pop() ?? root,
				})),
			}));
		} catch {
			// Injected client without the roots capability — nothing to answer.
		}
	}

	/** True while the transport is up. Flips to false via onclose when the server or transport dies. */
	get connected(): boolean {
		return this._connected;
	}

	/**
	 * Connect, or resolve immediately when already connected. Concurrent callers
	 * share the same in-flight handshake. Each attempt uses a fresh transport
	 * (a started transport cannot be restarted); on failure the transport is
	 * closed so a stdio spawn is not leaked.
	 */
	async connect(config: McpServerConfig = this.config): Promise<void> {
		if (this._connected) return;
		if (!this.connectPromise) {
			this.closing = false;
			this.lastTransportError = undefined;
			const bundle = this.transportOverride ? { transport: this.transportOverride } : createTransport(config);
			const transport = bundle.transport;
			this.transport = transport;
			this.connectPromise = (async () => {
				let timer: ReturnType<typeof setTimeout> | undefined;
				try {
					// Bound the handshake with a hard timeout: the SDK's request
					// timeout only covers post-handshake requests, so a hung server
					// process would otherwise block connect() indefinitely (first
					// tool call, background discovery).
					await new Promise<void>((resolve, reject) => {
						const timeoutMs = getMcpConnectTimeoutMs();
						timer = setTimeout(() => {
							reject(new Error(`connection timed out after ${timeoutMs}ms`));
						}, timeoutMs);
						timer.unref?.();
						this.client.connect(transport).then(resolve, reject);
					});
				} catch (err) {
					this.connectPromise = undefined;
					void transport.close().catch(() => {});
					const tail = bundle.getStderrTail?.().trim() ?? "";
					const message = err instanceof Error ? err.message : String(err);
					throw tail ? new Error(`${message} (stderr: ${tail})`) : err;
				} finally {
					clearTimeout(timer);
				}
				this._connected = true;
			})();
		}
		return this.connectPromise;
	}

	/**
	 * List all tools, following pagination cursors. The v1 SDK returns a single
	 * page per request; servers with many tools (e.g. 1000+ tool aggregators)
	 * would otherwise be silently truncated.
	 */
	async listTools(): Promise<McpDiscoveredTool[]> {
		if (!this._connected) throw new Error(`MCP server ${this.serverName} is not connected`);
		const tools: McpDiscoveredTool[] = [];
		let cursor: string | undefined;
		for (let page = 0; page < MAX_LIST_PAGES; page++) {
			const result: ListToolsResult = await this.client.listTools(cursor ? { cursor } : undefined);
			for (const tool of result.tools) {
				tools.push({
					serverName: this.serverName,
					name: tool.name,
					description: tool.description,
					inputSchema: tool.inputSchema as Record<string, unknown>,
					...(tool.outputSchema ? { outputSchema: tool.outputSchema as Record<string, unknown> } : {}),
					...(tool.annotations ? { annotations: { ...tool.annotations } } : {}),
				});
			}
			cursor = result.nextCursor;
			if (!cursor) return tools;
		}
		return tools;
	}

	async callTool(
		name: string,
		args: Record<string, unknown>,
		options: McpCallToolOptions = {},
	): Promise<CallToolResult> {
		if (!this._connected) throw new Error(`MCP server ${this.serverName} is not connected`);
		// The SDK's declared return type unions the legacy CompatibilityCallToolResult
		// (protocol 2024-10-07 servers, shape { toolResult }), but modern servers
		// always return CallToolResult. Cast so callers can rely on content/isError.
		return (await this.client.callTool({ name, arguments: args }, undefined, {
			signal: options.signal,
			timeout: options.timeoutMs,
			...(options.onProgress
				? {
						onprogress: (progress) =>
							options.onProgress?.({
								progress: progress.progress,
								total: progress.total,
								message: progress.message,
							}),
					}
				: {}),
		})) as CallToolResult;
	}

	/**
	 * List the server's resources. Servers that do not declare the resources
	 * capability reject the call (surfaced by the caller per-server).
	 */
	async listResources(options: McpCallToolOptions = {}): Promise<McpResourceInfo[]> {
		if (!this._connected) throw new Error(`MCP server ${this.serverName} is not connected`);
		const resources: McpResourceInfo[] = [];
		let cursor: string | undefined;
		for (let page = 0; page < MAX_LIST_PAGES; page++) {
			const result = await this.client.listResources(cursor ? { cursor } : undefined, {
				signal: options.signal,
				timeout: options.timeoutMs,
			});
			for (const resource of result.resources) {
				resources.push({
					serverName: this.serverName,
					uri: resource.uri,
					name: resource.name,
					description: resource.description,
					mimeType: resource.mimeType,
				});
			}
			cursor = result.nextCursor;
			if (!cursor) return resources;
		}
		return resources;
	}

	/**
	 * Read one resource by URI. Text contents are returned inline; binary blobs
	 * keep their base64 payload — the caller decides how to present them.
	 */
	async readResource(uri: string, options: McpCallToolOptions = {}): Promise<ReadResourceResult> {
		if (!this._connected) throw new Error(`MCP server ${this.serverName} is not connected`);
		return (await this.client.readResource(
			{ uri },
			{
				signal: options.signal,
				timeout: options.timeoutMs,
			},
		)) as ReadResourceResult;
	}

	/**
	 * Close the connection. For Streamable HTTP the server-side session is
	 * terminated first so the server does not leak session state.
	 */
	async close(): Promise<void> {
		this.closing = true;
		try {
			if (this.transport instanceof StreamableHTTPClientTransport) {
				await this.transport.terminateSession().catch(() => {});
			}
			await this.client.close();
		} finally {
			this._connected = false;
			this.connectPromise = undefined;
		}
	}
}

function oauthProviderFor(config: McpServerConfig): FileOAuthProvider | undefined {
	if (!config.oauth || config.transport === "stdio") return undefined;
	return new FileOAuthProvider({ server: config, interactive: false });
}

function createTransport(config: McpServerConfig): TransportBundle {
	const headers = resolveHeaderPlaceholders(config.headers);
	switch (config.transport) {
		case "stdio": {
			const env = resolveEnvPlaceholders(config.env);
			const suppress = config.suppressStderrPatterns?.filter((p) => p.length > 0);
			// Pipe (instead of inherit) so we also keep a raw stderr tail for
			// connect-failure error messages; matching lines and live forwarding
			// behavior are preserved via pipeStderr below.
			const transport = new StdioClientTransport({
				command: config.commandOrUrl,
				args: config.args,
				...(config.cwd ? { cwd: config.cwd } : {}),
				// Merge the parent environment (PATH and friends) under per-server
				// overrides: the SDK default env allowlist breaks npx-based servers
				// when any per-server env is set, since values passed here REPLACE
				// the default environment entirely.
				env: { ...(process.env as Record<string, string>), ...(env ?? {}) },
				stderr: "pipe",
			});
			const getStderrTail = pipeStderr(transport, suppress ?? [], config.name, config.forwardStderr === true);
			return { transport, getStderrTail };
		}
		case "sse": {
			const url = new URL(config.commandOrUrl);
			return {
				transport: new SSEClientTransport(url, {
					authProvider: oauthProviderFor(config),
					requestInit: { headers },
					// The SSE event stream is a separate long-lived GET; without a
					// fetch override only the POSTs carry custom headers (e.g. auth),
					// so authenticated servers fail on the GET stream.
					eventSourceInit: {
						fetch: (url, init) =>
							fetch(url, {
								...init,
								headers: { ...(init?.headers ?? {}), ...(headers ?? {}) },
							}),
					},
				}),
			};
		}
		case "http": {
			const url = new URL(config.commandOrUrl);
			return {
				transport: new StreamableHTTPClientTransport(url, {
					authProvider: oauthProviderFor(config),
					requestInit: { headers },
				}),
			};
		}
		default:
			throw new Error(`Unsupported MCP transport: ${(config as McpServerConfig).transport}`);
	}
}

/**
 * Expand `${ENV_VAR}` placeholders in stdio environment values against the
 * parent environment. A missing variable drops the key (the server then sees
 * its own default or reports a clear missing-credential error) instead of
 * receiving the literal placeholder. Non-placeholder values pass through so
 * ordinary per-server environment entries keep working.
 */
export function resolveEnvPlaceholders(env: Record<string, string> | undefined): Record<string, string> | undefined {
	if (!env) return undefined;
	const resolved: Record<string, string> = {};
	for (const [name, value] of Object.entries(env)) {
		const match = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(value);
		if (match) {
			const envValue = process.env[match[1]];
			if (envValue !== undefined) resolved[name] = envValue;
		} else {
			resolved[name] = value;
		}
	}
	return Object.keys(resolved).length > 0 ? resolved : undefined;
}

/**
 * Expand `${ENV_VAR}` placeholders in header values against the parent
 * environment. Letting a server config write the placeholder in the first
 * place keeps the secret out of the settings file; the placeholder is the
 * only expanded form (literal `$NAME` or unresolvable names are dropped so
 * no half-substituted string is ever sent on the wire) — the seeded Composio
 * server uses this for `x-consumer-api-key: ${COMPOSIO_API_KEY}`.
 */
export function resolveHeaderPlaceholders(
	headers: Record<string, string> | undefined,
): Record<string, string> | undefined {
	if (!headers) return undefined;
	const resolved: Record<string, string> = {};
	for (const [name, value] of Object.entries(headers)) {
		const match = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(value);
		if (match) {
			const envValue = process.env[match[1]];
			if (!envValue) continue; // Not configured in this environment.
			resolved[name] = envValue;
		} else {
			resolved[name] = value;
		}
	}
	return Object.keys(resolved).length > 0 ? resolved : undefined;
}

/**
 * Capture a stdio MCP server's stderr without writing it to the terminal by
 * default. Lines are appended to a per-server log under the agent directory;
 * matching `suppressPatterns` are dropped from that log, and `forwardStderr`
 * opts into also writing matching lines to the parent process. A bounded raw
 * tail (including suppressed lines) is kept so connect() can append a crashed
 * server's last words to its error. Returns the tail getter.
 */
function pipeStderr(
	transport: StdioClientTransport,
	suppressPatterns: string[],
	serverName: string,
	forward: boolean,
): () => string {
	const stderr = transport.stderr;
	if (!stderr) return () => "";
	const regexes = suppressPatterns.map((p) => new RegExp(p));
	const logDir = getMcpLogsDir();
	const logPath = join(logDir, `${serverName.replace(/[^a-zA-Z0-9._-]+/g, "_") || "server"}.log`);
	let logDirReady = false;
	let pending = "";
	let rawTail = "";
	const forEachLine = (line: string): void => {
		if (regexes.some((r) => r.test(line))) return;
		try {
			if (!logDirReady) {
				mkdirSync(logDir, { recursive: true });
				logDirReady = true;
			}
			appendFileSync(logPath, `${line}\n`);
		} catch {
			// Logging must never take down a server connection.
		}
		if (forward) process.stderr.write(`${line}\n`);
	};
	stderr.on("data", (chunk: Buffer) => {
		rawTail = (rawTail + chunk.toString()).slice(-STDERR_TAIL_BYTES);
		const text = pending + chunk.toString();
		const lines = text.split(/\r?\n/);
		pending = lines.pop() ?? "";
		for (const line of lines) {
			forEachLine(line);
		}
	});
	stderr.on("end", () => {
		if (pending) forEachLine(pending);
	});
	return () => rawTail;
}
