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
	thinkingLevel: opt(str()),
	thinkingLevels: opt(arr(str())),
});
export type SessionStatus = {
	readonly loaded: boolean;
	readonly sessionFile: string;
	readonly cwd: string;
	readonly messages: number;
	readonly streaming: boolean;
	readonly model: string;
	readonly thinkingLevel?: string;
	readonly thinkingLevels?: readonly string[];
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

/**
 * The session's live tasks as the `tasks` method reports them: a JSON `SessionTasksSnapshot`. The records mirror the
 * coding-agent task stores (`packages/coding-agent/src/core/tasks/index.ts`), which own the state and serialize it;
 * the types live here so the session worker, the platform routes and the Running tasks panel describe it once.
 */
export type SessionSubAgentTimelineEvent =
	| { readonly type: "tool_use_start"; readonly toolName: string }
	| {
			readonly type: "tool_use_done";
			readonly toolName: string;
			readonly isError?: boolean;
			/** Total characters across the tool result's text blocks. */
			readonly resultChars?: number;
			/** First non-empty line of the result, capped at 80 chars (for live views). */
			readonly resultPreview?: string;
	  }
	| { readonly type: "text"; readonly text: string }
	| {
			readonly type: "turn_complete";
			readonly turnCount: number;
			readonly usage?: {
				readonly inputTokens: number;
				readonly outputTokens: number;
				readonly totalTokens: number;
			};
	  }
	| {
			readonly type: "completed";
			readonly finalText: string;
			readonly toolUseCount: number;
			readonly turnCount: number;
	  }
	| { readonly type: "aborted" };

export type SessionSubAgentStatus = "running" | "completed" | "failed" | "killed";

/** One background sub-agent the session owns, with everything a rerun needs. */
export type SessionSubAgentRecord = {
	readonly id: string;
	readonly agentType: string;
	readonly status: SessionSubAgentStatus;
	readonly createdAt: number;
	readonly startedAt: number;
	readonly updatedAt: number;
	/** The task/prompt the sub-agent was spawned with (its goal). */
	readonly goal?: string;
	/** Full spawn prompt; reruns use this rather than the derived goal. */
	readonly prompt?: string;
	readonly systemPrompt?: string;
	readonly maxTurns?: number;
	readonly tools?: readonly string[];
	readonly disallowedTools?: readonly string[];
	/** The model id the sub-agent runs with. */
	readonly model?: string;
	/** Provider of the model above, so a rerun resolves the same model. */
	readonly modelProvider?: string;
	readonly finalText?: string;
	readonly toolUseCount: number;
	readonly turnCount: number;
	readonly totalTokens?: number;
	readonly inputTokens?: number;
	readonly outputTokens?: number;
	/** Ordered progress events emitted by the nested agent (for live views). */
	readonly timeline: readonly SessionSubAgentTimelineEvent[];
	readonly lastToolName?: string;
	readonly worktreePath?: string;
	readonly worktreeBranch?: string;
	readonly teammateName?: string;
	readonly teamName?: string;
	readonly isolation?: "none" | "worktree";
	/** True for detached background sub-agents; false for foreground-awaited runs whose card is transient. */
	readonly detached: boolean;
	/** Absolute path to the JSONL event log this sub-agent appends to while it runs. */
	readonly outputFile?: string;
	readonly error?: string;
};

export type SessionBackgroundProcessStatus = "running" | "done" | "error" | "killed";

/** One detached bash command the session started, with the tail of its output. */
export type SessionBackgroundProcessRecord = {
	readonly id: string;
	readonly command: string;
	readonly pid?: number;
	readonly startedAt: number;
	readonly endedAt?: number;
	readonly status: SessionBackgroundProcessStatus;
	/** Session id of the session whose bash tool started the process; absent for unattributed runs. */
	readonly ownerSessionId?: string;
	readonly exitCode?: number;
	/** Tail of combined stdout+stderr (capped). */
	readonly output: string;
	readonly totalLines: number;
	readonly totalBytes: number;
	/** Path to the full output temp file (if retained). */
	readonly fullOutputPath?: string;
	readonly error?: string;
};

export type SessionWorkflowRunStatus = "running" | "paused" | "completed" | "failed" | "stopped";
export type SessionWorkflowAgentStatus = "running" | "completed" | "failed" | "stopped";

/** One agent of a workflow run as hosts see it: identity and status, no prompt or result. */
export type SessionWorkflowRunAgentSummary = {
	readonly seq: number;
	readonly label: string;
	readonly phase: string;
	readonly status: SessionWorkflowAgentStatus;
	readonly error?: string;
};

/** One phase of a workflow run: how many rounds it took and its first error, when it had one. */
export type SessionWorkflowRunStepSummary = {
	readonly stepId: string;
	readonly rounds: number;
	readonly error?: string;
};

/** A workflow run as hosts see it: state without payloads. */
export type SessionWorkflowRunSummary = {
	readonly id: string;
	readonly workflowName: string;
	readonly status: SessionWorkflowRunStatus;
	readonly startedAt: number;
	readonly updatedAt: number;
	readonly agentCount: number;
	readonly error?: string;
	readonly phases: readonly string[];
	/** Phase summaries keyed by phase title. */
	readonly steps: Readonly<Record<string, SessionWorkflowRunStepSummary>>;
	readonly agents: readonly SessionWorkflowRunAgentSummary[];
};

/** One session's live tasks: what the Running tasks panel renders. */
export type SessionTasksSnapshot = {
	readonly subAgents: readonly SessionSubAgentRecord[];
	readonly backgroundProcesses: readonly SessionBackgroundProcessRecord[];
	readonly workflowRuns: readonly SessionWorkflowRunSummary[];
};

export const SessionConversation = remote("acoder.sessions.conversation", {
	version: 14,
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
		/**
		 * Rewinds the active branch to just before the Nth non-empty user message (0-based), in place. Used by the
		 * desktop retry/edit actions so they act on the active platform session rather than the legacy engine.
		 */
		rewind: method(obj({ ordinal: int() }), obj({ text: str(), messages: int() })),
		/** Switch the session's model and return the clamped thinking level for the new model. */
		setModel: method(
			obj({ provider: str(), id: str() }),
			obj({ model: str(), thinkingLevel: str(), thinkingLevels: arr(str()) }),
		),
		/** Set and clamp the session's thinking level; returns the effective level and available levels. */
		setThinkingLevel: method(obj({ level: str() }), obj({ level: str(), levels: arr(str()) })),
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
		/**
		 * The session's live tasks as a JSON `SessionTasksSnapshot`: sub-agents, background bash processes and workflow
		 * runs the session owns right now. Never starts a session runtime just to answer, so a session with no live
		 * worker reports no sub-agents.
		 */
		tasks: method(obj({}), str()),
		/** Aborts a running sub-agent; the JSON record of it, or an error when the session knows no such id. */
		killSubagent: method(obj({ id: str() }), str()),
		/** Drops a settled sub-agent record from the session's store. */
		removeSubagent: method(obj({ id: str() }), bool()),
		/** Starts a settled sub-agent again from the parameters its first run kept; returns the new id. */
		rerunSubagent: method(obj({ id: str() }), obj({ id: str() })),
		/** Stops a running workflow run; false when it is unknown or already settled. */
		stopWorkflowRun: method(obj({ id: str() }), bool()),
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

/**
 * Server-lifetime delivery of text to a session, for work that outlives the request that started it: an agent's
 * report, batched and sent when its parent is ready. A facet route's context settles with its response, so anything
 * deferred has to go through here rather than through that context.
 */
export type SessionDelivery = {
	/** Give the session `text`: behind a turn it is in, or as its next turn when it is parked. */
	deliver(sessionId: string, text: string): Promise<"deliver" | "turn">;
};

let activeSessionDelivery: SessionDelivery | undefined;

export function setSessionDelivery(delivery: SessionDelivery | undefined): void {
	activeSessionDelivery = delivery;
}

export function getSessionDelivery(): SessionDelivery | undefined {
	return activeSessionDelivery;
}
