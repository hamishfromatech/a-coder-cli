/**
 * Open Terminal client.
 *
 * Open Terminal is a self-hosted REST API for a sandboxed computer: commands,
 * files, browser tabs and a desktop. OpenWebUI talks to it as an OpenAPI tool
 * server; here the same endpoints back a small set of first-class agent tools
 * (`sandbox_*`), so approvals, rendering and the tool list stay native.
 *
 * The API key grants command and file access inside the sandbox. It is read from
 * `OPEN_TERMINAL_API_KEY`, else from `<agentDir>/open-terminal.json` (mode 0600);
 * it is never written to settings.json.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface OpenTerminalSettings {
	/** Turn the sandbox tools on. Requires a URL. */
	enabled?: boolean;
	/** Base URL of the server, e.g. http://127.0.0.1:8000. */
	url?: string;
	/** Working directory inside the sandbox. Blank uses the server's default. */
	workspace?: string;
}

export interface ResolvedOpenTerminalSettings {
	enabled: boolean;
	url?: string;
	workspace?: string;
	/** Where the key came from, for status surfaces. */
	apiKeySource?: "env" | "file";
}

export const OPEN_TERMINAL_KEY_FILE = "open-terminal.json";

export interface OpenTerminalFeatures {
	terminal: boolean;
	notebooks: boolean;
	system: boolean;
	git: boolean;
	events: boolean;
	agents: boolean;
	browser: boolean;
	desktop: boolean;
}

export interface OpenTerminalConfig {
	features: OpenTerminalFeatures;
}

export class OpenTerminalError extends Error {
	readonly status?: number;
	constructor(message: string, status?: number) {
		super(message);
		this.name = "OpenTerminalError";
		this.status = status;
	}
}

export interface ExecResult {
	id: string;
	command: string;
	cwd: string;
	status: "running" | "done" | "killed" | "error";
	exit_code: number | null;
	output: Array<{ type: "stdout" | "stderr" | "output" | string; data: string }>;
	next_offset: number;
	truncated: boolean;
}

export interface ProcessSummary {
	id: string;
	command: string;
	status: string;
	exit_code: number | null;
}

export interface FileEntry {
	name: string;
	type: "file" | "directory" | string;
	size: number;
	modified: number;
	writable?: boolean;
}

export interface GrepMatch {
	file: string;
	line: number;
	content: string;
	line_truncated?: boolean;
}

export interface GlobMatch {
	path: string;
	type: "file" | "directory" | string;
	size: number;
	modified: number;
}

interface RequestOptions {
	method?: "GET" | "POST" | "PUT" | "DELETE";
	query?: Record<string, string | number | boolean | undefined | null>;
	body?: unknown;
	timeoutMs?: number;
	signal?: AbortSignal;
	/** Return the raw body and content type instead of parsing JSON. */
	raw?: boolean;
}

export interface OpenTerminalClientOptions {
	baseUrl: string;
	apiKey?: string;
	/** Sent as `x-session-id`; keeps cwd and processes scoped to one A-Coder session. */
	sessionId: string;
	/** Working directory applied once with POST /files/cwd. */
	workspace?: string;
	timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
const MAX_PROCESS_WAIT_S = 300;

function joinUrl(baseUrl: string, path: string, query?: RequestOptions["query"]): string {
	const base = baseUrl.replace(/\/+$/, "");
	const url = new URL(`${base}${path}`);
	for (const [key, value] of Object.entries(query ?? {})) {
		if (value === undefined || value === null || value === "") continue;
		url.searchParams.set(key, String(value));
	}
	return url.toString();
}

/** Human-readable message from FastAPI's `{detail}` or a plain body. */
function describeError(status: number, body: string): string {
	const trimmed = body.trim();
	if (trimmed) {
		try {
			const parsed = JSON.parse(trimmed) as { detail?: unknown; error?: unknown };
			const detail = parsed.detail ?? parsed.error;
			if (typeof detail === "string" && detail.trim()) return detail.trim();
			if (detail !== undefined) return JSON.stringify(detail);
		} catch {
			// not JSON
		}
		if (trimmed.length <= 500) return trimmed;
	}
	return `HTTP ${status}`;
}

export class OpenTerminalClient {
	private readonly baseUrl: string;
	private readonly apiKey?: string;
	private readonly sessionId: string;
	private readonly workspace?: string;
	private readonly defaultTimeoutMs: number;
	private workspaceReady?: Promise<void>;

	constructor(options: OpenTerminalClientOptions) {
		this.baseUrl = options.baseUrl.trim().replace(/\/+$/, "");
		this.apiKey = options.apiKey?.trim() || undefined;
		this.sessionId = options.sessionId;
		this.workspace = options.workspace?.trim() || undefined;
		this.defaultTimeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	}

	get url(): string {
		return this.baseUrl;
	}

	private headers(extra?: Record<string, string>): Headers {
		const headers = new Headers(extra);
		headers.set("accept", "application/json");
		if (this.apiKey) headers.set("authorization", `Bearer ${this.apiKey}`);
		if (this.sessionId) headers.set("x-session-id", this.sessionId);
		return headers;
	}

	private async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
		const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
		const controller = new AbortController();
		const onAbort = (): void => controller.abort();
		if (options.signal) {
			if (options.signal.aborted) controller.abort();
			else options.signal.addEventListener("abort", onAbort, { once: true });
		}
		const timer = setTimeout(() => controller.abort(), timeoutMs);
		const headers = this.headers(options.body !== undefined ? { "content-type": "application/json" } : undefined);
		try {
			const response = await fetch(joinUrl(this.baseUrl, path, options.query), {
				method: options.method ?? (options.body !== undefined ? "POST" : "GET"),
				headers,
				body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
				signal: controller.signal,
			});
			const contentLength = Number(response.headers.get("content-length") ?? "0");
			if (contentLength > MAX_RESPONSE_BYTES) {
				throw new OpenTerminalError(
					`Open Terminal response is too large (${Math.round(contentLength / 1024 / 1024)} MB). Read a line range or a smaller file.`,
					response.status,
				);
			}
			if (options.raw) {
				const buffer = Buffer.from(await response.arrayBuffer());
				if (!response.ok)
					throw new OpenTerminalError(describeError(response.status, buffer.toString("utf-8")), response.status);
				return { data: buffer, contentType: response.headers.get("content-type") ?? "" } as T;
			}
			const text = await response.text();
			if (!response.ok) throw new OpenTerminalError(describeError(response.status, text), response.status);
			if (!text) return undefined as T;
			try {
				return JSON.parse(text) as T;
			} catch {
				return text as T;
			}
		} catch (error) {
			if (error instanceof OpenTerminalError) throw error;
			if (error instanceof Error && error.name === "AbortError") {
				throw new OpenTerminalError(`Open Terminal did not answer within ${timeoutMs} ms (${this.baseUrl}).`);
			}
			throw new OpenTerminalError(
				`Could not reach Open Terminal at ${this.baseUrl}: ${error instanceof Error ? error.message : String(error)}`,
			);
		} finally {
			clearTimeout(timer);
			options.signal?.removeEventListener("abort", onAbort);
		}
	}

	async health(): Promise<{ status: string }> {
		return this.request("/health", { timeoutMs: 5_000 });
	}

	async config(): Promise<OpenTerminalConfig> {
		// /api/config is unauthenticated and returns feature flags.
		return this.request("/api/config", { timeoutMs: 5_000 });
	}

	async cwd(): Promise<{ cwd: string; home: string; root?: string }> {
		return this.request("/files/cwd");
	}

	async setCwd(path: string): Promise<{ cwd: string }> {
		return this.request("/files/cwd", { method: "POST", body: { path } });
	}

	/** Apply the configured workspace once per client. */
	async ensureWorkspace(): Promise<void> {
		if (!this.workspace) return;
		this.workspaceReady ??= this.setCwd(this.workspace)
			.then(() => undefined)
			.catch((error) => {
				// A failed cwd must not poison later calls; try again on the next one.
				this.workspaceReady = undefined;
				throw error;
			});
		await this.workspaceReady;
	}

	async execute(options: { command: string; cwd?: string; waitSeconds?: number; tail?: number }): Promise<ExecResult> {
		await this.ensureWorkspace();
		const wait = Math.max(0, Math.min(options.waitSeconds ?? 10, MAX_PROCESS_WAIT_S));
		return this.request("/execute", {
			method: "POST",
			query: { wait, tail: options.tail },
			body: { command: options.command, ...(options.cwd ? { cwd: options.cwd } : {}) },
			timeoutMs: (wait + 15) * 1_000,
		});
	}

	async processStatus(
		id: string,
		options: { waitSeconds?: number; offset?: number; tail?: number } = {},
	): Promise<ExecResult> {
		const wait = Math.max(0, Math.min(options.waitSeconds ?? 0, MAX_PROCESS_WAIT_S));
		return this.request(`/execute/${encodeURIComponent(id)}/status`, {
			query: { wait, offset: options.offset ?? 0, tail: options.tail },
			timeoutMs: (wait + 15) * 1_000,
		});
	}

	async processInput(id: string, input: string): Promise<void> {
		await this.request(`/execute/${encodeURIComponent(id)}/input`, { method: "POST", body: { input } });
	}

	async killProcess(id: string, force = false): Promise<void> {
		await this.request(`/execute/${encodeURIComponent(id)}`, { method: "DELETE", query: { force } });
	}

	async listProcesses(): Promise<{ processes: ProcessSummary[] }> {
		return this.request("/execute");
	}

	async readFile(
		path: string,
		options: { startLine?: number; endLine?: number } = {},
	): Promise<{ kind: "text"; text: string; totalLines?: number } | { kind: "image"; data: Buffer; mimeType: string }> {
		await this.ensureWorkspace();
		const result = await this.request<{ data: Buffer; contentType: string }>("/files/read", {
			raw: true,
			query: { path, start_line: options.startLine, end_line: options.endLine },
			timeoutMs: 60_000,
		});
		if (result.contentType.startsWith("image/")) {
			return { kind: "image", data: result.data, mimeType: result.contentType.split(";")[0] ?? "image/png" };
		}
		const raw = result.data.toString("utf-8");
		// Text files come back as `{path, content, total_lines}`. Returning the JSON
		// envelope would make an edit target count matches in the path as well as the
		// body, and show the model braces instead of the file.
		try {
			const parsed = JSON.parse(raw) as { content?: unknown; total_lines?: unknown };
			if (typeof parsed.content === "string") {
				return {
					kind: "text",
					text: parsed.content,
					...(typeof parsed.total_lines === "number" ? { totalLines: parsed.total_lines } : {}),
				};
			}
		} catch {
			// Not the JSON envelope; use the body as-is.
		}
		return { kind: "text", text: raw };
	}

	async writeFile(path: string, content: string): Promise<void> {
		await this.ensureWorkspace();
		await this.request("/files/write", { method: "POST", body: { path, content } });
	}

	async listFiles(path: string): Promise<{ dir: string; writable: boolean; entries: FileEntry[] }> {
		await this.ensureWorkspace();
		return this.request("/files/list", { query: { directory: path } });
	}

	async glob(
		pattern: string,
		path: string,
		options: { exclude?: string[]; type?: "file" | "directory" | "any"; maxResults?: number } = {},
	): Promise<{ path: string; matches: GlobMatch[]; truncated: boolean }> {
		await this.ensureWorkspace();
		const query: Record<string, string | number> = {
			pattern,
			path,
			type: options.type ?? "any",
			max_results: options.maxResults ?? 100,
		};
		// Repeated params: URLSearchParams is built by hand for the exclude list.
		const base = joinUrl(this.baseUrl, "/files/glob", query);
		const excluded = (options.exclude ?? []).map((value) => `&exclude=${encodeURIComponent(value)}`).join("");
		return this.requestUrl(`${base}${excluded}`, { timeoutMs: 30_000 });
	}

	async grep(
		queryText: string,
		path: string,
		options: {
			regex?: boolean;
			caseInsensitive?: boolean;
			include?: string[];
			matchPerLine?: boolean;
			maxResults?: number;
		} = {},
	): Promise<{ path: string; matches: GrepMatch[]; truncated: boolean }> {
		await this.ensureWorkspace();
		const query: Record<string, string | number | boolean> = {
			query: queryText,
			path,
			regex: options.regex ?? true,
			case_insensitive: options.caseInsensitive ?? false,
			match_per_line: options.matchPerLine ?? true,
			max_results: options.maxResults ?? 100,
		};
		const base = joinUrl(this.baseUrl, "/files/grep", query);
		const include = (options.include ?? []).map((value) => `&include=${encodeURIComponent(value)}`).join("");
		return this.requestUrl(`${base}${include}`, { timeoutMs: 60_000 });
	}

	async searchFiles(
		queryText: string,
		path: string,
		options: { limit?: number; type?: "file" | "directory" | "any"; showHidden?: boolean } = {},
	): Promise<unknown> {
		await this.ensureWorkspace();
		return this.request("/files/search", {
			query: {
				query: queryText,
				path,
				limit: options.limit ?? 20,
				type: options.type ?? "any",
				show_hidden: options.showHidden ?? false,
			},
		});
	}

	async matchFiles(
		queryText: string,
		path: string,
		options: { limit?: number; showHidden?: boolean } = {},
	): Promise<unknown> {
		await this.ensureWorkspace();
		return this.request("/files/matches", {
			query: { query: queryText, path, limit: options.limit ?? 20, show_hidden: options.showHidden ?? false },
		});
	}

	async browserTabs(): Promise<unknown> {
		return this.request("/browser/tabs");
	}

	async browserSnapshot(sessionId?: string): Promise<unknown> {
		return this.request("/browser/snapshot", { query: { session_id: sessionId } });
	}

	async browserScreenshot(sessionId?: string): Promise<Buffer> {
		const result = await this.request<{ data: Buffer }>("/browser/screenshot", {
			raw: true,
			query: { session_id: sessionId },
			timeoutMs: 60_000,
		});
		return result.data;
	}

	async browserAction(actions: Array<Record<string, unknown>>, sessionId?: string): Promise<unknown> {
		return this.request("/browser/action", {
			method: "POST",
			body: { actions, ...(sessionId ? { session_id: sessionId } : {}) },
			timeoutMs: 120_000,
		});
	}

	async desktopScreenshot(): Promise<Buffer> {
		const result = await this.request<{ data: Buffer }>("/desktop/screenshot", { raw: true, timeoutMs: 60_000 });
		return result.data;
	}

	async desktopAction(actions: Array<Record<string, unknown>>): Promise<Buffer> {
		const result = await this.request<{ data: Buffer }>("/desktop/action", {
			method: "POST",
			body: { actions },
			raw: true,
			timeoutMs: 120_000,
		});
		return result.data;
	}

	/** GET a fully built URL (for endpoints with repeated query parameters). */
	private async requestUrl<T>(url: string, options: { timeoutMs?: number } = {}): Promise<T> {
		const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), timeoutMs);
		try {
			const response = await fetch(url, { headers: this.headers(), signal: controller.signal });
			const text = await response.text();
			if (!response.ok) throw new OpenTerminalError(describeError(response.status, text), response.status);
			return text ? (JSON.parse(text) as T) : (undefined as T);
		} catch (error) {
			if (error instanceof OpenTerminalError) throw error;
			throw new OpenTerminalError(
				`Could not reach Open Terminal at ${this.baseUrl}: ${error instanceof Error ? error.message : String(error)}`,
			);
		} finally {
			clearTimeout(timer);
		}
	}
}

// ============================================================================
// Credentials
// ============================================================================

export function readOpenTerminalApiKey(agentDir: string): { apiKey?: string; source?: "env" | "file" } {
	const fromEnv = process.env.OPEN_TERMINAL_API_KEY?.trim();
	if (fromEnv) return { apiKey: fromEnv, source: "env" };
	const file = join(agentDir, OPEN_TERMINAL_KEY_FILE);
	if (!existsSync(file)) return {};
	try {
		const parsed = JSON.parse(readFileSync(file, "utf-8")) as { apiKey?: unknown };
		const apiKey = typeof parsed.apiKey === "string" ? parsed.apiKey.trim() : "";
		return apiKey ? { apiKey, source: "file" } : {};
	} catch {
		return {};
	}
}

/** Write the API key with owner-only permissions; `null` removes it. */
export function writeOpenTerminalApiKey(agentDir: string, apiKey: string | null): void {
	const file = join(agentDir, OPEN_TERMINAL_KEY_FILE);
	if (apiKey === null || !apiKey.trim()) {
		try {
			writeFileSync(file, JSON.stringify({}), { encoding: "utf-8", mode: 0o600 });
			chmodSync(file, 0o600);
		} catch {
			// best-effort
		}
		return;
	}
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, `${JSON.stringify({ apiKey: apiKey.trim() }, null, 2)}\n`, { encoding: "utf-8", mode: 0o600 });
	chmodSync(file, 0o600);
}

export function resolveOpenTerminalSettings(settings: OpenTerminalSettings | undefined): ResolvedOpenTerminalSettings {
	const url = (process.env.OPEN_TERMINAL_URL?.trim() || settings?.url?.trim() || "").replace(/\/+$/, "");
	const workspace = settings?.workspace?.trim() || undefined;
	return {
		enabled: settings?.enabled === true && url.length > 0,
		...(url ? { url } : {}),
		...(workspace ? { workspace } : {}),
	};
}

export function createOpenTerminalClient(options: {
	settings: OpenTerminalSettings | undefined;
	agentDir: string;
	sessionId: string;
}): OpenTerminalClient | undefined {
	const resolved = resolveOpenTerminalSettings(options.settings);
	if (!resolved.enabled || !resolved.url) return undefined;
	const key = readOpenTerminalApiKey(options.agentDir);
	return new OpenTerminalClient({
		baseUrl: resolved.url,
		apiKey: key.apiKey,
		sessionId: options.sessionId,
		workspace: resolved.workspace,
	});
}
