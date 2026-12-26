// The IDE plugin's server facet: platform-backed filesystem and git operations for the editor workspace (files,
// explorer, search, Quick Open, source control) so the IDE can run against a headless server or the PWA host.

import { execFile, spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Dirent } from "node:fs";
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { promisify } from "node:util";
import { defineFacet, type JsonValue } from "@earendil-works/a-coder-platform/v1";
import {
	cancelAgentPrediction,
	generateAgentCommitMessage,
	readAgentPredictionSettings,
	requestAgentPrediction,
} from "@earendil-works/pi-coding-agent/inference";
import { Http, type HttpRoute, type HttpResponse } from "@earendil-works/a-coder-platform/v1/server";

const execFileAsync = promisify(execFile);

type GitFileStatus = "modified" | "added" | "deleted" | "renamed" | "untracked";
type GitFileChange = { readonly path: string; readonly status: GitFileStatus; readonly staged: boolean };
type GitStatus = {
	readonly branch: { readonly name: string; readonly ahead: number; readonly behind: number } | null;
	readonly staged: GitFileChange[];
	readonly unstaged: GitFileChange[];
	readonly untracked: GitFileChange[];
};
type IdeDirEntry = { readonly path: string; readonly name: string; readonly is_dir: boolean };
type WorkspaceMatch = { readonly path: string; readonly line: number; readonly text: string };

const INDEX_SKIP_DIRS = new Set([
	".git",
	"node_modules",
	"target",
	"dist",
	"build",
	".next",
	".cache",
	".turbo",
	"out",
	".venv",
	"venv",
	"__pycache__",
	".gradle",
	"vendor",
	"coverage",
	".idea",
	".vscode-test",
]);
const INDEX_MAX_FILES = 20_000;
const INDEX_MAX_DEPTH = 16;
const SEARCH_SKIP_DIRS = new Set([
	".git",
	"node_modules",
	"target",
	"dist",
	"build",
	".next",
	".cache",
	".turbo",
	"out",
	".venv",
	"venv",
	"__pycache__",
	".gradle",
	"vendor",
	"coverage",
]);
const SEARCH_MAX_FILE_BYTES = 512 * 1024;
const SEARCH_MAX_MATCHES = 200;
const SEARCH_MAX_FILES = 6000;
const STAGED_DIFF_LIMIT = 24_000;

const MIME_TYPES: Record<string, string> = {
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
	".svg": "image/svg+xml",
	".pdf": "application/pdf",
	".html": "text/html",
	".htm": "text/html",
	".css": "text/css",
	".js": "text/javascript",
	".mjs": "text/javascript",
	".json": "application/json",
	".md": "text/markdown",
	".txt": "text/plain",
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

function requiredString(body: Record<string, unknown>, key: string): string {
	const value = body[key];
	if (typeof value !== "string" || value.trim() === "") throw new Error(`${key} is required`);
	return value;
}

function optionalString(body: Record<string, unknown>, key: string): string | undefined {
	const value = body[key];
	if (value === undefined) return undefined;
	if (typeof value !== "string") throw new Error(`${key} must be a string`);
	return value;
}

function optionalBoolean(body: Record<string, unknown>, key: string): boolean | undefined {
	const value = body[key];
	if (value === undefined) return undefined;
	if (typeof value !== "boolean") throw new Error(`${key} must be a boolean`);
	return value;
}

async function ensureDir(path: string): Promise<void> {
	const info = await stat(path).catch(() => undefined);
	if (info === undefined || !info.isDirectory()) throw new Error(`Directory does not exist: ${path}`);
}

async function git(cwd: string, args: readonly string[]): Promise<string> {
	await ensureDir(cwd);
	try {
		const { stdout } = await execFileAsync("git", [...args], {
			cwd,
			timeout: 30_000,
			maxBuffer: 16 * 1024 * 1024,
		});
		return stdout;
	} catch (error) {
		const record = error as { readonly stdout?: string; readonly stderr?: string; readonly message?: string };
		const parts = [record.stdout?.trim(), record.stderr?.trim()].filter((part): part is string => !!part);
		throw new Error(parts.length > 0 ? parts.join("\n") : (record.message ?? "git command failed"));
	}
}

function mapStatus(code: string): GitFileStatus | undefined {
	if (code === "M") return "modified";
	if (code === "A" || code === "C") return "added";
	if (code === "D") return "deleted";
	if (code === "R") return "renamed";
	if (code === "T" || code === "U") return "modified";
	return undefined;
}

function parseStatus(raw: string): GitStatus {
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

async function listDir(path: string): Promise<IdeDirEntry[]> {
	await ensureDir(path);
	const entries = await readdir(path, { withFileTypes: true });
	const out: IdeDirEntry[] = [];
	for (const entry of entries) {
		if (entry.name === ".DS_Store") continue;
		out.push({
			path: join(path, entry.name),
			name: entry.name,
			is_dir: entry.isDirectory(),
		});
	}
	out.sort((a, b) => Number(b.is_dir) - Number(a.is_dir) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
	return out;
}

async function indexWorkspace(root: string): Promise<string[]> {
	await ensureDir(root);
	const out: string[] = [];
	const walk = async (dir: string, depth: number): Promise<void> => {
		if (depth >= INDEX_MAX_DEPTH || out.length >= INDEX_MAX_FILES) return;
		let entries: Dirent<string>[];
		try {
			entries = await readdir(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (out.length >= INDEX_MAX_FILES) return;
			if (entry.name === ".DS_Store") continue;
			const full = join(dir, entry.name);
			if (entry.isDirectory()) {
				if (INDEX_SKIP_DIRS.has(entry.name)) continue;
				await walk(full, depth + 1);
			} else if (entry.isFile()) {
				out.push(full.slice(root.length).replace(/^[/\\]+/, "").replace(/\\/g, "/"));
			}
		}
	};
	await walk(root, 0);
	return out;
}

function lineMatches(line: string, needle: string, caseSensitive: boolean, wholeWord: boolean): boolean {
	const haystack = caseSensitive ? line : line.toLowerCase();
	const target = caseSensitive ? needle : needle.toLowerCase();
	if (!wholeWord) return haystack.includes(target);
	let from = 0;
	while (from <= haystack.length - target.length) {
		const index = haystack.indexOf(target, from);
		if (index < 0) return false;
		const before = index === 0 ? undefined : haystack[index - 1];
		const after = index + target.length >= haystack.length ? undefined : haystack[index + target.length];
		const boundary = (char: string | undefined): boolean => char === undefined || !/[A-Za-z0-9_]/.test(char);
		if (boundary(before) && boundary(after)) return true;
		from = index + 1;
	}
	return false;
}

async function searchWorkspace(
	root: string,
	query: string,
	caseSensitive: boolean,
	wholeWord: boolean,
): Promise<WorkspaceMatch[]> {
	await ensureDir(root);
	const needle = query.trim();
	if (needle === "") return [];
	const matches: WorkspaceMatch[] = [];
	let filesScanned = 0;
	const walk = async (dir: string, depth: number): Promise<void> => {
		if (depth > 8 || filesScanned >= SEARCH_MAX_FILES || matches.length >= SEARCH_MAX_MATCHES) return;
		let entries: Dirent<string>[];
		try {
			entries = await readdir(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (matches.length >= SEARCH_MAX_MATCHES || filesScanned >= SEARCH_MAX_FILES) return;
			const full = join(dir, entry.name);
			if (entry.isDirectory()) {
				if (SEARCH_SKIP_DIRS.has(entry.name)) continue;
				await walk(full, depth + 1);
				continue;
			}
			if (!entry.isFile()) continue;
			const info = await stat(full).catch(() => undefined);
			if (info === undefined || info.size > SEARCH_MAX_FILE_BYTES) continue;
			filesScanned += 1;
			let text: string;
			try {
				text = await readFile(full, "utf8");
			} catch {
				continue;
			}
			if (text.includes("\u0000")) continue;
			const relative = full.slice(root.length).replace(/^[/\\]+/, "").replace(/\\/g, "/");
			const lines = text.split("\n");
			for (let index = 0; index < lines.length; index += 1) {
				const line = lines[index]!;
				if (!lineMatches(line, needle, caseSensitive, wholeWord)) continue;
				matches.push({ path: relative, line: index + 1, text: line.trim().slice(0, 200) });
				if (matches.length >= SEARCH_MAX_MATCHES) return;
			}
		}
	};
	await walk(root, 0);
	return matches;
}

async function gitBranchBase(cwd: string): Promise<{ readonly ref: string; readonly label: string | null }> {
	const upstream = await git(cwd, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]).catch(() => "");
	if (upstream.trim() !== "") return { ref: upstream.trim(), label: upstream.trim() };
	for (const candidate of ["origin/HEAD", "origin/main", "origin/master", "main", "master"]) {
		const exists = await git(cwd, ["rev-parse", "--verify", "--quiet", candidate]).catch(() => undefined);
		if (exists === undefined) continue;
		const label = await git(cwd, ["rev-parse", "--abbrev-ref", candidate]).catch(() => "");
		return { ref: candidate, label: label.trim() || candidate };
	}
	return { ref: "HEAD", label: null };
}

async function gitBranchDiff(cwd: string): Promise<{ base: string | null; diff: string }> {
	const base = await gitBranchBase(cwd);
	const mergeBase = await git(cwd, ["merge-base", base.ref, "HEAD"]).catch(() => "");
	const from = mergeBase.trim() !== "" ? mergeBase.trim() : base.ref;
	const diff = await git(cwd, ["diff", "--no-color", "--no-ext-diff", from]);
	return { base: base.label, diff };
}

function mimeOf(path: string): string {
	return MIME_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
}

function reveal(path: string): void {
	if (path.trim() === "") throw new Error("Path is empty.");
	if (process.platform === "darwin") {
		spawn("open", ["-R", path], { detached: true, stdio: "ignore" }).unref();
	} else if (process.platform === "win32") {
		spawn("explorer", [`/select,${path}`], { detached: true, stdio: "ignore" }).unref();
	} else {
		spawn("xdg-open", [path], { detached: true, stdio: "ignore" }).unref();
	}
}


type PtySession = {
	readonly id: number;
	readonly child: ChildProcessWithoutNullStreams;
	readonly chunks: { readonly seq: number; readonly data: string }[];
	exitCode: number | null;
	waiters: Array<() => void>;
};

let nextPtyId = 1;
const ptySessions = new Map<number, PtySession>();

function ptyNotify(session: PtySession): void {
	for (const wake of session.waiters.splice(0)) wake();
}

function spawnPty(cwd: string): number {
	await0(cwd);
	const shell = process.env.SHELL || "/bin/sh";
	const options = {
		cwd,
		env: { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor" },
	};
	const hasPython = spawnSync("python3", ["--version"], { stdio: "ignore" }).status === 0;
	const child =
		process.platform === "win32"
			? spawn(process.env.ComSpec || "cmd.exe", [], options)
			: hasPython
				? spawn("python3", ["-c", "import pty, sys; pty.spawn([sys.argv[1]])", shell], options)
				: process.platform === "darwin"
					? spawn("script", ["-q", "/dev/null", shell], options)
					: spawn("script", ["-qefc", shell, "/dev/null"], options);
	const id = nextPtyId++;
	const session: PtySession = { id, child, chunks: [], exitCode: null, waiters: [] };
	ptySessions.set(id, session);
	let buffer = "";
	child.stdout.setEncoding("utf8");
	child.stdout.on("data", (chunk: string) => {
		buffer += chunk;
		if (buffer !== "") {
			session.chunks.push({ seq: session.chunks.length, data: buffer });
			buffer = "";
			if (session.chunks.length > 500) session.chunks.splice(0, session.chunks.length - 500);
			ptyNotify(session);
		}
	});
	child.stderr.setEncoding("utf8");
	child.stderr.on("data", (chunk: string) => {
		session.chunks.push({ seq: session.chunks.length, data: chunk });
		ptyNotify(session);
	});
	child.on("exit", (code) => {
		session.exitCode = code ?? 0;
		ptyNotify(session);
	});
	child.on("error", () => {
		session.exitCode = 1;
		ptyNotify(session);
	});
	return id;
}

function await0(cwd: string): void {
	// Synchronous guard; actual existence is checked by spawn's cwd error.
	if (cwd.trim() === "") throw new Error("cwd is required");
}

export default defineFacet((_host, self) => {
	self.contribute(Http, {
		routes: {
			"POST /api/ide/pty/spawn": route(async (request) => {
				const cwd = requiredString(bodyObject(await request.json()), "cwd");
				await ensureDir(cwd);
				return { kind: "json", value: { id: spawnPty(cwd) } };
			}),
			"POST /api/ide/pty/write": route(async (request) => {
				const body = bodyObject(await request.json());
				const id = typeof body.id === "number" ? body.id : Number(body.id);
				const data = body.data;
				if (typeof data !== "string") throw new Error("data must be a string");
				const session = ptySessions.get(id);
				if (session === undefined) throw new Error("pty session not found");
				session.child.stdin.write(data);
				return { kind: "json", value: { ok: true } };
			}),
			"POST /api/ide/pty/resize": route(async (request) => {
				const body = bodyObject(await request.json());
				const id = typeof body.id === "number" ? body.id : Number(body.id);
				if (!ptySessions.has(id)) throw new Error("pty session not found");
				return { kind: "json", value: { ok: true } };
			}),
			"POST /api/ide/pty/kill": route(async (request) => {
				const body = bodyObject(await request.json());
				const id = typeof body.id === "number" ? body.id : Number(body.id);
				const session = ptySessions.get(id);
				if (session === undefined) return { kind: "json", value: { ok: true } };
				session.child.kill();
				ptySessions.delete(id);
				return { kind: "json", value: { ok: true } };
			}),
			"GET /api/ide/pty/output": route(async (request) => {
				const id = Number.parseInt(request.query.get("id") ?? "", 10);
				const after = Number.parseInt(request.query.get("after") ?? "0", 10);
				const waitMs = Math.min(25_000, Math.max(0, Number.parseInt(request.query.get("wait") ?? "0", 10)));
				const session = ptySessions.get(id);
				if (session === undefined) throw new Error("pty session not found");
				const hasNew = (): boolean => session.chunks.some((chunk) => chunk.seq >= after) || session.exitCode !== null;
				if (!hasNew() && waitMs > 0) {
					await new Promise<void>((resolve) => {
						const timer = setTimeout(resolve, waitMs);
						session.waiters.push(() => {
							clearTimeout(timer);
							resolve();
						});
					});
				}
				const chunks = session.chunks.filter((chunk) => chunk.seq >= after);
				return {
					kind: "json",
					value: {
						chunks,
						next: session.chunks.length,
						exitCode: session.exitCode,
					},
				};
			}),
			"POST /api/ide/files/read": route(async (request) => {
				const path = requiredString(bodyObject(await request.json()), "path");
				return { kind: "json", value: { content: await readFile(path, "utf8") } };
			}),
			"GET /api/ide/files/raw": route(async (request) => {
				const path = (request.query.get("path") ?? "").trim();
				if (path === "") throw new Error("path is required");
				const info = await stat(path);
				if (!info.isFile()) throw new Error("path is not a file");
				return {
					kind: "bytes",
					mime: mimeOf(path),
					size: info.size,
					inline: true,
					download: basename(path),
					read: async (offset, length) => {
						const handle = await open(path, "r");
						try {
							const buffer = Buffer.alloc(length);
							const result = await handle.read(buffer, 0, length, offset);
							return new Uint8Array(buffer.buffer, buffer.byteOffset, result.bytesRead);
						} finally {
							await handle.close();
						}
					},
				};
			}),
			"POST /api/ide/files/read-base64": route(async (request) => {
				const path = requiredString(bodyObject(await request.json()), "path");
				const buffer = await readFile(path);
				return {
					kind: "json",
					value: { content: buffer.toString("base64"), mimeType: mimeOf(path) },
				};
			}),
			"POST /api/ide/files/write": route(async (request) => {
				const body = bodyObject(await request.json());
				const path = requiredString(body, "path");
				const content = body.content;
				if (typeof content !== "string") throw new Error("content must be a string");
				await mkdir(join(path, ".."), { recursive: true });
				await writeFile(path, content, "utf8");
				return { kind: "json", value: { ok: true } };
			}),
			"POST /api/ide/files/write-base64": route(async (request) => {
				const body = bodyObject(await request.json());
				const path = requiredString(body, "path");
				const content = body.content;
				if (typeof content !== "string") throw new Error("content must be a string");
				await mkdir(join(path, ".."), { recursive: true });
				await writeFile(path, Buffer.from(content, "base64"));
				return { kind: "json", value: { ok: true } };
			}),
			"POST /api/ide/files/info": route(async (request) => {
				const path = requiredString(bodyObject(await request.json()), "path");
				const info = await stat(path);
				return { kind: "json", value: { size: info.size, mimeType: mimeOf(path) } };
			}),
			"POST /api/ide/files/list-dir": route(async (request) => {
				const path = requiredString(bodyObject(await request.json()), "path");
				return { kind: "json", value: { entries: await listDir(path) } as unknown as JsonValue };
			}),
			"POST /api/ide/files/list": route(async (request) => {
				const body = bodyObject(await request.json());
				const cwd = requiredString(body, "cwd");
				const extension = optionalString(body, "extension");
				const maxResults = typeof body.maxResults === "number" ? body.maxResults : 200;
				const maxDepth = typeof body.maxDepth === "number" ? body.maxDepth : 5;
				await ensureDir(cwd);
				const files = await indexWorkspace(cwd);
				const filtered = files.filter((file) => {
					if (extension !== undefined && extension !== "" && !file.endsWith(extension)) return false;
					return file.split("/").length <= maxDepth;
				});
				return { kind: "json", value: { files: filtered.slice(0, Math.max(1, maxResults)) } };
			}),
			"POST /api/ide/files/index": route(async (request) => {
				const root = requiredString(bodyObject(await request.json()), "root");
				return { kind: "json", value: { files: await indexWorkspace(root) } };
			}),
			"POST /api/ide/files/search": route(async (request) => {
				const body = bodyObject(await request.json());
				const root = requiredString(body, "root");
				const query = optionalString(body, "query") ?? "";
				const caseSensitive = optionalBoolean(body, "caseSensitive") ?? false;
				const wholeWord = optionalBoolean(body, "wholeWord") ?? false;
				return {
					kind: "json",
					value: { matches: await searchWorkspace(root, query, caseSensitive, wholeWord) } as unknown as JsonValue,
				};
			}),
			"POST /api/ide/files/create-dir": route(async (request) => {
				const path = requiredString(bodyObject(await request.json()), "path");
				await mkdir(path, { recursive: true });
				return { kind: "json", value: { ok: true } };
			}),
			"POST /api/ide/files/create-file": route(async (request) => {
				const path = requiredString(bodyObject(await request.json()), "path");
				await mkdir(join(path, ".."), { recursive: true });
				try {
					await writeFile(path, "", { flag: "wx" });
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error(`Already exists: ${path}`);
					throw error;
				}
				return { kind: "json", value: { ok: true } };
			}),
			"POST /api/ide/files/delete": route(async (request) => {
				const body = bodyObject(await request.json());
				const path = requiredString(body, "path");
				const isDir = optionalBoolean(body, "isDir") ?? false;
				await rm(path, { recursive: isDir, force: false });
				return { kind: "json", value: { ok: true } };
			}),
			"POST /api/ide/files/rename": route(async (request) => {
				const body = bodyObject(await request.json());
				const from = requiredString(body, "from");
				const to = requiredString(body, "to");
				await rename(from, to);
				return { kind: "json", value: { ok: true } };
			}),
			"POST /api/ide/files/reveal": route(async (request) => {
				const path = requiredString(bodyObject(await request.json()), "path");
				reveal(path);
				return { kind: "json", value: { ok: true } };
			}),
			"POST /api/ide/files/open": route(async (request) => {
				const path = requiredString(bodyObject(await request.json()), "path");
				if (process.platform === "darwin") spawn("open", [path], { detached: true, stdio: "ignore" }).unref();
				else if (process.platform === "win32") spawn("cmd", ["/c", "start", "", path], { detached: true, stdio: "ignore" }).unref();
				else spawn("xdg-open", [path], { detached: true, stdio: "ignore" }).unref();
				return { kind: "json", value: { ok: true } };
			}),
			"POST /api/ide/git/status": route(async (request) => {
				const cwd = requiredString(bodyObject(await request.json()), "cwd");
				const raw = await git(cwd, ["status", "--porcelain=v1", "--branch", "--untracked-files=normal"]);
				return { kind: "json", value: { status: parseStatus(raw) } as unknown as JsonValue };
			}),
			"POST /api/ide/git/stage": route(async (request) => {
				const body = bodyObject(await request.json());
				const cwd = requiredString(body, "cwd");
				const paths = body.paths;
				if (!Array.isArray(paths) || paths.some((entry) => typeof entry !== "string")) {
					throw new Error("paths must be a string array");
				}
				if (paths.length > 0) await git(cwd, ["add", "--", ...(paths as string[])]);
				return { kind: "json", value: { ok: true } };
			}),
			"POST /api/ide/git/unstage": route(async (request) => {
				const body = bodyObject(await request.json());
				const cwd = requiredString(body, "cwd");
				const paths = body.paths;
				if (!Array.isArray(paths) || paths.some((entry) => typeof entry !== "string")) {
					throw new Error("paths must be a string array");
				}
				if (paths.length > 0) await git(cwd, ["reset", "HEAD", "--", ...(paths as string[])]);
				return { kind: "json", value: { ok: true } };
			}),
			"POST /api/ide/git/discard": route(async (request) => {
				const body = bodyObject(await request.json());
				const cwd = requiredString(body, "cwd");
				const path = requiredString(body, "path");
				await git(cwd, ["checkout", "--", path]);
				return { kind: "json", value: { ok: true } };
			}),
			"POST /api/ide/git/staged-diff": route(async (request) => {
				const body = bodyObject(await request.json());
				const cwd = requiredString(body, "cwd");
				const limit = typeof body.limit === "number" && Number.isFinite(body.limit) ? Math.max(0, body.limit) : STAGED_DIFF_LIMIT;
				const statText = await git(cwd, ["diff", "--cached", "--stat"]);
				const raw = await git(cwd, ["diff", "--cached"]);
				if (Buffer.byteLength(raw, "utf8") <= limit) {
					return { kind: "json", value: { stat: statText.trim(), diff: raw, truncated: false } };
				}
				const sliced = Buffer.from(raw, "utf8").subarray(0, limit).toString("utf8");
				return { kind: "json", value: { stat: statText.trim(), diff: `${sliced}\n... [diff truncated]`, truncated: true } };
			}),
			"GET /api/ide/prediction-settings": route(async (request) => {
				const cwd = (request.query.get("cwd") ?? "").trim();
				const settings = await readAgentPredictionSettings(cwd === "" ? undefined : cwd);
				return { kind: "json", value: { ...settings } as unknown as JsonValue };
			}),
			"POST /api/ide/prediction": route(async (request) => {
				const body = bodyObject(await request.json());
				const text = requiredString(body, "text");
				const cursorOffset = body.cursorOffset;
				if (typeof cursorOffset !== "number" || !Number.isFinite(cursorOffset)) {
					throw new Error("cursorOffset must be a number");
				}
				const model = optionalString(body, "model");
				const requestToken = optionalString(body, "requestToken");
				const cwd = optionalString(body, "cwd");
				const maxTokens = typeof body.maxTokens === "number" ? body.maxTokens : undefined;
				const timeoutMs = typeof body.timeoutMs === "number" ? body.timeoutMs : undefined;
				const suffixLimit = typeof body.suffixLimit === "number" ? body.suffixLimit : undefined;
				const result = await requestAgentPrediction({
					text,
					cursorOffset,
					...(model === undefined ? {} : { model }),
					...(requestToken === undefined ? {} : { requestToken }),
					...(cwd === undefined ? {} : { cwd }),
					...(maxTokens === undefined ? {} : { maxTokens }),
					...(timeoutMs === undefined ? {} : { timeoutMs }),
					...(suffixLimit === undefined ? {} : { suffixLimit }),
				});
				return { kind: "json", value: { ...result } as unknown as JsonValue };
			}),
			"POST /api/ide/prediction/cancel": route(async (request) => {
				const body = bodyObject(await request.json());
				const requestToken = requiredString(body, "requestToken");
				return { kind: "json", value: { cancelled: cancelAgentPrediction(requestToken) } };
			}),
			"POST /api/ide/commit-message": route(async (request) => {
				const body = bodyObject(await request.json());
				const stat = requiredString(body, "stat");
				const diff = requiredString(body, "diff");
				const model = optionalString(body, "model");
				const cwd = optionalString(body, "cwd");
				const result = await generateAgentCommitMessage({
					stat,
					diff,
					...(model === undefined ? {} : { model }),
					...(cwd === undefined ? {} : { cwd }),
				});
				return { kind: "json", value: { message: result.message } };
			}),
			"POST /api/ide/git/commit": route(async (request) => {
				const body = bodyObject(await request.json());
				const cwd = requiredString(body, "cwd");
				const message = requiredString(body, "message").trim();
				const amend = optionalBoolean(body, "amend") ?? false;
				await git(cwd, ["commit", ...(amend ? ["--amend"] : []), "-m", message]);
				const hash = (await git(cwd, ["rev-parse", "--short", "HEAD"])).trim();
				return { kind: "json", value: { hash } };
			}),
			"POST /api/ide/git/file-content": route(async (request) => {
				const body = bodyObject(await request.json());
				const cwd = requiredString(body, "cwd");
				const path = requiredString(body, "path");
				const rev = optionalString(body, "rev") === "index" ? "index" : "HEAD";
				const spec = rev === "index" ? `:${path}` : `HEAD:${path}`;
				const content = await git(cwd, ["show", spec]).catch(() => null);
				return { kind: "json", value: { content } };
			}),
			"POST /api/ide/git/diff": route(async (request) => {
				const body = bodyObject(await request.json());
				const cwd = requiredString(body, "cwd");
				const path = requiredString(body, "path");
				const staged = optionalBoolean(body, "staged") ?? false;
				const diff = await git(cwd, ["diff", ...(staged ? ["--staged"] : []), "--no-color", "--", path]);
				return { kind: "json", value: { diff } };
			}),
			"POST /api/ide/git/branch-diff": route(async (request) => {
				const cwd = requiredString(bodyObject(await request.json()), "cwd");
				return { kind: "json", value: await gitBranchDiff(cwd) };
			}),
		},
	});
});
