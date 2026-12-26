import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { AgentEvent } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { PermissionMode } from "../stores/session-store";
import type {
	AutoContinueSettings,
	DecisionModelInfo,
	PredictionSettings,
	PredictionSettingsPatch,
	RecipeSettings,
	RecipeSettingsPatch,
	ResolvedAutoContinueSettings,
} from "./settings.types";

// Events emitted by the engine include standard AgentEvents plus extension UI requests and queue updates.
export interface SessionStartEvent {
	type: "session_start";
	reason: "startup" | "reload" | "new" | "resume" | "fork" | "clear";
	previousSessionFile?: string;
	/** Session identity, applied before the history fetch resolves. */
	sessionId?: string;
	sessionFile?: string;
	/** Monotonic engine activation id; frames from earlier activations are stale. */
	activationId?: number;
}

/** The engine renamed the active session. Emitted by the CLI's AgentSession. */
export interface SessionInfoChangedEvent {
	type: "session_info_changed";
	name: string | undefined;
}

/** Active agent mode changed (via the mode picker or an engine-side switch). */
export interface AgentModeChangedEvent {
	type: "agent_mode_changed";
	name: string;
	variables: Record<string, string>;
}

/** Per-session runtime status from the engine's runtime registry (Phase 1 of
 *  the session architecture roadmap: detaching background turns). */
export interface RuntimeSessionStatus {
	sessionFile?: string;
	sessionId: string;
	/** True for the session the client is currently attached to. */
	active: boolean;
	/** A turn or compaction is in flight on this runtime. */
	running: boolean;
	pendingMessageCount: number;
	/** A permission prompt or extension dialog is pending on this runtime. */
	needsInput?: boolean;
}

export interface SessionsUpdateEvent {
	type: "sessions_update";
	sessions: RuntimeSessionStatus[];
}

// ---- Your Office ----

export interface OfficeFace {
	color?: string;
	shape: "circle" | "hexagon" | "squircle" | "triangle" | "drop" | "cloud";
	image?: string;
}

export interface OfficeCoworker {
	id: string;
	name: string;
	handle: string;
	title?: string;
	description?: string;
	soul: string;
	face: OfficeFace;
	model?: string;
	voice?: string;
	autonomy: "supervised" | "auto";
	createdAt: number;
	sessions: Record<string, string>;
	hidden?: boolean;
}

export interface OfficeCoworkerStatus {
	working: boolean;
	needsInput: boolean;
}

export interface OfficeMessageAuthor {
	kind: "user" | "coworker" | "system";
	id?: string;
	name: string;
}

export interface OfficeAttachment {
	name: string;
	kind: "image" | "file";
	data: string;
}

export interface OfficeMessage {
	id: string;
	at: number;
	from: OfficeMessageAuthor;
	text: string;
	images?: OfficeAttachment[];
}

export interface OfficeHuddleData {
	epoch: number;
	log: OfficeMessage[];
	watermarks: Record<string, number>;
	holds: Record<string, number>;
	running?: { startedAt: number; current?: string; thread: number };
	stranded?: Record<string, { before: number; thread: number }>;
	/** Next coworker index to lead a drive in a large room. */
	speakerCursor?: number;
}

export interface OfficeHuddleSummary {
	id: string;
	name: string;
	members: string[];
	preview?: string;
	lastActive?: number;
	unread?: number;
	pinned?: boolean;
}

export interface OfficePrompt {
	requestId: string;
	coworkerId: string;
	coworkerName: string;
	kind: "approval" | "question";
	title: string;
	message: string;
	choices: string[];
	at: number;
}

export interface OfficeErrand {
	id: string;
	coworkerId: string;
	name: string;
	prompt: string;
	schedule:
		| { kind: "every"; minutes: number }
		| { kind: "daily"; time: string }
		| { kind: "once"; at: number };
	continuity: boolean;
	delivery: "dm" | "huddle";
	huddleId?: string;
	enabled: boolean;
	createdAt: number;
	lastRunAt?: number;
	lastStatus?: "ok" | "error" | "timeout";
	lastError?: string;
	nextRunAt?: number;
}

export interface OfficeSnapshot {
	coworkers: OfficeCoworker[];
	statuses: Record<string, OfficeCoworkerStatus>;
	huddles: OfficeHuddleSummary[];
	errands: OfficeErrand[];
	pendingPrompts: OfficePrompt[];
}

export interface OfficeHuddlePayload {
	huddleId: string;
	data: OfficeHuddleData;
	working: Record<string, boolean>;
}

export interface OfficeHuddleDelta {
	huddleId: string;
	epoch: number;
	messages: OfficeMessage[];
	running?: OfficeHuddleData["running"];
	working: Record<string, boolean>;
}

export interface OfficeSearchHit {
	huddleId: string;
	title: string;
	snippet: string;
	author?: string;
	messageId?: string;
	at: number;
}

export interface OfficeActivityItem {
	coworkerId: string;
	kind: "turn_start" | "tool_start" | "tool_end" | "speaking" | "turn_end" | "error";
	toolName?: string;
	text?: string;
	/** Present on turn_end: how the turn stopped (composer-style stop reason). */
	stopReason?: string;
	/** Present on turn_end: the turn failed retryably and will re-enter the loop. */
	willRetry?: boolean;
	at: number;
}

export interface OfficeUpdateEvent {
	type: "office_update";
	snapshot: OfficeSnapshot;
}

export interface OfficeHuddleEvent {
	type: "office_huddle";
	payload: OfficeHuddlePayload;
}

export interface OfficeHuddleDeltaEvent {
	type: "office_huddle_delta";
	delta: OfficeHuddleDelta;
}

export interface OfficeActivityEvent {
	type: "office_activity";
	activity: OfficeActivityItem;
}

// ---- Cron (scheduled tasks for the main agent) ---------------------------

export type CronEventTrigger = "turn_end" | "git_commit";

export type CronSchedule =
	| { kind: "every"; minutes: number }
	| { kind: "daily"; time: string }
	| { kind: "weekly"; days: number[]; time: string }
	| { kind: "once"; at: number }
	| { kind: "event"; trigger: CronEventTrigger; cooldownMinutes?: number };

export type CronConcurrencyPolicy = "skip_if_active" | "coalesce_if_active" | "always_enqueue";
export type CronCatchUpPolicy = "run_once" | "skip_missed";
export interface CronVariable {
	name: string;
	value: string;
}

export interface CronSshEnv {
	host: string;
	user?: string;
	port?: number;
	remoteCwd?: string;
	knownHostsFile?: string;
	hostKeyAlias?: string;
}

/** Where a durable run's tools execute: local, the local pi-env daemon, or SSH. */
export type CronEnvSpec =
	| { kind: "local" }
	| { kind: "daemon"; cwd?: string }
	| { kind: "ssh"; ssh: CronSshEnv };

export interface CronJobConfig {
	name: string;
	prompt: string;
	schedule: CronSchedule;
	enabled: boolean;
	concurrencyPolicy: CronConcurrencyPolicy;
	catchUpPolicy: CronCatchUpPolicy;
	variables: CronVariable[];
	isolated: boolean;
	env?: CronEnvSpec;
}

export interface CronJobRevision {
	id: string;
	jobId: string;
	revision: number;
	createdAt: number;
	reason: "create" | "update" | "restore";
	config: CronJobConfig;
}

export type CronTriageOutcome = "ok" | "no_work" | "needs_user" | "failed" | "unavailable";
export type CronTriageAction = "notify" | "quiet" | "retry" | "pause";

export interface CronTriageDecision {
	outcome: CronTriageOutcome;
	recommendedAction: CronTriageAction;
	notify: number;
	retry: number;
	pause: number;
	probabilities?: Record<string, number>;
	model?: string;
	latencyMs?: number;
	error?: string;
}

export interface CronJob {
	id: string;
	name: string;
	prompt: string;
	schedule: CronSchedule;
	enabled: boolean;
	/** Project the job runs in. */
	cwd: string;
	createdAt: number;
	lastRunAt?: number;
	nextRunAt?: number;
	lastStatus?: "ok" | "error" | "timeout";
	lastError?: string;
	sessionFile?: string;
	/** Watermark for `git_commit` event jobs: the last commit head fired on. */
	lastGitHead?: string;
	/** Most recent post-run triage recommendation. */
	lastTriage?: CronTriageDecision;
	concurrencyPolicy?: CronConcurrencyPolicy;
	catchUpPolicy?: CronCatchUpPolicy;
	variables?: CronVariable[];
	/** Run each fire in an isolated background subagent (default true). */
	isolated?: boolean;
	/** Where the job's tools execute (durable runs): local, the local pi-env daemon, or SSH. */
	env?: CronEnvSpec;
	revision?: number;
}

export interface CronJobInput {
	name: string;
	prompt: string;
	schedule: CronSchedule;
	enabled?: boolean;
	cwd?: string;
	concurrencyPolicy?: CronConcurrencyPolicy;
	catchUpPolicy?: CronCatchUpPolicy;
	variables?: CronVariable[];
	isolated?: boolean;
	env?: CronEnvSpec;
}

export interface CronSnapshot {
	jobs: CronJob[];
}

export interface CronUpdateEvent {
	type: "cron_update";
	jobs: CronJob[];
}

// ---- Durable projects -----------------------------------------------------

export type ProjectStatus = "idle" | "running" | "waiting" | "done" | "paused" | "failed" | "stopped";

export interface ProjectPendingRequest {
	kind: "approval" | "question";
	/** Signal key to answer with. */
	key: string;
	taskId: number;
	createdAt: number;
	/** Deadline after which the parked call expires (epoch ms). */
	expiresAt?: number;
	tool?: string;
	argsPreview?: string;
	reason?: string;
	question?: string;
}

export interface ProjectPlanItem {
	index: number;
	text: string;
	done: boolean;
}

export interface ProjectPlanProgress {
	total: number;
	done: number;
	next?: string;
	items: ProjectPlanItem[];
}

export interface ProjectUsage {
	rounds: number;
	inputTokens: number;
	outputTokens: number;
	costUsd: number;
}

export interface ProjectBudget {
	maxRounds?: number;
	maxTokens?: number;
	maxCostUsd?: number;
	deadline?: number;
}

export interface ProjectFitAssessment {
	recommendation: "quick_session" | "long_running_project" | "unclear";
	confidence: number;
	horizon: number;
	parallelWork: number;
	needsRemoteEnv: number;
	checkpointFrequency: number;
	budgetTier: "small" | "medium" | "large";
	reasons: string[];
	engine: "decision" | "local";
	model?: string;
	latencyMs?: number;
}

export interface ProjectSummary {
	id: string;
	title: string;
	goal: string;
	cwd: string;
	provider: string;
	modelId: string;
	thinkingLevel?: string;
	status: ProjectStatus;
	summary?: string;
	waitingQuestion?: string;
	createdAt: number;
	updatedAt: number;
	budget: ProjectBudget;
	usage: ProjectUsage;
	env?: { kind: "local" | "worktree" | "daemon" | "ssh"; path?: string; branch?: string; ssh?: { host: string } };
	tools?: string[];
	fit?: ProjectFitAssessment;
	plan?: ProjectPlanProgress;
	pending: ProjectPendingRequest[];
}

export interface ProjectTranscriptEntry {
	id: string;
	role: "user" | "assistant" | "tool";
	text: string;
	toolName?: string;
	toolCallId?: string;
	isError?: boolean;
	timestamp?: number;
}

export interface ProjectUpdateEvent {
	type: "project_update";
	projects: ProjectSummary[];
}

export interface ProjectActivityEvent {
	type: "project_activity";
	projectId: string;
	entries: ProjectTranscriptEntry[];
}

export interface ProjectStartInput {
	goal: string;
	plan?: string;
	planFile?: string;
	cwd?: string;
	provider?: string;
	modelId?: string;
	thinkingLevel?: string;
	worktree?: boolean;
	env?: "local" | "daemon" | "ssh";
	sshHost?: string;
	sshUser?: string;
	sshPort?: number;
	sshCwd?: string;
	tools?: string[];
	budgetTier?: "small" | "medium" | "large";
	/** Start running as soon as the project is created. */
	run?: boolean;
	maxRounds?: number;
}

export interface ProjectRunResult {
	status: ProjectStatus;
	summary?: string;
	rounds: number;
	finished: boolean;
	usage: ProjectUsage;
	pending: ProjectPendingRequest[];
}

export type CronRunStatus = "running" | "ok" | "error" | "timeout";

/** One execution of a cron job (mirrors core/cron/types.ts CronRun). */
export interface CronRun {
	id: string;
	jobId: string;
	/** Snapshot of the job name at fire time — history outlives renames/deletes. */
	jobName: string;
	trigger: "schedule" | "manual" | "event";
	/** "session" ran in the live conversation; "background" ran headless. */
	delivery: "session" | "background";
	startedAt: number;
	finishedAt?: number;
	status: CronRunStatus;
	error?: string;
	/** Session the prompt ran in — switch here to continue the run. */
	sessionFile?: string;
	/** Final assistant text, truncated for history and triage. */
	summary?: string;
	/** Advisory post-run triage, when a System One model was available. */
	triage?: CronTriageDecision;
	/** Resolved variable values for this run (manual overrides included). */
	variables?: Record<string, string>;
	model?: string;
	modelSource?: "cron" | "subagent" | "default" | "session";
	execution?: "session" | "subagent" | "durable";
	subagentId?: string;
	outputFile?: string;
	worktreePath?: string;
}

export interface CronRunEvent {
	type: "cron_run";
	event: "started" | "finished";
	run: CronRun;
}

export interface OfficeCoworkerInput {
	id?: string;
	name: string;
	title?: string;
	description?: string;
	soul?: string;
	keepSoul?: boolean;
	face?: Partial<OfficeFace>;
	model?: string;
	voice?: string;
	autonomy?: "supervised" | "auto";
}

export interface OfficeHuddleInput {
	id?: string;
	name: string;
	members: string[];
}

export interface OfficeErrandInput {
	id?: string;
	coworkerId: string;
	name: string;
	prompt: string;
	schedule: OfficeErrand["schedule"];
	continuity: boolean;
	delivery: "dm" | "huddle";
	huddleId?: string;
	enabled?: boolean;
}

export type RpcEvent =
	| AgentEvent
	| EngineInfoEvent
	| SessionStartEvent
	| MessageDeltaEvent
	| MessageSnapshotEvent
	| EventBatchEvent
	| SessionInfoChangedEvent
	| ExtensionUiRequestEvent
	| QueueUpdateEvent
	| SubagentsUpdateEvent
	| BackgroundProcessesUpdateEvent
	| WorkflowsUpdateEvent
	| AgentEndSummaryEvent
	| ToolStartEvent
	| ToolDeltaEvent
	| ToolProgressEvent
	| ToolEndEvent
	| AutoRetryStartEvent
	| AutoRetryEndEvent
	| AutoContinueDecisionEvent
	| CompactionStartEvent
	| OAuthLoginEvent
	| McpOAuthStatusEvent
	| CompactionEndEvent
	| SessionsUpdateEvent
	| ThinkingLevelChangedEvent
	| AgentModeChangedEvent
	| OfficeUpdateEvent
	| OfficeHuddleEvent
	| OfficeHuddleDeltaEvent
	| OfficeActivityEvent
	| CronUpdateEvent
	| CronRunEvent
	| ProjectUpdateEvent
	| ProjectActivityEvent
	| TreeDeltaEvent
	| SessionStatsEvent
	| SessionChangedEvent;

/** A stored session was created/renamed/deleted. */
export interface SessionChangedEvent {
	type: "session_changed";
	event: "created" | "updated" | "deleted";
	sessionPath: string;
	name?: string;
}

/** Pushed session statistics (turn end / compaction). */
export interface SessionStatsEvent {
	type: "session_stats";
	stats: SessionStats;
}

/** Incremental session-tree change (contract 2). */
export interface TreeDeltaEvent {
	type: "tree_delta";
	version?: number;
	leafId?: string | null;
	added?: SessionTreeFlatNode[];
	updated?: SessionTreeFlatNode[];
	removed?: string[];
}

/** Compact contract-2 streaming delta (text/thinking only). */
export interface MessageDeltaEvent {
	type: "message_delta";
	sessionId: string;
	sessionFile?: string;
	activationId?: number;
	messageId: string;
	contentIndex: number;
	kind: "text" | "thinking";
	/** Appended text, or the block's new full text when `replace` is true. */
	delta: string;
	/** True when the text was rewritten and `delta` replaces the block instead of appending. */
	replace?: boolean;
}

/** Full partial assistant message at a block boundary (e.g. tool-call end). */
export interface MessageSnapshotEvent {
	type: "message_snapshot";
	sessionId: string;
	sessionFile?: string;
	activationId?: number;
	messageId: string;
	message: AssistantMessage;
}

/** Coalesced contract-2 event frame; events are already sequenced. */
export interface EventBatchEvent {
	type: "event_batch";
	seq: number;
	events: RpcEvent[];
}

/** First event on the engine stream: identifies the engine and its protocol
 *  contract so the app can detect engine/client skew early. Older engines
 *  never send it — treat those as contract 1. */
export interface EngineInfoEvent {
	type: "engine_info";
	version: string;
	contract: number;
	capabilities?: string[];
}

/** Contract version this desktop build speaks. Bump alongside the CLI when the
 *  RPC event/command vocabulary changes incompatibly. */
export const ENGINE_RPC_CONTRACT = 1;

/** Tell the tray which status row/tooltip to show (idle/working/needs-input). */
export async function setTrayStatus(status: "idle" | "working" | "needs-input"): Promise<void> {
	await invoke("tray_status", { status });
}

/** The engine re-emits agent_end with a retry hint after a retryable failure. */
export interface AgentEndWillRetry {
	type: "agent_end";
	messages: unknown[];
	willRetry: boolean;
}

/** Contract-2 `agent_end` carries a summary instead of the full run messages. */
export interface AgentEndSummaryEvent {
	type: "agent_end";
	willRetry?: boolean;
	summary: {
		messageCount: number;
		lastAssistantText: string;
		stopReason?: string;
		usage?: unknown;
	};
}

export interface ToolStartEvent {
	type: "tool_start";
	toolCallId: string;
	toolName: string;
	args?: unknown;
}

export interface ToolDeltaEvent {
	type: "tool_delta";
	toolCallId: string;
	toolName: string;
	stream: "stdout" | "stderr";
	delta: string;
	reset?: boolean;
}

export interface ToolProgressEvent {
	type: "tool_progress";
	toolCallId: string;
	toolName: string;
	progress: number;
	total?: number;
	percent?: number;
	message?: string;
}

export interface ToolEndEvent {
	type: "tool_end";
	toolCallId: string;
	toolName: string;
	isError: boolean;
}

export interface ThinkingLevelChangedEvent {
	type: "thinking_level_changed";
	level: string;
}

export interface AutoRetryStartEvent {
	type: "auto_retry_start";
	attempt: number;
	maxAttempts: number;
	delayMs: number;
	errorMessage: string;
}

export interface AutoRetryEndEvent {
	type: "auto_retry_end";
	success: boolean;
	attempt: number;
	finalError?: string;
}

export interface AutoContinueDecisionEvent {
	type: "auto_continue_decision";
	checkpoint: "length" | "compaction" | "agent_end" | "tool_pause";
	action: "continue" | "ask_user" | "stop";
	probabilities: Record<string, number>;
	progress: number;
	/** Normalized completion estimate (0..1) when the model answered the score question. */
	completion?: number;
	/** Effective-progress verdict (noul above threshold or a rising completion). */
	progressed?: boolean;
	confidence?: number;
	model?: string;
	latencyMs: number;
	/** Human-readable explanation suitable for UI copy. */
	reason: string;
	/** Machine-readable decision summary, for logs/telemetry only. */
	diagnostic?: string;
}

export interface CompactionStartEvent {
	type: "compaction_start";
	reason: "manual" | "threshold" | "overflow";
}

// Engine-driven OAuth login (Account settings → Sign in). The engine runs the
// provider's flow and streams these events; the browser URL / device code is
// surfaced by the Account section, completion lands in auth.json.
export interface OAuthLoginEvent {
	type: "oauth_login_status";
	providerId: string;
	phase: "started" | "browser" | "device_code" | "progress" | "success" | "error";
	url?: string;
	instructions?: string;
	verificationUri?: string;
	userCode?: string;
	message?: string;
}

export interface CompactionEndEvent {
	type: "compaction_end";
	reason: "manual" | "threshold" | "overflow";
	result?: {
		summary: string;
		firstKeptEntryId: string;
		tokensBefore: number;
		estimatedTokensAfter: number;
		details?: unknown;
	};
	aborted: boolean;
	willRetry: boolean;
	errorMessage?: string;
}

export interface QueueUpdateEvent {
	type: "queue_update";
	steering: string[];
	followUp: string[];
}

/** Live snapshot of the in-process sub-agent store (background sub-agents + Agent Teams teammates). */
export type SubAgentTimelineEvent =
	| { type: "tool_use_start"; toolName: string }
	| {
			type: "tool_use_done";
			toolName: string;
			isError?: boolean;
			/** Total characters across the tool result's text blocks. */
			resultChars?: number;
			/** First non-empty line of the result, capped at 80 chars. */
			resultPreview?: string;
	  }
	| { type: "text"; text: string }
	| {
			type: "turn_complete";
			turnCount: number;
			/** Per-turn token deltas. */
			usage?: { inputTokens: number; outputTokens: number; totalTokens: number };
	  }
	| { type: "completed"; finalText: string; toolUseCount: number; turnCount: number }
	| { type: "aborted" };

export interface SubagentsUpdateEvent {
	type: "subagents_update";
	agents: SubAgentRecord[];
}


export type BackgroundProcessStatus = "running" | "done" | "error" | "killed";

export interface BackgroundProcessRecord {
	id: string;
	command: string;
	pid: number | undefined;
	startedAt: number;
	endedAt: number | undefined;
	status: BackgroundProcessStatus;
	exitCode: number | undefined;
	output: string;
	totalLines: number;
	totalBytes: number;
	fullOutputPath: string | undefined;
}

/** Kill a running background process, or remove a finished one's row. */
export const killBackgroundProcess = (processId: string) =>
	sendCommand({ type: "kill_background_process", processId }) as Promise<{ processId: string }>;

export interface BackgroundProcessesUpdateEvent {
	type: "background_processes_update";
	processes: BackgroundProcessRecord[];
}

/** Structural mirror of a workflow run summary (see coding-agent workflows/registry.ts). */
export interface WorkflowRunSummary {
	id: string;
	workflowName: string;
	status: "running" | "completed" | "failed" | "stopped";
	startedAt: number;
	updatedAt: number;
	agentCount: number;
	error?: string;
	steps: Record<
		string,
		{
			stepId: string;
			rounds: number;
			error?: string;
		}
	>;
}

export interface WorkflowsUpdateEvent {
	type: "workflows_update";
	runs: WorkflowRunSummary[];
}

export interface SubAgentRecord {
	id: string;
	agentType: string;
	status: "running" | "completed" | "failed" | "killed";
	createdAt: number;
	startedAt: number;
	updatedAt: number;
	/** The task/prompt the sub-agent was spawned with (its goal). */
	goal?: string;
	/** Full spawn prompt (reruns use this; the goal is a derived one-liner). */
	prompt?: string;
	systemPrompt?: string;
	maxTurns?: number;
	tools?: string[];
	disallowedTools?: string[];
	detached?: boolean;
	/** The model id the sub-agent is running with. */
	model?: string;
	/** Provider of the model above (so a rerun resolves the same model). */
	modelProvider?: string;
	finalText?: string;
	toolUseCount: number;
	turnCount: number;
	totalTokens?: number;
	inputTokens?: number;
	outputTokens?: number;
	lastToolName?: string;
	worktreePath?: string;
	worktreeBranch?: string;
	teammateName?: string;
	teamName?: string;
	isolation?: "none" | "worktree";
	outputFile?: string;
	error?: string;
	/** Ordered progress events (live transcript tail for the viewer). */
	timeline?: SubAgentTimelineEvent[];
}

export type ExtensionUiRequestEvent =
	| {
			type: "extension_ui_request";
			id: string;
			method: "select";
			title: string;
			options: string[];
			timeout?: number;
			sessionFile?: string;
	  }
	| {
			type: "extension_ui_request";
			id: string;
			method: "question";
			title: string;
			questions: UserQuestion[];
			timeout?: number;
			sessionFile?: string;
	  }
	| {
			type: "extension_ui_request";
			id: string;
			method: "confirm";
			title: string;
			message: string;
			timeout?: number;
			kind?: "permission";
			toolName?: string;
			/** Present on run_workflow permission prompts: workflow name + declared phases. */
			workflow?: { name: string; phases: string[] };
			/** Un-applied diff of what the pending edit/write would change. */
			preview?: {
				path: string;
				diff: string;
				added: number;
				removed: number;
				firstChangedLine?: number;
				/** The diff was cut for size; the +/− counts describe the whole change. */
				truncated?: boolean;
			};
			sessionFile?: string;
	  }
	| {
			type: "extension_ui_request";
			id: string;
			method: "input";
			title: string;
			placeholder?: string;
			timeout?: number;
			sessionFile?: string;
	  }
	| {
			type: "extension_ui_request";
			id: string;
			method: "editor";
			title: string;
			prefill?: string;
			sessionFile?: string;
	  }
	| {
			type: "extension_ui_request";
			id: string;
			method: "notify";
			message: string;
			notifyType?: "info" | "warning" | "error";
	  }
	| {
			type: "extension_ui_request";
			id: string;
			method: "setStatus";
			statusKey: string;
			statusText?: string;
	  }
	| {
			type: "extension_ui_request";
			id: string;
			method: "setWidget";
			widgetKey: string;
			widgetLines?: string[];
			widgetPlacement?: "aboveEditor" | "belowEditor";
	  }
	| {
			type: "extension_ui_request";
			id: string;
			method: "setTitle";
			title: string;
	  }
	| {
			type: "extension_ui_request";
			id: string;
			method: "set_editor_text";
			text: string;
	  };

export type ExtensionUiResponse =
	| { type: "extension_ui_response"; id: string; value: string }
	| {
			type: "extension_ui_response";
			id: string;
			confirmed: boolean;
			/** Ids from the approval's `preview.hunks`; omitted means every hunk. */
			acceptedHunks?: string[];
	  }
	| { type: "extension_ui_response"; id: string; answers: Record<string, string> }
	| { type: "extension_ui_response"; id: string; cancelled: true };

/** Structured multiple-choice question (ask_user_question tool). */
export interface UserQuestion {
	question: string;
	header: string;
	options: Array<{ label: string; description?: string }>;
	multiSelect?: boolean;
}

export type AgentRole = "user" | "assistant" | "system" | "tool";

export interface SessionTreeNode {
	entry: {
		id: string;
		type: string;
		parentId: string | null;
		message?: { role: AgentRole };
		label?: string;
	};
	children: SessionTreeNode[];
	label?: string;
}

export async function connect(args: {
	cwd: string;
	cliPath?: string;
	provider?: string;
	model?: string;
	continueSession?: boolean;
}): Promise<void> {
	await invoke("connect", {
		args: {
			cwd: args.cwd,
			cli_path: args.cliPath,
			provider: args.provider,
			model: args.model,
			continue_session: args.continueSession,
		},
	});
}

export async function disconnect(): Promise<void> {
	await invoke("disconnect");
}

export interface RpcCommandError extends Error {
	code?: string;
	retryable?: boolean;
	details?: unknown;
}

/** Normalize the Rust error payload into an Error with the structured fields
 *  attached, so existing `e instanceof Error` call sites keep working. */
function normalizeRpcError(value: unknown): RpcCommandError {
	if (value && typeof value === "object" && "message" in value) {
		const payload = value as { message?: unknown; code?: unknown; retryable?: unknown; details?: unknown };
		const error = new Error(
			typeof payload.message === "string" ? payload.message : "RPC command failed",
		) as RpcCommandError;
		if (typeof payload.code === "string") error.code = payload.code;
		if (typeof payload.retryable === "boolean") error.retryable = payload.retryable;
		if (payload.details !== undefined) error.details = payload.details;
		return error;
	}
	return value instanceof Error ? (value as RpcCommandError) : new Error(String(value));
}

export async function sendCommand(command: unknown): Promise<unknown> {
	try {
		return await invoke("send_command", { command });
	} catch (error) {
		throw normalizeRpcError(error);
	}
}

/** Drop a pending request by the client-supplied id. The engine may still
 *  finish the work; the caller stops waiting. */
export async function cancelRequest(id: string): Promise<boolean> {
	const result = (await invoke("cancel_command", { id })) as { cancelled?: boolean };
	return result?.cancelled === true;
}

export async function sendUiResponse(response: ExtensionUiResponse): Promise<void> {
	try {
		await invoke("send_ui_response", { response });
	} catch (error) {
		throw normalizeRpcError(error);
	}
}

/** Negotiate additive protocol features. Older engines reject the command; the
 *  client then keeps contract-1 full-message events. */
export async function clientInfo(
	capabilities: Array<"delta" | "batch" | "tool-progress" | "attachments">,
	contract = ENGINE_RPC_CONTRACT,
): Promise<{ contract: number; capabilities: string[] }> {
	return (await sendCommand({ type: "client_info", contract, capabilities })) as {
		contract: number;
		capabilities: string[];
	};
}

/** Full-transcript entry (includes pre-compaction history). */
export interface TranscriptEntry {
	id: string;
	parentId: string | null;
	type: string;
	timestamp: string;
	message?: AgentMessage;
	summary?: string;
	fromId?: string;
	firstKeptEntryId?: string;
	tokensBefore?: number;
	customType?: string;
	content?: unknown;
	display?: boolean;
}

/** Read the active branch including entries hidden by compaction. */
export async function getTranscriptPage(options: {
	limit?: number;
	before?: number;
	sessionPath?: string;
} = {}): Promise<{
	entries: TranscriptEntry[];
	total: number;
	start: number;
	end: number;
	hasMore: boolean;
}> {
	return (await sendCommand({ type: "get_transcript_page", ...options })) as {
		entries: TranscriptEntry[];
		total: number;
		start: number;
		end: number;
		hasMore: boolean;
	};
}

/** Fetch an out-of-band history attachment (base64). */
export async function getAttachment(attachmentId: string): Promise<{
	id: string;
	mimeType: string;
	bytes: number;
	data: string;
}> {
	return (await sendCommand({ type: "get_attachment", attachmentId })) as {
		id: string;
		mimeType: string;
		bytes: number;
		data: string;
	};
}

// ============================================================================
// Typed engine command surface (mirrors packages/coding-agent/src/modes/rpc/rpc-types.ts)
// ============================================================================

import type { ImageContent, Model } from "@earendil-works/pi-ai";
import type { AgentMessage, ThinkingLevel } from "@earendil-works/pi-agent-core";

export type { ThinkingLevel };

export type MessageDeliveryMode = "one-at-a-time" | "all";

export interface BashResult {
	stdout: string;
	stderr: string;
	exitCode: number;
	cancelled?: boolean;
}

export interface SessionStats {
	tokens?: number;
	cost?: number;
	durationMs?: number;
	messageCount?: number;
	contextUsage?: { tokens: number | null; contextWindow: number; percent: number | null };
	[key: string]: unknown;
}

/** `get_state` / `get_session_snapshot` state payload. */
export interface EngineSessionState {
	model?: { provider: string; id: string; name?: string };
	thinkingLevel?: string;
	permissionMode?: PermissionMode;
	planMode?: boolean;
	/** Active agent mode ("default", "learn", or a custom mode name). */
	agentMode?: string;
	/** Mode prompt variables in effect, e.g. { level: "beginner" }. */
	agentModeVariables?: Record<string, string>;
	sessionName?: string;
	sessionId?: string;
	sessionFile?: string;
	activationId?: number;
	cwd?: string;
	isCompacting?: boolean;
	autoCompactionEnabled?: boolean;
	steeringMode?: MessageDeliveryMode;
	followUpMode?: MessageDeliveryMode;
	messageCount?: number;
	pendingMessageCount?: number;
}

export interface LlamaCppModelStatus {
	id: string;
	name: string;
	contextWindow: number;
	maxTokens: number;
	reasoning: boolean;
	vision: boolean;
	thinkingLevels: string[];
	samplingParams?: Record<string, unknown>;
}

export interface LlamaCppStatus {
	baseUrl: string;
	reachable: boolean;
	error?: string;
	buildInfo?: string;
	modelPath?: string;
	contextWindow?: number;
	vision: boolean;
	reasoning: boolean;
	reasoningFormat: "effort" | "enable-thinking" | "thinking" | "none";
	thinkingFormat?: "llama-cpp" | "chat-template";
	supportsReasoningEffort: boolean;
	supportsTools: boolean;
	supportsPreserveReasoning: boolean;
	models: LlamaCppModelStatus[];
}

export interface CompactionResult {
	summary?: string;
	tokensBefore?: number;
	tokensAfter?: number;
	cancelled?: boolean;
}

export interface ForkMessagesResult {
	messages: Array<{ entryId: string; text: string }>;
}

export interface GetEntriesResult {
	entries: Array<{
		id: string;
		type: string;
		parentId: string | null;
		message?: { role: AgentRole };
		label?: string;
	}>;
	leafId: string | null;
}

export interface SwitchSessionResult {
	cancelled: boolean;
	/** True when the target runtime was still live in the background (Phase 2
	 *  re-attach) rather than freshly created. */
	reattached?: boolean;
	/** State of the re-attached runtime at switch time — lets the UI adopt an
	 *  in-flight turn immediately instead of waiting for the next event. */
	snapshot?: { running: boolean; needsInput: boolean; pendingMessageCount: number };
	/** Engine activation id for this switch; frames with another value are stale. */
	activationId?: number;
	/** Authoritative identity of the switched-to session (absent when cancelled).
	 *  Adopting these keeps tab labels and the workspace indicator correct even
	 *  when the session_start event races the optimistic UI update. */
	sessionFile?: string;
	sessionId?: string;
	sessionName?: string | null;
	cwd?: string;
}

export interface NewSessionResult {
	cancelled: boolean;
}

export interface ForkResult {
	text: string;
	cancelled: boolean;
}

export interface RewindToEntryResult {
	text: string;
}

export interface CloneResult {
	cancelled: boolean;
}

export interface ExportHtmlResult {
	path: string;
}

export interface LastAssistantTextResult {
	text: string | null;
}

export interface SetModelResult {
	provider: string;
	id: string;
	name?: string;
	api?: string;
	contextWindow?: number;
	maxTokens?: number;
	reasoning?: boolean;
	input?: string[];
	cost?: Record<string, number>;
}

export interface CycleModelResult {
	model: SetModelResult;
	thinkingLevel: ThinkingLevel;
	isScoped: boolean;
}

export interface GetMessagesResult {
	messages: AgentMessage[];
	/** Present when the engine supports paging; otherwise derive from messages. */
	total?: number;
	start?: number;
	end?: number;
	hasMore?: boolean;
}

export interface SessionTreeFlatNode {
	id: string;
	parentId: string | null;
	type: string;
	messageRole?: string;
	timestamp?: string;
	label?: string;
	labelTimestamp?: string;
}

export interface GetTreeResult {
	tree?: SessionTreeNode[];
	nodes?: SessionTreeFlatNode[];
	leafId: string | null;
	version?: number;
}

export interface RpcSlashCommand {
	/** Command name (without leading slash) */
	name: string;
	/** Human-readable description */
	description?: string;
	/** What kind of command this is */
	source: "extension" | "prompt" | "skill";
	/** Source metadata for the owning resource */
	sourceInfo: {
		type: string;
		path?: string;
		package?: string;
		[key: string]: unknown;
	};
}

export interface GetCommandsResult {
	commands: RpcSlashCommand[];
}

// ---- prompting ----
export const prompt = (
	message: string,
	images?: ImageContent[],
	sessionPath?: string,
	options?: { voiceTurn?: boolean },
) => sendCommand({ type: "prompt", message, images, sessionPath, voiceTurn: options?.voiceTurn });
export const steer = (message: string, images?: ImageContent[], sessionPath?: string) =>
	sendCommand({ type: "steer", message, images, sessionPath });
export const followUp = (message: string, images?: ImageContent[], sessionPath?: string) =>
	sendCommand({ type: "follow_up", message, images, sessionPath });
export const abort = (sessionPath?: string) => sendCommand({ type: "abort", sessionPath });
/** Retrieve and remove queued steering/follow-up text — for Esc-to-dequeue, restore the result in the editor. */
export const clearQueue = (sessionPath?: string) =>
	sendCommand({ type: "clear_queue", sessionPath }) as Promise<{ steering: string[]; followUp: string[] }>;
/** Remove a single queued message by kind and index (order as reported by queue_update). */
export const removeQueued = (kind: "steering" | "followUp", index: number, sessionPath?: string) =>
	sendCommand({ type: "queue_remove", kind, index, sessionPath }) as Promise<{ removed: boolean }>;
export const newSession = (parentSession?: string, cwd?: string) =>
	sendCommand({ type: "new_session", parentSession, cwd });
export const clearConversation = () =>
	sendCommand({ type: "clear_conversation" }) as Promise<{ cancelled: boolean }>;

// ---- state / model ----
export const getState = () => sendCommand({ type: "get_state" });
export const setModel = (provider: string, modelId: string) =>
	sendCommand({ type: "set_model", provider, modelId });
export const cycleModel = () => sendCommand({ type: "cycle_model" });
export const getAvailableModels = () =>
	sendCommand({ type: "get_available_models" }) as Promise<{ models: Model<any>[] }>;
export const refreshModels = () => sendCommand({ type: "refresh_models" });

export const getLlamaCppStatus = () =>
	sendCommand({ type: "get_llama_cpp_status" }) as Promise<LlamaCppStatus>;

export const getDecisionModels = () =>
	sendCommand({ type: "get_decision_models" }) as Promise<{
		models: DecisionModelInfo[];
		autoContinue: ResolvedAutoContinueSettings;
	}>;

export const getAutoContinueSettings = () =>
	sendCommand({ type: "get_auto_continue_settings" }) as Promise<ResolvedAutoContinueSettings>;

export const setAutoContinueSettings = (settings: AutoContinueSettings) =>
	sendCommand({ type: "set_auto_continue_settings", settings });

export const setCronModel = (model?: string) => sendCommand({ type: "set_cron_model", model });

export const setCronDurableRuns = (enabled: boolean) =>
	sendCommand({ type: "set_cron_durable", enabled });

export const setRecipeSettings = (
	settings: RecipeSettingsPatch,
	scope: "global" | "project" = "global",
) =>
	sendCommand({ type: "set_recipe_settings", settings, scope }) as Promise<{
		settings: RecipeSettings;
	}>;

// ---- thinking ----
export const setThinkingLevel = (level: ThinkingLevel) =>
	sendCommand({ type: "set_thinking_level", level });
export const cycleThinkingLevel = () => sendCommand({ type: "cycle_thinking_level" });

/** Runtime system-prompt addendum: composed on every turn while set, cleared
 *  with null. Not persisted, only affects the active session until cleared. */
export const setSystemPromptAddendum = (addendum: string | null) =>
	sendCommand({ type: "set_system_prompt_addendum", addendum });

// ---- permission mode ----
export const getPermissionMode = () =>
	sendCommand({ type: "get_permission_mode" }) as Promise<{ mode: PermissionMode }>;
export const setPermissionMode = (mode: PermissionMode) =>
	sendCommand({ type: "set_permission_mode", mode });

// ---- plan mode ----
export const getPlanMode = () =>
	sendCommand({ type: "get_plan_mode" }) as Promise<{ enabled: boolean }>;
export const setPlanMode = (enabled: boolean) =>
	sendCommand({ type: "set_plan_mode", enabled }) as Promise<{ success: boolean }>;

// ---- agent mode (prompt overlay + tool allowlist) ----
export interface AgentModeInfo {
	name: string;
	description: string;
	source: string;
	tools: string[];
}
/** Switch mode; records it in the session by default so a resume restores it. */
export const setMode = (
	mode: string,
	variables?: Record<string, string>,
	options?: { persist?: boolean; recordInSession?: boolean },
) =>
	sendCommand({
		type: "set_mode",
		mode,
		variables,
		persist: options?.persist,
		recordInSession: options?.recordInSession,
	}) as Promise<{ mode: string; variables: Record<string, string> }>;

export const listModes = () =>
	sendCommand({ type: "list_modes" }) as Promise<{ active: string; modes: AgentModeInfo[] }>;

// ---- Learn Mode progress ----
export interface LearnProgressPayload {
	progress: unknown;
	badges: Array<{ id: string; label: string; unlocked: boolean }>;
}
export const learnGetProgress = () =>
	sendCommand({ type: "learn_get_progress" }) as Promise<LearnProgressPayload>;
export const learnRecord = (input: {
	kind: "exercise" | "quiz" | "lesson";
	threadId: string;
	exerciseId?: string;
	quizId?: string;
	lessonId?: string;
	solved?: boolean;
	hintsUsed?: number;
	score?: number;
	total?: number;
	completed?: boolean;
	sectionId?: string;
}) => sendCommand({ type: "learn_record", ...input }) as Promise<LearnProgressPayload>;
export const learnReset = (scope: "progress" | "all" = "progress") =>
	sendCommand({ type: "learn_reset", scope }) as Promise<LearnProgressPayload>;
export interface LearnLessonSummary {
	id: string;
	title: string;
	path: string;
	updatedAt: number;
}
export const learnListLessons = () =>
	sendCommand({ type: "learn_list_lessons" }) as Promise<{ lessons: LearnLessonSummary[] }>;

/** Grant session-scoped allow rules (the approval card's "Always allow"). */
export const addSessionAllowRules = (rules: string[]) =>
	sendCommand({ type: "add_session_allow_rules", rules }) as Promise<{ success: boolean }>

// ---- auth ----
export const reloadAuth = () => sendCommand({ type: "reload_auth" });

/** Kick off an OAuth sign-in on the engine (`/login <id>` equivalent). The
 *  flow's progress arrives as `oauth_status` events. */
export const oauthLogin = (providerId: string) =>
	sendCommand({ type: "oauth_login", providerId });

// ---- MCP ----
export interface McpServerState {
	name: string;
	status: "ok" | "error" | "connecting" | "disabled";
	toolCount?: number;
	error?: string;
	/** The server rejected the request and needs OAuth sign-in. */
	authRequired?: boolean;
	source?: "global" | "project";
}

export const getMcpStatus = () =>
	sendCommand({ type: "mcp_status" }) as Promise<{ servers: McpServerState[] }>;

export interface McpCatalogConfig {
	name: string;
	transport: "stdio" | "http" | "sse";
	commandOrUrl: string;
	args?: string[];
	cwd?: string;
	env?: Record<string, string>;
	headers?: Record<string, string>;
	timeoutMs?: number;
	disabled?: boolean;
	oauth?: boolean | Record<string, unknown>;
}

/** A ready-made integration the engine can seed and the desktop can add. */
export interface McpCatalogEntry {
	id: string;
	name: string;
	title: string;
	description: string;
	requirements: string;
	docsUrl: string;
	/** Catalog grouping: app integrations (default) or vendored business servers. */
	category?: "app" | "business";
	config: McpCatalogConfig;
}

export const getMcpCatalog = () =>
	sendCommand({ type: "mcp_catalog" }) as Promise<{ servers: McpCatalogEntry[] }>;

export const startMcpOAuth = (name: string) =>
	sendCommand({ type: "mcp_oauth_start", name }) as Promise<{ started: boolean; name: string }>;

export const disconnectMcpOAuth = (name: string) =>
	sendCommand({ type: "mcp_oauth_disconnect", name }) as Promise<{ ok: boolean; name: string }>;

/** OAuth progress for an MCP server; browser URLs are opened by the desktop. */
export interface McpOAuthStatusEvent {
	type: "mcp_oauth_status";
	name: string;
	phase: "browser" | "success" | "error";
	url?: string;
	error?: string;
	message?: string;
}

/** Reload the engine's settings and resources, including MCP server clients.
 *  Deferred by the caller while a turn is running. */
export const reloadEngine = () =>
	sendCommand({ type: "reload" }) as Promise<{ success: boolean }>;

/** Reconnect one server, or every server when `name` is omitted. A call made
 *  during a turn is deferred by the engine and applied at the natural turn end. */
export const reconnectMcp = (name?: string) =>
	sendCommand({ type: "mcp_reconnect", ...(name ? { name } : {}) }) as Promise<{
		ok: boolean;
		error?: string;
		deferred: boolean;
		name?: string;
	}>;

// ---- queue modes ----
/** Desktop-browser prefs (settings page): live toggles + persisted file. */
export const setDownloadFolder = (folder: string) =>
	invoke<void>("browser_download_folder_pick", { folder });
export const setAgentServerEnabled = (enabled: boolean) =>
	invoke<void>("browser_set_agent_server_enabled", { enabled });
export const getAgentServerUrl = () =>
	invoke<string | null>("browser_agent_server_url");
export const getBrowserPermissionMode = () => invoke<string>("browser_get_permission_mode");
export const setBrowserPermissionMode = (mode: "ask" | "auto") =>
	invoke<void>("browser_set_permission_mode", { mode });

export const setSteeringMode = (mode: MessageDeliveryMode) =>
	sendCommand({ type: "set_steering_mode", mode });
export const setFollowUpMode = (mode: MessageDeliveryMode) =>
	sendCommand({ type: "set_follow_up_mode", mode });
export const setDiffusionVisuals = (enabled: boolean) =>
	sendCommand({ type: "set_diffusion_visuals", enabled });

// ---- compaction ----
export const compact = (customInstructions?: string) =>
	sendCommand({ type: "compact", customInstructions });
export const setAutoCompaction = (enabled: boolean) =>
	sendCommand({ type: "set_auto_compaction", enabled });

// ---- retry ----
export const setAutoRetry = (enabled: boolean) =>
	sendCommand({ type: "set_auto_retry", enabled });
export const abortRetry = () => sendCommand({ type: "abort_retry" });

// ---- bash ----
export const bash = (command: string, excludeFromContext = false) =>
	sendCommand({ type: "bash", command, excludeFromContext });
export const abortBash = () => sendCommand({ type: "abort_bash" });

// ---- session ----
export type CloudUsageRange = "24h" | "7d" | "30d";

export interface CloudUsageCounts {
	request_count?: number;
	usage_usd?: number;
	input_tokens?: number;
	cached_input_tokens?: number;
	output_tokens?: number;
}

export interface CloudUsageGroup extends CloudUsageCounts {
	model: string;
}

export interface CloudUsageBucket extends CloudUsageCounts {
	from: string;
	until: string;
	partial?: boolean;
	groups?: CloudUsageGroup[];
}

export interface CloudUsageResponse {
	range: CloudUsageRange;
	scope?: string;
	granularity?: "hour" | "day";
	from?: string;
	until?: string;
	totals?: CloudUsageCounts & { groups?: CloudUsageGroup[] };
	buckets?: CloudUsageBucket[];
}

export interface CloudBalanceResponse {
	included?: {
		balance_usd?: number;
		allowance_usd?: number;
		period?: { from?: string; until?: string };
		session?: { remaining_percent?: number; resets_at?: string };
		weekly?: { remaining_percent?: number; resets_at?: string };
	};
	purchased?: { balance_usd?: number };
}

export interface CloudUsageReport {
	usage: CloudUsageResponse;
	balance?: CloudBalanceResponse;
}

export const getCloudUsage = (options?: {
	range?: CloudUsageRange;
	groupByModel?: boolean;
}) => sendCommand({ type: "get_cloud_usage", ...options }) as Promise<CloudUsageReport>;
export const getSessionStats = () => sendCommand({ type: "get_session_stats" }) as Promise<SessionStats>;
export const exportHtml = (outputPath?: string) =>
	sendCommand({ type: "export_html", outputPath }) as Promise<ExportHtmlResult>;
export const switchSession = (sessionPath: string, cwd?: string) =>
	sendCommand({ type: "switch_session", sessionPath, cwd }) as Promise<SwitchSessionResult>;
export const getSessionsStatus = () =>
	sendCommand({ type: "get_sessions_status" }) as Promise<{ sessions: RuntimeSessionStatus[] }>;
export const abortSession = (sessionPath: string) =>
	sendCommand({ type: "abort_session", sessionPath }) as Promise<{ found: boolean }>;

/** Forward live events from a detached (background) runtime. */
export const subscribeSession = (sessionPath: string) =>
	sendCommand({ type: "subscribe_session", sessionPath }) as Promise<{
		subscribed: boolean;
		sessionFile?: string;
		sessionId?: string;
		activationId?: number;
		active?: boolean;
	}>;

export const unsubscribeSession = (sessionPath: string) =>
	sendCommand({ type: "unsubscribe_session", sessionPath }) as Promise<{ unsubscribed: boolean }>;
export const stopWorkflowRun = (runId: string) =>
	sendCommand({ type: "stop_workflow_run", runId }) as Promise<{ stopped: boolean }>;
export const killSubagent = (subagentId: string) =>
	sendCommand({ type: "kill_subagent", subagentId }) as Promise<{ subagent: SubAgentRecord }>;
export const rerunSubagent = (subagentId: string) =>
	sendCommand({ type: "rerun_subagent", subagentId }) as Promise<{ id: string }>;
export const removeSubagent = (subagentId: string) =>
	sendCommand({ type: "remove_subagent", subagentId }) as Promise<{ removed: boolean }>;
export const fork = (entryId: string) =>
	sendCommand({ type: "fork", entryId }) as Promise<ForkResult>;
/** Move the leaf to just before a user message in the same session file. */
export const rewindToEntry = (entryId: string) =>
	sendCommand({ type: "rewind_to_entry", entryId }) as Promise<RewindToEntryResult>;
export const clone = () => sendCommand({ type: "clone" }) as Promise<CloneResult>;
export const getForkMessages = () =>
	sendCommand({ type: "get_fork_messages" }) as Promise<ForkMessagesResult>;
export const getEntries = (since?: string) =>
	sendCommand({ type: "get_entries", since }) as Promise<GetEntriesResult>;
export const getTree = (flat = false) =>
	sendCommand({ type: "get_tree", flat }) as Promise<GetTreeResult>;

export interface RpcSessionInfo {
	path: string;
	id: string;
	cwd: string;
	name?: string;
	/** Platform sessions carry their linked workspace (absent for engine sessions). */
	workspaceId?: string;
	workspaceName?: string;
	/** Platform sessions: an answer arrived after the owner's last read mark. */
	unread?: boolean;
	parentSessionPath?: string;
	created: string;
	modified: string;
	messageCount: number;
	firstMessage: string;
	model?: string;
	totalTokens?: number;
	totalCost?: number;
}

export const listSessions = (limit?: number) =>
	sendCommand({ type: "list_sessions", limit }) as Promise<{ sessions: RpcSessionInfo[] }>;
export const getLastAssistantText = () =>
	sendCommand({ type: "get_last_assistant_text" }) as Promise<LastAssistantTextResult>;
export const setSessionName = (name: string) =>
	sendCommand({ type: "set_session_name", name });
export const setEntryLabel = (entryId: string, label: string | undefined) =>
	sendCommand({ type: "set_entry_label", entryId, label }) as Promise<void>;

// ---- messages ----
export const getMessages = (options?: { limit?: number; before?: number; sessionPath?: string }) =>
	sendCommand({ type: "get_messages", ...options }) as Promise<GetMessagesResult>;

/** One activation round trip: state + stats together. */
export const getSessionSnapshot = () =>
	sendCommand({ type: "get_session_snapshot" }) as Promise<{
		state: EngineSessionState;
		stats: SessionStats;
	}>;

// ---- file history / rewind ----
export interface RewindResult {
	steps: number;
	filesChanged: string[];
	insertions: number;
	deletions: number;
}
export const rewind = (steps?: number) =>
	sendCommand({ type: "rewind", steps }) as Promise<RewindResult>;

// ---- session import/export (jsonl) ----
export const exportJsonl = (outputPath?: string) =>
	sendCommand({ type: "export_jsonl", outputPath }) as Promise<ExportHtmlResult>;
export const importJsonl = (inputPath: string) =>
	sendCommand({ type: "import_jsonl", inputPath }) as Promise<SwitchSessionResult>;

// ---- commands (slash-command discovery) ----
export const getCommands = () =>
	sendCommand({ type: "get_commands" }) as Promise<GetCommandsResult>;

export async function onRpcEvent(handler: (event: RpcEvent) => void): Promise<UnlistenFn> {
	return await listen<unknown>("rpc://event", (payload) => {
		const raw = payload.payload;
		if (typeof raw !== "string") {
			handler(raw as RpcEvent);
			return;
		}
		try {
			handler(JSON.parse(raw) as RpcEvent);
		} catch (error) {
			console.warn("Dropping malformed RPC event", error);
		}
	});
}

/** Replay frames buffered before the listener was registered. */
export async function markRpcReady(): Promise<number> {
	return (await invoke("rpc_ready")) as number;
}

export async function onMenuAction(handler: (action: string) => void): Promise<UnlistenFn> {
	return await listen<unknown>("menu://action", (payload) => {
		handler(String(payload.payload));
	});
}

/** The CLI engine process exited unexpectedly (stdout closed). */
export async function onCliExited(handler: () => void): Promise<UnlistenFn> {
	return await listen("desktop://cli-exited", () => handler());
}

/** The installed CLI engine is newer than this desktop build (kept, not downgraded). */
export async function onEngineVersionSkew(
	handler: (info: { cli: string; desktop: string }) => void,
): Promise<UnlistenFn> {
	return await listen<{ cli: string; desktop: string }>("desktop://engine-version-skew", (payload) => {
		handler(payload.payload);
	});
}

/** The WebKitGTK WebProcess crashed; the Rust shell already reloaded the webview. */
export async function onWebProcessCrashed(handler: () => void): Promise<UnlistenFn> {
	return await listen("desktop://webprocess-crashed", () => handler());
}

// ============================================================================
// Git / filesystem utilities exposed by the Tauri shell.
// ============================================================================

export interface DirEntry {
	path: string;
	name: string;
	is_dir: boolean;
	children: DirEntry[];
}

export async function listDirectory(
	cwd: string,
	maxDepth = 8,
): Promise<DirEntry[]> {
	return await invoke<DirEntry[]>("list_directory", { cwd, maxDepth });
}

export interface FileInfo {
	size: number;
	mimeType: string;
}

export async function fileInfo(path: string): Promise<FileInfo> {
	const res = await invoke<{ size: number; mime_type: string }>("file_info", { path });
	return { size: res.size, mimeType: res.mime_type };
}

export async function readFileBase64(
	path: string,
): Promise<{ content: string; mimeType: string }> {
	const res = await invoke<{ content: string; mime_type: string }>("read_file_base64", {
		path,
	});
	return { content: res.content, mimeType: res.mime_type };
}

/** Write base64 bytes to a path the user chose with the native save dialog. */
export async function writeFileBase64(path: string, content: string): Promise<void> {
	await invoke("write_file_base64", { path, content });
}

export type GitFileStatus = "modified" | "added" | "deleted" | "renamed" | "untracked";

export interface GitFileChange {
	path: string;
	status: GitFileStatus;
	staged: boolean;
}

export interface GitBranch {
	name: string;
	ahead: number;
	behind: number;
}

export interface GitStatus {
	branch: GitBranch | null;
	staged: GitFileChange[];
	unstaged: GitFileChange[];
	untracked: GitFileChange[];
}

export async function gitStatus(cwd: string): Promise<GitStatus> {
	return await invoke<GitStatus>("git_status", { cwd });
}

export async function gitStage(cwd: string, paths: string[]): Promise<void> {
	return await invoke<void>("git_stage", { cwd, paths });
}

export async function gitUnstage(cwd: string, paths: string[]): Promise<void> {
	return await invoke<void>("git_unstage", { cwd, paths });
}

export async function gitDiscard(cwd: string, path: string): Promise<void> {
	return await invoke<void>("git_discard", { cwd, path });
}

/** Staged diff plus its stat, capped engine-side for the message prompt. */
export interface StagedDiff {
	stat: string;
	diff: string;
	truncated: boolean;
}

export async function gitStagedDiff(cwd: string, limit?: number): Promise<StagedDiff> {
	return await invoke<StagedDiff>("git_staged_diff", { cwd, limit });
}

/** Commit the index; resolves with the short hash of the new commit. */
export async function gitCommit(cwd: string, message: string, amend = false): Promise<string> {
	return await invoke<string>("git_commit", { cwd, message, amend });
}

/** One-shot commit message for a staged diff (engine call, no agent turn). */
export function generateCommitMessage(stat: string, diff: string, model?: string): Promise<{ message: string }> {
	return sendCommand({ type: "commit_message", stat, diff, model }) as Promise<{ message: string }>;
}

/** Outcome of an inline completion request. */
export interface PredictionResult {
	/** Completion text, empty when the position was rejected. */
	text: string;
	/** True when the engine refused rather than completing. */
	rejected?: boolean;
	/** Why: `inside-string`, `inside-comment`, `too-small`, `prediction disabled`, … */
	reason?: string;
	/** "provider/modelId" that answered, so a cache key can change when the model does. */
	model?: string;
	/** Token budget the engine actually used. */
	maxTokens?: number;
}

export interface PredictionRequest {
	text: string;
	/** Caret offset in UTF-16 code units, matching JavaScript string indexing. */
	cursorOffset: number;
	/** "provider/modelId"; defaults to the session model and must support FIM. */
	model?: string;
	maxTokens?: number;
	timeoutMs?: number;
	suffixLimit?: number;
	/** Token for `cancelPrediction`; without one a request can only time out. */
	requestToken?: string;
}

/**
 * One inline FIM completion at a caret position.
 *
 * The engine owns the safety analysis (inside a string or comment?) and the protocol
 * choice, so this is transport only: treat `rejected` as a normal result, not an error.
 * Autocomplete is off by default and answers with `rejected` until `prediction.enabled`
 * is set.
 */
export function requestPrediction(request: PredictionRequest): Promise<PredictionResult> {
	return sendCommand({ type: "prediction", ...request }) as Promise<PredictionResult>;
}

/** Abort an in-flight completion. Idempotent, and false when nothing was pending. */
export function cancelPrediction(requestToken: string): Promise<{ cancelled: boolean }> {
	return sendCommand({ type: "cancel_prediction", requestToken }) as Promise<{ cancelled: boolean }>;
}

/** Open Terminal sandbox connection state (engine `get_open_terminal`). */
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

export interface OpenTerminalStatus {
	configured: boolean;
	enabled: boolean;
	url?: string;
	workspace?: string;
	hasApiKey: boolean;
	connected: boolean;
	error?: string;
	features?: OpenTerminalFeatures;
}

export function getOpenTerminal(): Promise<OpenTerminalStatus> {
	return sendCommand({ type: "get_open_terminal" }) as Promise<OpenTerminalStatus>;
}

/** Probe a URL and key without saving them. */
export function testOpenTerminal(url: string, apiKey?: string): Promise<OpenTerminalStatus> {
	return sendCommand({ type: "open_terminal_test", url, apiKey }) as Promise<OpenTerminalStatus>;
}

/** Save the connection (key goes to the engine's 0600 file) and update the toolset. */
export function setOpenTerminal(patch: {
	enabled?: boolean;
	url?: string;
	workspace?: string;
	apiKey?: string | null;
}): Promise<OpenTerminalStatus> {
	return sendCommand({ type: "set_open_terminal", ...patch }) as Promise<OpenTerminalStatus>;
}

// ---------------------------------------------------------------------------
// Open Terminal local Docker container (Rust commands)
// ---------------------------------------------------------------------------

export interface OpenTerminalContainerInfo {
	name: string;
	image: string;
	running: boolean;
	status: string;
	port?: number;
}

export interface OpenTerminalDockerStatus {
	dockerInstalled: boolean;
	daemonRunning: boolean;
	version?: string;
	container?: OpenTerminalContainerInfo;
}

export function openTerminalDockerStatus(name?: string): Promise<OpenTerminalDockerStatus> {
	return invoke<OpenTerminalDockerStatus>("open_terminal_docker_status", { name });
}

export function openTerminalDockerSetup(args: {
	name?: string;
	image?: string;
	apiKey: string;
	port?: number;
}): Promise<{ name: string; image: string; port: number }> {
	return invoke("open_terminal_docker_setup", args);
}

export function openTerminalDockerAction(
	action: "start" | "stop" | "remove",
	name?: string,
): Promise<void> {
	return invoke("open_terminal_docker_action", { action, name });
}

export function openTerminalDockerLogs(name?: string, tail?: number): Promise<string> {
	return invoke("open_terminal_docker_logs", { name, tail });
}

export function openTerminalInstallDocker(): Promise<string> {
	return invoke("open_terminal_install_docker");
}

/** A model the engine knows can serve fill-in-the-middle completions. */
export interface FimModel {
	provider: string;
	id: string;
	name: string;
}

/** Models offered to the settings page, limited to providers with a FIM endpoint. */
export function getFimModels(): Promise<{ models: FimModel[]; sessionModel?: string }> {
	return sendCommand({ type: "get_fim_models" }) as Promise<{ models: FimModel[]; sessionModel?: string }>;
}

/**
 * Change inline-completion settings on the running engine.
 *
 * Partial: omitted fields are unchanged and `null` clears one. The engine persists the
 * result to `scope`, so this both takes effect now and survives a restart.
 */
export function setPredictionSettings(
	settings: PredictionSettingsPatch,
	scope: "global" | "project" = "global",
): Promise<{ settings: PredictionSettings }> {
	return sendCommand({ type: "set_prediction_settings", settings, scope }) as Promise<{
		settings: PredictionSettings;
	}>;
}

/** One matched line from a workspace text search. */
export interface WorkspaceSearchMatch {
	path: string;
	line: number;
	text: string;
}

export interface IdeDirEntry {
	path: string;
	name: string;
	is_dir: boolean;
}

/** One directory level for the lazy explorer. */
export async function listDir(path: string): Promise<IdeDirEntry[]> {
	return await invoke<IdeDirEntry[]>("ide_list_dir", { path });
}

/** Workspace-relative file list for Quick Open (bounded, skip-list aware). */
export async function indexWorkspaceFiles(root: string): Promise<string[]> {
	return await invoke<string[]>("ide_index_files", { root });
}

/** Show the path in Finder / Explorer / the desktop file manager. */
export async function revealPath(path: string): Promise<void> {
	return await invoke<void>("ide_reveal_path", { path });
}

export interface WorkspaceSearchOptions {
	caseSensitive?: boolean;
	wholeWord?: boolean;
}

export async function searchWorkspace(
	root: string,
	query: string,
	options: WorkspaceSearchOptions = {},
): Promise<WorkspaceSearchMatch[]> {
	return await invoke<WorkspaceSearchMatch[]>("ide_search_workspace", {
		root,
		query,
		caseSensitive: options.caseSensitive ?? false,
		wholeWord: options.wholeWord ?? false,
	});
}

export async function createDirectory(path: string): Promise<void> {
	return await invoke<void>("ide_create_dir", { path });
}

export async function createFile(path: string): Promise<void> {
	return await invoke<void>("ide_create_file", { path });
}

export async function deletePath(path: string, isDir: boolean): Promise<void> {
	return await invoke<void>("ide_delete_path", { path, isDir });
}

export async function renamePath(from: string, to: string): Promise<void> {
	return await invoke<void>("ide_rename_path", { from, to });
}

/** Content of `path` at a revision: "HEAD" or "index" (staged). Null = no blob. */
export async function gitFileContent(
	cwd: string,
	path: string,
	rev: "HEAD" | "index",
): Promise<string | null> {
	return await invoke<string | null>("git_file_content", { cwd, path, rev });
}

export async function gitDiff(
	cwd: string,
	path: string,
	staged = false,
): Promise<string> {
	return await invoke<string>("git_diff", { cwd, path, staged });
}

export interface GitBranchDiff {
	/** Resolved base ref (e.g. origin/main); null when the repo has none and HEAD was used. */
	base: string | null;
	diff: string;
}

/** Diff from the branch merge-base with its base ref to the working tree. */
export async function gitBranchDiff(cwd: string): Promise<GitBranchDiff> {
	return await invoke<GitBranchDiff>("git_branch_diff", { cwd });
}

export async function readTextFile(path: string): Promise<string> {
	return await invoke<string>("read_text_file", { path });
}

/** Workspace preselected by the `pi --desktop` CLI launcher (A_CODER_DESKTOP_WORKSPACE). */
export async function getInitialWorkspace(): Promise<string | null> {
	return await invoke<string | null>("get_initial_workspace");
}

export async function listFiles(
	cwd: string,
	extension: string,
	maxResults = 200,
	maxDepth = 5,
): Promise<string[]> {
	return await invoke<string[]>("list_files", {
		cwd,
		extension,
		maxResults,
		maxDepth,
	});
}

// ============================================================================
// Settings file I/O (Tauri commands)
// ============================================================================

export interface SettingsPaths {
	global: string;
	project?: string;
	auth: string;
	models: string;
	agentDir: string;
}

export async function getSettingsPaths(cwd?: string): Promise<SettingsPaths> {
	return await invoke("get_settings_paths", { args: { cwd } });
}

export interface ReadFileArgs {
	scope: string;
	cwd?: string;
}

export async function readSettingsFile(args: ReadFileArgs): Promise<Record<string, unknown>> {
	const raw = await invoke("read_settings_file", {
		args: { scope: args.scope, cwd: args.cwd },
	});
	return (raw as Record<string, unknown>) ?? {};
}

export interface WriteFileArgs {
	scope: string;
	cwd?: string;
	value: Record<string, unknown>;
}

export async function writeSettingsFile(args: WriteFileArgs): Promise<void> {
	await invoke("write_settings_file", {
		args: { scope: args.scope, cwd: args.cwd, value: args.value },
	});
}

export async function readAuthFile(): Promise<Record<string, unknown>> {
	const raw = await invoke("read_auth_file");
	return (raw as Record<string, unknown>) ?? {};
}

// Subagents: read the persisted subagent state file managed by a-coder.
export interface SubagentRecord {
	id: string;
	config: {
		id: string;
		task: string;
		provider?: string;
		model?: string;
		timeoutMs?: number;
		detached?: boolean;
	};
	status: "pending" | "running" | "completed" | "failed" | "killed";
	createdAt: string;
	updatedAt: string;
	lastOutput?: string;
	error?: string;
	exitCode?: number | null;
	sessionPath?: string;
}

export interface SubagentsFile {
	agents?: SubagentRecord[];
}

export async function readSubagentsFile(): Promise<SubagentRecord[]> {
	const raw = (await invoke("read_subagents_file")) as SubagentsFile | null;
	return raw?.agents ?? [];
}

// Agent Teams: read the on-disk team state (team.json + per-member unread
// inbox counts), managed by the same a-coder team-file module.
export interface TeamMember {
	agentId: string;
	name: string;
	agentType?: string;
	model?: string;
	joinedAt: number;
	isActive: boolean;
	worktreePath?: string;
	worktreeBranch?: string;
	gitRoot?: string;
	unread?: number;
}

export interface TeamFile {
	name: string;
	description?: string;
	createdAt: number;
	leadAgentId: string;
	members: TeamMember[];
}

export async function readTeams(): Promise<TeamFile[]> {
	const raw = (await invoke("read_teams")) as TeamFile[] | null;
	return raw ?? [];
}

// Project trust markers persisted by the desktop.
export async function getProjectTrust(cwd: string): Promise<boolean> {
	return await invoke<boolean>("get_project_trust", { args: { cwd } });
}

/** Canonical form of a path (real casing, symlinks resolved), or null when missing. */
export const canonicalizePath = (path: string) =>
	invoke<string | null>("canonicalize_path", { path }).then((v) => v ?? undefined);

export async function setProjectTrust(cwd: string, trusted: boolean): Promise<void> {
	await invoke("set_project_trust", { args: { cwd }, trusted });
}

// Share a session JSONL file as a GitHub gist via the `gh` CLI (Tauri shell command).
export interface ShareGistResult {
	url: string;
}

export async function shareSessionGist(path: string, publicGist = false): Promise<ShareGistResult> {
	return await invoke<ShareGistResult>("share_session_gist", { args: { path, public: publicGist } });
}

export interface WriteAuthArgs {
	value: Record<string, unknown>;
}

export async function writeAuthFile(args: WriteAuthArgs): Promise<void> {
	await invoke("write_auth_file", { value: args.value });
}

// ============================================================================
// models.json I/O — custom OpenAI-compatible providers and models.
// ============================================================================

export async function readModelsFile(): Promise<Record<string, unknown>> {
	const raw = await invoke("read_models_file");
	return (raw as Record<string, unknown>) ?? {};
}

export interface WriteModelsArgs {
	value: Record<string, unknown>;
}

export async function writeModelsFile(args: WriteModelsArgs): Promise<void> {
	await invoke("write_models_file", { value: args.value });
}

export interface FetchProviderModelsArgs {
	baseUrl: string;
	apiKey?: string;
}

export interface ProviderModelEntry {
	id: string;
	name?: string;
	contextWindow?: number;
	maxTokens?: number;
	reasoning?: boolean;
	input?: string[];
	cost?: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

// Fetch a custom provider's model list from `<baseUrl>/models` via a native
// (Rust/reqwest) HTTP call. The webview `fetch()` path is blocked by CORS for
// remote endpoints ("Load failed"), so this must stay on the Tauri side.
export async function fetchProviderModels(
	args: FetchProviderModelsArgs,
): Promise<ProviderModelEntry[]> {
	return await invoke<ProviderModelEntry[]>("fetch_provider_models", { args });
}

export async function readKeybindingsFile(): Promise<Record<string, unknown>> {
	const raw = await invoke("read_keybindings_file");
	return (raw as Record<string, unknown>) ?? {};
}

export interface WriteKeybindingsArgs {
	value: Record<string, unknown>;
}

export async function writeKeybindingsFile(args: WriteKeybindingsArgs): Promise<void> {
	await invoke("write_keybindings_file", { value: args.value });
}

export async function openInEditor(path: string): Promise<void> {
	await invoke("open_file_in_editor", { path });
}

export async function revealInFileManager(path: string): Promise<void> {
	await invoke("reveal_in_file_manager", { path });
}

export interface MemoryContent {
	content: string;
}

export async function getMemory(): Promise<MemoryContent> {
	return await invoke<MemoryContent>("get_memory");
}

export interface SetMemoryArgs {
	content: string;
}

export async function setMemory(args: SetMemoryArgs): Promise<void> {
	await invoke("set_memory", { args });
}

// ============================================================================
// Resource / skill management (drives a-coder resources subcommand)
// ============================================================================

export interface PathMetadata {
	source: string;
	scope: "user" | "project" | "temporary";
	origin: "package" | "top-level";
	baseDir?: string;
}

export interface ResolvedResource {
	path: string;
	enabled: boolean;
	metadata: PathMetadata;
}

export interface ResolvedPaths {
	extensions: ResolvedResource[];
	skills: ResolvedResource[];
	prompts: ResolvedResource[];
	themes: ResolvedResource[];
}

export interface ConfiguredPackage {
	source: string;
	scope: "user" | "project";
	filtered: boolean;
	installedPath?: string;
}

export interface ResourceToggleArgs {
	resourceType: "extensions" | "skills" | "prompts" | "themes";
	path: string;
	enabled: boolean;
	scope: "user" | "project";
	origin: "top-level" | "package";
	source?: string;
	baseDir?: string;
	cwd?: string;
}

export async function resolveResources(cwd?: string): Promise<ResolvedPaths> {
	const raw = (await invoke("resolve_resources", { args: { cwd } })) as {
		success?: boolean;
		data?: ResolvedPaths;
		error?: string;
	};
	if (raw?.success === false || raw?.error) {
		throw new Error(raw.error ?? "resolve_resources failed");
	}
	return raw?.data ?? { extensions: [], skills: [], prompts: [], themes: [] };
}

export interface SkillDetail {
	path: string;
	enabled: boolean;
	name: string;
	description: string;
	source: string;
	scope: string;
	origin: string;
}

/** Skills with display metadata for the Capabilities surface. Reads each
 *  skill's SKILL.md header in Rust so the list shows real names. */
export async function listSkillDetails(cwd?: string | null): Promise<SkillDetail[]> {
	const raw = (await invoke("list_skill_details", { args: { cwd: cwd ?? undefined } })) as
		| SkillDetail[]
		| null;
	return raw ?? [];
}

export async function listPackages(cwd?: string): Promise<ConfiguredPackage[]> {
	const raw = (await invoke("list_packages", { args: { cwd } })) as {
		success?: boolean;
		data?: ConfiguredPackage[];
		error?: string;
	};
	if (raw?.success === false || raw?.error) {
		throw new Error(raw.error ?? "list_packages failed");
	}
	return raw?.data ?? [];
}

export async function installPackage(source: string, local = false, cwd?: string): Promise<void> {
	const raw = (await invoke("install_package", {
		args: { source, local, cwd },
	})) as { success?: boolean; error?: string };
	if (raw?.success === false || raw?.error) {
		throw new Error(raw.error ?? "install_package failed");
	}
}

export async function removePackage(source: string, local = false, cwd?: string): Promise<void> {
	const raw = (await invoke("remove_package", {
		args: { source, local, cwd },
	})) as { success?: boolean; error?: string };
	if (raw?.success === false || raw?.error) {
		throw new Error(raw.error ?? "remove_package failed");
	}
}

export async function updatePackage(source?: string, cwd?: string): Promise<void> {
	const raw = (await invoke("update_package", {
		args: { source, cwd },
	})) as { success?: boolean; error?: string };
	if (raw?.success === false || raw?.error) {
		throw new Error(raw.error ?? "update_package failed");
	}
}

export async function toggleResource(args: ResourceToggleArgs): Promise<void> {
	const raw = (await invoke("toggle_resource", {
		args: {
			resource_type: args.resourceType,
			path: args.path,
			enabled: args.enabled,
			scope: args.scope,
			origin: args.origin,
			source: args.source,
			base_dir: args.baseDir,
			cwd: args.cwd,
		},
	})) as { success?: boolean; error?: string };
	if (raw?.success === false || raw?.error) {
		throw new Error(raw.error ?? "toggle_resource failed");
	}
}

// Legacy wrappers for runtime engine controls removed; the typed wrappers at the top
// of the file (`rpc.setThinkingLevel`, `rpc.cycleThinkingLevel`, etc.) supersede them.

// ---- Your Office commands ----

/** The Rust layer resolves each command with its `data` payload and rejects
 *  with the engine's error string — office wrappers are thin casts. */

export const officeList = () => sendCommand({ type: "office_list" }) as Promise<OfficeSnapshot>;

export interface OfficeCoworkerSession {
	path: string;
	cwd: string;
	name?: string;
	messageCount: number;
	turns: number;
	tokens: number;
	lastActivity: number;
}

export interface OfficeCoworkerDetails {
	coworkerId: string;
	name: string;
	handle: string;
	sessions: OfficeCoworkerSession[];
	totals: { sessions: number; turns: number; tokens: number; lastActivity: number };
}

export const officeCoworkerDetails = (coworkerId: string) =>
	sendCommand({ type: "office_coworker_details", coworkerId }) as Promise<OfficeCoworkerDetails>;

export const officeSaveCoworker = (coworker: OfficeCoworkerInput) =>
	sendCommand({ type: "office_coworker_save", coworker }) as Promise<{ coworker: OfficeCoworker }>;

export const officeDeleteCoworker = (id: string) =>
	sendCommand({ type: "office_coworker_delete", coworkerId: id });

export const officeSaveHuddle = (huddle: OfficeHuddleInput) =>
	sendCommand({ type: "office_huddle_save", huddle }) as Promise<{ huddleId: string }>;

export const officeDeleteHuddle = (id: string) =>
	sendCommand({ type: "office_huddle_delete", huddleId: id });

export const officeSend = (huddleId: string, text: string, images?: OfficeAttachment[]) =>
	sendCommand({
		type: "office_send",
		huddleId,
		text,
		images: images?.map((image) => ({ name: image.name, kind: image.kind, dataUrl: image.data })),
	}) as Promise<{ huddleId: string; messageId: string }>;

export const officeGetHuddle = (huddleId: string) =>
	sendCommand({ type: "office_huddle_get", huddleId }) as Promise<OfficeHuddlePayload | null>;

export const officeSearch = (query: string, limit?: number) =>
	sendCommand({ type: "office_search", query, limit }) as Promise<OfficeSearchHit[]>;

export const officeDeleteMessage = (huddleId: string, messageId: string) =>
	sendCommand({ type: "office_message_delete", huddleId, messageId }) as Promise<{ removed: boolean }>;

export const officeStop = (huddleId: string) => sendCommand({ type: "office_stop", huddleId });

export const officeRespond = (requestId: string, choice: string | null) =>
	sendCommand({ type: "office_respond", requestId, choice });

export const officeSaveErrand = (errand: OfficeErrandInput) =>
	sendCommand({ type: "office_errand_save", errand }) as Promise<{ errand: OfficeErrand }>;

export const officeDeleteErrand = (id: string) =>
	sendCommand({ type: "office_errand_delete", errandId: id });

export const officeRunErrand = (id: string) => sendCommand({ type: "office_errand_run", errandId: id });

// ---- Cron (scheduled tasks for the main agent) ---------------------------

export const cronList = () => sendCommand({ type: "cron_list" }) as Promise<CronSnapshot>;

export const cronCreate = (job: CronJobInput) =>
	sendCommand({ type: "cron_create", job }) as Promise<{ job: CronJob }>;

export const cronUpdate = (
	jobId: string,
	patch: Partial<
		Pick<
			CronJob,
			| "name"
			| "prompt"
			| "schedule"
			| "enabled"
			| "concurrencyPolicy"
			| "catchUpPolicy"
			| "variables"
			| "isolated"
			| "env"
		>
	>,
) => sendCommand({ type: "cron_update", jobId, patch }) as Promise<{ job: CronJob }>;

export const cronDelete = (jobId: string) => sendCommand({ type: "cron_delete", jobId });

export const cronRunNow = (jobId: string, variables?: Record<string, string>) =>
	sendCommand({ type: "cron_run_now", jobId, variables });

export const cronRuns = (jobId?: string, limit?: number) =>
	sendCommand({ type: "cron_runs", jobId, limit }) as Promise<{ runs: CronRun[] }>;

export const cronRevisions = (jobId: string) =>
	sendCommand({ type: "cron_revisions", jobId }) as Promise<{ revisions: CronJobRevision[] }>;

export const cronRestoreRevision = (jobId: string, revisionId: string) =>
	sendCommand({ type: "cron_restore_revision", jobId, revisionId }) as Promise<{ job: CronJob }>;

// ---- Durable projects -----------------------------------------------------

export const projectList = () =>
	sendCommand({ type: "project_list" }) as Promise<{ projects: ProjectSummary[] }>;

export const projectGet = (projectId: string, limit?: number) =>
	sendCommand({ type: "project_get", projectId, ...(limit !== undefined ? { limit } : {}) }) as Promise<{
		project: ProjectSummary;
		entries: ProjectTranscriptEntry[];
	}>;

export const projectSubscribe = (projectId: string) => sendCommand({ type: "project_subscribe", projectId });

export const projectUnsubscribe = (projectId: string) => sendCommand({ type: "project_unsubscribe", projectId });

export const projectFit = (goal: string, plan?: string, planFile?: string) =>
	sendCommand({
		type: "project_fit",
		goal,
		...(plan !== undefined ? { plan } : {}),
		...(planFile !== undefined ? { planFile } : {}),
	}) as Promise<{ fit: ProjectFitAssessment }>;

export const projectStart = (input: ProjectStartInput) =>
	sendCommand({ type: "project_start", ...input }) as Promise<{
		project: ProjectSummary;
		fit: ProjectFitAssessment;
	}>;

export const projectRun = (projectId: string, prompt?: string, maxRounds?: number) =>
	sendCommand({
		type: "project_run",
		projectId,
		...(prompt !== undefined ? { prompt } : {}),
		...(maxRounds !== undefined ? { maxRounds } : {}),
	}) as Promise<ProjectRunResult>;

export const projectAnswer = (projectId: string, key: string, answer: { allow?: boolean; text?: string }) =>
	sendCommand({
		type: "project_answer",
		projectId,
		key,
		...(answer.allow !== undefined ? { allow: answer.allow } : {}),
		...(answer.text !== undefined ? { text: answer.text } : {}),
	}) as Promise<{ resolved: boolean }>;

export const projectStop = (projectId: string) =>
	sendCommand({ type: "project_stop", projectId }) as Promise<{ stopped: boolean }>;

export const projectRemove = (projectId: string) =>
	sendCommand({ type: "project_remove", projectId }) as Promise<{ removed: boolean }>;



