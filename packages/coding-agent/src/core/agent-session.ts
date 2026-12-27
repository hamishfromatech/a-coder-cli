/**
 * AgentSession - Core abstraction for agent lifecycle and session management.
 *
 * This class is shared between all run modes (interactive, print, rpc).
 * It encapsulates:
 * - Agent state access
 * - Event subscription with automatic session persistence
 * - Model and thinking level management
 * - Compaction (manual and auto)
 * - Bash execution
 * - Session switching and branching
 *
 * Modes use this class and add their own I/O layer on top.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type {
	AfterToolCallContext,
	AfterToolCallResult,
	AgentContext,
	AgentEvent,
	AgentMessage,
	AgentState,
	AgentTool,
	AgentToolCall,
	AgentToolCallOutcome,
	BeforeToolCallContext,
	BeforeToolCallResult,
	PrepareNextTurnContext,
	ThinkingLevel,
} from "@earendil-works/pi-agent-core";
import { Agent, runToolCall } from "@earendil-works/pi-agent-core";
import type {
	AssistantMessage,
	ImageContent,
	Message,
	Model,
	SystemMessage,
	TextContent,
} from "@earendil-works/pi-ai/compat";
import {
	builtinDecisionsModels,
	clampThinkingLevel,
	cleanupSessionResources,
	type DecisionsModel,
	type DecisionsModels,
	getCurrentSystemMessage,
	getCurrentTools,
	getSupportedThinkingLevels,
	isCodexWebSocketConnectionLimitError,
	isContextOverflow,
	isRecoverableLength,
	isRetryableAssistantError,
	modelsAreEqual,
	resetApiProviders,
	streamSimple,
} from "@earendil-works/pi-ai/compat";
import { fetchLlamaCppServerInfo, resolveLlamaCppBaseUrl } from "@earendil-works/pi-ai/providers/llama-cpp";
import {
	fetchOllamaCloudBalance,
	fetchOllamaCloudUsage,
	type OllamaCloudBalanceResponse,
	type OllamaCloudUsageRange,
	type OllamaCloudUsageResponse,
} from "@earendil-works/pi-ai/providers/ollama-cloud-usage";
import ignore from "ignore";
import { getAgentDir, getMemoryPath, getWorkspaceMemoryPath } from "../config.ts";
import { getThemeByName, theme } from "../modes/interactive/theme/theme.ts";
import { formatDuration } from "../utils/duration.ts";
import { stripFrontmatter } from "../utils/frontmatter.ts";
import { resolvePath } from "../utils/paths.ts";
import { sleep } from "../utils/sleep.ts";
import { normalizeToolResultImages } from "../utils/tool-result-images.ts";
import {
	type AgentModeVariables,
	DEFAULT_MODE_NAME,
	getActiveAgentMode,
	getAgentModePrompt,
	loadAgentModes,
	normalizeAgentModeVariables,
	resolveModeToolRestrictions,
	setActiveAgentModeName,
} from "./agent-modes.ts";
import { type AgentPermissionMode, findAgent, resolveAgentTools } from "./agents/index.ts";
import { formatNoApiKeyFoundMessage, formatNoModelSelectedMessage } from "./auth-guidance.ts";
import { type BashResult, executeBashWithOperations } from "./bash-executor.ts";
import {
	type CompactionProgressPhase,
	type CompactionResult,
	calculateContextTokens,
	collectEntriesForBranchSummary,
	compact,
	estimateContextTokens,
	estimateTokens,
	generateBranchSummary,
	prepareCompaction,
	shouldCompact,
} from "./compaction/index.ts";
import type { CronToolService } from "./cron/service.ts";
import { type CronTriageInput, decideCronRunTriage } from "./cron/triage.ts";
import type { CronTriageDecision } from "./cron/types.ts";
import { DecisionGate, type DecisionTraceEntry } from "./decision-gate.ts";
import {
	type AutoContinueCheckpoint,
	type AutoContinueDecision,
	type AutoContinueHistoryEntry,
	type AutoContinueState,
	decideAutoContinue,
	localAutoContinueStop,
	MAX_HISTORY_IN_STATE,
	recordAutoContinueDecision,
} from "./decision-policy.ts";
import { DEFAULT_THINKING_LEVEL } from "./defaults.ts";
import { exportSessionToHtml, type ToolHtmlRenderer } from "./export-html/index.ts";
import { createToolHtmlRenderer } from "./export-html/tool-renderer.ts";
import {
	type ContextUsage,
	type ExecuteToolOptions,
	type ExtensionCommandContextActions,
	type ExtensionErrorListener,
	type ExtensionMode,
	ExtensionRunner,
	type ExtensionUIContext,
	type InputSource,
	type MessageEndEvent,
	type MessageStartEvent,
	type MessageUpdateEvent,
	type ReplacedSessionContext,
	type SessionBeforeCompactResult,
	type SessionBeforeTreeResult,
	type SessionStartEvent,
	type ShutdownHandler,
	type ToolDefinition,
	type ToolExecutionEndEvent,
	type ToolExecutionStartEvent,
	type ToolExecutionUpdateEvent,
	type ToolExposure,
	type ToolInfo,
	type ToolLoadout,
	type TreePreparation,
	type TurnEndEvent,
	type TurnStartEvent,
	wrapRegisteredTools,
} from "./extensions/index.ts";
import { emitSessionShutdownEvent } from "./extensions/runner.ts";
import type {
	InProcessSubAgentRecord,
	RunSubAgentBackgroundParams,
	RunSubAgentParams,
	SubAgentProgressEvent,
	SubAgentRunResult,
} from "./extensions/types.ts";
import { FileHistory } from "./file-history.ts";
import type { ClaudeHookEventName } from "./hooks/hook-events.ts";
import { buildHookInput, type HookRunOutcome, runConfiguredHooks } from "./hooks/run-hooks.ts";
import type { BashExecutionMessage, CustomMessage } from "./messages.ts";
import type { ModelRegistry, ResolvedRequestAuth } from "./model-registry.ts";
import type { ModelRuntime } from "./model-runtime.ts";
import { NestedToolCallRunner } from "./nested-tool-calls.ts";
import {
	createOpenTerminalClient,
	type OpenTerminalClient,
	resolveOpenTerminalSettings,
} from "./open-terminal/client.ts";
import { applyPersistedOutputStyle, getOutputStylePrompt, loadOutputStyles } from "./output-styles.ts";
import { classifyToolCall, classifyToolCallWithDecisionModel } from "./permission-classifier.ts";
import { decideProjectFit } from "./project/fit.ts";
import type { ProjectFitAssessment } from "./project/types.ts";
import { gcStaleTaskLists, getTaskListId } from "./tasks/task-store.ts";
import { COMPUTER_INPUT_ACTIONS } from "./tools/computer-use/computer.ts";
import { combineUsage } from "./usage-totals.ts";

/** Read the `action` arg off a computer-tool call (empty when absent). */
function getComputerActionArg(args: Record<string, unknown> | undefined): string {
	return typeof args?.action === "string" ? args.action : "";
}

import { AuthStorageCredentialStore } from "./decisions-credentials.ts";
import {
	applyMcpSelection,
	awaitMcpServersSettled,
	forceMcpServer,
	freezeMcpGate,
	selectAllMcpServers,
} from "./mcp/gate.ts";
import { firstClassToolPrefix, gatewayToolName } from "./mcp/inline-extension.ts";
import { decideMcpTriage } from "./mcp/triage.ts";
import {
	AUTO_MODE_SAFE_TOOL_NAMES,
	DEFAULT_MUTATING_TOOL_NAMES,
	deriveSessionAllowRule,
	isReadOnlyShellCommand,
	type PermissionDecisionResult,
	resolvePermissionDecision,
	rulesMatch,
} from "./permission-policy.ts";
import { expandPromptTemplate, type PromptTemplate } from "./prompt-templates.ts";
import type { ResourceExtensionPaths, ResourceLoader } from "./resource-loader.ts";
import { redactSecrets } from "./secret-redaction.ts";
import type { BranchSummaryEntry, CompactionEntry, SessionEntry, SessionManager } from "./session-manager.ts";
import { CURRENT_SESSION_VERSION, getLatestCompactionEntry, type SessionHeader } from "./session-manager.ts";
import {
	applyToolModifiers,
	DEFAULT_TOOL_NAMES,
	type PermissionMode,
	type PermissionPolicyConfig,
	type PermissionRule,
	type ResolvedAutoContinueSettings,
	type SettingsManager,
} from "./settings-manager.ts";
import type { Skill } from "./skills.ts";
import { decideSkillTriage, rankSkillSelection } from "./skills-triage.ts";
import type { SlashCommandInfo } from "./slash-commands.ts";
import { createSyntheticSourceInfo, type SourceInfo } from "./source-info.ts";
import {
	type BackgroundProcessRecord,
	type BackgroundProcessStatus,
	subscribeBackgroundProcesses,
} from "./stores/background-process-store.ts";
import { deriveSubAgentGoal } from "./subagents/goal.ts";
import {
	appendTaskOutput,
	ensureTaskOutputFile,
	getTaskOutputPath,
	previewToolResult,
	truncateSubagentResult,
} from "./subagents/task-output.ts";
import {
	type AgentSurface,
	buildSystemPrompt,
	buildSystemPromptSections,
	diffSystemPromptSections,
	type NormalizedBuildSystemPromptOptions,
	normalizeBuildSystemPromptOptions,
} from "./system-prompt.ts";
import { drainUnreadMessages, formatMailboxAttachment } from "./teams/mailbox.ts";
import { addTeamMember, formatAgentId, setMemberActive } from "./teams/team-file.ts";
import { type BashOperations, createLocalBashOperations } from "./tools/bash.ts";
import {
	allToolNames,
	createAllToolDefinitions,
	createTool,
	SANDBOX_TOOL_NAMES,
	type ToolName,
} from "./tools/index.ts";
import type { PlanExitDecision } from "./tools/plan-mode.ts";
import { createSendMessageTool } from "./tools/teams.ts";
import { createToolDefinitionFromAgentTool } from "./tools/tool-definition-wrapper.ts";
import type { McpServerLoadOutcome } from "./tools/tool-search.ts";
import { shouldReuseVerdict, TriageCache, type TriageVerdict, verdictKeywords } from "./triage-cache.ts";
import { createAgentWorktree, hasWorktreeChanges, removeAgentWorktree, type WorktreeInfo } from "./worktree.ts";

// ============================================================================
// Skill Block Parsing
// ============================================================================

/** Parsed skill block from a user message */
export interface ParsedSkillBlock {
	name: string;
	location: string;
	content: string;
	userMessage: string | undefined;
}

/**
 * Parse a skill block from message text.
 * Returns null if the text doesn't contain a skill block.
 */
export function parseSkillBlock(text: string): ParsedSkillBlock | null {
	const match = text.match(/^<skill name="([^"]+)" location="([^"]+)">\n([\s\S]*?)\n<\/skill>(?:\n\n([\s\S]+))?$/);
	if (!match) return null;
	return {
		name: match[1],
		location: match[2],
		content: match[3],
		userMessage: match[4]?.trim() || undefined,
	};
}

/** Session-specific events that extend the core AgentEvent */
export type AgentSessionEvent =
	| Exclude<AgentEvent, { type: "agent_end" }>
	| {
			type: "agent_end";
			messages: AgentMessage[];
			willRetry: boolean;
	  }
	| {
			type: "queue_update";
			steering: readonly string[];
			followUp: readonly string[];
	  }
	| { type: "subagents_update"; agents: InProcessSubAgentRecord[] }
	| { type: "tool_permission_update"; toolCallId: string; waiting: boolean }
	| { type: "compaction_start"; reason: "manual" | "threshold" | "overflow" }
	| {
			type: "compaction_progress";
			reason: "manual" | "threshold" | "overflow";
			phase: CompactionProgressPhase;
	  }
	| { type: "entry_appended"; entry: SessionEntry }
	| {
			type: "session_tree_changed";
			entry: { id: string; parentId: string | null; type: string; messageRole?: string; timestamp: string };
			leafId: string | null;
			version: number;
	  }
	| { type: "session_info_changed"; name: string | undefined }
	| { type: "agent_mode_changed"; name: string; variables: Record<string, string> }
	| { type: "thinking_level_changed"; level: ThinkingLevel }
	| { type: "plan_mode_changed"; enabled: boolean }
	| {
			type: "compaction_end";
			reason: "manual" | "threshold" | "overflow";
			result: CompactionResult | undefined;
			aborted: boolean;
			willRetry: boolean;
			errorMessage?: string;
	  }
	| { type: "auto_retry_start"; attempt: number; maxAttempts: number; delayMs: number; errorMessage: string }
	| { type: "auto_retry_end"; success: boolean; attempt: number; finalError?: string }
	| {
			type: "auto_continue_decision";
			checkpoint: AutoContinueCheckpoint;
			action: AutoContinueDecision["action"];
			probabilities: Record<string, number>;
			progress: number;
			completion?: number;
			/** What the decision model says is missing, when it chose `ask_user`. */
			blocker?: AutoContinueDecision["blocker"];
			progressed?: boolean;
			confidence?: number;
			model?: string;
			latencyMs: number;
			reason: string;
			diagnostic?: string;
	  }
	| { type: "project_fit_assessed"; assessment: ProjectFitAssessment }
	| SessionStartEvent;

/** Listener function for agent session events */
export type AgentSessionEventListener = (event: AgentSessionEvent) => void;

// ============================================================================
// Types
// ============================================================================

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

export interface AgentSessionConfig {
	agent: Agent;
	sessionManager: SessionManager;
	settingsManager: SettingsManager;
	cwd: string;
	/** Models to cycle through with Ctrl+P (from --models flag) */
	scopedModels?: Array<{ model: Model<any>; thinkingLevel?: ThinkingLevel }>;
	/** Resource loader for skills, prompts, themes, context files, system prompt */
	resourceLoader: ResourceLoader;
	/** SDK custom tools registered outside extensions */
	customTools?: ToolDefinition[];
	/** Model registry for API key resolution and model discovery */
	modelRegistry: ModelRegistry;
	/** Optional model runtime; when set, request auth resolves through it. */
	modelRuntime?: ModelRuntime;
	/** Runtime surface used to tailor the system prompt. Default: cli. */
	surface?: AgentSurface;
	/** Initial active built-in tool names. Default: [read, bash, edit, write] */
	initialActiveToolNames?: string[];
	/** Whether the session started from the default tool selection; resumed sessions restore their recorded tools. */
	usesDefaultTools?: boolean;
	/** `+name`/`-name` entries applied to the restored transcript loadout. */
	defaultToolModifiers?: string[];
	/** Optional allowlist of tool names. When provided, only these tool names are exposed. */
	allowedToolNames?: string[];
	/** Optional denylist of tool names. When provided, these tool names are not exposed. */
	excludedToolNames?: string[];
	/**
	 * Override base tools (useful for custom runtimes).
	 *
	 * These are synthesized into minimal ToolDefinitions internally so AgentSession can keep
	 * a definition-first registry even when callers provide plain AgentTool instances.
	 */
	baseToolsOverride?: Record<string, AgentTool>;
	/**
	 * Optional default tool suppression mode.
	 *
	 * - "all": start with no tools enabled
	 * - "builtin": disable the default built-in tools (read, bash, edit, write)
	 *   but keep extension/custom tools enabled
	 */
	noTools?: "all" | "builtin";
	/** Mutable ref used by Agent to access the current ExtensionRunner */
	extensionRunnerRef?: { current?: ExtensionRunner };
	/** Session start event metadata emitted when extensions bind to this runtime. */
	sessionStartEvent?: SessionStartEvent;
}

export interface ExtensionBindings {
	uiContext?: ExtensionUIContext;
	mode?: ExtensionMode;
	commandContextActions?: ExtensionCommandContextActions;
	abortHandler?: () => void;
	shutdownHandler?: ShutdownHandler;
	permissionPromptHandler?: (toolName: string, reason: string, args?: Record<string, unknown>) => Promise<boolean>;
	onError?: ExtensionErrorListener;
}

/** Options for AgentSession.prompt() */
export interface PromptOptions {
	/** Whether to expand file-based prompt templates (default: true) */
	expandPromptTemplates?: boolean;
	/** Image attachments */
	images?: ImageContent[];
	/** When streaming, how to queue the message: "steer" (interrupt) or "followUp" (wait). Required if streaming. */
	streamingBehavior?: "steer" | "followUp";
	/** Source of input for extension input event handlers. Defaults to "interactive". */
	source?: InputSource;
	/** Internal hook used by RPC mode to observe prompt preflight acceptance or rejection. */
	preflightResult?: (success: boolean) => void;
}

/** Options for model-scoped mutations: whether to persist the value to
 *  settings as the startup default, or keep it session-only (the default). */
export interface ModelMutationOptions {
	/** Persist the new value to global defaults. Defaults to session-only. */
	persist?: boolean;
}

/** Result from cycleModel() */
export interface ModelCycleResult {
	model: Model<any>;
	thinkingLevel: ThinkingLevel;
	/** Whether cycling through scoped models (--models flag) or all available */
	isScoped: boolean;
}

/** Session statistics for /session command */
export interface SessionStats {
	sessionFile: string | undefined;
	sessionId: string;
	userMessages: number;
	assistantMessages: number;
	toolCalls: number;
	toolResults: number;
	totalMessages: number;
	tokens: {
		input: number;
		output: number;
		cacheRead: number;
		cacheWrite: number;
		total: number;
	};
	cost: number;
	contextUsage?: ContextUsage;
}

interface ToolDefinitionEntry {
	definition: ToolDefinition;
	sourceInfo: SourceInfo;
}

function estimateMessagesTokens(messages: AgentMessage[]): number {
	let tokens = 0;
	for (const message of messages) {
		tokens += estimateTokens(message);
	}
	return tokens;
}

/** Never wait longer than a minute between auto-retries, regardless of backoff tier. */
const MAX_RETRY_DELAY_MS = 60_000;

/**
 * easy-agent's foreground 529 policy (MAX_529_RETRIES): stop auto-retrying
 * after this many consecutive overloaded-provider failures; other error kinds
 * reset the counter.
 */
export const MAX_CONSECUTIVE_529_RETRIES = 3;

/**
 * Whether an assistant error message is an Anthropic-style overloaded/529
 * failure (`529` status or `overloaded_error`), for the consecutive-529 cap.
 */
export function isOverloadedAssistantError(message: AssistantMessage): boolean {
	if (message.stopReason !== "error" || !message.errorMessage) return false;
	return /\boverloaded\b|overloaded_error|\b529\b/i.test(message.errorMessage);
}

/**
 * Whether a failed assistant message already streamed output the user has
 * seen (non-empty text, non-empty thinking, or any tool call). Auto-retry
 * refuses to replay such a turn — easy-agent's streamed-output replay guard —
 * except for the Codex WebSocket lifetime limit (see `_prepareRetry`).
 */
export function hasVisibleStreamedOutput(message: AssistantMessage): boolean {
	if (!Array.isArray(message.content)) return false;
	return message.content.some((block) => {
		if (block.type === "text") return typeof block.text === "string" && block.text.trim().length > 0;
		if (block.type === "thinking") return typeof block.thinking === "string" && block.thinking.trim().length > 0;
		if (block.type === "toolCall") return true;
		return false;
	});
}

/**
 * Exponential backoff with ±25% jitter for the full-turn auto-retry. Jitter
 * keeps multiple concurrent sessions retrying on the same provider outage from
 * re-synchronizing into a thundering herd.
 */
export function computeRetryDelayMs(baseDelayMs: number, attempt: number, random: () => number = Math.random): number {
	const exponential = Math.min(baseDelayMs * 2 ** (attempt - 1), MAX_RETRY_DELAY_MS);
	const jitterFactor = 0.75 + random() * 0.5;
	return Math.max(1, Math.round(exponential * jitterFactor));
}

// ============================================================================
// Constants
// ============================================================================

/** Standard thinking levels */
const THINKING_LEVELS: ThinkingLevel[] = ["off", "minimal", "low", "medium", "high"];

/**
 * Ordered thinking levels used by keyword escalation (pi's supported set plus
 * xhigh for models that expose it). Index doubles as the escalation rank.
 */
const THINKING_ESCALATION_ORDER = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

/**
 * Detect easy-agent-style thinking-escalation keywords in a user prompt.
 * Returns the requested escalation rank (index into THINKING_ESCALATION_ORDER).
 */
function detectThinkingEscalation(text: string): number | undefined {
	if (/\bultrathink\b/i.test(text)) return THINKING_ESCALATION_ORDER.indexOf("xhigh");
	if (/\b(megathink|think harder)\b/i.test(text)) return THINKING_ESCALATION_ORDER.indexOf("high");
	if (/\bthink hard\b/i.test(text)) return THINKING_ESCALATION_ORDER.indexOf("medium");
	return undefined;
}

/**
 * Extract the bash command argument from tool args for read-only detection.
 */
function getBashCommandArg(args?: Record<string, unknown>): string {
	const raw = args?.command ?? args?.cmd;
	return typeof raw === "string" ? raw : "";
}

/** ---- Auto-continue local features ---- */

/** Tool calls scanned (from the most recent backwards) for repeat detection. */
const REPEAT_SCAN_LIMIT = 12;

/** A plan item as seen by the auto-continue policy. */
interface PlanItem {
	text: string;
	status: "pending" | "in_progress" | "completed";
}

interface TaskLike {
	subject?: string;
	text?: string;
	status?: string;
}

interface AutoContinueLocalFeatures {
	errorStreak: number;
	repeatStreak: number;
	plan?: { total: number; done: number };
	openPlanItems?: string[];
	nextPlanItem?: string;
}

/** Deterministic JSON for tool-call argument fingerprints (key order ignored). */
function stableStringifyArgs(value: unknown): string {
	if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "undefined";
	if (Array.isArray(value)) return `[${value.map(stableStringifyArgs).join(",")}]`;
	const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
	return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringifyArgs(item)}`).join(",")}}`;
}

function stableToolFingerprint(toolName: string, args: unknown): string {
	return `${toolName}|${stableStringifyArgs(args)}`;
}

function toPlanFeatures(items: PlanItem[]): AutoContinueLocalFeatures {
	const plan = { total: items.length, done: items.filter((item) => item.status === "completed").length };
	const open = items.filter((item) => item.status !== "completed");
	const inProgress = open.find((item) => item.status === "in_progress");
	const pending = open.find((item) => item.status === "pending");
	const next = inProgress ?? pending;
	return {
		errorStreak: 0,
		repeatStreak: 0,
		...(items.length > 0 ? { plan } : {}),
		...(open.length > 0 ? { openPlanItems: open.map((item) => item.text) } : {}),
		...(next ? { nextPlanItem: next.text } : {}),
	};
}

function todoToPlanEntry(item: { text?: unknown; status?: unknown }): PlanItem {
	return {
		text: typeof item.text === "string" ? item.text : "",
		status: item.status === "completed" || item.status === "in_progress" ? item.status : "pending",
	};
}

function taskToPlanEntry(item: TaskLike): PlanItem {
	return {
		text: typeof item.subject === "string" ? item.subject : typeof item.text === "string" ? item.text : "",
		status: item.status === "completed" || item.status === "in_progress" ? item.status : "pending",
	};
}

/**
 * Summarize a tool result for the sub-agent progress timeline: total text
 * characters plus a first-line preview, so live views can show what a tool
 * returned without keeping the full output in the timeline.
 */
/** Keep live sub-agent snapshots bounded; final results live outside the timeline. */
const MAX_SUBAGENT_TIMELINE_EVENTS = 200;
const MAX_SUBAGENT_TIMELINE_TEXT = 4_000;
/** Coalesce progress snapshots so a burst of tool/text events cannot flood RPC. */
const SUBAGENT_NOTIFY_INTERVAL_MS = 50;

function summarizeToolResult(result: unknown): { resultChars?: number; resultPreview?: string } {
	if (!result || typeof result !== "object") return {};
	const content = (result as { content?: unknown }).content;
	if (!Array.isArray(content)) return {};
	let chars = 0;
	let preview: string | undefined;
	for (const block of content) {
		if (typeof block === "string") {
			chars += block.length;
			preview = preview ?? block;
			continue;
		}
		if (block && typeof block === "object" && "text" in block) {
			const text = String((block as { text?: unknown }).text ?? "");
			chars += text.length;
			preview = preview ?? text;
		}
	}
	const firstLine = preview?.split("\n").find((l) => l.trim() !== "") ?? preview ?? "";
	return {
		...(chars > 0 ? { resultChars: chars } : {}),
		...(firstLine.trim() !== "" ? { resultPreview: firstLine.trim().slice(0, 80) } : {}),
	};
}

/** Mirror one tool result (truncated preview) into a background sub-agent's .output file. */
function appendToolResultToOutput(outputFile: string, context: AfterToolCallContext): void {
	const preview = context.result?.content
		?.map((c) => (typeof c === "string" || "text" in c ? ((c as { text?: string }).text ?? "") : ""))
		.join("\n")
		?.trim();
	void appendTaskOutput(outputFile, {
		type: "tool_result",
		toolName: context.toolCall?.name ?? "unknown",
		isError: context.isError,
		preview: previewToolResult(preview ?? "", 2000),
	});
}

// ============================================================================
// AgentSession Class
// ============================================================================

export class AgentSession {
	readonly agent: Agent;
	readonly sessionManager: SessionManager;
	readonly settingsManager: SettingsManager;

	private _scopedModels: Array<{ model: Model<any>; thinkingLevel?: ThinkingLevel }>;

	// Event subscription state
	private _unsubscribeAgent?: () => void;
	private _eventListeners: AgentSessionEventListener[] = [];

	/** Tracks pending steering messages for UI display. Removed when delivered. */
	private _steeringMessages: string[] = [];
	/** Tracks pending follow-up messages for UI display. Removed when delivered. */
	private _followUpMessages: string[] = [];
	/** Messages queued to be included with the next user prompt as context ("asides"). */
	private _pendingNextTurnMessages: CustomMessage[] = [];
	/** Context-only custom messages queued during a run, flushed once the current turn's tool results are in. */
	private _pendingCustomMessages: CustomMessage[] = [];

	// Auto-mode classifier state (session-scoped circuit breakers)
	private _classifierDisabled = false;
	private _autoModeConsecutiveFailures = 0;
	private _autoModeConsecutiveBlocks = 0;
	/** Unified decision-model layer: resolution cache, invocation, trace. */
	private _decisionGate?: DecisionGate;
	/** Project-fit verdict for the last plan saved from plan mode. */
	private _lastProjectFit?: ProjectFitAssessment;

	/**
	 * Decisions models wired to the CLI's stored credentials. Without this the
	 * decisions layer only sees environment keys, so a provider signed in through
	 * `auth.json` (ollama-cloud, for example) answers 401 while chat works.
	 */
	private _builtinDecisionsModels(): ReturnType<typeof builtinDecisionsModels> {
		return builtinDecisionsModels({ credentials: new AuthStorageCredentialStore(this._modelRegistry.authStorage) });
	}

	private _getDecisionGate(): DecisionGate {
		this._decisionGate ??= new DecisionGate({
			models: this._builtinDecisionsModels(),
			getSettings: () => this.settingsManager.getDecisionsSettings(),
		});
		return this._decisionGate;
	}

	/** The System One decision model backing the auto-mode gate, resolved once
	 * per session (explicit settings pick first, then live local-server probes,
	 * then OpenRouter). Unavailable resolutions are cached so tool calls never
	 * pay repeated probe latencies. */
	private async _decisionGateModel(): Promise<DecisionsModel<any> | undefined> {
		return this._getDecisionGate().resolve();
	}

	private _decisionModels(): DecisionsModels {
		return this._getDecisionGate().models;
	}

	/** Recent decision-model decisions (auto-continue, permission gate), oldest first. */
	getDecisionTrace(): readonly DecisionTraceEntry[] {
		return this._decisionGate?.getTrace() ?? [];
	}

	/** Project-fit verdict for the last plan persisted from plan mode, when assessed. */
	getLastProjectFit(): ProjectFitAssessment | undefined {
		return this._lastProjectFit;
	}

	/** Assess whether a freshly persisted plan needs a long-running durable project. */
	private async _assessProjectFit(plan: string): Promise<ProjectFitAssessment> {
		const fit = await decideProjectFit(this._getDecisionGate(), {
			goal: this._lastUserGoalText() || plan.slice(0, 500),
			plan,
			cwd: this._cwd,
		});
		this._lastProjectFit = fit;
		this._emit({ type: "project_fit_assessed", assessment: fit });
		return fit;
	}

	/** Replace the decision-model providers (hosts and tests); resolved targets are cleared. */
	setDecisionModels(models: DecisionsModels): void {
		this._decisionGate = new DecisionGate({
			models,
			getSettings: () => this.settingsManager.getDecisionsSettings(),
		});
	}

	/** Installed decision models for settings UIs. Refreshes local providers
	 * (notably Ollama's `/api/tags` decision capability) before listing. */
	async listDecisionModels(): Promise<
		Array<{ provider: string; id: string; name: string; input: ("text" | "image")[]; contextWindow: number }>
	> {
		const models = this._decisionModels();
		if (!models) return [];
		await models.refresh().catch(() => {});
		return models.getModels().map((model) => ({
			provider: model.provider,
			id: model.id,
			name: model.name,
			input: [...model.input],
			contextWindow: model.contextWindow,
		}));
	}

	getAutoContinueSettings(): ReturnType<SettingsManager["getAutoContinueSettings"]> {
		return this.settingsManager.getAutoContinueSettings();
	}

	setAutoContinueSettings(settings: Parameters<SettingsManager["setAutoContinueSettings"]>[0]): void {
		this.settingsManager.setAutoContinueSettings(settings);
		// A provider/model change must not keep the previously resolved model.
		this._decisionGate?.reset();
	}

	/** Resolve a local-first decision model for scheduled-run triage. Unlike the
	 * auto-mode gate, this does not fall back to a cloud provider unless the
	 * user explicitly configured one in settings.decisions. */
	private async _cronTriageDecisionModel(): Promise<DecisionsModel<any> | undefined> {
		// Local-first: this gate only falls back to a cloud provider when the
		// user explicitly configured one in settings.decisions.
		const configured = this.settingsManager.getDecisionsSettings();
		const explicit = Boolean(configured.provider || configured.model);
		return this._getDecisionGate().resolve({
			...(configured.provider ? { provider: configured.provider } : {}),
			...(configured.model ? { model: configured.model } : {}),
			allowRemoteFallback: explicit,
		});
	}

	/** Classify a finished scheduled run with System One. Advisory only: the
	 * recommendation is persisted on the run for CLI/Desktop display. */
	async triageScheduledRun(input: CronTriageInput): Promise<CronTriageDecision | undefined> {
		if (!this.settingsManager.getCronTriageEnabled()) return undefined;
		const model = await this._cronTriageDecisionModel();
		if (!model) return undefined;
		return decideCronRunTriage(this._decisionModels(), model, input);
	}

	/** Resolve the decision model used for auto-continue. Uses the explicit
	 * autoContinue provider/model when set, otherwise the shared `decisions`
	 * target resolved by the permission gate. */
	private async _autoContinueDecisionModel(
		settings: ResolvedAutoContinueSettings,
	): Promise<DecisionsModel<any> | undefined> {
		if (!settings.provider && !settings.model) return this._decisionGateModel();
		return this._getDecisionGate().resolve({
			...(settings.provider ? { provider: settings.provider } : {}),
			...(settings.model ? { model: settings.model } : {}),
		});
	}

	/** Build the compact state a decision model can judge. Long transcripts are
	 * deliberately reduced to the goal, the last reply, and a few recent lines:
	 * System One requests have a small local payload/context budget. */
	private _buildAutoContinueState(
		checkpoint: AutoContinueCheckpoint,
		assistantMessage: AssistantMessage | undefined,
	): AutoContinueState {
		const messages = this.agent.state.messages;
		const goal = this._lastUserGoalText();

		const recent = messages
			.slice(-8)
			.map((message) => this._summarizeMessageForDecision(message))
			.filter((line) => line.length > 0);
		const estimate = estimateContextTokens(messages);
		const contextWindow = this.model?.contextWindow ?? 0;
		const lastAssistantText = this._extractAssistantText(assistantMessage ?? this._findLastAssistantMessage()).trim();
		const lastTool = this._lastToolResultName();
		const features = this._localAutoContinueFeatures();

		return {
			checkpoint,
			goal,
			lastAssistant: lastAssistantText,
			recent,
			consecutive: this._smartContinuationsForCurrentPrompt,
			...(assistantMessage?.stopReason ? { stopReason: assistantMessage.stopReason } : {}),
			...(lastTool ? { lastTool } : {}),
			...(lastTool && lastAssistantText.length === 0 ? { emptyAfterTool: true } : {}),
			context: { used: estimate.tokens, window: contextWindow },
			...(features.errorStreak > 0 ? { errorStreak: features.errorStreak } : {}),
			...(features.repeatStreak > 0 ? { repeatStreak: features.repeatStreak } : {}),
			...(features.plan ? { plan: features.plan } : {}),
			...(features.openPlanItems ? { openPlanItems: features.openPlanItems } : {}),
			...(features.nextPlanItem ? { nextPlanItem: features.nextPlanItem } : {}),
			...(this._unattendedRuns > 0 ? { unattended: true } : {}),
			...(this._autoContinueHistory.length > 0
				? { history: this._autoContinueHistory.slice(-MAX_HISTORY_IN_STATE) }
				: {}),
		};
	}

	/** Deterministic features the policy can gate on without a decision-model
	 * turn: trailing tool failures, repeated identical tool calls, and the
	 * agent's own plan (todo/task list) snapshot. */
	private _localAutoContinueFeatures(): AutoContinueLocalFeatures {
		const messages = this.agent.state.messages;

		// Trailing errored tool results: the final assistant reply may sit after
		// them at this checkpoint, so it does not break the streak.
		let errorStreak = 0;
		for (let i = messages.length - 1; i >= 0; i--) {
			const role = messages[i].role;
			if (role === "assistant") continue;
			if (role !== "toolResult") break;
			if ((messages[i] as { isError?: boolean }).isError === true) errorStreak++;
			else break;
		}

		// Trailing identical tool calls (tool name + argument fingerprint).
		const fingerprints: string[] = [];
		for (let i = messages.length - 1; i >= 0 && fingerprints.length < REPEAT_SCAN_LIMIT; i--) {
			const message = messages[i] as { role?: string; content?: unknown };
			if (message.role !== "assistant") continue;
			const content = Array.isArray(message.content) ? message.content : [];
			for (const part of content) {
				const call = part as { type?: string; name?: string; arguments?: unknown };
				if (call?.type === "toolCall" && call.name) {
					fingerprints.push(stableToolFingerprint(call.name, call.arguments));
				}
			}
		}
		let repeatStreak = 0;
		if (fingerprints.length > 0) {
			const lead = fingerprints[0];
			for (const fingerprint of fingerprints) {
				if (fingerprint !== lead) break;
				repeatStreak++;
			}
		}

		// Latest plan snapshot from the todo tool or the task-list tools.
		for (let i = messages.length - 1; i >= 0; i--) {
			const message = messages[i] as { role?: string; toolName?: string; details?: unknown };
			if (message.role !== "toolResult" || !message.toolName) continue;
			if (message.toolName === "todo") {
				const todos = (message.details as { todos?: PlanItem[] } | undefined)?.todos ?? [];
				if (todos.length > 0) {
					const planFeatures = toPlanFeatures(todos.map(todoToPlanEntry));
					return { ...planFeatures, errorStreak, repeatStreak };
				}
				break;
			}
			if (message.toolName.startsWith("task_")) {
				const tasks = (message.details as { tasks?: TaskLike[] } | undefined)?.tasks ?? [];
				if (tasks.length > 0) {
					const planFeatures = toPlanFeatures(tasks.map(taskToPlanEntry));
					return { ...planFeatures, errorStreak, repeatStreak };
				}
				break;
			}
		}
		return { errorStreak, repeatStreak };
	}

	/** Name of the latest tool result in the current transcript, if any. */
	private _lastToolResultName(): string | undefined {
		const messages = this.agent.state.messages;
		for (let i = messages.length - 1; i >= 0; i--) {
			const message = messages[i] as { role?: string; toolName?: string };
			if (message.role === "user") return undefined;
			if (message.role === "toolResult") return message.toolName;
		}
		return undefined;
	}

	/** Latest non-empty user request text; the goal decision gates judge against. */
	private _lastUserGoalText(): string {
		const messages = this.agent.state.messages;
		for (let i = messages.length - 1; i >= 0; i--) {
			const message = messages[i];
			if (message.role !== "user") continue;
			const text = this._getUserMessageText(message as Message).trim();
			if (text) return text;
		}
		return "";
	}

	/** The session's plan-mode plan file text, bounded, for decision state
	 * (the permission gate's matches-plan judgment). */
	private _planFileTextForDecision(): string | undefined {
		try {
			const path = this.getPlanFilePath();
			if (!existsSync(path)) return undefined;
			const text = readFileSync(path, "utf8").trim();
			return text.length > 0 ? text.slice(0, 3000) : undefined;
		} catch {
			return undefined;
		}
	}

	/** Remember a classified tool name for the next permission-gate call. */
	private _recordAutoModeToolCall(toolName: string): void {
		this._recentAutoModeToolCalls.push(toolName);
		if (this._recentAutoModeToolCalls.length > 20) this._recentAutoModeToolCalls.shift();
	}

	private _summarizeMessageForDecision(message: AgentMessage): string {
		const record = message as {
			role?: string;
			toolName?: string;
			isError?: boolean;
			content?: unknown;
		};
		const content = record.content;
		const text =
			typeof content === "string"
				? content
				: Array.isArray(content)
					? content
							.map((part) =>
								typeof part === "string"
									? part
									: typeof part === "object" && part !== null && "text" in part
										? String((part as { text?: unknown }).text ?? "")
										: "",
							)
							.join("")
					: "";
		const label =
			record.role === "toolResult"
				? `tool ${record.toolName ?? "unknown"}${record.isError ? " ERROR" : ""}`
				: (record.role ?? "message");
		const trimmed = text.replace(/\s+/g, " ").trim();
		return trimmed ? `${label}: ${trimmed.slice(0, 500)}` : "";
	}

	private async _maybeSmartAutoContinue(
		checkpoint: AutoContinueCheckpoint,
		assistantMessage?: AssistantMessage,
	): Promise<AutoContinueDecision | undefined> {
		const settings = this.settingsManager.getAutoContinueSettings();
		if (settings.mode === "off") return undefined;
		if (checkpoint !== "compaction" && settings.mode !== "smart") return undefined;

		const state = this._buildAutoContinueState(checkpoint, assistantMessage);
		const model = await this._autoContinueDecisionModel(settings);
		if (!model) {
			// No decision model reachable: deterministic local guards still stop a
			// run that is stuck, and a dropped completion (blank assistant turn
			// right after a tool result) keeps its one deterministic continuation.
			const localStop = localAutoContinueStop(state, settings);
			const decision = localStop
				? {
						action: "stop" as const,
						checkpoint,
						probabilities: {},
						progress: 0,
						latencyMs: 0,
						reason: localStop,
					}
				: checkpoint === "tool_pause" && state.emptyAfterTool
					? {
							action: "continue" as const,
							checkpoint,
							probabilities: {},
							progress: 1,
							latencyMs: 0,
							reason: "empty assistant response after tool use",
						}
					: undefined;
			if (!decision) return undefined;
			this._recordAutoContinueDecision(decision);
			this._getDecisionGate().record({
				use: "auto-continue",
				engine: "local",
				action: decision.action,
				latencyMs: 0,
				reason: decision.reason,
			});
			this._emit({ type: "auto_continue_decision", ...decision });
			return decision;
		}
		const decisions = this._decisionModels();

		const decision = await decideAutoContinue(decisions, model, state, settings).catch(() => undefined);
		if (!decision) return undefined;

		this._recordAutoContinueDecision(decision);
		this._getDecisionGate().record({
			use: "auto-continue",
			engine: "decision",
			...(decision.model ? { model: decision.model } : {}),
			action: decision.action,
			latencyMs: decision.latencyMs,
			reason: decision.reason,
			...(decision.diagnostic !== undefined ? { detail: decision.diagnostic } : {}),
		});
		this._emit({
			type: "auto_continue_decision",
			checkpoint: decision.checkpoint,
			action: decision.action,
			probabilities: decision.probabilities,
			progress: decision.progress,
			...(decision.completion !== undefined ? { completion: decision.completion } : {}),
			...(decision.blocker !== undefined ? { blocker: decision.blocker } : {}),
			...(decision.progressed !== undefined ? { progressed: decision.progressed } : {}),
			...(decision.confidence !== undefined ? { confidence: decision.confidence } : {}),
			...(decision.model ? { model: decision.model } : {}),
			latencyMs: decision.latencyMs,
			reason: decision.reason,
			...(decision.diagnostic !== undefined ? { diagnostic: decision.diagnostic } : {}),
		});
		return decision;
	}

	/** Record a decision in this prompt's trajectory for the next checkpoint. */
	private _recordAutoContinueDecision(decision: AutoContinueDecision): void {
		recordAutoContinueDecision(this._autoContinueHistory, decision);
	}

	/** Continuation nudge, composed from the local state: plan items, repeats. */
	private _autoContinueNudge(emptyAfterTool: boolean, toolName: string | undefined): string {
		if (emptyAfterTool) {
			return `You stopped after using ${toolName} without a final response. Continue from the tool result and finish the user's request. Do not repeat the tool call unless it failed.`;
		}
		const parts = ["Continue working on the user's request. Do not repeat completed work."];
		const features = this._localAutoContinueFeatures();
		if (features.nextPlanItem) {
			parts.push(`Next open plan item: ${features.nextPlanItem}`);
		}
		if (features.repeatStreak >= 2) {
			parts.push("Your recent tool calls repeated the same invocation; vary the approach instead of repeating it.");
		}
		return parts.join(" ");
	}

	private async _queueSmartContinuation(text: string, progressed = false): Promise<void> {
		// The cap counts stalled continuations; a continuation whose checkpoint
		// reports real progress does not consume the budget.
		if (!progressed) this._smartContinuationsForCurrentPrompt++;
		this._autoContinuedForCurrentPrompt = true;
		await this._queueFollowUp(text);
	}

	private _recentAutoModeToolCalls: string[] = [];

	// Compaction state
	private _compactionAbortController: AbortController | undefined = undefined;
	private _autoCompactionAbortController: AbortController | undefined = undefined;
	/** Resolvers waiting for the session to settle (abort includes compaction cancellation). */
	private _idleWaiters: Array<() => void> = [];
	private _overflowRecoveryAttempted = false;

	// Branch summarization state
	private _branchSummaryAbortController: AbortController | undefined = undefined;

	// Retry state
	private _retryAbortController: AbortController | undefined = undefined;
	private _retryAttempt = 0;
	/** Consecutive overloaded/529 failures driving MAX_CONSECUTIVE_529_RETRIES. */
	private _consecutiveOverloadRetries = 0;
	/** Conditional skill names (easy-agent `paths` frontmatter) activated this session; sticky. */
	private _conditionalSkillsActive = new Set<string>();

	// Auto-continue state: prevents the harness from idling after the assistant
	// describes a plan but fails to emit tool calls (e.g., 'Let me build that now').
	private _autoContinuedForCurrentPrompt = false;
	private _smartContinuationsForCurrentPrompt = 0;
	/** Decisions recorded this prompt, oldest first (trajectory for the next checkpoint). */
	private _autoContinueHistory: AutoContinueHistoryEntry[] = [];
	/** Bound unattended runs (scheduled tasks): ask_user cannot wait for input. */
	private _unattendedRuns = 0;

	// Bash execution state
	private _bashAbortController: AbortController | undefined = undefined;
	private _pendingBashMessages: BashExecutionMessage[] = [];

	// Extension system
	private _extensionRunner!: ExtensionRunner;
	private _turnIndex = 0;

	private _resourceLoader: ResourceLoader;
	private _customTools: ToolDefinition[];
	private _baseToolDefinitions: Map<string, ToolDefinition> = new Map();
	private _cwd: string;
	private _surface?: AgentSurface;
	private _extensionRunnerRef?: { current?: ExtensionRunner };
	private _initialActiveToolNames?: string[];
	private _usesDefaultTools = false;
	private _defaultToolModifiers: string[] = [];
	/**
	 * Tools of the restored transcript loadout that are not registered yet, such as tools of MCP
	 * servers still connecting. They are activated when they register, and dropped when a tool of
	 * that loadout is deactivated or the next agent run starts.
	 */
	private _pendingToolNames = new Set<string>();
	/** The restored loadout that `_pendingToolNames` belongs to. */
	private _restoredToolNames = new Set<string>();
	private _allowedToolNames?: Set<string>;
	private _excludedToolNames?: Set<string>;
	/** Active agent mode and its tool restrictions (see agent-modes.ts). */
	private _modeName: string = DEFAULT_MODE_NAME;
	private _modeVariables: AgentModeVariables = {};
	private _modeAllowedToolNames?: Set<string>;
	private _modeExcludedToolNames?: Set<string>;
	/**
	 * The tool set as it stood before a mode took over, so leaving the mode restores exactly
	 * that rather than everything in the registry.
	 *
	 * Entering a mode replaces the active set with its allowlist. On the way out, "newly
	 * discovered" tools are treated as newly added and switched on — which, because the previous
	 * registry was only the mode's subset, re-enabled every tool in the app: `computer` even when
	 * computer use is disabled, plus MCP tools and all six teaching tools.
	 */
	private _toolsBeforeMode?: string[];
	private _baseToolsOverride?: Record<string, AgentTool>;
	private _sessionStartEvent: SessionStartEvent;
	private _extensionUIContext?: ExtensionUIContext;
	private _extensionMode: ExtensionMode = "print";
	private _extensionCommandContextActions?: ExtensionCommandContextActions;
	private _extensionAbortHandler?: () => void;
	private _extensionShutdownHandler?: ShutdownHandler;
	private _extensionErrorListener?: ExtensionErrorListener;
	private _extensionErrorUnsubscriber?: () => void;
	// Set by bindExtensions(): reload() restarts extensions only if the host started them.
	private _extensionsBound = false;

	// Permission mode state
	private _permissionMode: PermissionMode;
	/**
	 * Permission mode bound for an unattended run (scheduled tasks). Wins over
	 * the session mode and sub-agent definition defaults, and is inherited by
	 * sub-agents spawned while bound. Unbound when the run finishes.
	 */
	private _turnPermissionMode: PermissionMode | undefined;
	private _permissionPromptHandler?: (
		toolName: string,
		reason: string,
		args?: Record<string, unknown>,
	) => Promise<boolean>;
	/** Interactive exit-plan approval hook — set by the TUI, absent means auto-proceed. */
	private _planApprovalHandler?:
		| ((info: { plan?: string; planFilePath?: string }) => Promise<PlanExitDecision>)
		| undefined;
	private _planMode = false;

	// Default tool suppression from session options
	private _noTools?: "all" | "builtin";

	// Model registry for API key resolution
	private _modelRegistry: ModelRegistry;
	private _modelRuntime: ModelRuntime | undefined;

	// Tool registry for extension getTools/setTools
	private _toolRegistry: Map<string, AgentTool> = new Map();
	/** Cached Open Terminal client; rebuilt when the URL, workspace or session changes. */
	private _openTerminalClient: { key: string; client: OpenTerminalClient } | undefined;
	private _toolDefinitions: Map<string, ToolDefinitionEntry> = new Map();
	private _toolPromptSnippets: Map<string, string> = new Map();
	private _toolPromptGuidelines: Map<string, string[]> = new Map();
	private _scheduleService?: CronToolService;
	/** Declared tools whose declarations `prepareLoadout` hooks hide from requests. */
	private _hiddenDeclarations = new Set<string>();
	/** Active tool names, including ones whose declarations are hidden from requests. */
	private _activeToolNames: string[] = [];
	/** Prompt sections contributed by extensions (for example `codemode`), kept across prompt rebuilds. */
	private _promptSections: Record<string, string> = {};
	/** Created on the first `ctx.executeTool()` call. */
	private _nestedToolCalls: NestedToolCallRunner | undefined;

	// Base system prompt (without extension appends) - used to apply fresh appends each turn
	private _baseSystemPrompt = "";
	private _baseSystemPromptOptions!: NormalizedBuildSystemPromptOptions;
	private _systemPromptOverride?: string;
	/** The prompt options and forced prompt of the run in progress, if any. */
	private _runSystemPromptOptions: NormalizedBuildSystemPromptOptions | undefined;
	private _forcedSystemPrompt: string | undefined;
	/** Session-scoped system-prompt addendum (runtime only, not persisted):
	 *  composed after the extension override / base prompt on every turn while
	 *  set (voice-call conversation style). */
	private _systemPromptAddendum?: string;

	/**
	 * Set (or clear) a system-prompt addendum applied on every subsequent turn
	 * while set. Runtime-only: not persisted, cleared when the session ends.
	 */
	setSystemPromptAddendum(addendum: string | null | undefined): void {
		this._systemPromptAddendum = addendum?.trim() ? addendum.trim() : undefined;
		this._applySystemPromptWithAddendum();
	}

	/**
	 * Re-render the prompt options with the current addendum. The next run's prompt section diff
	 * carries the change; nothing is sent mid-run.
	 */
	private _applySystemPromptWithAddendum(): void {
		this._baseSystemPrompt = this._rebuildSystemPrompt(this.getActiveToolNames());
	}

	constructor(config: AgentSessionConfig) {
		this.agent = config.agent;
		// The session's prompt lives in the transcript's system prompt sections; clear a plain initial
		// prompt (for example an Agent constructed with initialState.systemPrompt) so it is not sent
		// in front of the sections the first prompt patch carries.
		const firstMessage = this.agent.state.messages[0];
		if (firstMessage?.role === "system" && firstMessage.sections === undefined && firstMessage.content) {
			this.agent.state.messages = [{ ...firstMessage, content: "" }, ...this.agent.state.messages.slice(1)];
		}
		this.sessionManager = config.sessionManager;
		this.settingsManager = config.settingsManager;
		this._scopedModels = config.scopedModels ?? [];
		this._resourceLoader = config.resourceLoader;
		this._customTools = config.customTools ?? [];
		this._cwd = config.cwd;
		this._surface = config.surface;
		this._modelRegistry = config.modelRegistry;
		this._modelRuntime = config.modelRuntime;
		this._extensionRunnerRef = config.extensionRunnerRef;
		this._initialActiveToolNames = config.initialActiveToolNames;
		this._usesDefaultTools = config.usesDefaultTools ?? false;
		this._defaultToolModifiers = config.defaultToolModifiers ?? [];
		this._allowedToolNames = config.allowedToolNames ? new Set(config.allowedToolNames) : undefined;
		this._excludedToolNames = config.excludedToolNames ? new Set(config.excludedToolNames) : undefined;
		this._baseToolsOverride = config.baseToolsOverride;
		this._sessionStartEvent = config.sessionStartEvent ?? { type: "session_start", reason: "startup" };
		this._permissionMode = this.settingsManager.getPermissionMode();
		this._noTools = config.noTools;
		this.agent.diffusion = this.settingsManager.getDiffusionVisuals();

		// Load output styles (built-in + custom files) and apply the persisted
		// preference so the first prompt reflects the user's chosen style.
		loadOutputStyles({ cwd: this._cwd });
		applyPersistedOutputStyle(this.settingsManager.getOutputStyleSetting());

		// Load agent modes and apply this session's mode before the first tool
		// registry build, so the tool allowlist is correct from turn one. The
		// session file wins over the settings default: resuming a Learn-mode
		// session must not silently drop back to the default toolset.
		loadAgentModes({ cwd: this._cwd, projectTrusted: this.settingsManager.isProjectTrusted() });
		const recordedMode = this.sessionManager.getSessionMode();
		this._applyAgentModeState(
			recordedMode?.mode ?? this.settingsManager.getModeSetting() ?? DEFAULT_MODE_NAME,
			recordedMode?.variables ?? this.settingsManager.getModeVariables(),
		) || this._applyAgentModeState(DEFAULT_MODE_NAME, {});

		// Always subscribe to agent events for internal handling
		// (session persistence, extensions, auto-compaction, retry logic)
		this._unsubscribeAgent = this.agent.subscribe(this._handleAgentEvent);
		this._installAgentToolHooks();
		this._installAgentNextTurnRefresh();

		// Track background bash processes so their termination (done/error/killed)
		// notifies the agent like detached sub-agents do (<task-notification> wake).
		// Lives for the session's lifetime — the store is process-wide, so multiple
		// sessions in one process each receive every event; owner filtering in
		// _handleBackgroundProcessUpdate makes only the spawning session notify.
		this._unsubscribeBackgroundProcesses = subscribeBackgroundProcesses((id, record) =>
			this._handleBackgroundProcessUpdate(id, record),
		);

		// Turn-bound file history: bind the checkpoint store to this session's
		// cwd+id, and prune stale per-session backup directories best-effort.
		// Mirror snapshots into the transcript (persisting) and rehydrate any
		// snapshots recorded earlier in this session file (resuming).
		this._fileHistory.configure(this._cwd, this.sessionId);
		this._fileHistory.setPersistHook((snapshot) => this.sessionManager.appendFileHistorySnapshot(snapshot));
		this._fileHistory.restoreFromSnapshots(this.sessionManager.getFileHistorySnapshots());
		void this._fileHistory.cleanupOldBackups();

		// Task-graph retention: one directory per session accumulates under
		// ~/.a-coder/cli/tasks forever without it. Once per process, best-effort,
		// settings-gated (taskRetentionDays, default 30, 0 disables).
		this._gcTaskLists();

		this._buildRuntime({
			activeToolNames: this._initialActiveToolNames,
			includeAllExtensionTools: !this._noTools,
			autoEnableExtensionTools: true,
		});
		if (this._usesDefaultTools) this._restoreToolsFromTranscript(this._defaultToolModifiers);
	}

	/** Model registry for API key resolution and model discovery */
	get modelRegistry(): ModelRegistry {
		return this._modelRegistry;
	}

	/** Model runtime shared with the registry; undefined when none was attached. */
	get modelRuntime(): ModelRuntime | undefined {
		return this._modelRuntime;
	}

	/** Current permission mode for this session. */
	get permissionMode(): PermissionMode {
		return this._permissionMode;
	}

	/** Whether plan mode is currently active. */
	get planMode(): boolean {
		return this._planMode;
	}

	setPermissionMode(mode: PermissionMode): void {
		this._permissionMode = mode;
		this.settingsManager.setPermissionMode(mode);
	}

	/**
	 * Enter or exit plan mode. When active, mutating tool calls require explicit
	 * user approval regardless of the current permission mode. This lets the
	 * model present a plan and get confirmation before making changes.
	 */
	setPlanMode(enabled: boolean): void {
		if (this._planMode === enabled) return;
		this._planMode = enabled;
		this._emit({ type: "plan_mode_changed", enabled });
	}

	/** Session-scoped allow rules granted outside settings (e.g. plan-mode allowedPrompts). */
	private _sessionAllowRules: PermissionRule[] = [];

	/**
	 * Grant explicit permission allow rules for this session. Rules use the
	 * settings policy syntax (`"Bash(npm test *)"`, `"read"`) and take
	 * precedence over the session's permission mode without triggering the
	 * auto-mode classifier (explicit approval, not a mode default).
	 */
	addSessionAllowRules(rules: string[]): void {
		for (const rule of rules) {
			const trimmed = rule.trim();
			if (trimmed && !this._sessionAllowRules.includes(trimmed)) {
				this._sessionAllowRules.push(trimmed);
			}
		}
	}

	getSessionAllowRules(): readonly string[] {
		return this._sessionAllowRules;
	}

	/** Absolute path of this session's plan file (stable per session id). */
	getPlanFilePath(): string {
		return join(getAgentDir(), "plans", `${this.sessionId}.md`);
	}

	/** Whether a write-tool call targets the session's plan file (allowed while planning). */
	private _isPlanFileWrite(args?: Record<string, unknown>): boolean {
		const raw = args?.path ?? args?.file_path;
		if (typeof raw !== "string" || !raw.trim()) return false;
		try {
			return resolvePath(raw.trim(), this._cwd) === this.getPlanFilePath();
		} catch {
			return false;
		}
	}

	/**
	 * Register a handler used to prompt the user when a tool call needs approval.
	 * If no handler is set, "ask" mode falls back to allowing tool calls so that
	 * non-interactive sessions, SDK consumers, and test harnesses keep working.
	 */
	setPermissionPromptHandler(
		handler: ((toolName: string, reason: string, args?: Record<string, unknown>) => Promise<boolean>) | undefined,
	): void {
		this._permissionPromptHandler = handler;
	}

	/**
	 * Register the interactive exit-plan approval hook (PlanApprovalDialog
	 * parity). When absent (headless/RPC), plan-mode exits proceed directly.
	 */
	setPlanApprovalHandler(
		handler: ((info: { plan?: string; planFilePath?: string }) => Promise<PlanExitDecision>) | undefined,
	): void {
		this._planApprovalHandler = handler;
	}

	private async _resolvePermissionDecisionWithClassifier(
		toolName: string,
		args: Record<string, unknown> | undefined,
		modeOverride?: PermissionMode,
	): Promise<PermissionDecisionResult> {
		const decision = this._resolvePermissionDecision(toolName, args, modeOverride);
		const matchedDefault = decision.decision === "approve" ? decision.matchedDefault === true : false;
		const mode = this._turnPermissionMode ?? modeOverride ?? this._permissionMode;
		if (mode !== "auto" || !matchedDefault) {
			return decision;
		}
		const classifierDecision = await this._classifyAutoModeCall(toolName, args);
		return classifierDecision ?? decision;
	}

	/**
	 * Auto-mode LLM classifier bridge. Returns undefined when the classifier is
	 * disabled/circuit-broken/not-applicable, in which case the static decision
	 * stands. A classifier block degrades to a prompt (never a silent deny),
	 * and repeated blocks/failures disable the classifier for the session.
	 */
	private async _classifyAutoModeCall(
		toolName: string,
		args: Record<string, unknown> | undefined,
	): Promise<PermissionDecisionResult | undefined> {
		const settings = this.settingsManager.getAutoModeSettings();
		if (!settings.enabled || this._classifierDisabled) {
			return undefined;
		}
		// Read-only and informational tools are never worth an LLM call.
		if (AUTO_MODE_SAFE_TOOL_NAMES.has(toolName)) {
			return undefined;
		}
		const gate = this._getDecisionGate();

		// Prefer a System One decision model (cheap, fast, private on local
		// servers); fall back to the LLM classifier when none is reachable.
		const decisionModel = await this._decisionGateModel();
		if (decisionModel) {
			const outcome = await classifyToolCallWithDecisionModel(gate.models, decisionModel, {
				toolName,
				args,
				recentToolCalls: this._recentAutoModeToolCalls,
				goal: this._lastUserGoalText(),
				plan: this._planFileTextForDecision(),
			});
			this._recordAutoModeToolCall(toolName);
			if (!outcome.ok) {
				this._autoModeConsecutiveFailures++;
				if (this._autoModeConsecutiveFailures >= settings.maxConsecutiveFailures) {
					this._classifierDisabled = true;
				}
				// Degrade to the LLM classifier for this call instead of
				// dropping the gate entirely.
			} else {
				const verdict = outcome.verdict;
				const action = verdict.action ?? (verdict.shouldBlock ? "prompt" : "allow");
				this._autoModeConsecutiveFailures = 0;
				gate.record({
					use: "permission",
					...(verdict.model !== undefined ? { model: verdict.model } : {}),
					engine: "decision",
					action,
					reason: verdict.reason,
					detail: `tool=${toolName}${verdict.risk !== undefined ? ` risk=${verdict.risk.toFixed(1)}` : ""}${
						verdict.reversible !== undefined ? ` reversible=${verdict.reversible.toFixed(2)}` : ""
					}${verdict.scope !== undefined ? ` scope=${verdict.scope}` : ""}${
						typeof verdict.topProbability === "number" ? ` p=${verdict.topProbability.toFixed(2)}` : ""
					}`,
				});
				if (action === "allow" || action === "allow_session") {
					if (action === "allow_session") {
						const rule = deriveSessionAllowRule(toolName, args);
						if (rule !== undefined) this.addSessionAllowRules([rule]);
					}
					this._autoModeConsecutiveBlocks = 0;
					return undefined;
				}
				this._autoModeConsecutiveBlocks++;
				if (this._autoModeConsecutiveBlocks >= settings.maxConsecutiveBlocks) {
					this._classifierDisabled = true;
				}
				// `prompt` and `deny` both ask an interactive user and deny headless sessions:
				// a hard deny never silently bypasses the user's ability to approve it here.
				return {
					decision: this._permissionPromptHandler ? "prompt" : "deny",
					reason: `Auto-mode classifier (${verdict.model ?? "decision model"} p=${verdict.topProbability ?? "?"}${verdict.risk !== undefined ? ` risk=${verdict.risk.toFixed(1)}` : ""}): ${verdict.reason}`,
				};
			}
		}

		const model = this.model;
		if (!model) {
			return undefined;
		}
		const outcome = await classifyToolCall(model, {
			toolName,
			args,
			recentToolCalls: this._recentAutoModeToolCalls,
		});
		this._recordAutoModeToolCall(toolName);
		if (!outcome.ok) {
			this._autoModeConsecutiveFailures++;
			if (this._autoModeConsecutiveFailures >= settings.maxConsecutiveFailures) {
				this._classifierDisabled = true;
			}
			return undefined;
		}
		this._autoModeConsecutiveFailures = 0;
		gate.record({
			use: "permission",
			model: model.id,
			engine: "llm",
			action: outcome.verdict.shouldBlock ? "prompt" : "allow",
			reason: outcome.verdict.reason,
			detail: `tool=${toolName}`,
		});
		if (!outcome.verdict.shouldBlock) {
			this._autoModeConsecutiveBlocks = 0;
			return undefined;
		}
		this._autoModeConsecutiveBlocks++;
		if (this._autoModeConsecutiveBlocks >= settings.maxConsecutiveBlocks) {
			this._classifierDisabled = true;
		}
		// Degrade to a user prompt instead of silently denying: an interactive
		// session asks, non-interactive falls back to the static default (deny).
		return {
			decision: this._permissionPromptHandler ? "prompt" : "deny",
			reason: `Auto-mode classifier: ${outcome.verdict.reason || "call looks dangerous"}`,
		};
	}

	private _resolvePermissionDecision(
		toolName: string,
		args?: Record<string, unknown>,
		modeOverride?: PermissionMode,
	): PermissionDecisionResult {
		// The plan_mode tool itself must always be callable so the model can
		// exit plan mode without needing a separate approval step.
		if (toolName === "plan_mode") {
			return { decision: "approve" };
		}

		// The computer tool is args-aware: read actions (capture, list, wait)
		// are free, but input actions (click/type/key/...) and focus changes
		// weigh like mutating tools in every mode. In read-only mode they are
		// blocked outright; other modes fall through to the normal handling.
		const effectiveMode = this._turnPermissionMode ?? modeOverride ?? this._permissionMode;
		if (toolName === "computer" && COMPUTER_INPUT_ACTIONS.has(getComputerActionArg(args))) {
			if (effectiveMode === "read-only") {
				return { decision: "deny", reason: `computer ${getComputerActionArg(args)} is blocked in read-only mode` };
			}
		}

		// When plan mode is active, mutating tools require explicit approval
		// regardless of the current permission mode. Obvious read-only bash
		// commands and writes to the session's plan file stay auto-approved so
		// planning sessions are not drowned in approval prompts.
		if (this._planMode && DEFAULT_MUTATING_TOOL_NAMES.has(toolName)) {
			if (toolName === "bash" && isReadOnlyShellCommand(getBashCommandArg(args))) {
				return { decision: "approve" };
			}
			if (toolName === "write" && this._isPlanFileWrite(args)) {
				return { decision: "approve" };
			}
			const isInteractive = this._permissionPromptHandler !== undefined;
			return isInteractive
				? { decision: "prompt", reason: "Plan mode is active: approval required before making changes" }
				: { decision: "deny", reason: "Plan mode is active but no TTY is available for approval" };
		}

		// Session-scoped allow rules (e.g. granted by plan-mode allowedPrompts on
		// exit) take precedence over the mode while never reaching the classifier
		// (explicit approval, not a mode default).
		if (this._sessionAllowRules.length > 0 && rulesMatch(this._sessionAllowRules, toolName, args)) {
			return { decision: "approve" };
		}

		const mode = effectiveMode;
		const isInteractive = this._permissionPromptHandler !== undefined;
		const policies: PermissionPolicyConfig | undefined = this.settingsManager.getPermissionPolicies();
		// "ask" without a prompt handler cannot actually ask, so treat it as "allow"
		// rather than silently denying every tool call.
		if (mode === "ask" && !isInteractive) {
			return { decision: "approve" };
		}
		return resolvePermissionDecision(mode, toolName, policies, isInteractive, args);
	}

	private async _maybePromptForPermission(
		toolName: string,
		reason?: string,
		args?: Record<string, unknown>,
	): Promise<boolean> {
		if (!this._permissionPromptHandler) {
			return false;
		}
		try {
			return await this._permissionPromptHandler(toolName, reason ?? `Approval required for "${toolName}"`, args);
		} catch {
			return false;
		}
	}

	/**
	 * Run configured Claude-Code-compatible settings hooks for one event.
	 * Hook failures are reported via the extension runner's error channel and
	 * never abort the flow.
	 */
	private async _runHooks(
		event: ClaudeHookEventName,
		matcherKey: string | undefined,
		extra: Record<string, unknown> = {},
		signal?: AbortSignal,
	): Promise<HookRunOutcome> {
		const outcome = await runConfiguredHooks(
			event,
			matcherKey,
			buildHookInput(this.sessionId, this._cwd, event, extra),
			{
				cwd: this._cwd,
				signal,
				...(this._resourceLoader.getHookFiles === undefined
					? {}
					: { additionalFiles: this._resourceLoader.getHookFiles() }),
			},
		);
		for (const error of outcome.errors) {
			this._extensionRunner.emitError({
				extensionPath: `hooks:${event}`,
				event: event,
				error,
			});
		}
		return outcome;
	}

	/** Resolve a model by provider/id, preferring the runtime's catalog when it knows the provider. */
	private _findModel(provider: string, modelId: string): Model<any> | undefined {
		const runtime = this._modelRuntime;
		const runtimeModel = runtime?.getProvider(provider) ? runtime.getModel(provider, modelId) : undefined;
		return runtimeModel ?? this._modelRegistry.find(provider, modelId);
	}

	/**
	 * Models whose provider has working credentials. The runtime's availability snapshot answers when
	 * it is attached; models discovered by registry-only refreshes (e.g. an explicit llama.cpp
	 * refresh) are appended so neither catalog hides the other.
	 */
	private _getAvailableModels(): Model<any>[] {
		const runtime = this._modelRuntime;
		if (!runtime) return this._modelRegistry.getAvailable();
		const available = runtime.getAvailableSnapshot();
		if (available.length === 0) return this._modelRegistry.getAvailable();
		const seen = new Set(available.map((model) => `${model.provider}\0${model.id}`));
		const extra = this._modelRegistry.getAvailable().filter((model) => !seen.has(`${model.provider}\0${model.id}`));
		return extra.length > 0 ? [...available, ...extra] : [...available];
	}

	/** Whether the model's provider has working credentials; the runtime snapshot answers when it knows the provider. */
	private _hasConfiguredAuth(model: Model<any>): boolean {
		const runtime = this._modelRuntime;
		if (runtime?.getProvider(model.provider)) return runtime.hasConfiguredAuth(model.provider);
		return this._modelRegistry.hasConfiguredAuth(model);
	}

	/** Whether the model's stored credential is OAuth; the runtime snapshot answers when it knows the provider. */
	private _isUsingOAuth(model: Model<any>): boolean {
		const runtime = this._modelRuntime;
		if (runtime?.getProvider(model.provider)) return runtime.isUsingOAuth(model.provider);
		return this._modelRegistry.isUsingOAuth(model);
	}

	/**
	 * Resolve request auth. When the attached model runtime knows the model's provider, use its
	 * auth resolution (which refreshes expiring OAuth credentials); otherwise fall back to the
	 * registry (legacy and ad-hoc providers).
	 */
	private async _resolveRequestAuth(model: Model<any>): Promise<ResolvedRequestAuth> {
		const runtime = this._modelRuntime;
		if (!runtime || !runtime.getProvider(model.provider)) {
			return this._modelRegistry.getApiKeyAndHeaders(model);
		}
		try {
			const resolution = await runtime.getAuth(model);
			if (!resolution) {
				const compatibility = runtime.getCompatibilityRequestConfig(model);
				if (compatibility.authHeader) {
					return { ok: false, error: `No API key found for "${model.provider}"` };
				}
				return { ok: true, headers: compatibility.headers as Record<string, string> | undefined };
			}
			return {
				ok: true,
				apiKey: resolution.auth.apiKey,
				headers: resolution.auth.headers as Record<string, string> | undefined,
				env: resolution.env,
			};
		} catch (error) {
			const cause = error instanceof Error ? error.cause : undefined;
			const message =
				cause instanceof Error ? cause.message : error instanceof Error ? error.message : String(error);
			return {
				ok: false,
				error:
					message === "authHeader requires a resolved API key"
						? `No API key found for "${model.provider}"`
						: message,
			};
		}
	}

	private async _getRequiredRequestAuth(model: Model<any>): Promise<{
		apiKey: string;
		headers?: Record<string, string>;
		env?: Record<string, string>;
	}> {
		const result = await this._resolveRequestAuth(model);
		if (!result.ok) {
			if (result.error.startsWith("No API key found")) {
				throw new Error(formatNoApiKeyFoundMessage(model.provider));
			}
			throw new Error(result.error);
		}
		if (result.apiKey) {
			// Let extensions inject/adjust per-request headers (e.g. tracing, session
			// correlation) after static assembly, before the provider HTTP call.
			let headers = result.headers;
			if (this._extensionRunner?.hasHandlers("before_provider_headers")) {
				headers = (await this._extensionRunner.emitBeforeProviderHeaders(headers ?? {})) as Record<string, string>;
			}
			return { apiKey: result.apiKey, headers, env: result.env };
		}

		const isOAuth = this._isUsingOAuth(model);
		if (isOAuth) {
			throw new Error(
				`Authentication failed for "${model.provider}". ` +
					`Credentials may have expired or network is unavailable. ` +
					`Run '/login ${model.provider}' to re-authenticate.`,
			);
		}
		throw new Error(formatNoApiKeyFoundMessage(model.provider));
	}

	private async _getCompactionRequestAuth(model: Model<any>): Promise<{
		apiKey?: string;
		headers?: Record<string, string>;
		env?: Record<string, string>;
	}> {
		if (this.agent.streamFn === streamSimple) {
			return this._getRequiredRequestAuth(model);
		}

		const result = await this._resolveRequestAuth(model);
		return result.ok ? { apiKey: result.apiKey, headers: result.headers, env: result.env } : {};
	}

	/**
	 * Install tool hooks once on the Agent instance.
	 *
	 * The callbacks read `this._extensionRunner` at execution time, so extension reload swaps in the
	 * new runner without reinstalling hooks. Extension-specific tool wrappers are still used to adapt
	 * registered tool execution to the extension context. Tool call and tool result interception now
	 * happens here instead of in wrappers.
	 */
	private _installAgentToolHooks(): void {
		this.agent.beforeToolCall = async (context) => await this._beforeToolCallHook(context);
		this.agent.afterToolCall = async (context) => await this._afterToolCallHook(context);
		this.agent.missingToolError = (toolCall: AgentToolCall) => this._directCallError(toolCall.name);
		this._installAgentForcedPromptProjection();
	}

	/**
	 * Restore the active tool loadout declared by the session transcript, if it declares one.
	 * All system messages on the branch are replayed, including those before a compaction (compaction
	 * snapshots are derived from them), so replaying gives the current loadout.
	 * @param modifiers `+name`/`-name` entries applied to the restored loadout.
	 */
	private _restoreToolsFromTranscript(modifiers: readonly string[] = []): void {
		this._pendingToolNames.clear();
		this._restoredToolNames.clear();
		const systemMessages = this.sessionManager
			.getBranch()
			.flatMap((entry) => (entry.type === "message" && entry.message.role === "system" ? [entry.message] : []));
		// No recorded loadout: keep the current tools.
		if (systemMessages.length === 0) return;
		// Tools the branch ever added or removed. Removed tools stay inactive.
		const mentioned = new Set(
			systemMessages
				.flatMap((message) => [...(message.toolsAdded ?? []), ...(message.toolsRemoved ?? [])])
				.map((tool) => tool.name),
		);
		// Extension tools the branch never mentioned were registered after it recorded its loadout, so
		// they are activated like newly registered tools. Built-in tools follow `defaultTools` instead.
		const newTools = [...this._toolRegistry.keys()].filter(
			(name) =>
				!mentioned.has(name) && !this._baseToolDefinitions.has(name) && this._isActivatedOnRegistration(name),
		);
		// The recorded loadout plus the new tools, with `--tools +name`/`-name` applied.
		const declared = getCurrentTools(systemMessages).map((tool) => tool.name);
		const names = applyToolModifiers([...declared, ...newTools], modifiers);
		// Recorded tools that are not registered yet, such as MCP tools of servers still connecting, are
		// activated when they register. Excluded tools never register, so they are not kept pending.
		this._pendingToolNames = new Set(names.filter((name) => this._isAllowedToolName(name)));
		this._restoredToolNames = new Set(applyToolModifiers(declared, modifiers));
		// Ignores names that are not registered.
		this.setActiveToolsByName(names);
	}

	/** Whether the session allowlist, denylist and active mode allow the tool name. */
	private _isAllowedToolName(name: string): boolean {
		if (this._allowedToolNames && !this._allowedToolNames.has(name)) return false;
		if (this._excludedToolNames?.has(name)) return false;
		if (this._modeAllowedToolNames && !this._modeAllowedToolNames.has(name)) return false;
		if (this._modeExcludedToolNames?.has(name)) return false;
		return true;
	}

	/**
	 * Apply a prompt and tool loadout for the next request. Sets the executable tools and returns a
	 * system message patching the prompt sections the model currently has (replayed from `messages`),
	 * or undefined when the prompt is unchanged. Tool changes are declared by the agent loop.
	 */
	private _preparePromptAndToolLoadout(
		options: NormalizedBuildSystemPromptOptions,
		messages: AgentMessage[],
	): SystemMessage | undefined {
		this._applyToolLoadout(options.selectedTools ?? this.getActiveToolNames());
		options.selectedTools = [...this._activeToolNames];
		// The tool list and rules must match the declarations the request carries.
		options.hiddenTools = [...this._hiddenDeclarations];
		const sections = diffSystemPromptSections(
			getCurrentSystemMessage(messages)?.sections ?? {},
			buildSystemPromptSections(options),
		);
		return sections ? { role: "system", content: "", sections, timestamp: Date.now() } : undefined;
	}

	/**
	 * Send a forced prompt (a `before_agent_start` override) as the provider's leading system prompt
	 * without recording it: the transcript keeps its sections, and the request is projected instead.
	 */
	private _installAgentForcedPromptProjection(): void {
		const previousTransformContext = this.agent.transformContext;
		this.agent.transformContext = async (messages, signal) => {
			const transformed = previousTransformContext ? await previousTransformContext(messages, signal) : messages;
			const forced = this._forcedSystemPrompt;
			if (forced === undefined) return transformed;
			const current = getCurrentSystemMessage(transformed);
			const head: SystemMessage = {
				role: "system",
				content: forced,
				...(current?.toolsAdded ? { toolsAdded: current.toolsAdded } : {}),
				timestamp: current?.timestamp ?? Date.now(),
			};
			return [head, ...transformed.filter((message) => message.role !== "system")];
		};
	}

	/**
	 * The error text of the model's call of `name`, a tool the turn does not have: the first answer of
	 * the active tools' `directCallError`, with the loadout as it is now. Undefined: the loop's
	 * `Tool <name> not found`.
	 */
	private _directCallError(name: string): string | undefined {
		// The registered tools: the agent's carry the descriptions `prepareLoadout` replaced.
		const tools = this.getActiveToolNames().flatMap((active) => this._toolRegistry.get(active) ?? []);
		let loadout: ToolLoadout | undefined;
		for (const tool of tools) {
			const entry = this._toolDefinitions.get(tool.name);
			if (!entry?.definition.directCallError) continue;
			loadout ??= this._toolLoadout(tools);
			try {
				const error = entry.definition.directCallError(name, loadout);
				if (error !== undefined) return error;
			} catch (error) {
				this._extensionRunner.emitError({
					extensionPath: entry.sourceInfo.path,
					event: "direct_call_error",
					error: error instanceof Error ? error.message : String(error),
					stack: error instanceof Error ? error.stack : undefined,
				});
			}
		}
		return undefined;
	}

	/**
	 * After-tool-call pipeline: conditional skills, PostToolUse shell hooks, image normalization,
	 * and extension `tool_result` handlers. `parentToolCallId` is set for calls another tool made
	 * through `ctx.executeTool()`.
	 */
	private async _afterToolCallHook(
		context: AfterToolCallContext,
		parentToolCallId?: string,
	): Promise<AfterToolCallResult | undefined> {
		const { toolCall, args, result, isError } = context;
		// easy-agent `paths` frontmatter: touch files that match a conditional
		// skill's patterns and it joins the visible skill listing, sticky for
		// the session.
		try {
			this._maybeActivateConditionalSkills(toolCall.name, args as Record<string, unknown> | undefined);
		} catch {
			// Activation must never break tool result handling.
		}
		// PostToolUse hooks: shell hooks may flag the result (isError + reason
		// fed back to the model) and/or append additional context to it.
		const hookContentSuffix: string[] = [];
		let hookIsError = isError;
		let hookReason: string | undefined;
		try {
			const hookOutcome = await this._runHooks("PostToolUse", toolCall.name, {
				tool_name: toolCall.name,
				tool_input: args as Record<string, unknown> | null,
				tool_response: result.content
					.map((c) => (typeof c === "string" || !("text" in c) ? "" : ((c as { text?: string }).text ?? "")))
					.join("\n")
					.trim()
					.slice(0, 4000),
			});
			if (hookOutcome.block) {
				hookIsError = true;
				hookReason = hookOutcome.reason ?? "Tool result blocked by hook";
				hookContentSuffix.push(`<tool-result-hook>${hookReason}</tool-result-hook>`);
			}
			if (hookOutcome.additionalContext.length > 0) {
				hookContentSuffix.push(...hookOutcome.additionalContext);
			}
		} catch {
			// Hooks must never turn a successful tool result into a crash.
		}

		const effectiveResult =
			hookContentSuffix.length > 0 || hookIsError !== isError
				? {
						...result,
						content: [...result.content, ...hookContentSuffix.map((text) => ({ type: "text" as const, text }))],
					}
				: result;

		// Normalize tool-result images (auto-resize) after all transformations,
		// so extension-injected images are handled too.
		const normalizedContent = await normalizeToolResultImages(effectiveResult.content, {
			autoResizeImages: this.settingsManager.getImageAutoResize(),
		});
		const normalizedResult = { ...effectiveResult, content: normalizedContent };

		const runner = this._extensionRunner;
		if (!runner.hasHandlers("tool_result")) {
			if (normalizedResult === result && hookIsError === isError) {
				return undefined;
			}
			return {
				content: normalizedResult.content,
				details: normalizedResult.details,
				...(normalizedResult.structuredContent === undefined
					? {}
					: { structuredContent: normalizedResult.structuredContent }),
				usage: normalizedResult.usage,
				isError: hookIsError,
			};
		}

		try {
			const hookResult = await runner.emitToolResult({
				type: "tool_result",
				toolName: toolCall.name,
				toolCallId: toolCall.id,
				...(parentToolCallId ? { parentToolCallId } : {}),
				input: args as Record<string, unknown>,
				content: normalizedResult.content,
				details: normalizedResult.details,
				...(normalizedResult.structuredContent === undefined
					? {}
					: { structuredContent: normalizedResult.structuredContent }),
				isError: hookIsError,
				usage: normalizedResult.usage,
			});

			if (!hookResult) {
				return normalizedResult === result && hookIsError === isError
					? undefined
					: {
							content: normalizedResult.content,
							details: normalizedResult.details,
							...(normalizedResult.structuredContent === undefined
								? {}
								: { structuredContent: normalizedResult.structuredContent }),
							usage: normalizedResult.usage,
							isError: hookIsError,
						};
			}

			// Extensions may replace or inject images; normalize again on their output.
			const finalContent = await normalizeToolResultImages(hookResult.content ?? [], {
				autoResizeImages: this.settingsManager.getImageAutoResize(),
			});
			// A hook that replaces the content without supplying structured content may leave a value
			// that no longer matches it; keep the original structured content only when content was kept.
			const structuredContent =
				hookResult.structuredContent ?? (hookResult.content ? undefined : normalizedResult.structuredContent);
			return {
				content: finalContent,
				details: hookResult.details,
				...(structuredContent === undefined ? {} : { structuredContent }),
				usage: hookResult.usage ?? normalizedResult.usage,
				isError: hookResult.isError ?? hookIsError,
			};
		} catch (err) {
			// A throwing tool_result handler must not turn a successful tool
			// result into an error: the engine contract is that afterToolCall
			// must not throw. Log the failure and preserve the original result.
			runner.emitError({
				extensionPath: `tool_result:${toolCall.name}`,
				event: "tool_result",
				error: err instanceof Error ? err.message : String(err),
			});
			return undefined;
		}
	}

	/**
	 * Shared before-tool-call pipeline for the main agent and sub-agents:
	 * PreToolUse hooks → permission resolution (with optional per-sub-agent
	 * mode override from agent frontmatter) → file-history tracking →
	 * extension tool_call handlers.
	 */
	private async _beforeToolCallHook(
		context: BeforeToolCallContext,
		permissionModeOverride?: PermissionMode,
		parentToolCallId?: string,
	): Promise<BeforeToolCallResult | undefined> {
		const { toolCall, args } = context;
		// PreToolUse hooks: shell hooks from settings.json may deny, force a
		// user prompt, or auto-approve the call before policy resolution runs.
		const hookOutcome = await this._runHooks("PreToolUse", toolCall.name, {
			tool_name: toolCall.name,
			tool_input: args as Record<string, unknown> | null,
		});
		if (hookOutcome.block) {
			return { block: true, reason: hookOutcome.reason ?? "Blocked by hook" };
		}

		const permission = hookOutcome.approve
			? ({ decision: "approve" } as const)
			: await this._resolvePermissionDecisionWithClassifier(
					toolCall.name,
					args as Record<string, unknown> | undefined,
					permissionModeOverride,
				);
		if (permission.decision === "deny") {
			return { block: true, reason: permission.reason };
		}
		if (permission.decision === "prompt" || hookOutcome.ask) {
			const promptReason = hookOutcome.reason ?? (permission.decision === "prompt" ? permission.reason : undefined);
			// Mark the tool card as waiting for approval while the user decides.
			this._emit({ type: "tool_permission_update", toolCallId: toolCall.id, waiting: true });
			let approved: boolean;
			try {
				approved = await this._maybePromptForPermission(
					toolCall.name,
					promptReason,
					args as Record<string, unknown> | undefined,
				);
			} finally {
				this._emit({ type: "tool_permission_update", toolCallId: toolCall.id, waiting: false });
			}
			if (!approved) {
				return {
					block: true,
					reason: promptReason ?? `Permission denied for "${toolCall.name}"`,
				};
			}
		}

		// File-history: back up the pre-edit content of any file Edit/Write is
		// about to change, so `/rewind` can restore it. Runs before the tool
		// mutates disk; best-effort and idempotent per turn. Relative paths
		// resolve against the main session cwd (sub-agent worktree edits land
		// outside it and are naturally skipped on rewind).
		if (toolCall.name === "edit" || toolCall.name === "write") {
			const rawArgs = args as Record<string, unknown> | null;
			const fp =
				rawArgs &&
				(typeof rawArgs.path === "string"
					? rawArgs.path
					: typeof rawArgs.file_path === "string"
						? rawArgs.file_path
						: null);
			if (fp) {
				try {
					const absPath = isAbsolute(fp) ? fp : join(this._cwd, fp);
					void this._fileHistory.trackEdit(absPath);
				} catch {
					// best-effort: never block a tool call on file history
				}
			}
		}

		const runner = this._extensionRunner;
		if (!runner.hasHandlers("tool_call")) {
			return undefined;
		}

		try {
			return await runner.emitToolCall({
				type: "tool_call",
				toolName: toolCall.name,
				toolCallId: toolCall.id,
				...(parentToolCallId ? { parentToolCallId } : {}),
				input: args as Record<string, unknown>,
			});
		} catch (err) {
			if (err instanceof Error) {
				throw err;
			}
			throw new Error(`Extension failed, blocking execution: ${String(err)}`);
		}
	}

	/**
	 * Map an agent definition's frontmatter permissionMode onto this session's
	 * permission modes. "default" inherits the session mode (shared beforeToolCall,
	 * current behavior); "plan" enforces read-only; "auto" applies policy rules
	 * and the classifier through the normal auto path.
	 */
	private _subAgentPermissionModeOverride(mode: AgentPermissionMode): PermissionMode | undefined {
		if (mode === "plan") return "read-only";
		if (mode === "auto") return "auto";
		return undefined;
	}

	/**
	 * beforeToolCall for sub-agents whose definition sets a permissionMode: runs
	 * the same hook pipeline as the parent but resolves permissions under the
	 * definition's mode instead of the session's.
	 */
	_createSubAgentBeforeToolCall(
		mode: AgentPermissionMode,
	): ((context: BeforeToolCallContext) => Promise<BeforeToolCallResult | undefined>) | undefined {
		const override = this._subAgentPermissionModeOverride(mode);
		if (!override) return undefined;
		return async (context) => await this._beforeToolCallHook(context, override);
	}

	/**
	 * Run a call that the tool call `parentToolCallId` made through `ctx.executeTool()`. It goes
	 * through the agent's tool pipeline with the session's hooks, against the callable tools.
	 */
	private async _executeNestedToolCall(
		parentToolCallId: string,
		name: string,
		args: unknown,
		options: ExecuteToolOptions,
	): Promise<AgentToolCallOutcome> {
		this._nestedToolCalls ??= new NestedToolCallRunner({
			getTools: () => this._getCallableTools(),
			isSequential: () => this.agent.toolExecution === "sequential",
			runToolCall: (toolCall, parentId, signal, onUpdate) => {
				const assistantMessage = this._findLastAssistantMessage();
				if (!assistantMessage) {
					return Promise.resolve({
						toolCall,
						result: { content: [{ type: "text", text: "No assistant message issued this call" }], details: {} },
						isError: true,
					});
				}
				return runToolCall(toolCall, {
					tools: this._getCallableTools(),
					assistantMessage,
					context: {
						systemPrompt: this.agent.state.systemPrompt,
						messages: this.agent.state.messages,
						tools: this.agent.state.tools,
					},
					beforeToolCall: (hookContext) => this._beforeToolCallHook(hookContext, undefined, parentId),
					afterToolCall: (hookContext) => this._afterToolCallHook(hookContext, parentId),
					signal,
					onUpdate,
				});
			},
			emit: async (event) => {
				await this._extensionRunner.emit(event as never);
				this._emit(event as never);
			},
		});
		return this._nestedToolCalls.execute(parentToolCallId, name, args, options);
	}

	private async _compactBeforeNextAssistantResponse(context: AgentContext): Promise<AgentContext> {
		const model = this.model;
		const settings = this.settingsManager.getCompactionSettings();

		if (
			!model ||
			model.contextWindow <= 0 ||
			!shouldCompact(estimateContextTokens(context.messages).tokens, model.contextWindow, settings)
		) {
			return context;
		}

		await this._runAutoCompaction("threshold", false);
		return {
			...context,
			messages: this.agent.state.messages.slice(),
		};
	}

	private _installAgentNextTurnRefresh(): void {
		const previousPrepareNextTurnWithContext =
			this.agent.prepareNextTurnWithContext ??
			(this.agent.prepareNextTurn
				? async (_turn: PrepareNextTurnContext, signal?: AbortSignal) => await this.agent.prepareNextTurn?.(signal)
				: undefined);
		this.agent.prepareNextTurnWithContext = async (turn, signal) => {
			const context = await this._compactBeforeNextAssistantResponse(turn.context);
			const previousSnapshot = await previousPrepareNextTurnWithContext?.({ ...turn, context }, signal);
			const nextContext = previousSnapshot?.context ?? context;
			const runOptions = this._runSystemPromptOptions ?? this._baseSystemPromptOptions;
			const options = normalizeBuildSystemPromptOptions({
				...runOptions,
				selectedTools: this.getActiveToolNames(),
				toolSnippets: { ...this._baseSystemPromptOptions.toolSnippets, ...runOptions.toolSnippets },
			});
			const updateMessage = this._preparePromptAndToolLoadout(options, nextContext.messages);
			// Keep session.systemPrompt and ctx.getSystemPrompt() in step with what the provider sees.
			this._runSystemPromptOptions = options;

			return {
				...previousSnapshot,
				context: {
					...nextContext,
					systemPrompt: this._systemPromptOverride ?? this._baseSystemPrompt,
					tools: this.agent.state.tools.slice(),
				},
				messages: updateMessage
					? [...(previousSnapshot?.messages ?? []), updateMessage]
					: previousSnapshot?.messages,
				model: this.agent.state.model,
				thinkingLevel: this.agent.state.thinkingLevel,
			};
		};
	}

	// =========================================================================
	// Event Subscription
	// =========================================================================

	/** Emit an event to all listeners */
	private _emit(event: AgentSessionEvent): void {
		for (const l of this._eventListeners) {
			l(event);
		}
	}

	/** Re-emit the stored session_start event to all listeners. Called after a
	 *  session replacement once listeners have been re-attached. An explicit
	 *  event replaces the stored one first — used by runtime re-attachment,
	 *  where the live runtime's original startup event must not be replayed
	 *  (clients key on reason/previousSessionFile to refetch). */
	emitSessionStartEvent(event?: SessionStartEvent): void {
		if (event) {
			this._sessionStartEvent = event;
		}
		this._emit(this._sessionStartEvent);
		// Fire-only: SessionStart hooks cannot block or inject context in the
		// CLI's startup model, but failures are surfaced via the runner.
		void this._runHooks("SessionStart", undefined, { source: this._sessionStartEvent.reason }).catch(() => {});
	}

	private _emitQueueUpdate(): void {
		this._emit({
			type: "queue_update",
			steering: [...this._steeringMessages],
			followUp: [...this._followUpMessages],
		});
	}

	// Track last assistant message for auto-compaction check
	private _lastAssistantMessage: AssistantMessage | undefined = undefined;

	/** Internal handler for agent events - shared by subscribe and reconnect */
	private _handleAgentEvent = async (event: AgentEvent): Promise<void> => {
		// Record the calls a tool made through ctx.executeTool() and their usage on its result message.
		if (this._nestedToolCalls) {
			if (event.type === "message_start" && event.message.role === "toolResult") {
				const message = event.message;
				const summary = this._nestedToolCalls.takeRecord(message.toolCallId);
				if (summary?.calls) message.nestedCalls = summary.calls;
				if (summary?.usage) {
					message.usage = message.usage ? combineUsage(message.usage, summary.usage) : summary.usage;
				}
			} else if (event.type === "agent_end") {
				this._nestedToolCalls.clear();
			}
		}
		// When a user message starts, check if it's from either queue and remove it BEFORE emitting
		// This ensures the UI sees the updated queue state
		if (event.type === "message_start" && event.message.role === "user") {
			this._overflowRecoveryAttempted = false;
			// Snapshot the filesystem at the start of this user turn so `/rewind`
			// can restore tracked files to their pre-turn state.
			void this._fileHistory.makeSnapshot(String(event.message.timestamp));
			const messageText = this._getUserMessageText(event.message);
			if (messageText) {
				// Check steering queue first
				const steeringIndex = this._steeringMessages.indexOf(messageText);
				if (steeringIndex !== -1) {
					this._steeringMessages.splice(steeringIndex, 1);
					this._emitQueueUpdate();
				} else {
					// Check follow-up queue
					const followUpIndex = this._followUpMessages.indexOf(messageText);
					if (followUpIndex !== -1) {
						this._followUpMessages.splice(followUpIndex, 1);
						this._emitQueueUpdate();
					}
				}
			}
		}

		// Emit to extensions first
		await this._emitExtensionEvent(event);

		// Notify all listeners
		const agentEndWillRetry = event.type === "agent_end" ? this._willRetryAfterAgentEnd(event) : false;
		this._emit(event.type === "agent_end" ? { ...event, willRetry: agentEndWillRetry } : event);
		if (event.type === "agent_end" && !agentEndWillRetry) {
			// A background sub-agent may have finished while this turn streamed;
			// its notification is still queued. Wake once the run goes idle.
			this._scheduleSubAgentWake();
		}

		// A turn ends after its assistant message and every tool result has been appended,
		// so this is the first point in the run where a context-only custom message can be
		// inserted without landing between a tool call and its result. Flushing after the
		// extension and listener dispatch above also picks up messages that turn_end
		// handlers queued.
		if (event.type === "turn_end") {
			this._flushPendingCustomMessages();
		}

		// Handle session persistence
		if (event.type === "message_end") {
			// Check if this is a custom message from extensions
			if (event.message.role === "custom") {
				// Persist as CustomMessageEntry
				this.sessionManager.appendCustomMessageEntry(
					event.message.customType,
					event.message.content,
					event.message.display,
					event.message.details,
				);
			} else if (
				event.message.role === "system" ||
				event.message.role === "user" ||
				event.message.role === "assistant" ||
				event.message.role === "toolResult"
			) {
				// Regular LLM message - persist as SessionMessageEntry (system messages carry the prompt
				// sections and tool declarations the transcript replays)
				this.sessionManager.appendMessage(event.message);
			}
			// Other message types (bashExecution, compactionSummary, branchSummary) are persisted elsewhere
			this._emitTreeChanged();

			// Track assistant message for auto-compaction (checked on agent_end)
			if (event.message.role === "assistant") {
				this._lastAssistantMessage = event.message;

				const assistantMsg = event.message as AssistantMessage;
				if (assistantMsg.stopReason !== "error" && assistantMsg.stopReason !== "length") {
					this._overflowRecoveryAttempted = false;
				}

				// Reset retry counter immediately on successful assistant response
				// This prevents accumulation across multiple LLM calls within a turn
				if (assistantMsg.stopReason !== "error" && this._retryAttempt > 0) {
					this._emit({
						type: "auto_retry_end",
						success: true,
						attempt: this._retryAttempt,
					});
					this._retryAttempt = 0;
					this._consecutiveOverloadRetries = 0;
				}
			}
		}
	};

	/** Notify clients that the persisted tree gained an entry. Slim payload; the
	 *  RPC stream turns it into a `tree_delta`. */
	private _emitTreeChanged(): void {
		const leafId = this.sessionManager.getLeafId();
		if (!leafId) return;
		const entry = this.sessionManager.getEntry(leafId);
		if (!entry) return;
		this._emit({
			type: "session_tree_changed",
			entry: {
				id: entry.id,
				parentId: entry.parentId,
				type: entry.type,
				messageRole: entry.type === "message" ? entry.message.role : undefined,
				timestamp: entry.timestamp,
			},
			leafId,
			version: this.sessionManager.getEntryCount(),
		});
	}

	private _willRetryAfterAgentEnd(event: Extract<AgentEvent, { type: "agent_end" }>): boolean {
		const settings = this.settingsManager.getRetrySettings();
		if (!settings.enabled || this._retryAttempt >= settings.maxRetries) {
			return false;
		}

		for (let i = event.messages.length - 1; i >= 0; i--) {
			const message = event.messages[i];
			if (message.role === "assistant") {
				return this._isRetryableError(message as AssistantMessage);
			}
		}
		return false;
	}

	/** Extract text content from a message */
	private _getUserMessageText(message: Message): string {
		if (message.role !== "user") return "";
		const content = message.content;
		if (typeof content === "string") return content;
		const textBlocks = content.filter((c) => c.type === "text");
		return textBlocks.map((c) => (c as TextContent).text).join("");
	}

	/** Whether the user message implies they want the agent to take action. */
	private _findLastAssistantMessage(): AssistantMessage | undefined {
		const messages = this.agent.state.messages;
		for (let i = messages.length - 1; i >= 0; i--) {
			const msg = messages[i];
			if (msg.role === "assistant") {
				return msg as AssistantMessage;
			}
		}
		return undefined;
	}

	private _replaceMessageInPlace(target: AgentMessage, replacement: AgentMessage): void {
		// Agent-core stores the finalized message object in its state before emitting message_end.
		// SessionManager persistence happens later in _handleAgentEvent() with event.message.
		// Mutating this object in place keeps agent state, later turn/agent events, listeners,
		// and the eventual SessionManager.appendMessage(event.message) persistence in sync.
		if (target === replacement) {
			return;
		}

		const targetRecord = target as unknown as Record<string, unknown>;
		for (const key of Object.keys(targetRecord)) {
			delete targetRecord[key];
		}
		Object.assign(targetRecord, replacement);
	}

	/** Emit extension events based on agent events */
	private async _emitExtensionEvent(event: AgentEvent): Promise<void> {
		if (event.type === "agent_start") {
			this._turnIndex = 0;
			await this._extensionRunner.emit({ type: "agent_start" });
		} else if (event.type === "agent_end") {
			await this._extensionRunner.emit({ type: "agent_end", messages: event.messages });
		} else if (event.type === "turn_start") {
			const extensionEvent: TurnStartEvent = {
				type: "turn_start",
				turnIndex: this._turnIndex,
				timestamp: Date.now(),
			};
			await this._extensionRunner.emit(extensionEvent);
		} else if (event.type === "turn_end") {
			const extensionEvent: TurnEndEvent = {
				type: "turn_end",
				turnIndex: this._turnIndex,
				message: event.message,
				toolResults: event.toolResults,
			};
			await this._extensionRunner.emit(extensionEvent);
			// Stop hooks fire per completed assistant turn (informational: they
			// cannot force continuation in the CLI's turn model).
			void this._runHooks("Stop", undefined, {
				stop_reason: (event.message as { stopReason?: unknown }).stopReason,
				last_message: event.message,
			}).catch(() => {});
			this._turnIndex++;
		} else if (event.type === "message_start") {
			const extensionEvent: MessageStartEvent = {
				type: "message_start",
				message: event.message,
			};
			await this._extensionRunner.emit(extensionEvent);
		} else if (event.type === "message_update") {
			const extensionEvent: MessageUpdateEvent = {
				type: "message_update",
				message: event.message,
				assistantMessageEvent: event.assistantMessageEvent,
			};
			await this._extensionRunner.emit(extensionEvent);
		} else if (event.type === "message_end") {
			const extensionEvent: MessageEndEvent = {
				type: "message_end",
				message: event.message,
			};
			const replacement = await this._extensionRunner.emitMessageEnd(extensionEvent);
			if (replacement) {
				this._replaceMessageInPlace(event.message, replacement);
			}
		} else if (event.type === "tool_execution_start") {
			const extensionEvent: ToolExecutionStartEvent = {
				type: "tool_execution_start",
				toolCallId: event.toolCallId,
				toolName: event.toolName,
				args: event.args,
			};
			await this._extensionRunner.emit(extensionEvent);
		} else if (event.type === "tool_execution_update") {
			const extensionEvent: ToolExecutionUpdateEvent = {
				type: "tool_execution_update",
				toolCallId: event.toolCallId,
				toolName: event.toolName,
				args: event.args,
				partialResult: event.partialResult,
			};
			await this._extensionRunner.emit(extensionEvent);
		} else if (event.type === "tool_execution_end") {
			const extensionEvent: ToolExecutionEndEvent = {
				type: "tool_execution_end",
				toolCallId: event.toolCallId,
				toolName: event.toolName,
				result: event.result,
				isError: event.isError,
			};
			await this._extensionRunner.emit(extensionEvent);
		}
	}

	/**
	 * Subscribe to agent events.
	 * Session persistence is handled internally (saves messages on message_end).
	 * Multiple listeners can be added. Returns unsubscribe function for this listener.
	 */
	subscribe(listener: AgentSessionEventListener): () => void {
		this._eventListeners.push(listener);

		// Return unsubscribe function for this specific listener
		return () => {
			const index = this._eventListeners.indexOf(listener);
			if (index !== -1) {
				this._eventListeners.splice(index, 1);
			}
		};
	}

	/**
	 * Temporarily disconnect from agent events.
	 * User listeners are preserved and will receive events again after resubscribe().
	 * Used internally during operations that need to pause event processing.
	 */
	private _disconnectFromAgent(): void {
		if (this._unsubscribeAgent) {
			this._unsubscribeAgent();
			this._unsubscribeAgent = undefined;
		}
	}

	/**
	 * Reconnect to agent events after _disconnectFromAgent().
	 * Preserves all existing listeners.
	 */
	private _reconnectToAgent(): void {
		if (this._unsubscribeAgent) return; // Already connected
		this._unsubscribeAgent = this.agent.subscribe(this._handleAgentEvent);
	}

	/**
	 * Remove all listeners and disconnect from agent.
	 * Call this when completely done with the session.
	 */
	dispose(): void {
		try {
			this.abortRetry();
			this.abortCompaction();
			this.abortBranchSummary();
			this.abortBash();
			this.agent.abort();
		} catch {
			// Dispose must succeed even if an abort hook throws.
		}
		// Stop watching the process-wide background-process store: a disposed
		// session must not enqueue notifications or fire wake turns (the global
		// store outlives the session and would otherwise keep it subscribed).
		this._unsubscribeBackgroundProcesses?.();
		this._unsubscribeBackgroundProcesses = undefined;
		this._stopWakeLoop();
		// A disposed session must not leave nested agent loops running.
		for (const [id, handle] of this._subAgentHandles) {
			if (this._subAgents.get(id)?.status === "running") {
				handle.abort();
			}
		}
		this._subAgentHandles.clear();
		this._subAgents.clear();
		if (this._subAgentNotifyTimer) {
			clearTimeout(this._subAgentNotifyTimer);
			this._subAgentNotifyTimer = undefined;
		}

		this._extensionRunner.invalidate(
			"This extension ctx is stale after session replacement or reload. Do not use a captured extension or command ctx after ctx.newSession(), ctx.fork(), ctx.switchSession(), or ctx.reload(). For newSession, fork, and switchSession, move post-replacement work into withSession and use the ctx passed to withSession. For reload, do not use the old ctx after await ctx.reload().",
		);
		this._disconnectFromAgent();
		this._eventListeners = [];
		cleanupSessionResources(this.sessionId);
	}

	// =========================================================================
	// Read-only State Access
	// =========================================================================

	/** Full agent state */
	get state(): AgentState {
		return this.agent.state;
	}

	/** Current model (may be undefined if not yet selected) */
	get model(): Model<any> | undefined {
		return this.agent.state.model;
	}

	/** Current thinking level */
	get thinkingLevel(): ThinkingLevel {
		return this.agent.state.thinkingLevel;
	}

	/** Whether agent is currently streaming a response */
	get isStreaming(): boolean {
		return this.agent.state.isStreaming;
	}

	/** Current effective system prompt (includes any per-turn extension modifications) */
	/** Runtime surface for this session; defaults to the terminal CLI. */
	get surface(): AgentSurface {
		return this._surface ?? "cli";
	}

	get systemPrompt(): string {
		const options = this._runSystemPromptOptions ?? this._baseSystemPromptOptions;
		return buildSystemPrompt({
			...options,
			...(this._forcedSystemPrompt !== undefined ? { forceSystemPrompt: this._forcedSystemPrompt } : {}),
		});
	}

	/** Current working directory the session is rooted in. */
	get cwd(): string {
		return this._cwd;
	}

	/** Rebuild the base system prompt from the current resources, tools, and output style. */
	rebuildSystemPrompt(): void {
		this._baseSystemPrompt = this._rebuildSystemPrompt(this.getActiveToolNames());
	}

	/** Active agent mode name. */
	get agentModeName(): string {
		return this._modeName;
	}

	/** Active agent mode variables (e.g. the learn level). */
	get agentModeVariables(): Record<string, string> {
		const result: Record<string, string> = {};
		for (const [key, value] of Object.entries(this._modeVariables)) {
			if (typeof value === "string") result[key] = value;
		}
		return result;
	}

	/**
	 * Switch the active mode: rebuilds the tool registry against the mode's
	 * allowlist and refreshes the system prompt.
	 *
	 * @param persist write the choice to settings so new sessions inherit it
	 * @param recordInSession write a session_info entry so resuming this session
	 *        restores the mode (independent of the settings default)
	 */
	setAgentMode(
		name: string,
		variables?: Record<string, string>,
		options: { persist?: boolean; recordInSession?: boolean } = {},
	): boolean {
		if (!this._applyAgentModeState(name, variables ?? {})) return false;
		if (options.recordInSession) {
			this.sessionManager.appendSessionInfo(this.sessionManager.getSessionName() ?? "", {
				mode: this._modeName,
				variables: this.agentModeVariables,
			});
		}
		if (options.persist) this.settingsManager.setMode(this._modeName, this.agentModeVariables);
		this._refreshToolRegistry({});
		this.rebuildSystemPrompt();
		const event = { type: "agent_mode_changed", name: this._modeName, variables: this.agentModeVariables } as const;
		this._emit(event);
		void this._extensionRunner.emit(event);
		return true;
	}

	/** Resolve the mode into module state + cached tool restrictions. */
	private _applyAgentModeState(name: string, rawVariables: Record<string, string>): boolean {
		// Unknown names must not silently fall back: setAgentMode reports the
		// rejection to the caller and leaves the current tool set untouched.
		//
		// Normalize first. `variables` arrives from settings, a stored session entry or an RPC
		// body, so a missing or invented level reaches interpolation verbatim — which put the
		// literal `{{level}}` into the Learn prompt whenever no level was named.
		const variables = normalizeAgentModeVariables(rawVariables) as AgentModeVariables & Record<string, string>;
		if (!setActiveAgentModeName(name, variables)) return false;
		const mode = getActiveAgentMode();
		const { allow, deny } = resolveModeToolRestrictions(mode);

		// Remember what was active before a mode narrowed the set, and only on that way in —
		// otherwise leaving a mode would restore the mode itself. The saved set is consumed by
		// the registry rebuild that follows, not cleared here: clearing it at this point wiped it
		// before anything could read it, so switching back fell through to "newly discovered".
		if (allow !== undefined && this._modeAllowedToolNames === undefined) {
			this._toolsBeforeMode = this.getActiveToolNames();
		}

		this._modeName = mode.name;
		this._modeVariables = { ...variables };
		this._modeAllowedToolNames = allow;
		this._modeExcludedToolNames = deny;
		return true;
	}

	/** Current retry attempt (0 if not retrying) */
	get retryAttempt(): number {
		return this._retryAttempt;
	}

	/**
	 * Get the names of currently active tools.
	 * Returns the names of tools currently set on the agent.
	 */
	getActiveToolNames(): string[] {
		return this._activeToolNames;
	}

	/**
	 * Get all configured tools with name, description, parameter and output schemas, prompt guidelines, exposure,
	 * namespace, and source metadata.
	 */
	getAllTools(): ToolInfo[] {
		return Array.from(this._toolDefinitions.values()).map(({ definition, sourceInfo }) => ({
			name: definition.name,
			description: definition.description,
			parameters: definition.parameters,
			outputSchema: definition.outputSchema,
			promptGuidelines: definition.promptGuidelines,
			exposure: this._getToolExposure(definition.name),
			...(definition.namespace ? { namespace: definition.namespace } : {}),
			...(definition.annotations ? { annotations: { ...definition.annotations } } : {}),
			...(definition.reachesTools ? { reachesTools: definition.reachesTools } : {}),
			sourceInfo,
		}));
	}

	/** Get the names of the tools that tools can call through `ctx.executeTool()`. */
	getCallableToolNames(): string[] {
		return this._getCallableTools().map((tool) => tool.name);
	}

	private _getToolExposure(name: string): ToolExposure {
		return this._toolDefinitions.get(name)?.definition.exposure ?? "direct";
	}

	/**
	 * Tools callable through `ctx.executeTool()`: the active `direct` tools and every registered
	 * `codemode` or `deferred` tool.
	 */
	private _getCallableTools(active: ReadonlySet<string> = new Set(this.getActiveToolNames())): AgentTool[] {
		return [...this._toolRegistry.values()].filter((tool) => {
			const exposure = this._getToolExposure(tool.name);
			return exposure === "codemode" || exposure === "deferred" || (exposure === "direct" && active.has(tool.name));
		});
	}

	/** The session's tools as `prepareLoadout` and `directCallError` see them, with `declared` the active tools. */
	private _toolLoadout(declared: AgentTool[]): ToolLoadout {
		return {
			declared,
			callable: this._getCallableTools(new Set(declared.map((tool) => tool.name))),
			registered: [...this._toolRegistry.values()],
			getExposure: (name) => this._getToolExposure(name),
			getNamespace: (name) => this._toolDefinitions.get(name)?.definition.namespace,
			getPromptGuidelines: (name) => this._toolPromptGuidelines.get(name) ?? [],
		};
	}

	/**
	 * Set the agent's tools for the given active tool names and return them. The active tools are
	 * the registered, non-hidden ones; they are declared to the model. Active tools with a
	 * `prepareLoadout` hook can change the declared descriptions and hide declarations from requests.
	 * Tools that stay active keep their current order and newly active ones are appended.
	 */
	private _applyToolLoadout(toolNames: string[]): AgentTool[] {
		const requested = new Set(toolNames);
		const kept = this._activeToolNames.filter((name) => requested.has(name));
		const tools = [...new Set([...kept, ...requested])].flatMap((name) => {
			const tool = this._toolRegistry.get(name);
			return tool && this._getToolExposure(name) !== "hidden" ? [tool] : [];
		});
		this._activeToolNames = tools.map((tool) => tool.name);
		const hooks = tools.flatMap((tool) => {
			const entry = this._toolDefinitions.get(tool.name);
			return entry?.definition.prepareLoadout ? [entry] : [];
		});
		const hidden = new Set<string>();
		let declared = tools;
		if (hooks.length > 0) {
			const loadout = this._toolLoadout(tools);
			const descriptions = new Map<string, string>();
			for (const { definition, sourceInfo } of hooks) {
				try {
					const changes = definition.prepareLoadout?.(loadout);
					for (const [name, description] of Object.entries(changes?.descriptions ?? {})) {
						descriptions.set(name, description);
					}
					for (const name of changes?.hiddenDeclarations ?? []) hidden.add(name);
				} catch (error) {
					this._extensionRunner.emitError({
						extensionPath: sourceInfo.path,
						event: "prepare_loadout",
						error: error instanceof Error ? error.message : String(error),
						stack: error instanceof Error ? error.stack : undefined,
					});
				}
			}
			declared = tools.map((tool) => {
				const description = descriptions.get(tool.name);
				return description === undefined ? tool : { ...tool, description };
			});
		}
		this._hiddenDeclarations = hidden;
		// Hidden declarations stay active and callable, but requests leave them out.
		const visible = declared.filter((tool) => !hidden.has(tool.name));
		this.agent.state.tools = visible;
		return visible;
	}

	getToolDefinition(name: string): ToolDefinition | undefined {
		return this._toolDefinitions.get(name)?.definition;
	}

	/**
	 * Attach the host-owned CronService to this session's schedule_task tool.
	 * Hosts call this after creating the service; runtimes carry it across
	 * session switches so the tool remains available.
	 */
	setScheduleService(service?: CronToolService): void {
		this._scheduleService = service;
	}

	/**
	 * Set active tools by name.
	 * Only tools in the registry can be enabled. Unknown tool names are ignored.
	 * Also rebuilds the system prompt to reflect the new tool set.
	 * Changes take effect on the next agent turn.
	 */
	setActiveToolsByName(toolNames: string[]): void {
		const previous = new Set(this.getActiveToolNames());
		const validToolNames = toolNames.filter((name) => this._toolRegistry.has(name));
		this._applyToolLoadout(validToolNames);
		const active = new Set(this.getActiveToolNames());
		// Deactivating a tool of the restored loadout means the user changed the loadout: pending
		// registrations from that restore are no longer wanted. Active tools leave the pending set.
		if ([...previous].some((name) => !active.has(name) && this._restoredToolNames.has(name))) {
			this._pendingToolNames.clear();
		}
		for (const name of active) this._pendingToolNames.delete(name);

		// Rebuild base system prompt with new tool set (hidden declarations stay listed to build the prompt
		// options; `buildSystemPrompt` leaves them out of the prompt text).
		this._baseSystemPrompt = this._rebuildSystemPrompt([...this._activeToolNames]);
	}

	/** Whether compaction or branch summarization is currently running */
	get isCompacting(): boolean {
		return (
			this._autoCompactionAbortController !== undefined ||
			this._compactionAbortController !== undefined ||
			this._branchSummaryAbortController !== undefined
		);
	}

	/** All messages including custom types like BashExecutionMessage */
	get messages(): AgentMessage[] {
		return this.agent.state.messages;
	}

	/** Current steering mode */
	get steeringMode(): "all" | "one-at-a-time" {
		return this.agent.steeringMode;
	}

	/** Current follow-up mode */
	get followUpMode(): "all" | "one-at-a-time" {
		return this.agent.followUpMode;
	}

	/** Current session file path, or undefined if sessions are disabled */
	get sessionFile(): string | undefined {
		return this.sessionManager.getSessionFile();
	}

	/** Current session ID */
	get sessionId(): string {
		return this.sessionManager.getSessionId();
	}

	/** Turn-bound file-history checkpoints backing `/rewind`. */
	get fileHistory(): FileHistory {
		return this._fileHistory;
	}

	/** Current session display name, if set */
	get sessionName(): string | undefined {
		return this.sessionManager.getSessionName();
	}

	/** Scoped models for cycling (from --models flag) */
	get scopedModels(): ReadonlyArray<{ model: Model<any>; thinkingLevel?: ThinkingLevel }> {
		return this._scopedModels;
	}

	/** Update scoped models for cycling */
	setScopedModels(scopedModels: Array<{ model: Model<any>; thinkingLevel?: ThinkingLevel }>): void {
		this._scopedModels = scopedModels;
	}

	/** File-based prompt templates */
	get promptTemplates(): ReadonlyArray<PromptTemplate> {
		return this._resourceLoader.getPrompts().prompts;
	}

	private _normalizePromptSnippet(text: string | undefined): string | undefined {
		if (!text) return undefined;
		const oneLine = text
			.replace(/[\r\n]+/g, " ")
			.replace(/\s+/g, " ")
			.trim();
		return oneLine.length > 0 ? oneLine : undefined;
	}

	private _normalizePromptGuidelines(guidelines: string[] | undefined): string[] {
		if (!guidelines || guidelines.length === 0) {
			return [];
		}

		const unique = new Set<string>();
		for (const guideline of guidelines) {
			const normalized = guideline.trim();
			if (normalized.length > 0) {
				unique.add(normalized);
			}
		}
		return Array.from(unique);
	}

	/** Skill shortlist chosen for this session's request; null until triage runs. */
	private _skillsTriage: Skill[] | null = null;
	/** Explains the shortlist to the model (and how to search the rest). */
	private _skillsTriageNote: string | null = null;
	/** Set once triage has run (or been skipped), so it never repeats. */
	private _skillsTriageDone = false;
	/** Same, for the MCP server selection. */
	private _mcpTriageDone = false;
	/** Per-agent verdict cache: the same agent keeps the same prompt prefix. */
	private _triageCache: TriageCache | null = null;
	/** Verdict this session reused, if any. */
	private _triageVerdict: TriageVerdict | null = null;
	/** True when the cached verdict covered this request. */
	private _triageReused = false;

	/** Bound on waiting for the selected MCP servers to settle before freezing. */
	private static readonly MCP_SETTLE_TIMEOUT_MS = 2500;
	/** Longer bound for a server the model asked for explicitly. */
	private static readonly MCP_LOAD_TIMEOUT_MS = 8000;

	/**
	 * Attach one server's tools now, for `tool_search` and `/mcp reconnect`.
	 *
	 * The gate is frozen once the prompt is built, so this is the one deliberate
	 * way past it: releasing a server costs the next request a re-prefill, which
	 * is why the model asks rather than the harness guessing.
	 */
	private async _loadMcpServerTools(serverName: string): Promise<McpServerLoadOutcome | undefined> {
		const gate = this.resourceLoader.getMcpToolGate?.();
		if (!gate) return undefined;
		forceMcpServer(gate, serverName);
		// A deliberate load gets a longer window than the prompt build: the model
		// asked for this server, so waiting beats reporting an empty hand.
		await awaitMcpServersSettled(gate, [serverName], AgentSession.MCP_LOAD_TIMEOUT_MS);
		this.rebuildSystemPrompt();
		// A server above MAX_FIRST_CLASS_TOOLS registers one gateway stub and no
		// first-class tools, so counting `mcp__<server>__*` alone reported it as
		// unreachable while its gateway sat in the tool list.
		const names = [...this._toolRegistry.keys()];
		const prefix = firstClassToolPrefix(serverName);
		const gatewayTool = gatewayToolName(serverName);
		return {
			firstClass: names.filter((name) => name.startsWith(prefix)).length,
			...(names.includes(gatewayTool) ? { gatewayTool } : {}),
			timedOut: !gate.settled.has(serverName),
		};
	}

	/**
	 * Decide which MCP servers' tools this request gets, and freeze the tool list.
	 *
	 * Order matters for the prefix cache: triage selects, the selected servers are
	 * given a bounded window to finish discovering, and only then does the gate
	 * freeze. A tool that registers after the first prompt would land near the top
	 * of the prompt and invalidate every cached token below it, so late arrivals
	 * wait for `/mcp reconnect` instead.
	 */
	private async _maybeSelectMcp(requestText: string): Promise<void> {
		if (this._mcpTriageDone) return;
		this._mcpTriageDone = true;
		const gate = this._resourceLoader.getMcpToolGate?.();
		if (!gate) return;
		const triage = this.settingsManager.getTriageSettings();
		const enabled = gate.servers.filter((server) => !server.disabled);
		if (!triage.enabled || triage.mcp.mode === "off" || enabled.length === 0 || !requestText.trim()) {
			// Triage off means old behaviour exactly: every server registers as it
			// discovers, including late, so no freeze.
			selectAllMcpServers(gate);
			return;
		}

		let selectedNames: string[] | undefined;
		let cacheable = false;
		try {
			if (this._triageReused && this._triageVerdict?.mcpDecided) {
				selectedNames = this._triageVerdict.servers.filter((name) =>
					enabled.some((server) => server.name === name),
				);
				if (selectedNames.length > 0 && process.env.A_CODER_CLI_MCP_TRIAGE_DEBUG === "1") {
					console.error("[mcp-triage] reused", JSON.stringify({ selected: selectedNames }));
				}
			}
			// An empty server list is a real verdict ("this work needs no MCP"), so
			// only classify when nothing is cached at all.
			if (selectedNames === undefined) {
				const models = this._decisionModels();
				const model = await this._decisionGateModel();
				if (!model) {
					selectAllMcpServers(gate);
					return;
				}
				const result = await decideMcpTriage(
					{
						requestText,
						servers: gate.servers,
						// The chosen skills name the tools the task runs through, which is
						// what tells the classifier "comments" means a browser, not a scheduler.
						...(this._skillsTriage ? { skills: this._skillsTriage } : {}),
						minProbability: triage.mcp.minProbability,
						maxServers: triage.mcp.maxServers,
						alwaysInclude: triage.mcp.alwaysInclude,
						signal: AbortSignal.timeout(triage.timeoutMs),
					},
					models,
					model,
				);
				selectedNames = result.selected.map((server) => server.name);
				cacheable = result.source === "decision";
				if (process.env.A_CODER_CLI_MCP_TRIAGE_DEBUG === "1") {
					console.error(
						"[mcp-triage]",
						JSON.stringify({
							source: result.source,
							reason: result.reason,
							selected: selectedNames,
							tokensIn: result.tokensIn,
						}),
					);
				}
			}
		} catch (error) {
			if (process.env.A_CODER_CLI_MCP_TRIAGE_DEBUG === "1") {
				console.error("[mcp-triage] failed:", error instanceof Error ? error.message : String(error));
			}
			selectAllMcpServers(gate);
			return;
		}

		applyMcpSelection(gate, selectedNames);
		await awaitMcpServersSettled(gate, selectedNames, AgentSession.MCP_SETTLE_TIMEOUT_MS);
		freezeMcpGate(gate);
		if (cacheable) this._saveVerdict(selectedNames, true, requestText);
	}

	/** The per-agent verdict cache, created on first use. */
	private _triageCacheFor(): TriageCache {
		this._triageCache ??= new TriageCache(join(getAgentDir(), "triage-cache.json"));
		return this._triageCache;
	}

	/** Same agent, same workspace, same model = same key. */
	private _triageCacheKey(): string {
		const model = this.model ? `${this.model.provider}/${this.model.id}` : "none";
		return [process.env.PAPERCLIP_AGENT_ID ?? process.env.A_CODER_AGENT_ID ?? "cli", this._cwd, model].join("\u0000");
	}

	/**
	 * Persist the verdict so the next wake of this agent advertises the same
	 * skills and servers. The skills half is saved as soon as skills are chosen,
	 * with `mcpDecided: false` until the MCP layer has actually classified, so a
	 * session with no MCP triage still keeps a stable skill prefix.
	 */
	private _saveVerdict(servers: string[], mcpDecided: boolean, requestText: string): void {
		const triage = this.settingsManager.getTriageSettings();
		if (!triage.cache) return;
		const verdict: TriageVerdict = {
			skills: this._skillsTriage?.map((skill) => skill.name) ?? [],
			servers,
			mcpDecided,
			keywords: verdictKeywords(requestText),
			updatedAt: Date.now(),
		};
		this._triageVerdict = verdict;
		this._triageCacheFor().write(this._triageCacheKey(), verdict);
	}

	/**
	 * Choose the skills for this session's first request. Reuses this agent's
	 * cached verdict when the request still points at work it covers, otherwise
	 * runs the decision model (or ranking) and refreshes the verdict.
	 */
	private async _maybeSelectSkills(requestText: string): Promise<void> {
		if (this._skillsTriageDone) return;
		this._skillsTriageDone = true;
		const triage = this.settingsManager.getTriageSettings();
		if (!triage.enabled || triage.skills.mode === "off") return;
		if (!requestText.trim()) return;
		const candidates = this._filterVisibleSkills(this._resourceLoader.getSkills().skills);
		if (candidates.length <= triage.skills.inject) return;

		// B: keep the prefix stable for this agent unless the request moved on.
		const gate = this._resourceLoader.getMcpToolGate?.();
		const serverDocs = (gate?.servers ?? [])
			.filter((server) => !server.disabled)
			.map((server) => ({ name: server.name, description: server.description ?? "" }));
		const cached = triage.cache ? this._triageCacheFor().read(this._triageCacheKey()) : undefined;
		if (
			shouldReuseVerdict(cached, {
				requestText,
				skillNames: candidates.map((skill) => skill.name),
				serverDocs,
				ttlMs: triage.cacheTtlMs,
			})
		) {
			const byName = new Map(candidates.map((skill) => [skill.name, skill]));
			const injected = (cached?.skills ?? []).map((name) => byName.get(name)).filter((skill) => skill !== undefined);
			if (injected.length > 0) {
				this._triageVerdict = cached ?? null;
				this._triageReused = true;
				if (process.env.A_CODER_CLI_TRIAGE_DEBUG === "1") {
					console.error("[skills-triage] reused", JSON.stringify({ skills: cached?.skills ?? [] }));
				}
				this._applySkillsShortlist(injected, candidates.length);
				return;
			}
		}

		let result = rankSkillSelection(candidates, requestText, triage.skills.inject);
		if (triage.skills.mode === "decision") {
			try {
				const models = this._decisionModels();
				const model = await this._decisionGateModel();
				if (model) {
					result = await decideSkillTriage(
						{
							requestText,
							skills: candidates,
							inject: triage.skills.inject,
							minConfidence: triage.skills.minConfidence,
							shortlistLimit: triage.skills.shortlistLimit,
							signal: AbortSignal.timeout(triage.timeoutMs),
						},
						models,
						model,
					);
				}
			} catch {
				// Ranking already produced a selection; a decision-model failure is not fatal.
			}
		}

		if (result.inject.length === 0) return;
		this._applySkillsShortlist(result.inject, candidates.length);
		// Save the skills half now. MCP triage runs afterwards and rewrites the
		// verdict with the server half; if it is off, absent or fails, the skill
		// prefix stays stable anyway.
		this._saveVerdict([], false, requestText);
	}

	/** Inject a skill shortlist and say in the prompt that it is one. */
	private _applySkillsShortlist(inject: Skill[], total: number): void {
		this._skillsTriage = inject;
		const shown = inject.map((skill) => skill.name).join(", ");
		this._skillsTriageNote = [
			`The available_skills list above is a shortlist chosen for this request: ${inject.length} of ${total} skills (${shown}).`,
			"Call skill_search with a description of the task whenever a needed skill may not be listed, then load it with the skill tool.",
		].join("\n");
		this.rebuildSystemPrompt();
	}

	/**
	 * easy-agent `paths` frontmatter: conditional skills are excluded from the
	 * model-visible skill listing until one of their path patterns matches a
	 * file touched this session. Sticky: activation persists for the session.
	 */
	private _filterVisibleSkills(skills: Skill[]): Skill[] {
		if (this._conditionalSkillsActive.size === 0) {
			return skills.filter((skill) => !skill.paths?.length);
		}
		return skills.filter((skill) => !skill.paths?.length || this._conditionalSkillsActive.has(skill.name));
	}

	/**
	 * Tools whose path arguments drive conditional-skill activation (easy-agent
	 * watched Read/Write/Edit/Glob; pi's find is the Glob analog).
	 */
	private static readonly CONDITIONAL_SKILL_TRIGGER_TOOLS = new Set(["read", "write", "edit", "find"]);

	/**
	 * afterToolCall hook: activate conditional skills whose `paths` patterns
	 * match files touched by read/write/edit/find calls, then refresh the
	 * system prompt so newly activated skills reach the model next request.
	 */
	private _maybeActivateConditionalSkills(toolName: string, args: Record<string, unknown> | undefined): void {
		if (!AgentSession.CONDITIONAL_SKILL_TRIGGER_TOOLS.has(toolName)) return;
		const skills = this._resourceLoader.getSkills().skills;
		if (!skills.some((s) => s.paths?.length && !this._conditionalSkillsActive.has(s.name))) return;
		const record = (args ?? {}) as Record<string, unknown>;
		const pathArg =
			typeof record.path === "string"
				? record.path
				: typeof record.file_path === "string"
					? record.file_path
					: undefined;
		if (!pathArg) return;
		this._activateConditionalSkillsForPaths([pathArg]);
	}

	/**
	 * Match touched paths against conditional skills' gitignore-style patterns
	 * and activate matches. Returns the newly activated skill names.
	 */
	_activateConditionalSkillsForPaths(filePaths: string[]): string[] {
		if (filePaths.length === 0) return [];
		const relativePaths: string[] = [];
		for (const filePath of filePaths) {
			const absolute = isAbsolute(filePath) ? filePath : resolve(this._cwd, filePath);
			const rel = relative(this._cwd, absolute);
			if (!rel || rel.startsWith("..") || isAbsolute(rel)) continue;
			relativePaths.push(rel.split(sep).join("/"));
		}
		if (relativePaths.length === 0) return [];

		const activated: string[] = [];
		for (const skill of this._resourceLoader.getSkills().skills) {
			if (!skill.paths?.length || this._conditionalSkillsActive.has(skill.name)) continue;
			const matcher = ignore().add(skill.paths);
			// Directory-like hits (find/ls roots) match patterns that cover the directory.
			if (relativePaths.some((p) => matcher.ignores(p) || matcher.ignores(`${p}/`))) {
				this._conditionalSkillsActive.add(skill.name);
				activated.push(skill.name);
			}
		}
		if (activated.length > 0) {
			this._baseSystemPrompt = this._rebuildSystemPrompt(this.getActiveToolNames());
		}
		return activated;
	}

	private _rebuildSystemPrompt(toolNames: string[]): string {
		const validToolNames = toolNames.filter((name) => this._toolRegistry.has(name));
		const hiddenNames = new Set(this._hiddenDeclarations);
		const toolSnippets: Record<string, string> = {};
		const promptGuidelines: string[] = [];
		for (const name of validToolNames) {
			if (hiddenNames.has(name)) continue;
			const snippet = this._toolPromptSnippets.get(name);
			if (snippet) {
				toolSnippets[name] = snippet;
			}

			const toolGuidelines = this._toolPromptGuidelines.get(name);
			if (toolGuidelines) {
				promptGuidelines.push(...toolGuidelines);
			}
		}

		const loaderSystemPrompt = this._resourceLoader.getSystemPrompt();
		const loaderAppendSystemPrompt = this._resourceLoader.getAppendSystemPrompt();
		// Fold the active output style's prompt into the append block so a
		// `/output-style` switch takes effect on the next prompt rebuild.
		const stylePrompt = getOutputStylePrompt();
		// The active mode's overlay goes last so its rules win over the base prompt
		// and the (user-chosen) output style when the two disagree.
		const modePrompt = getAgentModePrompt(this._modeVariables);
		const appendParts = [
			...loaderAppendSystemPrompt,
			...(stylePrompt ? [stylePrompt] : []),
			...(modePrompt ? [modePrompt] : []),
			...(this._systemPromptAddendum ? [this._systemPromptAddendum] : []),
		];
		const appendSystemPrompt = appendParts.length > 0 ? appendParts.join("\n\n") : undefined;
		const loadedSkills = this._resourceLoader.getSkills().skills;
		const loadedAgents = this._resourceLoader.getSubAgents();
		const loadedContextFiles = this._resourceLoader.getAgentsFiles().agentsFiles;

		this._baseSystemPromptOptions = normalizeBuildSystemPromptOptions({
			cwd: this._cwd,
			skills: this._skillsTriage ?? this._filterVisibleSkills(loadedSkills),
			...(this._skillsTriageNote ? { skillsNote: this._skillsTriageNote } : {}),
			agents: loadedAgents,
			contextFiles: loadedContextFiles,
			memory: this._loadMemoryForPrompt(),
			customPrompt: loaderSystemPrompt,
			appendSystemPrompt,
			selectedTools: validToolNames,
			hiddenTools: [...this._hiddenDeclarations],
			sections: { ...this._promptSections },
			// Names only: the prompt lists what is connected so tool_search has something to find.
			mcpServers: (this.resourceLoader.getMcpToolGate?.()?.servers ?? [])
				.filter((server) => !server.disabled)
				.map((server) => ({
					name: server.name,
					...(server.description ? { description: server.description } : {}),
				})),
			toolSnippets,
			promptGuidelines,
			surface: this._surface,
		});
		return buildSystemPrompt(this._baseSystemPromptOptions);
	}

	/**
	 * Read global and workspace MEMORY.md scopes for system-prompt injection.
	 * Returns an empty array when injection is disabled, no file exists, or all
	 * files are empty. Contents are capped per scope; a snapshot note tells the
	 * model to re-read via the memory tool for fresh contents.
	 */
	private _loadMemoryForPrompt(): Array<{ scope: string; path: string; content: string }> {
		const settings = this.settingsManager.getMemoryInjectionSettings();
		if (!settings.enabled) return [];
		const candidates: Array<{ scope: string; path: string }> = [{ scope: "global", path: getMemoryPath() }];
		const sessionDir = this.sessionManager.getSessionDir();
		if (sessionDir) candidates.push({ scope: "workspace", path: getWorkspaceMemoryPath(sessionDir) });
		const sections: Array<{ scope: string; path: string; content: string }> = [];
		for (const candidate of candidates) {
			try {
				if (!existsSync(candidate.path)) continue;
				const raw = readFileSync(candidate.path, "utf-8").trim();
				if (!raw) continue;
				const content =
					raw.length > settings.maxCharsPerScope
						? `${raw.slice(0, settings.maxCharsPerScope)}\n... [truncated, full file at ${candidate.path}]`
						: raw;
				sections.push({ ...candidate, content });
			} catch {
				// Unreadable memory must never break prompt construction.
			}
		}
		return sections;
	}

	// =========================================================================
	// Prompting
	// =========================================================================

	private async _runAgentPrompt(messages: AgentMessage | AgentMessage[]): Promise<void> {
		try {
			// Thinking-keyword escalation (ultrathink / megathink / think hard) is
			// applied at the session layer so interactive, print, and SDK callers
			// all get it. Only raises the level, never lowers it.
			for (const message of Array.isArray(messages) ? messages : [messages]) {
				const text = (message as Message).role === "user" ? this._getUserMessageText(message as Message) : "";
				if (text) this.applyThinkingEscalation(text);
			}
			await this.agent.prompt(messages);
			while (await this._handlePostAgentRun()) {
				await this.agent.continue();
			}
		} finally {
			this._systemPromptOverride = undefined;
			this._forcedSystemPrompt = undefined;
			this._runSystemPromptOptions = undefined;
			this._flushPendingBashMessages();
			this._flushPendingCustomMessages();
		}
	}

	private async _handlePostAgentRun(): Promise<boolean> {
		const msg = this._lastAssistantMessage;
		this._lastAssistantMessage = undefined;
		if (!msg) {
			return false;
		}

		if (this._isRetryableError(msg) && (await this._prepareRetry(msg))) {
			return true;
		}

		if (msg.stopReason === "error" && this._retryAttempt > 0) {
			this._emit({
				type: "auto_retry_end",
				success: false,
				attempt: this._retryAttempt,
				finalError: msg.errorMessage,
			});
			this._retryAttempt = 0;
			this._consecutiveOverloadRetries = 0;
		}

		if (await this._checkCompaction(msg)) {
			return true;
		}

		// If the model hit the output token limit, auto-continue to finish the response.
		// This is common with local/small models that have constrained output windows.
		if (msg.stopReason === "length") {
			const smart = await this._maybeSmartAutoContinue("length", msg);
			if (smart?.action === "continue") {
				await this._queueSmartContinuation(
					"You were cut off due to the output token limit. Please continue exactly where you left off. Do not repeat what you already wrote.",
					smart.progressed === true,
				);
				return true;
			}
			// Smart mode may deliberately stop/ask after a length stop. Otherwise,
			// keep the legacy one-nudge behavior for a fresh prompt.
			if (!smart && !this._autoContinuedForCurrentPrompt) {
				await this._queueSmartContinuation(
					"You were cut off due to the output token limit. Please continue exactly where you left off. Do not repeat what you already wrote.",
				);
				return true;
			}
		}

		if (msg.stopReason === "stop") {
			// An empty final assistant turn after a tool result is a dropped
			// completion, not a normal pause. Give the decision model the
			// stronger checkpoint and include the tool name in the nudge.
			const toolName = this._lastToolResultName();
			const emptyAfterTool = !!toolName && this._extractAssistantText(msg).trim().length === 0;
			const smart = await this._maybeSmartAutoContinue(emptyAfterTool ? "tool_pause" : "agent_end", msg);
			if (smart?.action === "continue") {
				await this._queueSmartContinuation(
					this._autoContinueNudge(emptyAfterTool, toolName),
					smart.progressed === true,
				);
				return true;
			}
		}

		// The agent loop drains both queues before emitting agent_end. Any messages
		// here were queued by agent_end extension handlers and need a continuation.
		return this.agent.hasQueuedMessages();
	}

	/**
	 * Send a prompt to the agent.
	 * - Handles extension commands (registered via pi.registerCommand) immediately, even during streaming
	 * - Expands file-based prompt templates by default
	 * - During streaming, queues via steer() or followUp() based on streamingBehavior option
	 * - Validates model and API key before sending (when not streaming)
	 * @throws Error if streaming and no streamingBehavior specified
	 * @throws Error if no model selected or no API key available (when not streaming)
	 */
	async prompt(text: string, options?: PromptOptions): Promise<void> {
		// A new submission (even a queued one) releases the user-stop hold.
		this._userStopped = false;
		// Reset per-prompt auto-continue state so a fresh user request can be nudged once.
		this._autoContinuedForCurrentPrompt = false;
		this._smartContinuationsForCurrentPrompt = 0;
		this._autoContinueHistory = [];

		const expandPromptTemplates = options?.expandPromptTemplates ?? true;
		const preflightResult = options?.preflightResult;
		let messages: AgentMessage[] | undefined;

		try {
			// Handle extension commands first (execute immediately, even during streaming)
			// Extension commands manage their own LLM interaction via pi.sendMessage()
			if (expandPromptTemplates && text.startsWith("/")) {
				const handled = await this._tryExecuteExtensionCommand(text);
				if (handled) {
					// Extension command executed, no prompt to send
					preflightResult?.(true);
					return;
				}
			}

			// Emit input event for extension interception (before skill/template expansion)
			const processedInput = await this._runInputHandlers(
				text,
				options?.images,
				options?.source ?? "interactive",
				this.isStreaming ? options?.streamingBehavior : undefined,
			);
			if (!processedInput) {
				preflightResult?.(true);
				return;
			}
			let { text: currentText, images: currentImages } = processedInput;

			// First request of the session: pick the skills worth injecting so the
			// system prompt carries a shortlist instead of the whole library, then
			// release only the MCP servers whose tools this request needs.
			await this._maybeSelectSkills(currentText);
			await this._maybeSelectMcp(currentText);

			// UserPromptSubmit hooks: additionalContext is appended to the prompt;
			// a blocking hook drops the prompt and records the reason as a session
			// entry so the block is visible in the transcript.
			const promptHooks = await this._runHooks("UserPromptSubmit", undefined, { prompt: currentText });
			if (promptHooks.block) {
				const entryId = this.sessionManager.appendCustomEntry("user_prompt_submit_blocked", {
					prompt: currentText,
					reason: promptHooks.reason ?? "Blocked by UserPromptSubmit hook",
				});
				const entry = this.sessionManager.getEntry(entryId);
				if (entry) {
					this._emit({ type: "entry_appended", entry });
				}
				preflightResult?.(true);
				return;
			}
			if (promptHooks.additionalContext.length > 0) {
				const hookContext = promptHooks.additionalContext
					.map((ctx) => `<user-prompt-submit-hook>${ctx}</user-prompt-submit-hook>`)
					.join("\n\n");
				currentText = `${hookContext}\n\n${currentText}`;
			}

			// Expand skill commands (/skill:name args) and prompt templates (/template args)
			let expandedText = currentText;
			if (expandPromptTemplates) {
				expandedText = this._expandSkillCommand(expandedText);
				expandedText = expandPromptTemplate(expandedText, [...this.promptTemplates]);
			}

			// If streaming, queue via steer() or followUp() based on option
			if (this.isStreaming) {
				if (!options?.streamingBehavior) {
					throw new Error(
						"Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message.",
					);
				}
				if (options.streamingBehavior === "followUp") {
					await this._queueFollowUp(expandedText, currentImages);
				} else {
					await this._queueSteer(expandedText, currentImages);
				}
				preflightResult?.(true);
				return;
			}

			// Flush any pending bash and custom messages before the new prompt
			this._flushPendingBashMessages();
			this._flushPendingCustomMessages();

			// Validate model
			if (!this.model) {
				throw new Error(formatNoModelSelectedMessage());
			}

			if (!this._hasConfiguredAuth(this.model)) {
				const isOAuth = this._isUsingOAuth(this.model);
				if (isOAuth) {
					throw new Error(
						`Authentication failed for "${this.model.provider}". ` +
							`Credentials may have expired or network is unavailable. ` +
							`Run '/login ${this.model.provider}' to re-authenticate.`,
					);
				}
				throw new Error(formatNoApiKeyFoundMessage(this.model.provider));
			}

			// Check if we need to compact before sending (catches aborted responses).
			// The user's new prompt is sent below, so do not call agent.continue() here.
			const lastAssistant = this._findLastAssistantMessage();
			if (lastAssistant) {
				await this._checkCompaction(lastAssistant, false);
			}

			// Build messages array (custom message if any, then user message)
			messages = [];

			// Add user message
			const userContent: (TextContent | ImageContent)[] = [{ type: "text", text: expandedText }];
			if (currentImages) {
				userContent.push(...currentImages);
			}
			messages.push({
				role: "user",
				content: userContent,
				timestamp: Date.now(),
			});

			// Inject any pending "nextTurn" messages as context alongside the user message
			for (const msg of this._pendingNextTurnMessages) {
				messages.push(msg);
			}
			this._pendingNextTurnMessages = [];

			// Emit before_agent_start extension event
			const result = await this._extensionRunner.emitBeforeAgentStart(
				expandedText,
				currentImages,
				this._baseSystemPrompt,
				this._baseSystemPromptOptions,
			);
			// Add all custom messages from extensions
			if (result?.messages) {
				for (const msg of result.messages) {
					messages.push({
						role: "custom",
						customType: msg.customType,
						content: msg.content,
						display: msg.display,
						details: msg.details,
						timestamp: Date.now(),
					});
				}
			}
			// Handlers may have edited event.systemPromptOptions (tools and prompt sections): re-apply the
			// loadout (exposure, prepareLoadout hooks) and diff the prompt sections against the transcript.
			this._promptSections = { ...(this._baseSystemPromptOptions.sections ?? {}) };
			const promptOptions = this._baseSystemPromptOptions;
			this._runSystemPromptOptions = promptOptions;
			this._systemPromptOverride = result?.systemPrompt;
			this._forcedSystemPrompt = result?.systemPrompt;
			promptOptions.forceSystemPrompt = result?.systemPrompt;
			const promptUpdate = this._preparePromptAndToolLoadout(promptOptions, this.agent.state.messages);
			if (promptUpdate) {
				messages.unshift(promptUpdate);
			}
			// Render the base prompt for extension views (ctx.getSystemPrompt(), before_agent_start).
			this._baseSystemPrompt = buildSystemPrompt(promptOptions);
		} catch (error) {
			preflightResult?.(false);
			throw error;
		}

		if (!messages) {
			return;
		}

		preflightResult?.(true);
		// The run records the loadout in the transcript; restored tools that did not register by now are
		// dropped, so a tool that never registers does not stay pending.
		this._pendingToolNames.clear();
		await this._runAgentPrompt(messages);
	}

	/**
	 * Try to execute an extension command. Returns true if command was found and executed.
	 */
	private async _tryExecuteExtensionCommand(text: string): Promise<boolean> {
		// Parse command name and args
		const spaceIndex = text.indexOf(" ");
		const commandName = spaceIndex === -1 ? text.slice(1) : text.slice(1, spaceIndex);
		const args = spaceIndex === -1 ? "" : text.slice(spaceIndex + 1);

		const command = this._extensionRunner.getCommand(commandName);
		if (!command) return false;

		// Get command context from extension runner (includes session control methods)
		const ctx = this._extensionRunner.createCommandContext();

		try {
			await command.handler(args, ctx);
			return true;
		} catch (err) {
			// Emit error via extension runner
			this._extensionRunner.emitError({
				extensionPath: `command:${commandName}`,
				event: "command",
				error: err instanceof Error ? err.message : String(err),
			});
			return true;
		}
	}

	/**
	 * Expand skill commands (/skill:name args) to their full content.
	 * Returns the expanded text, or the original text if not a skill command or skill not found.
	 * Emits errors via extension runner if file read fails.
	 */
	private _expandSkillCommand(text: string): string {
		if (!text.startsWith("/skill:")) return text;

		const spaceIndex = text.indexOf(" ");
		const skillName = spaceIndex === -1 ? text.slice(7) : text.slice(7, spaceIndex);
		const args = spaceIndex === -1 ? "" : text.slice(spaceIndex + 1).trim();

		const skill = this.resourceLoader.getSkills().skills.find((s) => s.name === skillName);
		if (!skill) return text; // Unknown skill, pass through

		// easy-agent parity: the user invoking a skill also unlocks its
		// `allowed-tools` for the session (the model still needs them approved).
		if (skill.allowedTools?.length) {
			this.addSessionAllowRules(skill.allowedTools);
		}

		try {
			const content = readFileSync(skill.filePath, "utf-8");
			const body = stripFrontmatter(content).trim();
			const skillBlock = `<skill name="${skill.name}" location="${skill.filePath}">\nReferences are relative to ${skill.baseDir}.\n\n${body}\n</skill>`;
			return args ? `${skillBlock}\n\n${args}` : skillBlock;
		} catch (err) {
			// Emit error like extension commands do
			this._extensionRunner.emitError({
				extensionPath: skill.filePath,
				event: "skill_expansion",
				error: err instanceof Error ? err.message : String(err),
			});
			return text; // Return original on error
		}
	}

	/**
	 * Queue a steering message while the agent is running.
	 * Delivered after the current assistant turn finishes executing its tool calls,
	 * before the next LLM call.
	 * Expands skill commands and prompt templates. Errors on extension commands.
	 * @param images Optional image attachments to include with the message
	 * @throws Error if text is an extension command
	 */
	private async _runInputHandlers(
		text: string,
		images: ImageContent[] | undefined,
		source: InputSource,
		streamingBehavior?: "steer" | "followUp",
	): Promise<{ text: string; images: ImageContent[] | undefined } | undefined> {
		if (!this._extensionRunner.hasHandlers("input")) {
			return { text, images };
		}

		const inputResult = await this._extensionRunner.emitInput(text, images, source, streamingBehavior);
		if (inputResult.action === "handled") {
			return undefined;
		}
		if (inputResult.action === "transform") {
			return { text: inputResult.text, images: inputResult.images ?? images };
		}
		return { text, images };
	}

	/**
	 * Queue a steering message while the agent is running.
	 * Delivered after the current assistant turn finishes executing its tool calls,
	 * before the next LLM call.
	 * Expands skill commands and prompt templates. Errors on extension commands.
	 * @param images Optional image attachments to include with the message
	 * @param options Input source; defaults to interactive
	 * @throws Error if text is an extension command
	 */
	async steer(text: string, images?: ImageContent[], options?: { source?: InputSource }): Promise<void> {
		await this._queueUserInput(text, images, "steer", options?.source ?? "interactive");
	}

	/**
	 * Queue a follow-up message to be processed after the agent finishes.
	 * Delivered only when agent has no more tool calls or steering messages.
	 * Expands skill commands and prompt templates. Errors on extension commands.
	 * @param images Optional image attachments to include with the message
	 * @throws Error if text is an extension command
	 */
	/**
	 * Queue a follow-up message while the agent is running.
	 * Delivered only when agent has no more tool calls or steering messages.
	 * Expands skill commands and prompt templates. Errors on extension commands.
	 * @param images Optional image attachments to include with the message
	 * @param options Input source; defaults to interactive
	 * @throws Error if text is an extension command
	 */
	async followUp(text: string, images?: ImageContent[], options?: { source?: InputSource }): Promise<void> {
		await this._queueUserInput(text, images, "followUp", options?.source ?? "interactive");
	}

	private async _queueUserInput(
		text: string,
		images: ImageContent[] | undefined,
		behavior: "steer" | "followUp",
		source: InputSource,
	): Promise<void> {
		if (text.startsWith("/")) {
			this._throwIfExtensionCommand(text);
		}

		const processedInput = await this._runInputHandlers(
			text,
			images,
			source,
			this.isStreaming ? behavior : undefined,
		);
		if (!processedInput) return;

		let expandedText = this._expandSkillCommand(processedInput.text);
		expandedText = expandPromptTemplate(expandedText, [...this.promptTemplates]);

		if (behavior === "steer") {
			await this._queueSteer(expandedText, processedInput.images);
		} else {
			await this._queueFollowUp(expandedText, processedInput.images);
		}
	}

	/**
	 * Internal: Queue a steering message (already expanded, no extension command check).
	 */
	private async _queueSteer(text: string, images?: ImageContent[]): Promise<void> {
		this._steeringMessages.push(text);
		this._emitQueueUpdate();
		const content: (TextContent | ImageContent)[] = [{ type: "text", text }];
		if (images) {
			content.push(...images);
		}
		this.agent.steer({
			role: "user",
			content,
			timestamp: Date.now(),
		});
	}

	/**
	 * Internal: Queue a follow-up message (already expanded, no extension command check).
	 */
	private async _queueFollowUp(text: string, images?: ImageContent[]): Promise<void> {
		this._followUpMessages.push(text);
		this._emitQueueUpdate();
		const content: (TextContent | ImageContent)[] = [{ type: "text", text }];
		if (images) {
			content.push(...images);
		}
		this.agent.followUp({
			role: "user",
			content,
			timestamp: Date.now(),
		});
	}

	/**
	 * Throw an error if the text is an extension command.
	 */
	private _throwIfExtensionCommand(text: string): void {
		const spaceIndex = text.indexOf(" ");
		const commandName = spaceIndex === -1 ? text.slice(1) : text.slice(1, spaceIndex);
		const command = this._extensionRunner.getCommand(commandName);

		if (command) {
			throw new Error(
				`Extension command "/${commandName}" cannot be queued. Use prompt() or execute the command when not streaming.`,
			);
		}
	}

	/**
	 * Send a custom message to the session. Creates a CustomMessageEntry.
	 *
	 * Handles four cases:
	 * - Streaming + explicit deliverAs: queues message, processed when loop pulls from queue
	 * - Streaming + triggerTurn false: appended to state/session once the current turn ends
	 * - Not streaming + triggerTurn: appends to state/session, starts new turn
	 * - Not streaming + no trigger: appends to state/session, no turn
	 *
	 * @param message Custom message with customType, content, display, details
	 * @param options.triggerTurn If true and not streaming, triggers a new LLM turn
	 * @param options.deliverAs Delivery mode: "steer", "followUp", or "nextTurn"
	 */
	async sendCustomMessage<T = unknown>(
		message: Pick<CustomMessage<T>, "customType" | "content" | "display" | "details">,
		options?: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" },
	): Promise<void> {
		const appMessage = {
			role: "custom" as const,
			customType: message.customType,
			content: message.content,
			display: message.display,
			details: message.details,
			timestamp: Date.now(),
		} satisfies CustomMessage<T>;
		if (options?.deliverAs === "nextTurn") {
			this._pendingNextTurnMessages.push(appMessage);
		} else if (this.isStreaming) {
			if (options?.deliverAs === "followUp") {
				this.agent.followUp(appMessage);
			} else if (options?.deliverAs === "steer") {
				this.agent.steer(appMessage);
			} else {
				// Appending now would put the message between an assistant tool call and its
				// result, which providers that validate message order reject on replay. Defer
				// to the end of the turn. Nothing is emitted yet: message events must not
				// describe messages the session tree does not contain.
				this._pendingCustomMessages.push(appMessage);
			}
		} else if (options?.triggerTurn) {
			await this._runAgentPrompt(appMessage);
		} else {
			this._appendCustomMessage(appMessage);
		}
	}

	private _appendCustomMessage(appMessage: CustomMessage): void {
		this.agent.state.messages.push(appMessage);
		this.sessionManager.appendCustomMessageEntry(
			appMessage.customType,
			appMessage.content,
			appMessage.display,
			appMessage.details,
		);
		this._emit({ type: "message_start", message: appMessage });
		this._emit({ type: "message_end", message: appMessage });
	}

	private _flushPendingCustomMessages(): void {
		if (this._pendingCustomMessages.length === 0) return;

		const pending = this._pendingCustomMessages;
		this._pendingCustomMessages = [];
		for (const appMessage of pending) {
			this._appendCustomMessage(appMessage);
		}
	}

	/**
	 * Send a user message to the agent. Always triggers a turn.
	 * When the agent is streaming, use deliverAs to specify how to queue the message.
	 *
	 * @param content User message content (string or content array)
	 * @param options.deliverAs Delivery mode when streaming: "steer" or "followUp"
	 */
	async sendUserMessage(
		content: string | (TextContent | ImageContent)[],
		options?: { deliverAs?: "steer" | "followUp" },
	): Promise<void> {
		// Normalize content to text string + optional images
		let text: string;
		let images: ImageContent[] | undefined;

		if (typeof content === "string") {
			text = content;
		} else {
			const textParts: string[] = [];
			images = [];
			for (const part of content) {
				if (part.type === "text") {
					textParts.push(part.text);
				} else {
					images.push(part);
				}
			}
			text = textParts.join("\n");
			if (images.length === 0) images = undefined;
		}

		// Use prompt() with expandPromptTemplates: false to skip command handling and template expansion
		await this.prompt(text, {
			expandPromptTemplates: false,
			streamingBehavior: options?.deliverAs,
			images,
			source: "extension",
		});
	}

	/**
	 * Clear all queued messages and return them.
	 * Useful for restoring to editor when user aborts.
	 * @returns Object with steering and followUp arrays
	 */
	clearQueue(): { steering: string[]; followUp: string[] } {
		const steering = [...this._steeringMessages];
		const followUp = [...this._followUpMessages];
		this._steeringMessages = [];
		this._followUpMessages = [];
		this.agent.clearAllQueues();
		this._emitQueueUpdate();
		return { steering, followUp };
	}

	/**
	 * Remove the queued steering/follow-up message at index (order as reported
	 * by queue_update). Returns true when an item was removed.
	 */
	removeQueuedMessage(kind: "steering" | "followUp", index: number): boolean {
		const queue = kind === "steering" ? this._steeringMessages : this._followUpMessages;
		if (index < 0 || index >= queue.length) return false;
		queue.splice(index, 1);
		if (kind === "steering") {
			this.agent.removeSteeringAt(index);
		} else {
			this.agent.removeFollowUpAt(index);
		}
		this._emitQueueUpdate();
		return true;
	}

	/** Number of pending messages (includes both steering and follow-up) */
	get pendingMessageCount(): number {
		return this._steeringMessages.length + this._followUpMessages.length;
	}

	/** Get pending steering messages (read-only) */
	getSteeringMessages(): readonly string[] {
		return this._steeringMessages;
	}

	/** Get pending follow-up messages (read-only) */
	getFollowUpMessages(): readonly string[] {
		return this._followUpMessages;
	}

	get resourceLoader(): ResourceLoader {
		return this._resourceLoader;
	}

	/**
	 * Abort current operation and wait for agent to become idle.
	 */
	async abort(): Promise<void> {
		this._userStopped = true;
		// A user stop cancels any pending automatic wake; queued notifications
		// still ride along on the next user submit.
		if (this._subAgentWakeTimer) {
			clearTimeout(this._subAgentWakeTimer);
			this._subAgentWakeTimer = undefined;
		}
		this.abortRetry();
		// #8920: RPC abort must cancel an in-flight compaction/branch summary too,
		// and only report success once the session has settled.
		this.abortCompaction();
		this.abortBranchSummary();
		this.agent.abort();
		await this.agent.waitForIdle();
		await this.waitForIdle();
	}

	/** Whether the session has no active agent run, compaction, or branch summary. */
	get isIdle(): boolean {
		return !this.isStreaming && !this.isCompacting;
	}

	/** Resolves once the session is idle; abort uses it to include compaction cancellation. */
	async waitForIdle(): Promise<void> {
		if (this.isIdle) return;
		await new Promise<void>((resolve) => {
			this._idleWaiters.push(resolve);
		});
	}

	private _resolveIdleWaitIfIdle(): void {
		if (!this.isIdle || this._idleWaiters.length === 0) return;
		const waiters = this._idleWaiters;
		this._idleWaiters = [];
		for (const resolve of waiters) resolve();
	}

	// =========================================================================
	// Model Management
	// =========================================================================

	private async _emitModelSelect(
		nextModel: Model<any>,
		previousModel: Model<any> | undefined,
		source: "set" | "cycle" | "restore",
	): Promise<void> {
		if (modelsAreEqual(previousModel, nextModel)) return;
		await this._extensionRunner.emit({
			type: "model_select",
			model: nextModel,
			previousModel,
			source,
		});
	}

	/**
	 * Bind a model for a single turn without persisting it anywhere.
	 *
	 * Voice-call turns use this: speech is latency-sensitive, so a dedicated
	 * fast model can answer the call while typed turns and background work
	 * stay on the user's model. The unbind function restores the previous
	 * model; unknown or unconfigured models leave the session untouched.
	 */
	/**
	 * Bind a permission mode for the duration of one unattended run.
	 *
	 * Scheduled tasks run headless: the resting `auto` mode soft-denies
	 * bash/write/edit and, with no TTY, turns every prompt into a hard deny.
	 * A cron run binds "allow" around its prompt so the agent can actually do
	 * the work, then restores the previous override.
	 */
	bindTurnPermissionMode(mode: PermissionMode): () => void {
		const previous = this._turnPermissionMode;
		this._turnPermissionMode = mode;
		return () => {
			this._turnPermissionMode = previous;
		};
	}

	/**
	 * Mark the session as running unattended (scheduled task). Auto-continue
	 * cannot wait on a user while marked, so `ask_user` decisions degrade to
	 * stop instead of a stall. Nesting-aware like bindTurnPermissionMode.
	 */
	bindUnattendedRun(active = true): () => void {
		if (!active) return () => {};
		this._unattendedRuns++;
		return () => {
			this._unattendedRuns = Math.max(0, this._unattendedRuns - 1);
		};
	}

	bindTurnModel(provider: string, modelId: string): () => void {
		const next = this._findModel(provider, modelId);
		if (!next || !this._hasConfiguredAuth(next)) return () => {};
		const previous = this.agent.state.model;
		this.agent.state.model = next;
		return () => {
			this.agent.state.model = previous;
		};
	}

	/**
	 * Set model directly.
	 * Validates that auth is configured, saves to session and settings.
	 * @throws Error if no auth is configured for the model
	 */
	async setModel(model: Model<any>): Promise<void> {
		if (!this._hasConfiguredAuth(model)) {
			throw new Error(`No API key for ${model.provider}/${model.id}`);
		}

		const previousModel = this.model;
		const thinkingLevel = this._getThinkingLevelForModelSwitch();
		this.agent.state.model = model;
		this.sessionManager.appendModelChange(model.provider, model.id);
		this.settingsManager.setDefaultModelAndProvider(model.provider, model.id);

		// Re-clamp thinking level for new model's capabilities
		this.setThinkingLevel(thinkingLevel);

		await this._maybeResolveContextWindow(model);
		await this._emitModelSelect(model, previousModel, "set");
	}

	/**
	 * Cycle to next/previous model.
	 * Uses scoped models (from --models flag) if available, otherwise all available models.
	 * @param direction - "forward" (default) or "backward"
	 * @returns The new model info, or undefined if only one model available
	 */
	async cycleModel(direction: "forward" | "backward" = "forward"): Promise<ModelCycleResult | undefined> {
		if (this._scopedModels.length > 0) {
			return this._cycleScopedModel(direction);
		}
		return this._cycleAvailableModel(direction);
	}

	private async _cycleScopedModel(direction: "forward" | "backward"): Promise<ModelCycleResult | undefined> {
		const scopedModels = this._scopedModels.filter((scoped) => this._hasConfiguredAuth(scoped.model));
		if (scopedModels.length <= 1) return undefined;

		const currentModel = this.model;
		let currentIndex = scopedModels.findIndex((sm) => modelsAreEqual(sm.model, currentModel));

		if (currentIndex === -1) currentIndex = 0;
		const len = scopedModels.length;
		const nextIndex = direction === "forward" ? (currentIndex + 1) % len : (currentIndex - 1 + len) % len;
		const next = scopedModels[nextIndex];
		const thinkingLevel = this._getThinkingLevelForModelSwitch(next.thinkingLevel);

		// Apply model
		this.agent.state.model = next.model;
		this.sessionManager.appendModelChange(next.model.provider, next.model.id);
		this.settingsManager.setDefaultModelAndProvider(next.model.provider, next.model.id);

		// Apply thinking level.
		// - Explicit scoped model thinking level overrides current session level
		// - Undefined scoped model thinking level inherits the current session preference
		// setThinkingLevel clamps to model capabilities.
		this.setThinkingLevel(thinkingLevel);

		await this._maybeResolveContextWindow(next.model);
		await this._emitModelSelect(next.model, currentModel, "cycle");

		return { model: next.model, thinkingLevel: this.thinkingLevel, isScoped: true };
	}

	private async _cycleAvailableModel(direction: "forward" | "backward"): Promise<ModelCycleResult | undefined> {
		await this._modelRegistry.refreshDynamicModels();
		const availableModels = this._getAvailableModels();
		if (availableModels.length <= 1) return undefined;

		const currentModel = this.model;
		let currentIndex = availableModels.findIndex((m) => modelsAreEqual(m, currentModel));

		if (currentIndex === -1) currentIndex = 0;
		const len = availableModels.length;
		const nextIndex = direction === "forward" ? (currentIndex + 1) % len : (currentIndex - 1 + len) % len;
		const nextModel = availableModels[nextIndex];

		const thinkingLevel = this._getThinkingLevelForModelSwitch();
		this.agent.state.model = nextModel;
		this.sessionManager.appendModelChange(nextModel.provider, nextModel.id);
		this.settingsManager.setDefaultModelAndProvider(nextModel.provider, nextModel.id);

		// Re-clamp thinking level for new model's capabilities
		this.setThinkingLevel(thinkingLevel);

		await this._maybeResolveContextWindow(nextModel);
		await this._emitModelSelect(nextModel, currentModel, "cycle");

		return { model: nextModel, thinkingLevel: this.thinkingLevel, isScoped: false };
	}

	// =========================================================================
	/** Live llama.cpp server capabilities plus the currently registered models. */
	async getLlamaCppStatus(refreshModels = true): Promise<LlamaCppStatus> {
		const baseUrl = resolveLlamaCppBaseUrl();
		if (refreshModels) {
			await this.modelRegistry.refreshLlamaCppModels(true).catch(() => {});
		}
		const models = this._getAvailableModels()
			.filter((model) => model.provider === "llama-cpp")
			.map((model) => ({
				id: model.id,
				name: model.name,
				contextWindow: model.contextWindow,
				maxTokens: model.maxTokens,
				reasoning: model.reasoning,
				vision: model.input.includes("image"),
				thinkingLevels: getSupportedThinkingLevels(model) as string[],
				samplingParams: model.samplingParams,
			}));

		try {
			const info = await fetchLlamaCppServerInfo(baseUrl);
			return {
				baseUrl: info.baseUrl,
				reachable: true,
				buildInfo: info.props.build_info,
				modelPath: info.props.model_path,
				contextWindow: info.capabilities.contextWindow,
				vision: info.capabilities.vision,
				reasoning: info.capabilities.reasoning,
				reasoningFormat: info.capabilities.reasoningFormat,
				thinkingFormat: info.capabilities.thinkingFormat,
				supportsReasoningEffort: info.capabilities.supportsReasoningEffort,
				supportsTools: info.capabilities.supportsTools,
				supportsPreserveReasoning: info.capabilities.supportsPreserveReasoning,
				models,
			};
		} catch (error) {
			return {
				baseUrl,
				reachable: false,
				error: error instanceof Error ? error.message : String(error),
				vision: false,
				reasoning: false,
				reasoningFormat: "none",
				supportsReasoningEffort: false,
				supportsTools: false,
				supportsPreserveReasoning: false,
				models,
			};
		}
	}

	// Thinking Level Management
	// =========================================================================

	/**
	 * Set thinking level.
	 * Clamps to model capabilities based on available thinking levels.
	 * Always records the change in the session; persists to settings only when
	 * `options.persist` is set (explicit "save as default" flows), matching
	 * upstream session-scoped semantics.
	 */
	setThinkingLevel(level: ThinkingLevel, options: ModelMutationOptions = {}): void {
		const availableLevels = this.getAvailableThinkingLevels();
		const effectiveLevel = availableLevels.includes(level) ? level : this._clampThinkingLevel(level, availableLevels);

		// Only persist if actually changing
		const previousLevel = this.agent.state.thinkingLevel;
		const isChanging = effectiveLevel !== previousLevel;

		this.agent.state.thinkingLevel = effectiveLevel;

		if (isChanging) {
			this.sessionManager.appendThinkingLevelChange(effectiveLevel);
			if (options.persist) {
				this.settingsManager.setDefaultThinkingLevel(effectiveLevel);
			}
			this._emit({ type: "thinking_level_changed", level: effectiveLevel });
			void this._extensionRunner.emit({
				type: "thinking_level_select",
				level: effectiveLevel,
				previousLevel,
			});
		}
	}

	/**
	 * Cycle to next thinking level.
	 * @returns New level, or undefined if model doesn't support thinking
	 */
	/**
	 * Scan a user prompt for thinking-escalation keywords (easy-agent/Claude-style:
	 * "ultrathink" > "megathink"/"think harder" > "think hard") and raise the
	 * model's thinking level accordingly for the session. Never lowers the level.
	 * Returns the new level when an escalation was applied, otherwise undefined.
	 */
	applyThinkingEscalation(text: string): ThinkingLevel | undefined {
		if (!this.supportsThinking() || typeof text !== "string") return undefined;
		const requestedRank = detectThinkingEscalation(text);
		if (requestedRank === undefined) return undefined;
		const model = this.model;
		if (!model) return undefined;
		const available = getSupportedThinkingLevels(model) as ThinkingLevel[];
		const target =
			available.find((l) => THINKING_ESCALATION_ORDER.indexOf(l) >= requestedRank) ??
			available[available.length - 1];
		if (!target) return undefined;
		if (THINKING_ESCALATION_ORDER.indexOf(target) <= THINKING_ESCALATION_ORDER.indexOf(this.thinkingLevel)) {
			return undefined;
		}
		this.setThinkingLevel(target);
		return target;
	}

	cycleThinkingLevel(options: ModelMutationOptions = {}): ThinkingLevel | undefined {
		if (!this.supportsThinking()) return undefined;

		const levels = this.getAvailableThinkingLevels();
		const currentIndex = levels.indexOf(this.thinkingLevel);
		const nextIndex = (currentIndex + 1) % levels.length;
		const nextLevel = levels[nextIndex];

		this.setThinkingLevel(nextLevel, options);
		return nextLevel;
	}

	/**
	 * Get available thinking levels for current model.
	 * The provider will clamp to what the specific model supports internally.
	 */
	getAvailableThinkingLevels(): ThinkingLevel[] {
		if (!this.model) return THINKING_LEVELS;
		return getSupportedThinkingLevels(this.model) as ThinkingLevel[];
	}

	/**
	 * Check if current model supports thinking/reasoning.
	 */
	supportsThinking(): boolean {
		return !!this.model?.reasoning;
	}

	private _getThinkingLevelForModelSwitch(explicitLevel?: ThinkingLevel): ThinkingLevel {
		if (explicitLevel !== undefined) {
			return explicitLevel;
		}
		if (!this.supportsThinking()) {
			return this.settingsManager.getDefaultThinkingLevel() ?? DEFAULT_THINKING_LEVEL;
		}
		return this.thinkingLevel;
	}

	private _clampThinkingLevel(level: ThinkingLevel, _availableLevels: ThinkingLevel[]): ThinkingLevel {
		return this.model ? (clampThinkingLevel(this.model, level) as ThinkingLevel) : "off";
	}

	// =========================================================================
	// Queue Mode Management
	// =========================================================================

	private syncQueueModesFromSettings(): void {
		this.agent.steeringMode = this.settingsManager.getSteeringMode();
		this.agent.followUpMode = this.settingsManager.getFollowUpMode();
	}

	/**
	 * Set steering message mode.
	 * Saves to settings.
	 */
	setSteeringMode(mode: "all" | "one-at-a-time"): void {
		this.agent.steeringMode = mode;
		this.settingsManager.setSteeringMode(mode);
	}

	/**
	 * Set follow-up message mode.
	 * Saves to settings.
	 */
	setFollowUpMode(mode: "all" | "one-at-a-time"): void {
		this.agent.followUpMode = mode;
		this.settingsManager.setFollowUpMode(mode);
	}

	/**
	 * Toggle Inception diffusion visualisation (rewrite streamed text in place).
	 * Only diffusion-capable models honour it; elsewhere the request is unchanged.
	 * Saves to settings.
	 */
	setDiffusionVisualsEnabled(enabled: boolean): void {
		this.agent.diffusion = enabled;
		this.settingsManager.setDiffusionVisuals(enabled);
	}

	// =========================================================================
	// Compaction
	// =========================================================================

	/**
	 * Manually compact the session context.
	 * Aborts current agent operation first.
	 * @param customInstructions Optional instructions for the compaction summary
	 */
	async compact(customInstructions?: string): Promise<CompactionResult> {
		this._disconnectFromAgent();
		await this.abort();
		this._compactionAbortController = new AbortController();
		this._emit({ type: "compaction_start", reason: "manual" });

		try {
			if (!this.model) {
				throw new Error(formatNoModelSelectedMessage());
			}

			const { apiKey, headers, env } = await this._getCompactionRequestAuth(this.model);

			const pathEntries = this.sessionManager.getBranch();
			const settings = this.settingsManager.getCompactionSettings();

			const preparation = prepareCompaction(pathEntries, settings);
			if (!preparation) {
				// Check why we can't compact
				const lastEntry = pathEntries[pathEntries.length - 1];
				if (lastEntry?.type === "compaction") {
					throw new Error("Already compacted");
				}
				const contextTokens = estimateContextTokens(this.sessionManager.buildSessionContext().messages).tokens;
				throw new Error(
					`Nothing to compact: ${contextTokens.toLocaleString()} context tokens, keep-recent budget ${settings.keepRecentTokens.toLocaleString()}; no older turn is available.`,
				);
			}

			let extensionCompaction: CompactionResult | undefined;
			let fromExtension = false;

			void this._runHooks("PreCompact", undefined, { reason: "manual" }).catch(() => {});

			if (this._extensionRunner.hasHandlers("session_before_compact")) {
				const result = (await this._extensionRunner.emit({
					type: "session_before_compact",
					preparation,
					branchEntries: pathEntries,
					customInstructions,
					reason: "manual",
					willRetry: false,
					signal: this._compactionAbortController.signal,
				})) as SessionBeforeCompactResult | undefined;

				if (result?.cancel) {
					throw new Error("Compaction cancelled");
				}

				if (result?.compaction) {
					extensionCompaction = result.compaction;
					fromExtension = true;
				}
			}

			let summary: string;
			let firstKeptEntryId: string;
			let tokensBefore: number;
			let details: unknown;

			if (extensionCompaction) {
				// Extension provided compaction content
				summary = extensionCompaction.summary;
				firstKeptEntryId = extensionCompaction.firstKeptEntryId;
				tokensBefore = extensionCompaction.tokensBefore;
				details = extensionCompaction.details;
			} else {
				// Generate compaction result
				const result = await compact(
					preparation,
					this.model,
					apiKey,
					headers,
					customInstructions,
					this._compactionAbortController.signal,
					this.thinkingLevel,
					this.agent.streamFn,
					env,
					this._cwd,
					(progress) => {
						this._emit({ type: "compaction_progress", reason: "manual", phase: progress.phase });
					},
				);
				summary = result.summary;
				firstKeptEntryId = result.firstKeptEntryId;
				tokensBefore = result.tokensBefore;
				details = result.details;
			}

			if (this._compactionAbortController.signal.aborted) {
				throw new Error("Compaction cancelled");
			}

			this.sessionManager.appendCompaction(summary, firstKeptEntryId, tokensBefore, details, fromExtension);
			this._emitTreeChanged();
			const newEntries = this.sessionManager.getEntries();
			const sessionContext = this.sessionManager.buildSessionContext();
			this.agent.state.messages = sessionContext.messages;
			const estimatedTokensAfter = estimateMessagesTokens(sessionContext.messages);

			// Get the saved compaction entry for the extension event
			const savedCompactionEntry = newEntries.find((e) => e.type === "compaction" && e.summary === summary) as
				| CompactionEntry
				| undefined;

			if (this._extensionRunner && savedCompactionEntry) {
				await this._extensionRunner.emit({
					type: "session_compact",
					compactionEntry: savedCompactionEntry,
					fromExtension,
					reason: "manual",
					willRetry: false,
				});
			}

			const compactionResult: CompactionResult = {
				summary,
				firstKeptEntryId,
				tokensBefore,
				estimatedTokensAfter,
				details,
			};
			this._emit({
				type: "compaction_end",
				reason: "manual",
				result: compactionResult,
				aborted: false,
				willRetry: false,
			});
			return compactionResult;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			const aborted = message === "Compaction cancelled" || (error instanceof Error && error.name === "AbortError");
			this._emit({
				type: "compaction_end",
				reason: "manual",
				result: undefined,
				aborted,
				willRetry: false,
				errorMessage: aborted ? undefined : `Compaction failed: ${message}`,
			});
			throw error;
		} finally {
			this._compactionAbortController = undefined;
			this._reconnectToAgent();
			this._resolveIdleWaitIfIdle();
		}
	}

	/**
	 * Cancel in-progress compaction (manual or auto).
	 */
	abortCompaction(): void {
		this._compactionAbortController?.abort();
		this._autoCompactionAbortController?.abort();
	}

	/**
	 * Cancel in-progress branch summarization.
	 */
	abortBranchSummary(): void {
		this._branchSummaryAbortController?.abort();
	}

	/**
	 * Check if the resumed session is large and auto-compact if needed.
	 * Called on startup after session is loaded but before first prompt.
	 * Prevents the "hang on first message" when resuming a large session
	 * to a local model that has to re-read the entire context.
	 *
	 * @returns true if compaction ran, false otherwise
	 */
	async compactOnStartup(): Promise<boolean> {
		const settings = this.settingsManager.getCompactionSettings();
		if (!settings.enabled) return false;

		const contextWindow = this.model?.contextWindow ?? 0;
		if (contextWindow <= 0) return false;

		// Build the session context (compaction-aware) and estimate tokens
		const messages = this.sessionManager.buildSessionContext().messages;
		const estimate = estimateContextTokens(messages);
		const contextTokens = estimate.tokens;

		// Only compact if we're over the threshold
		if (!shouldCompact(contextTokens, contextWindow, settings)) {
			return false;
		}

		// Emit event and run compaction
		this._emit({ type: "compaction_start", reason: "threshold" });
		const result = await this._runAutoCompaction("threshold", false);
		return result;
	}

	/**
	 * Check if compaction is needed and run it.
	 * Called after agent_end and before prompt submission.
	 *
	 * Two cases:
	 * 1. Overflow: LLM returned context overflow error, remove error message from agent state, compact, auto-retry
	 * 2. Threshold: Context over threshold, compact, NO auto-retry (user continues manually)
	 *
	 * @param assistantMessage The assistant message to check
	 * @param skipAbortedCheck If false, include aborted messages (for pre-prompt check). Default: true
	 */
	private async _checkCompaction(assistantMessage: AssistantMessage, skipAbortedCheck = true): Promise<boolean> {
		const settings = this.settingsManager.getCompactionSettings();
		if (!settings.enabled) return false;

		// Skip if message was aborted (user cancelled) - unless skipAbortedCheck is false
		if (skipAbortedCheck && assistantMessage.stopReason === "aborted") return false;

		const contextWindow = this.model?.contextWindow ?? 0;

		// Skip overflow check if the message came from a different model.
		// This handles the case where user switched from a smaller-context model (e.g. opus)
		// to a larger-context model (e.g. codex) - the overflow error from the old model
		// shouldn't trigger compaction for the new model.
		const sameModel =
			this.model && assistantMessage.provider === this.model.provider && assistantMessage.model === this.model.id;

		// Skip compaction checks if this assistant message is older than the latest
		// compaction boundary. This prevents a stale pre-compaction usage/error
		// from retriggering compaction on the first prompt after compaction.
		const compactionEntry = getLatestCompactionEntry(this.sessionManager.getBranch());
		const assistantIsFromBeforeCompaction =
			compactionEntry !== null && assistantMessage.timestamp <= new Date(compactionEntry.timestamp).getTime();
		if (assistantIsFromBeforeCompaction) {
			return false;
		}

		// Case 1: Recoverable failure. Explicit/silent context overflow still uses context metadata.
		// A length stop is recoverable when output ended below the model's original desired limit,
		// independent of the configured context size or any context-clamped provider request limit.
		// A successful response over the configured window should compact but must not retry: the
		// assistant answer already completed and agent.continue() cannot continue from an assistant.
		const recoverableLength = sameModel && isRecoverableLength(assistantMessage, this.model?.maxTokens ?? 0);
		if (sameModel && (isContextOverflow(assistantMessage, contextWindow) || recoverableLength)) {
			const willRetry = assistantMessage.stopReason !== "stop";

			if (!willRetry) {
				return await this._runAutoCompaction("overflow", false);
			}

			if (this._overflowRecoveryAttempted) {
				this._emit({
					type: "compaction_end",
					reason: "overflow",
					result: undefined,
					aborted: false,
					willRetry: false,
					errorMessage:
						"Context overflow recovery failed after one compact-and-retry attempt. Try reducing context or switching to a larger-context model.",
				});
				return false;
			}

			this._overflowRecoveryAttempted = true;
			// Remove the error message from agent state (it IS saved to session for history,
			// but we don't want it in context for the retry)
			const messages = this.agent.state.messages;
			if (messages.length > 0 && messages[messages.length - 1].role === "assistant") {
				this.agent.state.messages = messages.slice(0, -1);
			}
			return await this._runAutoCompaction("overflow", willRetry);
		}

		// Case 2: Threshold - context is getting large
		// For error messages or all-zero usage messages, estimate from the last valid response.
		// This ensures sessions that hit persistent API errors (e.g. 529) or malformed zero-usage
		// responses can still compact and do not reset context accounting.
		let contextTokens: number;
		const directContextTokens = assistantMessage.usage ? calculateContextTokens(assistantMessage.usage) : 0;
		if (assistantMessage.stopReason === "error" || directContextTokens === 0) {
			const messages = this.agent.state.messages;
			const estimate = estimateContextTokens(messages);
			if (estimate.lastUsageIndex === null) return false; // No usage data at all
			// Verify the usage source is post-compaction. Kept pre-compaction messages
			// have stale usage reflecting the old (larger) context and would falsely
			// trigger compaction right after one just finished.
			const usageMsg = messages[estimate.lastUsageIndex];
			if (
				compactionEntry &&
				usageMsg.role === "assistant" &&
				(usageMsg as AssistantMessage).timestamp <= new Date(compactionEntry.timestamp).getTime()
			) {
				return false;
			}
			contextTokens = estimate.tokens;
		} else {
			contextTokens = directContextTokens;
		}
		if (shouldCompact(contextTokens, contextWindow, settings)) {
			return await this._runAutoCompaction("threshold", false);
		}
		return false;
	}

	/**
	 * Internal: Run auto-compaction with events.
	 */
	private async _runAutoCompaction(reason: "overflow" | "threshold", willRetry: boolean): Promise<boolean> {
		const settings = this.settingsManager.getCompactionSettings();
		let started = false;

		try {
			if (!this.model) {
				return false;
			}

			let apiKey: string | undefined;
			let headers: Record<string, string> | undefined;
			let env: Record<string, string> | undefined;
			if (this.agent.streamFn === streamSimple) {
				const authResult = await this._resolveRequestAuth(this.model);
				if (!authResult.ok || !authResult.apiKey) {
					return false;
				}
				apiKey = authResult.apiKey;
				headers = authResult.headers;
				env = authResult.env;
			} else {
				({ apiKey, headers, env } = await this._getCompactionRequestAuth(this.model));
			}

			const pathEntries = this.sessionManager.getBranch();

			const preparation = prepareCompaction(pathEntries, settings);
			if (!preparation) {
				return false;
			}

			this._emit({ type: "compaction_start", reason });
			this._autoCompactionAbortController = new AbortController();
			started = true;

			let extensionCompaction: CompactionResult | undefined;
			let fromExtension = false;

			void this._runHooks("PreCompact", undefined, { reason, willRetry }).catch(() => {});

			if (this._extensionRunner.hasHandlers("session_before_compact")) {
				const extensionResult = (await this._extensionRunner.emit({
					type: "session_before_compact",
					preparation,
					branchEntries: pathEntries,
					customInstructions: undefined,
					reason,
					willRetry,
					signal: this._autoCompactionAbortController.signal,
				})) as SessionBeforeCompactResult | undefined;

				if (extensionResult?.cancel) {
					this._emit({
						type: "compaction_end",
						reason,
						result: undefined,
						aborted: true,
						willRetry: false,
					});
					return false;
				}

				if (extensionResult?.compaction) {
					extensionCompaction = extensionResult.compaction;
					fromExtension = true;
				}
			}

			let summary: string;
			let firstKeptEntryId: string;
			let tokensBefore: number;
			let details: unknown;

			if (extensionCompaction) {
				// Extension provided compaction content
				summary = extensionCompaction.summary;
				firstKeptEntryId = extensionCompaction.firstKeptEntryId;
				tokensBefore = extensionCompaction.tokensBefore;
				details = extensionCompaction.details;
			} else {
				// Generate compaction result
				const compactResult = await compact(
					preparation,
					this.model,
					apiKey,
					headers,
					undefined,
					this._autoCompactionAbortController.signal,
					this.thinkingLevel,
					this.agent.streamFn,
					env,
					this._cwd,
					(progress) => {
						this._emit({ type: "compaction_progress", reason, phase: progress.phase });
					},
				);
				summary = compactResult.summary;
				firstKeptEntryId = compactResult.firstKeptEntryId;
				tokensBefore = compactResult.tokensBefore;
				details = compactResult.details;
			}

			if (this._autoCompactionAbortController.signal.aborted) {
				this._emit({
					type: "compaction_end",
					reason,
					result: undefined,
					aborted: true,
					willRetry: false,
				});
				return false;
			}

			this.sessionManager.appendCompaction(summary, firstKeptEntryId, tokensBefore, details, fromExtension);
			this._emitTreeChanged();
			const newEntries = this.sessionManager.getEntries();
			const sessionContext = this.sessionManager.buildSessionContext();
			this.agent.state.messages = sessionContext.messages;
			const estimatedTokensAfter = estimateMessagesTokens(sessionContext.messages);

			// Get the saved compaction entry for the extension event
			const savedCompactionEntry = newEntries.find((e) => e.type === "compaction" && e.summary === summary) as
				| CompactionEntry
				| undefined;

			if (this._extensionRunner && savedCompactionEntry) {
				await this._extensionRunner.emit({
					type: "session_compact",
					compactionEntry: savedCompactionEntry,
					fromExtension,
					reason,
					willRetry,
				});
			}

			const result: CompactionResult = {
				summary,
				firstKeptEntryId,
				tokensBefore,
				estimatedTokensAfter,
				details,
			};
			this._emit({ type: "compaction_end", reason, result, aborted: false, willRetry });

			if (willRetry) {
				const messages = this.agent.state.messages;
				const lastMsg = messages[messages.length - 1];
				// willRetry is only true when the last assistant stopReason is not "stop"
				// (e.g. "length" or "error"), so the trailing assistant is a partial/error
				// response that must be discarded before the retry. Compaction rebuilds
				// context from the session, which re-adds that assistant; drop it again so
				// the caller's agent.continue() does not throw
				// "Cannot continue from message role: assistant".
				if (lastMsg?.role === "assistant") {
					this.agent.state.messages = messages.slice(0, -1);
				}
				return true;
			}

			// Auto-compaction can complete while follow-up/steering/custom messages are waiting.
			// Continue once so queued messages are delivered.
			if (this.agent.hasQueuedMessages()) {
				return true;
			}

			// Smart continuation asks a decision model whether the task still needs
			// work after the summary. A stop/ask verdict overrides the legacy
			// boolean; an unavailable model falls through to it.
			if (!willRetry) {
				const smart = await this._maybeSmartAutoContinue("compaction", this._findLastAssistantMessage());
				if (smart) {
					if (smart.action === "continue") {
						await this._queueSmartContinuation(
							"Continue working on the user's request. Do not repeat completed work.",
							smart.progressed === true,
						);
						return true;
					}
					if (smart.action === "ask_user" || smart.action === "stop") return false;
				}
			}

			// When enabled, automatically continue after threshold/successful-overflow compaction
			// by queueing a follow-up user message.
			if (!willRetry && settings.autoContinue) {
				this.agent.followUp({
					role: "user",
					content: [{ type: "text", text: "continue" }],
					timestamp: Date.now(),
				});
				return true;
			}

			return false;
		} catch (error) {
			const errorMessage = error instanceof Error ? error.message : "compaction failed";
			if (started) {
				this._emit({
					type: "compaction_end",
					reason,
					result: undefined,
					aborted: false,
					willRetry: false,
					errorMessage:
						reason === "overflow"
							? `Context overflow recovery failed: ${errorMessage}`
							: `Auto-compaction failed: ${errorMessage}`,
				});
			}
			return false;
		} finally {
			this._autoCompactionAbortController = undefined;
			this._resolveIdleWaitIfIdle();
		}
	}

	/**
	 * Toggle auto-compaction setting.
	 */
	setAutoCompactionEnabled(enabled: boolean): void {
		this.settingsManager.setCompactionEnabled(enabled);
	}

	/** Whether auto-compaction is enabled */
	get autoCompactionEnabled(): boolean {
		return this.settingsManager.getCompactionEnabled();
	}

	/**
	 * Toggle auto-continue after auto-compaction setting.
	 */
	setCompactionAutoContinue(enabled: boolean): void {
		this.settingsManager.setCompactionAutoContinue(enabled);
	}

	/** Whether to automatically continue after threshold compaction */
	get compactionAutoContinue(): boolean {
		return this.settingsManager.getCompactionAutoContinue();
	}

	async bindExtensions(bindings: ExtensionBindings): Promise<void> {
		if (bindings.uiContext !== undefined) {
			this._extensionUIContext = bindings.uiContext;
		}
		if (bindings.mode !== undefined) {
			this._extensionMode = bindings.mode;
		}
		if (bindings.commandContextActions !== undefined) {
			this._extensionCommandContextActions = bindings.commandContextActions;
		}
		if (bindings.abortHandler !== undefined) {
			this._extensionAbortHandler = bindings.abortHandler;
		}
		if (bindings.shutdownHandler !== undefined) {
			this._extensionShutdownHandler = bindings.shutdownHandler;
		}
		if (bindings.permissionPromptHandler !== undefined) {
			this.setPermissionPromptHandler(bindings.permissionPromptHandler);
		}
		if (bindings.onError !== undefined) {
			this._extensionErrorListener = bindings.onError;
		}

		this._extensionsBound = true;
		this._applyExtensionBindings(this._extensionRunner);
		await this._extensionRunner.emit(this._sessionStartEvent);
		await this.extendResourcesFromExtensions(this._sessionStartEvent.reason === "reload" ? "reload" : "startup");
	}

	private async extendResourcesFromExtensions(reason: "startup" | "reload"): Promise<void> {
		if (!this._extensionRunner.hasHandlers("resources_discover")) {
			return;
		}

		const { skillPaths, promptPaths, themePaths } = await this._extensionRunner.emitResourcesDiscover(
			this._cwd,
			reason,
		);

		if (skillPaths.length === 0 && promptPaths.length === 0 && themePaths.length === 0) {
			return;
		}

		const extensionPaths: ResourceExtensionPaths = {
			skillPaths: this.buildExtensionResourcePaths(skillPaths),
			promptPaths: this.buildExtensionResourcePaths(promptPaths),
			themePaths: this.buildExtensionResourcePaths(themePaths),
		};

		this._resourceLoader.extendResources(extensionPaths);
		this._baseSystemPrompt = this._rebuildSystemPrompt(this.getActiveToolNames());
	}

	private buildExtensionResourcePaths(entries: Array<{ path: string; extensionPath: string }>): Array<{
		path: string;
		metadata: { source: string; scope: "temporary"; origin: "top-level"; baseDir?: string };
	}> {
		return entries.map((entry) => {
			const source = this.getExtensionSourceLabel(entry.extensionPath);
			const baseDir = entry.extensionPath.startsWith("<") ? undefined : dirname(entry.extensionPath);
			return {
				path: entry.path,
				metadata: {
					source,
					scope: "temporary",
					origin: "top-level",
					baseDir,
				},
			};
		});
	}

	private getExtensionSourceLabel(extensionPath: string): string {
		if (extensionPath.startsWith("<")) {
			return `extension:${extensionPath.replace(/[<>]/g, "")}`;
		}
		const base = basename(extensionPath);
		const name = base.replace(/\.(ts|js)$/, "");
		return `extension:${name}`;
	}

	private _applyExtensionBindings(runner: ExtensionRunner): void {
		runner.setUIContext(this._extensionUIContext, this._extensionMode);
		runner.bindCommandContext(this._extensionCommandContextActions);

		this._extensionErrorUnsubscriber?.();
		this._extensionErrorUnsubscriber = this._extensionErrorListener
			? runner.onError(this._extensionErrorListener)
			: undefined;
	}

	private _refreshCurrentModelFromRegistry(): void {
		const currentModel = this.model;
		if (!currentModel) {
			return;
		}

		const refreshedModel = this._findModel(currentModel.provider, currentModel.id);
		if (!refreshedModel || refreshedModel === currentModel) {
			return;
		}

		this.agent.state.model = refreshedModel;
	}

	/**
	 * Discover the active model's real context window from its provider
	 * (Ollama /api/show) and adopt it when it differs from the catalog value.
	 * Best-effort and non-throwing: network/parse failures keep the existing
	 * contextWindow. Safe to call on every model activation; the registry caches
	 * lookups per model.
	 */
	private async _maybeResolveContextWindow(model: Model<any>): Promise<void> {
		try {
			const updated = await this._modelRegistry.resolveDynamicContextWindow(model);
			if (updated && this.model === model) {
				this.agent.state.model = updated;
			}
		} catch (error) {
			console.error("Failed to resolve dynamic context window:", error);
		}
	}

	/**
	 * Resolve the context window for whatever model is currently active. Used
	 * at startup, before the first prompt, so compaction thresholds and the
	 * usage bar reflect the real model from the first turn.
	 */
	async resolveActiveModelContextWindow(): Promise<void> {
		const model = this.model;
		if (!model) return;
		await this._maybeResolveContextWindow(model);
	}

	private _bindExtensionCore(runner: ExtensionRunner): void {
		const getCommands = (): SlashCommandInfo[] => {
			const extensionCommands: SlashCommandInfo[] = runner.getRegisteredCommands().map((command) => ({
				name: command.invocationName,
				description: command.description,
				source: "extension",
				sourceInfo: command.sourceInfo,
			}));

			const templates: SlashCommandInfo[] = this.promptTemplates.map((template) => ({
				name: template.name,
				description: template.description,
				source: "prompt",
				sourceInfo: template.sourceInfo,
			}));

			const skills: SlashCommandInfo[] = this._resourceLoader.getSkills().skills.map((skill) => ({
				name: `skill:${skill.name}`,
				description: skill.description,
				source: "skill",
				sourceInfo: skill.sourceInfo,
			}));

			return [...extensionCommands, ...templates, ...skills];
		};

		runner.bindCore(
			{
				sendMessage: (message, options) => {
					this.sendCustomMessage(message, options).catch((err) => {
						runner.emitError({
							extensionPath: "<runtime>",
							event: "send_message",
							error: err instanceof Error ? err.message : String(err),
						});
					});
				},
				sendUserMessage: (content, options) => {
					this.sendUserMessage(content, options).catch((err) => {
						runner.emitError({
							extensionPath: "<runtime>",
							event: "send_user_message",
							error: err instanceof Error ? err.message : String(err),
						});
					});
				},
				appendEntry: (customType, data) => {
					const entryId = this.sessionManager.appendCustomEntry(customType, data);
					const entry = this.sessionManager.getEntry(entryId);
					if (entry) {
						this._emit({ type: "entry_appended", entry });
					}
				},
				setSessionName: (name) => {
					this.setSessionName(name);
				},
				getSessionName: () => {
					return this.sessionManager.getSessionName();
				},
				setLabel: (entryId, label) => {
					this.sessionManager.appendLabelChange(entryId, label);
				},
				getActiveTools: () => this.getActiveToolNames(),
				getAllTools: () => this.getAllTools(),
				getSettings: () => this.settingsManager.getSettings(),
				setActiveTools: (toolNames) => this.setActiveToolsByName(toolNames),
				refreshTools: () => this._refreshToolRegistry(),
				getCommands,
				setModel: async (model) => {
					if (!this._hasConfiguredAuth(model)) return false;
					await this.setModel(model);
					return true;
				},
				getThinkingLevel: () => this.thinkingLevel,
				setThinkingLevel: (level) => this.setThinkingLevel(level),
			},
			{
				getModel: () => this.model,
				isIdle: () => !this.isStreaming,
				isProjectTrusted: () => this.settingsManager.isProjectTrusted(),
				getSignal: () => this.agent.signal,
				abort: () => {
					if (this._extensionAbortHandler) {
						this._extensionAbortHandler();
						return;
					}
					void this.abort();
				},
				hasPendingMessages: () => this.pendingMessageCount > 0,
				shutdown: () => {
					this._extensionShutdownHandler?.();
				},
				getContextUsage: () => this.getContextUsage(),
				compact: (options) => {
					void (async () => {
						try {
							const result = await this.compact(options?.customInstructions);
							options?.onComplete?.(result);
						} catch (error) {
							const err = error instanceof Error ? error : new Error(String(error));
							options?.onError?.(err);
						}
					})();
				},
				getSystemPrompt: () => this.systemPrompt,
				getSystemPromptOptions: () => this._baseSystemPromptOptions,
				getDecisionModels: () => this._decisionModels(),
				executeTool: (callerId, name, args, options) => this._executeNestedToolCall(callerId, name, args, options),
				getCallableTools: () => this._getCallableTools(),
				runSubAgent: (params) => this.runSubAgent(params),
				runSubAgentBackground: (params) => this.runSubAgentBackground(params),
				getSubAgent: (id) => this.getSubAgent(id),
				listSubAgents: () => this.listSubAgents(),
				waitSubAgent: (id, timeoutMs) => this.waitSubAgent(id, timeoutMs),
				killSubAgent: (id, reason) => this.killSubAgent(id, reason),
			},
			{
				registerProvider: (name, config) => {
					this._modelRegistry.registerProvider(name, config);
					this._refreshCurrentModelFromRegistry();
				},
				unregisterProvider: (name) => {
					this._modelRegistry.unregisterProvider(name);
					this._refreshCurrentModelFromRegistry();
				},
			},
		);
	}

	/**
	 * Resolve the Open Terminal client for this session, or undefined when it is
	 * not configured. Cached so the workspace cwd is applied once, but rebuilt when
	 * the URL, workspace or session changes (and explicitly on connect/disconnect).
	 */
	getOpenTerminalClient(): OpenTerminalClient | undefined {
		const settings = this.settingsManager.getOpenTerminalSettings();
		const resolved = resolveOpenTerminalSettings(settings);
		if (!resolved.enabled || !resolved.url) return undefined;
		const key = `${resolved.url}\u0000${resolved.workspace ?? ""}\u0000${this.sessionId}`;
		if (this._openTerminalClient?.key !== key) {
			const client = createOpenTerminalClient({
				settings,
				agentDir: getAgentDir(),
				sessionId: this.sessionId,
			});
			if (!client) return undefined;
			this._openTerminalClient = { key, client };
		}
		return this._openTerminalClient.client;
	}

	/**
	 * Add or remove the sandbox tools after a connection change.
	 *
	 * The definitions are always registered (so enabling does not require a rebuild),
	 * but the prompt must not advertise a sandbox that is not connected: the tool
	 * list is what the model plans from.
	 */
	syncOpenTerminalTools(): void {
		this._openTerminalClient = undefined;
		const enabled = this.settingsManager.getResolvedOpenTerminalSettings().enabled;
		const sandboxNames = new Set<string>(SANDBOX_TOOL_NAMES);
		const current = this.getActiveToolNames();
		const next = current.filter((name) => !sandboxNames.has(name));
		if (enabled) {
			for (const name of SANDBOX_TOOL_NAMES) {
				if (this._toolRegistry.has(name) && !next.includes(name)) next.push(name);
			}
		}
		if (next.length !== current.length || next.some((name, index) => name !== current[index])) {
			this.setActiveToolsByName(next);
		}
	}

	/** Whether a tool activated by its registration: `defaultActive` is not false and its exposure is direct or model-only. */
	private _isActivatedOnRegistration(name: string): boolean {
		const definition = this._toolDefinitions.get(name)?.definition;
		if (!definition || definition.defaultActive === false) return false;
		const exposure = this._getToolExposure(name);
		return exposure === "direct" || exposure === "model-only";
	}

	private _refreshToolRegistry(options?: {
		activeToolNames?: string[];
		includeAllExtensionTools?: boolean;
		autoEnableExtensionTools?: boolean;
	}): void {
		// "no tools at all" suppresses every tool, including built-ins and extensions.
		if (this._noTools === "all") {
			this._toolDefinitions = new Map();
			this._toolRegistry = new Map();
			this._toolPromptSnippets = new Map();
			this._toolPromptGuidelines = new Map();
			this.setActiveToolsByName([]);
			return;
		}

		const previousRegistryNames = new Set(this._toolRegistry.keys());
		const previousActiveToolNames = this.getActiveToolNames();
		const allowedToolNames = this._allowedToolNames;
		const excludedToolNames = this._excludedToolNames;
		const modeAllowedToolNames = this._modeAllowedToolNames;
		const modeExcludedToolNames = this._modeExcludedToolNames;
		const defaultBuiltIns = new Set(["read", "bash", "edit", "write", "plan_mode"]);
		const isAllowedTool = (name: string): boolean =>
			(!allowedToolNames || allowedToolNames.has(name)) &&
			!excludedToolNames?.has(name) &&
			(!modeAllowedToolNames || modeAllowedToolNames.has(name)) &&
			!modeExcludedToolNames?.has(name);
		const isAutoEnabledBuiltIn = (name: string): boolean =>
			this._noTools === "builtin" ? false : defaultBuiltIns.has(name);

		const registeredTools = this._extensionRunner.getAllRegisteredTools();
		const allCustomTools = [
			...registeredTools,
			...this._customTools.map((definition) => ({
				definition,
				sourceInfo: createSyntheticSourceInfo(`<sdk:${definition.name}>`, { source: "sdk" }),
			})),
		].filter((tool) => isAllowedTool(tool.definition.name));
		const definitionRegistry = new Map<string, ToolDefinitionEntry>(
			Array.from(this._baseToolDefinitions.entries())
				.filter(([name]) => isAllowedTool(name))
				.map(([name, definition]) => [
					name,
					{
						definition,
						sourceInfo: createSyntheticSourceInfo(`<builtin:${name}>`, { source: "builtin" }),
					},
				]),
		);
		for (const tool of allCustomTools) {
			definitionRegistry.set(tool.definition.name, {
				definition: tool.definition,
				sourceInfo: tool.sourceInfo,
			});
		}
		this._toolDefinitions = definitionRegistry;
		this._toolPromptSnippets = new Map(
			Array.from(definitionRegistry.values())
				.map(({ definition }) => {
					const snippet = this._normalizePromptSnippet(definition.promptSnippet);
					return snippet ? ([definition.name, snippet] as const) : undefined;
				})
				.filter((entry): entry is readonly [string, string] => entry !== undefined),
		);
		this._toolPromptGuidelines = new Map(
			Array.from(definitionRegistry.values())
				.map(({ definition }) => {
					const guidelines = this._normalizePromptGuidelines(definition.promptGuidelines);
					return guidelines.length > 0 ? ([definition.name, guidelines] as const) : undefined;
				})
				.filter((entry): entry is readonly [string, string[]] => entry !== undefined),
		);
		const runner = this._extensionRunner;
		const wrappedExtensionTools = wrapRegisteredTools(allCustomTools, runner);
		const wrappedBuiltInTools = wrapRegisteredTools(
			Array.from(this._baseToolDefinitions.values())
				.filter((definition) => isAllowedTool(definition.name))
				.map((definition) => ({
					definition,
					sourceInfo: createSyntheticSourceInfo(`<builtin:${definition.name}>`, { source: "builtin" }),
				})),
			runner,
		);

		const toolRegistry = new Map(wrappedBuiltInTools.map((tool) => [tool.name, tool]));
		for (const tool of wrappedExtensionTools as AgentTool[]) {
			toolRegistry.set(tool.name, tool);
		}
		this._toolRegistry = toolRegistry;

		const nextActiveToolNames = (
			options?.activeToolNames ? [...options.activeToolNames] : [...previousActiveToolNames]
		).filter((name) => isAllowedTool(name));

		if (modeAllowedToolNames) {
			// A mode owns the tool set: every allowlisted, permitted tool becomes
			// active regardless of what was active before, so switching in and out
			// of a mode is symmetric (no tools left behind from the previous set).
			for (const toolName of this._toolRegistry.keys()) {
				if (modeAllowedToolNames.has(toolName) && isAllowedTool(toolName)) nextActiveToolNames.push(toolName);
			}
		} else if (allowedToolNames) {
			for (const toolName of this._toolRegistry.keys()) {
				if (allowedToolNames.has(toolName) && this._getToolExposure(toolName) !== "hidden") {
					nextActiveToolNames.push(toolName);
				}
			}
		} else if (options?.includeAllExtensionTools) {
			for (const tool of wrappedExtensionTools) {
				// Only tools activated by their registration; `codemode`/`deferred`/`hidden` exposures and
				// `defaultActive: false` wait for `--tools`, the `defaultTools` setting, or `setActiveTools()`.
				if (this._isActivatedOnRegistration(tool.name)) {
					nextActiveToolNames.push(tool.name);
				}
			}
		} else if (this._toolsBeforeMode !== undefined && !options?.activeToolNames) {
			// Leaving a mode: restore the set that was active before it took over rather than
			// treating everything outside the mode's allowlist as newly discovered. Without this,
			// switching back re-enabled tools the user never had — including `computer` when
			// computer use is off, since its gate is applied at startup only.
			const before = new Set(this._toolsBeforeMode);
			nextActiveToolNames.length = 0;
			for (const toolName of this._toolRegistry.keys()) {
				if (before.has(toolName) && isAllowedTool(toolName)) nextActiveToolNames.push(toolName);
			}
			// Extension tools registered while the mode was active should still be available. Only
			// those: iterating the whole registry here re-enabled every built-in the mode had just
			// filtered out, because a mode-sized registry makes them all look undiscovered.
			for (const tool of wrappedExtensionTools) {
				if (
					!before.has(tool.name) &&
					!previousRegistryNames.has(tool.name) &&
					options?.autoEnableExtensionTools !== false &&
					this._isActivatedOnRegistration(tool.name)
				) {
					nextActiveToolNames.push(tool.name);
				}
			}
			// Consumed. A later rebuild with no mode must not resurrect this one.
			this._toolsBeforeMode = undefined;
		} else if (!options?.activeToolNames) {
			// When no explicit active tool names are provided, keep previously active tools.
			// Newly discovered extension tools are auto-enabled by default (e.g. a tool
			// registered during session_start), unless the caller explicitly disables it.
			// Built-in defaults are only auto-enabled when noTools is not "builtin".
			for (const toolName of this._toolRegistry.keys()) {
				if (!previousRegistryNames.has(toolName)) {
					if (options?.autoEnableExtensionTools !== false && this._isActivatedOnRegistration(toolName)) {
						nextActiveToolNames.push(toolName);
					}
				} else if (previousActiveToolNames.includes(toolName) || isAutoEnabledBuiltIn(toolName)) {
					nextActiveToolNames.push(toolName);
				}
			}
		}

		// Leaving a mode consumes the saved set; anything after this point rebuilds from scratch.
		if (modeAllowedToolNames === undefined) this._toolsBeforeMode = undefined;

		// Restored tools that are registered now (for example MCP servers that finished connecting) become active.
		for (const toolName of this._pendingToolNames) {
			if (
				this._toolRegistry.has(toolName) &&
				this._isAllowedToolName(toolName) &&
				!nextActiveToolNames.includes(toolName)
			) {
				nextActiveToolNames.push(toolName);
			}
		}

		this.setActiveToolsByName([...new Set(nextActiveToolNames)]);
		// A mode switch rebuilds the registry, so a sandbox enabled while another mode
		// was active has to be re-added (or dropped when the new mode forbids it).
		this.syncOpenTerminalTools();
	}

	private _buildRuntime(options: {
		activeToolNames?: string[];
		flagValues?: Map<string, boolean | string>;
		includeAllExtensionTools?: boolean;
		autoEnableExtensionTools?: boolean;
	}): void {
		const autoResizeImages = this.settingsManager.getImageAutoResize();
		const shellCommandPrefix = this.settingsManager.getShellCommandPrefix();
		const shellPath = this.settingsManager.getShellPath();
		const baseToolDefinitions = this._baseToolsOverride
			? Object.fromEntries(
					Object.entries(this._baseToolsOverride).map(([name, tool]) => [
						name,
						createToolDefinitionFromAgentTool(tool),
					]),
				)
			: createAllToolDefinitions(this._cwd, {
					read: { autoResizeImages },
					bash: { commandPrefix: shellCommandPrefix, shellPath, sessionId: this.sessionId },
					openTerminal: { getClient: () => this.getOpenTerminalClient() },
					planMode: {
						callbacks: {
							getPlanMode: () => this._planMode,
							setPlanMode: (enabled) => this.setPlanMode(enabled),
							getPlanFilePath: () => this.getPlanFilePath(),
							getPlanFileContent: () => {
								try {
									const planPath = this.getPlanFilePath();
									if (!existsSync(planPath)) return undefined;
									return readFileSync(planPath, "utf-8");
								} catch {
									return undefined;
								}
							},
							setPermissionMode: (mode) => this.setPermissionMode(mode),
							requestPlanApproval: async (info) => {
								if (!this._planApprovalHandler) return { decision: "proceed" } as const;
								return await this._planApprovalHandler(info);
							},
							persistPlan: (plan) => {
								try {
									const planPath = this.getPlanFilePath();
									mkdirSync(dirname(planPath), { recursive: true });
									writeFileSync(planPath, plan, "utf-8");
								} catch {
									// best-effort: plan persistence must not break exiting
								}
							},
							assessProjectFit: (plan) => this._assessProjectFit(plan),
							addSessionAllowRules: (rules) => this.addSessionAllowRules(rules),
						},
					},
					memory: {
						sessionDir: this.sessionManager.getSessionDir(),
						sessionId: this.sessionManager.getSessionId(),
					},
					schedule: {
						getService: () => this._scheduleService,
					},
					skill: {
						// The skill tool resolves against ALL loaded skills (easy-agent: conditional
						// `paths` skills stay invocable by name even before activation).
						getSkills: () => this.resourceLoader.getSkills().skills,
						getSessionId: () => this.sessionManager.getSessionId(),
						addSessionAllowRules: (rules) => this.addSessionAllowRules(rules),
					},
					skillSearch: {
						// Search reaches the same full library, so a skill left out of the
						// prompt's shortlist is still discoverable by description.
						getSkills: () => this.resourceLoader.getSkills().skills,
					},
					toolSearch: {
						// Every configured server stays discoverable by name; loading one
						// attaches its tools late, through the same gate /mcp reconnect uses.
						getServers: () => this.resourceLoader.getMcpToolGate?.()?.servers ?? [],
						loadServer: (serverName) => this._loadMcpServerTools(serverName),
					},
					decide: {
						settings: this.settingsManager.getDecisionsSettings(),
					},
				});

		this._baseToolDefinitions = new Map(
			Object.entries(baseToolDefinitions).map(([name, tool]) => [name, tool as ToolDefinition]),
		);

		const extensionsResult = this._resourceLoader.getExtensions();
		if (options.flagValues) {
			for (const [name, value] of options.flagValues) {
				extensionsResult.runtime.flagValues.set(name, value);
			}
		}

		this._extensionRunner = new ExtensionRunner(
			extensionsResult.extensions,
			extensionsResult.runtime,
			this._cwd,
			this.sessionManager,
			this._modelRegistry,
		);
		if (this._extensionRunnerRef) {
			this._extensionRunnerRef.current = this._extensionRunner;
		}
		this._bindExtensionCore(this._extensionRunner);
		this._applyExtensionBindings(this._extensionRunner);

		const openTerminalEnabled = this.settingsManager.getResolvedOpenTerminalSettings().enabled;
		const defaultActiveToolNames = this._baseToolsOverride
			? Object.keys(this._baseToolsOverride)
			: [
					...DEFAULT_TOOL_NAMES,
					...(this.settingsManager.getComputerUseEnabled() ? ["computer"] : []),
					...(openTerminalEnabled ? [...SANDBOX_TOOL_NAMES] : []),
				];
		const baseActiveToolNames = options.activeToolNames ?? defaultActiveToolNames;
		this._refreshToolRegistry({
			activeToolNames: baseActiveToolNames,
			includeAllExtensionTools: options.includeAllExtensionTools,
			autoEnableExtensionTools: options.autoEnableExtensionTools,
		});
	}

	async reload(options?: { beforeSessionStart?: () => void | Promise<void> }): Promise<void> {
		const previousFlagValues = this._extensionRunner.getFlagValues();
		// Validate settings before tearing down the live extension runtime. A
		// malformed settings.json should leave the working session intact
		// instead of closing its extensions and then failing to rebuild them.
		await this.settingsManager.reload();
		this.syncQueueModesFromSettings();
		this.agent.diffusion = this.settingsManager.getDiffusionVisuals();
		resetApiProviders();
		await emitSessionShutdownEvent(this._extensionRunner, { type: "session_shutdown", reason: "reload" });
		await this._resourceLoader.reload();
		// Mode files are read once at construction, which made the documented "/reload picks up
		// new mode files" false. A user adding `.a-coder-cli/modes/foo.md` mid-session should not
		// need to restart the engine for it.
		loadAgentModes({ cwd: this._cwd, projectTrusted: this.settingsManager.isProjectTrusted() });
		// Model catalogs are provider-owned and cache live additions (Inception,
		// OpenRouter, local servers). A reload should refresh them in the
		// background so reopening the picker does not require a second action.
		void this._modelRegistry.refreshDynamicModels().catch(() => {});
		this._buildRuntime({
			activeToolNames: this.getActiveToolNames(),
			flagValues: previousFlagValues,
			autoEnableExtensionTools: false,
			includeAllExtensionTools: !this._noTools,
		});
		this.syncOpenTerminalTools();

		if (this._extensionsBound) {
			await options?.beforeSessionStart?.();
			await this._extensionRunner.emit({ type: "session_start", reason: "reload" });
			await this.extendResourcesFromExtensions("reload");
		}
	}

	// =========================================================================
	// Auto-Retry
	// =========================================================================

	/**
	 * Check if an error is retryable (overloaded, rate limit, server errors).
	 * Context overflow errors are NOT retryable (handled by compaction instead).
	 */
	private _isRetryableError(message: AssistantMessage): boolean {
		// Context overflow is handled by compaction, not retry.
		if (isContextOverflow(message, this.model?.contextWindow ?? 0)) return false;
		return isRetryableAssistantError(message);
	}

	/**
	 * Prepare a retryable error for continuation with exponential backoff.
	 * @returns true if the caller should continue the agent, false otherwise
	 */
	private async _prepareRetry(message: AssistantMessage): Promise<boolean> {
		const settings = this.settingsManager.getRetrySettings();
		if (!settings.enabled) {
			return false;
		}

		// easy-agent-style streamed-output replay guard: if the failed attempt
		// already streamed visible output (text/thinking/tool calls) the user saw
		// it — silently re-running the whole turn would duplicate that output.
		// Surface the error instead and let the user decide to resend.
		//
		// Exception: the Codex WebSocket 60-minute lifetime limit kills the response
		// mid-stream (#12124). Codex runs with `store: false`, so the interrupted
		// response cannot be resumed and its partial reasoning cannot be sent back;
		// the official Codex client also recovers by retrying the whole stream on a
		// fresh connection. That is safe here because the failed attempt is removed
		// from agent state below, so the partial thinking is never replayed into the
		// retried turn's context (it stays in the session file and the transcript).
		if (hasVisibleStreamedOutput(message) && !isCodexWebSocketConnectionLimitError(message.errorMessage)) {
			return false;
		}

		const overloaded = isOverloadedAssistantError(message);
		if (overloaded && this._consecutiveOverloadRetries >= MAX_CONSECUTIVE_529_RETRIES) {
			// easy-agent's foreground 529 policy: stop hammering an overloaded
			// provider after three consecutive overload failures. (Background
			// sub-agents never reach this path — the nested Agent loop fails fast
			// without a full-turn retry — which is easy-agent's background split.)
			return false;
		}

		this._retryAttempt++;

		if (this._retryAttempt > settings.maxRetries) {
			// Preserve the completed attempt count so post-run handling can emit the final failure.
			this._retryAttempt--;
			return false;
		}

		if (overloaded) {
			this._consecutiveOverloadRetries++;
		} else {
			this._consecutiveOverloadRetries = 0;
		}

		// A provider-suggested Retry-After delays the retry directly (capped by
		// retry.maxDelayMs so the abortable wait stays bounded); otherwise fall
		// back to exponential backoff with +/-25% jitter.
		const delayMs =
			message.retryAfterMs !== undefined
				? Math.min(Math.max(0, message.retryAfterMs), settings.maxDelayMs)
				: computeRetryDelayMs(settings.baseDelayMs, this._retryAttempt);

		this._emit({
			type: "auto_retry_start",
			attempt: this._retryAttempt,
			maxAttempts: settings.maxRetries,
			delayMs,
			errorMessage: message.errorMessage || "Unknown error",
		});

		// Remove error message from agent state (keep in session for history)
		const messages = this.agent.state.messages;
		if (messages.length > 0 && messages[messages.length - 1].role === "assistant") {
			this.agent.state.messages = messages.slice(0, -1);
		}

		// Wait with exponential backoff (abortable)
		this._retryAbortController = new AbortController();
		try {
			await sleep(delayMs, this._retryAbortController.signal);
		} catch {
			// Aborted during sleep - emit end event so UI can clean up
			const attempt = this._retryAttempt;
			this._retryAttempt = 0;
			this._emit({
				type: "auto_retry_end",
				success: false,
				attempt,
				finalError: "Retry cancelled",
			});
			return false;
		} finally {
			this._retryAbortController = undefined;
		}

		return true;
	}

	/**
	 * Cancel in-progress retry.
	 */
	abortRetry(): void {
		this._retryAbortController?.abort();
	}

	/** Whether auto-retry is currently in progress */
	get isRetrying(): boolean {
		return this._retryAbortController !== undefined;
	}

	/** Whether auto-retry is enabled */
	get autoRetryEnabled(): boolean {
		return this.settingsManager.getRetryEnabled();
	}

	/**
	 * Toggle auto-retry setting.
	 */
	setAutoRetryEnabled(enabled: boolean): void {
		this.settingsManager.setRetryEnabled(enabled);
	}

	// =========================================================================
	// Bash Execution
	// =========================================================================

	/**
	 * Execute a bash command.
	 * Adds result to agent context and session.
	 * @param command The bash command to execute
	 * @param onChunk Optional streaming callback for output
	 * @param options.excludeFromContext If true, command output won't be sent to LLM (!! prefix)
	 * @param options.operations Custom BashOperations for remote execution
	 */
	async executeBash(
		command: string,
		onChunk?: (chunk: string) => void,
		options?: { excludeFromContext?: boolean; operations?: BashOperations },
	): Promise<BashResult> {
		this._bashAbortController = new AbortController();

		// Apply command prefix if configured (e.g., "shopt -s expand_aliases" for alias support)
		const prefix = this.settingsManager.getShellCommandPrefix();
		const shellPath = this.settingsManager.getShellPath();
		const resolvedCommand = prefix ? `${prefix}\n${command}` : command;

		try {
			const result = await executeBashWithOperations(
				resolvedCommand,
				this.sessionManager.getCwd(),
				options?.operations ?? createLocalBashOperations({ shellPath }),
				{
					onChunk,
					signal: this._bashAbortController.signal,
				},
			);

			this.recordBashResult(command, result, options);
			return result;
		} finally {
			this._bashAbortController = undefined;
		}
	}

	/**
	 * Record a bash execution result in session history.
	 * Used by executeBash and by extensions that handle bash execution themselves.
	 */
	recordBashResult(command: string, result: BashResult, options?: { excludeFromContext?: boolean }): void {
		const bashMessage: BashExecutionMessage = {
			role: "bashExecution",
			command,
			output: result.output,
			exitCode: result.exitCode,
			cancelled: result.cancelled,
			truncated: result.truncated,
			fullOutputPath: result.fullOutputPath,
			timestamp: Date.now(),
			excludeFromContext: options?.excludeFromContext,
		};

		// If agent is streaming, defer adding to avoid breaking tool_use/tool_result ordering
		if (this.isStreaming) {
			// Queue for later - will be flushed on agent_end
			this._pendingBashMessages.push(bashMessage);
		} else {
			// Add to agent state immediately
			this.agent.state.messages.push(bashMessage);

			// Save to session
			this.sessionManager.appendMessage(bashMessage);
		}
	}

	/**
	 * Cancel running bash command.
	 */
	abortBash(): void {
		this._bashAbortController?.abort();
	}

	/** Whether a bash command is currently running */
	get isBashRunning(): boolean {
		return this._bashAbortController !== undefined;
	}

	/** Whether there are pending bash messages waiting to be flushed */
	get hasPendingBashMessages(): boolean {
		return this._pendingBashMessages.length > 0;
	}

	/**
	 * Flush pending bash messages to agent state and session.
	 * Called after agent turn completes to maintain proper message ordering.
	 */
	private _flushPendingBashMessages(): void {
		if (this._pendingBashMessages.length === 0) return;

		for (const bashMessage of this._pendingBashMessages) {
			// Add to agent state
			this.agent.state.messages.push(bashMessage);

			// Save to session
			this.sessionManager.appendMessage(bashMessage);
		}

		this._pendingBashMessages = [];
	}

	// =========================================================================
	// Session Management
	// =========================================================================

	/**
	 * Set a display name for the current session.
	 */
	setSessionName(name: string): void {
		this.sessionManager.appendSessionInfo(name);
		const event = { type: "session_info_changed", name: this.sessionManager.getSessionName() } as const;
		this._emit(event);
		void this._extensionRunner.emit(event);
	}

	// =========================================================================
	// Tree Navigation
	// =========================================================================

	/**
	 * Navigate to a different node in the session tree.
	 * Unlike fork() which creates a new session file, this stays in the same file.
	 *
	 * @param targetId The entry ID to navigate to
	 * @param options.summarize Whether user wants to summarize abandoned branch
	 * @param options.customInstructions Custom instructions for summarizer
	 * @param options.replaceInstructions If true, customInstructions replaces the default prompt
	 * @param options.label Label to attach to the branch summary entry
	 * @returns Result with editorText (if user message) and cancelled status
	 */
	async navigateTree(
		targetId: string,
		options: { summarize?: boolean; customInstructions?: string; replaceInstructions?: boolean; label?: string } = {},
	): Promise<{ editorText?: string; cancelled: boolean; aborted?: boolean; summaryEntry?: BranchSummaryEntry }> {
		const oldLeafId = this.sessionManager.getLeafId();

		// No-op if already at target
		if (targetId === oldLeafId) {
			return { cancelled: false };
		}

		// Model required for summarization
		if (options.summarize && !this.model) {
			throw new Error("No model available for summarization");
		}

		const targetEntry = this.sessionManager.getEntry(targetId);
		if (!targetEntry) {
			throw new Error(`Entry ${targetId} not found`);
		}

		// Collect entries to summarize (from old leaf to common ancestor)
		const { entries: entriesToSummarize, commonAncestorId } = collectEntriesForBranchSummary(
			this.sessionManager,
			oldLeafId,
			targetId,
		);

		// Prepare event data - mutable so extensions can override
		let customInstructions = options.customInstructions;
		let replaceInstructions = options.replaceInstructions;
		let label = options.label;

		const preparation: TreePreparation = {
			targetId,
			oldLeafId,
			commonAncestorId,
			entriesToSummarize,
			userWantsSummary: options.summarize ?? false,
			customInstructions,
			replaceInstructions,
			label,
		};

		// Set up abort controller for summarization
		this._branchSummaryAbortController = new AbortController();

		try {
			let extensionSummary: { summary: string; details?: unknown } | undefined;
			let fromExtension = false;

			// Emit session_before_tree event
			if (this._extensionRunner.hasHandlers("session_before_tree")) {
				const result = (await this._extensionRunner.emit({
					type: "session_before_tree",
					preparation,
					signal: this._branchSummaryAbortController.signal,
				})) as SessionBeforeTreeResult | undefined;

				if (result?.cancel) {
					return { cancelled: true };
				}

				if (result?.summary && options.summarize) {
					extensionSummary = result.summary;
					fromExtension = true;
				}

				// Allow extensions to override instructions and label
				if (result?.customInstructions !== undefined) {
					customInstructions = result.customInstructions;
				}
				if (result?.replaceInstructions !== undefined) {
					replaceInstructions = result.replaceInstructions;
				}
				if (result?.label !== undefined) {
					label = result.label;
				}
			}

			// Run default summarizer if needed
			let summaryText: string | undefined;
			let summaryDetails: unknown;
			if (options.summarize && entriesToSummarize.length > 0 && !extensionSummary) {
				const model = this.model!;
				const { apiKey, headers, env } = await this._getRequiredRequestAuth(model);
				const branchSummarySettings = this.settingsManager.getBranchSummarySettings();
				const result = await generateBranchSummary(entriesToSummarize, {
					model,
					apiKey,
					headers,
					env,
					signal: this._branchSummaryAbortController.signal,
					customInstructions,
					replaceInstructions,
					reserveTokens: branchSummarySettings.reserveTokens,
					streamFn: this.agent.streamFn,
				});
				if (result.aborted) {
					return { cancelled: true, aborted: true };
				}
				if (result.error) {
					throw new Error(result.error);
				}
				summaryText = result.summary;
				summaryDetails = {
					readFiles: result.readFiles || [],
					modifiedFiles: result.modifiedFiles || [],
				};
			} else if (extensionSummary) {
				summaryText = extensionSummary.summary;
				summaryDetails = extensionSummary.details;
			}

			// Determine the new leaf position based on target type
			let newLeafId: string | null;
			let editorText: string | undefined;

			if (targetEntry.type === "message" && targetEntry.message.role === "user") {
				// User message: leaf = parent (null if root), text goes to editor
				newLeafId = targetEntry.parentId;
				editorText = this._extractUserMessageText(targetEntry.message.content);
			} else if (targetEntry.type === "custom_message") {
				// Custom message: leaf = parent (null if root), text goes to editor
				newLeafId = targetEntry.parentId;
				editorText =
					typeof targetEntry.content === "string"
						? targetEntry.content
						: targetEntry.content
								.filter((c): c is { type: "text"; text: string } => c.type === "text")
								.map((c) => c.text)
								.join("");
			} else {
				// Non-user message: leaf = selected node
				newLeafId = targetId;
			}

			// Switch leaf (with or without summary)
			// Summary is attached at the navigation target position (newLeafId), not the old branch
			let summaryEntry: BranchSummaryEntry | undefined;
			if (summaryText) {
				// Create summary at target position (can be null for root)
				const summaryId = this.sessionManager.branchWithSummary(
					newLeafId,
					summaryText,
					summaryDetails,
					fromExtension,
				);
				summaryEntry = this.sessionManager.getEntry(summaryId) as BranchSummaryEntry;

				// Attach label to the summary entry
				if (label) {
					this.sessionManager.appendLabelChange(summaryId, label);
				}
			} else if (newLeafId === null) {
				// No summary, navigating to root - reset leaf
				this.sessionManager.resetLeaf();
			} else {
				// No summary, navigating to non-root
				this.sessionManager.branch(newLeafId);
			}

			// Attach label to target entry when not summarizing (no summary entry to label)
			if (label && !summaryText) {
				this.sessionManager.appendLabelChange(targetId, label);
			}

			// Update agent state
			const sessionContext = this.sessionManager.buildSessionContext();
			this.agent.state.messages = sessionContext.messages;
			this._restoreToolsFromTranscript(this._defaultToolModifiers);
			// Follow the active branch's file-history snapshots so /rewind targets
			// the navigated branch's checkpoint chain, not the previous one.
			this._fileHistory.restoreFromSnapshots(this.sessionManager.getFileHistorySnapshots());

			// Emit session_tree event
			await this._extensionRunner.emit({
				type: "session_tree",
				newLeafId: this.sessionManager.getLeafId(),
				oldLeafId,
				summaryEntry,
				fromExtension: summaryText ? fromExtension : undefined,
			});

			// Emit to custom tools

			return { editorText, cancelled: false, summaryEntry };
		} finally {
			this._branchSummaryAbortController = undefined;
			this._resolveIdleWaitIfIdle();
		}
	}

	/**
	 * Get all user messages from session for fork selector.
	 */
	getUserMessagesForForking(): Array<{ entryId: string; text: string }> {
		const entries = this.sessionManager.getEntries();
		const result: Array<{ entryId: string; text: string }> = [];

		for (const entry of entries) {
			if (entry.type !== "message") continue;
			if (entry.message.role !== "user") continue;

			const text = this._extractUserMessageText(entry.message.content);
			if (text) {
				result.push({ entryId: entry.id, text });
			}
		}

		return result;
	}

	private _extractUserMessageText(content: string | Array<{ type: string; text?: string }>): string {
		if (typeof content === "string") return content;
		if (Array.isArray(content)) {
			return content
				.filter((c): c is { type: "text"; text: string } => c.type === "text")
				.map((c) => c.text)
				.join("");
		}
		return "";
	}

	/**
	 * Ollama Cloud account usage and balance for /usage and the RPC client.
	 * Balance failure is non-fatal: usage is the primary report.
	 */
	async getCloudUsage(
		options: { range?: OllamaCloudUsageRange; groupByModel?: boolean; signal?: AbortSignal } = {},
	): Promise<{ usage: OllamaCloudUsageResponse; balance?: OllamaCloudBalanceResponse }> {
		const runtime = this._modelRuntime;
		const apiKey = runtime?.getProvider("ollama-cloud")
			? (await runtime.getAuth("ollama-cloud"))?.auth.apiKey
			: await this._modelRegistry.getApiKeyForProvider("ollama-cloud");
		if (!apiKey) {
			throw new Error("Ollama Cloud is not signed in. Run /login ollama-cloud or set OLLAMA_API_KEY.");
		}
		const usage = await fetchOllamaCloudUsage({
			apiKey,
			range: options.range,
			groupByModel: options.groupByModel,
			signal: options.signal,
		});
		const balance = await fetchOllamaCloudBalance({ apiKey, signal: options.signal }).catch(() => undefined);
		return { usage, balance };
	}

	/**
	 * Get session statistics.
	 */
	getSessionStats(): SessionStats {
		const state = this.state;
		const userMessages = state.messages.filter((m) => m.role === "user").length;
		const assistantMessages = state.messages.filter((m) => m.role === "assistant").length;
		const toolResults = state.messages.filter((m) => m.role === "toolResult").length;

		let toolCalls = 0;
		let totalInput = 0;
		let totalOutput = 0;
		let totalCacheRead = 0;
		let totalCacheWrite = 0;
		let totalCost = 0;

		for (const message of state.messages) {
			if (message.role === "assistant") {
				const assistantMsg = message as AssistantMessage;
				toolCalls += assistantMsg.content.filter((c) => c.type === "toolCall").length;
				totalInput += assistantMsg.usage.input;
				totalOutput += assistantMsg.usage.output;
				totalCacheRead += assistantMsg.usage.cacheRead;
				totalCacheWrite += assistantMsg.usage.cacheWrite;
				totalCost += assistantMsg.usage.cost.total;
			} else if (message.role === "toolResult" && message.usage) {
				// Usage of nested calls, such as a codemode script's model calls, is recorded on the tool result.
				totalInput += message.usage.input;
				totalOutput += message.usage.output;
				totalCacheRead += message.usage.cacheRead;
				totalCacheWrite += message.usage.cacheWrite;
				totalCost += message.usage.cost.total;
			}
		}

		return {
			sessionFile: this.sessionFile,
			sessionId: this.sessionId,
			userMessages,
			assistantMessages,
			toolCalls,
			toolResults,
			totalMessages: state.messages.length,
			tokens: {
				input: totalInput,
				output: totalOutput,
				cacheRead: totalCacheRead,
				cacheWrite: totalCacheWrite,
				total: totalInput + totalOutput + totalCacheRead + totalCacheWrite,
			},
			cost: totalCost,
			contextUsage: this.getContextUsage(),
		};
	}
	/**
	 * Run a sub-agent in-process (a nested agent loop). See ExtensionContext.runSubAgent.
	 *
	 * Builds a child Agent from the session's tool registry, filtered by the agent
	 * definition's allow/deny lists, with the definition's system prompt + model +
	 * maxTurns. The parent's stream function, auth, and permission hooks are shared
	 * by reference so an allow_always decision in the sub-agent persists across the
	 * parent's turn; prepareNextTurn is deliberately omitted (a sub-agent does not
	 * compact). maxTurns is enforced by aborting the child on the Nth turn_end.
	 */
	async runSubAgent(params: RunSubAgentParams): Promise<SubAgentRunResult> {
		const agentType = params.agentType ?? "general-purpose";
		const def = findAgent(agentType);
		if (params.agentType && !def) {
			return {
				agentType,
				finalText: `Unknown subagent_type "${params.agentType}". Available types are listed in the system prompt.`,
				toolUseCount: 0,
				turnCount: 0,
				warnings: [`unknown subagent_type: ${params.agentType}`],
			};
		}

		const systemPrompt = params.systemPrompt ?? def?.getSystemPrompt() ?? "";
		const availableNames = [...this._toolRegistry.keys()];
		const resolved = resolveAgentTools(
			{ tools: params.tools ?? def?.tools, disallowedTools: params.disallowedTools ?? def?.disallowedTools },
			availableNames,
		);
		const filteredTools = resolved.resolvedToolNames
			.map((name) => this._toolRegistry.get(name))
			.filter((t): t is AgentTool => t !== undefined);
		const warnings = resolved.invalidTools.length
			? [`invalid tools for "${agentType}": ${resolved.invalidTools.join(", ")}`]
			: undefined;

		const subModel =
			params.model ??
			(def?.model ? this._getAvailableModels().find((m) => m.id === def.model) : undefined) ??
			this.model;
		if (!subModel) {
			return { agentType, finalText: "No model available for sub-agent.", toolUseCount: 0, turnCount: 0, warnings };
		}

		const maxTurns = params.maxTurns ?? def?.maxTurns ?? 100;
		const parent = this.agent;
		const subAgent = new Agent({
			initialState: {
				systemPrompt,
				model: subModel,
				thinkingLevel: this.thinkingLevel,
				tools: filteredTools,
			},
			convertToLlm: parent.convertToLlm,
			transformContext: parent.transformContext,
			streamFn: parent.streamFn,
			getApiKey: parent.getApiKey,
			onPayload: parent.onPayload,
			onResponse: parent.onResponse,
			beforeToolCall:
				def?.permissionMode !== undefined
					? (this._createSubAgentBeforeToolCall(def.permissionMode) ?? parent.beforeToolCall)
					: parent.beforeToolCall,
			afterToolCall: parent.afterToolCall,
			transport: parent.transport,
			diffusion: parent.diffusion,
			toolExecution: parent.toolExecution,
		});

		const extractText = (msg: AgentMessage | undefined): string => {
			if (!msg || (msg as { role?: string }).role !== "assistant") return "";
			const content = (msg as { content?: unknown }).content;
			if (typeof content === "string") return content;
			if (Array.isArray(content)) {
				return content.map((c) => (typeof c === "string" ? c : ((c as { text?: string }).text ?? ""))).join("");
			}
			return "";
		};

		let turnCount = 0;
		let toolUseCount = 0;
		const onProgress = params.onProgress;
		const unsub = subAgent.subscribe((event) => {
			switch (event.type) {
				case "tool_execution_start":
					toolUseCount++;
					onProgress?.({ type: "tool_use_start", toolName: event.toolName });
					break;
				case "tool_execution_end":
					onProgress?.({ type: "tool_use_done", toolName: event.toolName, isError: event.isError });
					break;
				case "turn_end":
					turnCount++;
					onProgress?.({ type: "turn_complete", turnCount });
					if (turnCount >= maxTurns) subAgent.abort();
					break;
				case "message_end":
					if ((event.message as { role?: string }).role === "assistant") {
						const text = extractText(event.message);
						if (text) onProgress?.({ type: "text", text });
					}
					break;
			}
		});

		try {
			await subAgent.prompt([{ role: "user", content: params.prompt, timestamp: Date.now() }]);
		} catch {
			// maxTurns abort or stream error — fall through and extract whatever text we have
		} finally {
			unsub();
		}

		let finalText = "";
		for (let i = subAgent.state.messages.length - 1; i >= 0; i--) {
			const text = extractText(subAgent.state.messages[i]);
			if (text) {
				finalText = text;
				break;
			}
		}
		onProgress?.({ type: "completed", finalText, toolUseCount, turnCount });
		return { agentType, finalText, toolUseCount, turnCount, warnings };
	}
	private _subAgents = new Map<string, InProcessSubAgentRecord>();
	private _subAgentHandles = new Map<string, { abort: () => void; done: Promise<void> }>();
	private _subAgentListeners = new Set<(records: InProcessSubAgentRecord[]) => void>();
	private _subAgentNotifyTimer?: ReturnType<typeof setTimeout>;
	/** Turn-bound file-history checkpoints backing `/rewind`. */
	private _fileHistory = new FileHistory();
	/** Runs stale task-list GC at most once per process (see _gcTaskLists). */
	private static _taskGcDone = false;

	/**
	 * Delete task-list dirs untouched for older than the retention window
	 * (settings.taskRetentionDays, default 30; 0 disables). Once per process;
	 * this session's list is excluded, never GC'd even if stale.
	 */
	private _gcTaskLists(): void {
		if (AgentSession._taskGcDone) return;
		AgentSession._taskGcDone = true;
		const retention = this.settingsManager.getTaskRetentionDays();
		if (!retention || retention <= 0) return;
		// Fire-and-forget householding: failures are silently ignored (GC retry
		// happens on the next process start).
		void gcStaleTaskLists(retention, { exclude: [getTaskListId(this.sessionId)] });
	}
	private _pendingNotifications: string[] = [];
	/** Last-known status per background process id — drives completion notifications. */
	private _backgroundProcessStatuses = new Map<string, BackgroundProcessStatus>();
	/** Background process ids this session has already enqueued a notification for. */
	private _notifiedBackgroundProcessIds = new Set<string>();
	/** Unsubscribes the process-wide background-process store watcher (dispose). */
	private _unsubscribeBackgroundProcesses?: () => void;
	/** Sub-agents terminated by an explicit kill (viewer / kill_subagent tool) — their notes skip the wake. */
	private _killedSubAgentIds = new Set<string>();

	private _extractAssistantText(msg: AgentMessage | undefined): string {
		if (!msg || (msg as { role?: string }).role !== "assistant") return "";
		const content = (msg as { content?: unknown }).content;
		if (typeof content === "string") return content;
		if (Array.isArray(content)) {
			return content.map((c) => (typeof c === "string" ? c : ((c as { text?: string }).text ?? ""))).join("");
		}
		return "";
	}

	/**
	 * Start a sub-agent in the background (in-process, detached). Builds the nested
	 * agent the same way as {@link runSubAgent}, kicks off the run without awaiting,
	 * and returns the sub-agent id immediately. Progress is recorded for
	 * getSubAgent/listSubAgents/waitSubAgent/killSubAgent.
	 *
	 * With `isolation: "worktree"` the sub-agent runs inside a fresh git worktree
	 * (builtin tools are rebuilt against it; extension/MCP tools keep the parent
	 * cwd) and the worktree is removed on completion unless it has changes worth
	 * keeping, in which case record.worktreePath stays set so the completion
	 * notification surfaces where the work lives.
	 */
	runSubAgentBackground(params: RunSubAgentBackgroundParams): { id: string } {
		const { id } = params;
		const agentType = params.agentType ?? "general-purpose";
		const teammateName = params.name && params.teamName ? params.name : undefined;
		const def = findAgent(agentType);
		const now = Date.now();
		const record: InProcessSubAgentRecord = {
			id,
			agentType,
			status: "running",
			createdAt: now,
			startedAt: now,
			updatedAt: now,
			goal: deriveSubAgentGoal(params.prompt),
			prompt: params.prompt,
			systemPrompt: params.systemPrompt,
			tools: params.tools ?? def?.tools,
			disallowedTools: params.disallowedTools ?? def?.disallowedTools,
			finalText: undefined,
			toolUseCount: 0,
			turnCount: 0,
			timeline: [],
			detached: params.detached ?? false,
			isolation: params.isolation ?? "none",
			...(teammateName ? { teammateName } : {}),
			...(teammateName && params.teamName ? { teamName: params.teamName } : {}),
		};
		if (params.agentType && !def) {
			record.status = "failed";
			record.error = `Unknown subagent_type "${params.agentType}". Available types are listed in the system prompt.`;
			this._subAgents.set(id, record);
			this._notifySubAgents();
			return { id };
		}

		const systemPrompt = params.systemPrompt ?? def?.getSystemPrompt() ?? "";
		const availableNames = [...this._toolRegistry.keys()];
		const resolved = resolveAgentTools(
			{ tools: params.tools ?? def?.tools, disallowedTools: params.disallowedTools ?? def?.disallowedTools },
			availableNames,
		);
		if (resolved.invalidTools.length) record.error = `invalid tools: ${resolved.invalidTools.join(", ")}`;

		// Background output file: every progress event is appended as JSONL so
		// the parent (or the user) can Read/tail it mid-flight. Skipped for
		// in-memory sessions (no session directory on disk).
		const sessionDir = this.sessionManager.getSessionDir();
		const outputFile = sessionDir ? getTaskOutputPath(sessionDir, id) : undefined;
		record.outputFile = outputFile;

		// Team tools: build a SendMessage with the teammate's identity captured,
		// and keep team_create/team_delete out of a teammate's toolset (nesting
		// teams is forbidden). `worktree` rebuilds builtin tools against the
		// worktree cwd; otherwise the parent registry instances are reused.
		const isTeammate = teammateName !== undefined;
		const buildTools = (cwd: string, worktree: boolean): AgentTool[] =>
			resolved.resolvedToolNames
				.map((name): AgentTool | undefined => {
					if (name === "send_message") {
						return createSendMessageTool(teammateName);
					}
					if (isTeammate && (name === "team_create" || name === "team_delete")) {
						return undefined;
					}
					if (worktree && allToolNames.has(name as ToolName)) {
						try {
							return createTool(name as ToolName, cwd, {
								schedule: { getService: () => this._scheduleService },
								openTerminal: { getClient: () => this.getOpenTerminalClient() },
							});
						} catch {
							// Fall back to the registry tool below.
						}
					}
					return this._toolRegistry.get(name);
				})
				.filter((t): t is AgentTool => t !== undefined);

		const subModel =
			params.model ??
			(def?.model ? this._getAvailableModels().find((m) => m.id === def.model) : undefined) ??
			this.model;
		record.model = subModel?.id;
		record.modelProvider = subModel?.provider;
		if (!subModel) {
			record.status = "failed";
			record.error = record.error ?? "No model available for sub-agent.";
			this._subAgents.set(id, record);
			this._notifySubAgents();
			return { id };
		}

		const maxTurns = params.maxTurns ?? def?.maxTurns ?? 100;
		record.maxTurns = maxTurns;
		const parent = this.agent;
		this._subAgents.set(id, record);
		this._notifySubAgents();

		const onProgress = params.onProgress;
		const pushEvent = (ev: SubAgentProgressEvent) => {
			const compact: SubAgentProgressEvent =
				ev.type === "text"
					? {
							...ev,
							text:
								ev.text.length > MAX_SUBAGENT_TIMELINE_TEXT
									? `${ev.text.slice(0, MAX_SUBAGENT_TIMELINE_TEXT)}…`
									: ev.text,
						}
					: ev.type === "completed"
						? {
								...ev,
								finalText:
									ev.finalText.length > MAX_SUBAGENT_TIMELINE_TEXT
										? `${ev.finalText.slice(0, MAX_SUBAGENT_TIMELINE_TEXT)}…`
										: ev.finalText,
							}
						: ev;
			record.timeline.push(compact);
			if (record.timeline.length > MAX_SUBAGENT_TIMELINE_EVENTS) {
				record.timeline.splice(0, record.timeline.length - MAX_SUBAGENT_TIMELINE_EVENTS);
			}
			record.updatedAt = Date.now();
			this._scheduleSubAgentsNotify();
		};
		let turnCount = 0;
		let toolUseCount = 0;
		let totalTokens = 0;
		let inputTokens = 0;
		let outputTokens = 0;
		let subAgentRef: Agent | undefined;

		const done = (async () => {
			// Best-effort: create the .output file + write the started event. IO
			// failures never block the sub-agent run itself.
			if (outputFile) {
				await ensureTaskOutputFile(sessionDir, id)
					.then(() => appendTaskOutput(outputFile, { type: "started", agentType, prompt: params.prompt }))
					.catch(() => {});
			}

			// Agent Teams: register this sub-agent as an active teammate before
			// any work, so the lead can SendMessage it immediately. If the team
			// file is gone (deleted mid-flight), fall back to running detached.
			if (teammateName && params.teamName) {
				const registered = await addTeamMember(params.teamName, {
					agentId: formatAgentId(teammateName, params.teamName),
					name: teammateName,
					agentType,
					joinedAt: Date.now(),
					isActive: true,
				});
				if (!registered) {
					record.error = record.error
						? `${record.error}; team "${params.teamName}" missing on disk — teammate not registered`
						: `team "${params.teamName}" missing on disk — teammate not registered`;
				}
			}

			// Worktree isolation (easy-agent stage 20): create a fresh git worktree
			// and rebuild the builtin tools against it so the sub-agent's file
			// edits stay off the main working copy. Extension/MCP tools keep the
			// parent cwd (they capture it at registration). Falls back to no
			// isolation with a warning when outside a git repo or on failure.
			let worktreeInfo: WorktreeInfo | undefined;
			let filteredTools = buildTools(this._cwd, false);
			if (params.isolation === "worktree") {
				const baseCwd = this._cwd;
				try {
					worktreeInfo = await createAgentWorktree(`agent-${id}`, baseCwd);
					const worktreeCwd = worktreeInfo.worktreePath;
					record.worktreePath = worktreeInfo.worktreePath;
					record.worktreeBranch = worktreeInfo.worktreeBranch;
					record.updatedAt = Date.now();
					this._notifySubAgents();
					filteredTools = buildTools(worktreeCwd, true);
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					record.error = record.error
						? `${record.error}; worktree isolation failed (${message}); running without isolation`
						: `worktree isolation failed (${message}); running without isolation`;
					worktreeInfo = undefined;
					record.worktreePath = undefined;
					record.worktreeBranch = undefined;
					record.updatedAt = Date.now();
					this._notifySubAgents();
				}
			}

			// Killed while the worktree was being set up — stop before running.
			if (record.status !== "running") {
				if (worktreeInfo) {
					await this._cleanupSubAgentWorktree(record, worktreeInfo);
					this._notifySubAgents();
				}
				return;
			}

			// Wrap the parent's afterToolCall so each tool result is mirrored into
			// the .output file (with a truncated preview) while the parent hook
			// keeps running unchanged (permission decisions etc.).
			const parentAfterToolCall = parent.afterToolCall;
			const subAgent = new Agent({
				initialState: {
					systemPrompt,
					model: subModel,
					thinkingLevel: this.thinkingLevel,
					tools: filteredTools,
				},
				convertToLlm: parent.convertToLlm,
				transformContext: parent.transformContext,
				streamFn: parent.streamFn,
				getApiKey: parent.getApiKey,
				onPayload: parent.onPayload,
				onResponse: parent.onResponse,
				beforeToolCall:
					def?.permissionMode !== undefined
						? (this._createSubAgentBeforeToolCall(def.permissionMode) ?? parent.beforeToolCall)
						: parent.beforeToolCall,
				afterToolCall: outputFile
					? parentAfterToolCall
						? async (context: AfterToolCallContext, signal?: AbortSignal) => {
								void appendToolResultToOutput(outputFile, context);
								return parentAfterToolCall(context, signal);
							}
						: async (context: AfterToolCallContext) => {
								void appendToolResultToOutput(outputFile, context);
								return undefined;
							}
					: parentAfterToolCall,
				transport: parent.transport,
				diffusion: parent.diffusion,
				toolExecution: parent.toolExecution,
			});
			subAgentRef = subAgent;
			const unsub = subAgent.subscribe((event) => {
				switch (event.type) {
					case "tool_execution_start":
						toolUseCount++;
						// Commit to the record live so the inline agents panel and the
						// running-tasks viewer show progress while the sub-agent runs
						// (the completion block below only runs at the end).
						record.toolUseCount = toolUseCount;
						{
							const ev: SubAgentProgressEvent = { type: "tool_use_start", toolName: event.toolName };
							onProgress?.(ev);
							pushEvent(ev);
							if (outputFile) void appendTaskOutput(outputFile, { type: "tool_use", toolName: event.toolName });
						}
						break;
					case "tool_execution_end":
						record.lastToolName = event.toolName;
						{
							const resultInfo = summarizeToolResult(event.result);
							const ev: SubAgentProgressEvent = {
								type: "tool_use_done",
								toolName: event.toolName,
								isError: event.isError,
								...resultInfo,
							};
							onProgress?.(ev);
							pushEvent(ev);
						}
						break;
					case "turn_end":
						turnCount++;
						record.turnCount = turnCount;
						{
							const usage = event.usage;
							if (usage) {
								totalTokens += usage.totalTokens;
								inputTokens += usage.input;
								outputTokens += usage.output;
								record.totalTokens = totalTokens;
								record.inputTokens = inputTokens;
								record.outputTokens = outputTokens;
								if (outputFile)
									void appendTaskOutput(outputFile, {
										type: "turn_usage",
										inputTokens: usage.input,
										outputTokens: usage.output,
										totalTokens: usage.totalTokens,
										turn: turnCount,
									});
							}
							const ev: SubAgentProgressEvent = {
								type: "turn_complete",
								turnCount,
								...(usage
									? {
											usage: {
												inputTokens: usage.input,
												outputTokens: usage.output,
												totalTokens: usage.totalTokens,
											},
										}
									: {}),
							};
							onProgress?.(ev);
							pushEvent(ev);
							if (turnCount >= maxTurns) subAgent.abort();
						}
						break;
					case "message_end":
						if ((event.message as { role?: string }).role === "assistant") {
							const text = this._extractAssistantText(event.message);
							if (text) {
								const ev: SubAgentProgressEvent = { type: "text", text };
								onProgress?.(ev);
								pushEvent(ev);
								if (outputFile)
									void appendTaskOutput(outputFile, { type: "text", text: truncateSubagentResult(text) });
							}
						}
						break;
				}
			});

			try {
				let promptText = params.prompt;
				const isTeammate = Boolean(teammateName && params.teamName);
				if (teammateName && params.teamName) {
					const mailbox = await drainUnreadMessages(teammateName, params.teamName);
					const attachment = formatMailboxAttachment(mailbox);
					promptText = attachment ? `${attachment}\n\n${params.prompt}` : params.prompt;
				}
				await subAgent.prompt([{ role: "user", content: promptText, timestamp: Date.now() }]);

				// easy-agent parity: named teammates pick up mail sent mid-run. After
				// each turn chain ends, drain the inbox; unread messages wake the
				// teammate for another turn until the box is empty (or the turn
				// budget is spent — mail left unread stays for inspection).
				if (isTeammate) {
					while (turnCount < maxTurns) {
						const moreMail = await drainUnreadMessages(teammateName!, params.teamName!);
						if (moreMail.length === 0) break;
						record.updatedAt = Date.now();
						this._notifySubAgents();
						await subAgent.prompt([
							{
								role: "user",
								content: formatMailboxAttachment(moreMail),
								timestamp: Date.now(),
							},
						]);
					}
				}
				record.status = "completed";
			} catch {
				// killSubAgent pushes an `aborted` timeline event before aborting the
				// prompt, so detect a killed run that way (record.status is narrowed
				// to "running" here by the earlier early-return guard).
				const wasKilled = record.timeline.some((e) => e.type === "aborted");
				record.status = wasKilled ? "killed" : "failed";
			} finally {
				let finalText = "";
				for (let i = subAgent.state.messages.length - 1; i >= 0; i--) {
					const text = this._extractAssistantText(subAgent.state.messages[i]);
					if (text) {
						finalText = text;
						break;
					}
				}
				record.finalText = finalText;
				record.turnCount = turnCount;
				record.toolUseCount = toolUseCount;
				record.totalTokens = totalTokens;
				record.inputTokens = inputTokens;
				record.outputTokens = outputTokens;
				record.updatedAt = Date.now();
				const completedEvent: SubAgentProgressEvent = {
					type: "completed",
					finalText,
					toolUseCount,
					turnCount,
				};
				onProgress?.(completedEvent);
				record.timeline.push({
					...completedEvent,
					finalText:
						completedEvent.finalText.length > MAX_SUBAGENT_TIMELINE_TEXT
							? `${completedEvent.finalText.slice(0, MAX_SUBAGENT_TIMELINE_TEXT)}…`
							: completedEvent.finalText,
				});
				if (record.timeline.length > MAX_SUBAGENT_TIMELINE_EVENTS) {
					record.timeline.splice(0, record.timeline.length - MAX_SUBAGENT_TIMELINE_EVENTS);
				}
				if (outputFile)
					void appendTaskOutput(outputFile, {
						type: "completed",
						reason: record.status,
						finalText: truncateSubagentResult(finalText),
						durationMs: Date.now() - record.startedAt,
						totalTokens,
						toolUseCount,
					});
				unsub();
				if (worktreeInfo) {
					await this._cleanupSubAgentWorktree(record, worktreeInfo);
				}
				if (teammateName && params.teamName) {
					await setMemberActive(params.teamName, teammateName, false).catch(() => {});
				}
				this._notifySubAgents();
				if (params.notifyOnComplete !== false) {
					this._enqueueSubAgentNotification(record);
					if (!this._killedSubAgentIds.has(id)) this._scheduleSubAgentWake();
				}
			}
		})();
		this._subAgentHandles.set(id, { abort: () => subAgentRef?.abort(), done });
		return { id };
	}

	/**
	 * Remove a sub-agent worktree unless it has uncommitted changes or new
	 * commits worth keeping. Fail-closed: any error keeps the worktree (and
	 * record.worktreePath) so the work stays recoverable.
	 */
	private async _cleanupSubAgentWorktree(record: InProcessSubAgentRecord, info: WorktreeInfo): Promise<void> {
		try {
			const dirty = await hasWorktreeChanges(info.worktreePath, info.headCommit);
			if (!dirty) {
				await removeAgentWorktree(info);
				record.worktreePath = undefined;
				record.worktreeBranch = undefined;
			}
		} catch {
			// Fail-closed: keep the worktree.
		}
	}

	/** Get a snapshot of a background sub-agent record by id. */
	getSubAgent(id: string): InProcessSubAgentRecord | undefined {
		const record = this._subAgents.get(id);
		return record ? { ...record } : undefined;
	}

	/** List snapshot records of all background sub-agents. */
	listSubAgents(): InProcessSubAgentRecord[] {
		return [...this._subAgents.values()].map((record) => ({ ...record }));
	}

	/** Remove a settled sub-agent record from the live store. */
	removeSubAgent(id: string): boolean {
		const record = this._subAgents.get(id);
		if (!record || record.status === "running") return false;
		this._subAgents.delete(id);
		this._subAgentHandles.delete(id);
		this._notifySubAgents();
		return true;
	}

	/** Block until a background sub-agent settles (or timeout), then return its snapshot. */
	async waitSubAgent(id: string, timeoutMs?: number): Promise<InProcessSubAgentRecord | undefined> {
		const handle = this._subAgentHandles.get(id);
		const record = this._subAgents.get(id);
		if (!record) return undefined;
		if (record.status !== "running") return { ...record };
		if (handle) {
			if (timeoutMs && timeoutMs > 0) {
				await Promise.race([handle.done, new Promise<void>((resolve) => setTimeout(resolve, timeoutMs))]);
			} else {
				await handle.done;
			}
		}
		const updated = this._subAgents.get(id);
		return updated ? { ...updated } : undefined;
	}

	/** Abort a background sub-agent by id. */
	killSubAgent(id: string, reason?: string): InProcessSubAgentRecord | undefined {
		const handle = this._subAgentHandles.get(id);
		const record = this._subAgents.get(id);
		if (!record) return undefined;
		if (handle) handle.abort();
		record.status = "killed";
		record.error = reason ?? "killed";
		record.updatedAt = Date.now();
		record.timeline.push({ type: "aborted" });
		this._notifySubAgents();
		// Whoever issued the kill (the user via the task viewer, or the agent
		// via the kill_subagent tool) already knows the outcome — suppress the
		// completion wake. The queued note still stamps onto the next submit.
		this._killedSubAgentIds.add(id);
		return { ...record };
	}

	/**
	 * Subscribe to live changes in the in-process sub-agent store.
	 *
	 * The listener receives a fresh snapshot of all sub-agent records (with a
	 * deep-copied `timeline`) on every progress event and status transition,
	 * including immediately on subscribe. Used by the TUI to render live
	 * sub-agent progress cards. Returns an unsubscribe function.
	 */
	subscribeSubAgents(listener: (records: InProcessSubAgentRecord[]) => void): () => void {
		this._subAgentListeners.add(listener);
		this._notifySubAgents();
		return () => {
			this._subAgentListeners.delete(listener);
		};
	}

	private _scheduleSubAgentsNotify(): void {
		if (this._subAgentNotifyTimer) return;
		this._subAgentNotifyTimer = setTimeout(() => {
			this._subAgentNotifyTimer = undefined;
			this._notifySubAgents();
		}, SUBAGENT_NOTIFY_INTERVAL_MS);
		this._subAgentNotifyTimer.unref?.();
	}

	private _notifySubAgents(): void {
		if (this._subAgentNotifyTimer) {
			clearTimeout(this._subAgentNotifyTimer);
			this._subAgentNotifyTimer = undefined;
		}
		const records = [...this._subAgents.values()].map((record) => ({
			...record,
			timeline: [...record.timeline],
		}));
		for (const listener of this._subAgentListeners) {
			listener(records);
		}
		// Mirror the snapshot as a session event so RPC clients (the desktop)
		// can render live sub-agent state without polling.
		this._emit({ type: "subagents_update", agents: records });
	}

	drainPendingNotifications(): string[] {
		const notes = this._pendingNotifications;
		this._pendingNotifications = [];
		return notes;
	}

	/**
	 * Schedule a deferred wake for pending sub-agent notifications.
	 *
	 * Deferred because `agent_end` listeners run before the underlying agent
	 * clears its streaming state (`finishRun()`), so an immediate check would
	 * always see the session as busy. A macrotask hop re-checks once idle.
	 */
	private _subAgentWakeTimer?: ReturnType<typeof setTimeout>;
	private _subAgentWakeInFlight = false;
	/** True after a user-initiated abort until the next user prompt; suppresses automatic <task-notification> wake turns. */
	private _userStopped = false;
	/** Timestamp until which wake attempts are suppressed after a failed prompt. */
	private _subAgentWakeBackoffUntil = 0;

	private _scheduleSubAgentWake(): void {
		if (this._userStopped) return;
		if (this._subAgentWakeTimer) return;
		this._subAgentWakeTimer = setTimeout(() => {
			this._subAgentWakeTimer = undefined;
			this._wakeForPendingSubAgentNotes();
		}, 0);
	}

	/**
	 * Stop the notification wake loop and drop pending notes. Used on dispose:
	 * a disposed session must not keep retrying a wake prompt nobody will read.
	 */
	private _stopWakeLoop(): void {
		if (this._subAgentWakeTimer) {
			clearTimeout(this._subAgentWakeTimer);
			this._subAgentWakeTimer = undefined;
		}
		this._subAgentWakeInFlight = false;
		this._subAgentWakeBackoffUntil = 0;
		this._pendingNotifications = [];
	}

	/**
	 * Push pending background sub-agent notifications into the main loop as a
	 * turn, so the model relays finished work without waiting for the user to
	 * type or poll (easy-agent <task-notification> parity).
	 *
	 * While a turn is streaming the notifications stay queued: the next user
	 * submit stamps them onto the input (interactive mode), and the following
	 * agent_end wakes for anything that lingers.
	 */
	private _wakeForPendingSubAgentNotes(): void {
		if (this._userStopped) return;
		if (this.isStreaming || this.isCompacting || this._subAgentWakeInFlight) return;
		// A failing wake (no model/auth yet) backs off; retry attempts scheduled
		// before the backoff window elapsed return early here.
		if (Date.now() < this._subAgentWakeBackoffUntil) return;
		if (this._pendingNotifications.length === 0) return;
		const notes = this.drainPendingNotifications();
		if (notes.length === 0) return;
		const text = [
			"<task-notification>",
			...notes,
			"</task-notification>",
			"Background task results above — report the findings to the user in your reply.",
		].join("\n\n");
		this._subAgentWakeInFlight = true;
		void this.prompt(text, { expandPromptTemplates: false, streamingBehavior: "followUp" })
			.catch(() => {
				// Keep the notifications for the next user submit or wake attempt.
				// Back off briefly so a persistently failing prompt (no auth, no
				// model) cannot spin the wake loop hot.
				this._pendingNotifications.unshift(...notes);
				this._subAgentWakeBackoffUntil = Date.now() + 2_000;
				this._subAgentWakeTimer ??= setTimeout(() => {
					this._subAgentWakeTimer = undefined;
					this._wakeForPendingSubAgentNotes();
				}, 2_000);
			})
			.finally(() => {
				this._subAgentWakeInFlight = false;
				// A sub-agent spawned during the wake turn may have finished meanwhile.
				this._scheduleSubAgentWake();
			});
	}

	private _enqueueSubAgentNotification(record: InProcessSubAgentRecord): void {
		this._pendingNotifications.push(this._formatSubAgentNotification(record));
	}

	/**
	 * Watch background bash-process store transitions. A process leaving the
	 * "running" state (done/error/killed — by exit, timeout, or a user kill
	 * from the task viewer) enqueues a task notification and schedules the
	 * same wake used for detached sub-agents, so the model learns the
	 * outcome instead of waiting for the user to paste output.
	 */
	private _handleBackgroundProcessUpdate(id: string, record: BackgroundProcessRecord | undefined): void {
		const previous = this._backgroundProcessStatuses.get(id);
		if (!record) {
			this._backgroundProcessStatuses.delete(id);
			return;
		}
		this._backgroundProcessStatuses.set(id, record.status);
		// Only the owning session notifies: the store is process-wide, so every
		// coexisting session (parked runtimes, office coworker sessions, SDK
		// sessions) receives this event, and each of them treating a terminal
		// transition as freshly-terminated enqueued the same notification and
		// fired its own wake turn.
		const justTerminated =
			previous === "running" && record.status !== "running" && record.ownerSessionId === this.sessionId;
		if (justTerminated && !this._notifiedBackgroundProcessIds.has(id)) {
			this._notifiedBackgroundProcessIds.add(id);
			this._pendingNotifications.push(this._formatBackgroundProcessNotification(record));
			// "killed" is only set by the interactive viewer's kill action — the
			// user already knows, so don't spend a dedicated wake turn. The note
			// still rides along on the user's next submission (zero cost).
			if (record.status !== "killed") this._scheduleSubAgentWake();
		}
	}

	private _formatBackgroundProcessNotification(record: BackgroundProcessRecord): string {
		const elapsed = formatDuration((record.endedAt ?? Date.now()) - record.startedAt);
		const statusLabel =
			record.status === "killed" ? "was killed" : record.status === "error" ? "failed" : "completed";
		const exit = record.exitCode !== undefined ? ` (exit code ${record.exitCode})` : "";
		const header = `Background process \`$ ${record.command}\` ${statusLabel}${exit} after ${elapsed}`;
		const meta: string[] = [];
		if (record.totalLines > 0) meta.push(`${record.totalLines} line${record.totalLines === 1 ? "" : "s"}`);
		if (record.totalBytes > 0) {
			const kb = record.totalBytes >= 1024 ? `${(record.totalBytes / 1024).toFixed(1)}KB` : `${record.totalBytes}B`;
			meta.push(kb);
		}
		const tail = record.output.trim();
		const body = meta.length > 0 ? `\n${meta.join(" · ")}` : "";
		const output = tail ? `\nOutput tail:\n${tail}` : "";
		const log = record.fullOutputPath ? `\nFull output: ${record.fullOutputPath}` : "";
		return `${header}${body}${output}${log}`;
	}

	private _formatSubAgentNotification(record: InProcessSubAgentRecord): string {
		const elapsed = formatDuration(Date.now() - record.startedAt);
		const parts: string[] = [`Background subagent "${record.id}" (${record.agentType}) ${record.status}`];
		if (record.toolUseCount > 0) parts.push(`${record.toolUseCount} tool uses`);
		if (record.totalTokens && record.totalTokens > 0) parts.push(`${record.totalTokens} tokens`);
		if (record.turnCount > 0) parts.push(`${record.turnCount} turns`);
		parts.push(elapsed);
		const body = record.finalText ? truncateSubagentResult(record.finalText).trim() : record.error;
		const worktree = record.worktreePath
			? `\nWorktree kept at: ${record.worktreePath} (${record.worktreeBranch})`
			: "";
		const output = record.outputFile ? `\nFull transcript: ${record.outputFile}` : "";
		return `[${parts.join(", ")}]\n${body ?? ""}${worktree}${output}`;
	}

	getContextUsage(): ContextUsage | undefined {
		const model = this.model;
		if (!model) return undefined;

		const contextWindow = model.contextWindow ?? 0;
		if (contextWindow <= 0) return undefined;

		// After compaction, the last assistant usage reflects pre-compaction context size.
		// We can only trust usage from an assistant that responded after the latest compaction.
		// If no such assistant exists, context token count is unknown until the next LLM response.
		const branchEntries = this.sessionManager.getBranch();
		const latestCompaction = getLatestCompactionEntry(branchEntries);

		if (latestCompaction) {
			// Check if there's a valid assistant usage after the compaction boundary
			const compactionIndex = branchEntries.lastIndexOf(latestCompaction);
			let hasPostCompactionUsage = false;
			for (let i = branchEntries.length - 1; i > compactionIndex; i--) {
				const entry = branchEntries[i];
				if (entry.type === "message" && entry.message.role === "assistant") {
					const assistant = entry.message;
					if (assistant.stopReason !== "aborted" && assistant.stopReason !== "error") {
						const contextTokens = calculateContextTokens(assistant.usage);
						if (contextTokens > 0) {
							hasPostCompactionUsage = true;
							break;
						}
					}
				}
			}

			if (!hasPostCompactionUsage) {
				return { tokens: null, contextWindow, percent: null };
			}
		}

		const estimate = estimateContextTokens(this.messages);
		const percent = (estimate.tokens / contextWindow) * 100;

		return {
			tokens: estimate.tokens,
			contextWindow,
			percent,
		};
	}

	/**
	 * Export session to HTML.
	 * @param outputPath Optional output path (defaults to session directory)
	 * @returns Path to exported file
	 */
	async exportToHtml(outputPath?: string): Promise<string> {
		const configuredThemeName = this.settingsManager.getTheme();
		const themeName = configuredThemeName && getThemeByName(configuredThemeName) ? configuredThemeName : undefined;

		// Create tool renderer if we have an extension runner (for custom tool HTML rendering)
		const toolRenderer: ToolHtmlRenderer = createToolHtmlRenderer({
			getToolDefinition: (name) => this.getToolDefinition(name),
			theme,
			cwd: this.sessionManager.getCwd(),
		});

		return await exportSessionToHtml(this.sessionManager, this.state, {
			outputPath,
			themeName,
			toolRenderer,
		});
	}

	/**
	 * Export the current session branch to a JSONL file.
	 * Writes the session header followed by all entries on the current branch path.
	 * @param outputPath Target file path. If omitted, generates a timestamped file in cwd.
	 * @returns The resolved output file path.
	 */
	exportToJsonl(outputPath?: string): string {
		const filePath = resolvePath(
			outputPath ?? `session-${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`,
			process.cwd(),
		);
		const dir = dirname(filePath);
		if (!existsSync(dir)) {
			mkdirSync(dir, { recursive: true });
		}

		const header: SessionHeader = {
			type: "session",
			version: CURRENT_SESSION_VERSION,
			id: this.sessionManager.getSessionId(),
			timestamp: new Date().toISOString(),
			cwd: this.sessionManager.getCwd(),
		};

		const branchEntries = this.sessionManager.getBranch();
		const lines = [JSON.stringify(header)];

		// Re-chain parentIds to form a linear sequence
		let prevId: string | null = null;
		for (const entry of branchEntries) {
			const linear = { ...entry, parentId: prevId };
			// Exported files leave the machine: scrub credential shapes first.
			lines.push(redactSecrets(JSON.stringify(linear)).text);
			prevId = entry.id;
		}

		writeFileSync(filePath, `${lines.join("\n")}\n`);
		return filePath;
	}

	// =========================================================================
	// Utilities
	// =========================================================================

	/**
	 * Get text content of the last assistant reply.
	 * Useful for /copy command.
	 * @returns Text content, or undefined if no assistant message exists or the last reply has no text
	 */
	getLastAssistantText(): string | undefined {
		const lastAssistant = this.messages
			.slice()
			.reverse()
			.find((m) => {
				if (m.role !== "assistant") return false;
				const msg = m as AssistantMessage;
				// Skip messages without text from a turn that did not end normally: aborted, failed or only
				// calling tools (#12119). A reply that ended normally stays the last reply even without text.
				if (msg.stopReason !== "stop" && !msg.content.some((c) => c.type === "text" && c.text.trim())) return false;
				return true;
			});

		if (!lastAssistant) return undefined;

		let text = "";
		for (const content of (lastAssistant as AssistantMessage).content) {
			if (content.type === "text") {
				text += content.text;
			}
		}

		return text.trim() || undefined;
	}

	// =========================================================================
	// Extension System
	// =========================================================================

	createReplacedSessionContext(): ReplacedSessionContext {
		const context = Object.defineProperties(
			{},
			Object.getOwnPropertyDescriptors(this._extensionRunner.createCommandContext()),
		) as ReplacedSessionContext;
		context.sendMessage = (message, options) => this.sendCustomMessage(message, options);
		context.sendUserMessage = (content, options) => this.sendUserMessage(content, options);
		return context;
	}

	/**
	 * Check if extensions have handlers for a specific event type.
	 */
	hasExtensionHandlers(eventType: string): boolean {
		return this._extensionRunner.hasHandlers(eventType);
	}

	/**
	 * Get the extension runner (for setting UI context and error handlers).
	 */
	get extensionRunner(): ExtensionRunner {
		return this._extensionRunner;
	}
}
