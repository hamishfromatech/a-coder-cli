/**
 * Loopback HTTP client for the A-Coder platform server used by the built-in
 * `widget`, `canvas`, `document` and `project` agent tools. The owner token is
 * read on demand from the platform's data directory and never leaves the host.
 */

import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export interface PlatformClientOptions {
	/** Platform data directory containing `server.json` and the owner token. */
	readonly dataDir?: string;
	/** Active project workspace id, when the session belongs to one. */
	readonly workspaceId?: string;
}

type PlatformServerInfo = {
	readonly url?: unknown;
	readonly ownerTokenFile?: unknown;
};

type PlatformConnection = {
	readonly url: string;
	readonly token: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function errorMessage(value: unknown, status: number): string {
	if (isRecord(value)) {
		if (typeof value.message === "string" && value.message !== "") return value.message;
		if (typeof value.error === "string" && value.error !== "") return value.error;
	}
	if (typeof value === "string" && value !== "") return value;
	return `A-Coder platform request failed (${status}).`;
}

export class PlatformClient {
	private readonly options: PlatformClientOptions;

	constructor(options: PlatformClientOptions = {}) {
		this.options = options;
	}

	private dataDir(): string {
		const configured = this.options.dataDir?.trim();
		if (configured) return configured;
		const env = process.env.ACODER_DATA_DIR?.trim();
		if (env) return env;
		return join(homedir(), ".local", "share", "a-coder");
	}

	private async connection(): Promise<PlatformConnection> {
		const dataDir = this.dataDir();
		const infoPath = join(dataDir, "server.json");
		let raw: string;
		try {
			raw = await readFile(infoPath, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") {
				throw new Error("A-Coder platform server is not running. Start it with `a-coder server`.");
			}
			throw error;
		}
		let parsed: PlatformServerInfo;
		try {
			const value: unknown = JSON.parse(raw);
			if (!isRecord(value)) throw new Error("invalid server.json");
			parsed = value;
		} catch {
			throw new Error(`The A-Coder platform server info at ${infoPath} is unreadable. Restart the server.`);
		}
		if (typeof parsed.url !== "string") throw new Error("The A-Coder platform server info has no URL.");
		const url = new URL(parsed.url);
		if (url.protocol !== "http:" || !LOOPBACK_HOSTS.has(url.hostname)) {
			throw new Error("The A-Coder platform URL must be a loopback HTTP address.");
		}
		const tokenPath =
			typeof parsed.ownerTokenFile === "string" && parsed.ownerTokenFile !== ""
				? parsed.ownerTokenFile
				: join(dataDir, "owner-token");
		const token = (await readFile(tokenPath, "utf8")).trim();
		if (token === "") throw new Error("The A-Coder platform owner token is empty.");
		return { url: parsed.url.replace(/\/$/, ""), token };
	}

	async request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
		const { url, token } = await this.connection();
		const headers: Record<string, string> = { authorization: `Bearer ${token}` };
		if (body !== undefined) headers["content-type"] = "application/json";
		let response: Response;
		try {
			response = await fetch(`${url}${path}`, {
				method,
				headers,
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
				...(signal === undefined ? {} : { signal }),
			});
		} catch (error) {
			if (signal?.aborted) throw error;
			throw new Error(`The A-Coder platform server is not reachable at ${url}.`);
		}
		const text = await response.text();
		let parsed: unknown = null;
		if (text !== "") {
			try {
				parsed = JSON.parse(text);
			} catch {
				parsed = text;
			}
		}
		if (!response.ok) throw new Error(errorMessage(parsed, response.status));
		return parsed as T;
	}

	/** Find the current project workspace, creating one for `cwd` only when a write needs it. */
	async resolveWorkspace(cwd: string, explicit?: string, create = true): Promise<string | undefined> {
		const chosen = explicit?.trim();
		if (chosen) return chosen;
		const configured = this.options.workspaceId?.trim();
		if (configured) return configured;
		const rows = await this.request<unknown[]>("GET", "/api/things/workspaces");
		const workspaces = rows
			.filter(isRecord)
			.filter((row) => row.kind === "acoder.coding.project")
			.map((row) => ({
				id: typeof row.id === "string" ? row.id : "",
				cwd: typeof row.cwd === "string" ? row.cwd : "",
			}))
			.filter((row) => row.id !== "");
		const match = cwd === "" ? undefined : workspaces.find((row) => row.cwd === cwd);
		if (match) return match.id;
		if (!create) return workspaces[0]?.id;
		if (cwd !== "") {
			const name = basename(cwd) || cwd;
			const created = await this.request<{ readonly id?: unknown }>("POST", "/api/things/workspaces", {
				kind: "acoder.coding.project",
				name,
				private: false,
				cwd,
			});
			if (typeof created.id === "string" && created.id !== "") return created.id;
		}
		if (workspaces[0] !== undefined) return workspaces[0].id;
		throw new Error("No A-Coder project workspace is available. Pass `workspace` or open a project first.");
	}
}
