// The session plugin's server facet: owner-authenticated routes that reach a session worker's AgentSession.

import { createHash, randomUUID } from "node:crypto";
import { appendFile, chmod, copyFile, mkdir, readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import {
	AppInfo,
	defineFacet,
	getSessionAdmin,
	getSessionDelivery,
	SessionConversation,
	Things,
	type Ctx,
	type JsonValue,
	type SessionAttachment,
	type SessionLive,
	type WatchHandle,
} from "@earendil-works/a-coder-platform/v1";
import type { Reference } from "@earendil-works/chord";
import { Http, type HttpRoute, type HttpResponse } from "@earendil-works/a-coder-platform/v1/server";
import { subtreeOf } from "./family.ts";
import { searchTranscripts } from "./search.ts";
import { messageTextOf } from "./transcript-text.ts";

function bodyObject(value: unknown): Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("expected a JSON object");
	return value as Record<string, unknown>;
}

function bodyString(body: Record<string, unknown>, key: string): string {
	const value = body[key];
	if (typeof value !== "string") throw new Error(`${key} must be a string`);
	return value;
}

function bodyAttachments(body: Record<string, unknown>): SessionAttachment[] | undefined {
	const value = body.attachments;
	if (value === undefined) return undefined;
	if (!Array.isArray(value)) throw new Error("attachments must be an array");
	return value.map((entry, index) => {
		if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
			throw new Error(`attachment ${index + 1} must be an object`);
		}
		const record = entry as Record<string, unknown>;
		if (typeof record.mimeType !== "string") throw new Error(`attachment ${index + 1} mimeType must be a string`);
		if (typeof record.data !== "string") throw new Error(`attachment ${index + 1} data must be a string`);
		if (record.name !== undefined && typeof record.name !== "string") {
			throw new Error(`attachment ${index + 1} name must be a string`);
		}
		return { mimeType: record.mimeType, data: record.data, ...(record.name === undefined ? {} : { name: record.name }) };
	});
}

/** A stored workspace `toolSwitches` JSON string as boolean-only switches; unreadable or empty text means none. */
function parseStoredToolSwitches(stored: string): Readonly<Record<string, boolean>> | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(stored);
	} catch {
		return undefined;
	}
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
	const switches: Record<string, boolean> = {};
	for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
		if (typeof value === "boolean") switches[name] = value;
	}
	return Object.keys(switches).length > 0 ? switches : undefined;
}

/** How long a report waits for its siblings before the batch goes: agents finishing together wake their parent once. */
const REPORT_BATCH_MS = 2000;

/** A session's waiting flush, by session id: one timer at a time, however many reports arrive. */
const flushing = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * Hold this session's reports until the batch is due, then send all of them as one message. The obligation is
 * cleared with them; a report that cannot be sent stays held, for the next one or for a restart, rather than lost.
 *
 * The send goes through the server's own delivery hook, not this request's context: a facet route's context settles
 * with its response, so nothing started here may use it afterwards.
 */
function scheduleReportFlush(id: string, dataDir: string): void {
	const going = flushing.get(id);
	if (going !== undefined) clearTimeout(going);
	flushing.set(
		id,
		setTimeout(() => {
			flushing.delete(id);
			void (async () => {
				const delivery = getSessionDelivery();
				if (delivery === undefined) return;
				const meta = await readSessionMeta(dataDir, id);
				const held = meta.pendingReports ?? [];
				if (held.length === 0) return;
				await writeSessionMeta(dataDir, id, { ...meta, owed: false, pendingReports: [] });
				const text = held.map((report) => `[agent report] ${report.from}: ${report.text}`).join("\n\n");
				await delivery.deliver(id, text);
			})().catch(() => {
				// Held reports stay held; the next report, or a restart, picks them up.
			});
		}, REPORT_BATCH_MS),
	);
}

/**
 * Give a session's text to it: behind a turn it is in when it has one, and as its next turn when it is parked. How
 * it went is what came back.
 */
async function deliverToSession(ctx: Parameters<HttpRoute>[1], id: string, text: string): Promise<"deliver" | "turn"> {
	const conversation = await ctx.get(SessionConversation, { id });
	const delivered = await conversation.deliver({ prompt: text, mode: "followUp" }, ctx);
	if (delivered.delivered) return "deliver";
	await conversation.turn({ prompt: text }, ctx);
	return "turn";
}

function route(
	handler: (request: Parameters<HttpRoute>[0], ctx: Parameters<HttpRoute>[1]) => Promise<HttpResponse>,
): HttpRoute {
	return async (request, ctx) => {
		try {
			return await handler(request, ctx);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			const status = message === "denied" ? 403 : message === "not found" ? 404 : 400;
			return { kind: "error", status, message };
		}
	};
}

/** A session worker's JSON text as the value a route serves (the worker wrote the task records with JSON.stringify). */
function jsonValueOf(text: string): JsonValue {
	const parsed: unknown = JSON.parse(text);
	return parsed as JsonValue;
}

type SessionSummary = {
	readonly id: string;
	readonly sessionFile: string;
	readonly name: string;
	readonly cwd: string;
	readonly createdAt: string;
	readonly updatedAt: number;
	readonly messageCount: number;
	/** Epoch ms of the newest assistant answer in the transcript (0 when the session has no answer yet). */
	readonly answeredAt: number;
	/** Epoch ms of the newest answer the owner has marked as read; absent means no read mark stored. */
	readonly readAt?: number;
	readonly workspaceId?: string;
	readonly workspaceName?: string;
	/** The session this one reports to; an agent's parent. Absent on a session of its own. */
	readonly parentId?: string;
	/** What this session is in its family: a session of its own, or an agent under one. */
	readonly role?: "session" | "agent";
};

type SessionMeta = {
	readonly workspaceId?: string;
	readonly workspaceName?: string;
	readonly cwd?: string;
	/** Legacy source file this session was imported from; platform writes mirror into it during migration. */
	readonly legacyFile?: string;
	/** Owner's read mark: epoch ms of the newest answer they have seen. Rises only. */
	readonly readAt?: number;
	/** The session this one reports to (an agent's parent). Kept here, not in the transcript: listing reads every
	 * transcript in full, and a header there would make listing worse. */
	readonly parentId?: string;
	readonly role?: "session" | "agent";
	/** Someone began this session's turn and its answer is owed to them: set while its report is waiting. */
	readonly owed?: boolean;
	/** Reports its agents have sent that have not gone to it yet: they go as one wake. */
	readonly pendingReports?: readonly { readonly from: string; readonly text: string; readonly at: number }[];
};

function sessionMetaPath(dataDir: string, id: string): string {
	if (!/^[A-Za-z0-9._-]+$/.test(id) || id.includes("..")) throw new Error("invalid session id");
	const safe = encodeURIComponent(id).replace(/%/g, "_");
	return join(dataDir, "sessions", `${safe}.json`);
}

async function readSessionMeta(dataDir: string, id: string): Promise<SessionMeta> {
	try {
		const parsed: unknown = JSON.parse(await readFile(sessionMetaPath(dataDir, id), "utf8"));
		if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
		const record = parsed as Record<string, unknown>;
		return {
			...(typeof record.workspaceId === "string" ? { workspaceId: record.workspaceId } : {}),
			...(typeof record.workspaceName === "string" ? { workspaceName: record.workspaceName } : {}),
			...(typeof record.cwd === "string" ? { cwd: record.cwd } : {}),
			...(typeof record.legacyFile === "string" ? { legacyFile: record.legacyFile } : {}),
			...(typeof record.readAt === "number" && Number.isFinite(record.readAt) && record.readAt > 0
				? { readAt: record.readAt }
				: {}),
			...(typeof record.parentId === "string" && record.parentId !== "" ? { parentId: record.parentId } : {}),
			...(record.role === "agent" || record.role === "session" ? { role: record.role } : {}),
			...(record.owed === true ? { owed: true } : {}),
			...(Array.isArray(record.pendingReports)
				? {
						pendingReports: (record.pendingReports as readonly unknown[]).flatMap((entry): { from: string; text: string; at: number }[] => {
							if (entry === null || typeof entry !== "object") return [];
							const { from, text, at } = entry as { readonly from?: unknown; readonly text?: unknown; readonly at?: unknown };
							if (typeof from !== "string" || typeof text !== "string" || typeof at !== "number") return [];
							return [{ from, text, at }];
						}),
					}
				: {}),
		};
	} catch {
		return {};
	}
}

async function writeSessionMeta(dataDir: string, id: string, meta: SessionMeta): Promise<void> {
	await mkdir(join(dataDir, "sessions"), { recursive: true });
	await writeFile(sessionMetaPath(dataDir, id), `${JSON.stringify(meta, null, 2)}\n`, "utf8");
}

/** Epoch ms of the newest assistant answer row in a JSONL transcript, or 0 when there is none. */
function lastAnsweredAt(text: string): number {
	let answeredAt = 0;
	for (const line of text.split("\n")) {
		if (line.trim() === "") continue;
		let entry: Record<string, unknown>;
		try {
			const parsed: unknown = JSON.parse(line);
			if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) continue;
			entry = parsed as Record<string, unknown>;
		} catch {
			continue;
		}
		if (entry.type !== "message") continue;
		const message = entry.message as { readonly role?: unknown; readonly timestamp?: unknown } | undefined;
		if (message?.role !== "assistant") continue;
		const stamp =
			typeof entry.timestamp === "string"
				? Date.parse(entry.timestamp)
				: typeof message.timestamp === "number"
					? message.timestamp
					: Number.NaN;
		if (Number.isFinite(stamp) && stamp > answeredAt) answeredAt = stamp;
	}
	return answeredAt;
}

function sessionFilePath(dataDir: string, id: string): string {
	if (!/^[A-Za-z0-9._-]+$/.test(id) || id.includes("..")) throw new Error("invalid session id");
	const safe = encodeURIComponent(id).replace(/%/g, "_");
	return join(dataDir, "sessions", `${safe}.jsonl`);
}

type SessionListFilter = {
	readonly workspace?: string;
	readonly q?: string;
};

async function listSessionFiles(dataDir: string, filter: SessionListFilter = {}): Promise<SessionSummary[]> {
	const dir = join(dataDir, "sessions");
	let files: string[];
	try {
		files = (await readdir(dir)).filter((file) => file.endsWith(".jsonl"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
	const needle = filter.q === undefined ? undefined : filter.q.toLowerCase();
	const summaries: SessionSummary[] = [];
	for (const file of files) {
		const sessionFile = join(dir, file);
		try {
			const [info, text] = await Promise.all([stat(sessionFile), readFile(sessionFile, "utf8")]);
			// The worker routes by the file stem (the session address key), so it is the listed id.
			const id = file.replace(/\.jsonl$/i, "");
			let name: string | undefined;
			let cwd = "";
			let createdAt = info.birthtime.toISOString();
			let messageCount = 0;
			let answeredAt = 0;
			for (const line of text.split("\n")) {
				if (line.trim() === "") continue;
				let entry: Record<string, unknown>;
				try {
					const parsed: unknown = JSON.parse(line);
					if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) continue;
					entry = parsed as Record<string, unknown>;
				} catch {
					continue;
				}
				if (entry.type === "session") {
					if (typeof entry.cwd === "string") cwd = entry.cwd;
					if (typeof entry.timestamp === "string") createdAt = entry.timestamp;
				} else if (entry.type === "session_info" && typeof entry.name === "string" && entry.name.length > 0) {
					name = entry.name;
				} else if (entry.type === "message") {
					messageCount += 1;
					const message = entry.message as { readonly role?: unknown; readonly timestamp?: unknown } | undefined;
					if (message?.role === "user" && name === undefined) {
						const textValue = messageTextOf(message).trim();
						if (textValue.length > 0) name = textValue.slice(0, 80);
					} else if (message?.role === "assistant") {
						const stamp =
							typeof entry.timestamp === "string"
								? Date.parse(entry.timestamp)
								: typeof message.timestamp === "number"
									? message.timestamp
									: Number.NaN;
						if (Number.isFinite(stamp) && stamp > answeredAt) answeredAt = stamp;
					}
				}
			}
			const meta = await readSessionMeta(dataDir, id);
			const sessionName = name ?? id;
			const sessionCwd = meta.cwd ?? cwd;
			if (filter.workspace !== undefined && meta.workspaceId !== filter.workspace) continue;
			if (needle !== undefined && !`${sessionName}\n${sessionCwd}`.toLowerCase().includes(needle)) continue;
			summaries.push({
				id,
				sessionFile,
				name: sessionName,
				cwd: sessionCwd,
				createdAt,
				updatedAt: info.mtimeMs,
				messageCount,
				answeredAt,
				...(meta.readAt === undefined ? {} : { readAt: meta.readAt }),
				...(meta.workspaceId === undefined ? {} : { workspaceId: meta.workspaceId }),
				...(meta.workspaceName === undefined ? {} : { workspaceName: meta.workspaceName }),
				...(meta.parentId === undefined ? {} : { parentId: meta.parentId }),
				...(meta.role === undefined ? {} : { role: meta.role }),
			});
		} catch {
			// A file removed or rewritten mid-list is skipped; the next listing sees it.
		}
	}
	return summaries.sort((a, b) => b.updatedAt - a.updatedAt);
}

type WorkspaceByCwd = Map<string, { id: string; name: string }>;

async function ensureProjectWorkspace(
	cwd: string,
	things: Reference<typeof Things>,
	ctx: Ctx,
	byCwd: WorkspaceByCwd,
): Promise<string> {
	const existing = byCwd.get(cwd);
	if (existing !== undefined) return existing.id;
	const name = cwd ? basename(cwd) || cwd : "Office";
	const id = await things.createWorkspace({ kind: "acoder.coding.project", name, private: false, cwd }, ctx);
	byCwd.set(cwd, { id, name });
	return id;
}

async function importSessionsTree(
	root: string,
	ctx: Ctx,
	dataDir: string,
	_things: Reference<typeof Things>,
	ensure: (cwd: string) => Promise<string>,
	byCwd: WorkspaceByCwd,
): Promise<{
	readonly imported: { readonly id: string; readonly cwd: string; readonly workspaceId?: string }[];
	readonly skipped: string[];
	readonly errors: { readonly file: string; readonly error: string }[];
}> {
	const imported: { id: string; cwd: string; workspaceId?: string }[] = [];
	const skipped: string[] = [];
	const errors: { file: string; error: string }[] = [];
	const walk = async (dir: string): Promise<void> => {
		const entries = await readdir(dir, { withFileTypes: true });
		for (const entry of entries) {
			const path = join(dir, entry.name);
			if (entry.isDirectory()) {
				await walk(path);
				continue;
			}
			if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
			try {
				const text = await readFile(path, "utf8");
				const lines = text.split("\n");
				let header: Record<string, unknown> | undefined;
				for (const line of lines) {
					if (line.trim() === "") continue;
					try {
						const parsed: unknown = JSON.parse(line);
						if (parsed !== null && typeof parsed === "object" && (parsed as { type?: unknown }).type === "session") {
							header = parsed as Record<string, unknown>;
							break;
						}
					} catch {
						// skip malformed line
					}
				}
				if (header === undefined || typeof header.id !== "string" || header.id.trim() === "") {
					errors.push({ file: path, error: "missing session header id" });
					continue;
				}
				const id = header.id;
				const target = sessionFilePath(dataDir, id);
				try {
					await stat(target);
					skipped.push(id);
					continue;
				} catch {
					// target missing: import it
				}
				await copyFile(path, target);
				const cwd = typeof header.cwd === "string" ? header.cwd : "";
				let workspaceId: string | undefined;
				if (cwd) {
					workspaceId = await ensure(cwd);
					await writeSessionMeta(dataDir, id, {
						workspaceId,
						workspaceName: byCwd.get(cwd)?.name,
						cwd,
						legacyFile: path,
					});
				} else {
					// Record the legacy source even without a cwd so dual-write mirroring still works.
					await writeSessionMeta(dataDir, id, { legacyFile: path });
				}
				imported.push({ id, cwd, ...(workspaceId === undefined ? {} : { workspaceId }) });
			} catch (error) {
				errors.push({ file: path, error: error instanceof Error ? error.message : String(error) });
			}
		}
	};
	await walk(root);
	return { imported, skipped, errors };
}

/** Count the regular files under a directory (used to report backup size on repeat imports). */
async function countBackupFiles(root: string): Promise<number> {
	let count = 0;
	const walk = async (dir: string): Promise<void> => {
		let entries: { readonly name: string; readonly isDirectory: () => boolean; readonly isFile: () => boolean }[];
		try {
			entries = await readdir(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (entry.isDirectory()) await walk(join(dir, entry.name));
			else if (entry.isFile()) count += 1;
		}
	};
	await walk(root);
	return count;
}

/**
 * Copy the legacy sources `/api/import/legacy` reads into `<dataDir>/backups/legacy/<key>/` before the import
 * runs, so the cutover always has a read-only restore point. The snapshot is taken once per (agentDir,
 * officeDir) pair: later imports reuse the existing copy instead of overwriting it, keeping the pre-cutover
 * state intact even if the legacy folders keep changing.
 */
async function backupLegacySources(
	agentDir: string,
	officeDir: string,
	dataDir: string,
): Promise<{ readonly path: string; readonly created: boolean; readonly files: number }> {
	const key = createHash("sha256").update(`${agentDir}\n${officeDir}`).digest("hex").slice(0, 16);
	const root = join(dataDir, "backups", "legacy", key);
	const marker = join(root, "source.json");
	if ((await stat(marker).catch(() => undefined)) !== undefined) {
		return { path: root, created: false, files: await countBackupFiles(root) };
	}
	await mkdir(root, { recursive: true });
	let files = 0;
	const copyFileReadOnly = async (source: string, target: string): Promise<void> => {
		const info = await stat(source).catch(() => undefined);
		if (info?.isDirectory() === true) {
			for (const entry of await readdir(source, { withFileTypes: true })) {
				await copyFileReadOnly(join(source, entry.name), join(target, entry.name));
			}
			return;
		}
		if (info?.isFile() !== true) return;
		await mkdir(dirname(target), { recursive: true });
		await copyFile(source, target);
		await chmod(target, 0o444);
		files += 1;
	};
	for (const dir of ["sessions", "cron", "skills", "prompts"]) {
		await copyFileReadOnly(join(agentDir, dir), join(root, "agent", dir));
	}
	await copyFileReadOnly(join(agentDir, "settings.json"), join(root, "agent", "settings.json"));
	const officeInfo = await stat(officeDir).catch(() => undefined);
	if (officeInfo?.isDirectory() === true) {
		for (const entry of await readdir(officeDir, { withFileTypes: true })) {
			if (entry.isFile() && entry.name.endsWith(".json")) {
				await copyFileReadOnly(join(officeDir, entry.name), join(root, "office", entry.name));
			}
		}
	}
	await writeFile(
		marker,
		`${JSON.stringify({ agentDir, officeDir, backedUpAt: new Date().toISOString() }, null, 2)}\n`,
		"utf8",
	);
	await chmod(marker, 0o444);
	return { path: root, created: true, files: files + 1 };
}

/** Normalize a settings `mcpServers` value (CLI array or IDE named map) into a list of server records. */
function normalizeMcpServersForImport(value: unknown): Record<string, unknown>[] {
	const servers: Record<string, unknown>[] = [];
	if (Array.isArray(value)) {
		for (const entry of value) {
			if (entry !== null && typeof entry === "object" && !Array.isArray(entry)) {
				servers.push(entry as Record<string, unknown>);
			}
		}
		return servers;
	}
	if (value !== null && typeof value === "object" && !Array.isArray(value)) {
		for (const [name, entry] of Object.entries(value as Record<string, unknown>)) {
			if (entry !== null && typeof entry === "object" && !Array.isArray(entry)) {
				servers.push({ name, ...(entry as Record<string, unknown>) });
			}
		}
	}
	return servers;
}

async function readJsonArray(path: string): Promise<unknown[]> {
	try {
		const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
		return Array.isArray(parsed) ? parsed : [];
	} catch {
		return [];
	}
}

/** Minimal YAML frontmatter read: takes the first `---` ... `---` block and picks scalar `key: value` pairs. */
function parseFrontmatter(text: string): Record<string, string> {
	const source = text.startsWith("\uFEFF") ? text.slice(1) : text;
	const block = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(source);
	if (block === null) return {};
	const fields: Record<string, string> = {};
	for (const line of block[1]!.split("\n")) {
		if (line.trim() === "" || /^\s/.test(line)) continue;
		const separator = line.indexOf(":");
		if (separator <= 0) continue;
		const key = line.slice(0, separator).trim();
		let value = line.slice(separator + 1).trim();
		if (value.length >= 2) {
			const first = value[0];
			const last = value[value.length - 1];
			if ((first === '"' && last === '"') || (first === "'" && last === "'")) value = value.slice(1, -1);
		}
		if (key !== "") fields[key] = value;
	}
	return fields;
}

/** Scan a legacy skills tree for directories holding a `SKILL.md` and read its frontmatter. */
async function collectLegacySkillRecords(root: string, depth = 0): Promise<Record<string, unknown>[]> {
	const records: Record<string, unknown>[] = [];
	if (depth > 4) return records;
	const skillFile = join(root, "SKILL.md");
	if ((await stat(skillFile).catch(() => undefined))?.isFile() === true) {
		const text = await readFile(skillFile, "utf8").catch(() => "");
		const frontmatter = parseFrontmatter(text);
		const name = frontmatter.name !== undefined && frontmatter.name.trim() !== "" ? frontmatter.name.trim() : basename(root);
		records.push({ name, description: frontmatter.description ?? "", path: skillFile });
		return records;
	}
	const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
	for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
		if (!entry.isDirectory()) continue;
		records.push(...(await collectLegacySkillRecords(join(root, entry.name), depth + 1)));
	}
	return records;
}

/** Read a legacy `prompts` folder (markdown files and/or a `prompts.json`) into prompt records. */
async function collectLegacyPromptRecords(root: string): Promise<Record<string, unknown>[]> {
	const records: Record<string, unknown>[] = [];
	const seen = new Set<string>();
	const add = (name: string, data: Record<string, unknown>): void => {
		const trimmed = name.trim();
		if (trimmed === "" || seen.has(trimmed)) return;
		seen.add(trimmed);
		records.push({ name: trimmed, ...data });
	};
	const jsonPath = join(root, "prompts.json");
	if ((await stat(jsonPath).catch(() => undefined))?.isFile() === true) {
		const text = await readFile(jsonPath, "utf8").catch(() => undefined);
		if (text !== undefined) {
			try {
				const parsed: unknown = JSON.parse(text);
				const bodyOf = (row: Record<string, unknown>): string => {
					for (const key of ["body", "prompt", "content", "text"]) {
						const value = row[key];
						if (typeof value === "string") return value;
					}
					return "";
				};
				if (Array.isArray(parsed)) {
					for (const entry of parsed) {
						if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
						const row = entry as Record<string, unknown>;
						add(typeof row.name === "string" ? row.name : "", { body: bodyOf(row) });
					}
				} else if (parsed !== null && typeof parsed === "object") {
					for (const [name, entry] of Object.entries(parsed as Record<string, unknown>)) {
						if (typeof entry === "string") add(name, { body: entry });
						else if (entry !== null && typeof entry === "object" && !Array.isArray(entry)) {
							add(name, { body: bodyOf(entry as Record<string, unknown>) });
						}
					}
				}
			} catch {
				// Malformed prompts.json: still import the markdown files below.
			}
		}
	}
	const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
	for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
		if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".md")) continue;
		add(entry.name.slice(0, -3), { path: join(root, entry.name) });
	}
	return records;
}

/** Longest a `/live` request holds the connection (the desktop's Rust proxy times out after 180 s). */
const LIVE_WAIT_MAX_MS = 30_000;

/**
 * Holds a started live watch until its seq leaves `after` (a new event or a change in pending approvals), the watch
 * ends (the request was cancelled), or `waitMs` elapses. `held.value` is the newest state after this returns.
 */
async function holdLiveWatch(held: WatchHandle<SessionLive>, after: number, waitMs: number): Promise<void> {
	if (held.value.seq !== after) return;
	await new Promise<void>((resolve) => {
		let settled = false;
		const done = (): void => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve();
		};
		const timer = setTimeout(done, waitMs);
		held.start(async (call) => {
			if (call.kind === "failed" || call.value.seq !== after) done();
		});
		void held.closed.then(done);
	});
}

export default defineFacet((_host, self) => {
	self.contribute(Http, {
		routes: {
			"GET /api/search": route(async (request, ctx) => {
				const info = await ctx.get(AppInfo, {});
				const q = (request.query.get("q") ?? "").trim();
				if (q === "") return { kind: "json", value: { query: "", hits: [], more: false } };
				const rawLimit = request.query.get("limit");
				let limit = 30;
				if (rawLimit !== null) {
					if (!/^\d+$/.test(rawLimit)) throw new Error("limit must be an integer between 1 and 100");
					const parsed = Number.parseInt(rawLimit, 10);
					if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
						throw new Error("limit must be an integer between 1 and 100");
					}
					limit = parsed;
				}
				const rawWorkspace = request.query.get("workspace");
				const workspace = rawWorkspace === null ? "" : rawWorkspace.trim();
				const rawSession = request.query.get("session");
				const session = rawSession === null ? "" : rawSession.trim();
				const summaries = await listSessionFiles(info.dataDir.value, workspace === "" ? {} : { workspace });
				const byId = new Map(summaries.map((summary) => [summary.id, summary]));
				const allowed = new Set(byId.keys());
				if (session !== "") {
					allowed.clear();
					if (byId.has(session)) allowed.add(session);
				}
				const page = await searchTranscripts(info.dataDir.value, q, {
					limit,
					sessions: allowed,
					...(session === "" ? {} : { session }),
				});
				const hits = page.hits.map((hit) => {
					const summary = byId.get(hit.sessionId);
					return {
						...hit,
						...(summary === undefined
							? {}
							: {
									sessionName: summary.name,
									...(summary.workspaceId === undefined ? {} : { workspaceId: summary.workspaceId }),
									...(summary.workspaceName === undefined ? {} : { workspaceName: summary.workspaceName }),
								}),
					};
				});
				return { kind: "json", value: { query: q, hits, more: page.more } };
			}),
			"GET /api/sessions": route(async (request, ctx) => {
				const info = await ctx.get(AppInfo, {});
				const rawWorkspace = request.query.get("workspace");
				const workspace = rawWorkspace === null ? "" : rawWorkspace.trim();
				const rawQuery = request.query.get("q");
				const q = rawQuery === null ? "" : rawQuery.trim();
				const sessions = await listSessionFiles(info.dataDir.value, {
					...(workspace === "" ? {} : { workspace }),
					...(q === "" ? {} : { q }),
				});
				return { kind: "json", value: sessions };
			}),
			// A session's family: itself and every agent under it, at any depth, root first.
			"GET /api/sessions/:id/family": route(async (request, ctx) => {
				const info = await ctx.get(AppInfo, {});
				const id = request.params.id ?? "";
				const sessions = await listSessionFiles(info.dataDir.value);
				const family = subtreeOf(
					sessions.map((session) => ({ id: session.id, parentId: session.parentId })),
					id,
				);
				if (family.length === 0) throw new Error("not found");
				// Tree order (the session it is asked about first, then its agents), not the listing's newest-first.
				const byId = new Map(sessions.map((session) => [session.id, session]));
				return {
					kind: "json",
					value: family.flatMap((node) => {
						const session = byId.get(node.id);
						return session === undefined ? [] : [session];
					}),
				};
			}),
			// An agent under a session: a session of its own, recorded as reporting to it. Its first prompt is its
			// own turn (POST /api/sessions/:id/turn); spawning does not start one.
			"POST /api/sessions/:id/children": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const parentId = request.params.id ?? "";
				const info = await ctx.get(AppInfo, {});
				const dataDir = info.dataDir.value;
				const parent = (await listSessionFiles(dataDir)).find((session) => session.id === parentId);
				if (parent === undefined) throw new Error("not found");

				let cwd = parent.cwd;
				if (body.cwd !== undefined) {
					if (typeof body.cwd !== "string" || body.cwd.trim() === "") throw new Error("cwd must be a non-empty path");
					cwd = resolve(body.cwd);
					const cwdInfo = await stat(cwd);
					if (!cwdInfo.isDirectory()) throw new Error(`cwd is not a directory: ${cwd}`);
				}

				const admin = getSessionAdmin();
				if (admin === undefined) throw new Error("session admin unavailable");
				const childId = `agent-${randomUUID().slice(0, 8)}`;
				admin.prepareSession(childId, { ...(cwd === "" ? {} : { cwd }) });
				const parentMeta = await readSessionMeta(dataDir, parentId);
				await writeSessionMeta(dataDir, childId, {
					...(parentMeta.workspaceId === undefined ? {} : { workspaceId: parentMeta.workspaceId }),
					...(parentMeta.workspaceName === undefined ? {} : { workspaceName: parentMeta.workspaceName }),
					...(cwd === "" ? {} : { cwd }),
					parentId,
					role: "agent",
				});
				return {
					kind: "json",
					value: { id: childId, prepared: true, parentId, ...(cwd === "" ? {} : { cwd }) },
				};
			}),
			// A message from one session to another: queued behind the turn the target is in when it has one, and
			// otherwise the target's next turn. Who sent it is not recorded yet — the transcript has no
			// app-sourced message kind, so the text carries it.
			"POST /api/sessions/:id/message": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const text = body.text;
				if (typeof text !== "string" || text.trim() === "") throw new Error("text must be a non-empty string");
				const id = request.params.id ?? "";
				const via = await deliverToSession(ctx, id, text);
				return { kind: "json", value: { id, via } };
			}),
			// An agent's report to the session it reports to. Reports wait a moment and go as one wake: several
			// agents finishing together wake their parent once, not once each.
			"POST /api/sessions/:id/report": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const text = body.text;
				const from = body.from;
				if (typeof text !== "string" || text.trim() === "") throw new Error("text must be a non-empty string");
				const id = request.params.id ?? "";
				const info = await ctx.get(AppInfo, {});
				const dataDir = info.dataDir.value;
				const parent = (await listSessionFiles(dataDir)).find((session) => session.id === id);
				if (parent === undefined) throw new Error("not found");
				const name = typeof from === "string" && from.trim() !== "" ? from.trim() : "an agent";
				const meta = await readSessionMeta(dataDir, id);
				await writeSessionMeta(dataDir, id, {
					...meta,
					owed: true,
					pendingReports: [...(meta.pendingReports ?? []), { from: name, text: text.trim(), at: Date.now() }],
				});
				scheduleReportFlush(id, dataDir);
				return { kind: "json", value: { id, held: (meta.pendingReports?.length ?? 0) + 1 } };
			}),
			"POST /api/sessions/:id/turn": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const prompt = body.prompt;
				if (typeof prompt !== "string") throw new Error("prompt must be a string");
				const attachments = bodyAttachments(body);
				const conversation = await ctx.get(SessionConversation, { id: request.params.id ?? "" });
				const result = await conversation.turn(
					attachments === undefined ? { prompt } : { prompt, attachments },
					ctx,
				);
				return { kind: "json", value: { ...result } };
			}),
			"POST /api/sessions/:id/prepare": route(async (request, ctx) => {
				const id = request.params.id ?? "";
				const body = bodyObject(await request.json());
				let cwd: string | undefined;
				let workspaceId: string | undefined;
				let workspaceName: string | undefined;
				let toolSwitches: Readonly<Record<string, boolean>> | undefined;
				if (body.workspaceId !== undefined) {
					if (typeof body.workspaceId !== "string" || body.workspaceId.trim() === "") {
						throw new Error("workspaceId must be a non-empty string");
					}
					const things = await ctx.get(Things, {});
					const found = await things.workspace(body.workspaceId, ctx);
					if (!found.found || found.row === undefined) throw new Error("workspace not found");
					workspaceId = body.workspaceId;
					workspaceName = found.row.name;
					if (found.row.cwd) cwd = found.row.cwd;
					toolSwitches = parseStoredToolSwitches(found.row.toolSwitches);
				}
				if (body.cwd !== undefined) {
					if (typeof body.cwd !== "string" || body.cwd.trim() === "") throw new Error("cwd must be a non-empty path");
					cwd = resolve(body.cwd);
				}
				if (cwd !== undefined) {
					const info = await stat(cwd);
					if (!info.isDirectory()) throw new Error(`cwd is not a directory: ${cwd}`);
				}
				const admin = getSessionAdmin();
				if (admin === undefined) throw new Error("session admin unavailable");
				admin.prepareSession(id, {
					...(cwd === undefined ? {} : { cwd }),
					...(workspaceId === undefined ? {} : { workspaceId }),
					...(toolSwitches === undefined ? {} : { toolSwitches }),
				});
				const appInfo = await ctx.get(AppInfo, {});
				const existingMeta = await readSessionMeta(appInfo.dataDir.value, id);
				await writeSessionMeta(appInfo.dataDir.value, id, {
					...existingMeta,
					...(workspaceId === undefined ? {} : { workspaceId }),
					...(workspaceName === undefined ? {} : { workspaceName }),
					...(cwd === undefined ? {} : { cwd }),
				});
				return {
					kind: "json",
					value: {
						prepared: true,
						id,
						...(cwd === undefined ? {} : { cwd }),
						...(workspaceId === undefined ? {} : { workspaceId }),
					},
				};
			}),
			"POST /api/import/sessions": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				if (typeof body.from !== "string" || body.from.trim() === "") throw new Error("from must be a folder path");
				const root = resolve(body.from);
				const rootInfo = await stat(root);
				if (!rootInfo.isDirectory()) throw new Error(`import source is not a directory: ${root}`);
				const appInfo = await ctx.get(AppInfo, {});
				const dataDir = appInfo.dataDir.value;
				await mkdir(join(dataDir, "sessions"), { recursive: true });
				const things = await ctx.get(Things, {});
				const existingWorkspaces = await things.listWorkspaces({}, ctx);
				const byCwd: WorkspaceByCwd = new Map();
				for (const row of existingWorkspaces) {
					if (row.kind === "acoder.coding.project" && row.cwd) {
						byCwd.set(row.cwd, { id: row.id, name: row.name });
					}
				}
				const report = await importSessionsTree(
					root,
					ctx,
					dataDir,
					things,
					(cwd) => ensureProjectWorkspace(cwd, things, ctx, byCwd),
					byCwd,
				);
				return { kind: "json", value: report };
			}),
			"POST /api/import/legacy": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				if (typeof body.agentDir !== "string" || body.agentDir.trim() === "") {
					throw new Error("agentDir must be a folder path");
				}
				const agentDir = resolve(body.agentDir);
				const agentInfo = await stat(agentDir).catch(() => undefined);
				if (agentInfo === undefined || !agentInfo.isDirectory()) {
					throw new Error(`legacy agent directory not found: ${agentDir}`);
				}
				const officeDir =
					typeof body.officeDir === "string" && body.officeDir.trim() !== ""
						? resolve(body.officeDir)
						: join(agentDir, "..", "office");
				const appInfo = await ctx.get(AppInfo, {});
				const dataDir = appInfo.dataDir.value;
				await mkdir(join(dataDir, "sessions"), { recursive: true });
				const things = await ctx.get(Things, {});
				const existingWorkspaces = await things.listWorkspaces({}, ctx);
				const byCwd: WorkspaceByCwd = new Map();
				let officeWorkspace: string | undefined;
				let configWorkspace: string | undefined;
				for (const row of existingWorkspaces) {
					if (row.kind !== "acoder.coding.project") continue;
					if (row.cwd) byCwd.set(row.cwd, { id: row.id, name: row.name });
					else if (row.name === "Office") officeWorkspace = row.id;
					else if (row.name === "Config") configWorkspace = row.id;
				}
				const ensureConfig = async (): Promise<string> => {
					if (configWorkspace !== undefined) return configWorkspace;
					configWorkspace = await things.createWorkspace({
						kind: "acoder.coding.project",
						name: "Config",
						private: false,
						cwd: "",
					}, ctx);
					return configWorkspace;
				};
				const ensure = async (cwd: string): Promise<string> => {
					if (cwd) return await ensureProjectWorkspace(cwd, things, ctx, byCwd);
					if (officeWorkspace !== undefined) return officeWorkspace;
					officeWorkspace = await ensureProjectWorkspace("", things, ctx, byCwd);
					return officeWorkspace;
				};

				// Backup before cutover: a read-only snapshot of every legacy source the import reads.
				const backup = await backupLegacySources(agentDir, officeDir, dataDir);

				// 1. Sessions (legacy engine sessions tree).
				let sessionsReport: Awaited<ReturnType<typeof importSessionsTree>> = { imported: [], skipped: [], errors: [] };
				const sessionsRoot = join(agentDir, "sessions");
				const sessionsInfo = await stat(sessionsRoot).catch(() => undefined);
				if (sessionsInfo?.isDirectory() === true) {
					sessionsReport = await importSessionsTree(sessionsRoot, ctx, dataDir, things, ensure, byCwd);
				}

				// Existing things per workspace for dedupe by record id.
				const existingThings = new Map<string, { kind: string; data: string; name: string }[]>();
				const thingsIn = async (workspaceId: string): Promise<{ kind: string; data: string; name: string }[]> => {
					let rows = existingThings.get(workspaceId);
					if (rows === undefined) {
						const listed = await things.listThings(workspaceId, ctx);
						rows = listed.map((row) => ({ kind: row.kind, data: row.data, name: row.name }));
						existingThings.set(workspaceId, rows);
					}
					return rows;
				};
				const importThing = async (
					workspaceId: string,
					kind: string,
					record: Record<string, unknown>,
					fallbackName: string,
				): Promise<boolean> => {
					const rows = await thingsIn(workspaceId);
					const recordId = typeof record.id === "string" ? record.id : undefined;
					const name =
						typeof record.name === "string" && record.name.trim() !== "" ? record.name : fallbackName;
					const serialized = JSON.stringify(record);
					const duplicate = rows.some((row) => {
						if (row.kind !== kind) return false;
						if (recordId !== undefined) {
							try {
								return (JSON.parse(row.data) as { readonly id?: unknown }).id === recordId;
							} catch {
								return false;
							}
						}
						return row.name === name;
					});
					if (duplicate) return false;
					await things.createThing({ workspace: workspaceId, kind, name, data: serialized }, ctx);
					rows.push({ kind, data: serialized, name });
					return true;
				};

				// 2. Cron jobs.
				let cronImported = 0;
				let cronSkipped = 0;
				const jobs = await readJsonArray(join(agentDir, "cron", "jobs.json"));
				for (const entry of jobs) {
					if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
					const record = entry as Record<string, unknown>;
					const cwd = typeof record.cwd === "string" ? record.cwd : "";
					const workspaceId = await ensure(cwd);
					const imported = await importThing(
						workspaceId,
						"acoder.cron.job",
						record,
						typeof record.id === "string" ? record.id : "Cron job",
					);
					if (imported) cronImported += 1;
					else cronSkipped += 1;
				}

				// 3. Office roster.
				const officeInfo = await stat(officeDir).catch(() => undefined);
				const officeImported = { coworkers: 0, huddles: 0, errands: 0, skipped: 0 };
				if (officeInfo?.isDirectory() === true) {
					const workspaceId = await ensure("");
					const groups: [string, string, string][] = [
						["coworkers.json", "acoder.office.coworker", "coworkers"],
						["huddles.json", "acoder.office.huddle", "huddles"],
						["errands.json", "acoder.office.errand", "errands"],
					];
					for (const [file, kind, key] of groups) {
						const rows = await readJsonArray(join(officeDir, file));
						for (const entry of rows) {
							if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
							const imported = await importThing(workspaceId, kind, entry as Record<string, unknown>, key);
							if (imported) officeImported[key as "coworkers" | "huddles" | "errands"] += 1;
							else officeImported.skipped += 1;
						}
					}
				}

				// 3.5. MCP servers (from the agent settings) become config things.
				let mcpImported = 0;
				let mcpSkipped = 0;
				const settingsSourceForMcp = join(agentDir, "settings.json");
				const mcpSettingsText = await readFile(settingsSourceForMcp, "utf8").catch(() => undefined);
				if (mcpSettingsText !== undefined) {
					try {
						const parsed = JSON.parse(mcpSettingsText) as { readonly mcpServers?: unknown };
						const servers = normalizeMcpServersForImport(parsed.mcpServers);
						if (servers.length > 0) {
							const workspaceId = await ensureConfig();
							for (const server of servers) {
								const imported = await importThing(workspaceId, "acoder.config.mcp-server", server, "MCP server");
								if (imported) mcpImported += 1;
								else mcpSkipped += 1;
							}
						}
					} catch {
						// Ignore a malformed settings file; the rest of the import still runs.
					}
				}

				// 3.6. Skills (legacy agent skills folder; each skill is a directory with a SKILL.md).
				let skillsImported = 0;
				let skillsSkipped = 0;
				const skillsRoot = join(agentDir, "skills");
				if ((await stat(skillsRoot).catch(() => undefined))?.isDirectory() === true) {
					const skillRecords = await collectLegacySkillRecords(skillsRoot).catch(() => []);
					if (skillRecords.length > 0) {
						const workspaceId = await ensureConfig();
						for (const record of skillRecords) {
							const imported = await importThing(workspaceId, "acoder.config.skills", record, "Skill");
							if (imported) skillsImported += 1;
							else skillsSkipped += 1;
						}
					}
				}

				// 3.7. Prompt templates (markdown files and/or a prompts.json in the legacy prompts folder).
				let promptsImported = 0;
				let promptsSkipped = 0;
				const promptsRoot = join(agentDir, "prompts");
				if ((await stat(promptsRoot).catch(() => undefined))?.isDirectory() === true) {
					const promptRecords = await collectLegacyPromptRecords(promptsRoot).catch(() => []);
					if (promptRecords.length > 0) {
						const workspaceId = await ensureConfig();
						for (const record of promptRecords) {
							const imported = await importThing(workspaceId, "acoder.config.prompts", record, "Prompt");
							if (imported) promptsImported += 1;
							else promptsSkipped += 1;
						}
					}
				}

				// 4. Settings (copy into the platform data dir if not already imported).
				let settingsImported = false;
				const settingsSource = join(agentDir, "settings.json");
				const settingsTarget = join(dataDir, "settings.json");
				if ((await stat(settingsSource).catch(() => undefined))?.isFile() === true) {
					const targetExists = (await stat(settingsTarget).catch(() => undefined))?.isFile() === true;
					if (!targetExists) {
						await copyFile(settingsSource, settingsTarget);
						settingsImported = true;
					}
				}

				return {
					kind: "json",
					value: {
						backup,
						sessions: sessionsReport,
						cron: { imported: cronImported, skipped: cronSkipped },
						office: officeImported,
						mcp: { imported: mcpImported, skipped: mcpSkipped },
						skills: { imported: skillsImported, skipped: skillsSkipped },
						prompts: { imported: promptsImported, skipped: promptsSkipped },
						settings: { imported: settingsImported },
					},
				};
			}),
			"POST /api/sessions/:id/compact": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const instructions = typeof body.instructions === "string" ? body.instructions : undefined;
				const conversation = await ctx.get(SessionConversation, { id: request.params.id ?? "" });
				const result = await conversation.compact(instructions === undefined ? {} : { instructions }, ctx);
				return { kind: "json", value: { ...result } };
			}),
			"POST /api/sessions/:id/cancel-compaction": route(async (request, ctx) => {
				const conversation = await ctx.get(SessionConversation, { id: request.params.id ?? "" });
				const cancelled = await conversation.cancelCompaction({}, ctx);
				return { kind: "json", value: { cancelled } };
			}),
			"POST /api/sessions/:id/read": route(async (request, ctx) => {
				const id = request.params.id ?? "";
				const info = await ctx.get(AppInfo, {});
				const file = sessionFilePath(info.dataDir.value, id);
				let text: string;
				try {
					text = await readFile(file, "utf8");
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error("not found");
					throw error;
				}
				const rawBody: unknown = await request.json().catch(() => null);
				const body = rawBody === null || rawBody === undefined ? {} : bodyObject(rawBody);
				const answeredAt = lastAnsweredAt(text);
				let at: number;
				if (body.at !== undefined) {
					if (typeof body.at !== "number" || !Number.isInteger(body.at) || body.at < 0) {
						throw new Error("at must be a non-negative integer epoch in milliseconds");
					}
					at = body.at;
				} else {
					at = answeredAt;
				}
				const meta = await readSessionMeta(info.dataDir.value, id);
				const previous = meta.readAt ?? 0;
				// Read marks only rise: marking at an older time never moves the mark back.
				const readAt = Math.max(previous, at);
				if (readAt > 0 && readAt !== meta.readAt) {
					await writeSessionMeta(info.dataDir.value, id, { ...meta, readAt });
				}
				return {
					kind: "json",
					value: { id, answeredAt, readAt: readAt > 0 ? readAt : null, unread: readAt > 0 && answeredAt > readAt },
				};
			}),
			"POST /api/sessions/:id/rename": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const name = typeof body.name === "string" ? body.name.trim() : "";
				if (name === "") throw new Error("name must not be empty");
				if (name.length > 200) throw new Error("name is too long");
				const info = await ctx.get(AppInfo, {});
				const file = sessionFilePath(info.dataDir.value, request.params.id ?? "");
				let text: string;
				try {
					text = await readFile(file, "utf8");
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code === "ENOENT") {
						return { kind: "error", status: 404, message: "not found" };
					}
					throw error;
				}
				let parentId: string | null = null;
				for (const line of text.split("\n")) {
					if (line.trim() === "") continue;
					try {
						const entry: unknown = JSON.parse(line);
						if (entry !== null && typeof entry === "object" && typeof (entry as { id?: unknown }).id === "string") {
							parentId = (entry as { id: string }).id;
						}
					} catch {
						// Ignore a partial trailing line; append after what is valid.
					}
				}
				const entry = {
					type: "session_info",
					id: `info_${randomUUID()}`,
					parentId,
					timestamp: new Date().toISOString(),
					name,
				};
				await appendFile(file, `${text.endsWith("\n") || text === "" ? "" : "\n"}${JSON.stringify(entry)}\n`, "utf8");
				const meta = await readSessionMeta(info.dataDir.value, request.params.id ?? "");
				if (meta.legacyFile !== undefined) {
					// Migration dual-write: keep the legacy transcript in sync. Best-effort only — a missing
					// or unwritable legacy file must never fail the rename.
					await appendFile(meta.legacyFile, `${JSON.stringify(entry)}\n`, "utf8").catch(() => undefined);
				}
				return { kind: "json", value: { renamed: true, id: request.params.id ?? "", name } };
			}),
			"DELETE /api/sessions/:id": route(async (request, ctx) => {
				const id = request.params.id ?? "";
				const info = await ctx.get(AppInfo, {});
				const file = sessionFilePath(info.dataDir.value, id);
				try {
					await stat(file);
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code === "ENOENT") {
						return { kind: "error", status: 404, message: "not found" };
					}
					throw error;
				}
				// Stop the live worker and remove its data directory before deleting the transcript file.
				const admin = getSessionAdmin();
				if (admin !== undefined) {
					try {
						await admin.deleteWorkerData(id, ctx);
					} catch (error) {
						console.warn(`session delete: worker cleanup failed for ${id}:`, error);
					}
				}
				await unlink(sessionMetaPath(info.dataDir.value, id)).catch(() => undefined);
				try {
					await unlink(file);
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code === "ENOENT") {
						return { kind: "error", status: 404, message: "not found" };
					}
					throw error;
				}
				return { kind: "json", value: { deleted: true, id } };
			}),
			"GET /api/sessions/:id": route(async (request, ctx) => {
				const conversation = await ctx.get(SessionConversation, { id: request.params.id ?? "" });
				const status = await conversation.status({}, ctx);
				return { kind: "json", value: { ...status } };
			}),
			"GET /api/sessions/:id/info": route(async (request, ctx) => {
				const conversation = await ctx.get(SessionConversation, { id: request.params.id ?? "" });
				const info = await conversation.info({}, ctx);
				return { kind: "json", value: { ...info } };
			}),
			"GET /api/sessions/:id/entries": route(async (request, ctx) => {
				const query: {
					minEntry?: number;
					maxEntry?: number;
					order?: "ascending" | "descending";
					limit?: number;
				} = {};
				for (const name of ["minEntry", "maxEntry", "limit"] as const) {
					const raw = request.query.get(name);
					if (raw === null) continue;
					const value = Number(raw);
					if (!Number.isInteger(value) || value < 1) throw new Error(`${name} must be a positive integer`);
					query[name] = value;
				}
				const rawOrder = request.query.get("order");
				if (rawOrder !== null) {
					if (rawOrder !== "ascending" && rawOrder !== "descending") {
						throw new Error("order must be ascending or descending");
					}
					query.order = rawOrder;
				}
				const rawMax = request.query.get("max");
				if (rawMax !== null && query.limit === undefined) {
					const max = Number(rawMax);
					if (!Number.isInteger(max) || max < 1) throw new Error("max must be a positive integer");
					query.limit = max;
				}
				const conversation = await ctx.get(SessionConversation, { id: request.params.id ?? "" });
				const page = await conversation.entries(query, ctx);
				return {
					kind: "json",
					value: { items: page.items.map((row) => ({ ...row })), more: page.more },
				};
			}),
			"POST /api/sessions/:id/model": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const provider = bodyString(body, "provider");
				const id = bodyString(body, "id");
				const conversation = await ctx.get(SessionConversation, { id: request.params.id ?? "" });
				const result = await conversation.setModel({ provider, id }, ctx);
				return { kind: "json", value: { ...result } };
			}),
			"POST /api/sessions/:id/thinking-level": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const level = bodyString(body, "level");
				const conversation = await ctx.get(SessionConversation, { id: request.params.id ?? "" });
				const result = await conversation.setThinkingLevel({ level }, ctx);
				return { kind: "json", value: { ...result } };
			}),
			"POST /api/sessions/:id/rewind": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const ordinal = body.ordinal;
				if (typeof ordinal !== "number" || !Number.isInteger(ordinal) || ordinal < 0) {
					throw new Error("ordinal must be a non-negative integer");
				}
				const conversation = await ctx.get(SessionConversation, { id: request.params.id ?? "" });
				const result = await conversation.rewind({ ordinal }, ctx);
				return { kind: "json", value: { ...result } };
			}),
			"GET /api/sessions/:id/transcript": route(async (request, ctx) => {
				const conversation = await ctx.get(SessionConversation, { id: request.params.id ?? "" });
				const transcript = await conversation.transcript({}, ctx);
				return { kind: "json", value: transcript.map((row) => ({ ...row })) };
			}),
			"GET /api/sessions/:id/events": route(async (request, ctx) => {
				const rawAfter = request.query.get("after");
				const after = rawAfter === null ? 0 : Number.parseInt(rawAfter, 10);
				if (!Number.isFinite(after) || after < 0) throw new Error("after must be a non-negative integer");
				const conversation = await ctx.get(SessionConversation, { id: request.params.id ?? "" });
				const rows = await conversation.events({ after }, ctx);
				return { kind: "json", value: rows.map((row) => ({ ...row })) };
			}),
			"GET /api/sessions/:id/live": route(async (request, ctx) => {
				const rawAfter = request.query.get("after");
				const after = rawAfter === null ? 0 : Number.parseInt(rawAfter, 10);
				if (!Number.isFinite(after) || after < 0) throw new Error("after must be a non-negative integer");
				const rawWait = request.query.get("wait");
				const wait = rawWait === null ? 0 : Number.parseInt(rawWait, 10);
				if (!Number.isFinite(wait) || wait < 0) throw new Error("wait must be a non-negative integer");
				const conversation = await ctx.get(SessionConversation, { id: request.params.id ?? "" });
				const held = await conversation.live.watch(ctx);
				try {
					if (wait > 0) await holdLiveWatch(held, after, Math.min(wait, LIVE_WAIT_MAX_MS));
					const live = held.value;
					return {
						kind: "json",
						value: {
							seq: live.seq,
							events: live.events.map((row) => ({ ...row })),
							approvals: live.approvals.map((row) => ({ ...row })),
						},
					};
				} finally {
					await held.stop();
				}
			}),
			"GET /api/sessions/:id/approvals": route(async (request, ctx) => {
				const conversation = await ctx.get(SessionConversation, { id: request.params.id ?? "" });
				const rows = await conversation.approvals({}, ctx);
				return { kind: "json", value: rows.map((row) => ({ ...row })) };
			}),
			"POST /api/sessions/:id/approvals/:approvalId/respond": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				if (typeof body.allow !== "boolean") throw new Error("allow must be a boolean");
				let acceptedHunks: string[] | undefined;
				if (body.acceptedHunks !== undefined) {
					if (!Array.isArray(body.acceptedHunks) || body.acceptedHunks.some((entry) => typeof entry !== "string")) {
						throw new Error("acceptedHunks must be a list of hunk ids");
					}
					acceptedHunks = body.acceptedHunks as string[];
				}
				const conversation = await ctx.get(SessionConversation, { id: request.params.id ?? "" });
				const result = await conversation.respondApproval(
					{
						id: request.params.approvalId ?? "",
						allow: body.allow,
						...(acceptedHunks === undefined ? {} : { acceptedHunks }),
					},
					ctx,
				);
				return { kind: "json", value: { ...result } };
			}),
			"POST /api/sessions/:id/deliver": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const prompt = bodyString(body, "prompt");
				const mode = body.mode;
				if (mode !== "steer" && mode !== "followUp" && mode !== "reject") {
					throw new Error("mode must be steer, followUp or reject");
				}
				const conversation = await ctx.get(SessionConversation, { id: request.params.id ?? "" });
				const attachments = bodyAttachments(body);
				const result = await conversation.deliver(
					attachments === undefined ? { prompt, mode } : { prompt, mode, attachments },
					ctx,
				);
				return { kind: "json", value: { ...result } };
			}),
			"POST /api/sessions/:id/resume": route(async (request, ctx) => {
				const conversation = await ctx.get(SessionConversation, { id: request.params.id ?? "" });
				const result = await conversation.resume({}, ctx);
				return { kind: "json", value: { ...result } };
			}),
			"POST /api/sessions/:id/abort": route(async (request, ctx) => {
				const conversation = await ctx.get(SessionConversation, { id: request.params.id ?? "" });
				const result = await conversation.abort({}, ctx);
				return { kind: "json", value: { ...result } };
			}),
			"POST /api/sessions/:id/cancel": route(async (request, ctx) => {
				const conversation = await ctx.get(SessionConversation, { id: request.params.id ?? "" });
				const result = await conversation.cancel({}, ctx);
				return { kind: "json", value: { ...result } };
			}),
			"GET /api/sessions/:id/tasks": route(async (request, ctx) => {
				const conversation = await ctx.get(SessionConversation, { id: request.params.id ?? "" });
				return { kind: "json", value: jsonValueOf(await conversation.tasks({}, ctx)) };
			}),
			"POST /api/sessions/:id/subagents/:subagentId/kill": route(async (request, ctx) => {
				const conversation = await ctx.get(SessionConversation, { id: request.params.id ?? "" });
				const subagent = await conversation.killSubagent({ id: request.params.subagentId ?? "" }, ctx);
				return { kind: "json", value: { subagent: jsonValueOf(subagent) } };
			}),
			"POST /api/sessions/:id/subagents/:subagentId/rerun": route(async (request, ctx) => {
				const conversation = await ctx.get(SessionConversation, { id: request.params.id ?? "" });
				const result = await conversation.rerunSubagent({ id: request.params.subagentId ?? "" }, ctx);
				return { kind: "json", value: { id: result.id } };
			}),
			"DELETE /api/sessions/:id/subagents/:subagentId": route(async (request, ctx) => {
				const conversation = await ctx.get(SessionConversation, { id: request.params.id ?? "" });
				const removed = await conversation.removeSubagent({ id: request.params.subagentId ?? "" }, ctx);
				return { kind: "json", value: { removed } };
			}),
			"POST /api/sessions/:id/workflow-runs/:runId/stop": route(async (request, ctx) => {
				const conversation = await ctx.get(SessionConversation, { id: request.params.id ?? "" });
				const stopped = await conversation.stopWorkflowRun({ id: request.params.runId ?? "" }, ctx);
				return { kind: "json", value: { stopped } };
			}),
		},
	});
});
