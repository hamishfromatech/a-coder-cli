// The Workflows plugin's server facet: the Running tasks panel's task snapshot. Sub-agents, background processes and
// workflow runs belong to a session worker (the session plugin serves them on `SessionConversation`), and the panel
// only knows the project it sits in, so this facet turns a project path into that project's live session and hands the
// session's own task snapshot back. The state stays where the work runs: nothing here starts a session runtime.

import { spawn } from "node:child_process";
import { open, readdir, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
	AppInfo,
	defineFacet,
	type JsonValue,
	SessionConversation,
} from "@earendil-works/a-coder-platform/v1";
import { Http, type HttpRoute, type HttpResponse } from "@earendil-works/a-coder-platform/v1/server";

type SessionEntry = {
	readonly id: string;
	/** The directory the session's agent runs in. */
	readonly cwd: string;
	/** Epoch ms the session's transcript last changed; the project's most recently active session wins. */
	readonly updatedAt: number;
};

/** How much of a transcript is read to see its `session` header (the header is one short JSON line). */
const HEADER_BYTES = 4096;

function route(
	handler: (request: Parameters<HttpRoute>[0], ctx: Parameters<HttpRoute>[1]) => Promise<HttpResponse>,
): HttpRoute {
	return async (request, ctx) => {
		try {
			return await handler(request, ctx);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			const status = message === "denied" ? 403 : message.includes("not found") ? 404 : 400;
			return { kind: "error", status, message };
		}
	};
}

/** A session worker's JSON text as the value a route serves (the worker wrote the task records with JSON.stringify). */
function jsonValueOf(text: string): JsonValue {
	const parsed: unknown = JSON.parse(text);
	return parsed as JsonValue;
}

/** The `cwd` the session's meta sidecar records (a session prepared from a workspace); undefined without one. */
async function metaCwd(sessionsDir: string, id: string): Promise<string | undefined> {
	const text = await readFile(join(sessionsDir, `${id}.json`), "utf8").catch(() => undefined);
	if (text === undefined) return undefined;
	try {
		const parsed: unknown = JSON.parse(text);
		if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
		const cwd = (parsed as { readonly cwd?: unknown }).cwd;
		return typeof cwd === "string" && cwd !== "" ? cwd : undefined;
	} catch {
		return undefined;
	}
}

/** The `cwd` of a transcript's `session` header line, read from the file's first bytes. */
async function headerCwd(file: string): Promise<string | undefined> {
	let handle: Awaited<ReturnType<typeof open>> | undefined;
	try {
		handle = await open(file, "r");
		const buffer = Buffer.alloc(HEADER_BYTES);
		const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
		const line = buffer.subarray(0, bytesRead).toString("utf8").split("\n")[0] ?? "";
		const header: unknown = JSON.parse(line);
		if (header === null || typeof header !== "object") return undefined;
		const record = header as { readonly type?: unknown; readonly cwd?: unknown };
		if (record.type !== "session" || typeof record.cwd !== "string") return undefined;
		return record.cwd === "" ? undefined : record.cwd;
	} catch {
		return undefined;
	} finally {
		await handle?.close();
	}
}

/** The project's most recently active session: the newest transcript whose working directory is `cwd`. */
async function sessionForProject(dataDir: string, cwd: string): Promise<string | undefined> {
	const sessionsDir = join(dataDir, "sessions");
	let files: string[];
	try {
		files = (await readdir(sessionsDir)).filter((file) => file.endsWith(".jsonl"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
	const wanted = resolve(cwd);
	let newest: SessionEntry | undefined;
	for (const file of files) {
		const id = file.replace(/\.jsonl$/i, "");
		const info = await stat(join(sessionsDir, file)).catch(() => undefined);
		if (info?.isFile() !== true) continue;
		if (newest !== undefined && info.mtimeMs <= newest.updatedAt) continue;
		const sessionCwd = (await metaCwd(sessionsDir, id)) ?? (await headerCwd(join(sessionsDir, file)));
		if (sessionCwd === undefined || resolve(sessionCwd) !== wanted) continue;
		newest = { id, cwd: sessionCwd, updatedAt: info.mtimeMs };
	}
	return newest?.id;
}

function openWithShell(path: string): void {
	if (process.platform === "darwin") spawn("open", [path], { detached: true, stdio: "ignore" }).unref();
	else if (process.platform === "win32") spawn("cmd", ["/c", "start", "", path], { detached: true, stdio: "ignore" }).unref();
	else spawn("xdg-open", [path], { detached: true, stdio: "ignore" }).unref();
}

export default defineFacet((_host, self) => {
	self.contribute(Http, {
		routes: {
			"POST /api/workflows/open-path": route(async (request) => {
				const body = (await request.json()) as { readonly path?: unknown };
				if (typeof body?.path !== "string" || body.path.trim() === "") throw new Error("path is required");
				openWithShell(body.path);
				return { kind: "json", value: { ok: true } };
			}),
			"GET /api/tasks": route(async (request, ctx) => {
				const session = (request.query.get("session") ?? "").trim();
				const cwd = (request.query.get("cwd") ?? "").trim();
				if (session === "" && cwd === "") throw new Error("cwd or session is required");
				const info = await ctx.get(AppInfo, {});
				const id = session !== "" ? session : await sessionForProject(info.dataDir.value, cwd);
				if (id === undefined || id === "") {
					// No session for the project yet: nothing is running, and no worker is started to find that out.
					return {
						kind: "json",
						value: { session: null, tasks: { subAgents: [], backgroundProcesses: [], workflowRuns: [] } },
					};
				}
				const conversation = await ctx.get(SessionConversation, { id });
				const tasks = jsonValueOf(await conversation.tasks({}, ctx));
				return { kind: "json", value: { session: id, tasks } };
			}),
		},
	});
});
