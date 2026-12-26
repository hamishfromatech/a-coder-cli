/**
 * RPC protocol types for headless operation.
 *
 * Commands are sent as JSON lines on stdin.
 * Responses and events are emitted as JSON lines on stdout.
 */

import type { AgentMessage, ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { ImageContent, Model } from "@earendil-works/pi-ai";
import type {
	OllamaCloudBalanceResponse,
	OllamaCloudUsageRange,
	OllamaCloudUsageResponse,
} from "@earendil-works/pi-ai/providers/ollama-cloud-usage";
import type { LlamaCppStatus, SessionStats } from "../../core/agent-session.ts";
import type { RuntimeSessionStatus } from "../../core/agent-session-runtime.ts";
import type { BashResult } from "../../core/bash-executor.ts";
import type { CompactionResult } from "../../core/compaction/index.ts";
import type {
	CronCatchUpPolicy,
	CronConcurrencyPolicy,
	CronJob,
	CronJobRevision,
	CronRun,
	CronSchedule,
	CronSnapshot,
	CronVariable,
} from "../../core/cron/types.ts";
import type { DurableEnvSpec } from "../../core/durable/env.ts";
import type { InProcessSubAgentRecord } from "../../core/extensions/types.ts";
import type { LearnLessonSummary, LearnProgress } from "../../core/learn/types.ts";
import type { McpAppCatalogEntry } from "../../core/mcp/builtin-app-servers.ts";
import type { McpServerState } from "../../core/mcp/status-store.ts";
import type {
	Coworker,
	CoworkerDetails,
	Errand,
	ErrandSchedule,
	Face,
	OfficeActivityEvent,
	OfficeHuddleDelta,
	OfficeHuddlePayload,
	OfficeSearchHit,
	OfficeSnapshot,
} from "../../core/office/types.ts";
import type { ProjectSummary, ProjectTranscriptEntry } from "../../core/project/summary.ts";
import type {
	ProjectBudgetTier,
	ProjectFitAssessment,
	ProjectPendingRequest,
	ProjectStatus,
	ProjectUsage,
} from "../../core/project/types.ts";
import type { SessionEntry, SessionTreeNode } from "../../core/session-manager.ts";
import type {
	AutoContinueSettings,
	PermissionMode,
	PredictionSettings,
	PredictionSettingsPatch,
	RecipeSettings,
	RecipeSettingsPatch,
	ResolvedAutoContinueSettings,
} from "../../core/settings-manager.ts";
import type { SourceInfo } from "../../core/source-info.ts";

/** Connection state of the Open Terminal sandbox, shared by the three commands below. */
export interface OpenTerminalStatus {
	/** A URL is configured (settings or OPEN_TERMINAL_URL). */
	configured: boolean;
	/** Usable: configured and enabled. */
	enabled: boolean;
	url?: string;
	workspace?: string;
	/** A key is available from the environment or the 0600 file. */
	hasApiKey: boolean;
	/** The probe reached /health. */
	connected: boolean;
	error?: string;
	features?: {
		terminal: boolean;
		notebooks: boolean;
		system: boolean;
		git: boolean;
		events: boolean;
		agents: boolean;
		browser: boolean;
		desktop: boolean;
	};
}

// ============================================================================
// RPC Commands (stdin)
// ============================================================================

export type RpcCommand =
	// Protocol negotiation (sent once after connect; defaults to contract 1)
	| {
			id?: string;
			type: "client_info";
			contract?: number;
			capabilities?: RpcCapability[];
	  }

	// Prompting
	| {
			id?: string;
			type: "prompt";
			message: string;
			images?: ImageContent[];
			streamingBehavior?: "steer" | "followUp";
			/** Target a background (detached) session by file path. */
			sessionPath?: string;
			/** Voice-call turn: bind `voiceTurnModel` for this turn only. */
			voiceTurn?: boolean;
	  }
	| { id?: string; type: "steer"; message: string; images?: ImageContent[]; sessionPath?: string }
	| { id?: string; type: "follow_up"; message: string; images?: ImageContent[]; sessionPath?: string }
	| { id?: string; type: "abort"; sessionPath?: string }
	| { id?: string; type: "clear_queue"; sessionPath?: string }
	| { id?: string; type: "queue_remove"; kind: "steering" | "followUp"; index: number; sessionPath?: string }
	| { id?: string; type: "stop_workflow_run"; runId: string }
	| { id?: string; type: "kill_subagent"; subagentId: string }
	| { id?: string; type: "rerun_subagent"; subagentId: string }
	| { id?: string; type: "remove_subagent"; subagentId: string }
	| {
			id?: string;
			type: "new_session";
			parentSession?: string;
			cwd?: string;
			/** Model to start the session with (skips default-model discovery). */
			provider?: string;
			modelId?: string;
	  }
	| { id?: string; type: "clear_conversation" }

	// State
	| { id?: string; type: "get_state" }

	// Model
	| { id?: string; type: "set_model"; provider: string; modelId: string }
	| { id?: string; type: "cycle_model" }
	| { id?: string; type: "get_available_models" }
	| { id?: string; type: "refresh_models" }

	// Thinking
	| { id?: string; type: "set_thinking_level"; level: ThinkingLevel }
	| { id?: string; type: "cycle_thinking_level" }
	| { id?: string; type: "set_system_prompt_addendum"; addendum: string | null }

	// Permission mode
	| { id?: string; type: "set_permission_mode"; mode: PermissionMode }
	| { id?: string; type: "get_permission_mode" }

	// Session allow rules (e.g. the desktop approval card's "Always allow")
	| { id?: string; type: "add_session_allow_rules"; rules: string[] }

	// Plan mode
	| { id?: string; type: "set_plan_mode"; enabled: boolean }
	| { id?: string; type: "get_plan_mode" }

	// Agent mode (prompt overlay + tool allowlist; see core/agent-modes.ts)
	| {
			id?: string;
			type: "set_mode";
			mode: string;
			variables?: Record<string, string>;
			/** Also write the choice to settings so new sessions inherit it. */
			persist?: boolean;
			/** Also record it in the session file so resuming restores it. */
			recordInSession?: boolean;
	  }
	| { id?: string; type: "list_modes" }
	| {
			id?: string;
			type: "cancel_prediction";
			/** Token from a `prediction` request that is no longer wanted. */
			requestToken: string;
	  }

	// Open Terminal sandbox
	| { id?: string; type: "get_open_terminal" }
	| { id?: string; type: "open_terminal_test"; url: string; apiKey?: string }
	| {
			id?: string;
			type: "set_open_terminal";
			enabled?: boolean;
			url?: string;
			workspace?: string;
			/** A string saves it to the 0600 key file; null removes it. */
			apiKey?: string | null;
	  }

	/** Models that can actually serve fill-in-the-middle completions. */
	| { id?: string; type: "get_fim_models" }
	/**
	 * Change inline-completion settings on the running engine and persist them.
	 *
	 * Partial: fields left out stay as they are, `null` removes them. This is how the
	 * desktop settings page applies a change without making the user restart the engine.
	 */
	| {
			id?: string;
			type: "set_prediction_settings";
			settings: PredictionSettingsPatch;
			/** Where to persist; defaults to global. */
			scope?: "global" | "project";
	  }

	/**
	 * Ask the engine for one inline completion at a cursor position.
	 *
	 * The client sends text and a caret offset, never file paths: the engine does not
	 * touch the filesystem on this path, so an unsaved buffer can be completed too.
	 *
	 * Non-streaming by design. Every FIM server supported here returns one completion
	 * object for a single-line edit, so chunked delivery would add protocol work and a
	 * reordering problem (a partial prefix is worse than no prefix) with nothing to gain.
	 */
	| {
			id?: string;
			type: "prediction";
			/** Text before and after the caret. */
			text: string;
			/** Caret offset in `text`, in UTF-16 code units (JS string semantics). */
			cursorOffset: number;
			/** "provider/modelId"; defaults to the session model. */
			model?: string;
			/** Client-side debounce, so a typing burst does not queue many requests. */
			debounceMs?: number;
			maxTokens?: number;
			timeoutMs?: number;
			/** Suffix cap; the engine defaults to 2000 characters. */
			suffixLimit?: number;
			/** Caller-chosen token for `cancel_prediction`. Without one, a request can
			 *  only be abandoned by its timeout or by the transport closing. */
			requestToken?: string;
	  }

	// Learn Mode progress
	| { id?: string; type: "learn_get_progress" }
	| { id?: string; type: "learn_list_lessons" }
	| {
			id?: string;
			type: "learn_record";
			threadId: string;
			kind: "exercise" | "quiz" | "lesson";
			exerciseId?: string;
			quizId?: string;
			lessonId?: string;
			solved?: boolean;
			hintsUsed?: number;
			score?: number;
			total?: number;
			completed?: boolean;
			sectionId?: string;
	  }
	| { id?: string; type: "learn_reset"; scope?: "progress" | "all" }

	// Commit message (one-shot completion over a staged diff)
	| {
			id?: string;
			type: "commit_message";
			stat: string;
			diff: string;
			/** Model override as "provider/id"; defaults to the session model. */
			model?: string;
	  }

	// Auth
	| { id?: string; type: "reload_auth" }
	| { id?: string; type: "oauth_login"; providerId: string }

	// MCP
	| { id?: string; type: "mcp_status" }
	| { id?: string; type: "mcp_catalog" }
	| { id?: string; type: "mcp_reconnect"; name?: string }
	| { id?: string; type: "mcp_oauth_start"; name: string }
	| { id?: string; type: "mcp_oauth_disconnect"; name: string }
	| { id?: string; type: "reload" }

	// Queue modes
	| { id?: string; type: "set_steering_mode"; mode: "all" | "one-at-a-time" }
	| { id?: string; type: "set_follow_up_mode"; mode: "all" | "one-at-a-time" }
	// Streamed-text presentation (Inception diffusion refinement steps)
	| { id?: string; type: "set_diffusion_visuals"; enabled: boolean }

	// Compaction
	| { id?: string; type: "compact"; customInstructions?: string }
	| { id?: string; type: "set_auto_compaction"; enabled: boolean }
	| { id?: string; type: "set_compaction_auto_continue"; enabled: boolean }

	// Decision models / smart auto-continue
	| { id?: string; type: "get_decision_models" }
	| { id?: string; type: "get_llama_cpp_status" }
	| { id?: string; type: "get_auto_continue_settings" }
	| { id?: string; type: "set_auto_continue_settings"; settings: AutoContinueSettings }
	| { id?: string; type: "set_cron_model"; model?: string }
	| { id?: string; type: "set_cron_durable"; enabled: boolean }
	| { id?: string; type: "get_recipe_settings" }
	| { id?: string; type: "set_recipe_settings"; settings: RecipeSettingsPatch; scope?: "global" | "project" }

	// Retry
	| { id?: string; type: "set_auto_retry"; enabled: boolean }
	| { id?: string; type: "abort_retry" }

	// Bash
	| { id?: string; type: "bash"; command: string; excludeFromContext?: boolean }
	| { id?: string; type: "abort_bash" }
	| { id?: string; type: "background_bash"; toolCallId: string }
	| { id?: string; type: "kill_background_process"; processId: string }

	// Session
	| { id?: string; type: "get_session_stats" }
	| { id?: string; type: "get_cloud_usage"; range?: OllamaCloudUsageRange; groupByModel?: boolean }
	| { id?: string; type: "export_html"; outputPath?: string }
	| { id?: string; type: "export_jsonl"; outputPath?: string }
	| { id?: string; type: "import_jsonl"; inputPath: string }
	| { id?: string; type: "switch_session"; sessionPath: string; cwd?: string }
	| { id?: string; type: "fork"; entryId: string }
	| { id?: string; type: "rewind_to_entry"; entryId: string }
	| { id?: string; type: "clone" }
	| { id?: string; type: "get_fork_messages" }
	| { id?: string; type: "get_entries"; since?: string }
	| { id?: string; type: "get_tree"; flat?: boolean }
	| { id?: string; type: "list_sessions"; limit?: number; cwd?: string }
	| { id?: string; type: "get_last_assistant_text" }
	| { id?: string; type: "set_session_name"; name: string; sessionPath?: string }
	| { id?: string; type: "rename_session"; sessionPath: string; name: string }
	| { id?: string; type: "delete_session"; sessionPath: string }
	| { id?: string; type: "set_entry_label"; entryId: string; label: string | undefined }

	// Messages (paginated when limit/before is supplied; full otherwise)
	| {
			id?: string;
			type: "get_messages";
			limit?: number;
			before?: number;
			/** Read a detached (background) runtime instead of the active session. */
			sessionPath?: string;
	  }
	| { id?: string; type: "get_attachment"; attachmentId: string }
	| {
			id?: string;
			type: "get_transcript_page";
			limit?: number;
			before?: number;
			sessionPath?: string;
	  }

	// Combined state + stats for session activation
	| { id?: string; type: "get_session_snapshot" }

	// File history
	| { id?: string; type: "rewind"; steps?: number }

	// Runtime registry (background sessions)
	| { id?: string; type: "get_sessions_status" }
	| { id?: string; type: "abort_session"; sessionPath: string }
	| { id?: string; type: "subscribe_session"; sessionPath: string }
	| { id?: string; type: "unsubscribe_session"; sessionPath: string }

	// Your Office (coworkers, huddles, errands)
	| { id?: string; type: "office_list" }
	| { id?: string; type: "office_coworker_details"; coworkerId: string }
	| { id?: string; type: "office_coworker_save"; coworker: OfficeRpcCoworkerInput }
	| { id?: string; type: "office_coworker_delete"; coworkerId: string }
	| { id?: string; type: "office_huddle_save"; huddle: OfficeRpcHuddleInput }
	| { id?: string; type: "office_huddle_delete"; huddleId: string }
	| { id?: string; type: "office_send"; huddleId: string; text: string; images?: OfficeRpcAttachment[] }
	| { id?: string; type: "office_huddle_get"; huddleId: string }
	| { id?: string; type: "office_message_delete"; huddleId: string; messageId: string }
	| { id?: string; type: "office_search"; query: string; limit?: number }
	| { id?: string; type: "office_stop"; huddleId: string }
	| { id?: string; type: "office_respond"; requestId: string; choice: string | null }
	| { id?: string; type: "office_errand_save"; errand: OfficeRpcErrandInput }
	| { id?: string; type: "office_errand_delete"; errandId: string }
	| { id?: string; type: "office_errand_run"; errandId: string }

	// Cron (scheduled tasks for the main agent)
	| { id?: string; type: "cron_list" }
	| { id?: string; type: "cron_create"; job: CronRpcJobInput }
	| { id?: string; type: "cron_update"; jobId: string; patch: CronRpcJobPatch }
	| { id?: string; type: "cron_delete"; jobId: string }
	| { id?: string; type: "cron_run_now"; jobId: string; variables?: Record<string, string> }
	| { id?: string; type: "cron_runs"; jobId?: string; limit?: number }
	| { id?: string; type: "cron_revisions"; jobId: string }
	| { id?: string; type: "cron_restore_revision"; jobId: string; revisionId: string }

	// Commands (available for invocation via prompt)
	// Durable projects
	| { id?: string; type: "project_list" }
	| { id?: string; type: "project_get"; projectId: string; limit?: number }
	| { id?: string; type: "project_subscribe"; projectId: string }
	| { id?: string; type: "project_unsubscribe"; projectId: string }
	| { id?: string; type: "project_fit"; goal: string; plan?: string; planFile?: string }
	| {
			id?: string;
			type: "project_start";
			goal: string;
			plan?: string;
			planFile?: string;
			cwd?: string;
			provider?: string;
			modelId?: string;
			thinkingLevel?: ThinkingLevel;
			worktree?: boolean;
			env?: "local" | "daemon" | "ssh";
			sshHost?: string;
			sshUser?: string;
			sshPort?: number;
			sshCwd?: string;
			tools?: string[];
			budgetTier?: ProjectBudgetTier;
			run?: boolean;
			maxRounds?: number;
	  }
	| { id?: string; type: "project_run"; projectId: string; prompt?: string; maxRounds?: number }
	| { id?: string; type: "project_answer"; projectId: string; key: string; allow?: boolean; text?: string }
	| { id?: string; type: "project_stop"; projectId: string }
	| { id?: string; type: "project_remove"; projectId: string }
	| { id?: string; type: "get_commands" };

/** Coworker create/update payload (id set = update). */
export interface OfficeRpcCoworkerInput {
	id?: string;
	name: string;
	title?: string;
	description?: string;
	/** Custom soul text (regenerates the composed soul when set). */
	soul?: string;
	/** Set on update to keep the stored soul instead of recomposing. */
	keepSoul?: boolean;
	face?: Partial<Face>;
	model?: string;
	/** TTS voice id for huddle calls; clears when omitted. */
	voice?: string;
	autonomy?: Coworker["autonomy"];
}

/** Huddle create/update payload (id set = update). */
export interface OfficeRpcHuddleInput {
	id?: string;
	name: string;
	members: string[];
}

/** Attachment riding an office_send (data URL form). */
export interface OfficeRpcAttachment {
	name: string;
	kind: "image" | "file";
	/** Data URL. */
	dataUrl: string;
}

/** Errand create/update payload (id set = update; partial fields). */
export interface OfficeRpcErrandInput {
	id?: string;
	coworkerId: string;
	name: string;
	prompt: string;
	schedule: ErrandSchedule;
	continuity: boolean;
	delivery: Errand["delivery"];
	huddleId?: string;
	enabled?: boolean;
}

// ============================================================================
// RPC Slash Command (for get_commands response)
// ============================================================================

/** A command available for invocation via prompt */
export interface RpcSlashCommand {
	/** Command name (without leading slash) */
	name: string;
	/** Human-readable description */
	description?: string;
	/** What kind of command this is */
	source: "extension" | "prompt" | "skill";
	/** Source metadata for the owning resource */
	sourceInfo: SourceInfo;
}

/** Serializable session summary for the session quick-switcher (dates as ISO strings). */
export interface RpcSessionInfo {
	path: string;
	id: string;
	cwd: string;
	name?: string;
	parentSessionPath?: string;
	created: string;
	modified: string;
	messageCount: number;
	firstMessage: string;
	/** Last assistant model id, when available. */
	model?: string;
	/** Summed provider-reported usage. */
	totalTokens?: number;
	totalCost?: number;
}

/** Incremental tree change for contract-2 clients. */
export interface RpcTreeDeltaEvent {
	type: "tree_delta";
	version?: number;
	leafId?: string | null;
	added?: RpcSessionTreeFlatNode[];
	updated?: RpcSessionTreeFlatNode[];
	removed?: string[];
}

/** One entry in the full transcript view (pre-compaction history included). */
export interface RpcTranscriptEntry {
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

/** Flat session-tree node (message bodies omitted). */
export interface RpcSessionTreeFlatNode {
	id: string;
	parentId: string | null;
	type: string;
	messageRole?: string;
	timestamp?: string;
	label?: string;
	labelTimestamp?: string;
}

// ============================================================================
// RPC State
// ============================================================================

export interface RpcSessionState {
	model?: Model<any>;
	thinkingLevel: ThinkingLevel;
	permissionMode: PermissionMode;
	planMode: boolean;
	isStreaming: boolean;
	isCompacting: boolean;
	steeringMode: "all" | "one-at-a-time";
	followUpMode: "all" | "one-at-a-time";
	/** Workspace the session runs in (clients sync their project indicator to it). */
	cwd?: string;
	sessionFile?: string;
	sessionId: string;
	sessionName?: string;
	/** Monotonic id for the current engine session activation. Events carry
	 *  the same value so a client can discard frames from a prior activation. */
	activationId?: number;
	/** Active agent mode ("default", "learn", or a custom mode name). */
	agentMode: string;
	/** Mode prompt variables in effect, e.g. { level: "beginner" }. */
	agentModeVariables: Record<string, string>;
	autoCompactionEnabled: boolean;
	compactionAutoContinue: boolean;
	messageCount: number;
	pendingMessageCount: number;
}

// ============================================================================
// RPC Responses (stdout)
// ============================================================================

// Success responses with data
export type RpcResponse =
	// Protocol negotiation
	| {
			id?: string;
			type: "response";
			command: "client_info";
			success: true;
			data: { contract: number; capabilities: RpcCapability[] };
	  }

	// Prompting (async - events follow)
	| { id?: string; type: "response"; command: "prompt"; success: true }
	| { id?: string; type: "response"; command: "steer"; success: true }
	| { id?: string; type: "response"; command: "follow_up"; success: true }
	| { id?: string; type: "response"; command: "abort"; success: true }
	| {
			id?: string;
			type: "response";
			command: "clear_queue";
			success: true;
			data: { steering: string[]; followUp: string[] };
	  }
	| {
			id?: string;
			type: "response";
			command: "queue_remove";
			success: true;
			data: { removed: boolean };
	  }
	| {
			id?: string;
			type: "response";
			command: "new_session";
			success: true;
			data: { cancelled: boolean; activationId?: number };
	  }

	// State
	| { id?: string; type: "response"; command: "get_state"; success: true; data: RpcSessionState }
	| {
			id?: string;
			type: "response";
			command: "get_decision_models";
			success: true;
			data: {
				models: Array<{
					provider: string;
					id: string;
					name: string;
					input: ("text" | "image")[];
					contextWindow: number;
				}>;
				autoContinue: ResolvedAutoContinueSettings;
			};
	  }
	| {
			id?: string;
			type: "response";
			command: "get_auto_continue_settings";
			success: true;
			data: ResolvedAutoContinueSettings;
	  }
	| { id?: string; type: "response"; command: "set_auto_continue_settings"; success: true }

	// Model
	| {
			id?: string;
			type: "response";
			command: "set_model";
			success: true;
			data: Model<any>;
	  }
	| {
			id?: string;
			type: "response";
			command: "cycle_model";
			success: true;
			data: { model: Model<any>; thinkingLevel: ThinkingLevel; isScoped: boolean } | null;
	  }
	| {
			id?: string;
			type: "response";
			command: "get_available_models";
			success: true;
			data: { models: Model<any>[] };
	  }
	| { id?: string; type: "response"; command: "refresh_models"; success: true }
	| {
			id?: string;
			type: "response";
			command: "get_llama_cpp_status";
			success: true;
			data: LlamaCppStatus;
	  }

	// Thinking
	| { id?: string; type: "response"; command: "set_thinking_level"; success: true }
	| { id?: string; type: "response"; command: "set_system_prompt_addendum"; success: true }
	| {
			id?: string;
			type: "response";
			command: "cycle_thinking_level";
			success: true;
			data: { level: ThinkingLevel } | null;
	  }

	// Permission mode
	| { id?: string; type: "response"; command: "set_permission_mode"; success: true }
	| {
			id?: string;
			type: "response";
			command: "get_permission_mode";
			success: true;
			data: { mode: PermissionMode };
	  }
	| { id?: string; type: "response"; command: "add_session_allow_rules"; success: true }

	// Auth
	| { id?: string; type: "response"; command: "reload_auth"; success: true }
	| {
			id?: string;
			type: "response";
			command: "mcp_status";
			success: true;
			data: { servers: McpServerState[] };
	  }
	| {
			id?: string;
			type: "response";
			command: "mcp_catalog";
			success: true;
			data: { servers: McpAppCatalogEntry[] };
	  }
	| {
			id?: string;
			type: "response";
			command: "mcp_oauth_start";
			success: true;
			data: { started: boolean; name: string };
	  }
	| {
			id?: string;
			type: "response";
			command: "mcp_oauth_disconnect";
			success: true;
			data: { ok: boolean; name: string };
	  }
	| {
			id?: string;
			type: "response";
			command: "mcp_reconnect";
			success: true;
			data: { ok: boolean; error?: string; deferred: boolean; name?: string };
	  }
	| { id?: string; type: "response"; command: "reload"; success: true }

	// Queue modes
	| { id?: string; type: "response"; command: "set_steering_mode"; success: true }
	| { id?: string; type: "response"; command: "set_follow_up_mode"; success: true }
	| { id?: string; type: "response"; command: "set_diffusion_visuals"; success: true }

	// Compaction
	| { id?: string; type: "response"; command: "compact"; success: true; data: CompactionResult }
	| { id?: string; type: "response"; command: "set_auto_compaction"; success: true }
	| { id?: string; type: "response"; command: "set_compaction_auto_continue"; success: true }

	// Retry
	| { id?: string; type: "response"; command: "set_auto_retry"; success: true }
	| { id?: string; type: "response"; command: "abort_retry"; success: true }

	// Bash
	| { id?: string; type: "response"; command: "bash"; success: true; data: BashResult }
	| { id?: string; type: "response"; command: "abort_bash"; success: true }
	| { id?: string; type: "response"; command: "background_bash"; success: true; data: { toolCallId: string } }
	| { id?: string; type: "response"; command: "kill_background_process"; success: true; data: { processId: string } }

	// Session
	| { id?: string; type: "response"; command: "get_session_stats"; success: true; data: SessionStats }
	| {
			id?: string;
			type: "response";
			command: "get_cloud_usage";
			success: true;
			data: { usage: OllamaCloudUsageResponse; balance?: OllamaCloudBalanceResponse };
	  }
	| { id?: string; type: "response"; command: "export_html"; success: true; data: { path: string } }
	| { id?: string; type: "response"; command: "export_jsonl"; success: true; data: { path: string } }
	| { id?: string; type: "response"; command: "import_jsonl"; success: true; data: { cancelled: boolean } }
	| {
			id?: string;
			type: "response";
			command: "switch_session";
			success: true;
			data: {
				cancelled: boolean;
				reattached?: boolean;
				snapshot?: { running: boolean; needsInput: boolean; pendingMessageCount: number };
				activationId?: number;
				sessionFile?: string;
				sessionId?: string;
				sessionName?: string;
				cwd?: string;
			};
	  }
	| {
			id?: string;
			type: "response";
			command: "fork";
			success: true;
			data: { text: string; cancelled: boolean; activationId?: number };
	  }
	| {
			id?: string;
			type: "response";
			command: "rewind_to_entry";
			success: true;
			data: { text: string };
	  }
	| {
			id?: string;
			type: "response";
			command: "clone";
			success: true;
			data: { cancelled: boolean; activationId?: number };
	  }
	| {
			id?: string;
			type: "response";
			command: "get_fork_messages";
			success: true;
			data: { messages: Array<{ entryId: string; text: string }> };
	  }
	| {
			id?: string;
			type: "response";
			command: "get_entries";
			success: true;
			data: { entries: SessionEntry[]; leafId: string | null };
	  }
	| {
			id?: string;
			type: "response";
			command: "get_tree";
			success: true;
			data: {
				tree?: SessionTreeNode[];
				nodes?: RpcSessionTreeFlatNode[];
				leafId: string | null;
				version?: number;
			};
	  }
	| {
			id?: string;
			type: "response";
			command: "list_sessions";
			success: true;
			data: { sessions: RpcSessionInfo[]; total: number };
	  }
	| {
			id?: string;
			type: "response";
			command: "get_last_assistant_text";
			success: true;
			data: { text: string | null };
	  }
	| { id?: string; type: "response"; command: "set_session_name"; success: true }
	| { id?: string; type: "response"; command: "rename_session"; success: true }
	| { id?: string; type: "response"; command: "delete_session"; success: true; data: { trashPath: string } }
	| { id?: string; type: "response"; command: "set_entry_label"; success: true }

	// Runtime registry (background sessions)
	| {
			id?: string;
			type: "response";
			command: "get_sessions_status";
			success: true;
			data: { sessions: RuntimeSessionStatus[] };
	  }
	| { id?: string; type: "response"; command: "abort_session"; success: true; data: { found: boolean } }
	| {
			id?: string;
			type: "response";
			command: "subscribe_session";
			success: true;
			data: {
				subscribed: boolean;
				sessionFile?: string;
				sessionId?: string;
				activationId?: number;
				active?: boolean;
			};
	  }
	| {
			id?: string;
			type: "response";
			command: "unsubscribe_session";
			success: true;
			data: { unsubscribed: boolean };
	  }

	// Sub-agents (running-tasks viewer / desktop manager)
	| {
			id?: string;
			type: "response";
			command: "kill_subagent";
			success: true;
			data: { subagent: InProcessSubAgentRecord };
	  }
	| { id?: string; type: "response"; command: "rerun_subagent"; success: true; data: { id: string } }
	| {
			id?: string;
			type: "response";
			command: "remove_subagent";
			success: true;
			data: { removed: boolean };
	  }

	// Messages
	| {
			id?: string;
			type: "response";
			command: "get_messages";
			success: true;
			data: {
				messages: AgentMessage[];
				total?: number;
				start?: number;
				end?: number;
				hasMore?: boolean;
			};
	  }
	| {
			id?: string;
			type: "response";
			command: "get_attachment";
			success: true;
			data: { id: string; mimeType: string; bytes: number; data: string };
	  }
	| {
			id?: string;
			type: "response";
			command: "get_transcript_page";
			success: true;
			data: {
				entries: RpcTranscriptEntry[];
				total: number;
				start: number;
				end: number;
				hasMore: boolean;
			};
	  }
	| {
			id?: string;
			type: "response";
			command: "get_session_snapshot";
			success: true;
			data: { state: RpcSessionState; stats: SessionStats };
	  }

	// Commands
	| {
			id?: string;
			type: "response";
			command: "get_commands";
			success: true;
			data: { commands: RpcSlashCommand[] };
	  }

	// Your Office
	| { id?: string; type: "response"; command: "office_list"; success: true; data: OfficeSnapshot }
	| {
			id?: string;
			type: "response";
			command: "office_coworker_details";
			success: true;
			data: CoworkerDetails;
	  }
	| { id?: string; type: "response"; command: "office_coworker_save"; success: true; data: { coworker: Coworker } }
	| { id?: string; type: "response"; command: "office_coworker_delete"; success: true }
	| { id?: string; type: "response"; command: "office_huddle_save"; success: true; data: { huddleId: string } }
	| { id?: string; type: "response"; command: "office_huddle_delete"; success: true }
	| {
			id?: string;
			type: "response";
			command: "office_send";
			success: true;
			data: { huddleId: string; messageId: string };
	  }
	| { id?: string; type: "response"; command: "office_huddle_get"; success: true; data: OfficeHuddlePayload | null }
	| { id?: string; type: "response"; command: "office_search"; success: true; data: OfficeSearchHit[] }
	| {
			id?: string;
			type: "response";
			command: "office_message_delete";
			success: true;
			data: { removed: boolean };
	  }
	| { id?: string; type: "response"; command: "office_stop"; success: true }
	| { id?: string; type: "response"; command: "office_respond"; success: true; data: { handled: boolean } }
	| { id?: string; type: "response"; command: "office_errand_save"; success: true; data: { errand: Errand } }
	| { id?: string; type: "response"; command: "office_errand_delete"; success: true }
	| { id?: string; type: "response"; command: "office_errand_run"; success: true }

	// Cron
	| { id?: string; type: "response"; command: "cron_list"; success: true; data: CronSnapshot }
	| { id?: string; type: "response"; command: "cron_create"; success: true; data: { job: CronJob } }
	| { id?: string; type: "response"; command: "cron_update"; success: true; data: { job: CronJob } }
	| { id?: string; type: "response"; command: "cron_delete"; success: true }
	| { id?: string; type: "response"; command: "cron_run_now"; success: true }
	| {
			id?: string;
			type: "response";
			command: "cron_runs";
			success: true;
			data: { runs: CronRun[]; jobId?: string | null };
	  }
	| { id?: string; type: "response"; command: "cron_revisions"; success: true; data: { revisions: CronJobRevision[] } }
	| { id?: string; type: "response"; command: "cron_restore_revision"; success: true; data: { job: CronJob } }

	// Durable projects
	| { id?: string; type: "response"; command: "project_list"; success: true; data: { projects: ProjectSummary[] } }
	| {
			id?: string;
			type: "response";
			command: "project_get";
			success: true;
			data: { project: ProjectSummary; entries: ProjectTranscriptEntry[] };
	  }
	| { id?: string; type: "response"; command: "project_subscribe"; success: true }
	| { id?: string; type: "response"; command: "project_unsubscribe"; success: true }
	| {
			id?: string;
			type: "response";
			command: "project_fit";
			success: true;
			data: { fit: ProjectFitAssessment };
	  }
	| {
			id?: string;
			type: "response";
			command: "project_start";
			success: true;
			data: { project: ProjectSummary; fit: ProjectFitAssessment };
	  }
	| { id?: string; type: "response"; command: "project_run"; success: true; data: ProjectRunSummary }
	| {
			id?: string;
			type: "response";
			command: "project_answer";
			success: true;
			data: { resolved: boolean };
	  }
	| {
			id?: string;
			type: "response";
			command: "project_stop";
			success: true;
			data: { stopped: boolean };
	  }
	| {
			id?: string;
			type: "response";
			command: "project_remove";
			success: true;
			data: { removed: boolean };
	  }

	// Agent modes
	| {
			id?: string;
			type: "response";
			command: "set_mode";
			success: true;
			data: { mode: string; variables: Record<string, string> };
	  }
	| {
			id?: string;
			type: "response";
			command: "list_modes";
			success: true;
			data: {
				active: string;
				modes: Array<{ name: string; description: string; source: string; tools: string[] }>;
			};
	  }
	| {
			id?: string;
			type: "response";
			command: "learn_get_progress";
			success: true;
			data: { progress: LearnProgress; badges: Array<{ id: string; label: string; unlocked: boolean }> };
	  }
	| {
			id?: string;
			type: "response";
			command: "learn_record";
			success: true;
			data: { progress: LearnProgress; badges: Array<{ id: string; label: string; unlocked: boolean }> };
	  }
	| {
			id?: string;
			type: "response";
			command: "learn_reset";
			success: true;
			data: { progress: LearnProgress; badges: Array<{ id: string; label: string; unlocked: boolean }> };
	  }
	| {
			id?: string;
			type: "response";
			command: "commit_message";
			success: true;
			data: { message: string };
	  }
	| { id?: string; type: "response"; command: "get_open_terminal"; success: true; data: OpenTerminalStatus }
	| { id?: string; type: "response"; command: "open_terminal_test"; success: true; data: OpenTerminalStatus }
	| { id?: string; type: "response"; command: "set_open_terminal"; success: true; data: OpenTerminalStatus }
	| {
			id?: string;
			type: "response";
			/** The completion, or the reason one cannot be produced at this position. */
			command: "prediction";
			success: true;
			data: { text: string; rejected?: boolean; reason?: string; model?: string; maxTokens?: number };
	  }
	| {
			id?: string;
			type: "response";
			command: "get_fim_models";
			success: true;
			data: {
				models: Array<{ provider: string; id: string; name: string }>;
				/** "provider/id" of the session model, when one is selected. */
				sessionModel?: string;
			};
	  }
	| {
			id?: string;
			type: "response";
			command: "set_prediction_settings";
			success: true;
			data: { settings: PredictionSettings };
	  }
	| {
			id?: string;
			type: "response";
			command: "get_recipe_settings" | "set_recipe_settings";
			success: true;
			data: { settings: RecipeSettings };
	  }
	| {
			id?: string;
			type: "response";
			command: "learn_list_lessons";
			success: true;
			data: { lessons: LearnLessonSummary[] };
	  }

	// Error response (any command can fail). `error` stays the human-readable
	// message for older clients; code/retryable/details are additive.
	| {
			id?: string;
			type: "response";
			command: string;
			success: false;
			error: string;
			code?: string;
			retryable?: boolean;
			details?: Record<string, unknown>;
	  };

// ============================================================================
// Extension UI Events (stdout)
// ============================================================================

/** Emitted when an extension needs user input */
export type RpcExtensionUIRequest =
	| { type: "extension_ui_request"; id: string; method: "select"; title: string; options: string[]; timeout?: number }
	| {
			type: "extension_ui_request";
			id: string;
			method: "question";
			title: string;
			questions: RpcUserQuestion[];
			timeout?: number;
	  }
	| {
			type: "extension_ui_request";
			id: string;
			method: "confirm";
			title: string;
			message: string;
			timeout?: number;
			/** "permission" marks a built-in tool-approval prompt (vs a generic extension
			 * confirm). Desktop clients use it to render an inline approval bar instead
			 * of a modal. `toolName` names the tool awaiting approval. For run_workflow
			 * prompts, `workflow` carries the workflow name and declared phases so the
			 * desktop can render a workflow-specific approval card. */
			kind?: "permission";
			toolName?: string;
			workflow?: { name: string; phases: string[] };
			/** Un-applied preview of what an `edit`/`write` call would change, so the
			 *  approval decision is made against the diff rather than the tool name. */
			preview?: {
				path: string;
				diff: string;
				added: number;
				removed: number;
				firstChangedLine?: number;
				/** The diff was cut for size; the counts above describe the whole change. */
				truncated?: boolean;
			};
	  }
	| {
			type: "extension_ui_request";
			id: string;
			method: "input";
			title: string;
			placeholder?: string;
			timeout?: number;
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
			statusText: string | undefined;
	  }
	| {
			type: "extension_ui_request";
			id: string;
			method: "setWidget";
			widgetKey: string;
			widgetLines: string[] | undefined;
			widgetPlacement?: "aboveEditor" | "belowEditor";
	  }
	| { type: "extension_ui_request"; id: string; method: "setTitle"; title: string }
	| { type: "extension_ui_request"; id: string; method: "set_editor_text"; text: string };

// ============================================================================
// Extension UI Commands (stdin)
// ============================================================================

/** Response to an extension UI request */
export type RpcExtensionUIResponse =
	| { type: "extension_ui_response"; id: string; value: string }
	| {
			type: "extension_ui_response";
			id: string;
			confirmed: boolean;
			/** Ids from the approval's `preview.hunks`. Omitted means "all of them", so clients that
			 *  do not render a choice keep working unchanged. */
			acceptedHunks?: string[];
	  }
	| { type: "extension_ui_response"; id: string; answers: Record<string, string> }
	| { type: "extension_ui_response"; id: string; cancelled: true };

/** Structured multiple-choice question (ask_user_question tool). */
export interface RpcUserQuestion {
	question: string;
	header: string;
	options: Array<{ label: string; description?: string }>;
	multiSelect?: boolean;
}

// ============================================================================
// Runtime registry events (stdout)
// ============================================================================

/**
 * Engine protocol contract version. Bump when the RPC event/command vocabulary
 * changes incompatibly; embedded clients compare it against the range they
 * support when the engine_info event arrives. Clients that predate this field
 * ignore the event and treat the engine as contract 1.
 */
export const RPC_CONTRACT = 1;

/** Optional protocol features a client can opt into. All are additive; a
 *  client that sends none keeps the contract-1 event stream. */
export type RpcCapability =
	/** Compact `message_delta` streaming instead of full `message_update` snapshots. */
	| "delta"
	/** Coalesce events into `event_batch` frames at ~30Hz. */
	| "batch"
	/** Compact live tool frames (`tool_start`/`tool_delta`/`tool_progress`/
	 *  `tool_end`) in place of the raw `tool_execution_*` lifecycle, which every
	 *  client gets otherwise. */
	| "tool-progress"
	/** History pages replace inline image data with `attachment` refs. */
	| "attachments";

/** First event on the stdout stream: identifies the engine and its protocol
 *  contract so clients can detect engine/client skew early. */
export interface RpcEngineInfoEvent {
	type: "engine_info";
	version: string;
	contract: number;
	/** Features this engine can serve; pair with `client_info` to negotiate. */
	capabilities?: RpcCapability[];
}

/** Emitted whenever the runtime registry changes: a session detaches (switched
 *  away mid-turn), a background turn starts/ends, or a background runtime is
 *  reaped. Push a snapshot via the `get_sessions_status` response shape. */
export interface RpcSessionsUpdateEvent {
	type: "sessions_update";
	sessions: RuntimeSessionStatus[];
}

/** Compact streaming delta (contract 2). Only text/thinking content is
 *  streamed this way; tool-call blocks arrive as a `message_snapshot` at
 *  `toolcall_end` and the authoritative full message arrives at `message_end`. */
export interface RpcMessageDeltaEvent {
	type: "message_delta";
	sessionId: string;
	sessionFile?: string;
	activationId?: number;
	messageId: string;
	contentIndex: number;
	kind: "text" | "thinking";
	/** Appended text, or the block's new full text when `replace` is true. */
	delta: string;
	/** True when the text was rewritten and `delta` must replace the block instead of appending. */
	replace?: boolean;
}

/** Full partial assistant message, sent at block boundaries (tool-call end)
 *  for contract-2 clients so they can resync without per-token snapshots. */
export interface RpcMessageSnapshotEvent {
	type: "message_snapshot";
	sessionId: string;
	sessionFile?: string;
	activationId?: number;
	messageId: string;
	message: unknown;
}

/** Tool call started (contract 2 with `tool-progress`; replaces
 *  `tool_execution_start` for those clients). */
export interface RpcToolStartEvent {
	type: "tool_start";
	toolCallId: string;
	toolName: string;
	args?: unknown;
}

/** Incremental tool output (contract 2 with `tool-progress`). The client
 *  appends `delta` unless `reset` is true, in which case it replaces the
 *  stream (the producer's window shifted). */
export interface RpcToolDeltaEvent {
	type: "tool_delta";
	toolCallId: string;
	toolName: string;
	stream: "stdout" | "stderr";
	delta: string;
	reset?: boolean;
}

/** Live progress for a running tool call (contract 2 with `tool-progress`).
 *  MCP servers emit this through `notifications/progress`; the UI shows the
 *  percent/message beside the running row and never mutates the transcript. */
export interface RpcToolProgressEvent {
	type: "tool_progress";
	toolCallId: string;
	toolName: string;
	progress: number;
	total?: number;
	percent?: number;
	message?: string;
}

/** Tool call finished (contract 2 with `tool-progress`). The authoritative
 *  result still arrives as a `toolResult` message; clients that did not
 *  negotiate `tool-progress` get `tool_execution_end` with the result. */
export interface RpcToolEndEvent {
	type: "tool_end";
	toolCallId: string;
	toolName: string;
	isError: boolean;
}

/** Compact `agent_end` summary for contract-2 clients (the full run messages
 *  are already on the transcript). */
export interface RpcAgentEndSummary {
	messageCount: number;
	lastAssistantText: string;
	stopReason?: string;
	usage?: unknown;
}

/** Coalesced event frame (contract 2). Events inside are already sequenced. */
export interface RpcEventBatch {
	type: "event_batch";
	seq: number;
	events: Array<Record<string, unknown>>;
}

/** Your Office roster changed (coworkers, statuses, huddle summaries, errands,
 *  pending prompts). Pushed on every office mutation and turn boundary. */
export interface RpcOfficeUpdateEvent {
	type: "office_update";
	snapshot: OfficeSnapshot;
}

/** A huddle's log changed (new messages, running state). */
export interface RpcOfficeHuddleEvent {
	type: "office_huddle";
	payload: OfficeHuddlePayload;
}

/** Appended messages + live drive state for a huddle. Clients that have not
 *  loaded the room yet should ignore this and fetch `office_huddle_get`. */
export interface RpcOfficeHuddleDeltaEvent {
	type: "office_huddle_delta";
	delta: OfficeHuddleDelta;
}

/** Live coworker activity (turn lifecycle, tool calls, completed speech). */
export interface RpcOfficeActivityEvent {
	type: "office_activity";
	activity: OfficeActivityEvent;
}

/** Cron jobs changed (created, updated, edited, fired). Pushed on every mutation. */
export interface RpcCronUpdateEvent {
	type: "cron_update";
	jobs: CronJob[];
}

/** A stored session was created, renamed, updated, or deleted. */
export interface RpcSessionChangedEvent {
	type: "session_changed";
	event: "created" | "updated" | "deleted";
	sessionPath: string;
	name?: string;
}

/** Session statistics changed (turn end, compaction). Pushed so clients do not
 *  need a polling timer. */
export interface RpcSessionStatsEvent {
	type: "session_stats";
	stats: SessionStats;
}

/** A cron run started or finished — the activity inbox consumes these. */
export interface RpcCronRunEvent {
	type: "cron_run";
	event: "started" | "finished";
	run: CronRun;
}

/** Result of one `project_run` call. */
export interface ProjectRunSummary {
	status: ProjectStatus;
	summary?: string;
	rounds: number;
	finished: boolean;
	usage: ProjectUsage;
	pending: ProjectPendingRequest[];
}

/** Durable projects changed (created, updated, parked, answered, stopped, removed). */
export interface RpcProjectUpdateEvent {
	type: "project_update";
	projects: ProjectSummary[];
}

/** Transcript snapshot of a subscribed durable project. */
export interface RpcProjectActivityEvent {
	type: "project_activity";
	projectId: string;
	entries: ProjectTranscriptEntry[];
}

/** Cron job create payload. */
export interface CronRpcJobInput {
	name: string;
	prompt: string;
	schedule: CronSchedule;
	enabled?: boolean;
	/** Project scope; defaults to the engine's cwd. */
	cwd?: string;
	concurrencyPolicy?: CronConcurrencyPolicy;
	catchUpPolicy?: CronCatchUpPolicy;
	variables?: CronVariable[];
	isolated?: boolean;
	/** Where the job's tools execute (durable runs): local, the local pi-env daemon, or SSH. */
	env?: DurableEnvSpec;
}

/** Cron job update patch. */
export type CronRpcJobPatch = Partial<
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
>;

// ============================================================================
// Helper type for extracting command types
// ============================================================================

export type RpcCommandType = RpcCommand["type"];
