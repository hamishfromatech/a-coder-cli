/**
 * MCP tools for the session-scoped Durable harness: a durable session installs an MCP server's tools into the same
 * registry as the coding tools, so a long-lived conversation sees them beside `read`/`write`/`edit`/`bash`.
 *
 * The coding agent's own MCP support (`../mcp/inline-extension.ts`) registers pi-agent-core tools; the durable harness
 * needs `ToolRegistration`s whose `execute()` returns a durable result instead. Only the client is shared: the same
 * `McpClient` (stdio/http/sse transports, timeouts, OAuth) backs both, wrapped in a {@link DurableMcpToolSource} so a
 * test can stand in for the connection without a subprocess or a socket.
 *
 * Discovery runs once, when the session opens: a durable conversation resolves its extensions per request, but its
 * transcript is replayed on recovery, so a tool list that changed mid-conversation would make a resumed run diverge. A
 * server that cannot be reached is reported and contributes no tools; one broken server never keeps a session from
 * opening.
 */

import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import type { Registry, ToolExecutionResult, ToolRegistration } from "@earendil-works/pi-durable";
import type { CallToolResult, ContentBlock } from "@modelcontextprotocol/sdk/types.js";
import { McpClient, type McpDiscoveredTool } from "../mcp/client.ts";
import { jsonSchemaToTypeBox } from "../mcp/schema.ts";
import type { McpServerConfig } from "../mcp/types.ts";

/** Fault report sink, shared with `DurableSessionOptions.onReport`. */
export type DurableMcpReport = (report: { readonly kind: string; readonly error: unknown }) => void;

/**
 * Where a durable MCP tool's calls go: one discovery when the session opens, then one call per tool invocation. The
 * default implementation is a live `McpClient`; tests supply a source bound to a fake server.
 */
export interface DurableMcpToolSource {
	/** The server's tools, discovered once when the session opens. */
	listTools(): Promise<readonly McpDiscoveredTool[]>;
	/** Call one of the server's tools. A failed MCP result resolves with `isError`, it does not throw. */
	callTool(
		name: string,
		args: Record<string, unknown>,
		options: { readonly timeoutMs?: number },
	): Promise<CallToolResult>;
	/** Close the connection, if the source holds one. Called when the session closes; idempotent. */
	close?(): Promise<void>;
}

/**
 * Test seam: build the tool source for one server config. Defaults to a live `McpClient`, which connects on demand —
 * so a session that never calls a tool never spawns a server process.
 */
export type DurableMcpToolSourceFactory = (server: McpServerConfig) => DurableMcpToolSource;

export interface DurableMcpOptions {
	/** How a server's tools are discovered and called; defaults to `new McpClient(server)`. */
	readonly createSource?: DurableMcpToolSourceFactory;
	/** Workspace roots reported to roots-aware servers; defaults to the process working directory. */
	readonly workspaceRoots?: readonly string[];
	/** Fault sink for a server that fails to connect or list its tools; defaults to the process log. */
	readonly onReport?: DurableMcpReport;
}

export interface DurableMcpInstallation {
	/** Names of the tools installed into the registry, in install order. */
	readonly toolNames: readonly string[];
	/** Close the servers' connections. Owned by the session alongside the harness. */
	close(): Promise<void>;
}

/** Restrict a name segment to characters provider tool-name validators accept. */
function sanitizeNamePart(part: string): string {
	const sanitized = part.replace(/[^a-zA-Z0-9_-]/g, "_");
	return sanitized.length > 0 ? sanitized : "tool";
}

/**
 * Durable tool name for a discovered MCP tool, e.g. `mcp__chrome-devtools__navigate_page` — the same shape the coding
 * agent's first-class MCP tools use, so a prompt written for one works with the other. Anthropic caps tool names at 128
 * characters; a longer composite name is cut.
 */
export function durableMcpToolName(serverName: string, toolName: string): string {
	const name = `mcp__${sanitizeNamePart(serverName)}__${sanitizeNamePart(toolName)}`;
	return name.length > 128 ? name.slice(0, 128) : name;
}

/** Codemode namespace of a server's tools: `mcp__<server>`, whose tools are all named `<namespace>__<tool>`. */
function mcpServerNamespace(server: McpServerConfig): { name: string; description: string } {
	return {
		name: `mcp__${sanitizeNamePart(server.name)}`,
		description: server.description ?? `MCP server "${server.name}".`,
	};
}

function placeholderBlock(block: ContentBlock): string | undefined {
	switch (block.type) {
		case "audio":
			return `[audio: ${block.mimeType}]`;
		case "resource_link":
			return `[resource: ${block.name}] ${block.uri}`;
		case "resource":
			return `[resource: ${block.resource.mimeType ?? "unknown type"}] ${block.resource.uri}`;
		default:
			return undefined;
	}
}

/**
 * Model-facing blocks for an MCP result: text as text and images as images (a vision model sees them), everything else
 * as a one-line placeholder. A result with no blocks but structured content falls back to that content as JSON.
 */
function resultOutput(result: CallToolResult): (TextContent | ImageContent)[] {
	const output: (TextContent | ImageContent)[] = [];
	for (const block of result.content ?? []) {
		if (block.type === "text") {
			if (block.text !== "") output.push({ type: "text", text: block.text });
			continue;
		}
		if (block.type === "image") {
			output.push({ type: "image", data: block.data, mimeType: block.mimeType });
			continue;
		}
		if (block.type === "resource" && "text" in block.resource) {
			output.push({ type: "text", text: block.resource.text });
			continue;
		}
		if (block.type === "resource" && "blob" in block.resource) {
			const mimeType = block.resource.mimeType ?? "";
			if (mimeType.startsWith("image/")) {
				output.push({ type: "image", data: block.resource.blob, mimeType });
				continue;
			}
		}
		const placeholder = placeholderBlock(block);
		if (placeholder !== undefined) output.push({ type: "text", text: placeholder });
	}
	if (output.length === 0 && result.structuredContent !== undefined) {
		output.push({ type: "text", text: JSON.stringify(result.structuredContent, null, 2) });
	}
	return output;
}

/** Run one MCP tool call as a durable tool result; failures become `isError` results, never throws. */
async function callMcpTool(
	server: McpServerConfig,
	source: DurableMcpToolSource,
	toolName: string,
	args: Record<string, unknown>,
): Promise<ToolExecutionResult> {
	const details = { server: server.name, tool: toolName };
	try {
		const result = await source.callTool(
			toolName,
			args,
			server.timeoutMs === undefined ? {} : { timeoutMs: server.timeoutMs },
		);
		// MCP tool failures resolve as normal results with `isError: true`; surface them as errors so the model sees a
		// failure instead of an envelope that looks like success.
		return result.isError === true
			? { output: resultOutput(result), isError: true, details }
			: { output: resultOutput(result), details };
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return {
			output: [{ type: "text", text: `MCP tool "${toolName}" on "${server.name}" failed: ${message}` }],
			isError: true,
			details,
		};
	}
}

/**
 * A server's discovered tools as durable registrations, each calling back through `source`. Names that collide after
 * sanitization keep the first tool: a server must not be able to fail the session by sending two of its own names.
 */
export function durableMcpTools(
	server: McpServerConfig,
	tools: readonly McpDiscoveredTool[],
	source: DurableMcpToolSource,
): ToolRegistration[] {
	const registrations: ToolRegistration[] = [];
	const names = new Set<string>();
	for (const tool of tools) {
		const name = durableMcpToolName(server.name, tool.name);
		if (names.has(name)) continue;
		names.add(name);
		registrations.push({
			name,
			description: tool.description ?? `Tool "${tool.name}" on MCP server "${server.name}".`,
			parameters: jsonSchemaToTypeBox(tool.inputSchema),
			// MCP calls reach outside the session, so an interrupted one is reported rather than replayed.
			replay: "unsafe",
			async execute(args): Promise<ToolExecutionResult> {
				return callMcpTool(server, source, tool.name, (args ?? {}) as Record<string, unknown>);
			},
		});
	}
	return registrations;
}

/** A live `McpClient` behind the source interface: connect on demand, so an idle session spawns no process. */
function createLiveSource(server: McpServerConfig, workspaceRoots: readonly string[]): DurableMcpToolSource {
	const client = new McpClient(server, { workspaceRoots: [...workspaceRoots] });
	return {
		async listTools() {
			await client.connect();
			return await client.listTools();
		},
		async callTool(name, args, options) {
			// Memoized connect: a no-op while connected, a fresh handshake after a mid-session drop.
			await client.connect();
			return await client.callTool(
				name,
				args,
				options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs },
			);
		},
		close: () => client.close(),
	};
}

/**
 * Discover the servers' tools and install them into `registry`, one extension per server (`mcp:<server>`) so the tools
 * and the server's codemode namespace line up. Discovery runs in parallel — a slow server must not hold up the others'
 * handshakes — and installation follows the config order. Disabled servers are skipped. A server that fails to connect
 * or list its tools is reported through `onReport` and adds nothing; the installation's `close()` shuts down the rest.
 */
export async function installDurableMcpTools(
	registry: Registry,
	servers: readonly McpServerConfig[],
	options: DurableMcpOptions = {},
): Promise<DurableMcpInstallation> {
	const report =
		options.onReport ??
		((fault) => {
			console.error(`[durable:${fault.kind}]`, fault.error);
		});
	const discovered = await Promise.all(
		servers
			.filter((server) => server.disabled !== true)
			.map(async (server) => {
				let source: DurableMcpToolSource | undefined;
				try {
					const roots = options.workspaceRoots ?? [process.cwd()];
					source = options.createSource?.(server) ?? createLiveSource(server, roots);
					return { server, source, tools: await source.listTools() };
				} catch (error) {
					// A server that cannot be reached contributes nothing; close it so a failed spawn is not leaked.
					await source?.close?.().catch(() => {});
					return { server, error };
				}
			}),
	);
	const live: DurableMcpToolSource[] = [];
	const toolNames: string[] = [];
	for (const entry of discovered) {
		if ("error" in entry) {
			report({ kind: "mcp", error: entry.error });
			continue;
		}
		live.push(entry.source);
		const tools = durableMcpTools(entry.server, entry.tools, entry.source);
		if (tools.length === 0) continue;
		registry.install({
			name: `mcp:${entry.server.name}`,
			namespace: mcpServerNamespace(entry.server),
			tools,
		});
		toolNames.push(...tools.map((tool) => tool.name));
	}
	return {
		toolNames,
		async close() {
			for (const source of live) await source.close?.().catch(() => {});
		},
	};
}
