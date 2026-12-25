// Platform routes for the IDE plugin: filesystem, git and PTY services. Mirrors the old desktop RPC surface so
// components use platformRequest instead of Tauri IPC.

import { platformRequest } from "@earendil-works/a-coder-platform/v1/web";
import type { IdeDirEntry, WorkspaceSearchMatch } from "@a-coder/desktop-host";
import type { GitBranchDiff, GitStatus, StagedDiff } from "@a-coder/desktop-host";

export interface IdePtyOutput {
	readonly id: number;
	readonly chunk: string;
}

export interface IdePtyExit {
	readonly id: number;
	readonly code?: number | null;
}

async function ideJson<T>(path: string, body: Record<string, unknown>): Promise<T> {
	const response = await platformRequest<T>("POST", path, body);
	if (response.status < 200 || response.status >= 300) {
		const raw = response.body;
		let reason: unknown;
		if (typeof raw === "string") reason = raw;
		else if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
			const record = raw as { readonly message?: unknown; readonly error?: unknown };
			reason = record.message ?? record.error;
		}
		const text = typeof reason === "string" ? reason.trim() : "";
		throw new Error(text !== "" ? text : `IDE request failed (${response.status})`);
	}
	return response.body;
}

export async function readTextFile(path: string): Promise<string> {
	return (await ideJson<{ readonly content: string }>("/api/ide/files/read", { path })).content;
}

export async function writeTextFile(path: string, content: string): Promise<void> {
	await ideJson("/api/ide/files/write", { path, content });
}

export async function fileInfo(path: string): Promise<{ readonly size: number; readonly mimeType: string }> {
	return await ideJson("/api/ide/files/info", { path });
}

export async function listDir(path: string): Promise<IdeDirEntry[]> {
	return (await ideJson<{ readonly entries: IdeDirEntry[] }>("/api/ide/files/list-dir", { path })).entries;
}

export async function indexWorkspaceFiles(root: string): Promise<string[]> {
	return (await ideJson<{ readonly files: string[] }>("/api/ide/files/index", { root })).files;
}

export async function searchWorkspace(
	root: string,
	query: string,
	options: { readonly caseSensitive?: boolean; readonly wholeWord?: boolean } = {},
): Promise<WorkspaceSearchMatch[]> {
	return (
		await ideJson<{ readonly matches: WorkspaceSearchMatch[] }>("/api/ide/files/search", {
			root,
			query,
			caseSensitive: options.caseSensitive ?? false,
			wholeWord: options.wholeWord ?? false,
		})
	).matches;
}

export async function createDirectory(path: string): Promise<void> {
	await ideJson("/api/ide/files/create-dir", { path });
}

export async function createFile(path: string): Promise<void> {
	await ideJson("/api/ide/files/create-file", { path });
}

export async function deletePath(path: string, isDir: boolean): Promise<void> {
	await ideJson("/api/ide/files/delete", { path, isDir });
}

export async function renamePath(from: string, to: string): Promise<void> {
	await ideJson("/api/ide/files/rename", { from, to });
}

export async function revealPath(path: string): Promise<void> {
	await ideJson("/api/ide/files/reveal", { path });
}

export async function openInEditor(path: string): Promise<void> {
	await ideJson("/api/ide/files/open", { path });
}

export async function gitStatus(cwd: string): Promise<GitStatus> {
	return (await ideJson<{ readonly status: GitStatus }>("/api/ide/git/status", { cwd })).status;
}

export async function gitStage(cwd: string, paths: string[]): Promise<void> {
	await ideJson("/api/ide/git/stage", { cwd, paths });
}

export async function gitUnstage(cwd: string, paths: string[]): Promise<void> {
	await ideJson("/api/ide/git/unstage", { cwd, paths });
}

export async function gitDiscard(cwd: string, path: string): Promise<void> {
	await ideJson("/api/ide/git/discard", { cwd, path });
}

export async function gitStagedDiff(cwd: string, limit?: number): Promise<StagedDiff> {
	return await ideJson<StagedDiff>("/api/ide/git/staged-diff", {
		cwd,
		...(limit === undefined ? {} : { limit }),
	});
}

export async function gitCommit(cwd: string, message: string, amend = false): Promise<string> {
	return (await ideJson<{ readonly hash: string }>("/api/ide/git/commit", { cwd, message, amend })).hash;
}

export async function gitFileContent(cwd: string, path: string, rev: "HEAD" | "index"): Promise<string | null> {
	return (await ideJson<{ readonly content: string | null }>("/api/ide/git/file-content", { cwd, path, rev })).content;
}

export async function gitDiff(cwd: string, path: string, staged = false): Promise<string> {
	return (await ideJson<{ readonly diff: string }>("/api/ide/git/diff", { cwd, path, staged })).diff;
}

export async function gitBranchDiff(cwd: string): Promise<GitBranchDiff> {
	return await ideJson<GitBranchDiff>("/api/ide/git/branch-diff", { cwd });
}

const outputListeners = new Set<(output: IdePtyOutput) => void>();
const exitListeners = new Set<(output: IdePtyExit) => void>();
const pollers = new Map<number, { after: number; stopped: boolean }>();

function emitOutput(output: IdePtyOutput): void {
	for (const listener of outputListeners) listener(output);
}

function emitExit(output: IdePtyExit): void {
	for (const listener of exitListeners) listener(output);
}

async function pollPty(id: number): Promise<void> {
	const state = pollers.get(id);
	if (state === undefined) return;
	while (!state.stopped) {
		const response = await platformRequest<{
			readonly chunks: { readonly seq: number; readonly data: string }[];
			readonly next: number;
			readonly exitCode: number | null;
		}>("GET", `/api/ide/pty/output?id=${id}&after=${state.after}&wait=1000`).catch(() => undefined);
		if (state.stopped) return;
		if (response === undefined || response.status < 200 || response.status >= 300) {
			await new Promise((resolve) => setTimeout(resolve, 500));
			continue;
		}
		for (const chunk of response.body.chunks) {
			emitOutput({ id, chunk: chunk.data });
		}
		state.after = response.body.next;
		if (response.body.exitCode !== null) {
			emitExit({ id, code: response.body.exitCode });
			pollers.delete(id);
			return;
		}
	}
}

export async function ptySpawn(cwd: string): Promise<number> {
	const id = (await ideJson<{ readonly id: number }>("/api/ide/pty/spawn", { cwd })).id;
	pollers.set(id, { after: 0, stopped: false });
	void pollPty(id);
	return id;
}

export async function ptyWrite(id: number, data: string): Promise<void> {
	await ideJson("/api/ide/pty/write", { id, data });
}

export async function ptyResize(id: number, cols: number, rows: number): Promise<void> {
	await ideJson("/api/ide/pty/resize", { id, cols, rows });
}

export async function ptyKill(id: number): Promise<void> {
	const state = pollers.get(id);
	if (state !== undefined) state.stopped = true;
	pollers.delete(id);
	await ideJson("/api/ide/pty/kill", { id });
}

export function onPtyOutput(handler: (output: IdePtyOutput) => void): () => void {
	outputListeners.add(handler);
	return () => outputListeners.delete(handler);
}

export function onPtyExit(handler: (output: IdePtyExit) => void): () => void {
	exitListeners.add(handler);
	return () => exitListeners.delete(handler);
}

export interface IdePredictionRequest {
	readonly text: string;
	readonly cursorOffset: number;
	readonly model?: string;
	readonly maxTokens?: number;
	readonly timeoutMs?: number;
	readonly suffixLimit?: number;
	readonly requestToken?: string;
	readonly cwd?: string;
}

export interface IdePredictionResult {
	readonly text: string;
	readonly rejected?: boolean;
	readonly reason?: string;
	readonly model?: string;
	readonly maxTokens?: number;
}

export interface IdePredictionSettings {
	readonly enabled?: boolean;
	readonly model?: string;
	readonly debounceMs?: number;
	readonly maxTokens?: number;
	readonly timeoutMs?: number;
	readonly suffixLimit?: number;
}

export async function predictionSettings(cwd?: string): Promise<IdePredictionSettings> {
	const query = cwd === undefined || cwd === "" ? "" : `?cwd=${encodeURIComponent(cwd)}`;
	const response = await platformRequest<IdePredictionSettings>(
		"GET",
		`/api/ide/prediction-settings${query}`,
	);
	if (response.status < 200 || response.status >= 300) {
		throw new Error(typeof response.body === "string" ? response.body : `Failed to load prediction settings (${response.status})`);
	}
	return response.body;
}

export async function requestPrediction(request: IdePredictionRequest): Promise<IdePredictionResult> {
	return await ideJson<IdePredictionResult>("/api/ide/prediction", { ...request });
}

export async function cancelPrediction(requestToken: string): Promise<boolean> {
	return (await ideJson<{ readonly cancelled: boolean }>("/api/ide/prediction/cancel", { requestToken })).cancelled;
}

export async function generateCommitMessage(stat: string, diff: string, model?: string): Promise<{ readonly message: string }> {
	return await ideJson<{ readonly message: string }>("/api/ide/commit-message", {
		stat,
		diff,
		...(model === undefined ? {} : { model }),
	});
}

export function idePlatformSessionId(): string {
	try {
		const override =
			typeof globalThis.localStorage === "undefined"
				? null
				: globalThis.localStorage.getItem("a-coder-platform-chat-session");
		if (override !== null && override.trim() !== "") return override;
	} catch {
		// Storage unavailable: fall back to the default platform session.
	}
	return "desktop";
}

export async function sendPlatformPrompt(prompt: string): Promise<void> {
	await ideJson(`/api/sessions/${encodeURIComponent(idePlatformSessionId())}/turn`, { prompt });
}
