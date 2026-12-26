// ============================================================================
// Declarative schema describing every settings.json key in the cli's Settings
// interface. Drives SettingsPanel so adding a new setting is one entry here.
//
// Each spec maps a dotted path in CliSettings to a widget kind:
//   toggle    — boolean
//   select    — one of `options`
//   number    — integer / float with min/max
//   text      — single-line string
//   textarea  — multi-line string
//   list      — array of strings (CSV-style editor)
//   object    — raw JSON textarea (escape hatch)
//   custom    — render a custom widget by name (Phase B widgets)
//   excluded  — not rendered (link out to raw JSON editor)
//
// Labels and hints are written for a non-technical user. The dotted `path` is
// still the source-of-truth for read/write — it's not shown in the UI except
// inside the Advanced raw JSON editor.
// ============================================================================

import type {
	CliSettings,
	ThinkingLevel,
	TransportSetting,
	DefaultProjectTrust,
	PermissionMode,
	DoubleEscapeAction,
	TreeFilterMode,
	MessageDeliveryMode,
} from "./settings.types";

export type FieldKind =
	| "toggle"
	| "select"
	| "number"
	| "text"
	| "textarea"
	| "list"
	| "path-list"
	| "object"
	| "custom"
	| "excluded";

export interface FieldOption {
	value: string;
	label: string;
}

export interface CliSettingsFieldSpec {
	/** Dotted path inside the settings object, e.g. "compaction.reserveTokens" */
	path: string;
	/** UI label — friendly, no jargon */
	label: string;
	/** Optional helper text — one short sentence */
	hint?: string;
	/** Widget kind */
	kind: FieldKind;
	/** Select-only: list of options */
	options?: FieldOption[];
	/** Number-only: min/max bounds */
	min?: number;
	max?: number;
	/** Number-only: step */
	step?: number;
	/** Custom-widget name; the desktop keeps this union in sync with renderCustom(). */
	widget?: "theme" | "thinking" | "models" | "defaultModel" | "subagents" | "cronModel" | "mcpServers" | "permissionPolicies" | "packages" | "resources" | "completionSound" | "benchRunner" | "onboardingTour" | "computerUse" | "browserSettings" | "chatTextSize" | "interfaceMode" | "chatBackdrop" | "keepAwake" | "autoContinue" | "llamaCpp" | "dependencyCheck" | "fimModel" | "ideEditor" | "recipeChatModel" | "recipeDecisionModel";
	/** If true, change is also pushed to the engine at runtime (not just persisted) */
	runtimeSync?:
		| "thinkingLevel"
		| "steeringMode"
		| "followUpMode"
		| "autoCompaction"
		| "autoRetry"
		| "cronModel"
		| "cronDurable"
		| "diffusionVisuals"
		| "prediction"
		| "recipe";
	/** If true, this field is tucked behind a per-card "Show advanced" disclosure */
	advanced?: boolean;
}

export type SettingsSectionId =
	| "general"
	| "account"
	| "ai-model"
	| "custom-providers"
	| "local-providers"
	| "look-and-feel"
	| "chat-behaviour"
	| "ide"
	| "office"
	| "browser"
	| "privacy"
	| "tools-and-permissions"
	| "external-tools"
	| "extensions"
	| "recipes"
	| "resources"
	| "keybindings"
	| "voice"
	| "platform"
	| "updates"
	| "bench"
	| "advanced";

export interface SettingsSection {
	id: SettingsSectionId;
	navId: string;
	label: string;
	description: string;
	fields?: CliSettingsFieldSpec[];
	/** Optional card grouping inside the section. Cards collapse independently. */
	cards?: SettingsCard[];
	/** If true, the section body is collapsed by default (used for Advanced). */
	defaultCollapsed?: boolean;
}

export interface SettingsCard {
	title: string;
	description?: string;
	fields: CliSettingsFieldSpec[];
	/** If true, the card body collapses behind a "Show advanced" toggle */
	defaultCollapsed?: boolean;
}

// ============================================================================
// Field option lists (friendly labels, canonical cli values)
// ============================================================================

const transportOptions: FieldOption[] = [
	{ value: "auto", label: "Automatic (recommended)" },
	{ value: "sse", label: "Server-sent events" },
	{ value: "websocket", label: "WebSocket" },
	{ value: "websocket-cached", label: "WebSocket (cached)" },
];

const deliveryOptions: FieldOption[] = [
	{ value: "one-at-a-time", label: "One at a time" },
	{ value: "all", label: "All together" },
];

const trustOptions: FieldOption[] = [
	{ value: "ask", label: "Ask each time" },
	{ value: "always", label: "Always trust" },
	{ value: "never", label: "Never trust" },
];

const permissionOptions: FieldOption[] = [
	{ value: "ask", label: "Ask before doing anything" },
	{ value: "allow", label: "Run tools automatically" },
	{ value: "read-only", label: "Read files only" },
	{ value: "auto", label: "Use permission policies" },
];

const recipeScopeOptions: FieldOption[] = [
	{ value: "project", label: "This project" },
	{ value: "user", label: "This computer (user)" },
];

const doubleEscapeOptions: FieldOption[] = [
	{ value: "tree", label: "Open the conversation tree" },
	{ value: "fork", label: "Fork from a previous message" },
	{ value: "none", label: "Do nothing" },
];

const treeFilterOptions: FieldOption[] = [
	{ value: "default", label: "Default" },
	{ value: "no-tools", label: "Hide tool activity" },
	{ value: "user-only", label: "Show only your messages" },
	{ value: "labeled-only", label: "Show only labeled messages" },
	{ value: "all", label: "Show everything" },
];

// ============================================================================
// Sections (nav order = array order)
// ============================================================================

export const SETTINGS_SECTIONS: SettingsSection[] = [
	// ---- General ----------------------------------------------------------
	{
		id: "general",
		navId: "general",
		label: "General",
		description: "Startup and system behaviour.",
		fields: [
			{
				path: "reopenLastProject",
				label: "Reopen last project",
				hint: "Open your last project automatically when you launch the app.",
				kind: "toggle",
			},
			{
				path: "quietStartup",
				label: "Skip welcome banner",
				hint: "Start straight into the chat instead of showing the welcome screen.",
				kind: "toggle",
			},
			{
				path: "collapseChangelog",
				label: "Show short update notes",
				hint: "Keep the changelog brief after each update.",
				kind: "toggle",
			},
			{
				path: "minimizeToTray",
				label: "Keep running in the menu bar",
				hint: "When you close the window, A-Coder stays in the menu bar so you can reopen it quickly.",
				kind: "toggle",
			},
			{
				path: "desktopKeepAwake",
				label: "Keep computer awake",
				hint: "Prevent idle sleep while a long turn is running. This is a per-computer setting.",
				kind: "custom",
				widget: "keepAwake",
			},
			{
				path: "onboardingTour",
				label: "Welcome tour",
				hint: "Replay the guided walkthrough of the app.",
				kind: "custom",
				widget: "onboardingTour",
			},
			{
				path: "dependencies",
				label: "Bundled tools",
				hint: "Re-check the tools A-Coder carries: git, the command shell, the GitHub CLI, Python, and uv.",
				kind: "custom",
				widget: "dependencyCheck",
			},
		],
	},

	// ---- Account ----------------------------------------------------------
	// No fields — the Account section is fully custom (sign-in cards).
	{
		id: "account",
		navId: "account",
		label: "Providers",
		description: "Sign in to AI providers so the assistant can talk to them.",
	},

	// ---- AI model ---------------------------------------------------------
	{
		id: "ai-model",
		navId: "ai-model",
		label: "Models",
		description: "Choose which AI the assistant uses — default model, API providers, and local servers.",
		fields: [
			{
				path: "defaultProvider",
				label: "Default model",
				hint: "Pick the AI you chat with by default.",
				kind: "custom",
				widget: "defaultModel",
			},
			{
				path: "subagentModel",
				label: "Delegated work model",
				hint: "Model used by subagents and background tasks. Blank inherits the session model; an agent definition can override it.",
				kind: "custom",
				widget: "subagents",
			},
			{
				path: "cron.model",
				label: "Scheduled task model",
				hint: "Model used for scheduled runs. Blank uses the delegated work model, then the default chat model — never a job session's pinned model. Set this explicitly to control automation spend.",
				kind: "custom",
				widget: "cronModel",
				runtimeSync: "cronModel",
			},
			{
				path: "cron.durable",
				label: "Crash-proof scheduled runs",
				hint: "Checkpoint every step so a run cut off by a crash or restart resumes where it left off. Checkpoints are pruned after seven days.",
				kind: "toggle",
				runtimeSync: "cronDurable",
				advanced: true,
			},
			{
				path: "defaultThinkingLevel",
				label: "Reasoning",
				hint: "How carefully the AI thinks before answering.",
				kind: "custom",
				widget: "thinking",
				runtimeSync: "thinkingLevel",
			},
			{
				path: "transport",
				label: "Connection",
				hint: "Leave on Automatic unless an IT department told you otherwise.",
				kind: "select",
				options: transportOptions,
				advanced: true,
			},
			{
				path: "enabledModels",
				label: "Models you can switch between",
				hint: "Pick which models appear when you cycle through them.",
				kind: "custom",
				widget: "models",
			},
		],
	},

	// ---- Custom providers -------------------------------------------------
	// No fields — fully custom UI editing models.json (not settings.json).
	// Shares navId "ai-model": it renders as a card on the merged Models page.
	{
		id: "custom-providers",
		navId: "ai-model",
		label: "API providers",
		description: "Connect your own AI model or a service that isn't in the built-in list.",
	},

	// ---- Local providers --------------------------------------------------
	{
		id: "local-providers",
		navId: "ai-model",
		label: "Local models",
		description: "Point A-Coder at a local model server running on this computer.",
		fields: [
			{
				path: "localProviders.lmStudioBaseUrl",
				label: "LM Studio address",
				hint: "Leave blank to use the default http://localhost:1234/v1.",
				kind: "text",
			},
			{
				path: "localProviders.llamaCppBaseUrl",
				label: "llama.cpp address",
				hint: "Leave blank to use the default http://localhost:8080/v1.",
				kind: "text",
			},
			{
				path: "llamaCppControls",
				label: "llama.cpp controls",
				hint: "Live server capabilities, thinking support, and sampling controls.",
				kind: "custom",
				widget: "llamaCpp",
			},
			{
				path: "localProviders.ollamaBaseUrl",
				label: "Ollama address",
				hint: "Leave blank to use the default http://localhost:11434/v1.",
				kind: "text",
			},
			{
				path: "localProviders.unslothBaseUrl",
				label: "Unsloth address",
				hint: "Leave blank to use the default http://localhost:8888/v1.",
				kind: "text",
			},
			{
				path: "localProviders.vllmBaseUrl",
				label: "vLLM address",
				hint: "Leave blank to use the default http://localhost:8000/v1.",
				kind: "text",
			},
			{
				path: "localProviders.sglangBaseUrl",
				label: "SGLang address",
				hint: "Leave blank to use the default http://localhost:30000/v1.",
				kind: "text",
			},
		],
	},

	// ---- Look & feel ------------------------------------------------------
	{
		id: "look-and-feel",
		navId: "look-and-feel",
		label: "Appearance",
		description: "How the app, messages, images and the editor look.",
		fields: [
			{
				path: "theme",
				label: "Theme",
				hint: "Pick how the app looks.",
				kind: "custom",
				widget: "theme",
			},
			{
				path: "chatTextSize",
				label: "Chat text size",
				hint: "Scale the conversation only — sidebar, settings and panes keep their size.",
				kind: "custom",
				widget: "chatTextSize",
			},
			{
				path: "interfaceMode",
				label: "Interface mode",
				hint: "Simple keeps the conversation in front. Advanced shows every panel and readout.",
				kind: "custom",
				widget: "interfaceMode",
			},
			{
				path: "completionSound",
				label: "Turn feedback",
				hint: "A chime and an optional trackpad tap when a turn starts and finishes.",
				kind: "custom",
				widget: "completionSound",
			},
			{
				path: "chatBackdrop",
				label: "Chat backdrop",
				hint: "The wallpaper image behind the conversation — on/off and opacity.",
				kind: "custom",
				widget: "chatBackdrop",
			},
			{
				path: "terminal.showImages",
				label: "Show images in chat",
				hint: "Render images next to the AI's replies.",
				kind: "toggle",
			},
			{
				path: "images.autoResize",
				label: "Auto-shrink large images",
				hint: "Resize big images so they fit on screen.",
				kind: "toggle",
			},
			{
				path: "images.blockImages",
				label: "Don't upload images to the AI",
				hint: "Keep images on your screen only — never sent to a model.",
				kind: "toggle",
			},
			{
				path: "hideThinkingBlock",
				label: "Hide the AI's working notes",
				hint: "Don't show the step-by-step thinking behind each reply.",
				kind: "toggle",
			},
			{
				path: "diffusionVisuals",
				label: "Diffusion visuals",
				hint: "On Inception Mercury, watch the answer refine itself in place instead of typing out. Other models are unaffected.",
				kind: "toggle",
				runtimeSync: "diffusionVisuals",
			},
			{
				path: "autocompleteMaxVisible",
				label: "Autocomplete suggestions",
				hint: "How many suggestions to show while you type.",
				kind: "number",
				min: 1,
				max: 50,
			},
			{
				path: "showHardwareCursor",
				label: "Use the system cursor in the editor",
				kind: "toggle",
				advanced: true,
			},
			{
				path: "outputPad",
				label: "Message padding",
				hint: "Small gap on the left of each message.",
				kind: "number",
				min: 0,
				max: 1,
				advanced: true,
			},
			{
				path: "editorPaddingX",
				label: "Editor side padding",
				hint: "Horizontal space inside the prompt editor.",
				kind: "number",
				min: 0,
				advanced: true,
			},
			{
				path: "markdown.codeBlockIndent",
				label: "Code-block indent",
				hint: "Spaces used to indent code blocks in chat.",
				kind: "text",
				advanced: true,
			},
			{
				path: "terminal.imageWidthCells",
				label: "Image width",
				hint: "Preferred width for inline images.",
				kind: "number",
				min: 10,
				max: 200,
				advanced: true,
			},
			{
				path: "terminal.clearOnShrink",
				label: "Clear empty rows",
				hint: "When output shrinks, drop blank lines.",
				kind: "toggle",
				advanced: true,
			},
			{
				path: "terminal.showTerminalProgress",
				label: "Show terminal progress",
				hint: "Display a progress bar in supported terminals.",
				kind: "toggle",
				advanced: true,
			},
		],
	},

	// ---- Chat behaviour ---------------------------------------------------
	{
		id: "chat-behaviour",
		navId: "chat-behaviour",
		label: "Conversation",
		description: "How new messages join an ongoing chat, and what to do when things go long.",
		cards: [
			{
				title: "While the AI is replying",
				description: "What happens when you type a message while the AI is still streaming.",
				fields: [
					{
						path: "steeringMode",
						label: "New messages while replying",
						hint: "Queue them up and deliver them one at a time, or send them all at once.",
						kind: "select",
						options: deliveryOptions,
						runtimeSync: "steeringMode",
					},
				],
			},
			{
				title: "After the AI finishes",
				description: "What happens when you type a message after the reply is complete.",
				fields: [
					{
						path: "followUpMode",
						label: "New messages after replying",
						hint: "Send the next message straight away, or wait for the current one to finish.",
						kind: "select",
						options: deliveryOptions,
						runtimeSync: "followUpMode",
					},
				],
			},
			{
				title: "Smart auto-continue",
				description: "Use a fast System One decision model to decide when the agent should keep working after a length stop, compaction, or a normal pause.",
				fields: [
					{
						path: "autoContinue",
						label: "Continue automatically",
						hint: "Off is the safest default. Smart lets a local decision model judge whether another turn will make progress.",
						kind: "custom",
						widget: "autoContinue",
					},
				],
			},
			{
				title: "Long chats",
				description: "A-Coder can summarise older messages to keep the chat responsive.",
				defaultCollapsed: true,
				fields: [
					{
						path: "compaction.enabled",
						label: "Summarise older messages automatically",
						hint: "Compress old messages when the conversation gets very long.",
						kind: "toggle",
						runtimeSync: "autoCompaction",
					},
					{
						path: "compaction.reserveTokens",
						label: "Space reserved for the prompt and reply",
						hint: "Roughly how much room stays free for the next question and answer.",
						kind: "number",
						min: 0,
						step: 1024,
						advanced: true,
					},
					{
						path: "compaction.keepRecentTokens",
						label: "Recent conversation to keep unsummarised",
						hint: "How much of the latest chat stays in full detail.",
						kind: "number",
						min: 0,
						step: 1024,
						advanced: true,
					},
					{
						path: "branchSummary.reserveTokens",
						label: "Space reserved for branched summaries",
						hint: "Room set aside when saving a copy of a long conversation.",
						kind: "number",
						min: 0,
						step: 1024,
						advanced: true,
					},
					{
						path: "branchSummary.skipPrompt",
						label: "Don't ask before summarising a branch",
						kind: "toggle",
					},
				],
			},
			{
				title: "When something goes wrong",
				description: "How to recover from network blips and provider errors.",
				defaultCollapsed: true,
				fields: [
					{
						path: "retry.enabled",
						label: "Try again when a request fails",
						hint: "Automatically retry transient errors.",
						kind: "toggle",
						runtimeSync: "autoRetry",
					},
					{
						path: "retry.maxRetries",
						label: "How many times to retry",
						kind: "number",
						min: 0,
						max: 20,
						advanced: true,
					},
					{
						path: "retry.baseDelayMs",
						label: "Wait between retries (ms)",
						kind: "number",
						min: 100,
						step: 100,
						advanced: true,
					},
					{
						path: "retry.provider.timeoutMs",
						label: "Give up after (ms)",
						kind: "number",
						min: 0,
						step: 1000,
						advanced: true,
					},
					{
						path: "retry.provider.maxRetries",
						label: "Provider retries",
						kind: "number",
						min: 0,
						max: 20,
						advanced: true,
					},
					{
						path: "retry.provider.maxRetryDelayMs",
						label: "Max delay between retries (ms)",
						kind: "number",
						min: 0,
						step: 1000,
						advanced: true,
					},
				],
			},
		],
	},

	// ---- IDE / code editor ------------------------------------------------
	// The engine owns inline-completion behaviour (`prediction.*`); the editor
	// preferences beside it are desktop-local and do not follow the scope switch.
	{
		id: "ide",
		navId: "ide",
		label: "Code editor",
		description:
			"The IDE workspace: where completions come from, and how the editor behaves while you write.",
		cards: [
			{
				title: "Inline completions",
				description:
				"Ghost text in the editor, produced by a fill-in-the-middle model. Only models with a FIM endpoint can answer; a chat model would be refused.",
				fields: [
					{
						path: "prediction.enabled",
						label: "Show inline completions",
						hint: "Ask for a completion after you pause typing. This also unmutes the editor's own toggle.",
						kind: "toggle",
						runtimeSync: "prediction",
					},
					{
						path: "prediction.model",
						label: "Completion model",
						hint: "Providers without a FIM endpoint are not listed; local servers appear when their address in Models → Local models is reachable.",
						kind: "custom",
						widget: "fimModel",
						runtimeSync: "prediction",
					},
					{
						path: "prediction.debounceMs",
						label: "Wait before asking (ms)",
						hint: "Idle time that turns a typing burst into one request. 250 feels responsive; raise it on a slow local server.",
						kind: "number",
						min: 0,
						max: 5000,
						step: 50,
						advanced: true,
						runtimeSync: "prediction",
					},
					{
						path: "prediction.maxTokens",
						label: "Completion budget (tokens)",
						hint: "Inline blocks are small; a long reply belongs in the chat, not in the file.",
						kind: "number",
						min: 16,
						max: 4096,
						step: 16,
						advanced: true,
						runtimeSync: "prediction",
					},
					{
						path: "prediction.timeoutMs",
						label: "Give up after (ms)",
						hint: "Abandon a request rather than hang on a half-awake local server.",
						kind: "number",
						min: 250,
						max: 60000,
						step: 250,
						advanced: true,
						runtimeSync: "prediction",
					},
					{
						path: "prediction.suffixLimit",
						label: "Code after the caret sent (characters)",
						hint: "Cap the suffix so a large file does not fill the completion model's context window.",
						kind: "number",
						min: 0,
						max: 100000,
						step: 500,
						advanced: true,
						runtimeSync: "prediction",
					},
				],
			},
			{
				title: "Editor",
				description: "Per-computer editor preferences; changes apply immediately.",
				fields: [
					{
						path: "ideEditor",
						label: "Typography and behaviour",
						hint: "Font size, indentation, minimap, wrapping, whitespace and auto-save.",
						kind: "custom",
						widget: "ideEditor",
					},
				],
			},
		],
	},

	// ---- Office ----------------------------------------------------------
	// Desktop-only preferences for the virtual office: huddle limits and
	// coworker defaults. They live in the desktop UI store, not settings.json.
	{
		id: "office",
		navId: "office",
		label: "Office",
		description: "Huddle size and coworker defaults for the virtual office.",
	},

	// ---- Browser ---------------------------------------------------------
	// The panel's own preferences: they live in the same settings file under
	// the "browser" object, but are desktop-only (the engine ignores them).
	{
		id: "browser",
		navId: "browser",
		label: "Browser",
		description: "The agent browser panel: downloads and AI access to pages.",
		fields: [
			{
				path: "browser",
				label: "Browser panel",
				kind: "custom",
				widget: "browserSettings",
			},
		],
	},

	// ---- Privacy ----------------------------------------------------------
	{
		id: "privacy",
		navId: "privacy",
		label: "Privacy & network",
		description: "What we send out, and how the network behaves.",
		fields: [
			{
				path: "enableInstallTelemetry",
				label: "Tell us when you install",
				hint: "Anonymous ping on first launch so we know the app is being used.",
				kind: "toggle",
			},
			{
				path: "enableAnalytics",
				label: "Share anonymous usage",
				hint: "Opt-in to anonymised usage data. You can switch this off any time.",
				kind: "toggle",
			},
			{
				path: "warnings.anthropicExtraUsage",
				label: "Warn before using Anthropic's paid plan",
				hint: "Show a warning if a request would use Anthropic's extra-usage quota.",
				kind: "toggle",
			},
			{
				path: "httpProxy",
				label: "Network proxy",
				hint: "Proxy URL applied to outbound requests (leave empty for none).",
				kind: "text",
				advanced: true,
			},
			{
				path: "httpIdleTimeoutMs",
				label: "Disconnect after idle (ms)",
				hint: "0 to disable.",
				kind: "number",
				min: 0,
				step: 1000,
				advanced: true,
			},
			{
				path: "websocketConnectTimeoutMs",
				label: "Real-time connection timeout (ms)",
				hint: "0 to disable.",
				kind: "number",
				min: 0,
				step: 1000,
				advanced: true,
			},
		],
	},

	// ---- Tools & permissions ---------------------------------------------
	{
		id: "tools-and-permissions",
		navId: "tools-and-permissions",
		label: "Permissions",
		description: "Decide what the AI is allowed to do on your computer.",
		fields: [
			{
				path: "defaultProjectTrust",
				label: "When you open a new project",
				hint: "Should A-Coder automatically trust it, never trust it, or ask?",
				kind: "select",
				options: trustOptions,
			},
			{
				path: "permissionMode",
				label: "What the AI can do without asking",
				hint: "Ask first, run tools automatically, read only, or use custom permission policies.",
				kind: "select",
				options: permissionOptions,
			},
			{
				path: "computerUse",
				label: "Computer use (experimental)",
				kind: "custom",
				widget: "computerUse",
			},
			{
				path: "taskRetentionDays",
				label: "Task graph history",
				hint: "Delete task-graph directories untouched for this many days at startup (0 keeps everything).",
				kind: "number",
				min: 0,
				max: 365,
			},
			{
				path: "doubleEscapeAction",
				label: "Pressing Escape twice with an empty prompt",
				hint: "What should happen when you press Escape twice in a row?",
				kind: "select",
				options: doubleEscapeOptions,
			},
			{
				path: "treeFilterMode",
				label: "Conversation tree default",
				hint: "What the conversation tree shows by default.",
				kind: "select",
				options: treeFilterOptions,
			},
			{
				path: "externalEditor",
				label: "Editor opened with Ctrl+G",
				hint: "Leave empty to use your system's default editor.",
				kind: "text",
			},
			{
				path: "shellPath",
				label: "Use a different shell",
				hint: "Path to a shell other than the system default.",
				kind: "text",
			},
			{
				path: "shellCommandPrefix",
				label: "Run before every shell command",
				hint: "Useful for setting up aliases before each command.",
				kind: "textarea",
				advanced: true,
			},
			{
				path: "npmCommand",
				label: "npm command",
				hint: "How to run npm for installing extensions.",
				kind: "object",
				advanced: true,
			},
			{
				path: "sessionDir",
				label: "Where to save conversations",
				hint: "Folder where chat history is stored.",
				kind: "text",
				advanced: true,
			},
			{
				path: "enableSkillCommands",
				label: "Show skills as /commands",
				kind: "toggle",
				advanced: true,
			},
		],
	},

	// ---- Voice -----------------------------------------------------------
	{
		id: "voice",
		navId: "voice",
		label: "Voice",
		description: "Speech-to-text and text-to-speech endpoints (OpenAI-compatible).",
	},

	// ---- Extensions -------------------------------------------------------
	// No fields — the Extensions section is a custom marketplace widget.
	{
		id: "extensions",
		navId: "extensions",
		label: "Extensions",
		description: "Browse, install and manage A-Coder extensions, built-in features and Claude Code plugins.",
	},

	// ---- Recipes ----------------------------------------------------------
	{
		id: "recipes",
		navId: "recipes",
		label: "Recipes",
		description: "Configure saved browser and desktop automation scripts, and choose the local models they use.",
		fields: [
			{
				path: "recipe.enabled",
				label: "Enable automation recipes",
				hint: "Let the assistant save and run recipe scripts for repeatable browser or desktop work.",
				kind: "toggle",
				runtimeSync: "recipe",
			},
			{
				path: "recipe.models",
				label: "Allow local model helpers",
				hint: "Let recipes call `models.chat` and `models.classify`. Cloud chat models are never allowed from scripts.",
				kind: "toggle",
				runtimeSync: "recipe",
			},
			{
				path: "recipe.defaultScope",
				label: "Save new recipes",
				hint: "Where new recipes go when the assistant does not pick a scope. Project recipes live in .a-coder-cli/recipes.",
				kind: "select",
				options: recipeScopeOptions,
				runtimeSync: "recipe",
			},
			{
				path: "recipe.chatModel",
				label: "Recipe local model",
				hint: "Local chat/vision model used when a recipe calls models.chat without a model. Leave automatic to pick the first running local model.",
				kind: "custom",
				widget: "recipeChatModel",
				runtimeSync: "recipe",
			},
			{
				path: "recipe.decisionModel",
				label: "Recipe decision model",
				hint: "System One decision model used when a recipe calls models.classify without a model. Leave automatic to follow the global decision model, then the first available one.",
				kind: "custom",
				widget: "recipeDecisionModel",
				runtimeSync: "recipe",
			},
		],
	},

	// ---- Updates ----------------------------------------------------------
	// No fields — the Updates section is a custom widget (current version +
	// manual check; found updates hand off to the app's UpdateModal flow).
	{
		id: "platform",
		navId: "platform",
		label: "Platform server",
		description: "Connect to the local A-Coder platform server: health, workspaces, apply status and a session worker smoke test.",
	},

	// ---- Updates ----------------------------------------------------------
	// No fields — the Updates section is a custom widget (current version +
	// manual check; found updates hand off to the app's UpdateModal flow).
	{
		id: "updates",
		navId: "updates",
		label: "Updates",
		description: "Keep A-Coder Desktop current: check for new versions and install them.",
	},

	// ---- Bench -----------------------------------------------------------
	// No static fields — the Bench section is a custom runner widget that owns
	// its config form, task list, safety confirmation, and live progress.
	{
		id: "bench",
		navId: "bench",
		label: "Bench",
		description: "Benchmark models against this harness: run tasks, grade outcomes, compare pass rates.",
	},

	// ---- Advanced ---------------------------------------------------------
	{
		id: "advanced",
		navId: "advanced",
		label: "Advanced",
		description: "Everything else. Edit settings.json directly when you need fine-grained control.",
		defaultCollapsed: true,
		fields: [
			{
				path: "extensions",
				label: "Local extensions",
				hint: "One path per line.",
				kind: "path-list",
			},
			{
				path: "skills",
				label: "Local skills",
				hint: "One path per line.",
				kind: "path-list",
			},
			{
				path: "prompts",
				label: "Local prompt templates",
				hint: "One path per line.",
				kind: "path-list",
			},
			{
				path: "themes",
				label: "Local themes",
				hint: "One path per line.",
				kind: "path-list",
			},
			{
				path: "permissionPolicies",
				label: "Permission policies",
				hint: "Detailed rules for what the AI may do, used when 'Use permission policies' is on.",
				kind: "custom",
				widget: "permissionPolicies",
			},
			{
				path: "packages",
				label: "Skill packs & add-ons",
				hint: "Sources for extra skills, themes, prompts and extensions.",
				kind: "custom",
				widget: "packages",
			},
			{
				path: "thinkingBudgets",
				label: "Custom thinking budgets",
				hint: "Fine-tune how long the AI thinks at each reasoning level (minimal/low/medium/high).",
				kind: "object",
			},
			{
				path: "lastChangelogVersion",
				label: "Last shown changelog version",
				kind: "text",
			},
		],
	},

	// ---- External tools ---------------------------------------------------

	// ---- Skills -----------------------------------------------------------
	// No fields — fully custom UI for managing skills and advanced resources.
	// (The Composio card was removed with the SDK integration: Composio is an
	// mcpServers entry now — "composio", seeded on fresh installs; manage its
	// consumer key there or via COMPOSIO_API_KEY.)

	// ---- Keybindings ------------------------------------------------------
	// No fields — fully custom UI editing keybindings.json (not settings.json).
	{
		id: "keybindings",
		navId: "keybindings",
		label: "Keybindings",
		description: "Edit keyboard shortcuts for the interactive terminal UI.",
	},
];

// ============================================================================
// Lookup helpers
// ============================================================================

export function findSection(navId: string): SettingsSection | undefined {
	return SETTINGS_SECTIONS.find((s) => s.navId === navId);
}

/** Nav grouping after consolidation. Sections sharing a navId merge into one page. */
const NAV_GROUPS: { label: string; ids: string[] }[] = [
	{ label: "App", ids: ["general", "account"] },
	{
		label: "Assistant",
		ids: ["ai-model", "tools-and-permissions", "external-tools", "extensions", "recipes", "resources"],
	},
	{
		label: "Workspace",
		ids: ["look-and-feel", "chat-behaviour", "ide", "office", "browser", "voice"],
	},
	{
		label: "System",
		ids: ["privacy", "keybindings", "bench", "updates", "platform", "advanced"],
	},
];

/** Legacy section ids that now live on a merged page (deep-link compatibility). */
const NAV_ALIAS: Record<string, string> = {
	"custom-providers": "ai-model",
	"local-providers": "ai-model",
	composio: "external-tools",
};

/** Normalize a legacy deep-link hash to the page it now belongs to. */
export function normalizeNavId(navId: string): string {
	return NAV_ALIAS[navId] ?? navId;
}

/** All sections that render on the page identified by `navId` (after aliasing). */
export function sectionsForNavId(navId: string): SettingsSection[] {
	const id = normalizeNavId(navId);
	return SETTINGS_SECTIONS.filter((s) => s.navId === id);
}

export interface SettingsNavGroup {
	label: string;
	items: { id: string; label: string }[];
}

function navItemMap(): Map<string, { id: string; label: string }> {
	const firstByNav = new Map<string, { id: string; label: string }>();
	for (const s of SETTINGS_SECTIONS) {
		if (!firstByNav.has(s.navId)) {
			firstByNav.set(s.navId, { id: s.navId, label: s.label });
		}
	}
	return firstByNav;
}

/** Grouped navigation for the settings sidebar. */
export function listNavGroups(): SettingsNavGroup[] {
	const firstByNav = navItemMap();
	return NAV_GROUPS.map((group) => ({
		label: group.label,
		items: group.ids
			.map((navId) => firstByNav.get(navId))
			.filter((item): item is { id: string; label: string } => item !== undefined),
	})).filter((group) => group.items.length > 0);
}

/** Flat navigation order (used by the command palette and settings search). */
export function listNavItems(): { id: string; label: string }[] {
	return listNavGroups().flatMap((group) => group.items);
}

// ============================================================================
// Resolve a value at a dotted path inside CliSettings.
// ============================================================================
export function readPath(settings: CliSettings, path: string): unknown {
	const parts = path.split(".");
	let cursor: unknown = settings;
	for (const key of parts) {
		if (cursor == null || typeof cursor !== "object") return undefined;
		cursor = (cursor as Record<string, unknown>)[key];
	}
	return cursor;
}

/**
 * Write a value at a dotted path, returning a new CliSettings object.
 * Auto-creates nested objects along the way (handles "compaction.enabled" → {}).
 */
export function writePath(
	settings: CliSettings,
	path: string,
	value: unknown,
): CliSettings {
	const parts = path.split(".");
	if (parts.length === 0) return settings;

	const result: Record<string, unknown> = { ...settings };
	let cursor: Record<string, unknown> = result;

	for (let i = 0; i < parts.length - 1; i++) {
		const key = parts[i];
		const existing = cursor[key];
		const next: Record<string, unknown> =
			existing && typeof existing === "object" && !Array.isArray(existing)
				? { ...(existing as Record<string, unknown>) }
				: {};
		cursor[key] = next;
		cursor = next;
	}

	const lastKey = parts[parts.length - 1];
	if (value === undefined) {
		delete cursor[lastKey];
	} else {
		cursor[lastKey] = value;
	}

	// Tidy empty objects so we don't write `{ "compaction": {} }`.
	for (let i = parts.length - 2; i >= 0; i--) {
		const key = parts[i];
		const parent = i === 0 ? result : walkPath(result, parts.slice(0, i));
		const child = (parent as Record<string, unknown>)[key];
		if (child && typeof child === "object" && !Array.isArray(child) && Object.keys(child).length === 0) {
			delete (parent as Record<string, unknown>)[key];
		}
	}

	return result as CliSettings;
}

function walkPath(obj: Record<string, unknown>, parts: string[]): Record<string, unknown> {
	let cursor: unknown = obj;
	for (const key of parts) {
		if (cursor == null || typeof cursor !== "object") return {};
		cursor = (cursor as Record<string, unknown>)[key];
	}
	return (cursor as Record<string, unknown>) ?? {};
}

// ============================================================================
// Runtime-sync map: which setting keys also need an engine RPC call.
// ============================================================================
import * as rpc from "./rpc";
import { useIdeStore } from "../stores/ide-store";

export type RuntimeSyncHandler = (path: string, value: unknown) => void;

export function applyRuntimeSync(
	path: string,
	value: unknown,
	scope: "global" | "project" = "global",
): void {
	switch (path) {
		case "defaultThinkingLevel":
			void rpc.setThinkingLevel(value as ThinkingLevel).catch(() => {});
			return;
		case "steeringMode":
			void rpc.setSteeringMode(value as MessageDeliveryMode).catch(() => {});
			return;
		case "followUpMode":
			void rpc.setFollowUpMode(value as MessageDeliveryMode).catch(() => {});
			return;
		case "compaction.enabled":
			void rpc.setAutoCompaction(Boolean(value)).catch(() => {});
			return;
		case "retry.enabled":
			void rpc.setAutoRetry(Boolean(value)).catch(() => {});
			return;
		case "cron.model":
			void rpc.setCronModel(typeof value === "string" && value.trim() ? value.trim() : undefined).catch(() => {});
			return;
		case "cron.durable":
			void rpc.setCronDurableRuns(Boolean(value)).catch(() => {});
			return;
		case "diffusionVisuals":
			void rpc.setDiffusionVisuals(Boolean(value)).catch(() => {});
			return;
		case "prediction.enabled": {
			// One switch for both gates: the engine refuses to complete while this is off, and
			// the editor's local mute would otherwise leave the UI claiming completions are on
			// while nothing ever appears. Turning the engine setting off mutes the editor too.
			const enabled = Boolean(value);
			useIdeStore.getState().setEditorInlineCompletions(enabled);
			void rpc.setPredictionSettings({ enabled }, scope).catch(() => {});
			return;
		}
		case "prediction.model":
			void rpc
				.setPredictionSettings(
					{ model: typeof value === "string" && value.trim() ? value.trim() : null },
					scope,
				)
				.catch(() => {});
			return;
		case "prediction.debounceMs":
		case "prediction.maxTokens":
		case "prediction.timeoutMs":
		case "prediction.suffixLimit": {
			const key = path.slice("prediction.".length) as "debounceMs" | "maxTokens" | "timeoutMs" | "suffixLimit";
			const number = typeof value === "number" && Number.isFinite(value) ? value : null;
			void rpc.setPredictionSettings({ [key]: number }, scope).catch(() => {});
			return;
		}
		case "recipe.enabled":
			void rpc.setRecipeSettings({ enabled: Boolean(value) }, scope).catch(() => {});
			return;
		case "recipe.models":
			void rpc.setRecipeSettings({ models: Boolean(value) }, scope).catch(() => {});
			return;
		case "recipe.defaultScope":
			void rpc
				.setRecipeSettings({ defaultScope: value === "user" ? "user" : "project" }, scope)
				.catch(() => {});
			return;
		case "recipe.chatModel":
			void rpc
				.setRecipeSettings(
					{ chatModel: typeof value === "string" && value.trim() ? value.trim() : null },
					scope,
				)
				.catch(() => {});
			return;
		case "recipe.decisionModel":
			void rpc
				.setRecipeSettings(
					{ decisionModel: typeof value === "string" && value.trim() ? value.trim() : null },
					scope,
				)
				.catch(() => {});
			return;
	}
}

// Helper to silence unused-variable warnings on type-only imports.
export type {
	TransportSetting,
	DefaultProjectTrust,
	PermissionMode,
	DoubleEscapeAction,
	TreeFilterMode,
};
