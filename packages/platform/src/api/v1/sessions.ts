// The session conversation contract: one remote object per session id, served by that session's worker process.
// The worker wraps today's coding-agent AgentSession over its legacy JSONL session file, so the existing transcript
// format is preserved while the server/desktop gains a worker-isolated session API.

import { arr, bool, type Ctx, int, method, num, obj, oneOf, opt, remote, str } from "@earendil-works/chord";
import { Session } from "../v1.ts";

export const SessionTurnResult = obj({
	reply: str(),
	messages: int(),
	sessionFile: str(),
});
export type SessionTurnResult = { readonly reply: string; readonly messages: number; readonly sessionFile: string };

export const SessionStatus = obj({
	loaded: bool(),
	sessionFile: str(),
	cwd: str(),
	messages: int(),
	streaming: bool(),
	model: str(),
});
export type SessionStatus = {
	readonly loaded: boolean;
	readonly sessionFile: string;
	readonly cwd: string;
	readonly messages: number;
	readonly streaming: boolean;
	readonly model: string;
};

export const TranscriptMessage = obj({ role: str(), text: str() });
export type TranscriptMessage = { readonly role: string; readonly text: string };

export const SessionEventRow = obj({ seq: int(), event: str() });
export type SessionEventRow = { readonly seq: number; readonly event: string };

export const ApprovalRow = obj({
	id: str(),
	toolName: str(),
	reason: str(),
	args: str(),
	preview: opt(str()),
	workflow: opt(str()),
});
export type ApprovalRow = {
	readonly id: string;
	readonly toolName: string;
	readonly reason: string;
	/** Tool arguments as a JSON string. */
	readonly args: string;
	/** PermissionPreview JSON (diff path/diff/stats/hunks) for edit/write calls. */
	readonly preview?: string;
	/** Workflow approval info JSON (`{ name, phases }`) for run_workflow calls. */
	readonly workflow?: string;
};

export const SessionLive = obj({
	seq: int(),
	events: arr(SessionEventRow),
	approvals: arr(ApprovalRow),
});
export type SessionLive = {
	/** Highest event sequence assigned so far (0 before the first event); a fresh worker runtime starts it at 0 again. */
	readonly seq: number;
	/** The bounded event log, oldest first (at most 500 rows); the newest event has sequence `seq`. */
	events: SessionEventRow[];
	/** Tool approvals waiting on the user right now. */
	approvals: ApprovalRow[];
};

export const SessionEntryRow = obj({ id: str(), kind: str(), text: str() });
export type SessionEntryRow = { readonly id: string; readonly kind: string; readonly text: string };

export const SessionEntriesQuery = obj({
	minEntry: opt(int()),
	maxEntry: opt(int()),
	order: opt(oneOf("ascending", "descending")),
	limit: opt(int()),
});
export type SessionEntriesQuery = {
	/** Oldest entry id the page may include (inclusive). */
	readonly minEntry?: number;
	/** Newest entry id the page may include (inclusive). */
	readonly maxEntry?: number;
	/** Scan order; `descending` (the default) walks back from the newest entry. */
	readonly order?: "ascending" | "descending";
	/** Most entries to return (default 50, at most 100). */
	readonly limit?: number;
};

export const SessionEntriesPage = obj({ items: arr(SessionEntryRow), more: bool() });
export type SessionEntriesPage = {
	/** Entries oldest first within the page. */
	readonly items: SessionEntryRow[];
	/** Whether entries exist past this page in the requested scan order (older entries for `descending`). */
	readonly more: boolean;
};

export const SessionAttachment = obj({ mimeType: str(), data: str(), name: opt(str()) });
export type SessionAttachment = {
	/** Image MIME type (png, jpeg, webp, gif, bmp or svg+xml). */
	readonly mimeType: string;
	/** Base64-encoded image bytes. */
	readonly data: string;
	/** Optional original file name, kept for provenance only. */
	readonly name?: string;
};

export const SessionCompactResult = obj({
	status: str(),
	entryId: opt(str()),
	submissionId: opt(str()),
});
export type SessionCompactResult = {
	readonly status: string;
	readonly entryId?: string;
	readonly submissionId?: string;
};

export const SessionCompactionRetry = obj({ from: num(), at: num(), error: str() });
export type SessionCompactionRetry = {
	readonly from: number;
	readonly at: number;
	readonly error: string;
};

export const SessionCompactionRow = obj({
	taskId: str(),
	trigger: str(),
	blocking: bool(),
	attempt: int(),
	retry: opt(SessionCompactionRetry),
});
export type SessionCompactionRow = {
	readonly taskId: string;
	/** What started it: `compact`, a threshold, or a context overflow. */
	readonly trigger: string;
	/** Whether a generation waits for it; blocking compactions cannot be cancelled on their own. */
	readonly blocking: boolean;
	readonly attempt: number;
	readonly retry?: SessionCompactionRetry;
};

export const SessionCompactionFailure = obj({ taskId: str(), trigger: str(), error: str() });
export type SessionCompactionFailure = {
	readonly taskId: string;
	readonly trigger: string;
	readonly error: string;
};

export const SessionInfo = obj({
	model: str(),
	cwd: str(),
	entries: int(),
	input: int(),
	output: int(),
	totalTokens: int(),
	cost: num(),
	compaction: arr(SessionCompactionRow),
	compactionFailure: opt(SessionCompactionFailure),
});
export type SessionInfo = {
	readonly model: string;
	readonly cwd: string;
	readonly entries: number;
	readonly input: number;
	readonly output: number;
	readonly totalTokens: number;
	readonly cost: number;
	/** Compactions running on the conversation right now. */
	readonly compaction: SessionCompactionRow[];
	/** The newest compaction failure since the last successful summary, when one is remembered. */
	readonly compactionFailure?: SessionCompactionFailure;
};

export const SessionConversation = remote("acoder.sessions.conversation", {
	version: 12,
	params: { id: str() },
	hostAddress: ({ id }) => Session({ id }),
	state: {
		/** The session worker's live state (bounded event log + pending approvals), followed by the `live` HTTP bridge. */
		live: SessionLive,
	},
	methods: {
		/**
		 * Runs one prompt turn on the session's AgentSession and returns the last assistant text. `voiceTurn` binds the
		 * configured auxiliary voice model for this turn only (spoken turns are latency-sensitive).
		 */
		turn: method(
			obj({ prompt: str(), attachments: opt(arr(SessionAttachment)), voiceTurn: opt(bool()) }),
			SessionTurnResult,
		),
		/**
		 * Sets (or clears, with an empty string) the session-scoped system-prompt addendum applied to every later turn.
		 * Runtime only: the addendum is not persisted with the session file. `applied` is false for runtimes that cannot
		 * carry one (the durable harness).
		 */
		setAddendum: method(obj({ addendum: str() }), obj({ applied: bool() })),
		/** Resumes an interrupted durable run and returns its last assistant text, when it has one. */
		resume: method(obj({}), obj({ resumed: bool(), reply: str(), messages: int() })),
		/** Delivers a prompt to the active conversation without starting a full turn: steer, follow-up, or reject. */
		deliver: method(
			obj({ prompt: str(), mode: oneOf("steer", "followUp", "reject"), attachments: opt(arr(SessionAttachment)) }),
			obj({ delivered: bool(), id: opt(str()) }),
		),
		/** The session's messages as `{ role, text }` rows, restored from the JSONL file when the worker starts. */
		transcript: method(obj({}), arr(TranscriptMessage)),
		/** One grow-only page of durable conversation entries for the session's harness run (ids never change once committed). */
		entries: method(SessionEntriesQuery, SessionEntriesPage),
		/** Session info: model, cwd, entry count and aggregated usage. */
		info: method(obj({}), SessionInfo),
		/** Manually compact the durable conversation; returns the compaction outcome. */
		compact: method(obj({ instructions: opt(str()) }), SessionCompactResult),
		/** Aborts the conversation's running compaction, if any; true when something was cancelled. */
		cancelCompaction: method(obj({}), bool()),
		status: method(obj({}), SessionStatus),
		abort: method(obj({}), obj({ aborted: bool() })),
		cancel: method(obj({}), obj({ cancelled: bool() })),
		/** AgentSession events after `after` from the bounded log (a one-shot snapshot; the `live` state member follows it). */
		events: method(obj({ after: int() }), arr(SessionEventRow)),
		/** Pending tool approvals while a turn is parked on `permissionPromptHandler`. */
		approvals: method(obj({}), arr(ApprovalRow)),
		respondApproval: method(
			obj({ id: str(), allow: bool(), acceptedHunks: opt(arr(str())) }),
			obj({ resolved: bool() }),
		),
	},
});

/** Server-side hooks for the session plugin (set by the platform server after the app starts). */
export type SessionAdmin = {
	/** Stop the session's live worker (if any) and delete its worker data directory. */
	deleteWorkerData(sessionId: string, context: Ctx): Promise<void>;
	/** Pre-configure a not-yet-started session worker (e.g. its working directory). */
	prepareSession(
		sessionId: string,
		options: {
			readonly cwd?: string;
			readonly toolSwitches?: Readonly<Record<string, boolean>>;
			readonly durable?: boolean;
			readonly model?: { readonly provider: string; readonly id: string };
		},
	): void;
};

let activeSessionAdmin: SessionAdmin | undefined;

export function setSessionAdmin(admin: SessionAdmin | undefined): void {
	activeSessionAdmin = admin;
}

export function getSessionAdmin(): SessionAdmin | undefined {
	return activeSessionAdmin;
}
