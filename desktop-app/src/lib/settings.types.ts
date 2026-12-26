// ============================================================================
// Settings types for a-coder — full mirror of the cli's Settings interface
// (packages/coding-agent/src/core/settings-manager.ts).
// ============================================================================

export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh";

/** How steering/follow-up messages are delivered */
export type MessageDeliveryMode = "one-at-a-time" | "all";

export type TransportSetting = "auto" | "sse" | "websocket" | "websocket-cached";

export type DefaultProjectTrust = "ask" | "always" | "never";

export type PermissionMode = "ask" | "allow" | "read-only" | "auto";

export type DoubleEscapeAction = "fork" | "tree" | "none";

export type TreeFilterMode =
	| "default"
	| "no-tools"
	| "user-only"
	| "labeled-only"
	| "all";

// ============================================================================
// Nested setting groups
// ============================================================================

export interface LocalProviderSettings {
	lmStudioBaseUrl?: string;
	llamaCppBaseUrl?: string;
	ollamaBaseUrl?: string;
	unslothBaseUrl?: string;
	vllmBaseUrl?: string;
	sglangBaseUrl?: string;
}

export interface CompactionSettings {
	enabled?: boolean;
	reserveTokens?: number;
	keepRecentTokens?: number;
}

export type AutoContinueMode = "off" | "compaction" | "smart";

export interface AutoContinueSettings {
	mode?: AutoContinueMode;
	provider?: string;
	model?: string;
	minContinueProbability?: number;
	minProgressProbability?: number;
	maxConsecutive?: number;
}

export interface ResolvedAutoContinueSettings extends Required<Omit<AutoContinueSettings, "provider" | "model">> {
	provider?: string;
	model?: string;
}

/** Inline fill-in-the-middle autocomplete (engine `prediction` settings). */
export interface PredictionSettings {
	/** Master switch. Default false. */
	enabled?: boolean;
	/** "provider/modelId"; defaults to the session model and must support FIM. */
	model?: string;
	/** Idle milliseconds before a request leaves. */
	debounceMs?: number;
	/** Completion budget in tokens. */
	maxTokens?: number;
	/** Abandon a request after this many ms. */
	timeoutMs?: number;
	/** Maximum suffix characters sent to the server. */
	suffixLimit?: number;
}

/** Partial update; `null` clears a field. Mirrors the engine's PredictionSettingsPatch. */
export interface PredictionSettingsPatch {
	enabled?: boolean;
	model?: string | null;
	debounceMs?: number | null;
	maxTokens?: number | null;
	timeoutMs?: number | null;
	suffixLimit?: number | null;
}

export interface CronSettings {
	/** Triage finished scheduled runs with a System One model. Default: true. */
	triage?: boolean;
	/** Model used for scheduled runs, as "provider/model". Blank uses the
	 *  delegated-work model, then the default chat model. Scheduled runs never
	 *  inherit a job session's pinned model implicitly. */
	model?: string;
	/**
	 * Run scheduled tasks on the durable harness: every step is checkpointed, so a
	 * run cut off by a crash or restart resumes instead of failing.
	 */
	durable?: boolean;
}

export interface RecipeSettings {
	/** Enable the `recipe` tool. Default: true. */
	enabled?: boolean;
	/** Allow recipe scripts to call local `models.chat` / `models.classify`. Default: true. */
	models?: boolean;
	/** Where `recipe save` writes when no scope is passed. Default: `project`. */
	defaultScope?: "project" | "user";
	/** Local chat/vision model for recipes when a script omits the model, as `provider/modelId`. */
	chatModel?: string;
	/** Decision model for recipes when a script omits the model, as `provider/modelId`. */
	decisionModel?: string;
}

export interface RecipeSettingsPatch {
	enabled?: boolean;
	models?: boolean;
	defaultScope?: "project" | "user";
	chatModel?: string | null;
	decisionModel?: string | null;
}

export interface DecisionModelInfo {
	provider: string;
	id: string;
	name: string;
	input: ("text" | "image")[];
	contextWindow: number;
}

export interface BranchSummarySettings {
	reserveTokens?: number;
	skipPrompt?: boolean;
}

export interface ProviderRetrySettings {
	timeoutMs?: number;
	maxRetries?: number;
	maxRetryDelayMs?: number;
}

export interface RetrySettings {
	enabled?: boolean;
	maxRetries?: number;
	baseDelayMs?: number;
	provider?: ProviderRetrySettings;
}

export interface TerminalSettings {
	showImages?: boolean;
	imageWidthCells?: number;
	clearOnShrink?: boolean;
	showTerminalProgress?: boolean;
}

export interface ImageSettings {
	autoResize?: boolean;
	blockImages?: boolean;
}

export interface ThinkingBudgetsSettings {
	minimal?: number;
	low?: number;
	medium?: number;
	high?: number;
}

export interface MarkdownSettings {
	codeBlockIndent?: string;
}

export interface WarningSettings {
	anthropicExtraUsage?: boolean;
}


export interface McpServerSettings {
	name?: string;
	command?: string;
	args?: string[];
	env?: Record<string, string>;
	url?: string;
	[key: string]: unknown;
}

export type PermissionRule = string;

export interface PermissionPolicyConfig {
	allow?: PermissionRule[];
	softDeny?: PermissionRule[];
	hardDeny?: PermissionRule[];
}

export type PackageSource =
	| string
	| {
			source: string;
			extensions?: string[];
			skills?: string[];
			prompts?: string[];
			themes?: string[];
	  };

// ============================================================================
// Full settings (mirrors Settings in settings-manager.ts)
// ============================================================================

export interface CliSettings {
	lastChangelogVersion?: string;
	defaultProvider?: string;
	defaultModel?: string;
	/** Default provider/model for delegated subagents; blank inherits the session. */
	subagentProvider?: string;
	subagentModel?: string;
	defaultThinkingLevel?: ThinkingLevel;
	transport?: TransportSetting;
	steeringMode?: "all" | "one-at-a-time";
	followUpMode?: "all" | "one-at-a-time";
	browser?: {
		downloadFolder?: string;
		agentTools?: boolean;
	};
	theme?: string;
	compaction?: CompactionSettings;
	autoContinue?: AutoContinueSettings;
	cron?: CronSettings;
	recipe?: RecipeSettings;
	branchSummary?: BranchSummarySettings;
	retry?: RetrySettings;
	hideThinkingBlock?: boolean;
	/** Stream Inception/Mercury diffusion refinement steps and update the text in place. Default: true. */
	diffusionVisuals?: boolean;
	externalEditor?: string;
	shellPath?: string;
	quietStartup?: boolean;
	defaultProjectTrust?: DefaultProjectTrust;
	shellCommandPrefix?: string;
	npmCommand?: string[];
	collapseChangelog?: boolean;
	enableInstallTelemetry?: boolean;
	enableAnalytics?: boolean;
	trackingId?: string;
	packages?: PackageSource[];
	extensions?: string[];
	skills?: string[];
	prompts?: string[];
	themes?: string[];
	enableSkillCommands?: boolean;
	terminal?: TerminalSettings;
	images?: ImageSettings;
	enabledModels?: string[];
	doubleEscapeAction?: DoubleEscapeAction;
	treeFilterMode?: TreeFilterMode;
	thinkingBudgets?: ThinkingBudgetsSettings;
	editorPaddingX?: number;
	outputPad?: 0 | 1;
	autocompleteMaxVisible?: number;
	showHardwareCursor?: boolean;
	markdown?: MarkdownSettings;
	mcpServers?: McpServerSettings[];
	warnings?: WarningSettings;
	sessionDir?: string;
	permissionMode?: PermissionMode;
	permissionPolicies?: PermissionPolicyConfig;
	httpProxy?: string;
	httpIdleTimeoutMs?: number;
	websocketConnectTimeoutMs?: number;
	/** When true, closing the window hides it to the system tray instead of quitting. */
	minimizeToTray?: boolean;
	/** Local provider base URLs. */
	localProviders?: LocalProviderSettings;
	/** Inline fill-in-the-middle autocomplete. */
	prediction?: PredictionSettings;
	/** Experimental desktop control via cua-driver. Default: false. */
	computerUse?: boolean;
	/** Task-graph dirs untouched this many days are GC'd at engine startup (0 = keep forever). Default 30. */
	taskRetentionDays?: number;
	/** Allow unknown keys so users can hand-edit raw JSON without losing data. */
	[key: string]: unknown;
}

export interface SettingsPaths {
	global: string;
	project?: string;
	auth: string;
	models: string;
	agentDir: string;
}

export interface AuthProvider {
	type: string;
	key?: string;
	env?: Record<string, string>;
	[key: string]: unknown;
}

// ============================================================================
// Runtime state — what the engine reports back.
// ============================================================================

export interface EngineState {
	model: ModelInfo | null;
	thinkingLevel: ThinkingLevel;
	isStreaming: boolean;
	isCompacting: boolean;
	steeringMode: MessageDeliveryMode;
	followUpMode: MessageDeliveryMode;
	sessionFile?: string;
	sessionId?: string;
	sessionName?: string;
	autoCompactionEnabled: boolean;
	messageCount: number;
	pendingMessageCount: number;
	contextUsage?: {
		tokens: number | null;
		contextWindow: number;
		percent: number | null;
	};
}

export interface ModelInfo {
	id: string;
	name: string;
	api: string;
	provider: string;
	reasoning: boolean;
	input?: string[];
	contextWindow: number;
	maxTokens: number;
	cost?: Record<string, number>;
}
