// The Review plugin's server facet: git status/diff/branch diff, safe text reads, latest-turn edit extraction from
// the platform session store, and persisted review comments. All routes are owner-authenticated platform routes.

import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, stat, writeFile, rename } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { AppInfo, defineFacet, type JsonValue } from "@earendil-works/a-coder-platform/v1";
import { Http, type HttpRoute, type HttpResponse } from "@earendil-works/a-coder-platform/v1/server";

const execFileAsync = promisify(execFile);

type GitFileStatus = "modified" | "added" | "deleted" | "renamed" | "untracked";

type GitFileChange = {
	readonly path: string;
	readonly status: GitFileStatus;
	readonly staged: boolean;
};

type GitStatus = {
	readonly branch: { readonly name: string; readonly ahead: number; readonly behind: number } | null;
	readonly staged: GitFileChange[];
	readonly unstaged: GitFileChange[];
	readonly untracked: GitFileChange[];
};

type ReviewComment = {
	readonly id: string;
	readonly projectPath: string;
	readonly path: string;
	readonly line: number;
	readonly body: string;
	readonly createdAt: number;
	readonly resolved: boolean;
};

type DiffLine = {
	readonly kind: "add" | "del" | "ctx" | "hunk";
	readonly text: string;
	readonly oldNo?: number;
	readonly newNo?: number;
};

type ReviewFile = {
	readonly path: string;
	readonly added: number;
	readonly removed: number;
	readonly lines: DiffLine[];
	readonly source: "turn" | "git";
	readonly staged?: boolean;
	readonly status?: GitFileStatus;
};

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

function bodyObject(value: unknown): Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		throw new Error("expected a JSON object");
	}
	return value as Record<string, unknown>;
}

async function git(cwd: string, args: readonly string[]): Promise<string> {
	try {
		const info = await stat(cwd);
		if (!info.isDirectory()) throw new Error(`Not a directory: ${cwd}`);
	} catch (error) {
		if (error instanceof Error && error.message.startsWith("Not a directory")) throw error;
		throw new Error(`Directory does not exist: ${cwd}`);
	}
	try {
		const { stdout } = await execFileAsync("git", [...args], {
			cwd,
			timeout: 30_000,
			maxBuffer: 8 * 1024 * 1024,
		});
		return stdout;
	} catch (error) {
		const record = error as { readonly stderr?: string; readonly message?: string };
		const stderr = (record.stderr ?? "").trim();
		throw new Error(stderr !== "" ? stderr : record.message ?? "git command failed");
	}
}

async function gitOptional(cwd: string, args: readonly string[]): Promise<string | undefined> {
	try {
		return (await git(cwd, args)).trim();
	} catch {
		return undefined;
	}
}

function mapStatus(code: string): GitFileStatus | undefined {
	switch (code) {
		case "M":
			return "modified";
		case "A":
			return "added";
		case "D":
			return "deleted";
		case "R":
			return "renamed";
		case "C":
			return "added";
		case "T":
			return "modified";
		case "U":
			return "modified";
		default:
			return undefined;
	}
}

function parseGitStatus(raw: string): GitStatus {
	let branch: GitStatus["branch"] = null;
	const staged: GitFileChange[] = [];
	const unstaged: GitFileChange[] = [];
	const untracked: GitFileChange[] = [];
	for (const line of raw.split("\n")) {
		if (line === "") continue;
		if (line.startsWith("## ")) {
			const rest = line.slice(3);
			const bracket = rest.indexOf("[");
			const namePart = (bracket >= 0 ? rest.slice(0, bracket) : rest).trim();
			const counts = bracket >= 0 ? rest.slice(bracket + 1).replace(/\]$/, "") : "";
			let name = namePart.split("...")[0]!.trim();
			name = name.replace(/^No commits yet on /, "").replace(/ \(no branch\)$/, "").trim();
			let ahead = 0;
			let behind = 0;
			for (const part of counts.split(",")) {
				const trimmed = part.trim();
				if (trimmed.startsWith("ahead ")) ahead = Number.parseInt(trimmed.slice(6), 10) || 0;
				else if (trimmed.startsWith("behind ")) behind = Number.parseInt(trimmed.slice(7), 10) || 0;
			}
			branch = { name: name === "" ? "HEAD" : name, ahead, behind };
			continue;
		}
		if (line.startsWith("!! ")) continue;
		if (line.startsWith("?? ")) {
			untracked.push({ path: line.slice(3), status: "untracked", staged: false });
			continue;
		}
		if (line.length < 4) continue;
		const x = line[0]!;
		const y = line[1]!;
		const rawPath = line.slice(3);
		const arrow = rawPath.lastIndexOf(" -> ");
		const path = arrow >= 0 ? rawPath.slice(arrow + 4) : rawPath;
		if (x !== " " && x !== "?") {
			const status = mapStatus(x);
			if (status !== undefined) staged.push({ path, status, staged: true });
		}
		if (y !== " " && y !== "?") {
			const status = mapStatus(y);
			if (status !== undefined) unstaged.push({ path, status, staged: false });
		}
	}
	return { branch, staged, unstaged, untracked };
}

async function gitStatus(cwd: string): Promise<GitStatus> {
	const raw = await git(cwd, ["status", "--porcelain=v1", "--branch", "--untracked-files=normal"]);
	return parseGitStatus(raw);
}

async function gitDiff(cwd: string, path: string, staged: boolean): Promise<string> {
	const args = ["diff", ...(staged ? ["--staged"] : []), "--no-color", "--", path];
	return await git(cwd, args);
}

async function gitBranchDiff(cwd: string): Promise<{ base: string | null; diff: string }> {
	let baseRef: string;
	let baseLabel: string | null = null;
	const upstream = await gitOptional(cwd, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]);
	if (upstream !== undefined && upstream !== "") {
		baseRef = upstream;
		baseLabel = upstream;
	} else {
		baseRef = "HEAD";
		for (const candidate of ["origin/HEAD", "origin/main", "origin/master", "main", "master"]) {
			const found = await gitOptional(cwd, ["rev-parse", "--verify", "--quiet", candidate]);
			if (found === undefined) continue;
			baseRef = candidate;
			const label = await gitOptional(cwd, ["rev-parse", "--abbrev-ref", candidate]);
			baseLabel = label !== undefined && label !== "" ? label : candidate;
			break;
		}
	}
	const mergeBase = await gitOptional(cwd, ["merge-base", baseRef, "HEAD"]);
	const diff = await git(cwd, ["diff", "--no-color", "--no-ext-diff", mergeBase !== undefined && mergeBase !== "" ? mergeBase : baseRef]);
	return { base: baseLabel, diff };
}

function parseUnifiedDiff(raw: string): { lines: DiffLine[]; added: number; removed: number } {
	const lines: DiffLine[] = [];
	let added = 0;
	let removed = 0;
	let oldNo: number | undefined;
	let newNo: number | undefined;
	let inHunk = false;
	for (const rawLine of raw.split("\n")) {
		if (rawLine.startsWith("@@")) {
			const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(rawLine);
			if (!match) continue;
			oldNo = Number(match[1]);
			newNo = Number(match[2]);
			inHunk = true;
			lines.push({ kind: "hunk", text: rawLine });
			continue;
		}
		if (!inHunk) continue;
		if (rawLine.startsWith("\\")) continue;
		if (rawLine.startsWith("diff --git") || rawLine.startsWith("index ")) {
			inHunk = false;
			continue;
		}
		const marker = rawLine[0];
		const text = rawLine.length > 0 ? rawLine.slice(1) : "";
		if (marker === "+") {
			lines.push({ kind: "add", text, newNo });
			newNo = newNo !== undefined ? newNo + 1 : undefined;
			added += 1;
		} else if (marker === "-") {
			lines.push({ kind: "del", text, oldNo });
			oldNo = oldNo !== undefined ? oldNo + 1 : undefined;
			removed += 1;
		} else if (rawLine.length > 0) {
			lines.push({ kind: "ctx", text, oldNo, newNo });
			oldNo = oldNo !== undefined ? oldNo + 1 : undefined;
			newNo = newNo !== undefined ? newNo + 1 : undefined;
		}
	}
	return { lines, added, removed };
}

function parseDisplayDiff(raw: string): { lines: DiffLine[]; added: number; removed: number } {
	const lines: DiffLine[] = [];
	let added = 0;
	let removed = 0;
	for (const rawLine of raw.split("\n")) {
		if (rawLine.length === 0) continue;
		const marker = rawLine[0] ?? " ";
		const rest = rawLine.slice(1);
		if (rest.trim() === "...") {
			lines.push({ kind: "ctx", text: "···" });
			continue;
		}
		const trimmed = rest.replace(/^\s+/, "");
		const separator = trimmed.indexOf(" ");
		const lineNumRaw = separator >= 0 ? trimmed.slice(0, separator) : trimmed;
		const text = separator >= 0 ? trimmed.slice(separator + 1) : "";
		const lineNum = Number(lineNumRaw);
		const numbered = Number.isFinite(lineNum) && lineNumRaw.length > 0;
		if (marker === "+") {
			lines.push({ kind: "add", text, newNo: numbered ? lineNum : undefined });
			added += 1;
		} else if (marker === "-") {
			lines.push({ kind: "del", text, oldNo: numbered ? lineNum : undefined });
			removed += 1;
		} else {
			lines.push({
				kind: "ctx",
				text,
				oldNo: numbered ? lineNum : undefined,
				newNo: numbered ? lineNum : undefined,
			});
		}
	}
	return { lines, added, removed };
}

function addedFileDiff(content: string): { lines: DiffLine[]; added: number; removed: number } {
	const rows = content.split("\n");
	if (rows.length > 1 && rows.at(-1) === "") rows.pop();
	const lines: DiffLine[] = rows.map((text, index) => ({ kind: "add", text, newNo: index + 1 }));
	return { lines, added: rows.length, removed: 0 };
}

const EDIT_TOOL_NAMES = new Set(["edit", "write", "multi_edit", "str_replace_based_edit_tool"]);

function collectTurnFiles(messages: readonly Record<string, unknown>[]): ReviewFile[] {
	let lastUser = -1;
	for (let index = messages.length - 1; index >= 0; index -= 1) {
		if (messages[index]!.role === "user") {
			lastUser = index;
			break;
		}
	}
	const turn = lastUser >= 0 ? messages.slice(lastUser + 1) : messages;
	const results = new Map<string, Record<string, unknown>>();
	for (const message of turn) {
		if (message.role !== "toolResult") continue;
		const id = message.toolCallId;
		if (typeof id === "string") results.set(id, message);
	}
	const byPath = new Map<string, ReviewFile>();
	for (const message of turn) {
		if (message.role !== "assistant") continue;
		const content = Array.isArray(message.content) ? message.content : [];
		for (const rawPart of content) {
			if (rawPart === null || typeof rawPart !== "object" || Array.isArray(rawPart)) continue;
			const part = rawPart as Record<string, unknown>;
			if (part.type !== "toolCall" || typeof part.name !== "string" || !EDIT_TOOL_NAMES.has(part.name)) continue;
			const id = typeof part.id === "string" ? part.id : undefined;
			const result = id === undefined ? undefined : results.get(id);
			if (result === undefined || result.isError === true) continue;
			const args =
				part.arguments !== null && typeof part.arguments === "object" && !Array.isArray(part.arguments)
					? (part.arguments as Record<string, unknown>)
					: {};
			const rawPath = args.file_path ?? args.path;
			if (typeof rawPath !== "string" || rawPath === "") continue;
			const details =
				result.details !== null && typeof result.details === "object" && !Array.isArray(result.details)
					? (result.details as Record<string, unknown>)
					: undefined;
			let parsed: { lines: DiffLine[]; added: number; removed: number } | undefined;
			if (typeof details?.diff === "string" && details.diff.trim() !== "") {
				parsed = parseDisplayDiff(details.diff);
			} else if (part.name === "write" && typeof args.content === "string") {
				parsed = addedFileDiff(args.content);
			}
			if (parsed === undefined || parsed.lines.length === 0) continue;
			const existing = byPath.get(rawPath);
			if (existing !== undefined) {
				byPath.set(rawPath, {
					...existing,
					lines: [...existing.lines, ...parsed.lines],
					added: existing.added + parsed.added,
					removed: existing.removed + parsed.removed,
				});
			} else {
				byPath.set(rawPath, {
					path: rawPath,
					added: parsed.added,
					removed: parsed.removed,
					lines: parsed.lines,
					source: "turn",
				});
			}
		}
	}
	return [...byPath.values()];
}

async function latestSessionMessages(dataDir: string, cwd: string): Promise<Record<string, unknown>[]> {
	const sessionsDir = join(dataDir, "sessions");
	let files: string[];
	try {
		files = (await readdir(sessionsDir)).filter((file) => file.endsWith(".jsonl"));
	} catch {
		return [];
	}
	let best: { readonly path: string; readonly mtime: number; readonly messages: Record<string, unknown>[] } | undefined;
	for (const file of files) {
		const filePath = join(sessionsDir, file);
		const info = await stat(filePath).catch(() => undefined);
		if (info === undefined) continue;
		let text: string;
		try {
			text = await readFile(filePath, "utf8");
		} catch {
			continue;
		}
		let sessionCwd: string | undefined;
		const messages: Record<string, unknown>[] = [];
		for (const line of text.split("\n")) {
			if (line.trim() === "") continue;
			let entry: unknown;
			try {
				entry = JSON.parse(line);
			} catch {
				continue;
			}
			if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
			const record = entry as Record<string, unknown>;
			if (record.type === "session" && typeof record.cwd === "string") sessionCwd = record.cwd;
			else if (record.type === "message" && record.message !== null && typeof record.message === "object" && !Array.isArray(record.message)) {
				messages.push(record.message as Record<string, unknown>);
			}
		}
		if (sessionCwd !== undefined && (sessionCwd === cwd || basename(sessionCwd) === basename(cwd))) {
			if (best === undefined || info.mtimeMs > best.mtime) best = { path: filePath, mtime: info.mtimeMs, messages };
		}
	}
	return best?.messages ?? [];
}

type CommentsFile = { readonly version: 1; readonly comments: ReviewComment[] };

async function readComments(path: string): Promise<CommentsFile> {
	try {
		const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
		if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
			const record = parsed as Record<string, unknown>;
			if (Array.isArray(record.comments)) {
				const comments = record.comments.filter(
					(entry): entry is ReviewComment => entry !== null && typeof entry === "object" && !Array.isArray(entry),
				);
				return { version: 1, comments };
			}
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
	}
	return { version: 1, comments: [] };
}

const commentsQueues = new Map<string, Promise<void>>();

async function mutateComments(path: string, change: (comments: ReviewComment[]) => void): Promise<ReviewComment[]> {
	const save = async (): Promise<ReviewComment[]> => {
		const current = await readComments(path);
		const next = [...current.comments];
		change(next);
		await mkdir(dirname(path), { recursive: true, mode: 0o700 });
		const temp = `${path}.${process.pid}.tmp`;
		await writeFile(temp, `${JSON.stringify({ version: 1, comments: next.slice(-500) }, null, 2)}\n`, { mode: 0o600 });
		await rename(temp, path);
		return next.slice(-500);
	};
	const previous = commentsQueues.get(path) ?? Promise.resolve();
	const run = previous.then(save, save);
	const queued = run.then(
		() => undefined,
		() => undefined,
	);
	commentsQueues.set(path, queued);
	try {
		return await run;
	} finally {
		if (commentsQueues.get(path) === queued) commentsQueues.delete(path);
	}
}

export default defineFacet((_host, self) => {
	self.contribute(Http, {
		routes: {
			"GET /api/review/git/status": route(async (request) => {
				const cwd = (request.query.get("cwd") ?? "").trim();
				if (cwd === "") throw new Error("cwd is required");
				return { kind: "json", value: { status: await gitStatus(cwd) } as unknown as JsonValue };
			}),
			"GET /api/review/git/diff": route(async (request) => {
				const cwd = (request.query.get("cwd") ?? "").trim();
				const path = request.query.get("path") ?? "";
				if (cwd === "" || path === "") throw new Error("cwd and path are required");
				const staged = request.query.get("staged") === "1" || request.query.get("staged") === "true";
				return { kind: "json", value: { diff: await gitDiff(cwd, path, staged) } };
			}),
			"GET /api/review/git/branch-diff": route(async (request) => {
				const cwd = (request.query.get("cwd") ?? "").trim();
				if (cwd === "") throw new Error("cwd is required");
				return { kind: "json", value: await gitBranchDiff(cwd) };
			}),
			"GET /api/review/read-text": route(async (request) => {
				const path = (request.query.get("path") ?? "").trim();
				if (path === "") throw new Error("path is required");
				const info = await stat(path);
				if (!info.isFile()) throw new Error("path is not a file");
				if (info.size > 2 * 1024 * 1024) throw new Error("file is too large to preview");
				return { kind: "json", value: { content: await readFile(path, "utf8") } };
			}),
			"GET /api/review/turn": route(async (request, ctx) => {
				const cwd = (request.query.get("cwd") ?? "").trim();
				if (cwd === "") throw new Error("cwd is required");
				const info = await ctx.get(AppInfo, {});
				const messages = await latestSessionMessages(info.dataDir.value, cwd);
				const files: ReviewFile[] = collectTurnFiles(messages);
				return { kind: "json", value: { files } as unknown as JsonValue };
			}),
			"GET /api/review/comments": route(async (request, ctx) => {
				const info = await ctx.get(AppInfo, {});
				const projectPath = (request.query.get("projectPath") ?? "").trim();
				const { comments } = await readComments(join(info.dataDir.value, "review-comments.json"));
				return {
					kind: "json",
					value: {
						comments: projectPath === "" ? comments : comments.filter((comment) => comment.projectPath === projectPath),
					} as unknown as JsonValue,
				};
			}),
			"POST /api/review/comments": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				if (
					typeof body.id !== "string" ||
					typeof body.projectPath !== "string" ||
					typeof body.path !== "string" ||
					typeof body.line !== "number" ||
					typeof body.body !== "string" ||
					typeof body.createdAt !== "number"
				) {
					throw new Error("invalid review comment");
				}
				const comment: ReviewComment = {
					id: body.id,
					projectPath: body.projectPath,
					path: body.path,
					line: body.line,
					body: body.body,
					createdAt: body.createdAt,
					resolved: body.resolved === true,
				};
				const info = await ctx.get(AppInfo, {});
				await mutateComments(join(info.dataDir.value, "review-comments.json"), (comments) => {
					const index = comments.findIndex((entry) => entry.id === comment.id);
					if (index >= 0) comments[index] = comment;
					else comments.push(comment);
				});
				return { kind: "json", value: { comment } as unknown as JsonValue };
			}),
			"PATCH /api/review/comments/:id": route(async (request, ctx) => {
				const id = request.params.id ?? "";
				const body = bodyObject(await request.json());
				const info = await ctx.get(AppInfo, {});
				let updated: ReviewComment | undefined;
				await mutateComments(join(info.dataDir.value, "review-comments.json"), (comments) => {
					const index = comments.findIndex((entry) => entry.id === id);
					if (index < 0) throw new Error("review comment not found");
					const current = comments[index]!;
					updated = {
						...current,
						...(typeof body.body === "string" ? { body: body.body } : {}),
						...(typeof body.resolved === "boolean" ? { resolved: body.resolved } : {}),
					};
					comments[index] = updated;
				});
				if (updated === undefined) throw new Error("review comment not found");
				return { kind: "json", value: { comment: updated } as unknown as JsonValue };
			}),
			"DELETE /api/review/comments/:id": route(async (request, ctx) => {
				const id = request.params.id ?? "";
				const info = await ctx.get(AppInfo, {});
				let existed = false;
				await mutateComments(join(info.dataDir.value, "review-comments.json"), (comments) => {
					const index = comments.findIndex((entry) => entry.id === id);
					if (index >= 0) {
						comments.splice(index, 1);
						existed = true;
					}
				});
				return { kind: "json", value: { deleted: existed, id } };
			}),
		},
	});
});
