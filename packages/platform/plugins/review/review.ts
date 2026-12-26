/**
 * Review model helpers: parse the two diff formats the desktop already has
 * (git unified diffs, and the edit tool's display diff), and derive the files
 * changed in the latest turn straight from the transcript.
 */

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ToolResultMessage } from "@earendil-works/pi-ai";

export type GitFileStatus = "modified" | "added" | "deleted" | "renamed" | "untracked";

export interface GitFileChange {
	readonly path: string;
	readonly status: GitFileStatus;
	readonly staged: boolean;
}

export interface GitStatus {
	readonly branch: { readonly name: string; readonly ahead: number; readonly behind: number } | null;
	readonly staged: GitFileChange[];
	readonly unstaged: GitFileChange[];
	readonly untracked: GitFileChange[];
}


export type ReviewScope = "turn" | "working" | "branch";
export type ReviewDiffStyle = "split" | "unified";

export interface DiffLine {
	kind: "add" | "del" | "ctx" | "hunk";
	/** Code text without the diff marker. Hunk lines carry the raw `@@` header. */
	text: string;
	oldNo?: number;
	newNo?: number;
}

export interface ReviewFile {
	path: string;
	added: number;
	removed: number;
	lines: DiffLine[];
	/** Where the diff came from: an agent edit in the last turn, or git. */
	source: "turn" | "git";
	/** For git working-tree diffs: whether this came from the index. */
	staged?: boolean;
	status?: GitFileChange["status"];
}

/** Line number a comment on `line` anchors to. */
export function lineAnchor(line: DiffLine): number | undefined {
	return line.newNo ?? line.oldNo;
}

/** Parse a standard git unified diff (`git diff` output). */
export function parseUnifiedDiff(raw: string): { lines: DiffLine[]; added: number; removed: number } {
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
		if (rawLine.startsWith("\\")) continue; // "\ No newline at end of file"
		if (rawLine.startsWith("diff --git") || rawLine.startsWith("index ")) {
			inHunk = false;
			continue;
		}
		const marker = rawLine[0];
		const text = rawLine.length > 0 ? rawLine.slice(1) : "";
		if (marker === "+") {
			lines.push({ kind: "add", text, newNo });
			newNo = newNo !== undefined ? newNo + 1 : undefined;
			added++;
		} else if (marker === "-") {
			lines.push({ kind: "del", text, oldNo });
			oldNo = oldNo !== undefined ? oldNo + 1 : undefined;
			removed++;
		} else {
			// A context line (leading space), or an empty trailing line we skip.
			if (rawLine.length === 0) continue;
			lines.push({ kind: "ctx", text, oldNo, newNo });
			oldNo = oldNo !== undefined ? oldNo + 1 : undefined;
			newNo = newNo !== undefined ? newNo + 1 : undefined;
		}
	}
	return { lines, added, removed };
}

/**
 * Parse the edit tool's display diff (`details.diff`): each row is a marker
 * (`+`, `-` or space), a right-aligned line number, a space, then the line.
 * Mirrors EditDiff's parser so both surfaces agree on what a row means.
 */
export function parseDisplayDiff(raw: string): { lines: DiffLine[]; added: number; removed: number } {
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
			added++;
		} else if (marker === "-") {
			lines.push({ kind: "del", text, oldNo: numbered ? lineNum : undefined });
			removed++;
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

/** A whole file rendered as added lines (new or untracked file). */
export function addedFileDiff(content: string): { lines: DiffLine[]; added: number; removed: number } {
	const rows = content.split("\n");
	// A trailing newline produces one empty final row; drop it so the count
	// matches the editor's line count.
	if (rows.length > 1 && rows.at(-1) === "") rows.pop();
	const lines: DiffLine[] = rows.map((text, index) => ({
		kind: "add",
		text,
		newNo: index + 1,
	}));
	return { lines, added: rows.length, removed: 0 };
}

const EDIT_TOOL_NAMES = new Set(["edit", "write", "multi_edit", "str_replace_based_edit_tool"]);

function toolPath(args: Record<string, unknown>): string {
	const value = args.file_path ?? args.path;
	return typeof value === "string" ? value : "";
}

interface EditToolDetails {
	diff?: unknown;
}

/**
 * Files changed in the latest turn: every successful edit/write tool call
 * after the last user message, with edits to the same file merged in order.
 */
export function collectLastTurnChanges(messages: AgentMessage[]): ReviewFile[] {
	let lastUser = -1;
	for (let i = messages.length - 1; i >= 0; i--) {
		if (messages[i].role === "user") {
			lastUser = i;
			break;
		}
	}
	const turn = lastUser >= 0 ? messages.slice(lastUser + 1) : messages;
	if (turn.length === 0) return [];

	const results = new Map<string, ToolResultMessage>();
	for (const message of turn) {
		if (message.role !== "toolResult") continue;
		const result = message as ToolResultMessage;
		if (result.toolCallId) results.set(result.toolCallId, result);
	}

	const byPath = new Map<string, ReviewFile>();
	for (const message of turn) {
		if (message.role !== "assistant") continue;
		const parts = Array.isArray(message.content) ? message.content : [];
		for (const part of parts) {
			if (part.type !== "toolCall") continue;
			const call = part as unknown as {
				id?: string;
				name: string;
				arguments: Record<string, unknown>;
			};
			if (!EDIT_TOOL_NAMES.has(call.name)) continue;
			const result = call.id ? results.get(call.id) : undefined;
			if (!result || result.isError) continue;
			const path = toolPath(call.arguments ?? {});
			if (!path) continue;

			const details = result.details as EditToolDetails | undefined;
			let parsed: { lines: DiffLine[]; added: number; removed: number } | undefined;
			if (typeof details?.diff === "string" && details.diff.trim().length > 0) {
				parsed = parseDisplayDiff(details.diff);
			} else if (call.name === "write" && typeof call.arguments.content === "string") {
				parsed = addedFileDiff(call.arguments.content);
			}
			if (!parsed || parsed.lines.length === 0) continue;

			const existing = byPath.get(path);
			if (existing) {
				existing.lines.push(...parsed.lines);
				existing.added += parsed.added;
				existing.removed += parsed.removed;
			} else {
				byPath.set(path, {
					path,
					added: parsed.added,
					removed: parsed.removed,
					lines: [...parsed.lines],
					source: "turn",
				});
			}
		}
	}
	return [...byPath.values()];
}

/**
 * Split a multi-file unified diff (as returned by `git branch_diff`) into one
 * ReviewFile per `diff --git` section.
 */
export function parseBranchDiff(raw: string): ReviewFile[] {
	const files: ReviewFile[] = [];
	const sections = raw.split(/^diff --git /m).slice(1);
	for (const section of sections) {
		const body = `diff --git ${section}`;
		const lines = body.split("\n");
		let path = "";
		let deleted = false;
		for (const line of lines) {
			if (line.startsWith("+++ /dev/null")) {
				deleted = true;
				continue;
			}
			if (line.startsWith("+++ b/")) {
				path = line.slice(6);
				break;
			}
			if (line.startsWith("+++ ")) {
				path = line.slice(4);
				break;
			}
		}
		if (!path) {
			for (const line of lines) {
				if (line.startsWith("--- a/")) {
					path = line.slice(6);
					break;
				}
			}
		}
		if (!path) {
			const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(lines[0] ?? "");
			path = match?.[2] ?? match?.[1] ?? "";
		}
		if (!path) continue;
		const parsed = parseUnifiedDiff(body);
		if (parsed.lines.length === 0) continue; // binary or mode-only change
		files.push({
			path,
			added: parsed.added,
			removed: parsed.removed,
			lines: parsed.lines,
			source: "git",
			staged: false,
			status: deleted ? "deleted" : "modified",
		});
	}
	return files;
}

/** Load the uncommitted change set (staged, unstaged, untracked) as diffs. */
export async function loadWorkingReviewFiles(
	projectPath: string,
	git: {
		status: (cwd: string) => Promise<GitStatus>;
		diff: (cwd: string, path: string, staged?: boolean) => Promise<string>;
		readTextFile?: (path: string) => Promise<string>;
	},
	maxFiles = 24,
): Promise<ReviewFile[]> {
	const status = await git.status(projectPath);
	const entries: Array<{ change: GitFileChange; staged: boolean }> = [];
	const seen = new Set<string>();
	for (const change of status.unstaged) {
		if (!seen.has(change.path)) {
			seen.add(change.path);
			entries.push({ change, staged: false });
		}
	}
	for (const change of status.staged) {
		if (!seen.has(change.path)) {
			seen.add(change.path);
			entries.push({ change, staged: true });
		}
	}
	for (const change of status.untracked) {
		if (!seen.has(change.path)) {
			seen.add(change.path);
			entries.push({ change, staged: false });
		}
	}

	const files: ReviewFile[] = [];
	for (const { change, staged } of entries.slice(0, maxFiles)) {
		try {
			if (change.status === "untracked") {
				const absolute = `${projectPath.replace(/[\\/]$/, "")}/${change.path}`;
				if (git.readTextFile === undefined) continue;
				const content = await git.readTextFile(absolute);
				const parsed = addedFileDiff(content);
				files.push({
					path: change.path,
					added: parsed.added,
					removed: 0,
					lines: parsed.lines,
					source: "git",
					staged: false,
					status: change.status,
				});
				continue;
			}
			const raw = await git.diff(projectPath, change.path, staged);
			const parsed = parseUnifiedDiff(raw);
			files.push({
				path: change.path,
				added: parsed.added,
				removed: parsed.removed,
				lines: parsed.lines,
				source: "git",
				staged,
				status: change.status,
			});
		} catch {
			// A binary or unreadable file is simply not previewed.
		}
	}
	return files;
}
