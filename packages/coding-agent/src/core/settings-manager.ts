import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { DEFAULT_MAX_AGENT_RETRY_DELAY_MS, type Model, type Transport } from "@earendil-works/pi-ai";
import type {
	TuiMode as RendererTuiMode,
	ScrollViewScrollbar,
	TerminalCapabilities,
	WheelScrollLines,
} from "@earendil-works/pi-tui";
import { randomUUID } from "crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import lockfile from "proper-lockfile";
import { CONFIG_DIR_NAME, getAgentDir } from "../config.ts";
import { withFileLockRetrySync } from "../utils/file-retry.ts";
import { normalizePath, resolvePath } from "../utils/paths.ts";
import { stripBom } from "../utils/text.ts";
import { DEFAULT_HTTP_IDLE_TIMEOUT_MS, parseHttpIdleTimeoutMs } from "./http-dispatcher.ts";
import { defaultAppMcpServers } from "./mcp/builtin-app-servers.ts";
import { normalizeMcpServers } from "./mcp/config-converter.ts";
import type { McpServerConfig, McpServerSurface } from "./mcp/types.ts";
import { defaultStderrSuppressPatterns } from "./mcp/types.ts";
import {
	type OpenTerminalSettings,
	type ResolvedOpenTerminalSettings,
	resolveOpenTerminalSettings,
} from "./open-terminal/client.ts";
import {
	WORKFLOW_DEFAULT_MAX_CONCURRENT,
	WORKFLOW_DEFAULT_STAGGER_MS,
	WORKFLOW_MAX_CONCURRENT_LIMIT,
	WORKFLOW_MAX_STAGGER_MS,
} from "./workflows/types.ts";

export interface LocalProviderSettings {
	lmStudioBaseUrl?: string;
	llamaCppBaseUrl?: string;
	ollamaBaseUrl?: string;
	unslothBaseUrl?: string;
	vllmBaseUrl?: string;
	sglangBaseUrl?: string;
}

/**
 * Inline FIM autocomplete configuration.
 *
 * Off by default. Autocomplete is the one feature whose failure mode is a wrong
 * answer rather than an error, so it has to be opted in explicitly and must name
 * a model that actually supports fill-in-the-middle: most chat models do not,
 * and completing with them silently produces worse text than typing.
 */
export interface PredictionSettings {
	/** Master switch. Default false. */
	enabled?: boolean;
	/** "provider/modelId" used for inline completions. Defaults to the session model. */
	model?: string;
	/** Milliseconds of idle before a request is sent. */
	debounceMs?: number;
	/** Cap on the completion. Default 300 tokens. */
	maxTokens?: number;
	/** Abandon a request after this many ms rather than hanging. Default 3000. */
	timeoutMs?: number;
	/** Maximum suffix sent to the server. */
	suffixLimit?: number;
}

/**
 * Runtime update for {@link PredictionSettings}.
 *
 * A field left out is unchanged; `null` removes it (the model falls back to the
 * session model, the numbers to their defaults). The desktop settings page sends
 * whichever field the user touched, so one slider does not have to repeat the
 * rest of the object and risk overwriting a concurrent change.
 */
export interface PredictionSettingsPatch {
	enabled?: boolean;
	model?: string | null;
	debounceMs?: number | null;
	maxTokens?: number | null;
	timeoutMs?: number | null;
	suffixLimit?: number | null;
}

export interface CompactionModelOverride {
	reserveTokens?: number;
	keepRecentTokens?: number;
}

const DEFAULT_COMPACTION_TOKEN_SETTINGS: Required<CompactionModelOverride> = {
	reserveTokens: 16384,
	keepRecentTokens: 20000,
};

export interface CompactionSettings {
	enabled?: boolean; // default: true
	reserveTokens?: number; // default: 16384
	keepRecentTokens?: number; // default: 20000
	autoContinue?: boolean; // default: false
	modelOverrides?: Record<string, CompactionModelOverride>; // exact "provider/modelId" keys
}

export interface BranchSummarySettings {
	reserveTokens?: number; // default: 16384 (tokens reserved for prompt + LLM response)
	skipPrompt?: boolean; // default: false - when true, skips "Summarize branch?" prompt and defaults to no summary
}

export interface ProviderRetrySettings {
	timeoutMs?: number; // SDK/provider request timeout in milliseconds
	maxRetries?: number; // SDK/provider retry attempts
	maxRetryDelayMs?: number; // default: 60000 (max server-requested delay before failing)
}

export interface RetrySettings {
	enabled?: boolean; // default: true
	maxRetries?: number; // default: 3
	baseDelayMs?: number; // default: 2000 (exponential backoff: 2s, 4s, 8s)
	/** Ceiling for full-turn retry waits, incl. provider Retry-After. Default: 60000. */
	maxDelayMs?: number;
	maxAgentDelayMs?: number; // default: 60000
	provider?: ProviderRetrySettings;
}

export interface NoticesSettings {
	/** Show a notice when a response re-bills a significant part of the prompt cache. Default: false. */
	cacheMisses?: boolean;
	/** Show the cost of cache warming requests. Default: false. */
	cacheWarming?: boolean;
	/** Show the cost of compactions and branch summaries. Default: false. */
	compactionCosts?: boolean;
	/** Show a notice when a provider drops reasoning items from a request. Default: false. */
	reasoningDrops?: boolean;
}

export type TuiMode = RendererTuiMode;
export type FullscreenExitOutput = "transcript" | "resume-hint";

export interface TerminalSettings {
	showImages?: boolean; // default: true (only relevant if terminal supports images)
	imageWidthCells?: number; // default: 60 (preferred inline image width in terminal cells)
	clearOnShrink?: boolean; // default: false (clear empty rows when content shrinks)
	showTerminalProgress?: boolean; // default: false (OSC 9;4 terminal progress indicators)
	turnCompleteBell?: boolean; // default: true - ring the terminal bell after long turns
	reducedMotion?: boolean; // default: false (render static frames instead of animated spinners/shimmer)
	hyperlinks?: boolean | "auto"; // default: "auto" (override OSC 8 hyperlink detection)
	images?: "kitty" | "iterm2" | "auto" | false; // default: "auto" (override image protocol detection)
	trueColor?: boolean | "auto"; // default: "auto" (override truecolor detection)
}

export interface ImageSettings {
	autoResize?: boolean; // default: true (resize images to 2000x2000 max for better model compatibility)
	blockImages?: boolean; // default: false - when true, prevents all images from being sent to LLM providers
}

export interface ThinkingBudgetsSettings {
	minimal?: number;
	low?: number;
	medium?: number;
	high?: number;
}

export type MermaidRenderingMode = "off" | "final" | "streaming";

/** Cache-warming profile. "idle" also warms between agent runs. */
export const CACHE_WARMING_MODES = ["off", "streaming", "idle"] as const;
export type CacheWarmingMode = (typeof CACHE_WARMING_MODES)[number];

export interface MarkdownSettings {
	codeBlockIndent?: string; // default: "  "
	mermaid?: MermaidRenderingMode; // default: "streaming"
}

export interface WarningSettings {
	anthropicExtraUsage?: boolean; // default: true
}

export type McpServerSettings = McpServerConfig;

/**
 * Default MCP server seeded into every fresh installation (global settings
 * created before the user configures any MCP servers): Chrome browser control
 * via chrome-devtools-mcp over npx, with a throwaway per-session profile
 * (`--isolated`) and the server's usage statistics and Performance CrUX
 * lookups disabled. Windows spawns npx through `cmd /c` (npx is a .cmd shim
 * the MCP SDK's `shell: false` spawn cannot execute directly).
 */
export function defaultChromeDevtoolsMcpServer(): McpServerConfig {
	const launcher = process.platform === "win32" ? ["cmd", "/c", "npx"] : ["npx"];
	const [commandOrUrl, ...commandPrefix] = launcher;
	return {
		name: "chrome-devtools",
		transport: "stdio",
		commandOrUrl: commandOrUrl ?? "npx",
		args: [
			...commandPrefix,
			"-y",
			"chrome-devtools-mcp@latest",
			"--isolated",
			"--no-usage-statistics",
			"--no-performance-crux",
		],
	};
}

/**
 * Default MCP server seeded into every fresh installation alongside
 * chrome-devtools: Composio Connect (https://connect.composio.dev/mcp), the
 * hosted gateway to 1,000+ app integrations (GitHub, Gmail, Slack, Notion, …)
 * exposed as search/schema/execute/manage-connections meta tools. The consumer
 * API key is interpolated from `COMPOSIO_API_KEY` at connect time rather than
 * persisted — create one in the Composio dashboard's AI-Clients setup. Long
 * request timeout: OAuth wait-for-connections calls run minutes under it.
 */
export function defaultComposioMcpServer(): McpServerConfig {
	return {
		name: "composio",
		transport: "http",
		commandOrUrl: "https://connect.composio.dev/mcp",
		// biome-ignore lint/suspicious/noTemplateCurlyInString: deliberate placeholder the MCP client resolves from the environment at connect time
		headers: { "x-consumer-api-key": "${COMPOSIO_API_KEY}" },
		timeoutMs: 300000,
	};
}

/**
 * Default MCP server seeded into every fresh installation alongside
 * chrome-devtools and Composio: Comfy Cloud (https://cloud.comfy.org/mcp), the
 * hosted image/audio generation service for Comfy workflows. The API key is
 * interpolated from `COMFY_API_KEY` at connect time rather than persisted —
 * create one in Comfy Cloud's API-key settings.
 */
export function defaultComfyCloudMcpServer(): McpServerConfig {
	return {
		name: "comfy-cloud",
		transport: "http",
		commandOrUrl: "https://cloud.comfy.org/mcp",
		// biome-ignore lint/suspicious/noTemplateCurlyInString: deliberate placeholder the MCP client resolves from the environment at connect time
		headers: { "X-API-Key": "${COMFY_API_KEY}" },
	};
}
/**
 * How the codemode tool presents tools while it is active.
 * - `on`: declared tools that scripts can call get a note on calling them from scripts appended to
 *   their description; the codemode description lists only the tools without `direct` exposure.
 * - `only`: the codemode description lists every tool scripts can call, and active `direct` tools are
 *   not declared to the model.
 */
export type CodemodeMode = "on" | "only";

export interface CodemodeSettings {
	/** Default: `on`. */
	mode?: CodemodeMode;
	/** Estimated tokens (characters / 4) the codemode description may spend on tool declarations. Default: 3000. */
	inlineBudget?: number;
}

/** Automation recipe settings: enable saved browser/desktop scripts and choose their defaults. */
export interface RecipeSettings {
	/** Enable the `recipe` tool. Default: true. */
	enabled?: boolean;
	/** Allow recipe scripts to call local `models.chat` / `models.classify`. Default: true. */
	models?: boolean;
	/** Where `recipe save` writes when no scope is passed. Default: `project`. */
	defaultScope?: "project" | "user";
	/** Local chat/vision model used when a recipe omits the model, as `provider/modelId`. Blank picks the first available local chat model. */
	chatModel?: string;
	/** System One decision model used when a recipe omits the model, as `provider/modelId`. Blank falls back to `decisions`, then the first available decision model. */
	decisionModel?: string;
}

/** Partial runtime update for {@link RecipeSettings}; `null` clears a model selection. */
export interface RecipeSettingsPatch {
	enabled?: boolean;
	models?: boolean;
	defaultScope?: "project" | "user";
	chatModel?: string | null;
	decisionModel?: string | null;
}

export interface ResolvedRecipeSettings {
	enabled: boolean;
	models: boolean;
	defaultScope: "project" | "user";
	chatModel?: string;
	decisionModel?: string;
}

export type DefaultProjectTrust = "ask" | "always" | "never";
/** true hides all startup output, "header" keeps only the startup header. */
export type QuietStartup = boolean | "header";

export type PermissionMode = "ask" | "allow" | "read-only" | "auto";

/** Rule matching a tool name. Supports exact names, "namespace:*" globs, and "$defaults". */
export type PermissionRule = string;

function clampProbability(value: unknown, fallback: number): number {
	const parsed = typeof value === "number" ? value : Number.NaN;
	if (!Number.isFinite(parsed)) return fallback;
	return Math.min(1, Math.max(0, parsed));
}

function positiveIntOr(value: number | undefined, fallback: number): number {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

export interface PermissionPolicyConfig {
	/** Tools automatically approved unless matched by a deny rule. */
	allow?: PermissionRule[];
	/** Tools that prompt in interactive mode; denied in non-interactive mode. */
	softDeny?: PermissionRule[];
	/** Tools always denied. Takes precedence over softDeny and allow. */
	hardDeny?: PermissionRule[];
}

/**
 * Auto-mode LLM classifier settings. The classifier runs only for tool calls
 * that static policy rules neither explicitly allow nor deny; failures fall
 * back to the normal approval flow.
 */
export interface AutoModeSettings {
	/**
	 * Enable the auto-mode classifier. Default: on when an explicit decision
	 * model is configured (`settings.decisions.provider` or `.model`), off
	 * otherwise; set false to disable it explicitly.
	 */
	enabled?: boolean;
	/** Consecutive classifier failures before disabling it for the session. Default: 3. */
	maxConsecutiveFailures?: number;
	/** Classifier denies (consecutive within one session) after which auto mode degrades to prompting. Default: 3. */
	maxConsecutiveBlocks?: number;
}

/** System One decision-model settings: the target the `decide` tool and the
 * auto-mode classifier prefer when a decision provider is configured (local
 * keyless servers are picked automatically when nothing is set). */
export interface DecisionsSettings {
	/** Preferred decision provider id: "ollama" | "lm-studio" | "llama-cpp" | "unsloth" | "openrouter" | "typesafe". */
	provider?: string;
	/** Preferred decision model id: e.g. "clef-flash", "~typesafe/jev-latest". */
	model?: string;
}

/** Which skills the session injects, and how they are chosen. */
export interface TriageSkillsSettings {
	/** "decision" asks a System One model, "rank" is deterministic BM25, "off" disables triage. */
	mode?: "decision" | "rank" | "off";
	/** How many skills to inject once the choice is made. */
	inject?: number;
	/** Below this confidence the deterministic ranking wins instead. */
	minConfidence?: number;
	/** Candidates offered to the decision model (`choice` caps at 26 options). */
	shortlistLimit?: number;
}

/** Which MCP servers the session advertises tools for. */
export interface TriageMcpSettings {
	/** "decision" asks a System One model, "off" advertises every enabled server. */
	mode?: "decision" | "off";
	/** Probability above which a server counts as needed. */
	minProbability?: number;
	/** Upper bound on connected servers once triage has run. */
	maxServers?: number;
	/** Servers always kept, whatever the classifier says. */
	alwaysInclude?: string[];
}

export interface TriageSettings {
	/** Master switch. Default: true. */
	enabled?: boolean;
	skills?: TriageSkillsSettings;
	mcp?: TriageMcpSettings;
	/** Decision model for triage; falls back to `decisions`. */
	model?: DecisionsSettings;
	/** Reuse a verdict for this agent instead of reclassifying every wake. Default: true. */
	cache?: boolean;
	/** How long a verdict stays valid. Default: 12 hours. */
	cacheTtlMs?: number;
	/** Upper bound on one classification round trip. Default: 4000. */
	timeoutMs?: number;
}

export interface ResolvedTriageSettings {
	enabled: boolean;
	skills: { mode: "decision" | "rank" | "off"; inject: number; minConfidence: number; shortlistLimit: number };
	mcp: { mode: "decision" | "off"; minProbability: number; maxServers: number; alwaysInclude: string[] };
	model: DecisionsSettings;
	cache: boolean;
	cacheTtlMs: number;
	timeoutMs: number;
}

/** Scheduled-task settings. */
export interface CronSettings {
	/** Triage finished scheduled runs with a System One model. Default: true. */
	triage?: boolean;
	/** Model used for scheduled runs, as "provider/model". Blank uses the
	 *  delegated-work model, then the default chat model. Scheduled runs never
	 *  inherit a job session's pinned model implicitly. */
	model?: string;
	/**
	 * Run scheduled tasks on the durable harness: every step is checkpointed, so a
	 * run cut off by a crash or restart resumes instead of failing. Default false.
	 */
	durable?: boolean;
}

export type AutoContinueMode = "off" | "compaction" | "smart";

/** Decision-model-assisted continuation. Off by default; `compaction` keeps
 * the legacy post-compaction behavior, `smart` also gates length stops and
 * normal agent-end checkpoints. */
export interface ResolvedAutoContinueSettings extends Required<Omit<AutoContinueSettings, "provider" | "model">> {
	provider?: string;
	model?: string;
}

export interface AutoContinueSettings {
	/** "off", "compaction" (decide after compaction only), or "smart" (judge
	 * every stop). Default: "smart" — with no reachable decision model it
	 * degrades to the legacy deterministic behavior. */
	mode?: AutoContinueMode;
	/** Decision provider override; defaults to settings.decisions.provider. */
	provider?: string;
	/** Decision model override; defaults to settings.decisions.model. */
	model?: string;
	/** Minimum probability for the `continue` choice. Default: 0.70. */
	minContinueProbability?: number;
	/** Minimum probability for the `progress` noul. Default: 0.55. */
	minProgressProbability?: number;
	/** Consecutive smart continuations allowed per prompt. Default: 2. */
	maxConsecutive?: number;
}

/**
 * Persistent-memory auto-injection. When enabled, global and workspace
 * MEMORY.md contents are folded into the system prompt at rebuild time so
 * the model starts with prior context without a tool round-trip.
 */
export interface MemoryInjectionSettings {
	/** Inject memory contents into the system prompt. Default: true. */
	enabled?: boolean;
	/** Per-scope character cap for injected content. Default: 2000. */
	maxCharsPerScope?: number;
}

export type TransportSetting = Transport;

/**
 * Package source for npm/git packages.
 * - String form: load all resources from the package
 * - Object form: filter which resources to load
 * - autoload=false: start empty and only apply explicit resource patterns
 */
export type PackageSource =
	| string
	| {
			source: string;
			autoload?: boolean;
			extensions?: string[];
			skills?: string[];
			prompts?: string[];
			themes?: string[];
			workflows?: string[];
			agents?: string[];
			hooks?: string[];
			mcpServers?: string[];
	  };

export type AutoUpdateMode = "off" | "auto";

export interface Settings {
	lastChangelogVersion?: string;
	defaultProvider?: string;
	defaultModel?: string;
	/** Default provider/model for delegated subagents. Blank inherits the
	 *  session's model; a per-agent definition or tool call can override it. */
	subagentProvider?: string;
	subagentModel?: string;
	/** Model for voice-call turns (`provider/id`): these turns are spoken, so a
	 *  dedicated fast model keeps latency down without changing the user's
	 *  model for typed turns or background work. */
	voiceTurnModel?: string;
	defaultThinkingLevel?: ThinkingLevel;
	modelThinkingLevels?: Record<string, ThinkingLevel>; // per-model default thinking level overrides keyed by "provider/modelId"
	transport?: TransportSetting; // default: "auto"
	steeringMode?: "all" | "one-at-a-time";
	followUpMode?: "all" | "one-at-a-time";
	theme?: string;
	outputStyle?: string; // Active output style name (built-in: default/Explanatory/Learning, or a custom style)
	mode?: string; // Active agent mode name (built-in: default/learn, or a custom mode file)
	modeVariables?: Record<string, string>; // Mode prompt variables, e.g. { level: "beginner" }
	compaction?: CompactionSettings;
	branchSummary?: BranchSummarySettings;
	retry?: RetrySettings;
	hideThinkingBlock?: boolean;
	/** @deprecated Legacy alias migrated to `notices.cacheMisses`. */
	showCacheMissNotices?: boolean;
	notices?: NoticesSettings;
	diffusionVisuals?: boolean; // default: true - stream Inception/Mercury diffusion refinement steps in place
	externalEditor?: string; // Command for Ctrl+G external editor; takes precedence over VISUAL/EDITOR
	statusLine?: string; // Shell command whose first stdout line renders as an extra footer row (JSON context on stdin)
	shellPath?: string; // Custom shell path (e.g., for Cygwin users on Windows); supports leading ~ expansion
	quietStartup?: QuietStartup; // default: false
	defaultProjectTrust?: DefaultProjectTrust; // default: "ask"; global setting only
	shellCommandPrefix?: string; // Prefix prepended to every bash command (e.g., "shopt -s expand_aliases" for alias support)
	npmCommand?: string[]; // Command used for npm package lookup/install operations, argv-style (e.g., ["mise", "exec", "node@20", "--", "npm"])
	autoUpdateOnStartup?: AutoUpdateMode; // Check for a newer CLI release on startup and auto-run the one-shot installer. Default: "auto" (curl install scripts are the source of truth).
	collapseChangelog?: boolean; // Show condensed changelog after update (use /changelog for full)
	enableInstallTelemetry?: boolean; // default: true - anonymous version/update ping after changelog-detected updates
	enableAnalytics?: boolean; // default: false - opt-in analytics data sharing
	trackingId?: string; // analytics tracking identifier, generated when analytics is enabled
	deviceId?: string; // stable UUID of this installation, created when a login first needs it; global setting only
	packages?: PackageSource[]; // Array of npm/git package sources (string or object with filtering)
	extensions?: string[]; // Array of local extension file paths or directories
	skills?: string[]; // Array of local skill file paths or directories
	prompts?: string[]; // Array of local prompt template paths or directories
	themes?: string[]; // Array of local theme file paths or directories
	workflows?: string[]; // Array of local workflow script paths or directories
	enableSkillCommands?: boolean; // default: true - register skills as /skill:name commands
	disabledSkills?: string[]; // Skill file paths hidden from loading (duplicate losers)
	terminal?: TerminalSettings;
	images?: ImageSettings;
	enabledModels?: string[]; // Model patterns for cycling (same format as --models CLI flag)
	defaultTools?: string[]; // Initial tool selection; `+name`/`-name` entries add to or remove from the inherited selection
	doubleEscapeAction?: "fork" | "tree" | "none"; // Action for double-escape with empty editor (default: "tree")
	treeFilterMode?: "default" | "no-tools" | "user-only" | "labeled-only" | "all"; // Default filter when opening /tree
	thinkingBudgets?: ThinkingBudgetsSettings; // Custom token budgets for thinking levels
	editorPaddingX?: number; // Horizontal padding for input editor (default: 0)
	outputPad?: 0 | 1; // Horizontal padding for chat message output (default: 1)
	autocompleteMaxVisible?: number; // Max visible items in autocomplete dropdown (default: 5)
	showHardwareCursor?: boolean; // Show terminal cursor while still positioning it for IME
	markdown?: MarkdownSettings;
	mcpServers?: McpServerSettings[];
	warnings?: WarningSettings;
	// `composio` was removed as a Settings key — the Composio integration is an
	// MCP server (mcpServers entry) now. Leftover keys in old files round-trip
	// harmlessly.
	codemode?: CodemodeSettings;
	recipe?: RecipeSettings;
	sessionDir?: string; // Custom session storage directory (same format as --session-dir CLI flag)
	permissionMode?: PermissionMode; // default: "ask"
	permissionPolicies?: PermissionPolicyConfig; // policy rules for "auto" mode
	autoMode?: AutoModeSettings; // LLM classifier for "auto" mode (opt-in)
	decisions?: DecisionsSettings; // System One decision model target for the `decide` tool + auto-mode classifier
	triage?: TriageSettings; // Decision-model triage of the skills index and MCP servers per request
	autoContinue?: AutoContinueSettings; // Decision-model-assisted auto-continue (default: "smart"; "off" disables)
	cron?: CronSettings; // Scheduled-task policy, including post-run triage
	memory?: MemoryInjectionSettings; // inject MEMORY.md contents into the system prompt
	httpProxy?: string; // Proxy URL applied as HTTP_PROXY and HTTPS_PROXY for Pi-managed HTTP clients
	httpIdleTimeoutMs?: number; // HTTP header/body idle timeout in milliseconds; 0 disables it
	workflowMaxConcurrentAgents?: number; // Max concurrent agents per workflow run (1-256, default 16)
	workflowPrefixStaggerMs?: number; // Hold matching fan-out agents until the first response begins (0 disables, default 5000)
	workflowKeywordTrigger?: boolean; // Authoring trigger keyword in typed prompts (default: true)
	cacheWarming?: CacheWarmingMode; // default: "streaming"; global only because each refresh costs money
	websocketConnectTimeoutMs?: number; // WebSocket connect/open handshake timeout in milliseconds; 0 disables it
	localProviders?: LocalProviderSettings;
	/** Inline fill-in-the-middle autocomplete. Default false; see {@link PredictionSettings}. */
	prediction?: PredictionSettings;
	/**
	 * Open Terminal sandbox: a self-hosted REST API for a sandboxed computer.
	 * The API key is not stored here — it lives in `<agentDir>/open-terminal.json`
	 * (mode 0600) or OPEN_TERMINAL_API_KEY.
	 */
	openTerminal?: OpenTerminalSettings;
	computerUse?: boolean; // Enable the experimental `computer` tool (desktop control via cua-driver). Default: false; env A_CODER_CLI_COMPUTER_USE=1 also enables.
	taskRetentionDays?: number; // Task-graph dirs untouched this many days are removed at startup (0 keeps them forever). Default: 30.
	tuiMode?: TuiMode; // default: "fullscreen"
	fullscreenExitOutput?: FullscreenExitOutput; // default: "transcript"; no effect in regular TUI mode
	fullscreenScrollbar?: ScrollViewScrollbar; // default: "auto"; no effect in regular TUI mode
	fullscreenCopyOnSelect?: boolean; // default: true; no effect in regular TUI mode
	fullscreenWheelScrollLines?: WheelScrollLines; // default: "auto"; lines per wheel event, 1-100
}

function isMergeableObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepMergeObjects(base: Record<string, unknown>, overrides: Record<string, unknown>): Record<string, unknown> {
	const result = { ...base };

	for (const key of Object.keys(overrides)) {
		const overrideValue = overrides[key];
		if (overrideValue === undefined) {
			continue;
		}

		const baseValue = base[key];
		result[key] =
			isMergeableObject(baseValue) && isMergeableObject(overrideValue)
				? deepMergeObjects(baseValue, overrideValue)
				: overrideValue;
	}

	return result;
}

/** Tools enabled at startup when `defaultTools` does not change them. */
export const DEFAULT_TOOL_NAMES: readonly string[] = [
	"read",
	"bash",
	// The prompt advertises the skill shortlist and the MCP server catalog, so the
	// tools that act on them have to be reachable by default.
	"skill",
	"skill_search",
	"tool_search",
	"edit",
	"write",
	"ask_user_question",
	"task_create",
	"task_get",
	"task_list",
	"task_update",
	"memory",
	"schedule_task",
	"watch_checks",
	"plan_mode",
	"team_create",
	"team_delete",
	"send_message",
];

export function isToolModifier(entry: unknown): boolean {
	return typeof entry === "string" && (entry.startsWith("+") || entry.startsWith("-"));
}

/**
 * Validate a tool list from `--tools` or the SDK `tools` option. It is either an allowlist of plain
 * names or a list of only `+name`/`-name` entries with exact names. Returns the problem, or undefined
 * when the list is valid.
 */
export function getToolListError(entries: readonly string[]): string | undefined {
	const modifiers = entries.filter(isToolModifier);
	if (modifiers.length === 0) return undefined;
	if (modifiers.length < entries.length) return "tool names cannot be mixed with +name or -name entries";
	const pattern = modifiers.find((entry) => entry.includes("*"));
	if (pattern) return `+name and -name entries take exact tool names, not patterns: ${pattern}`;
	return undefined;
}

/**
 * Apply the `+name` and `-name` entries of `entries` to `base` in order: `+name` adds a tool and
 * `-name` removes one. Other entries are ignored.
 */
export function applyToolModifiers(base: readonly string[], entries: readonly string[]): string[] {
	const tools = [...base];
	for (const entry of entries) {
		if (!isToolModifier(entry)) continue;
		const name = entry.slice(1);
		const index = tools.indexOf(name);
		if (entry.startsWith("+") && index === -1 && name) tools.push(name);
		else if (entry.startsWith("-") && index !== -1) tools.splice(index, 1);
	}
	return tools;
}

/**
 * Merge `defaultTools` of two settings layers. A list with plain tool names replaces the inherited
 * one; a list of only `+name`/`-name` entries is appended, so it modifies the inherited selection.
 */
function mergeDefaultTools(base: string[] | undefined, overrides: string[] | undefined): string[] | undefined {
	if (overrides === undefined) return base;
	// Settings files are not validated; a malformed value replaces instead of throwing here.
	if (!Array.isArray(base) || !Array.isArray(overrides) || !overrides.every(isToolModifier)) return overrides;
	return [...base, ...overrides];
}

/**
 * Resolve a merged `defaultTools` list: plain names replace `DEFAULT_TOOL_NAMES`, then `+name` adds
 * and `-name` removes a tool, in list order.
 */
function resolveDefaultTools(entries: string[]): string[] {
	const plain = entries.filter((entry) => !isToolModifier(entry));
	return applyToolModifiers(plain.length > 0 || entries.length === 0 ? plain : DEFAULT_TOOL_NAMES, entries);
}

/** Deep merge settings: project/overrides take precedence, nested objects merge recursively */
function deepMergeSettings(base: Settings, overrides: Settings): Settings {
	const merged = deepMergeObjects(base as Record<string, unknown>, overrides as Record<string, unknown>) as Settings;
	const defaultTools = mergeDefaultTools(base.defaultTools, overrides.defaultTools);
	return defaultTools === undefined ? merged : { ...merged, defaultTools };
}

function parseTimeoutSetting(value: unknown, settingName: string): number | undefined {
	const timeoutMs = parseHttpIdleTimeoutMs(value);
	if (timeoutMs !== undefined) {
		return timeoutMs;
	}
	if (value !== undefined) {
		throw new Error(`Invalid ${settingName} setting: ${String(value)}`);
	}
	return undefined;
}

export type SettingsScope = "global" | "project";

export interface SettingsManagerCreateOptions {
	projectTrusted?: boolean;
}

export interface SettingsStorage {
	withLock(scope: SettingsScope, fn: (current: string | undefined) => string | undefined): void;
}

export interface SettingsError {
	scope: SettingsScope;
	path?: string;
	error: Error;
}

type SettingsPaths = Partial<Record<SettingsScope, string>>;

function toSettingsError(scope: SettingsScope, error: unknown, path?: string): SettingsError {
	return {
		scope,
		...(path ? { path } : {}),
		error: error instanceof Error ? error : new Error(String(error)),
	};
}

export class FileSettingsStorage implements SettingsStorage {
	private globalSettingsPath: string;
	private projectSettingsPath: string;

	constructor(cwd: string, agentDir: string) {
		const resolvedCwd = resolvePath(cwd);
		const resolvedAgentDir = resolvePath(agentDir);
		this.globalSettingsPath = join(resolvedAgentDir, "settings.json");
		this.projectSettingsPath = join(resolvedCwd, CONFIG_DIR_NAME, "settings.json");
	}

	private acquireLockSyncWithRetry(path: string): () => void {
		const maxAttempts = 10;
		const delayMs = 20;
		let lastError: unknown;

		for (let attempt = 1; attempt <= maxAttempts; attempt++) {
			try {
				return lockfile.lockSync(path, { realpath: false });
			} catch (error) {
				const code =
					typeof error === "object" && error !== null && "code" in error
						? String((error as { code?: unknown }).code)
						: undefined;
				if (code !== "ELOCKED" || attempt === maxAttempts) {
					throw error;
				}
				lastError = error;
				const start = Date.now();
				while (Date.now() - start < delayMs) {
					// Sleep synchronously to avoid changing callers to async.
				}
			}
		}

		throw (lastError as Error) ?? new Error("Failed to acquire settings lock");
	}

	withLock(scope: SettingsScope, fn: (current: string | undefined) => string | undefined): void {
		const path = scope === "global" ? this.globalSettingsPath : this.projectSettingsPath;
		const dir = dirname(path);

		let release: (() => void) | undefined;
		try {
			// Only create directory and lock if file exists or we need to write
			const fileExists = existsSync(path);
			if (fileExists) {
				release = this.acquireLockSyncWithRetry(path);
			}
			const current = fileExists ? readFileSync(path, "utf-8") : undefined;
			const next = fn(current);
			if (next !== undefined) {
				// Only create directory when we actually need to write
				if (!existsSync(dir)) {
					mkdirSync(dir, { recursive: true });
				}
				if (!release) {
					release = this.acquireLockSyncWithRetry(path);
				}
				// Full overwrite, so a retry rewrites from scratch and cannot leave
				// a partial file behind even if the first attempt died mid-write.
				withFileLockRetrySync(() => writeFileSync(path, next, "utf-8"));
			}
		} finally {
			if (release) {
				release();
			}
		}
	}
}

export class InMemorySettingsStorage implements SettingsStorage {
	private global: string | undefined;
	private project: string | undefined;

	withLock(scope: SettingsScope, fn: (current: string | undefined) => string | undefined): void {
		const current = scope === "global" ? this.global : this.project;
		const next = fn(current);
		if (next !== undefined) {
			if (scope === "global") {
				this.global = next;
			} else {
				this.project = next;
			}
		}
	}
}

export class SettingsManager {
	private storage: SettingsStorage;
	private globalSettings: Settings;
	private projectSettings: Settings;
	private settings: Settings;
	private projectTrusted: boolean;
	private modifiedFields = new Set<keyof Settings>(); // Track global fields modified during session
	private modifiedNestedFields = new Map<keyof Settings, Set<string>>(); // Track global nested field modifications
	private modifiedProjectFields = new Set<keyof Settings>(); // Track project fields modified during session
	private modifiedProjectNestedFields = new Map<keyof Settings, Set<string>>(); // Track project nested field modifications
	private globalSettingsLoadError: Error | null = null; // Track if global settings file had parse errors
	private projectSettingsLoadError: Error | null = null; // Track if project settings file had parse errors
	private writeQueue: Promise<void> = Promise.resolve();
	private errors: SettingsError[];
	private settingsPaths: SettingsPaths;

	private constructor(
		storage: SettingsStorage,
		initialGlobal: Settings,
		initialProject: Settings,
		globalLoadError: Error | null = null,
		projectLoadError: Error | null = null,
		initialErrors: SettingsError[] = [],
		projectTrusted = true,
		settingsPaths: SettingsPaths = {},
	) {
		this.storage = storage;
		this.globalSettings = initialGlobal;
		this.projectSettings = initialProject;
		this.projectTrusted = projectTrusted;
		this.globalSettingsLoadError = globalLoadError;
		this.projectSettingsLoadError = projectLoadError;
		this.errors = [...initialErrors];
		this.settingsPaths = settingsPaths;
		this.settings = deepMergeSettings(this.globalSettings, this.projectSettings);
		this.applyLocalProviderEnv();
	}

	/** Create a SettingsManager that loads from files */
	static create(
		cwd: string,
		agentDir: string = getAgentDir(),
		options: SettingsManagerCreateOptions = {},
	): SettingsManager {
		const resolvedCwd = resolvePath(cwd);
		const resolvedAgentDir = resolvePath(agentDir);
		const storage = new FileSettingsStorage(resolvedCwd, resolvedAgentDir);
		return SettingsManager.fromStorageWithPaths(storage, options, {
			global: join(resolvedAgentDir, "settings.json"),
			project: join(resolvedCwd, CONFIG_DIR_NAME, "settings.json"),
		});
	}

	/** Create a SettingsManager from an arbitrary storage backend */
	static fromStorage(storage: SettingsStorage, options: SettingsManagerCreateOptions = {}): SettingsManager {
		return SettingsManager.fromStorageWithPaths(storage, options);
	}

	/** Create a manager while retaining optional file paths for reported storage errors. */
	private static fromStorageWithPaths(
		storage: SettingsStorage,
		options: SettingsManagerCreateOptions,
		settingsPaths: SettingsPaths = {},
	): SettingsManager {
		const projectTrusted = options.projectTrusted ?? true;
		const globalLoad = SettingsManager.tryLoadFromStorage(storage, "global");
		const projectLoad = SettingsManager.tryLoadFromStorage(storage, "project", projectTrusted);
		const initialErrors: SettingsError[] = [];
		if (globalLoad.error) {
			initialErrors.push(toSettingsError("global", globalLoad.error, settingsPaths.global));
		}
		if (projectLoad.error) {
			initialErrors.push(toSettingsError("project", projectLoad.error, settingsPaths.project));
		}

		return new SettingsManager(
			storage,
			globalLoad.settings,
			projectLoad.settings,
			globalLoad.error,
			projectLoad.error,
			initialErrors,
			projectTrusted,
			settingsPaths,
		);
	}

	/** Create an in-memory SettingsManager (no file I/O) */
	static inMemory(settings: Partial<Settings> = {}, options: SettingsManagerCreateOptions = {}): SettingsManager {
		const storage = new InMemorySettingsStorage();
		const initialSettings = SettingsManager.migrateSettings(structuredClone(settings) as Record<string, unknown>);
		storage.withLock("global", () => JSON.stringify(initialSettings, null, 2));
		return SettingsManager.fromStorage(storage, options);
	}

	private static loadFromStorage(storage: SettingsStorage, scope: SettingsScope, projectTrusted = true): Settings {
		if (scope === "project" && !projectTrusted) {
			return {};
		}

		let content: string | undefined;
		storage.withLock(scope, (current) => {
			content = current;
			return undefined;
		});

		if (!content) {
			// Fresh installation: no global settings file yet. Seed the built-in
			// browser-control MCP server so Chrome/DevTools tooling works out of
			// the box, plus the app-integration catalog disabled, and persist the
			// seed immediately — settings saves merge
			// only MODIFIED fields onto the stored file, so an in-memory-only
			// seed would be lost on the first partial save and the default
			// would vanish mid-session. The persisted entry is user-owned from
			// then on: deleting it in settings sticks. An existing file (even
			// empty) is left untouched so pre-existing and customized installs
			// are not affected.
			if (scope === "global") {
				const seeded: Settings = {
					mcpServers: [
						defaultChromeDevtoolsMcpServer(),
						defaultComposioMcpServer(),
						defaultComfyCloudMcpServer(),
						...defaultAppMcpServers(),
					],
				};
				storage.withLock(scope, (current) => (current ? undefined : JSON.stringify(seeded, null, 2)));
				return seeded;
			}
			return {};
		}
		const settings = JSON.parse(stripBom(content));
		return SettingsManager.migrateSettings(settings);
	}

	private static tryLoadFromStorage(
		storage: SettingsStorage,
		scope: SettingsScope,
		projectTrusted = true,
	): { settings: Settings; error: Error | null } {
		try {
			return { settings: SettingsManager.loadFromStorage(storage, scope, projectTrusted), error: null };
		} catch (error) {
			return { settings: {}, error: error as Error };
		}
	}

	/** Migrate old settings format to new format */
	private static migrateSettings(settings: Record<string, unknown>): Settings {
		// Migrate queueMode -> steeringMode
		if ("queueMode" in settings && !("steeringMode" in settings)) {
			settings.steeringMode = settings.queueMode;
			delete settings.queueMode;
		}

		// Migrate legacy websockets boolean -> transport enum
		if (!("transport" in settings) && typeof settings.websockets === "boolean") {
			settings.transport = settings.websockets ? "websocket" : "sse";
			delete settings.websockets;
		}

		// Migrate old skills object format to new array format
		if (
			"skills" in settings &&
			typeof settings.skills === "object" &&
			settings.skills !== null &&
			!Array.isArray(settings.skills)
		) {
			const skillsSettings = settings.skills as {
				enableSkillCommands?: boolean;
				customDirectories?: unknown;
			};
			if (skillsSettings.enableSkillCommands !== undefined && settings.enableSkillCommands === undefined) {
				settings.enableSkillCommands = skillsSettings.enableSkillCommands;
			}
			if (Array.isArray(skillsSettings.customDirectories) && skillsSettings.customDirectories.length > 0) {
				settings.skills = skillsSettings.customDirectories;
			} else {
				delete settings.skills;
			}
		}

		// Hand-edited settings often carry the IDE/Claude named-map shape for
		// mcpServers. Normalize it to the CLI array so reload and every read
		// path cannot crash on `.map`/`.filter` calls.
		if ("mcpServers" in settings && !Array.isArray(settings.mcpServers)) {
			const normalized = normalizeMcpServers(settings.mcpServers);
			if (normalized) settings.mcpServers = normalized;
			else delete settings.mcpServers;
		}

		// Migrate retry.maxDelayMs -> retry.provider.maxRetryDelayMs
		if (
			"retry" in settings &&
			typeof settings.retry === "object" &&
			settings.retry !== null &&
			!Array.isArray(settings.retry)
		) {
			const retrySettings = settings.retry as Record<string, unknown>;
			const providerSettings =
				typeof retrySettings.provider === "object" && retrySettings.provider !== null
					? (retrySettings.provider as Record<string, unknown>)
					: undefined;
			if (
				typeof retrySettings.maxDelayMs === "number" &&
				(providerSettings?.maxRetryDelayMs === undefined || providerSettings?.maxRetryDelayMs === null)
			) {
				retrySettings.provider = {
					...(providerSettings ?? {}),
					maxRetryDelayMs: retrySettings.maxDelayMs,
				};
			}
			delete retrySettings.maxDelayMs;
		}

		// Seed default permission policies when auto mode is used without explicit rules.
		if (
			settings.permissionMode === "auto" &&
			(settings.permissionPolicies === undefined || settings.permissionPolicies === null)
		) {
			settings.permissionPolicies = { softDeny: ["$defaults"] };
		}

		return settings as Settings;
	}

	/** A copy of the effective settings: global and project settings merged, with overrides. */
	getSettings(): Settings {
		return structuredClone(this.settings);
	}

	getGlobalSettings(): Settings {
		return structuredClone(this.globalSettings);
	}

	getProjectSettings(): Settings {
		return structuredClone(this.projectSettings);
	}

	isProjectTrusted(): boolean {
		return this.projectTrusted;
	}

	setProjectTrusted(trusted: boolean): void {
		if (this.projectTrusted === trusted) {
			return;
		}

		this.projectTrusted = trusted;
		this.modifiedProjectFields.clear();
		this.modifiedProjectNestedFields.clear();

		if (!trusted) {
			this.projectSettings = {};
			this.projectSettingsLoadError = null;
			this.settings = deepMergeSettings(this.globalSettings, this.projectSettings);
			return;
		}

		const projectLoad = SettingsManager.tryLoadFromStorage(this.storage, "project", trusted);
		this.projectSettings = projectLoad.settings;
		this.projectSettingsLoadError = projectLoad.error;
		if (projectLoad.error) {
			this.recordError("project", projectLoad.error);
		}
		this.settings = deepMergeSettings(this.globalSettings, this.projectSettings);
	}

	async reload(): Promise<void> {
		await this.writeQueue;
		const globalLoad = SettingsManager.tryLoadFromStorage(this.storage, "global");
		if (!globalLoad.error) {
			this.globalSettings = globalLoad.settings;
			this.globalSettingsLoadError = null;
		} else {
			this.globalSettingsLoadError = globalLoad.error;
			this.recordError("global", globalLoad.error);
		}

		this.modifiedFields.clear();
		this.modifiedNestedFields.clear();
		this.modifiedProjectFields.clear();
		this.modifiedProjectNestedFields.clear();

		const projectLoad = SettingsManager.tryLoadFromStorage(this.storage, "project", this.projectTrusted);
		if (!projectLoad.error) {
			this.projectSettings = projectLoad.settings;
			this.projectSettingsLoadError = null;
		} else {
			this.projectSettingsLoadError = projectLoad.error;
			this.recordError("project", projectLoad.error);
		}

		this.settings = deepMergeSettings(this.globalSettings, this.projectSettings);
		this.applyLocalProviderEnv();
	}

	/** Apply local-provider base URLs from settings to process.env so the
	 * built-in keyless local providers pick them up. Only
	 * sets env vars when the setting is present; a shell-exported value is left
	 * intact when the setting is absent. */
	private applyLocalProviderEnv(): void {
		const local = this.settings.localProviders;
		if (!local) return;
		if (local.lmStudioBaseUrl) {
			process.env.LM_STUDIO_BASE_URL = local.lmStudioBaseUrl;
		}
		if (local.llamaCppBaseUrl) {
			process.env.LLAMACPP_BASE_URL = local.llamaCppBaseUrl;
		}
		if (local.ollamaBaseUrl) {
			process.env.OLLAMA_BASE_URL = local.ollamaBaseUrl;
		}
		if (local.unslothBaseUrl) {
			process.env.UNSLOTH_BASE_URL = local.unslothBaseUrl;
		}
		if (local.vllmBaseUrl) {
			process.env.VLLM_BASE_URL = local.vllmBaseUrl;
		}
		if (local.sglangBaseUrl) {
			process.env.SGLANG_BASE_URL = local.sglangBaseUrl;
		}
	}

	/** Apply additional overrides on top of current settings */
	applyOverrides(overrides: Partial<Settings>): void {
		this.settings = deepMergeSettings(this.settings, overrides);
	}

	/** Mark a global field as modified during this session */
	private markModified(field: keyof Settings, nestedKey?: string): void {
		this.modifiedFields.add(field);
		if (nestedKey) {
			if (!this.modifiedNestedFields.has(field)) {
				this.modifiedNestedFields.set(field, new Set());
			}
			this.modifiedNestedFields.get(field)!.add(nestedKey);
		}
	}

	/** Mark a project field as modified during this session */
	private markProjectModified(field: keyof Settings, nestedKey?: string): void {
		this.modifiedProjectFields.add(field);
		if (nestedKey) {
			if (!this.modifiedProjectNestedFields.has(field)) {
				this.modifiedProjectNestedFields.set(field, new Set());
			}
			this.modifiedProjectNestedFields.get(field)!.add(nestedKey);
		}
	}

	private assertProjectTrustedForWrite(): void {
		if (!this.projectTrusted) {
			throw new Error("Project is not trusted; refusing to write project settings");
		}
	}

	private recordError(scope: SettingsScope, error: unknown): void {
		this.errors.push(toSettingsError(scope, error, this.settingsPaths[scope]));
	}

	private clearModifiedScope(scope: SettingsScope): void {
		if (scope === "global") {
			this.modifiedFields.clear();
			this.modifiedNestedFields.clear();
			return;
		}

		this.modifiedProjectFields.clear();
		this.modifiedProjectNestedFields.clear();
	}

	private enqueueWrite(scope: SettingsScope, task: () => void): void {
		this.writeQueue = this.writeQueue
			.then(() => {
				if (scope === "project") {
					this.assertProjectTrustedForWrite();
				}
				task();
				this.clearModifiedScope(scope);
			})
			.catch((error) => {
				this.recordError(scope, error);
			});
	}

	private cloneModifiedNestedFields(source: Map<keyof Settings, Set<string>>): Map<keyof Settings, Set<string>> {
		const snapshot = new Map<keyof Settings, Set<string>>();
		for (const [key, value] of source.entries()) {
			snapshot.set(key, new Set(value));
		}
		return snapshot;
	}

	private persistScopedSettings(
		scope: SettingsScope,
		snapshotSettings: Settings,
		modifiedFields: Set<keyof Settings>,
		modifiedNestedFields: Map<keyof Settings, Set<string>>,
	): void {
		this.storage.withLock(scope, (current) => {
			const currentFileSettings = current
				? SettingsManager.migrateSettings(JSON.parse(stripBom(current)) as Record<string, unknown>)
				: {};
			const mergedSettings: Settings = { ...currentFileSettings };
			for (const field of modifiedFields) {
				const value = snapshotSettings[field];
				if (modifiedNestedFields.has(field) && typeof value === "object" && value !== null) {
					const nestedModified = modifiedNestedFields.get(field)!;
					const baseNested = (currentFileSettings[field] as Record<string, unknown>) ?? {};
					const inMemoryNested = value as Record<string, unknown>;
					const mergedNested = { ...baseNested };
					for (const nestedKey of nestedModified) {
						mergedNested[nestedKey] = inMemoryNested[nestedKey];
					}
					(mergedSettings as Record<string, unknown>)[field] = mergedNested;
				} else {
					(mergedSettings as Record<string, unknown>)[field] = value;
				}
			}

			return JSON.stringify(mergedSettings, null, 2);
		});
	}

	private save(): void {
		this.settings = deepMergeSettings(this.globalSettings, this.projectSettings);

		if (this.globalSettingsLoadError) {
			return;
		}

		const snapshotGlobalSettings = structuredClone(this.globalSettings);
		const modifiedFields = new Set(this.modifiedFields);
		const modifiedNestedFields = this.cloneModifiedNestedFields(this.modifiedNestedFields);

		this.enqueueWrite("global", () => {
			this.persistScopedSettings("global", snapshotGlobalSettings, modifiedFields, modifiedNestedFields);
		});
	}

	private saveProjectSettings(settings: Settings): void {
		this.assertProjectTrustedForWrite();
		this.projectSettings = structuredClone(settings);
		this.settings = deepMergeSettings(this.globalSettings, this.projectSettings);

		if (this.projectSettingsLoadError) {
			return;
		}

		const snapshotProjectSettings = structuredClone(this.projectSettings);
		const modifiedFields = new Set(this.modifiedProjectFields);
		const modifiedNestedFields = this.cloneModifiedNestedFields(this.modifiedProjectNestedFields);
		this.enqueueWrite("project", () => {
			this.persistScopedSettings("project", snapshotProjectSettings, modifiedFields, modifiedNestedFields);
		});
	}

	private updateProjectSettings(field: keyof Settings, update: (settings: Settings) => void): void {
		this.assertProjectTrustedForWrite();
		const projectSettings = structuredClone(this.projectSettings);
		update(projectSettings);
		this.markProjectModified(field);
		this.saveProjectSettings(projectSettings);
	}

	async flush(): Promise<void> {
		await this.writeQueue;
	}

	drainErrors(): SettingsError[] {
		const drained = [...this.errors];
		this.errors = [];
		return drained;
	}

	getLastChangelogVersion(): string | undefined {
		return this.settings.lastChangelogVersion;
	}

	setLastChangelogVersion(version: string): void {
		this.globalSettings.lastChangelogVersion = version;
		this.markModified("lastChangelogVersion");
		this.save();
	}

	getSessionDir(): string | undefined {
		const sessionDir = this.settings.sessionDir;
		return sessionDir ? normalizePath(sessionDir) : sessionDir;
	}

	getDefaultProvider(): string | undefined {
		return this.settings.defaultProvider;
	}

	getDefaultModel(): string | undefined {
		return this.settings.defaultModel;
	}

	getSubagentProvider(): string | undefined {
		return this.settings.subagentProvider?.trim() || undefined;
	}

	getSubagentModel(): string | undefined {
		return this.settings.subagentModel?.trim() || undefined;
	}

	setSubagentProvider(provider: string | undefined): void {
		this.globalSettings.subagentProvider = provider?.trim() || undefined;
		this.markModified("subagentProvider");
		this.save();
	}

	setSubagentModel(model: string | undefined): void {
		this.globalSettings.subagentModel = model?.trim() || undefined;
		this.markModified("subagentModel");
		this.save();
	}

	getVoiceTurnModel(): string | undefined {
		return this.settings.voiceTurnModel;
	}

	setVoiceTurnModel(model: string | undefined): void {
		this.globalSettings.voiceTurnModel = model;
		this.markModified("voiceTurnModel");
		this.save();
	}

	setDefaultProvider(provider: string): void {
		this.globalSettings.defaultProvider = provider;
		this.markModified("defaultProvider");
		this.save();
	}

	setDefaultModel(modelId: string): void {
		this.globalSettings.defaultModel = modelId;
		this.markModified("defaultModel");
		this.save();
	}

	setDefaultModelAndProvider(provider: string, modelId: string): void {
		this.globalSettings.defaultProvider = provider;
		this.globalSettings.defaultModel = modelId;
		this.markModified("defaultProvider");
		this.markModified("defaultModel");
		this.save();
	}

	getSteeringMode(): "all" | "one-at-a-time" {
		return this.settings.steeringMode || "one-at-a-time";
	}

	setSteeringMode(mode: "all" | "one-at-a-time"): void {
		this.globalSettings.steeringMode = mode;
		this.markModified("steeringMode");
		this.save();
	}

	getFollowUpMode(): "all" | "one-at-a-time" {
		return this.settings.followUpMode || "one-at-a-time";
	}

	setFollowUpMode(mode: "all" | "one-at-a-time"): void {
		this.globalSettings.followUpMode = mode;
		this.markModified("followUpMode");
		this.save();
	}

	getThemeSetting(): string | undefined {
		const value = this.settings.theme;
		if (typeof value === "string") return value;
		return undefined;
	}

	getTheme(): string | undefined {
		const theme = this.getThemeSetting();
		return theme?.includes("/") ? undefined : theme;
	}

	setTheme(theme: string): void {
		this.globalSettings.theme = theme;
		this.markModified("theme");
		this.save();
	}

	getOutputStyleSetting(): string | undefined {
		const value = this.settings.outputStyle;
		return typeof value === "string" ? value : undefined;
	}

	setOutputStyle(name: string): void {
		this.globalSettings.outputStyle = name;
		this.markModified("outputStyle");
		this.save();
	}

	getModeSetting(): string | undefined {
		const value = this.settings.mode;
		return typeof value === "string" ? value : undefined;
	}

	/** Mode variables (level, etc.) as persisted, ignoring non-string values. */
	getModeVariables(): Record<string, string> {
		const value = this.settings.modeVariables;
		if (!value || typeof value !== "object") return {};
		const result: Record<string, string> = {};
		for (const [key, entry] of Object.entries(value)) {
			if (typeof entry === "string") result[key] = entry;
		}
		return result;
	}

	setMode(name: string, variables?: Record<string, string>): void {
		this.globalSettings.mode = name;
		this.markModified("mode");
		if (variables) {
			this.globalSettings.modeVariables = { ...variables };
			this.markModified("modeVariables");
		}
		this.save();
	}

	getDefaultThinkingLevel(): ThinkingLevel | undefined {
		return this.settings.defaultThinkingLevel;
	}

	setDefaultThinkingLevel(level: ThinkingLevel): void {
		this.globalSettings.defaultThinkingLevel = level;
		this.markModified("defaultThinkingLevel");
		this.save();
	}

	getModelThinkingLevel(provider: string, modelId: string): ThinkingLevel | undefined {
		return this.settings.modelThinkingLevels?.[`${provider}/${modelId}`];
	}

	getAllModelThinkingLevels(): Record<string, ThinkingLevel> {
		return { ...(this.settings.modelThinkingLevels ?? {}) };
	}

	setModelThinkingLevel(provider: string, modelId: string, level: ThinkingLevel): void {
		if (!this.globalSettings.modelThinkingLevels) {
			this.globalSettings.modelThinkingLevels = {};
		}
		this.globalSettings.modelThinkingLevels[`${provider}/${modelId}`] = level;
		this.markModified("modelThinkingLevels");
		this.save();
	}

	removeModelThinkingLevel(provider: string, modelId: string): void {
		if (!this.globalSettings.modelThinkingLevels) return;
		delete this.globalSettings.modelThinkingLevels[`${provider}/${modelId}`];
		if (Object.keys(this.globalSettings.modelThinkingLevels).length === 0) {
			delete this.globalSettings.modelThinkingLevels;
		}
		this.markModified("modelThinkingLevels");
		this.save();
	}

	getTransport(): TransportSetting {
		return this.settings.transport ?? "auto";
	}

	setTransport(transport: TransportSetting): void {
		this.globalSettings.transport = transport;
		this.markModified("transport");
		this.save();
	}

	getCompactionEnabled(): boolean {
		return this.settings.compaction?.enabled ?? true;
	}

	setCompactionEnabled(enabled: boolean): void {
		if (!this.globalSettings.compaction) {
			this.globalSettings.compaction = {};
		}
		this.globalSettings.compaction.enabled = enabled;
		this.markModified("compaction", "enabled");
		this.save();
	}

	private getCompactionTokenSetting(
		field: keyof CompactionModelOverride,
		model?: Pick<Model<string>, "provider" | "id">,
	): number {
		const compaction = this.settings.compaction;
		const ordinary = compaction?.[field];
		if (ordinary !== undefined && (typeof ordinary !== "number" || !Number.isSafeInteger(ordinary) || ordinary < 0)) {
			throw new Error(
				`Invalid compaction.${field} setting: ${String(ordinary)}. Expected a non-negative safe integer.`,
			);
		}

		const modelKey = model ? `${model.provider}/${model.id}` : undefined;
		const entry = modelKey !== undefined ? compaction?.modelOverrides?.[modelKey] : undefined;
		if (entry !== undefined && !isMergeableObject(entry)) {
			throw new Error(
				`Invalid compaction.modelOverrides["${modelKey}"] setting: ${String(entry)}. Expected an object.`,
			);
		}
		const override = entry?.[field];
		if (override !== undefined && (typeof override !== "number" || !Number.isSafeInteger(override) || override < 0)) {
			throw new Error(
				`Invalid compaction.modelOverrides["${modelKey}"].${field} setting: ${String(override)}. Expected a non-negative safe integer.`,
			);
		}
		return override ?? ordinary ?? DEFAULT_COMPACTION_TOKEN_SETTINGS[field];
	}

	getCompactionReserveTokens(model?: Pick<Model<string>, "provider" | "id">): number {
		return this.getCompactionTokenSetting("reserveTokens", model);
	}

	getCompactionAutoContinue(): boolean {
		return this.settings.compaction?.autoContinue ?? false;
	}

	setCompactionAutoContinue(enabled: boolean): void {
		if (!this.globalSettings.compaction) {
			this.globalSettings.compaction = {};
		}
		this.globalSettings.compaction.autoContinue = enabled;
		this.markModified("compaction", "autoContinue");
		this.save();
	}

	getCompactionKeepRecentTokens(model?: Pick<Model<string>, "provider" | "id">): number {
		return this.getCompactionTokenSetting("keepRecentTokens", model);
	}

	setCompactionKeepRecentTokens(tokens: number): void {
		if (!Number.isSafeInteger(tokens) || tokens < 0) {
			throw new Error("compaction.keepRecentTokens must be a non-negative safe integer");
		}
		if (!this.globalSettings.compaction) {
			this.globalSettings.compaction = {};
		}
		this.globalSettings.compaction.keepRecentTokens = tokens;
		this.markModified("compaction", "keepRecentTokens");
		this.save();
	}

	/** Resolve each token setting through model override, ordinary setting, then built-in default. */
	getCompactionSettings(model?: Pick<Model<string>, "provider" | "id">): {
		enabled: boolean;
		reserveTokens: number;
		keepRecentTokens: number;
		autoContinue: boolean;
	} {
		return {
			enabled: this.getCompactionEnabled(),
			reserveTokens: this.getCompactionReserveTokens(model),
			keepRecentTokens: this.getCompactionKeepRecentTokens(model),
			autoContinue: this.getCompactionAutoContinue(),
		};
	}

	getBranchSummarySettings(): { reserveTokens: number; skipPrompt: boolean } {
		return {
			reserveTokens: this.settings.branchSummary?.reserveTokens ?? 16384,
			skipPrompt: this.settings.branchSummary?.skipPrompt ?? false,
		};
	}

	getBranchSummarySkipPrompt(): boolean {
		return this.settings.branchSummary?.skipPrompt ?? false;
	}

	getRetryEnabled(): boolean {
		return this.settings.retry?.enabled ?? true;
	}

	setRetryEnabled(enabled: boolean): void {
		if (!this.globalSettings.retry) {
			this.globalSettings.retry = {};
		}
		this.globalSettings.retry.enabled = enabled;
		this.markModified("retry", "enabled");
		this.save();
	}

	getRetrySettings(): {
		enabled: boolean;
		maxRetries: number;
		baseDelayMs: number;
		maxDelayMs: number;
		maxAgentDelayMs: number;
	} {
		return {
			enabled: this.getRetryEnabled(),
			maxRetries: this.settings.retry?.maxRetries ?? 3,
			baseDelayMs: this.settings.retry?.baseDelayMs ?? 2000,
			maxDelayMs: this.settings.retry?.maxDelayMs ?? 60_000,
			maxAgentDelayMs: this.settings.retry?.maxAgentDelayMs ?? DEFAULT_MAX_AGENT_RETRY_DELAY_MS,
		};
	}

	getHttpIdleTimeoutMs(): number {
		return parseTimeoutSetting(this.settings.httpIdleTimeoutMs, "httpIdleTimeoutMs") ?? DEFAULT_HTTP_IDLE_TIMEOUT_MS;
	}

	/** Max agents running at once within a single workflow run (1-256). */
	getWorkflowMaxConcurrentAgents(): number {
		const value = this.settings.workflowMaxConcurrentAgents;
		if (typeof value !== "number" || !Number.isFinite(value)) {
			return WORKFLOW_DEFAULT_MAX_CONCURRENT;
		}
		return Math.min(WORKFLOW_MAX_CONCURRENT_LIMIT, Math.max(1, Math.floor(value)));
	}

	/** Whether the workflow authoring trigger keyword is active in typed prompts. */
	getWorkflowKeywordTrigger(): boolean {
		return this.settings.workflowKeywordTrigger !== false;
	}

	/**
	 * How long a fan-out's matching agents are held until the first response
	 * begins, so siblings' first requests read the shared prompt-cache prefix
	 * instead of each processing it uncached (0 disables).
	 */
	getWorkflowPrefixStaggerMs(): number {
		const value = this.settings.workflowPrefixStaggerMs;
		if (typeof value !== "number" || !Number.isFinite(value)) {
			return WORKFLOW_DEFAULT_STAGGER_MS;
		}
		return Math.min(WORKFLOW_MAX_STAGGER_MS, Math.max(0, Math.floor(value)));
	}

	setWorkflowKeywordTrigger(value: boolean): void {
		this.globalSettings.workflowKeywordTrigger = value;
		this.markModified("workflowKeywordTrigger");
		this.save();
	}

	setWorkflowMaxConcurrentAgents(value: number): void {
		if (!Number.isFinite(value) || value < 1 || value > WORKFLOW_MAX_CONCURRENT_LIMIT) {
			throw new Error(`workflowMaxConcurrentAgents must be between 1 and ${WORKFLOW_MAX_CONCURRENT_LIMIT}`);
		}
		this.globalSettings.workflowMaxConcurrentAgents = Math.floor(value);
		this.markModified("workflowMaxConcurrentAgents");
		this.save();
	}

	setHttpIdleTimeoutMs(timeoutMs: number): void {
		if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
			throw new Error(`Invalid httpIdleTimeoutMs setting: ${String(timeoutMs)}`);
		}
		this.globalSettings.httpIdleTimeoutMs = Math.floor(timeoutMs);
		this.markModified("httpIdleTimeoutMs");
		this.save();
	}

	/** Read from global settings only because warming costs money. */
	getCacheWarmingMode(): CacheWarmingMode {
		const mode = this.globalSettings.cacheWarming;
		return mode !== undefined && CACHE_WARMING_MODES.includes(mode) ? mode : "streaming";
	}

	setCacheWarmingMode(mode: CacheWarmingMode): void {
		this.globalSettings.cacheWarming = mode;
		this.markModified("cacheWarming");
		this.save();
	}

	getProviderRetrySettings(): { timeoutMs?: number; maxRetries?: number; maxRetryDelayMs: number } {
		return {
			timeoutMs: this.settings.retry?.provider?.timeoutMs,
			maxRetries: this.settings.retry?.provider?.maxRetries,
			maxRetryDelayMs: this.settings.retry?.provider?.maxRetryDelayMs ?? 60000,
		};
	}

	getWebSocketConnectTimeoutMs(): number | undefined {
		return parseTimeoutSetting(this.settings.websocketConnectTimeoutMs, "websocketConnectTimeoutMs");
	}

	getHideThinkingBlock(): boolean {
		return this.settings.hideThinkingBlock ?? false;
	}

	getShowCacheMissNotices(): boolean {
		return this.settings.notices?.cacheMisses ?? this.settings.showCacheMissNotices ?? false;
	}

	getNoticeCacheWarming(): boolean {
		return this.settings.notices?.cacheWarming ?? false;
	}

	getNoticeCompactionCosts(): boolean {
		return this.settings.notices?.compactionCosts ?? false;
	}

	getNoticeReasoningDrops(): boolean {
		return this.settings.notices?.reasoningDrops ?? false;
	}

	getDiffusionVisuals(): boolean {
		return this.settings.diffusionVisuals ?? true;
	}

	getExternalEditorCommand(): string {
		const configuredEditor = this.settings.externalEditor;
		if (typeof configuredEditor === "string" && configuredEditor.trim() !== "") {
			return configuredEditor;
		}
		const environmentEditor = process.env.VISUAL || process.env.EDITOR;
		if (environmentEditor) {
			return environmentEditor;
		}
		return process.platform === "win32" ? "notepad" : "nano";
	}

	/** User-configured status-line command, or undefined when not set. */
	getStatusLineCommand(): string | undefined {
		const command = this.settings.statusLine;
		if (typeof command === "string" && command.trim() !== "") {
			return command.trim();
		}
		return undefined;
	}

	setHideThinkingBlock(hide: boolean): void {
		this.globalSettings.hideThinkingBlock = hide;
		this.markModified("hideThinkingBlock");
		this.save();
	}

	setShowCacheMissNotices(show: boolean): void {
		this.globalSettings.notices = { ...this.globalSettings.notices, cacheMisses: show };
		delete this.globalSettings.showCacheMissNotices;
		this.markModified("notices");
		this.save();
	}

	setDiffusionVisuals(enabled: boolean): void {
		this.globalSettings.diffusionVisuals = enabled;
		this.markModified("diffusionVisuals");
		this.save();
	}

	getShellPath(): string | undefined {
		const shellPath = this.settings.shellPath;
		return shellPath ? normalizePath(shellPath) : shellPath;
	}

	setShellPath(path: string | undefined): void {
		this.globalSettings.shellPath = path;
		this.markModified("shellPath");
		this.save();
	}

	getQuietStartup(): QuietStartup {
		const value = this.settings.quietStartup;
		return value === true || value === "header" ? value : false;
	}

	setQuietStartup(quiet: QuietStartup): void {
		this.globalSettings.quietStartup = quiet;
		this.markModified("quietStartup");
		this.save();
	}

	getDefaultProjectTrust(): DefaultProjectTrust {
		const value = this.globalSettings.defaultProjectTrust;
		return value === "always" || value === "never" ? value : "ask";
	}

	setDefaultProjectTrust(defaultProjectTrust: DefaultProjectTrust): void {
		this.globalSettings.defaultProjectTrust = defaultProjectTrust;
		this.markModified("defaultProjectTrust");
		this.save();
	}

	getPermissionMode(): PermissionMode {
		const value = this.settings.permissionMode;
		if (value === "allow" || value === "read-only" || value === "auto") {
			return value;
		}
		return "ask";
	}

	getMemoryInjectionSettings(): Required<MemoryInjectionSettings> {
		return {
			enabled: this.settings.memory?.enabled !== false,
			maxCharsPerScope: positiveIntOr(this.settings.memory?.maxCharsPerScope, 2000),
		};
	}

	getAutoModeSettings(): Required<AutoModeSettings> {
		const explicit = this.settings.autoMode?.enabled;
		const decisionsConfigured = Boolean(this.settings.decisions?.provider || this.settings.decisions?.model);
		return {
			// Default-on when a decision model is explicitly configured; explicit
			// false always wins so users can keep static auto policy.
			enabled: explicit === true || (explicit === undefined && decisionsConfigured),
			maxConsecutiveFailures: positiveIntOr(this.settings.autoMode?.maxConsecutiveFailures, 3),
			maxConsecutiveBlocks: positiveIntOr(this.settings.autoMode?.maxConsecutiveBlocks, 3),
		};
	}

	getDecisionsSettings(): DecisionsSettings {
		return {
			provider: this.settings.decisions?.provider,
			model: this.settings.decisions?.model,
		};
	}

	getRecipeSettings(): ResolvedRecipeSettings {
		const recipe = this.settings.recipe;
		const chatModel = recipe?.chatModel?.trim();
		const decisionModel = recipe?.decisionModel?.trim();
		return {
			enabled: recipe?.enabled !== false,
			models: recipe?.models !== false,
			defaultScope: recipe?.defaultScope === "user" ? "user" : "project",
			...(chatModel ? { chatModel } : {}),
			...(decisionModel ? { decisionModel } : {}),
		};
	}

	/**
	 * Apply a partial recipe settings update and persist it to `scope`.
	 * Validation matches the RPC layer: booleans, the save scope and model ids.
	 */
	setRecipeSettings(patch: RecipeSettingsPatch, scope: "global" | "project" = "global"): ResolvedRecipeSettings {
		if (scope !== "global" && scope !== "project") {
			throw new Error(`Unknown settings scope: ${String(scope)}`);
		}
		if (patch.enabled !== undefined && typeof patch.enabled !== "boolean") {
			throw new Error("recipe.enabled must be a boolean");
		}
		if (patch.models !== undefined && typeof patch.models !== "boolean") {
			throw new Error("recipe.models must be a boolean");
		}
		if (patch.defaultScope !== undefined && patch.defaultScope !== "project" && patch.defaultScope !== "user") {
			throw new Error("recipe.defaultScope must be project or user");
		}
		for (const key of ["chatModel", "decisionModel"] as const) {
			const value = patch[key];
			if (value !== undefined && value !== null && typeof value !== "string") {
				throw new Error(`recipe.${key} must be provider/model or null`);
			}
		}
		const apply = (settings: Settings): void => {
			const next: RecipeSettings = { ...settings.recipe };
			if (patch.enabled !== undefined) next.enabled = patch.enabled;
			if (patch.models !== undefined) next.models = patch.models;
			if (patch.defaultScope !== undefined) next.defaultScope = patch.defaultScope;
			for (const key of ["chatModel", "decisionModel"] as const) {
				const value = patch[key];
				if (value === undefined) continue;
				const trimmed = value?.trim();
				if (trimmed) next[key] = trimmed;
				else delete next[key];
			}
			settings.recipe = next;
		};
		if (scope === "project") {
			this.updateProjectSettings("recipe", apply);
		} else {
			apply(this.globalSettings);
			this.markModified("recipe");
			this.save();
		}
		return this.getRecipeSettings();
	}

	/**
	 * Resolved triage policy. `triage.enabled` defaults to true: the skills
	 * index and the MCP catalogue are the two largest fixed costs in a
	 * request, and triage falls back to deterministic ranking when no decision
	 * model answers, so being on by default cannot break a session.
	 */
	getTriageSettings(): ResolvedTriageSettings {
		const triage = this.settings.triage;
		const skills = triage?.skills;
		const mcp = triage?.mcp;
		const skillsMode = skills?.mode === "off" || skills?.mode === "rank" ? skills.mode : "decision";
		return {
			enabled: triage?.enabled !== false,
			skills: {
				mode: skillsMode,
				inject: Math.max(1, Math.min(skills?.inject ?? 2, 10)),
				minConfidence: Math.min(Math.max(skills?.minConfidence ?? 0.35, 0), 1),
				shortlistLimit: Math.max(2, Math.min(skills?.shortlistLimit ?? 24, 25)),
			},
			mcp: {
				mode: mcp?.mode === "off" ? "off" : "decision",
				minProbability: Math.min(Math.max(mcp?.minProbability ?? 0.5, 0), 1),
				maxServers: Math.max(1, mcp?.maxServers ?? 8),
				alwaysInclude: mcp?.alwaysInclude ?? [],
			},
			model: { provider: triage?.model?.provider, model: triage?.model?.model },
			cache: triage?.cache !== false,
			cacheTtlMs: Math.max(60_000, triage?.cacheTtlMs ?? 12 * 60 * 60 * 1000),
			timeoutMs: Math.max(250, triage?.timeoutMs ?? 4000),
		};
	}

	getCronTriageEnabled(): boolean {
		return this.settings.cron?.triage !== false;
	}

	/** Explicit model for scheduled runs (`provider/model`), if configured. */
	/** Whether scheduled runs use the durable harness. */
	getCronDurableRuns(): boolean {
		return this.settings.cron?.durable === true;
	}

	getCronModel(): string | undefined {
		return this.settings.cron?.model?.trim() || undefined;
	}

	setCronDurableRuns(enabled: boolean): void {
		if (!this.globalSettings.cron) this.globalSettings.cron = {};
		this.globalSettings.cron.durable = enabled || undefined;
		this.markModified("cron", "durable");
		this.save();
	}

	setCronModel(model: string | undefined): void {
		if (!this.globalSettings.cron) this.globalSettings.cron = {};
		this.globalSettings.cron.model = model?.trim() || undefined;
		this.markModified("cron", "model");
		this.save();
	}

	/**
	 * Apply a partial inline-completion settings update and persist it to `scope`.
	 *
	 * Numbers are clamped rather than rejected: a slider or a hand-edited settings file
	 * should not be able to turn a typo into a completion that hangs for an hour or a
	 * budget that drains a paid provider. Returns the effective settings after the merge.
	 */
	setPredictionSettings(patch: PredictionSettingsPatch, scope: "global" | "project" = "global"): PredictionSettings {
		const apply = (settings: Settings): void => {
			const next: PredictionSettings = { ...settings.prediction };
			if (patch.enabled !== undefined) next.enabled = patch.enabled;
			if (patch.model !== undefined) {
				const model = patch.model?.trim();
				if (model) next.model = model;
				else delete next.model;
			}
			const ranges = [
				["debounceMs", 0, 5000],
				["maxTokens", 16, 4096],
				["timeoutMs", 250, 60_000],
				["suffixLimit", 0, 100_000],
			] as const;
			for (const [key, min, max] of ranges) {
				const value = patch[key];
				if (value === undefined) continue;
				if (value === null) {
					delete next[key];
					continue;
				}
				if (typeof value === "number" && Number.isFinite(value)) {
					next[key] = Math.min(max, Math.max(min, Math.round(value)));
				}
			}
			settings.prediction = next;
		};

		if (scope === "project") {
			this.updateProjectSettings("prediction", apply);
		} else {
			apply(this.globalSettings);
			this.markModified("prediction");
			this.save();
		}

		return this.settings.prediction ?? {};
	}

	getAutoContinueSettings(): ResolvedAutoContinueSettings {
		const configured = this.settings.autoContinue;
		// Default is "smart": with a reachable decision model, agent stops are
		// judged (continue/ask/stop); with none, it degrades to the legacy
		// deterministic behavior, so the default is safe either way.
		const explicitMode = configured?.mode === "smart" || configured?.mode === "compaction";
		const mode: AutoContinueMode = configured?.mode === undefined ? "smart" : explicitMode ? configured.mode : "off";
		return {
			mode,
			...(configured?.provider ? { provider: configured.provider } : {}),
			...(configured?.model ? { model: configured.model } : {}),
			minContinueProbability: clampProbability(configured?.minContinueProbability, 0.7),
			minProgressProbability: clampProbability(configured?.minProgressProbability, 0.55),
			maxConsecutive: Math.max(0, Math.min(10, Math.trunc(configured?.maxConsecutive ?? 2))),
		};
	}

	setAutoContinueSettings(settings: AutoContinueSettings): void {
		this.globalSettings.autoContinue = { ...this.globalSettings.autoContinue, ...settings };
		this.markModified("autoContinue");
		this.save();
	}

	setPermissionMode(mode: PermissionMode): void {
		this.globalSettings.permissionMode = mode;
		this.markModified("permissionMode");
		this.save();
	}

	getPermissionPolicies(): PermissionPolicyConfig {
		const policies = this.settings.permissionPolicies;
		return {
			allow: policies?.allow ? [...policies.allow] : undefined,
			softDeny: policies?.softDeny ? [...policies.softDeny] : undefined,
			hardDeny: policies?.hardDeny ? [...policies.hardDeny] : undefined,
		};
	}

	setPermissionPolicies(policies: PermissionPolicyConfig): void {
		this.globalSettings.permissionPolicies = {
			allow: policies.allow ? [...policies.allow] : undefined,
			softDeny: policies.softDeny ? [...policies.softDeny] : undefined,
			hardDeny: policies.hardDeny ? [...policies.hardDeny] : undefined,
		};
		this.markModified("permissionPolicies");
		this.save();
	}

	getShellCommandPrefix(): string | undefined {
		return this.settings.shellCommandPrefix;
	}

	setShellCommandPrefix(prefix: string | undefined): void {
		this.globalSettings.shellCommandPrefix = prefix;
		this.markModified("shellCommandPrefix");
		this.save();
	}

	getNpmCommand(): string[] | undefined {
		return this.settings.npmCommand ? [...this.settings.npmCommand] : undefined;
	}

	setNpmCommand(command: string[] | undefined): void {
		this.globalSettings.npmCommand = command ? [...command] : undefined;
		this.markModified("npmCommand");
		this.save();
	}

	getCollapseChangelog(): boolean {
		return this.settings.collapseChangelog ?? false;
	}

	setCollapseChangelog(collapse: boolean): void {
		this.globalSettings.collapseChangelog = collapse;
		this.markModified("collapseChangelog");
		this.save();
	}

	getEnableInstallTelemetry(): boolean {
		return this.settings.enableInstallTelemetry ?? true;
	}

	setEnableInstallTelemetry(enabled: boolean): void {
		this.globalSettings.enableInstallTelemetry = enabled;
		this.markModified("enableInstallTelemetry");
		this.save();
	}

	getEnableAnalytics(): boolean {
		return this.settings.enableAnalytics ?? false;
	}

	getTrackingId(): string | undefined {
		return this.settings.trackingId;
	}

	/** Set the analytics opt-in preference; generates a tracking identifier on first opt-in */
	setEnableAnalytics(enabled: boolean): void {
		this.globalSettings.enableAnalytics = enabled;
		this.markModified("enableAnalytics");
		if (enabled && !this.globalSettings.trackingId) {
			this.globalSettings.trackingId = randomUUID();
			this.markModified("trackingId");
		}
		this.save();
	}

	/**
	 * Stable ID of this installation, e.g. sent to OpenAI as its agent host ID.
	 * Created on first use. Project settings are ignored so a committed project
	 * settings file cannot give every clone the same ID.
	 */
	getOrCreateDeviceId(): string {
		if (!this.globalSettings.deviceId) {
			this.globalSettings.deviceId = randomUUID();
			this.markModified("deviceId");
			this.save();
		}
		return this.globalSettings.deviceId;
	}

	getPackages(): PackageSource[] {
		return [...(this.settings.packages ?? [])];
	}

	setPackages(packages: PackageSource[]): void {
		this.globalSettings.packages = packages;
		this.markModified("packages");
		this.save();
	}

	setProjectPackages(packages: PackageSource[]): void {
		this.updateProjectSettings("packages", (settings) => {
			settings.packages = packages;
		});
	}

	getExtensionPaths(): string[] {
		return [...(this.settings.extensions ?? [])];
	}

	setExtensionPaths(paths: string[]): void {
		this.globalSettings.extensions = paths;
		this.markModified("extensions");
		this.save();
	}

	setProjectExtensionPaths(paths: string[]): void {
		this.updateProjectSettings("extensions", (settings) => {
			settings.extensions = paths;
		});
	}

	getSkillPaths(): string[] {
		return [...(this.settings.skills ?? [])];
	}

	setSkillPaths(paths: string[]): void {
		this.globalSettings.skills = paths;
		this.markModified("skills");
		this.save();
	}

	setProjectSkillPaths(paths: string[]): void {
		this.updateProjectSettings("skills", (settings) => {
			settings.skills = paths;
		});
	}

	getPromptTemplatePaths(): string[] {
		return [...(this.settings.prompts ?? [])];
	}

	setPromptTemplatePaths(paths: string[]): void {
		this.globalSettings.prompts = paths;
		this.markModified("prompts");
		this.save();
	}

	setProjectPromptTemplatePaths(paths: string[]): void {
		this.updateProjectSettings("prompts", (settings) => {
			settings.prompts = paths;
		});
	}

	getThemePaths(): string[] {
		return [...(this.settings.themes ?? [])];
	}

	setThemePaths(paths: string[]): void {
		this.globalSettings.themes = paths;
		this.markModified("themes");
		this.save();
	}

	setProjectThemePaths(paths: string[]): void {
		this.updateProjectSettings("themes", (settings) => {
			settings.themes = paths;
		});
	}

	getWorkflowPaths(): string[] {
		return [...(this.settings.workflows ?? [])];
	}

	setWorkflowPaths(paths: string[]): void {
		this.globalSettings.workflows = paths;
		this.markModified("workflows");
		this.save();
	}

	setProjectWorkflowPaths(paths: string[]): void {
		this.updateProjectSettings("workflows", (settings) => {
			settings.workflows = paths;
		});
	}

	/**
	 * MCP servers taking effect: the union of the global agent settings and
	 * the project `.a-coder-cli/settings.json` lists, keyed by name. A project
	 * entry with the same name fully replaces the global one (projects may
	 * need a server pointing at workspace-specific state), and every entry is
	 * annotated with its `source` so UIs can label them. Global servers are
	 * never dropped because the project defines others.
	 */
	getMcpServers(surface?: McpServerSurface): McpServerConfig[] {
		const visibleOnSurface = (server: McpServerConfig): boolean =>
			!surface || !server.surfaces || server.surfaces.length === 0 || server.surfaces.includes(surface);
		const labelSource = <T extends McpServerConfig>(server: T, source: "global" | "project"): T => ({
			...server,
			suppressStderrPatterns: server.suppressStderrPatterns ?? defaultStderrSuppressPatterns(server),
			source,
		});
		const global = (normalizeMcpServers(this.globalSettings.mcpServers) ?? [])
			.filter(visibleOnSurface)
			.map((server) => labelSource(server, "global"));
		const project = (normalizeMcpServers(this.projectSettings.mcpServers) ?? [])
			.filter(visibleOnSurface)
			.map((server) => labelSource(server, "project"));
		const byName = new Map(global.map((server) => [server.name, server]));
		for (const server of project) {
			byName.set(server.name, server);
		}
		return Array.from(byName.values());
	}

	/** The raw global-scope MCP server list (before union with project). */
	getGlobalMcpServers(): McpServerConfig[] {
		return structuredClone(normalizeMcpServers(this.globalSettings.mcpServers) ?? []);
	}

	/** The raw project-scope MCP server list (before union with global). */
	getProjectMcpServers(): McpServerConfig[] {
		return structuredClone(normalizeMcpServers(this.projectSettings.mcpServers) ?? []);
	}

	setMcpServers(servers: McpServerConfig[]): void {
		this.globalSettings.mcpServers = servers;
		this.markModified("mcpServers");
		this.save();
	}

	/** Replace the project-scope MCP list; refuses an untrusted project. */
	setProjectMcpServers(servers: McpServerConfig[]): void {
		this.updateProjectSettings("mcpServers", (settings) => {
			settings.mcpServers = servers;
		});
	}

	getEnableSkillCommands(): boolean {
		return this.settings.enableSkillCommands ?? true;
	}

	setEnableSkillCommands(enabled: boolean): void {
		this.globalSettings.enableSkillCommands = enabled;
		this.markModified("enableSkillCommands");
		this.save();
	}

	getDisabledSkills(): string[] {
		return this.settings.disabledSkills ?? [];
	}

	addDisabledSkill(filePath: string): void {
		const current = this.globalSettings.disabledSkills ?? [];
		if (current.includes(filePath)) return;
		this.globalSettings.disabledSkills = [...current, filePath];
		this.markModified("disabledSkills");
		this.save();
	}

	removeDisabledSkill(filePath: string): void {
		const current = this.globalSettings.disabledSkills ?? [];
		if (!current.includes(filePath)) return;
		const next = current.filter((entry) => entry !== filePath);
		if (next.length === 0) delete this.globalSettings.disabledSkills;
		else this.globalSettings.disabledSkills = next;
		this.markModified("disabledSkills");
		this.save();
	}

	/**
	 * Whether the experimental `computer` tool (desktop control via cua-driver)
	 * is enabled: the settings toggle, or the A_CODER_CLI_COMPUTER_USE=1 env
	 * override. Takes effect when a session (re)builds its tool runtime.
	 */
	getComputerUseEnabled(): boolean {
		return this.settings.computerUse === true || process.env.A_CODER_CLI_COMPUTER_USE === "1";
	}

	setComputerUseEnabled(enabled: boolean): void {
		this.globalSettings.computerUse = enabled;
		this.markModified("computerUse");
		this.save();
	}

	getOpenTerminalSettings(): OpenTerminalSettings {
		return this.settings.openTerminal ?? {};
	}

	/** Settings plus the OPEN_TERMINAL_URL override, with `enabled` meaning "usable". */
	getResolvedOpenTerminalSettings(): ResolvedOpenTerminalSettings {
		return resolveOpenTerminalSettings(this.getOpenTerminalSettings());
	}

	/**
	 * Merge a partial Open Terminal configuration and persist it.
	 *
	 * `url` and `workspace` are trimmed; an empty URL clears it (which also
	 * disables the tools, since a sandbox with no address is not usable).
	 */
	setOpenTerminalSettings(patch: OpenTerminalSettings, scope: "global" | "project" = "global"): OpenTerminalSettings {
		const apply = (settings: Settings): void => {
			const next: OpenTerminalSettings = { ...settings.openTerminal };
			if (patch.enabled !== undefined) next.enabled = patch.enabled;
			if (patch.url !== undefined) {
				const url = patch.url.trim().replace(/\/+$/, "");
				if (url) next.url = url;
				else delete next.url;
			}
			if (patch.workspace !== undefined) {
				const workspace = patch.workspace.trim();
				if (workspace) next.workspace = workspace;
				else delete next.workspace;
			}
			settings.openTerminal = next;
		};

		if (scope === "project") {
			this.updateProjectSettings("openTerminal", apply);
		} else {
			apply(this.globalSettings);
			this.markModified("openTerminal");
			this.save();
		}
		return this.getOpenTerminalSettings();
	}

	/**
	 * Task-graph directory retention: dirs untouched for this many days are
	 * removed once per process at session startup. 0 (or unset → default) —
	 * see DEFAULT_TASK_RETENTION_DAYS. 0 disables GC entirely.
	 */
	getTaskRetentionDays(): number {
		const value = this.settings.taskRetentionDays;
		if (value === undefined) return 30;
		return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 30;
	}

	getThinkingBudgets(): ThinkingBudgetsSettings | undefined {
		return this.settings.thinkingBudgets;
	}

	getShowImages(): boolean {
		return this.settings.terminal?.showImages ?? true;
	}

	setShowImages(show: boolean): void {
		if (!this.globalSettings.terminal) {
			this.globalSettings.terminal = {};
		}
		this.globalSettings.terminal.showImages = show;
		this.markModified("terminal", "showImages");
		this.save();
	}

	getImageWidthCells(): number {
		const width = this.settings.terminal?.imageWidthCells;
		if (typeof width !== "number" || !Number.isFinite(width)) {
			return 60;
		}
		return Math.max(1, Math.floor(width));
	}

	setImageWidthCells(width: number): void {
		if (!this.globalSettings.terminal) {
			this.globalSettings.terminal = {};
		}
		this.globalSettings.terminal.imageWidthCells = Math.max(1, Math.floor(width));
		this.markModified("terminal", "imageWidthCells");
		this.save();
	}

	getClearOnShrink(): boolean {
		// Settings takes precedence, then env var, then default false
		if (this.settings.terminal?.clearOnShrink !== undefined) {
			return this.settings.terminal.clearOnShrink;
		}
		return process.env.A_CODER_CLI_CLEAR_ON_SHRINK === "1";
	}

	setClearOnShrink(enabled: boolean): void {
		if (!this.globalSettings.terminal) {
			this.globalSettings.terminal = {};
		}
		this.globalSettings.terminal.clearOnShrink = enabled;
		this.markModified("terminal", "clearOnShrink");
		this.save();
	}

	getShowTerminalProgress(): boolean {
		return this.settings.terminal?.showTerminalProgress ?? false;
	}

	getTurnCompleteBell(): boolean {
		return this.settings.terminal?.turnCompleteBell ?? true;
	}

	setTurnCompleteBell(enabled: boolean): void {
		if (!this.globalSettings.terminal) {
			this.globalSettings.terminal = {};
		}
		this.globalSettings.terminal.turnCompleteBell = enabled;
		this.markModified("terminal", "turnCompleteBell");
		this.save();
	}

	getTerminalCapabilityOverrides(): Partial<TerminalCapabilities> {
		const terminal = this.settings.terminal;
		const images = terminal?.images;
		return {
			...(images === "kitty" || images === "iterm2" ? { images } : images === false ? { images: null } : {}),
			...(typeof terminal?.trueColor === "boolean" ? { trueColor: terminal.trueColor } : {}),
			...(typeof terminal?.hyperlinks === "boolean" ? { hyperlinks: terminal.hyperlinks } : {}),
		};
	}

	getReducedMotion(): boolean {
		if (this.settings.terminal?.reducedMotion !== undefined) {
			return this.settings.terminal.reducedMotion;
		}
		return process.env.A_CODER_CLI_REDUCED_MOTION === "1";
	}

	setReducedMotion(enabled: boolean): void {
		if (!this.globalSettings.terminal) {
			this.globalSettings.terminal = {};
		}
		this.globalSettings.terminal.reducedMotion = enabled;
		this.markModified("terminal", "reducedMotion");
		this.save();
	}

	setShowTerminalProgress(enabled: boolean): void {
		if (!this.globalSettings.terminal) {
			this.globalSettings.terminal = {};
		}
		this.globalSettings.terminal.showTerminalProgress = enabled;
		this.markModified("terminal", "showTerminalProgress");
		this.save();
	}

	getAutoUpdateMode(): AutoUpdateMode {
		const value = this.settings.autoUpdateOnStartup;
		return value === "off" ? "off" : "auto";
	}

	setAutoUpdateMode(mode: AutoUpdateMode): void {
		this.globalSettings.autoUpdateOnStartup = mode;
		this.markModified("autoUpdateOnStartup");
		this.save();
	}

	getTuiMode(): TuiMode {
		return this.settings.tuiMode === "regular" ? "regular" : "fullscreen";
	}

	setTuiMode(mode: TuiMode): void {
		this.globalSettings.tuiMode = mode;
		this.markModified("tuiMode");
		this.save();
	}

	getFullscreenExitOutput(): FullscreenExitOutput {
		return this.settings.fullscreenExitOutput === "resume-hint" ? "resume-hint" : "transcript";
	}

	setFullscreenExitOutput(output: FullscreenExitOutput): void {
		this.globalSettings.fullscreenExitOutput = output;
		this.markModified("fullscreenExitOutput");
		this.save();
	}

	getFullscreenScrollbar(): ScrollViewScrollbar {
		const mode = this.settings.fullscreenScrollbar;
		return mode === "always" || mode === "hidden" ? mode : "auto";
	}

	setFullscreenScrollbar(mode: ScrollViewScrollbar): void {
		this.globalSettings.fullscreenScrollbar = mode;
		this.markModified("fullscreenScrollbar");
		this.save();
	}

	getFullscreenCopyOnSelect(): boolean {
		return this.settings.fullscreenCopyOnSelect ?? true;
	}

	setFullscreenCopyOnSelect(enabled: boolean): void {
		this.globalSettings.fullscreenCopyOnSelect = enabled;
		this.markModified("fullscreenCopyOnSelect");
		this.save();
	}

	getFullscreenWheelScrollLines(): WheelScrollLines {
		const lines = this.settings.fullscreenWheelScrollLines;
		return typeof lines === "number" && Number.isFinite(lines)
			? Math.max(1, Math.min(100, Math.floor(lines)))
			: "auto";
	}

	setFullscreenWheelScrollLines(lines: WheelScrollLines): void {
		this.globalSettings.fullscreenWheelScrollLines =
			lines === "auto" ? lines : Math.max(1, Math.min(100, Math.floor(lines)));
		this.markModified("fullscreenWheelScrollLines");
		this.save();
	}

	getImageAutoResize(): boolean {
		return this.settings.images?.autoResize ?? true;
	}

	setImageAutoResize(enabled: boolean): void {
		if (!this.globalSettings.images) {
			this.globalSettings.images = {};
		}
		this.globalSettings.images.autoResize = enabled;
		this.markModified("images", "autoResize");
		this.save();
	}

	getBlockImages(): boolean {
		return this.settings.images?.blockImages ?? false;
	}

	setBlockImages(blocked: boolean): void {
		if (!this.globalSettings.images) {
			this.globalSettings.images = {};
		}
		this.globalSettings.images.blockImages = blocked;
		this.markModified("images", "blockImages");
		this.save();
	}

	getEnabledModels(): string[] | undefined {
		return this.settings.enabledModels;
	}

	/** The resolved `defaultTools` selection, or undefined when no settings layer sets it. */
	getDefaultTools(): string[] | undefined {
		const tools = this.settings.defaultTools;
		if (tools === undefined) return undefined;
		return resolveDefaultTools(Array.isArray(tools) ? tools.filter((tool) => typeof tool === "string") : []);
	}

	setEnabledModels(patterns: string[] | undefined): void {
		this.globalSettings.enabledModels = patterns;
		this.markModified("enabledModels");
		this.save();
	}

	getDoubleEscapeAction(): "fork" | "tree" | "none" {
		return this.settings.doubleEscapeAction ?? "tree";
	}

	setDoubleEscapeAction(action: "fork" | "tree" | "none"): void {
		this.globalSettings.doubleEscapeAction = action;
		this.markModified("doubleEscapeAction");
		this.save();
	}

	getTreeFilterMode(): "default" | "no-tools" | "user-only" | "labeled-only" | "all" {
		const mode = this.settings.treeFilterMode;
		const valid = ["default", "no-tools", "user-only", "labeled-only", "all"];
		return mode && valid.includes(mode) ? mode : "default";
	}

	setTreeFilterMode(mode: "default" | "no-tools" | "user-only" | "labeled-only" | "all"): void {
		this.globalSettings.treeFilterMode = mode;
		this.markModified("treeFilterMode");
		this.save();
	}

	getShowHardwareCursor(): boolean {
		return this.settings.showHardwareCursor ?? process.env.A_CODER_CLI_HARDWARE_CURSOR === "1";
	}

	setShowHardwareCursor(enabled: boolean): void {
		this.globalSettings.showHardwareCursor = enabled;
		this.markModified("showHardwareCursor");
		this.save();
	}

	getEditorPaddingX(): number {
		return this.settings.editorPaddingX ?? 0;
	}

	setEditorPaddingX(padding: number): void {
		this.globalSettings.editorPaddingX = Math.max(0, Math.min(3, Math.floor(padding)));
		this.markModified("editorPaddingX");
		this.save();
	}

	getOutputPad(): 0 | 1 {
		return this.settings.outputPad === 0 ? 0 : 1;
	}

	setOutputPad(padding: 0 | 1): void {
		this.globalSettings.outputPad = padding;
		this.markModified("outputPad");
		this.save();
	}

	getAutocompleteMaxVisible(): number {
		return this.settings.autocompleteMaxVisible ?? 5;
	}

	setAutocompleteMaxVisible(maxVisible: number): void {
		this.globalSettings.autocompleteMaxVisible = Math.max(3, Math.min(20, Math.floor(maxVisible)));
		this.markModified("autocompleteMaxVisible");
		this.save();
	}

	getCodeBlockIndent(): string {
		return this.settings.markdown?.codeBlockIndent ?? "  ";
	}

	getMermaidRenderingMode(): MermaidRenderingMode {
		const mode = this.settings.markdown?.mermaid;
		return mode === "off" || mode === "final" ? mode : "streaming";
	}

	setMermaidRenderingMode(mode: MermaidRenderingMode): void {
		this.globalSettings.markdown ??= {};
		this.globalSettings.markdown.mermaid = mode;
		this.markModified("markdown", "mermaid");
		this.save();
	}

	getWarnings(): WarningSettings {
		return { ...(this.settings.warnings ?? {}) };
	}

	setWarnings(warnings: WarningSettings): void {
		this.globalSettings.warnings = { ...warnings };
		this.markModified("warnings");
		this.save();
	}
}
