/**
 * Interactive mode for the coding agent.
 * Handles TUI rendering and user interaction, delegating business logic to AgentSession.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
	type AgentMessage,
	estimateContextTokens,
	type ThinkingLevel as SessionThinkingLevel,
} from "@earendil-works/pi-agent-core";
import {
	type AssistantMessage,
	getProviders,
	type ImageContent,
	type Message,
	type Model,
	type OAuthProviderId,
	type OAuthSelectPrompt,
} from "@earendil-works/pi-ai/compat";
import type {
	AutocompleteItem,
	AutocompleteProvider,
	EditorComponent,
	Keybinding,
	KeyId,
	MarkdownTheme,
	OverlayHandle,
	OverlayOptions,
	ProgramResumeCommand,
	SlashCommand,
	Terminal,
} from "@earendil-works/pi-tui";
import * as TuiLayouts from "@earendil-works/pi-tui";
import {
	CombinedAutocompleteProvider,
	type Component,
	Container,
	fuzzyFilter,
	getCapabilities,
	hyperlink,
	Markdown,
	matchesKey,
	Spacer,
	setCapabilityOverrides,
	setKeybindings,
	setReducedMotion,
	Text,
	TruncatedText,
	type TUI,
	TuiAltScreen,
	TuiMainScreen,
	type TuiMainScreenRenderState,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import chalk from "chalk";
import { execFileSync, spawn, spawnSync } from "child_process";
import { collectDoctorReport, formatDoctorReport } from "../../cli/doctor-command.ts";
import {
	APP_NAME,
	APP_TITLE,
	CONFIG_DIR_NAME,
	getAgentDir,
	getAuthPath,
	getDebugLogPath,
	getDocsPath,
	getMemoryPath,
	getSessionMemoryPath,
	getShareViewerUrl,
	getWorkspaceMemoryPath,
	VERSION,
} from "../../config.ts";
import { listAgentModes, loadAgentModes } from "../../core/agent-modes.ts";
import {
	type AgentSession,
	type AgentSessionEvent,
	type LlamaCppStatus,
	parseSkillBlock,
} from "../../core/agent-session.ts";
import { type AgentSessionRuntime, SessionImportFileNotFoundError } from "../../core/agent-session-runtime.ts";
import { captureCliInstall, captureCliSessionEnd } from "../../core/analytics.ts";
import { formatCloudUsage, parseCloudUsageArgs } from "../../core/cloud-usage.ts";
import { DEFAULT_THINKING_LEVEL } from "../../core/defaults.ts";
import type {
	AutocompleteProviderFactory,
	EditorFactory,
	ExtensionCommandContext,
	ExtensionContext,
	ExtensionRunner,
	ExtensionUIContext,
	ExtensionUIDialogOptions,
	ExtensionWidgetOptions,
	ProjectTrustContext,
	WorkingIndicatorOptions,
} from "../../core/extensions/index.ts";
import type { InProcessSubAgentRecord, MarkdownTransformer, UserQuestion } from "../../core/extensions/types.ts";
import { FooterDataProvider, type ReadonlyFooterDataProvider } from "../../core/footer-data-provider.ts";
import { configureHttpDispatcher, formatHttpIdleTimeoutMs } from "../../core/http-dispatcher.ts";
import { type AppKeybinding, KeybindingsManager } from "../../core/keybindings.ts";
import {
	KEYLESS_LOCAL_API_KEY,
	KEYLESS_LOCAL_PROVIDER_ENV,
	KEYLESS_LOCAL_PROVIDERS,
} from "../../core/local-providers.ts";
import type { McpAppCatalogEntry } from "../../core/mcp/builtin-app-servers.ts";
import { firstClassToolPrefix, reconnectMcpServer } from "../../core/mcp/inline-extension.ts";
import { clearMcpOAuth, getMcpOAuthCredentialState, startMcpOAuthFlow } from "../../core/mcp/oauth.ts";
import { getMcpServerStates } from "../../core/mcp/status-store.ts";
import type { McpServerConfig } from "../../core/mcp/types.ts";
import { createCompactionSummaryMessage } from "../../core/messages.ts";
import { defaultModelPerProvider, findExactModelReferenceMatch, resolveModelScope } from "../../core/model-resolver.ts";
import {
	getActiveOutputStyleName,
	getOutputStyle,
	listOutputStyles,
	loadOutputStyles,
	setActiveOutputStyleName,
} from "../../core/output-styles.ts";
import { DefaultPackageManager } from "../../core/package-manager.ts";
import { BUILT_IN_PROVIDER_DISPLAY_NAMES } from "../../core/provider-display-names.ts";
import type { ResourceDiagnostic } from "../../core/resource-loader.ts";
import { formatMissingSessionCwdPrompt, MissingSessionCwdError } from "../../core/session-cwd.ts";
import {
	archiveSessionFile,
	compactSessionStore,
	formatBytes,
	getSessionStoreStats,
	searchSessions,
} from "../../core/session-maintenance.ts";
import { type SessionEntry, SessionManager, sessionEntryToContextMessages } from "../../core/session-manager.ts";
import type { FullscreenExitOutput, TuiMode } from "../../core/settings-manager.ts";
import { stripAnsi } from "../../utils/ansi.ts";
import { ProgramResumeReporter } from "./program-resume-reporter.ts";
import { createInteractiveTui, createInteractiveTuiReference } from "./tui-renderer.ts";

export { createInteractiveTui, createInteractiveTuiReference } from "./tui-renderer.ts";

import {
	BUILTIN_SLASH_COMMANDS,
	resolveSlashCommand,
	SLASH_COMMANDS,
	type SlashCommandHandler,
	type SlashCommandInvocation,
} from "../../core/slash-commands.ts";
import type { SourceInfo } from "../../core/source-info.ts";
import {
	clearAllBackgroundProcesses,
	completeBackgroundProcess,
	getBackgroundProcesses,
	requestBackground,
	subscribeBackgroundProcesses,
} from "../../core/stores/index.ts";
import { getTaskListId, listTasks, listTasksWithArchive, subscribeTasks } from "../../core/tasks/task-store.ts";
import { isInstallTelemetryEnabled } from "../../core/telemetry.ts";
import { generateDiffString } from "../../core/tools/edit-diff.ts";
import type { PlanExitDecision } from "../../core/tools/plan-mode.ts";
import type { TodoItem } from "../../core/tools/todo.ts";
import type { TruncationResult } from "../../core/tools/truncate.ts";
import { hasTrustRequiringProjectResources, ProjectTrustStore } from "../../core/trust-manager.ts";
import { getChangelogPath, getNewEntries, normalizeChangelogLinks, parseChangelog } from "../../utils/changelog.ts";
import {
	recordAutoUpdateAttempt,
	relaunchSelf,
	runInstallerSelfUpdate,
	shouldAttemptAutoUpdate,
	takeUpdateHandoff,
	type UpdateHandoff,
	writeUpdateHandoff,
} from "../../utils/cli-self-update.ts";
import { copyToClipboard, readClipboardFilePaths, readClipboardText } from "../../utils/clipboard.ts";
import { extensionForImageMimeType, readClipboardImage } from "../../utils/clipboard-image.ts";
import { parseGitUrl } from "../../utils/git.ts";
import { openBrowser } from "../../utils/open-browser.ts";
import { getPiUserAgent } from "../../utils/pi-user-agent.ts";
import { killProcessTree, killTrackedDetachedChildren } from "../../utils/shell.ts";
import { ensureTool } from "../../utils/tools-manager.ts";
import { checkForNewPiVersion, type LatestPiRelease } from "../../utils/version-check.ts";
import { ActivityFeedComponent } from "./components/activity-feed.ts";
import { ArminComponent } from "./components/armin.ts";
import { AssistantMessageComponent } from "./components/assistant-message.ts";
import { BashExecutionComponent } from "./components/bash-execution.ts";
import { BorderedLoader } from "./components/bordered-loader.ts";
import { BranchSummaryMessageComponent } from "./components/branch-summary-message.ts";
import { CommandHelpComponent, type CommandHelpItem } from "./components/command-help.ts";
import { CompactionSummaryMessageComponent } from "./components/compaction-summary-message.ts";
import { CustomEditor } from "./components/custom-editor.ts";
import { CustomEntryComponent } from "./components/custom-entry.ts";
import { CustomMessageComponent } from "./components/custom-message.ts";
import { DaxnutsComponent } from "./components/daxnuts.ts";
import { renderDiff } from "./components/diff.ts";
import { DynamicBorder } from "./components/dynamic-border.ts";
import { EarendilAnnouncementComponent } from "./components/earendil-announcement.ts";
import { ExtensionEditorComponent } from "./components/extension-editor.ts";
import { ExtensionInputComponent } from "./components/extension-input.ts";
import { ExtensionSelectorComponent } from "./components/extension-selector.ts";
import { FooterComponent } from "./components/footer.ts";
import {
	type CollapsedToolInfo,
	extractToolTarget,
	GroupedToolCardComponent,
	isCollapsibleTool,
} from "./components/grouped-tool-card.ts";
import { HistorySearchComponent } from "./components/history-search.ts";
import { formatKeyText, keyDisplayText, keyHint, keyText, rawKeyHint } from "./components/keybinding-hints.ts";
import { pickLoadingVerb } from "./components/loading-verbs.ts";
import { LoginDialogComponent } from "./components/login-dialog.ts";
import {
	McpCatalogComponent,
	McpMenuComponent,
	type McpMenuServer,
	type McpServerAction,
	McpServerFormComponent,
	type McpServerFormValues,
	McpServerMenuComponent,
	type McpServerWithSource,
	McpToolsComponent,
	splitArgs,
} from "./components/mcp-menu.ts";
import {
	buildMemoryItems,
	MEMORY_NEW_FILE_TEMPLATE,
	type MemoryFileEntry,
	MemoryPickerComponent,
} from "./components/memory-picker.ts";
import { createMermaidMarkdownTransformer } from "./components/mermaid.ts";
import { ModelSelectorComponent } from "./components/model-selector.ts";
import { NoticesComponent } from "./components/notices.ts";
import { type AuthSelectorProvider, OAuthSelectorComponent } from "./components/oauth-selector.ts";
import { OutputStyleSelectorComponent } from "./components/output-style-selector.ts";
import { PermissionModeSelectorComponent } from "./components/permission-mode-selector.ts";
import { type PermissionRuleAction, PermissionRulesSelectorComponent } from "./components/permission-rules-selector.ts";
import { PlanExitDialogComponent } from "./components/plan-exit-dialog.ts";
import { ProjectsViewerComponent } from "./components/projects-viewer.ts";
import { QuestionPromptComponent } from "./components/question-prompt.ts";
import { RunningTasksViewerComponent } from "./components/running-tasks-viewer.ts";
import { ScopedModelsSelectorComponent } from "./components/scoped-models-selector.ts";
import { SessionPickSelectorComponent } from "./components/session-pick-selector.ts";
import { SessionSelectorComponent } from "./components/session-selector.ts";
import { SettingsSelectorComponent } from "./components/settings-selector.ts";
import { SkillInvocationMessageComponent } from "./components/skill-invocation-message.ts";
import {
	BranchSummaryStatusIndicator,
	CompactionStatusIndicator,
	IdleStatus,
	RetryStatusIndicator,
	type StatusIndicator,
	WorkingStatusIndicator,
} from "./components/status-indicator.ts";
import { StatusLineComponent, type StatusLineContext } from "./components/status-line.ts";
import { StatusRailComponent } from "./components/status-rail.ts";
import { TaskListComponent } from "./components/task-list.ts";
import { TaskPanelComponent } from "./components/task-panel.ts";
import { ThemeGalleryComponent } from "./components/theme-gallery.ts";
import { ThinkingSelectorComponent } from "./components/thinking-selector.ts";
import { readTodosFromBranch, TodoListComponent } from "./components/todo-list.ts";
import { ToolExecutionComponent } from "./components/tool-execution.ts";
import { TranscriptOverlayComponent } from "./components/transcript-overlay.ts";
import { TreeSelectorComponent } from "./components/tree-selector.ts";
import { TrustSelectorComponent } from "./components/trust-selector.ts";
import { UserMessageComponent } from "./components/user-message.ts";
import { UserMessageSelectorComponent } from "./components/user-message-selector.ts";
import { WelcomeBannerComponent } from "./components/welcome-banner.ts";
import { buildContextBreakdownLines } from "./context-command.ts";
import { CronTui } from "./cron-commands.ts";
import { runDiffCommand } from "./diff-command.ts";
import { getModelSearchText } from "./model-search.ts";
import { OfficeTui } from "./office-commands.ts";
import { ProjectTui } from "./project-commands.ts";
import { suggestSlashCommandName } from "./slash-command-suggestions.ts";
import {
	getAvailableThemes,
	getAvailableThemesWithPaths,
	getEditorTheme,
	getMarkdownTheme,
	getThemeByName,
	onThemeChange,
	setRegisteredThemes,
	stopThemeWatcher,
	Theme,
	type ThemeColor,
	theme,
} from "./theme/theme.ts";
import { InteractiveThemeController } from "./theme/theme-controller.ts";

/** Interface for components that can be expanded/collapsed */
interface Expandable {
	setExpanded(expanded: boolean): void;
}

interface LastToolOutput {
	toolName: string;
	args: Record<string, unknown>;
	result: {
		content?: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
		details?: unknown;
	};
}

function isExpandable(obj: unknown): obj is Expandable {
	return typeof obj === "object" && obj !== null && "setExpanded" in obj && typeof obj.setExpanded === "function";
}

interface WorkingStatusEditor extends EditorComponent {
	readonly embedWorkingStatus: boolean;
	setWorkingStatusIndicator(indicator: StatusIndicator | undefined): void;
}

function isWorkingStatusEditor(editor: EditorComponent): editor is WorkingStatusEditor {
	return (
		"embedWorkingStatus" in editor &&
		editor.embedWorkingStatus === true &&
		"setWorkingStatusIndicator" in editor &&
		typeof editor.setWorkingStatusIndicator === "function"
	);
}

class ExpandableText extends Text implements Expandable {
	private readonly getCollapsedText: () => string;
	private readonly getExpandedText: () => string;

	constructor(
		getCollapsedText: () => string,
		getExpandedText: () => string,
		expanded = false,
		paddingX = 0,
		paddingY = 0,
	) {
		super(expanded ? getExpandedText() : getCollapsedText(), paddingX, paddingY);
		this.getCollapsedText = getCollapsedText;
		this.getExpandedText = getExpandedText;
	}

	setExpanded(expanded: boolean): void {
		this.setText(expanded ? this.getExpandedText() : this.getCollapsedText());
	}
}

type CompactionQueuedMessage = {
	text: string;
	mode: "steer" | "followUp";
};

type RenderSessionItem = AgentMessage | Extract<SessionEntry, { type: "custom" }>;

function isCustomSessionEntry(item: RenderSessionItem): item is Extract<SessionEntry, { type: "custom" }> {
	return "type" in item && item.type === "custom";
}

const DEAD_TERMINAL_ERROR_CODES = new Set(["EIO", "EPIPE", "ENOTCONN"]);

function isDeadTerminalError(error: unknown): boolean {
	if (!error || typeof error !== "object" || !("code" in error)) {
		return false;
	}
	const code = (error as NodeJS.ErrnoException).code;
	return code !== undefined && DEAD_TERMINAL_ERROR_CODES.has(code);
}

const ANTHROPIC_SUBSCRIPTION_AUTH_WARNING =
	"Anthropic subscription auth is active. Third-party harness usage draws from extra usage and is billed per token, not your Claude plan limits. Manage extra usage at https://claude.ai/settings/usage.";

function isAnthropicSubscriptionAuthKey(apiKey: string | undefined): boolean {
	return typeof apiKey === "string" && apiKey.startsWith("sk-ant-oat");
}

function isUnknownModel(model: Model<any> | undefined): boolean {
	return !!model && model.provider === "unknown" && model.id === "unknown" && model.api === "unknown";
}

function quoteIfNeeded(value: string): string {
	if (value.length > 0 && !/[^a-zA-Z0-9_\-./~:@]/.test(value)) {
		return value;
	}
	return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Arguments that open the session in a new process, or undefined while the session has no file to open. */
function getResumeArgs(sessionManager: SessionManager): string[] | undefined {
	if (!sessionManager.isPersisted()) return undefined;

	const sessionFile = sessionManager.getSessionFile();
	if (!sessionFile || !fs.existsSync(sessionFile)) return undefined;

	const args = [APP_NAME];
	if (!sessionManager.usesDefaultSessionDir()) {
		args.push("--session-dir", sessionManager.getSessionDir());
	}
	args.push("--session", sessionManager.getSessionId());
	return args;
}

/** The resume command as shell text for the user to copy. */
export function formatResumeCommand(sessionManager: SessionManager): string | undefined {
	if (!process.stdout.isTTY) return undefined;
	return getResumeArgs(sessionManager)?.map(quoteIfNeeded).join(" ");
}

/**
 * The command a terminal runs to bring this session back (OSC 7577): the command printed on exit plus the
 * restriction and resource flags pi was started with, run in the session's directory. Undefined, so the terminal
 * clears it, when there is no session file, or when flags were typed in another directory than the session's:
 * a relative path in them would point elsewhere, and a session without its restrictions must not come back.
 */
export function getProgramResumeCommand(
	sessionManager: SessionManager,
	resumeFlags: readonly string[],
): ProgramResumeCommand | undefined {
	const argv = getResumeArgs(sessionManager);
	if (!argv) return undefined;
	const cwd = sessionManager.getCwd();
	// pi never changes its working directory, so it is still the one the flags were typed in.
	if (resumeFlags.length > 0 && path.resolve(cwd) !== path.resolve(process.cwd())) return undefined;
	return { argv: [...argv, ...resumeFlags], cwd };
}

function hasDefaultModelProvider(providerId: string): providerId is keyof typeof defaultModelPerProvider {
	return providerId in defaultModelPerProvider;
}

const BEDROCK_PROVIDER_ID = "amazon-bedrock";

const BUILT_IN_MODEL_PROVIDERS = new Set<string>(getProviders());

/** Default base URL shown in the /login base-URL dialog per keyless provider. */
const KEYLESS_LOGIN_DEFAULT_URLS: Record<string, string> = {
	"lm-studio": "http://localhost:1234/v1",
	"llama-cpp": "http://localhost:8080/v1",
	ollama: "http://localhost:11434/v1",
	unsloth: "http://localhost:8888/v1",
	vllm: "http://localhost:8000/v1",
	sglang: "http://localhost:30000/v1",
};

export function isApiKeyLoginProvider(
	providerId: string,
	oauthProviderIds: ReadonlySet<string>,
	builtInProviderIds: ReadonlySet<string> = BUILT_IN_MODEL_PROVIDERS,
): boolean {
	if (BUILT_IN_PROVIDER_DISPLAY_NAMES[providerId]) {
		return true;
	}
	if (builtInProviderIds.has(providerId)) {
		return false;
	}
	return !oauthProviderIds.has(providerId);
}

/**
 * Options for InteractiveMode initialization.
 */
export interface InteractiveModeOptions {
	/** Providers that were migrated to auth.json (shows warning) */
	migratedProviders?: string[];
	/** Warning message if session model couldn't be restored */
	modelFallbackMessage?: string;
	/** Cwd to trust after reload if it gained a .pi directory during this implicitly trusted session. */
	autoTrustOnReloadCwd?: string;
	/** Initial message to send on startup (can include @file content) */
	initialMessage?: string;
	/** Images to attach to the initial message */
	initialImages?: ImageContent[];
	/** Additional messages to send after the initial message */
	initialMessages?: string[];
	/** Force verbose startup (overrides quietStartup setting) */
	verbose?: boolean;
	/** TUI layout mode. Overrides the tuiMode setting for this invocation. */
	tuiMode?: TuiMode;
	/** Terminal implementation. Defaults to the current process terminal. */
	terminal?: Terminal;
	/**
	 * Token the terminal set in `OSC7577_TOKEN`, taken out of the environment before any child process starts.
	 * When set, pi tells the terminal how to resume the session after the terminal restarts.
	 */
	programResumeToken?: string;
	/** Restriction and resource flags as typed (`Args.resumeFlags`), repeated in the OSC 7577 resume command. */
	programResumeFlags?: readonly string[];
}

export class InteractiveMode {
	private runtimeHost: AgentSessionRuntime;
	private renderer: TuiMainScreen | TuiAltScreen;
	private ui: TUI;
	private programResume: ProgramResumeReporter | undefined;
	private mainScreenRenderState: TuiMainScreenRenderState | undefined;
	private loadedResourcesContainer: Container;
	private chatContainer: Container;
	private documentContainer: Container;
	private fullscreenLayoutRoot: Component | undefined;
	private transcriptScrollView: TuiLayouts.ScrollView | undefined;
	private readonly onRightClickPaste = (): void => {
		void this.handleRightClickPaste();
	};
	private pendingMessagesContainer: Container;
	/** Running-tool feed above the editor; the transcript tool cards stay the record. */
	private readonly activityFeed: ActivityFeedComponent;

	private statusContainer: Container;
	private defaultEditor: CustomEditor;
	private editor: EditorComponent;
	private editorComponentFactory: EditorFactory | undefined;
	private autocompleteProvider: AutocompleteProvider | undefined;
	private autocompleteProviderWrappers: AutocompleteProviderFactory[] = [];
	private fdPath: string | undefined;
	private editorContainer: Container;
	private footer: FooterComponent;
	/** Extra footer row driven by the `ui.statusLine` settings command (undefined when unset). */
	private statusLineComponent: StatusLineComponent | undefined;
	private footerDataProvider: FooterDataProvider;
	/** Rewrites markdown (user/assistant text) before terminal rendering — built-in Mermaid + extension-registered. */
	private readonly mermaidMarkdownTransformer: MarkdownTransformer = createMermaidMarkdownTransformer({
		getMode: () => this.settingsManager.getMermaidRenderingMode(),
		theme,
	});
	// Stored so the same manager can be injected into custom editors, selectors, and extension UI.
	private keybindings: KeybindingsManager;
	private version: string;
	private isInitialized = false;
	private isReloading = false;
	private onInputCallback?: (text: string) => void;
	private pendingUserInputs: string[] = [];
	private activeStatusIndicator: StatusIndicator | undefined = undefined;
	/** Wall-clock start of the live prompt; mirrors the footer's elapsed slot. */
	private turnStartedAt: number | undefined;
	/** Terminal-tab state: idle / agent running / blocked on the user. */
	private terminalTitleState: "idle" | "running" | "attention" = "idle";
	private activeWorkingIndicatorEmbedded = false;
	private readonly idleStatus = new IdleStatus();
	private workingMessage: string | undefined = undefined;
	private workingVisible = true;
	private workingIndicatorOptions: WorkingIndicatorOptions | undefined = undefined;
	private currentWorkingVerb = pickLoadingVerb(theme.spinner.verbs);
	/** Present-continuous label from the in-progress todo/task, shown in the spinner. */
	private activeFormLabel: string | undefined = undefined;
	private taskStoreUnsubscribe: (() => void) | undefined = undefined;
	private readonly defaultHiddenThinkingLabel = "Thinking...";
	private hiddenThinkingLabel = this.defaultHiddenThinkingLabel;

	private lastSigintTime = 0;
	private lastEscapeTime = 0;
	private changelogMarkdown: string | undefined = undefined;
	private startupNoticesShown = false;
	private anthropicSubscriptionWarningShown = false;

	// Status line tracking (for mutating immediately-sequential status updates)
	private lastStatusSpacer: Spacer | undefined = undefined;
	private lastStatusText: Text | undefined = undefined;

	// Streaming message tracking
	private streamingComponent: AssistantMessageComponent | undefined = undefined;
	private streamingMessage: AssistantMessage | undefined = undefined;

	// Tool execution tracking: toolCallId -> component
	private pendingTools = new Map<string, ToolExecutionComponent>();

	/** Dispose all pending tool components and clear the map. */
	private clearPendingTools(): void {
		this.activityFeed.clear();
		for (const component of this.pendingTools.values()) {
			component.dispose();
		}
		this.pendingTools.clear();
	}

	/**
	 * Scan backwards from the end of the chat container for consecutive
	 * completed collapsible tool components (read, grep, ls) and replace
	 * them with a single GroupedToolCardComponent. Mirrors easy-agent's
	 * GroupedReadSearchCard — a turn that reads 6 files + greps twice
	 * shouldn't print 8 separate cards.
	 */
	private tryCollapseConsecutiveTools(): void {
		const children = this.chatContainer.children;
		const collapsible: ToolExecutionComponent[] = [];
		let i = children.length - 1;
		while (i >= 0) {
			const child = children[i];
			if (child instanceof ToolExecutionComponent && child.isCompleted() && isCollapsibleTool(child.getToolName())) {
				collapsible.unshift(child);
				i--;
			} else if (child instanceof GroupedToolCardComponent) {
				if (collapsible.length > 0) {
					// New collapsible run below an existing group: merge into it.
					for (const c of collapsible) {
						this.chatContainer.removeChild(c);
					}
					child.absorb(
						collapsible.map((c) => ({
							toolName: c.getToolName(),
							target: extractToolTarget(c.getToolName(), c.getArgs()),
						})),
						collapsible,
					);
					this.ui.requestRender();
				}
				return;
			} else {
				break;
			}
		}
		if (collapsible.length < 2) return;
		// Extract info; the member components stay alive inside the group card
		// so it can expand back into them.
		const members: CollapsedToolInfo[] = collapsible.map((c) => ({
			toolName: c.getToolName(),
			target: extractToolTarget(c.getToolName(), c.getArgs()),
		}));
		for (const c of collapsible) {
			this.chatContainer.removeChild(c);
		}
		this.chatContainer.addChild(new GroupedToolCardComponent(members, collapsible));
		this.ui.requestRender();
	}

	// Tool output expansion state
	private toolOutputExpanded = false;

	// Thinking block visibility state
	private hideThinkingBlock = false;
	private outputPad = 1;
	/** While in plan mode, auto-accept remaining mutating tools without a
	 * prompt until plan mode is disabled. Set by the "auto-accept rest of plan"
	 * permission option so the user doesn't approve every edit one-by-one. */
	private planAutoAccept = false;

	// Skill commands: command name -> skill file path
	private skillCommands = new Map<string, string>();

	// Agent subscription unsubscribe function
	private unsubscribe?: () => void;
	private signalCleanupHandlers: Array<() => void> = [];

	// Track if editor is in bash mode (text starts with !)
	private isBashMode = false;

	// Track current bash execution component
	private bashComponent: BashExecutionComponent | undefined = undefined;

	// Track pending bash components (shown in pending area, moved to chat on submit)
	private pendingBashComponents: BashExecutionComponent[] = [];

	// Background-activity status rail (sub-agents + background processes, one
	// line flush below the editor) and the grouped end-of-transcript notices.
	private statusRail = new StatusRailComponent();
	private notices = new NoticesComponent();
	private statusRailTimer: ReturnType<typeof setInterval> | undefined;
	private taskPanel = new TaskPanelComponent();
	private unsubscribeSubAgents?: () => void;
	private unsubscribeBackgroundProcesses?: () => void;
	private runningTasksViewer?: RunningTasksViewerComponent;
	private projectsViewer?: ProjectsViewerComponent;

	// Auto-compaction state
	private autoCompactionEscapeHandler?: () => void;

	// Auto-retry state
	private retryEscapeHandler?: () => void;

	// Messages queued while compaction is running
	private compactionQueuedMessages: CompactionQueuedMessage[] = [];

	// Shutdown state
	private shutdownRequested = false;

	// Extension UI state
	// Overlay that temporarily replaces the editor. Either the extension
	// selector or the ask_user_question prompt; both extend Container.
	// dispose() is optional — only components holding resources (timers)
	// implement it.
	private extensionSelector: (Container & { dispose?(): void }) | undefined = undefined;
	private extensionInput: ExtensionInputComponent | undefined = undefined;
	private extensionEditor: ExtensionEditorComponent | undefined = undefined;
	private extensionTerminalInputSubscriptions = new Set<{
		handler: (data: string) => { consume?: boolean; data?: string } | undefined;
		unsubscribe: () => void;
	}>();
	private transcriptOverlay: TranscriptOverlayComponent | undefined = undefined;
	private transcriptOverlayHandle: OverlayHandle | undefined = undefined;
	private pagerOverlay: TranscriptOverlayComponent | undefined = undefined;
	private pagerOverlayHandle: OverlayHandle | undefined = undefined;
	private lastToolOutput: LastToolOutput | undefined = undefined;

	// Extension widgets (components rendered above/below the editor)
	private extensionWidgetsAbove = new Map<string, Component & { dispose?(): void }>();
	private extensionWidgetsBelow = new Map<string, Component & { dispose?(): void }>();
	private widgetContainerAbove!: Container;
	private widgetContainerBelow!: Container;

	// Custom footer from extension (undefined = use built-in footer)
	private customFooter: (Component & { dispose?(): void }) | undefined = undefined;

	// Header container that holds the built-in or custom header
	private headerContainer: Container;

	// Built-in header (logo + keybinding hints + changelog)
	private builtInHeader: Component | undefined = undefined;
	// Welcome banner model line, updated when the session model changes.
	private welcomeBanner: WelcomeBannerComponent | undefined;

	// Custom header from extension (undefined = use built-in header)
	private customHeader: (Component & { dispose?(): void }) | undefined = undefined;

	private options: InteractiveModeOptions;
	private autoTrustOnReloadCwd: string | undefined;
	private themeController: InteractiveThemeController;
	private readonly officeTui: OfficeTui;
	private readonly cronTui: CronTui;
	private readonly projectTui: ProjectTui;

	/**
	 * Dispatch table: one implementation per handler id. Typed as a Record over
	 * the registry's handler union, so a command cannot exist without a handler
	 * (or a handler without a command) without a compile error.
	 */
	private readonly slashCommandHandlers: Record<
		SlashCommandHandler,
		(invocation: SlashCommandInvocation) => void | Promise<void>
	> = {
		help: ({ arg }) => {
			this.editor.setText("");
			this.showCommandHelp(arg?.trim() ?? "");
		},
		settings: () => {
			this.showSettingsSelector();
			this.editor.setText("");
		},
		model: async ({ arg }) => {
			this.editor.setText("");
			await this.handleModelCommand(arg?.trim() || undefined);
		},
		permission: () => {
			this.showPermissionModeSelector();
			this.editor.setText("");
		},
		plan: () => {
			this.togglePlanMode();
			this.editor.setText("");
		},
		permissions: () => {
			this.showPermissionRulesSelector();
			this.editor.setText("");
		},
		outputStyle: ({ arg }) => {
			this.handleOutputStyleCommand(arg?.trim() || undefined);
			this.editor.setText("");
		},
		mode: async ({ arg }) => {
			this.editor.setText("");
			await this.handleModeCommand(arg?.trim() || undefined);
		},
		theme: () => {
			this.showThemeSelector();
			this.editor.setText("");
		},
		thinking: ({ arg }) => {
			this.editor.setText("");
			this.handleThinkingCommand(arg?.trim() || undefined);
		},
		scopedModels: async () => {
			this.editor.setText("");
			await this.showModelsSelector();
		},
		export: async ({ rawText }) => {
			await this.handleExportCommand(rawText);
			this.editor.setText("");
		},
		import: async ({ rawText }) => {
			await this.handleImportCommand(rawText);
			this.editor.setText("");
		},
		share: async () => {
			await this.handleShareCommand();
			this.editor.setText("");
		},
		copy: async () => {
			await this.handleCopyCommand();
			this.editor.setText("");
		},
		memory: async () => {
			this.editor.setText("");
			await this.showMemoryPicker();
		},
		name: ({ rawText }) => {
			this.handleNameCommand(rawText);
			this.editor.setText("");
		},
		session: () => {
			this.handleSessionCommand();
			this.editor.setText("");
		},
		context: () => {
			this.handleContextCommand();
			this.editor.setText("");
		},
		usage: async ({ arg }) => {
			this.editor.setText("");
			await this.handleUsageCommand(arg?.trim());
		},
		diff: ({ arg, rawText }) => {
			const raw = (arg ?? "").trim();
			const parsed = raw === "" ? 1 : Number(raw);
			if (!Number.isInteger(parsed) || parsed < 1) {
				this.editor.setText("");
				this.showStatus("Usage: /diff [n] — show working-tree changes and the last n turns' file edits");
				return;
			}
			this.editor.setText("");
			this.editor.addToHistory?.(rawText);
			void this.handleDiffCommand(parsed);
		},
		office: async ({ arg, rawText }) => {
			this.editor.setText("");
			this.editor.addToHistory?.(rawText);
			await this.officeTui.handle(arg?.trim() || undefined);
		},
		cron: async ({ arg, rawText }) => {
			this.editor.setText("");
			this.editor.addToHistory?.(rawText);
			await this.cronTui.handle(arg?.trim() || undefined);
		},
		project: async ({ arg, rawText }) => {
			this.editor.setText("");
			this.editor.addToHistory?.(rawText);
			const trimmed = arg?.trim();
			if (!trimmed || trimmed === "ui") {
				await this.showProjectsViewer();
				return;
			}
			await this.projectTui.handle(trimmed);
		},
		schedule: async ({ arg, rawText }) => {
			this.editor.setText("");
			this.editor.addToHistory?.(rawText);
			const trimmed = arg?.trim();
			if (!trimmed) await this.cronTui.handle(undefined);
			else if (!(await this.cronTui.handleNatural(trimmed))) await this.cronTui.handle(trimmed);
		},
		changelog: () => {
			this.handleChangelogCommand();
			this.editor.setText("");
		},
		hotkeys: () => {
			this.handleHotkeysCommand();
			this.editor.setText("");
		},
		fork: () => {
			this.showUserMessageSelector();
			this.editor.setText("");
		},
		clone: async () => {
			this.editor.setText("");
			await this.handleCloneCommand();
		},
		tree: () => {
			this.showTreeSelector();
			this.editor.setText("");
		},
		trust: () => {
			this.showTrustSelector();
			this.editor.setText("");
		},
		login: () => {
			this.showOAuthSelector("login");
			this.editor.setText("");
		},
		logout: () => {
			this.showOAuthSelector("logout");
			this.editor.setText("");
		},
		new: async () => {
			this.editor.setText("");
			await this.handleClearCommand();
		},
		compact: async ({ arg }) => {
			this.editor.setText("");
			await this.handleCompactCommand(arg?.trim() || undefined);
		},
		resume: () => {
			this.showSessionSelector();
			this.editor.setText("");
		},
		reload: async () => {
			this.editor.setText("");
			await this.handleReloadCommand();
		},
		subagents: async () => {
			this.editor.setText("");
			await this.handleSubagentsCommand();
		},
		mcp: ({ arg }) => {
			this.editor.setText("");
			void this.handleMcpCommand((arg ?? "").trim());
		},
		llama: () => {
			this.editor.setText("");
			void this.handleLlamaCommand();
		},
		doctor: () => {
			this.editor.setText("");
			// Strip ANSI: the CLI formatter uses chalk, the TUI renders its own.
			this.printInfoBlock(formatDoctorReport(collectDoctorReport()).replace(/\x1b\[[0-9;]*m/g, ""));
		},
		debug: () => {
			this.handleDebugCommand();
			this.editor.setText("");
		},
		search: ({ arg }) => {
			this.editor.setText("");
			void this.handleSearchCommand((arg ?? "").trim());
		},
		sessions: ({ arg }) => {
			this.editor.setText("");
			void this.handleSessionsCommand((arg ?? "").trim());
		},
		skills: ({ arg }) => {
			this.editor.setText("");
			void this.handleSkillsCommand((arg ?? "").trim());
		},
		open: ({ arg }) => {
			this.editor.setText("");
			void this.handleOpenCommand((arg ?? "").trim());
		},
		image: ({ arg }) => {
			this.editor.setText("");
			void this.handleImageCommand((arg ?? "").trim());
		},
		todos: () => {
			this.editor.setText("");
			this.showTodosPanel();
		},
		tasks: () => {
			this.editor.setText("");
			void this.showTasksPanel();
		},
		rewind: ({ arg }) => {
			this.editor.setText("");
			void this.handleRewindCommand((arg ?? "").trim());
		},
		clear: async () => {
			this.editor.setText("");
			await this.handleClearConversationCommand();
		},
		quit: async () => {
			this.editor.setText("");
			await this.shutdown();
		},
		arminSaysHi: () => {
			this.handleArminSaysHi();
			this.editor.setText("");
		},
		dementedElves: () => {
			this.handleDementedDelves();
			this.editor.setText("");
		},
	};

	// Convenience accessors
	private get session(): AgentSession {
		return this.runtimeHost.session;
	}
	private get agent() {
		return this.session.agent;
	}
	private get sessionManager() {
		return this.session.sessionManager;
	}
	private get settingsManager() {
		return this.session.settingsManager;
	}

	constructor(runtimeHost: AgentSessionRuntime, options: InteractiveModeOptions = {}) {
		this.runtimeHost = runtimeHost;
		setCapabilityOverrides(this.settingsManager.getTerminalCapabilityOverrides());
		this.options = options;
		this.autoTrustOnReloadCwd = options.autoTrustOnReloadCwd;
		this.runtimeHost.setBeforeSessionInvalidate(() => {
			this.resetExtensionUI();
		});
		this.runtimeHost.setRebindSession(async () => {
			await this.rebindCurrentSession({ renderBeforeBind: true });
		});
		this.version = VERSION;
		const tuiMode = options.tuiMode ?? this.settingsManager.getTuiMode();
		this.options = { ...options, tuiMode };
		this.renderer = createInteractiveTui({
			tuiMode,
			showHardwareCursor: this.settingsManager.getShowHardwareCursor(),
			logDirectory: getAgentDir(),
			terminal: options.terminal,
			fullscreenCopyOnSelect: this.settingsManager.getFullscreenCopyOnSelect(),
			fullscreenWheelScrollLines: this.settingsManager.getFullscreenWheelScrollLines(),
		});
		// Stable reference for components while InteractiveMode replaces the active renderer.
		this.ui = createInteractiveTuiReference(() => this.renderer as TUI);
		if (options.programResumeToken) {
			this.programResume = new ProgramResumeReporter(
				options.programResumeToken,
				() => this.ui.terminal,
				() => getProgramResumeCommand(this.sessionManager, options.programResumeFlags ?? []),
			);
		}
		// Notices auto-expire after a few seconds; re-render when they do.
		this.notices.onExpire = () => this.ui.requestRender();
		this.officeTui = new OfficeTui(runtimeHost, (text) => this.printOfficeText(text));
		this.cronTui = new CronTui(
			runtimeHost,
			(text) => this.printCronText(text),
			async (text) => {
				const prompt = `Set up this scheduled task using the schedule_task tool. User request: ${text}`;
				if (runtimeHost.session.isStreaming) {
					await runtimeHost.session.prompt(prompt, { streamingBehavior: "followUp" });
				} else {
					await runtimeHost.session.prompt(prompt);
				}
			},
		);
		this.projectTui = new ProjectTui({
			session: runtimeHost.session,
			settingsManager: this.settingsManager,
			print: (text) => this.printCronText(text),
		});
		this.ui.setClearOnShrink(this.settingsManager.getClearOnShrink());
		setReducedMotion(this.settingsManager.getReducedMotion());
		this.headerContainer = new Container();
		this.loadedResourcesContainer = new Container();
		this.chatContainer = new Container();
		this.documentContainer = new Container();
		this.documentContainer.addChild(this.headerContainer);
		this.documentContainer.addChild(this.loadedResourcesContainer);
		this.documentContainer.addChild(this.chatContainer);
		this.pendingMessagesContainer = new Container();
		this.statusContainer = new Container();
		this.activityFeed = new ActivityFeedComponent(() => this.ui.requestRender());
		this.widgetContainerAbove = new Container();
		this.widgetContainerBelow = new Container();
		this.keybindings = KeybindingsManager.create();
		setKeybindings(this.keybindings);
		const editorPaddingX = this.settingsManager.getEditorPaddingX();
		const autocompleteMaxVisible = this.settingsManager.getAutocompleteMaxVisible();
		this.defaultEditor = new CustomEditor(this.ui, getEditorTheme(), this.keybindings, {
			paddingX: editorPaddingX,
			autocompleteMaxVisible,
			embedWorkingStatus: true,
		});
		this.editor = this.defaultEditor;
		this.editorContainer = new Container();
		this.editorContainer.addChild(this.editor as Component);
		this.footerDataProvider = new FooterDataProvider(this.sessionManager.getCwd());
		this.footer = new FooterComponent(this.session, this.footerDataProvider);
		this.initStatusLine();
		this.footer.setAutoCompactEnabled(this.session.autoCompactionEnabled);

		// Load hide thinking block setting
		this.hideThinkingBlock = this.settingsManager.getHideThinkingBlock();
		this.outputPad = this.settingsManager.getOutputPad();

		// Register themes from resource loader and initialize
		setRegisteredThemes(this.session.resourceLoader.getThemes().themes);
		this.themeController = new InteractiveThemeController(this.ui, {
			getSettingsManager: () => this.settingsManager,
			showError: (message) => this.showError(message),
			onChanged: () => this.updateEditorBorderColor(),
		});
	}

	private getAutocompleteSourceTag(sourceInfo?: SourceInfo): string | undefined {
		if (!sourceInfo) {
			return undefined;
		}

		const scopePrefix = sourceInfo.scope === "user" ? "u" : sourceInfo.scope === "project" ? "p" : "t";
		const source = sourceInfo.source.trim();

		if (source === "auto" || source === "local" || source === "cli") {
			return scopePrefix;
		}

		if (source.startsWith("npm:")) {
			return `${scopePrefix}:${source}`;
		}

		const gitSource = parseGitUrl(source);
		if (gitSource) {
			const ref = gitSource.ref ? `@${gitSource.ref}` : "";
			return `${scopePrefix}:git:${gitSource.host}/${gitSource.path}${ref}`;
		}

		return scopePrefix;
	}

	private prefixAutocompleteDescription(description: string | undefined, sourceInfo?: SourceInfo): string | undefined {
		const sourceTag = this.getAutocompleteSourceTag(sourceInfo);
		if (!sourceTag) {
			return description;
		}
		return description ? `[${sourceTag}] ${description}` : `[${sourceTag}]`;
	}

	private getBuiltInCommandConflictDiagnostics(extensionRunner: ExtensionRunner): ResourceDiagnostic[] {
		const builtinNames = new Set(BUILTIN_SLASH_COMMANDS.map((command) => command.name));
		return extensionRunner
			.getRegisteredCommands()
			.filter((command) => builtinNames.has(command.name))
			.map((command) => ({
				type: "warning" as const,
				message:
					command.invocationName === command.name
						? `Extension command '/${command.name}' conflicts with built-in interactive command. Skipping in autocomplete.`
						: `Extension command '/${command.name}' conflicts with built-in interactive command. Available as '/${command.invocationName}'.`,
				path: command.sourceInfo.path,
			}));
	}

	private createBaseAutocompleteProvider(): AutocompleteProvider {
		// Define commands for autocomplete
		const slashCommands: SlashCommand[] = BUILTIN_SLASH_COMMANDS.map((command) => ({
			name: command.name,
			description: command.description,
		}));

		const modelCommand = slashCommands.find((command) => command.name === "model");
		if (modelCommand) {
			modelCommand.getArgumentCompletions = (prefix: string): AutocompleteItem[] | null => {
				// Get available models (scoped or from registry)
				const models =
					this.session.scopedModels.length > 0
						? this.session.scopedModels.map((s) => s.model)
						: this.session.modelRegistry.getAvailable();

				if (models.length === 0) return null;

				// Create items with provider/id format
				const items = models.map((m) => ({
					id: m.id,
					provider: m.provider,
					name: m.name,
					label: `${m.provider}/${m.id}`,
				}));

				// Fuzzy filter by model ID + provider in either order.
				const filtered = fuzzyFilter(items, prefix, getModelSearchText);

				if (filtered.length === 0) return null;

				return filtered.map((item) => ({
					value: item.label,
					label: item.id,
					description: item.provider,
				}));
			};
		}

		const outputStyleCommand = slashCommands.find((command) => command.name === "output-style");
		if (outputStyleCommand) {
			outputStyleCommand.getArgumentCompletions = (prefix: string): AutocompleteItem[] | null => {
				const styles = listOutputStyles().filter((style) => style.name !== getActiveOutputStyleName());
				const filtered = fuzzyFilter(styles, prefix, (style) => style.name);
				if (filtered.length === 0) return null;
				return filtered.map((style) => ({
					value: style.name,
					label: style.name,
					description: this.prefixAutocompleteDescription(style.description),
				}));
			};
		}

		const thinkCommand = slashCommands.find((command) => command.name === "think");
		if (thinkCommand) {
			thinkCommand.getArgumentCompletions = (prefix: string): AutocompleteItem[] | null => {
				const levels = this.session.getAvailableThinkingLevels().map((l) => String(l));
				const filtered = levels.filter((l) => l.startsWith(prefix.toLowerCase()));
				if (filtered.length === 0) return null;
				return filtered.map((l) => ({
					value: l,
					label: l,
					description: l === this.session.thinkingLevel ? "current" : undefined,
				}));
			};
		}

		const thinkingCommand = slashCommands.find((command) => command.name === "thinking");
		if (thinkingCommand) {
			thinkingCommand.getArgumentCompletions = (prefix: string): AutocompleteItem[] | null => {
				const levels = this.session.getAvailableThinkingLevels().map((l) => String(l));
				const filtered = levels.filter((l) => l.startsWith(prefix.toLowerCase()));
				if (filtered.length === 0) return null;
				return filtered.map((l) => ({
					value: l,
					label: l,
					description: l === this.session.thinkingLevel ? "current" : undefined,
				}));
			};
		}

		// Nested sub-command suggestions (easy-agent commandPalette parity):
		// verbs the command actually consumes, filtered by what the user typed.
		const officeCommand = slashCommands.find((command) => command.name === "office");
		if (officeCommand) {
			const officeVerbs: Array<{ value: string; description: string }> = [
				{ value: "hire", description: "Hire a coworker (/office hire Atlas | Scout | Watches the repo)" },
				{ value: "huddle", description: "Create a huddle (/office huddle standup @atlas @nova)" },
				{ value: "tell", description: "DM a coworker (/office tell @atlas look at the tests)" },
				{ value: "say", description: "Address the whole office (/office say standup in 5)" },
				{ value: "stop", description: "Hold a coworker (/office stop @atlas)" },
				{ value: "errands", description: "List scheduled errands" },
			];
			officeCommand.getArgumentCompletions = (prefix: string): AutocompleteItem[] | null => {
				const prefixLower = prefix.toLowerCase();
				const filtered = officeVerbs.filter((v) => v.value.startsWith(prefixLower));
				if (filtered.length === 0) return null;
				return filtered.map((v) => ({ value: v.value, label: v.value, description: v.description }));
			};
		}

		const projectCommand = slashCommands.find((command) => command.name === "project");
		if (projectCommand) {
			const projectVerbs: Array<{ value: string; description: string }> = [
				{ value: "ui", description: "Open the interactive durable-projects dashboard (/project)" },
				{
					value: "start",
					description: "Create a durable project from this session's plan file (/project start <goal>)",
				},
				{ value: "run", description: "Run or attach to a project (/project run <id>)" },
				{
					value: "status",
					description: "Show a project, budget, usage, and pending requests (/project status <id>)",
				},
				{ value: "list", description: "List durable projects" },
				{ value: "pending", description: "List pending approvals and questions" },
				{ value: "approve", description: "Approve a parked tool call (/project approve <key>)" },
				{ value: "deny", description: "Deny a parked tool call (/project deny <key>)" },
				{ value: "answer", description: "Answer a parked ask_user question (/project answer <key> <text>)" },
				{ value: "resume", description: "Resume parked or running projects" },
				{ value: "stop", description: "Stop a project (/project stop <id>)" },
			];
			projectCommand.getArgumentCompletions = (prefix: string): AutocompleteItem[] | null => {
				const prefixLower = prefix.toLowerCase();
				const filtered = projectVerbs.filter((v) => v.value.startsWith(prefixLower));
				if (filtered.length === 0) return null;
				return filtered.map((v) => ({ value: v.value, label: v.value, description: v.description }));
			};
		}

		const cronCommand = slashCommands.find((command) => command.name === "cron");
		if (cronCommand) {
			const cronVerbs: Array<{ value: string; description: string }> = [
				{
					value: "add",
					description:
						"Schedule a task (/cron add <name> every:30m|daily:HH:MM|weekly:mon,wed@HH:MM|once:<ISO> <prompt>)",
				},
				{ value: "run", description: "Run a task now (/cron run <name>)" },
				{ value: "pause", description: "Pause a task (/cron pause <name>)" },
				{ value: "resume", description: "Resume a task (/cron resume <name>)" },
				{ value: "remove", description: "Delete a task (/cron remove <name>)" },
			];
			cronCommand.getArgumentCompletions = (prefix: string): AutocompleteItem[] | null => {
				const prefixLower = prefix.toLowerCase();
				const filtered = cronVerbs.filter((v) => v.value.startsWith(prefixLower));
				if (filtered.length === 0) return null;
				return filtered.map((v) => ({ value: v.value, label: v.value, description: v.description }));
			};
		}

		const exportCommand = slashCommands.find((command) => command.name === "export");
		if (exportCommand) {
			const exportFormats: Array<{ value: string; description: string }> = [
				{ value: "session.html", description: "Export as styled HTML" },
				{ value: "session.jsonl", description: "Export as raw JSONL (re-importable)" },
			];
			exportCommand.getArgumentCompletions = (prefix: string): AutocompleteItem[] | null => {
				const prefixLower = prefix.toLowerCase();
				// Match on the full value, or on the extension when the prefix has a dot.
				const dotIdx = prefixLower.lastIndexOf(".");
				const filtered = exportFormats.filter((f) => {
					if (dotIdx >= 0) {
						const ext = prefixLower.slice(dotIdx + 1);
						return f.value.toLowerCase().endsWith(prefixLower.slice(dotIdx)) && ext.length > 0;
					}
					return f.value.startsWith(prefixLower);
				});
				if (filtered.length === 0) return null;
				return filtered.map((f) => ({ value: f.value, label: f.value, description: f.description }));
			};
		}

		// Convert prompt templates to SlashCommand format for autocomplete
		const templateCommands: SlashCommand[] = this.session.promptTemplates.map((cmd) => ({
			name: cmd.name,
			description: this.prefixAutocompleteDescription(cmd.description, cmd.sourceInfo),
			...(cmd.argumentHint && { argumentHint: cmd.argumentHint }),
		}));

		// Convert extension commands to SlashCommand format
		const builtinCommandNames = new Set(slashCommands.map((c) => c.name));
		const extensionCommands: SlashCommand[] = this.session.extensionRunner
			.getRegisteredCommands()
			.filter((cmd) => !builtinCommandNames.has(cmd.name))
			.map((cmd) => ({
				name: cmd.invocationName,
				description: this.prefixAutocompleteDescription(cmd.description, cmd.sourceInfo),
				getArgumentCompletions: cmd.getArgumentCompletions,
			}));

		// Build skill commands from session.skills (if enabled)
		this.skillCommands.clear();
		const skillCommandList: SlashCommand[] = [];
		if (this.settingsManager.getEnableSkillCommands()) {
			for (const skill of this.session.resourceLoader.getSkills().skills) {
				const commandName = `skill:${skill.name}`;
				this.skillCommands.set(commandName, skill.filePath);
				skillCommandList.push({
					name: commandName,
					description: this.prefixAutocompleteDescription(skill.description, skill.sourceInfo),
				});
			}
		}

		return new CombinedAutocompleteProvider(
			[...slashCommands, ...templateCommands, ...extensionCommands, ...skillCommandList],
			this.sessionManager.getCwd(),
			this.fdPath,
		);
	}

	private setupAutocompleteProvider(): void {
		let provider = this.createBaseAutocompleteProvider();
		const triggerCharacters: string[] = [];
		for (const wrapProvider of this.autocompleteProviderWrappers) {
			provider = wrapProvider(provider);
			triggerCharacters.push(...(provider.triggerCharacters ?? []));
		}
		if (triggerCharacters.length > 0) {
			provider.triggerCharacters = [...new Set(triggerCharacters)];
		}

		this.autocompleteProvider = provider;
		this.defaultEditor.setAutocompleteProvider(provider);
		if (this.editor !== this.defaultEditor) {
			this.editor.setAutocompleteProvider?.(provider);
		}
	}

	private showStartupNoticesIfNeeded(): void {
		if (this.startupNoticesShown) {
			return;
		}
		this.startupNoticesShown = true;

		if (!this.changelogMarkdown) {
			return;
		}

		if (this.chatContainer.children.length > 0) {
			this.chatContainer.addChild(new Spacer(1));
		}
		this.chatContainer.addChild(new DynamicBorder());
		if (this.settingsManager.getCollapseChangelog()) {
			const versionMatch = this.changelogMarkdown.match(/##\s+\[?(\d+\.\d+\.\d+)\]?/);
			const latestVersion = versionMatch ? versionMatch[1] : this.version;
			const condensedText = `Updated to v${latestVersion}. Use ${theme.bold("/changelog")} to view full changelog.`;
			this.chatContainer.addChild(new Text(condensedText, 1, 0));
		} else {
			this.chatContainer.addChild(new Text(theme.bold(theme.fg("accent", "What's New")), 1, 0));
			this.chatContainer.addChild(new Spacer(1));
			this.chatContainer.addChild(
				new Markdown(this.changelogMarkdown.trim(), 1, 0, this.getMarkdownThemeWithSettings()),
			);
			this.chatContainer.addChild(new Spacer(1));
		}
		this.chatContainer.addChild(new DynamicBorder());
	}

	/** Push the current fullscreen scrollbar setting into the active renderer. */
	private applyFullscreenScrollbarSetting(): void {
		const mode = this.settingsManager.getFullscreenScrollbar();
		this.transcriptScrollView?.setScrollbar(mode);
	}

	/** Mount the shared component tree onto a (possibly newly created) renderer. */
	private mountInteractiveTui(tui: TuiMainScreen | TuiAltScreen, components: readonly Component[]): void {
		for (const component of components) tui.addChild(component);
		if (TuiLayouts.isViewportTUI(tui)) {
			if (!this.fullscreenLayoutRoot) throw new Error("Fullscreen layout is not initialized");
			tui.setLayoutRoot(this.fullscreenLayoutRoot);
		}
	}

	/**
	 * Stop the active renderer for shutdown. In fullscreen mode the alt-screen is
	 * torn down by the renderer itself; `fullscreenExitOutput` chooses whether the
	 * last transcript view is reprinted into the scrollback before exiting.
	 */
	private stopInteractiveTui(fullscreenExitOutput: FullscreenExitOutput): void {
		if (this.renderer.mode === "fullscreen" && fullscreenExitOutput === "transcript") {
			// Fold state back so the reprinted transcript shows the compact view.
			while (this.renderer.hasOverlayEntries) this.renderer.hideOverlay();
			this.renderer.renderNow();
		}
		this.ui.stop({ preserveScreen: this.renderer.mode === "fullscreen" });
	}

	/**
	 * Switch between the regular and fullscreen renderers, preserving focus and the
	 * rendered component tree. Returns false when a modality (overlay) blocks the
	 * switch.
	 */
	private switchTuiMode(mode: TuiMode, restoreProgress = true, startRenderer = true): boolean {
		const previousUi = this.renderer;
		if (mode === previousUi.mode) return true;
		if (previousUi.hasOverlayEntries) return false;

		const components = [...previousUi.children];
		const focus = previousUi.getFocusedComponent();
		const terminal = previousUi.terminal;
		const showHardwareCursor = previousUi.getShowHardwareCursor();
		const clearOnShrink = previousUi.getClearOnShrink();
		const onDebug = previousUi.onDebug;
		if (previousUi instanceof TuiMainScreen) {
			this.mainScreenRenderState = previousUi.captureRenderState();
		}

		previousUi.stop({ preserveScreen: true });
		previousUi.setFocus(null);
		previousUi.clear();
		if (TuiLayouts.isViewportTUI(previousUi)) previousUi.setLayoutRoot(undefined);

		const nextUi = createInteractiveTui({
			tuiMode: mode,
			showHardwareCursor,
			logDirectory: getAgentDir(),
			terminal,
			onRightClickPaste: this.onRightClickPaste,
			fullscreenCopyOnSelect: this.settingsManager.getFullscreenCopyOnSelect(),
			fullscreenWheelScrollLines: this.settingsManager.getFullscreenWheelScrollLines(),
		});
		nextUi.setClearOnShrink(clearOnShrink);
		nextUi.onDebug = onDebug;
		if (nextUi instanceof TuiMainScreen && this.mainScreenRenderState) {
			nextUi.restoreRenderState(this.mainScreenRenderState);
		}
		this.renderer = nextUi;
		this.options.tuiMode = mode;
		this.mountInteractiveTui(nextUi, components);
		nextUi.invalidate();
		nextUi.setFocus(focus);
		if (!startRenderer) return true;
		nextUi.start();
		this.themeController.rebindTui();
		this.rebindExtensionTerminalInputListeners();
		if (
			restoreProgress &&
			this.settingsManager.getShowTerminalProgress() &&
			(this.session.isStreaming || this.session.isCompacting)
		) {
			terminal.setProgress(true);
		}
		return true;
	}

	async init(): Promise<void> {
		if (this.isInitialized) return;

		// The renderer is not mounted yet, so a slow resource/MCP load otherwise
		// leaves a blank terminal with no sign that anything is happening.
		if (process.stdout.isTTY && (this.options.verbose || !this.settingsManager.getQuietStartup())) {
			process.stdout.write(`${chalk.dim("Starting A-Coder — loading session, skills and MCP servers…")}\n`);
		}

		this.registerSignalHandlers();

		// Load changelog (only show new entries, skip for resumed sessions)
		this.changelogMarkdown = this.getChangelogForDisplay();

		// Ensure fd and rg are available (downloads if missing, adds to PATH via getBinDir)
		// Both are needed: fd for autocomplete, rg for grep tool and bash commands
		const [fdPath] = await Promise.all([ensureTool("fd"), ensureTool("rg")]);
		this.fdPath = fdPath;

		if (this.session.scopedModels.length > 0 && (this.options.verbose || !this.settingsManager.getQuietStartup())) {
			const modelList = this.session.scopedModels
				.map((sm) => {
					const thinkingStr = sm.thinkingLevel ? `:${sm.thinkingLevel}` : "";
					return `${sm.model.id}${thinkingStr}`;
				})
				.join(", ");
			const cycleKeys = this.keybindings.getKeys("app.model.cycleForward");
			const cycleHint =
				cycleKeys.length > 0
					? theme.fg("muted", ` (${formatKeyText(cycleKeys.join("/"), { capitalize: true })} to cycle)`)
					: "";
			console.log(theme.fg("dim", `Model scope: ${modelList}${cycleHint}`));
		}

		// Notices scroll with the transcript (they sit between chat and the pending dock).
		this.documentContainer.addChild(this.notices);

		// Build the transcript/dock layout used by the fullscreen renderer; the regular
		// renderer lays the same components out linearly.
		const transcriptScrollView = new TuiLayouts.ScrollView(this.documentContainer, {
			follow: "end",
			primary: true,
			overscroll: "chain",
			scrollbar: this.settingsManager.getFullscreenScrollbar(),
			scrollbarTrackStyle: (text) => theme.fg("scrollbarTrack", text),
			scrollbarThumbStyle: (text) => theme.fg("scrollbarThumb", text),
		});
		this.transcriptScrollView = transcriptScrollView;

		// Bundle ours' extra dock rows into single containers for the fullscreen layout.
		const dockOf = (components: readonly Component[]): Component => {
			const container = new Container();
			for (const c of components) container.addChild(c);
			return container;
		};

		// Build the fullscreen layout root (transcript scroll view + input dock) once.
		if (!this.fullscreenLayoutRoot) {
			const dock = new TuiLayouts.VStack([
				{ component: this.pendingMessagesContainer, shrink: 1, minSize: 0 },
				{ component: this.statusContainer, shrink: 1, minSize: 0 },
				{ component: this.activityFeed, shrink: 1, minSize: 0 },
				{ component: dockOf([this.widgetContainerAbove, this.taskPanel]), shrink: 1, minSize: 0 },
				{ component: this.editorContainer, shrink: 1, minSize: 3 },
				{ component: dockOf([this.statusRail, this.widgetContainerBelow]), shrink: 1, minSize: 0 },
				{
					component: dockOf([this.statusLineComponent ?? new Container(), this.footer]),
					shrink: 1,
					minSize: 0,
				},
			]);
			this.fullscreenLayoutRoot = new TuiLayouts.VStack([
				{ component: transcriptScrollView, basis: 0, grow: 1, shrink: 1, minSize: 1 },
				{ component: dock, basis: "auto", grow: 0, shrink: 1, minSize: 1 },
			]);
		}

		// Mount the shared component tree onto the active renderer.
		this.mountInteractiveTui(this.renderer, [
			this.documentContainer,
			this.pendingMessagesContainer,
			this.statusContainer,
			this.activityFeed,
			this.widgetContainerAbove,
			this.taskPanel,
			this.editorContainer,
			this.statusRail,
			this.widgetContainerBelow,
			...(this.statusLineComponent ? [this.statusLineComponent] : []),
			this.footer,
		]);
		this.ui.setFocus(this.editor);

		this.setupKeyHandlers();
		this.setupEditorSubmitHandler();

		// Start the UI before initializing extensions so session_start handlers can use interactive dialogs
		this.ui.start();
		this.programResume?.report();
		this.cronTui.start();
		this.isInitialized = true;

		// Subscribe to task store updates so the spinner label reflects the
		// current in-progress task's activeForm.
		this.taskStoreUnsubscribe = subscribeTasks(() => {
			this.updateActiveFormLabel();
			void this.syncTaskPanel();
		});

		await this.themeController.applyFromSettings();

		// Add header with keybindings from config (unless silenced)
		if (this.options.verbose || !this.settingsManager.getQuietStartup()) {
			// Welcome banner: ASCII art wordmark + model/mode/cwd info block
			this.welcomeBanner = new WelcomeBannerComponent({
				version: this.version,
				modelId: this.session.model?.id,
				permissionMode: this.session.permissionMode,
				cwd: this.sessionManager.getCwd(),
				ui: this.ui,
			});

			// Build startup instructions using keybinding hint helpers
			const hint = (keybinding: AppKeybinding, description: string) => keyHint(keybinding, description);

			const expandedInstructions = [
				hint("app.interrupt", "to interrupt"),
				hint("app.help", "for command help"),
				hint("app.clear", "to clear"),
				rawKeyHint(`${keyText("app.clear")} twice`, "to exit"),
				hint("app.exit", "to exit (empty)"),
				hint("app.suspend", "to suspend"),
				keyHint("tui.editor.deleteToLineEnd", "to delete to end"),
				hint("app.thinking.cycle", "to cycle thinking level"),
				rawKeyHint(`${keyText("app.model.cycleForward")}/${keyText("app.model.cycleBackward")}`, "to cycle models"),
				hint("app.model.select", "to select model"),
				hint("app.tools.expand", "to expand tools"),
				hint("app.transcript.toggle", "for transcript"),
				hint("app.bash.background", "to background bash"),
				hint("app.backgrounds.view", "for background processes"),
				hint("app.thinking.toggle", "to expand thinking"),
				hint("app.editor.external", "for external editor"),
				rawKeyHint("/", "for commands"),
				rawKeyHint("!", "to run bash"),
				rawKeyHint("!!", "to run bash (no context)"),
				hint("app.message.followUp", "to queue follow-up"),
				hint("app.message.dequeue", "to edit all queued messages"),
				hint("app.clipboard.pasteImage", "to paste image"),
				rawKeyHint("drop files", "to attach"),
			].join("\n");
			const compactInstructions = [
				hint("app.interrupt", "interrupt"),
				rawKeyHint(`${keyText("app.clear")}/${keyText("app.exit")}`, "clear/exit"),
				rawKeyHint("/", "commands"),
				rawKeyHint("!", "bash"),
				hint("app.tools.expand", "more"),
			].join(theme.fg("muted", " · "));
			const compactOnboarding = theme.fg(
				"dim",
				`Press ${keyText("app.tools.expand")} to show full startup help and loaded resources.`,
			);
			const onboarding = theme.fg(
				"dim",
				`${APP_NAME} can explain its own features and look up its docs. Ask it how to use or extend ${APP_NAME}.`,
			);
			this.builtInHeader = new ExpandableText(
				() => `${compactInstructions}\n${compactOnboarding}\n\n${onboarding}`,
				() => `${expandedInstructions}\n\n${onboarding}`,
				this.getStartupExpansionState(),
				1,
				0,
			);

			// Setup UI layout
			this.headerContainer.addChild(new Spacer(1));
			this.headerContainer.addChild(this.welcomeBanner);
			this.headerContainer.addChild(new Spacer(1));
			this.headerContainer.addChild(this.builtInHeader);
			this.headerContainer.addChild(new Spacer(1));
		} else {
			// Minimal header when silenced
			this.builtInHeader = new Text("", 0, 0);
			this.headerContainer.addChild(this.builtInHeader);
		}
		this.ui.requestRender();

		// Initialize extensions first so resources are shown before messages
		await this.rebindCurrentSession();

		// Render initial messages AFTER showing loaded resources
		this.renderInitialMessages();

		// Set up theme file watcher
		onThemeChange(() => {
			this.ui.invalidate();
			this.updateEditorBorderColor();
			this.ui.requestRender();
		});

		// Set up git branch watcher (uses provider instead of footer)
		this.footerDataProvider.onBranchChange(() => {
			this.ui.requestRender();
		});

		// Initialize available provider count for footer display
		await this.updateAvailableProviderCount();
	}

	/**
	 * Update terminal title with session name and cwd. The leading glyph tracks
	 * activity so the tab itself says running / needs input while unfocused.
	 */
	private updateTerminalTitle(): void {
		const cwdBasename = path.basename(this.sessionManager.getCwd());
		const sessionName = this.sessionManager.getSessionName();
		const prefix = this.terminalTitleState === "running" ? "◐ " : this.terminalTitleState === "attention" ? "● " : "";
		const base = sessionName ? `${APP_TITLE} - ${sessionName} - ${cwdBasename}` : `${APP_TITLE} - ${cwdBasename}`;
		this.ui.terminal.setTitle(`${prefix}${base}`);
	}

	private setTerminalTitleState(state: "idle" | "running" | "attention"): void {
		if (this.terminalTitleState === state) return;
		this.terminalTitleState = state;
		this.updateTerminalTitle();
	}

	/**
	 * Run the interactive mode. This is the main entry point.
	 * Initializes the UI, shows warnings, processes initial messages, and starts the interactive loop.
	 */
	async run(): Promise<void> {
		await this.init();

		// Report the outcome of a previous self-update (writeUpdateHandoff runs
		// right before the update relaunch). Cleared on read so it shows once.
		const updateHandoff = takeUpdateHandoff();
		if (updateHandoff) {
			this.showUpdateHandoffNote(updateHandoff);
		}

		// Start version check asynchronously. In "auto" mode (default), a new
		// release triggers the one-shot installer and a re-exec so the user lands
		// on the new version without a manual restart. See `cli-self-update.ts`.
		checkForNewPiVersion(this.version).then(async (newRelease) => {
			if (!newRelease) return;
			if (this.settingsManager.getAutoUpdateMode() === "auto") {
				await this.maybeAutoSelfUpdate(newRelease);
				return;
			}
			this.showNewVersionNotification(newRelease);
		});

		// Start package update check asynchronously
		this.checkForPackageUpdates().then((updates) => {
			if (updates.length > 0) {
				this.showPackageUpdateNotification(updates);
			}
		});

		// Check tmux keyboard setup asynchronously
		this.checkTmuxKeyboardSetup().then((warning) => {
			if (warning) {
				this.showWarning(warning);
			}
		});

		// Show startup warnings
		const { migratedProviders, modelFallbackMessage, initialMessage, initialImages, initialMessages } = this.options;

		if (migratedProviders && migratedProviders.length > 0) {
			this.showWarning(`Migrated credentials to auth.json: ${migratedProviders.join(", ")}`);
		}

		const modelsJsonError = this.session.modelRegistry.getError();
		if (modelsJsonError) {
			this.showError(`models.json error: ${modelsJsonError}`);
		}

		if (modelFallbackMessage) {
			this.showWarning(modelFallbackMessage);
		}

		void this.maybeWarnAboutAnthropicSubscriptionAuth();

		// Process initial messages
		if (initialMessage) {
			try {
				await this.session.prompt(initialMessage, { images: initialImages });
			} catch (error: unknown) {
				const errorMessage = error instanceof Error ? error.message : "Unknown error occurred";
				this.showError(errorMessage);
			}
		}

		if (initialMessages) {
			for (const message of initialMessages) {
				try {
					await this.session.prompt(message);
				} catch (error: unknown) {
					const errorMessage = error instanceof Error ? error.message : "Unknown error occurred";
					this.showError(errorMessage);
				}
			}
		}

		// Main interactive loop
		while (true) {
			const userInput = await this.getUserInput();
			try {
				await this.session.prompt(userInput);
			} catch (error: unknown) {
				const errorMessage = error instanceof Error ? error.message : "Unknown error occurred";
				this.showError(errorMessage);
			}
		}
	}

	private async checkForPackageUpdates(): Promise<string[]> {
		if (process.env.A_CODER_CLI_OFFLINE) {
			return [];
		}

		try {
			const packageManager = new DefaultPackageManager({
				cwd: this.sessionManager.getCwd(),
				agentDir: getAgentDir(),
				settingsManager: this.settingsManager,
			});
			const updates = await packageManager.checkForAvailableUpdates();
			return updates.map((update) => update.displayName);
		} catch {
			return [];
		}
	}

	private async checkTmuxKeyboardSetup(): Promise<string | undefined> {
		if (!process.env.TMUX) return undefined;

		const runTmuxShow = (option: string): Promise<string | undefined> => {
			return new Promise((resolve) => {
				const proc = spawn("tmux", ["show", "-gv", option], {
					stdio: ["ignore", "pipe", "ignore"],
				});
				let stdout = "";
				const timer = setTimeout(() => {
					proc.kill();
					resolve(undefined);
				}, 2000);

				proc.stdout?.on("data", (data) => {
					stdout += data.toString();
				});
				proc.on("error", () => {
					clearTimeout(timer);
					resolve(undefined);
				});
				proc.on("close", (code) => {
					clearTimeout(timer);
					resolve(code === 0 ? stdout.trim() : undefined);
				});
			});
		};

		const [extendedKeys, extendedKeysFormat] = await Promise.all([
			runTmuxShow("extended-keys"),
			runTmuxShow("extended-keys-format"),
		]);

		// If we couldn't query tmux (timeout, sandbox, etc.), don't warn
		if (extendedKeys === undefined) return undefined;

		if (extendedKeys !== "on" && extendedKeys !== "always") {
			return "tmux extended-keys is off. Modified Enter keys may not work. Add `set -g extended-keys on` to ~/.tmux.conf and restart tmux.";
		}

		if (extendedKeysFormat === "xterm") {
			return "tmux extended-keys-format is xterm. Pi works best with csi-u. Add `set -g extended-keys-format csi-u` to ~/.tmux.conf and restart tmux.";
		}

		return undefined;
	}

	/**
	 * Get changelog entries to display on startup.
	 * Only shows new entries since last seen version, skips for resumed sessions.
	 */
	private getChangelogForDisplay(): string | undefined {
		// Skip changelog for resumed/continued sessions (already have messages)
		if (this.session.state.messages.length > 0) {
			return undefined;
		}

		const lastVersion = this.settingsManager.getLastChangelogVersion();
		const changelogPath = getChangelogPath();
		const entries = parseChangelog(changelogPath);

		if (!lastVersion) {
			// Fresh install - record the version, send telemetry, don't show changelog
			this.settingsManager.setLastChangelogVersion(VERSION);
			this.reportInstallTelemetry(VERSION, true);
			return undefined;
		}

		const newEntries = getNewEntries(entries, lastVersion);
		if (newEntries.length > 0) {
			this.settingsManager.setLastChangelogVersion(VERSION);
			this.reportInstallTelemetry(VERSION, false);
			return newEntries.map((e) => normalizeChangelogLinks(e.content, e)).join("\n\n");
		}

		return undefined;
	}

	private reportInstallTelemetry(version: string, firstInstall: boolean): void {
		if (process.env.A_CODER_CLI_OFFLINE) {
			return;
		}

		if (!isInstallTelemetryEnabled(this.settingsManager)) {
			return;
		}

		captureCliInstall(version, firstInstall, "interactive", this.settingsManager);

		void fetch(`https://a-coder-cli.dev/api/report-install?version=${encodeURIComponent(version)}`, {
			headers: {
				"User-Agent": getPiUserAgent(version),
			},
			signal: AbortSignal.timeout(5000),
		})
			.then(() => undefined)
			.catch(() => undefined);
	}

	private getMarkdownThemeWithSettings(): MarkdownTheme {
		return {
			...getMarkdownTheme(),
			codeBlockIndent: this.settingsManager.getCodeBlockIndent(),
		};
	}

	private getMarkdownTransformers(): MarkdownTransformer[] {
		return [this.mermaidMarkdownTransformer, ...this.session.extensionRunner.getMarkdownTransformers()];
	}

	// =========================================================================
	// Extension System
	// =========================================================================

	private formatDisplayPath(p: string): string {
		const home = os.homedir();
		let result = p;

		// Replace home directory with ~
		if (result.startsWith(home)) {
			result = `~${result.slice(home.length)}`;
		}

		return result;
	}

	private formatExtensionDisplayPath(path: string): string {
		let result = this.formatDisplayPath(path);
		result = result.replace(/\/index\.ts$/, "").replace(/\/index\.js$/, "");
		return result;
	}

	private getStartupExpansionState(): boolean {
		return this.options.verbose || this.toolOutputExpanded;
	}

	/**
	 * Get a short path relative to the package root for display.
	 */
	private getShortPath(fullPath: string, sourceInfo?: SourceInfo): string {
		const baseDir = sourceInfo?.baseDir;
		if (baseDir && this.isPackageSource(sourceInfo)) {
			const relativePath = path.relative(path.resolve(baseDir), path.resolve(fullPath));
			if (
				relativePath &&
				relativePath !== "." &&
				!relativePath.startsWith("..") &&
				!relativePath.startsWith(`..${path.sep}`) &&
				!path.isAbsolute(relativePath)
			) {
				return relativePath.replace(/\\/g, "/");
			}
		}

		const source = sourceInfo?.source ?? "";
		const npmMatch = fullPath.match(/node_modules\/(@?[^/]+(?:\/[^/]+)?)\/(.*)/);
		if (npmMatch && source.startsWith("npm:")) {
			return npmMatch[2];
		}

		const gitMatch = fullPath.match(/git\/[^/]+\/[^/]+\/(.*)/);
		if (gitMatch && source.startsWith("git:")) {
			return gitMatch[1];
		}

		return this.formatDisplayPath(fullPath);
	}

	private getDisplaySourceInfo(sourceInfo?: SourceInfo): {
		label: string;
		scopeLabel?: string;
		color: "accent" | "muted";
	} {
		const source = sourceInfo?.source ?? "local";
		const scope = sourceInfo?.scope ?? "project";
		if (source === "local") {
			if (scope === "user") {
				return { label: "user", color: "muted" };
			}
			if (scope === "project") {
				return { label: "project", color: "muted" };
			}
			if (scope === "temporary") {
				return { label: "path", scopeLabel: "temp", color: "muted" };
			}
			return { label: "path", color: "muted" };
		}

		if (source === "cli") {
			return { label: "path", scopeLabel: scope === "temporary" ? "temp" : undefined, color: "muted" };
		}

		const scopeLabel =
			scope === "user" ? "user" : scope === "project" ? "project" : scope === "temporary" ? "temp" : undefined;
		return { label: source, scopeLabel, color: "accent" };
	}

	private getScopeGroup(sourceInfo?: SourceInfo): "user" | "project" | "path" {
		const source = sourceInfo?.source ?? "local";
		const scope = sourceInfo?.scope ?? "project";
		if (source === "cli" || scope === "temporary") return "path";
		if (scope === "user") return "user";
		if (scope === "project") return "project";
		return "path";
	}

	private isPackageSource(sourceInfo?: SourceInfo): boolean {
		const source = sourceInfo?.source ?? "";
		return source.startsWith("npm:") || source.startsWith("git:");
	}

	private buildScopeGroups(items: Array<{ path: string; sourceInfo?: SourceInfo }>): Array<{
		scope: "user" | "project" | "path";
		paths: Array<{ path: string; sourceInfo?: SourceInfo }>;
		packages: Map<string, Array<{ path: string; sourceInfo?: SourceInfo }>>;
	}> {
		const groups: Record<
			"user" | "project" | "path",
			{
				scope: "user" | "project" | "path";
				paths: Array<{ path: string; sourceInfo?: SourceInfo }>;
				packages: Map<string, Array<{ path: string; sourceInfo?: SourceInfo }>>;
			}
		> = {
			user: { scope: "user", paths: [], packages: new Map() },
			project: { scope: "project", paths: [], packages: new Map() },
			path: { scope: "path", paths: [], packages: new Map() },
		};

		for (const item of items) {
			const groupKey = this.getScopeGroup(item.sourceInfo);
			const group = groups[groupKey];
			const source = item.sourceInfo?.source ?? "local";

			if (this.isPackageSource(item.sourceInfo)) {
				const list = group.packages.get(source) ?? [];
				list.push(item);
				group.packages.set(source, list);
			} else {
				group.paths.push(item);
			}
		}

		return [groups.project, groups.user, groups.path].filter(
			(group) => group.paths.length > 0 || group.packages.size > 0,
		);
	}

	private formatScopeGroups(
		groups: Array<{
			scope: "user" | "project" | "path";
			paths: Array<{ path: string; sourceInfo?: SourceInfo }>;
			packages: Map<string, Array<{ path: string; sourceInfo?: SourceInfo }>>;
		}>,
		options: {
			formatPath: (item: { path: string; sourceInfo?: SourceInfo }) => string;
			formatPackagePath: (item: { path: string; sourceInfo?: SourceInfo }, source: string) => string;
		},
	): string {
		const lines: string[] = [];

		for (const group of groups) {
			lines.push(`  ${theme.fg("accent", group.scope)}`);

			const sortedPaths = [...group.paths].sort((a, b) => a.path.localeCompare(b.path));
			for (const item of sortedPaths) {
				lines.push(theme.fg("dim", `    ${options.formatPath(item)}`));
			}

			const sortedPackages = Array.from(group.packages.entries()).sort(([a], [b]) => a.localeCompare(b));
			for (const [source, items] of sortedPackages) {
				lines.push(`    ${theme.fg("mdLink", source)}`);
				const sortedPackagePaths = [...items].sort((a, b) => a.path.localeCompare(b.path));
				for (const item of sortedPackagePaths) {
					lines.push(theme.fg("dim", `      ${options.formatPackagePath(item, source)}`));
				}
			}
		}

		return lines.join("\n");
	}

	private findSourceInfoForPath(p: string, sourceInfos: Map<string, SourceInfo>): SourceInfo | undefined {
		const exact = sourceInfos.get(p);
		if (exact) return exact;

		let current = p;
		while (current.includes("/")) {
			current = current.substring(0, current.lastIndexOf("/"));
			const parent = sourceInfos.get(current);
			if (parent) return parent;
		}

		return undefined;
	}

	private formatPathWithSource(p: string, sourceInfo?: SourceInfo): string {
		if (sourceInfo) {
			const shortPath = this.getShortPath(p, sourceInfo);
			const { label, scopeLabel } = this.getDisplaySourceInfo(sourceInfo);
			const labelText = scopeLabel ? `${label} (${scopeLabel})` : label;
			return `${labelText} ${shortPath}`;
		}
		return this.formatDisplayPath(p);
	}

	private formatDiagnostics(diagnostics: readonly ResourceDiagnostic[], sourceInfos: Map<string, SourceInfo>): string {
		const lines: string[] = [];

		// Group collision diagnostics by name
		const collisions = new Map<string, ResourceDiagnostic[]>();
		const otherDiagnostics: ResourceDiagnostic[] = [];

		for (const d of diagnostics) {
			if (d.type === "collision" && d.collision) {
				const list = collisions.get(d.collision.name) ?? [];
				list.push(d);
				collisions.set(d.collision.name, list);
			} else {
				otherDiagnostics.push(d);
			}
		}

		// Format collision diagnostics grouped by name
		for (const [name, collisionList] of collisions) {
			const first = collisionList[0]?.collision;
			if (!first) continue;
			lines.push(theme.fg("warning", `  "${name}" collision:`));
			lines.push(
				theme.fg(
					"dim",
					`    ${theme.fg("success", "✓")} ${this.formatPathWithSource(first.winnerPath, this.findSourceInfoForPath(first.winnerPath, sourceInfos))}`,
				),
			);
			for (const d of collisionList) {
				if (d.collision) {
					lines.push(
						theme.fg(
							"dim",
							`    ${theme.fg("warning", "✗")} ${this.formatPathWithSource(d.collision.loserPath, this.findSourceInfoForPath(d.collision.loserPath, sourceInfos))} (skipped)`,
						),
					);
				}
			}
		}

		for (const d of otherDiagnostics) {
			if (d.path) {
				const formattedPath = this.formatPathWithSource(d.path, this.findSourceInfoForPath(d.path, sourceInfos));
				lines.push(theme.fg(d.type === "error" ? "error" : "warning", `  ${formattedPath}`));
				lines.push(theme.fg(d.type === "error" ? "error" : "warning", `    ${d.message}`));
			} else {
				lines.push(theme.fg(d.type === "error" ? "error" : "warning", `  ${d.message}`));
			}
		}

		return lines.join("\n");
	}

	private summarizeDiagnostics(diagnostics: readonly ResourceDiagnostic[]): string {
		const collisionNames = new Set<string>();
		let errors = 0;
		let warnings = 0;
		for (const diagnostic of diagnostics) {
			if (diagnostic.type === "collision" && diagnostic.collision) {
				collisionNames.add(diagnostic.collision.name);
			} else if (diagnostic.type === "error") {
				errors++;
			} else {
				warnings++;
			}
		}
		const parts: string[] = [];
		if (collisionNames.size > 0) {
			parts.push(`${collisionNames.size} name collision${collisionNames.size === 1 ? "" : "s"}`);
		}
		if (errors > 0) parts.push(`${errors} error${errors === 1 ? "" : "s"}`);
		if (warnings > 0) parts.push(`${warnings} warning${warnings === 1 ? "" : "s"}`);
		if (parts.length === 0) return "";
		return theme.fg("dim", `${parts.join(" · ")}  ${keyText("app.tools.expand")} to expand`);
	}

	private addDiagnosticsSection(
		container: Container,
		title: string,
		diagnostics: readonly ResourceDiagnostic[],
		sourceInfos: Map<string, SourceInfo>,
	): void {
		if (diagnostics.length === 0) return;
		const heading = theme.fg("warning", `[${title}]`);
		const full = `${heading}\n${this.formatDiagnostics(diagnostics, sourceInfos)}`;
		const summary = `${heading} ${this.summarizeDiagnostics(diagnostics)}`;
		container.addChild(
			new ExpandableText(
				() => summary,
				() => full,
				this.getStartupExpansionState(),
				0,
				0,
			),
		);
		container.addChild(new Spacer(1));
	}

	private showLoadedResources(options?: {
		extensions?: Array<{ path: string; sourceInfo?: SourceInfo }>;
		force?: boolean;
		showDiagnosticsWhenQuiet?: boolean;
	}): void {
		// Resource rendering is idempotent; chat clears no longer clear this separate container.
		this.loadedResourcesContainer.clear();

		const showListing = options?.force || this.options.verbose || !this.settingsManager.getQuietStartup();
		const showDiagnostics = showListing || options?.showDiagnosticsWhenQuiet === true;
		if (!showListing && !showDiagnostics) {
			return;
		}

		const sectionHeader = (name: string, color: ThemeColor = "mdHeading") => theme.fg(color, `[${name}]`);
		const addLoadedSection = (
			name: string,
			collapsedBody: string,
			expandedBody = collapsedBody,
			color: ThemeColor = "mdHeading",
		): void => {
			const section = new ExpandableText(
				() => `${sectionHeader(name, color)}\n${collapsedBody}`,
				() => `${sectionHeader(name, color)}\n${expandedBody}`,
				this.getStartupExpansionState(),
				0,
				0,
			);
			this.loadedResourcesContainer.addChild(section);
			this.loadedResourcesContainer.addChild(new Spacer(1));
		};

		const skillsResult = this.session.resourceLoader.getSkills();
		const promptsResult = this.session.resourceLoader.getPrompts();
		const themesResult = this.session.resourceLoader.getThemes();
		const extensions =
			options?.extensions ??
			this.session.resourceLoader.getExtensions().extensions.map((extension) => ({
				path: extension.path,
				sourceInfo: extension.sourceInfo,
			}));
		const sourceInfos = new Map<string, SourceInfo>();
		for (const extension of extensions) {
			if (extension.sourceInfo) {
				sourceInfos.set(extension.path, extension.sourceInfo);
			}
		}
		for (const skill of skillsResult.skills) {
			if (skill.sourceInfo) {
				sourceInfos.set(skill.filePath, skill.sourceInfo);
			}
		}
		for (const prompt of promptsResult.prompts) {
			if (prompt.sourceInfo) {
				sourceInfos.set(prompt.filePath, prompt.sourceInfo);
			}
		}
		for (const loadedTheme of themesResult.themes) {
			if (loadedTheme.sourcePath && loadedTheme.sourceInfo) {
				sourceInfos.set(loadedTheme.sourcePath, loadedTheme.sourceInfo);
			}
		}

		if (showListing) {
			const contextFiles = this.session.resourceLoader.getAgentsFiles().agentsFiles;
			if (contextFiles.length > 0) {
				this.loadedResourcesContainer.addChild(new Spacer(1));
				const contextList = contextFiles
					.map((f) => theme.fg("dim", `  ${this.formatDisplayPath(f.path)}`))
					.join("\n");
				addLoadedSection("Context", theme.fg("dim", `  ${contextFiles.length} loaded`), contextList);
			}

			const skills = skillsResult.skills;
			if (skills.length > 0) {
				const groups = this.buildScopeGroups(
					skills.map((skill) => ({ path: skill.filePath, sourceInfo: skill.sourceInfo })),
				);
				const skillList = this.formatScopeGroups(groups, {
					formatPath: (item) => this.formatDisplayPath(item.path),
					formatPackagePath: (item) => this.getShortPath(item.path, item.sourceInfo),
				});
				addLoadedSection("Skills", theme.fg("dim", `  ${skills.length} loaded`), skillList);
			}

			const templates = this.session.promptTemplates;
			if (templates.length > 0) {
				const groups = this.buildScopeGroups(
					templates.map((template) => ({ path: template.filePath, sourceInfo: template.sourceInfo })),
				);
				const templateByPath = new Map(templates.map((t) => [t.filePath, t]));
				const templateList = this.formatScopeGroups(groups, {
					formatPath: (item) => {
						const template = templateByPath.get(item.path);
						return template ? `/${template.name}` : this.formatDisplayPath(item.path);
					},
					formatPackagePath: (item) => {
						const template = templateByPath.get(item.path);
						return template ? `/${template.name}` : this.formatDisplayPath(item.path);
					},
				});
				addLoadedSection("Prompts", theme.fg("dim", `  ${templates.length} loaded`), templateList);
			}

			if (extensions.length > 0) {
				const groups = this.buildScopeGroups(extensions);
				const extList = this.formatScopeGroups(groups, {
					formatPath: (item) => this.formatExtensionDisplayPath(item.path),
					formatPackagePath: (item) =>
						this.formatExtensionDisplayPath(this.getShortPath(item.path, item.sourceInfo)),
				});
				addLoadedSection("Extensions", theme.fg("dim", `  ${extensions.length} loaded`), extList, "mdHeading");
			}

			// Show loaded themes (excluding built-in)
			const loadedThemes = themesResult.themes;
			const customThemes = loadedThemes.filter((t) => t.sourcePath);
			if (customThemes.length > 0) {
				const groups = this.buildScopeGroups(
					customThemes.map((loadedTheme) => ({
						path: loadedTheme.sourcePath!,
						sourceInfo: loadedTheme.sourceInfo,
					})),
				);
				const themeList = this.formatScopeGroups(groups, {
					formatPath: (item) => this.formatDisplayPath(item.path),
					formatPackagePath: (item) => this.getShortPath(item.path, item.sourceInfo),
				});
				addLoadedSection("Themes", theme.fg("dim", `  ${customThemes.length} loaded`), themeList);
			}
		}

		if (showDiagnostics) {
			this.addDiagnosticsSection(
				this.loadedResourcesContainer,
				"Skill conflicts",
				skillsResult.diagnostics,
				sourceInfos,
			);
			this.addDiagnosticsSection(
				this.loadedResourcesContainer,
				"Prompt conflicts",
				promptsResult.diagnostics,
				sourceInfos,
			);

			const extensionDiagnostics: ResourceDiagnostic[] = [];
			const extensionErrors = this.session.resourceLoader.getExtensions().errors;
			if (extensionErrors.length > 0) {
				for (const error of extensionErrors) {
					extensionDiagnostics.push({ type: "error", message: error.error, path: error.path });
				}
			}

			const commandDiagnostics = this.session.extensionRunner.getCommandDiagnostics();
			extensionDiagnostics.push(...commandDiagnostics);
			extensionDiagnostics.push(...this.getBuiltInCommandConflictDiagnostics(this.session.extensionRunner));

			const shortcutDiagnostics = this.session.extensionRunner.getShortcutDiagnostics();
			extensionDiagnostics.push(...shortcutDiagnostics);

			this.addDiagnosticsSection(
				this.loadedResourcesContainer,
				"Extension issues",
				extensionDiagnostics,
				sourceInfos,
			);
			this.addDiagnosticsSection(
				this.loadedResourcesContainer,
				"Theme conflicts",
				themesResult.diagnostics,
				sourceInfos,
			);
		}
	}

	/**
	 * Initialize the extension system with TUI-based UI context.
	 */
	private async bindCurrentSessionExtensions(): Promise<void> {
		const uiContext = this.createExtensionUIContext();
		await this.session.bindExtensions({
			uiContext,
			mode: "tui",
			abortHandler: () => {
				this.restoreQueuedMessagesToEditor({ abort: true });
			},
			commandContextActions: {
				waitForIdle: () => this.session.agent.waitForIdle(),
				newSession: async (options) => {
					this.clearStatusIndicator();
					try {
						return await this.runtimeHost.newSession({ ...options, discardPrevious: true });
					} catch (error: unknown) {
						return this.handleFatalRuntimeError("Failed to create session", error);
					}
				},
				fork: async (entryId, options) => {
					try {
						const result = await this.runtimeHost.fork(entryId, options);
						if (!result.cancelled) {
							this.editor.setText(result.selectedText ?? "");
							this.showStatus("Forked to new session");
						}
						return { cancelled: result.cancelled };
					} catch (error: unknown) {
						return this.handleFatalRuntimeError("Failed to fork session", error);
					}
				},
				navigateTree: async (targetId, options) => {
					const result = await this.session.navigateTree(targetId, {
						summarize: options?.summarize,
						customInstructions: options?.customInstructions,
						replaceInstructions: options?.replaceInstructions,
						label: options?.label,
					});
					if (result.cancelled) {
						return { cancelled: true };
					}

					this.chatContainer.clear();
					this.renderInitialMessages();
					if (result.editorText && !this.editor.getText().trim()) {
						this.editor.setText(result.editorText);
					}
					this.showStatus("Navigated to selected point");
					void this.flushCompactionQueue({ willRetry: false });
					return { cancelled: false };
				},
				switchSession: async (sessionPath, options) => {
					return this.handleResumeSession(sessionPath, { ...options, discardPrevious: true });
				},
				reload: async () => {
					await this.handleReloadCommand();
				},
			},
			shutdownHandler: () => {
				this.shutdownRequested = true;
				if (!this.session.isStreaming) {
					void this.shutdown();
				}
			},
			onError: (error) => {
				this.showExtensionError(error.extensionPath, error.error, error.stack);
			},
		});

		setRegisteredThemes(this.session.resourceLoader.getThemes().themes);
		this.setupAutocompleteProvider();

		const extensionRunner = this.session.extensionRunner;
		this.setupExtensionShortcuts(extensionRunner);
		this.showLoadedResources({ force: false, showDiagnosticsWhenQuiet: true });
		this.showStartupNoticesIfNeeded();
	}

	private applyRuntimeSettings(): void {
		setCapabilityOverrides(this.settingsManager.getTerminalCapabilityOverrides());
		configureHttpDispatcher(this.settingsManager.getHttpIdleTimeoutMs());
		this.footer.setSession(this.session);
		this.footer.setAutoCompactEnabled(this.session.autoCompactionEnabled);
		this.footerDataProvider.setCwd(this.sessionManager.getCwd());
		this.session.setPermissionPromptHandler(async (toolName, reason, args) => {
			const preview = this.formatPermissionPreview(toolName, args);
			const title = preview ? `${preview}\n\nAllow ${toolName}?` : `Allow ${toolName}?`;
			// In plan mode, offer to auto-accept the rest of the plan so the user
			// doesn't approve every mutating edit one-by-one. The flag resets when
			// plan mode is disabled (model or user).
			if (this.session.planMode) {
				if (this.planAutoAccept) return true;
				const choice = await this.showExtensionSelector(title, ["Yes", "Yes, auto-accept rest of plan", "No"]);
				if (choice === "Yes, auto-accept rest of plan") {
					this.planAutoAccept = true;
					this.showStatus("Auto-accepting remaining plan edits (until plan mode ends)");
					return true;
				}
				return choice === "Yes";
			}
			return await this.showExtensionConfirm(title, reason);
		});
		this.session.setPlanApprovalHandler(async (info) => {
			return await new Promise<PlanExitDecision>((resolve) => {
				this.showSelector((close) => {
					const dialog = new PlanExitDialogComponent(
						this.ui,
						info.plan,
						(decision) => {
							close();
							this.ui.requestRender();
							resolve(decision);
						},
						() => {
							close();
							this.ui.requestRender();
							resolve({ decision: "keep-planning" });
						},
					);
					return { component: dialog, focus: dialog };
				});
			});
		});
		this.updatePlanModeStatus(this.session.planMode);
		this.hideThinkingBlock = this.settingsManager.getHideThinkingBlock();
		this.outputPad = this.settingsManager.getOutputPad();
		this.ui.setShowHardwareCursor(this.settingsManager.getShowHardwareCursor());
		const clearOnShrink = this.settingsManager.getClearOnShrink();
		this.ui.setClearOnShrink(clearOnShrink);
		if (!clearOnShrink && !this.activeStatusIndicator) {
			this.statusContainer.clear();
		}
		const editorPaddingX = this.settingsManager.getEditorPaddingX();
		const autocompleteMaxVisible = this.settingsManager.getAutocompleteMaxVisible();
		this.defaultEditor.setPaddingX(editorPaddingX);
		this.defaultEditor.setAutocompleteMaxVisible(autocompleteMaxVisible);
		if (this.editor !== this.defaultEditor) {
			this.editor.setPaddingX?.(editorPaddingX);
			this.editor.setAutocompleteMaxVisible?.(autocompleteMaxVisible);
		}
	}

	private async rebindCurrentSession(options: { renderBeforeBind?: boolean } = {}): Promise<void> {
		this.unsubscribe?.();
		this.unsubscribe = undefined;
		this.programResume?.report();
		this.applyRuntimeSettings();
		if (options.renderBeforeBind) {
			this.renderCurrentSessionState();
			this.subscribeToAgent();
			await this.bindCurrentSessionExtensions();
		} else {
			await this.bindCurrentSessionExtensions();
			this.subscribeToAgent();
		}
		await this.updateAvailableProviderCount();
		this.updateEditorBorderColor();
		this.updateTerminalTitle();
	}

	private async handleFatalRuntimeError(prefix: string, error: unknown): Promise<never> {
		const message = error instanceof Error ? error.message : String(error);
		this.showError(`${prefix}: ${message}`);
		stopThemeWatcher();
		this.stop();
		process.exit(1);
	}

	private renderCurrentSessionState(): void {
		this.loadedResourcesContainer.clear();
		this.chatContainer.clear();
		this.notices.clear();
		this.statusRail.update([], []);
		this.taskPanel.update([], []);
		if (this.statusRailTimer) {
			clearInterval(this.statusRailTimer);
			this.statusRailTimer = undefined;
		}
		this.pendingMessagesContainer.clear();
		this.compactionQueuedMessages = [];
		this.streamingComponent?.dispose();
		this.streamingComponent = undefined;
		this.streamingMessage = undefined;
		this.clearPendingTools();
		this.lastToolOutput = undefined;
		if (this.pagerOverlayHandle) this.hideOutputPager();
		if (this.transcriptOverlayHandle) this.hideTranscriptOverlay();
		this.turnStartedAt = undefined;
		this.footer.setTurnTiming(undefined, undefined);
		this.footer.setActiveTaskCount(0);
		this.renderInitialMessages();
	}

	/**
	 * Get a registered tool definition by name (for custom rendering).
	 */
	private getRegisteredToolDefinition(toolName: string) {
		return this.session.getToolDefinition(toolName);
	}

	/**
	 * Set up keyboard shortcuts registered by extensions.
	 */
	private setupExtensionShortcuts(extensionRunner: ExtensionRunner): void {
		const shortcuts = extensionRunner.getShortcuts(this.keybindings.getEffectiveConfig());
		if (shortcuts.size === 0) return;

		// Create a context for shortcut handlers
		const createContext = (): ExtensionContext => ({
			ui: this.createExtensionUIContext(),
			mode: "tui",
			hasUI: true,
			cwd: this.sessionManager.getCwd(),
			sessionManager: this.sessionManager,
			modelRegistry: this.session.modelRegistry,
			model: this.session.model,
			thinkingLevel: this.session.thinkingLevel,
			isIdle: () => !this.session.isStreaming,
			isProjectTrusted: () => this.settingsManager.isProjectTrusted(),
			signal: this.session.agent.signal,
			abort: () => {
				this.restoreQueuedMessagesToEditor({ abort: true });
			},
			hasPendingMessages: () => this.session.pendingMessageCount > 0,
			shutdown: () => {
				this.shutdownRequested = true;
			},
			getContextUsage: () => this.session.getContextUsage(),
			compact: (options) => {
				void (async () => {
					try {
						const result = await this.session.compact(options?.customInstructions);
						options?.onComplete?.(result);
					} catch (error) {
						const err = error instanceof Error ? error : new Error(String(error));
						options?.onError?.(err);
					}
				})();
			},
			getSystemPrompt: () => this.session.systemPrompt,
			runSubAgent: (params) => this.session.runSubAgent(params),
			runSubAgentBackground: (params) => this.session.runSubAgentBackground(params),
			getSubAgent: (id) => this.session.getSubAgent(id),
			listSubAgents: () => this.session.listSubAgents(),
			waitSubAgent: (id, timeoutMs) => this.session.waitSubAgent(id, timeoutMs),
			killSubAgent: (id, reason) => this.session.killSubAgent(id, reason),
		});

		// Set up the extension shortcut handler on the default editor
		this.defaultEditor.onExtensionShortcut = (data: string) => {
			for (const [shortcutStr, shortcut] of shortcuts) {
				// Cast to KeyId - extension shortcuts use the same format
				if (matchesKey(data, shortcutStr as KeyId)) {
					// Run handler async, don't block input
					Promise.resolve(shortcut.handler(createContext())).catch((err) => {
						this.showError(`Shortcut handler error: ${err instanceof Error ? err.message : String(err)}`);
					});
					return true;
				}
			}
			return false;
		};
	}

	/**
	 * Set extension status text in the footer.
	 */
	private setExtensionStatus(key: string, text: string | undefined): void {
		this.footerDataProvider.setExtensionStatus(key, text);
		this.ui.requestRender();
	}

	private setEditorWorkingStatusIndicator(indicator: StatusIndicator | undefined): boolean {
		this.defaultEditor.setWorkingStatusIndicator(undefined);
		if (!isWorkingStatusEditor(this.editor)) return false;
		this.editor.setWorkingStatusIndicator(indicator);
		return true;
	}

	private showStatusIndicator(indicator: StatusIndicator): void {
		this.activeStatusIndicator?.dispose();
		this.activeStatusIndicator = indicator;
		this.activeWorkingIndicatorEmbedded = false;
		this.statusContainer.clear();
		this.setEditorWorkingStatusIndicator(undefined);
		if (this.setEditorWorkingStatusIndicator(indicator)) {
			this.activeWorkingIndicatorEmbedded = true;
			return;
		}
		this.statusContainer.addChild(indicator);
	}

	private clearStatusIndicator(kind?: StatusIndicator["kind"]): void {
		if (kind && this.activeStatusIndicator?.kind !== kind) {
			return;
		}
		const clearedIndicator = this.activeStatusIndicator;
		const clearedIndicatorWasEmbedded = this.activeWorkingIndicatorEmbedded;
		clearedIndicator?.dispose();
		this.activeStatusIndicator = undefined;
		this.activeWorkingIndicatorEmbedded = false;
		this.statusContainer.clear();
		this.setEditorWorkingStatusIndicator(undefined);
		if (
			clearedIndicator &&
			!clearedIndicatorWasEmbedded &&
			this.options.tuiMode === "regular" &&
			this.ui.getClearOnShrink()
		) {
			this.statusContainer.addChild(this.idleStatus);
		}
	}

	private setWorkingVisible(visible: boolean): void {
		this.workingVisible = visible;
		if (!visible) {
			this.clearStatusIndicator("working");
			this.ui.requestRender();
			return;
		}
		if (this.session.isStreaming && this.activeStatusIndicator?.kind !== "working") {
			this.showStatusIndicator(
				new WorkingStatusIndicator(
					this.ui,
					this.workingMessage ?? this.activeFormLabel ?? this.currentWorkingVerb,
					this.workingIndicatorOptions ?? this.themeWorkingIndicatorOptions(),
				),
			);
		}
		this.ui.requestRender();
	}

	/** Theme spinner frames apply when no extension override supplies its own. */
	private themeWorkingIndicatorOptions(): WorkingIndicatorOptions | undefined {
		const frames = theme.spinner.thinkingFrames;
		return frames.length > 0 ? { frames: [...frames] } : undefined;
	}

	private setWorkingIndicator(options?: WorkingIndicatorOptions): void {
		this.workingIndicatorOptions = options;
		if (this.activeStatusIndicator?.kind === "working") {
			this.activeStatusIndicator.setIndicator(options);
		}
		this.ui.requestRender();
	}

	/**
	 * Compute the spinner label from the in-progress todo or task's
	 * activeForm. Called after todo/task tool calls and on task store
	 * updates. Mirrors easy-agent's effectiveSpinnerLabel logic.
	 */
	private updateActiveFormLabel(): void {
		const prev = this.activeFormLabel;
		// Check todos first (synchronous, from conversation branch).
		const todos = readTodosFromBranch(this.sessionManager.getBranch() as Array<{ type: string; message?: unknown }>);
		const inProgressTodo = todos.find((t) => t.status === "in_progress" && t.activeForm);
		this.activeFormLabel = inProgressTodo?.activeForm;
		// If no in-progress todo, check the task store asynchronously.
		if (!this.activeFormLabel) {
			void this.updateActiveFormFromTasks();
		}
		if (prev !== this.activeFormLabel) {
			this.refreshWorkingIndicatorMessage();
		}
	}

	/**
	 * Refresh the inline task panel from the conversation branch (todos) and
	 * the task store (task graph). Called after todo/task tool calls and on
	 * task store updates.
	 */
	/**
	 * Refresh the inline task panel from the conversation branch (todos) and
	 * the task store (task graph). `todosOverride` carries the authoritative
	 * todo list straight from the tool result — the session branch commits
	 * tool results asynchronously, so a branch read at event time raced and
	 * returned empty lists.
	 */
	private async syncTaskPanel(todosOverride?: TodoItem[]): Promise<void> {
		try {
			const todos =
				todosOverride ??
				readTodosFromBranch(this.sessionManager.getBranch() as Array<{ type: string; message?: unknown }>);
			const taskListId = getTaskListId(this.sessionManager.getSessionId());
			const tasks = await listTasks(taskListId);
			this.taskPanel.update(todos, tasks);
			this.footer.setActiveTaskCount(tasks.filter((task) => task.status === "in_progress").length);
			this.ui.requestRender();
		} catch {
			// Task store failures shouldn't take the panel (or spinner) down.
		}
	}

	private async updateActiveFormFromTasks(): Promise<void> {
		try {
			const taskListId = getTaskListId(this.sessionManager.getSessionId());
			const tasks = await listTasks(taskListId);
			const inProgress = tasks.find((t) => t.status === "in_progress" && t.activeForm);
			const newLabel = inProgress?.activeForm;
			if (newLabel !== this.activeFormLabel) {
				this.activeFormLabel = newLabel;
				this.refreshWorkingIndicatorMessage();
			}
		} catch {
			// Task store may not be ready; ignore.
		}
	}

	private refreshWorkingIndicatorMessage(): void {
		if (this.activeStatusIndicator?.kind === "working") {
			this.activeStatusIndicator.setMessage(this.workingMessage ?? this.activeFormLabel ?? this.currentWorkingVerb);
			this.ui.requestRender();
		}
	}

	private setHiddenThinkingLabel(label?: string): void {
		this.hiddenThinkingLabel = label ?? this.defaultHiddenThinkingLabel;
		for (const child of this.chatContainer.children) {
			if (child instanceof AssistantMessageComponent) {
				child.setHiddenThinkingLabel(this.hiddenThinkingLabel);
			}
		}
		if (this.streamingComponent) {
			this.streamingComponent.setHiddenThinkingLabel(this.hiddenThinkingLabel);
		}
		this.ui.requestRender();
	}

	/**
	 * Set an extension widget (string array or custom component).
	 */
	private setExtensionWidget(
		key: string,
		content: string[] | ((tui: TUI, thm: Theme) => Component & { dispose?(): void }) | undefined,
		options?: ExtensionWidgetOptions,
	): void {
		const placement = options?.placement ?? "aboveEditor";
		const removeExisting = (map: Map<string, Component & { dispose?(): void }>) => {
			const existing = map.get(key);
			if (existing?.dispose) existing.dispose();
			map.delete(key);
		};

		removeExisting(this.extensionWidgetsAbove);
		removeExisting(this.extensionWidgetsBelow);

		if (content === undefined) {
			this.renderWidgets();
			return;
		}

		let component: Component & { dispose?(): void };

		if (Array.isArray(content)) {
			// Wrap string array in a Container with Text components
			const container = new Container();
			for (const line of content.slice(0, InteractiveMode.MAX_WIDGET_LINES)) {
				container.addChild(new Text(line, 1, 0));
			}
			if (content.length > InteractiveMode.MAX_WIDGET_LINES) {
				container.addChild(new Text(theme.fg("muted", "... (widget truncated)"), 1, 0));
			}
			component = container;
		} else {
			// Factory function - create component
			component = content(this.ui, theme);
		}

		const targetMap = placement === "belowEditor" ? this.extensionWidgetsBelow : this.extensionWidgetsAbove;
		targetMap.set(key, component);
		this.renderWidgets();
	}

	private clearExtensionWidgets(): void {
		for (const widget of this.extensionWidgetsAbove.values()) {
			widget.dispose?.();
		}
		for (const widget of this.extensionWidgetsBelow.values()) {
			widget.dispose?.();
		}
		this.extensionWidgetsAbove.clear();
		this.extensionWidgetsBelow.clear();
		this.renderWidgets();
	}

	private resetExtensionUI(): void {
		if (this.extensionSelector) {
			this.hideExtensionSelector();
		}
		if (this.extensionInput) {
			this.hideExtensionInput();
		}
		if (this.extensionEditor) {
			this.hideExtensionEditor();
		}
		this.ui.hideOverlay();
		this.clearExtensionTerminalInputListeners();
		this.setExtensionFooter(undefined);
		this.setExtensionHeader(undefined);
		this.clearExtensionWidgets();
		this.footerDataProvider.clearExtensionStatuses();
		this.footer.invalidate();
		this.autocompleteProviderWrappers = [];
		this.setCustomEditorComponent(undefined);
		this.setupAutocompleteProvider();
		this.defaultEditor.onExtensionShortcut = undefined;
		this.updateTerminalTitle();
		this.workingMessage = undefined;
		this.workingVisible = true;
		this.setWorkingIndicator();
		if (this.activeStatusIndicator?.kind === "working") {
			this.activeStatusIndicator.setMessage(this.currentWorkingVerb);
		}
		this.setHiddenThinkingLabel();
	}

	// Maximum total widget lines to prevent viewport overflow
	private static readonly MAX_WIDGET_LINES = 10;

	/**
	 * Render all extension widgets to the widget container.
	 */
	private renderWidgets(): void {
		if (!this.widgetContainerAbove || !this.widgetContainerBelow) return;
		this.renderWidgetContainer(this.widgetContainerAbove, this.extensionWidgetsAbove, true, true);
		this.renderWidgetContainer(this.widgetContainerBelow, this.extensionWidgetsBelow, false, false);
		this.ui.requestRender();
	}

	private renderWidgetContainer(
		container: Container,
		widgets: Map<string, Component & { dispose?(): void }>,
		spacerWhenEmpty: boolean,
		leadingSpacer: boolean,
	): void {
		container.clear();

		if (widgets.size === 0) {
			if (spacerWhenEmpty) {
				container.addChild(new Spacer(1));
			}
			return;
		}

		if (leadingSpacer) {
			container.addChild(new Spacer(1));
		}
		for (const component of widgets.values()) {
			container.addChild(component);
		}
	}

	/**
	 * Set a custom footer component, or restore the built-in footer.
	 */
	private setExtensionFooter(
		factory:
			| ((tui: TUI, thm: Theme, footerData: ReadonlyFooterDataProvider) => Component & { dispose?(): void })
			| undefined,
	): void {
		// Dispose existing custom footer
		if (this.customFooter?.dispose) {
			this.customFooter.dispose();
		}

		// Remove current footer from UI
		if (this.customFooter) {
			this.ui.removeChild(this.customFooter);
		} else {
			this.ui.removeChild(this.footer);
		}

		if (factory) {
			// Create and add custom footer, passing the data provider
			this.customFooter = factory(this.ui, theme, this.footerDataProvider);
			this.ui.addChild(this.customFooter);
		} else {
			// Restore built-in footer
			this.customFooter = undefined;
			this.ui.addChild(this.footer);
		}

		this.ui.requestRender();
	}

	/**
	 * Set a custom header component, or restore the built-in header.
	 */
	private setExtensionHeader(factory: ((tui: TUI, thm: Theme) => Component & { dispose?(): void }) | undefined): void {
		// Header may not be initialized yet if called during early initialization
		if (!this.builtInHeader) {
			return;
		}

		// Dispose existing custom header
		if (this.customHeader?.dispose) {
			this.customHeader.dispose();
		}

		// Find the index of the current header in the header container
		const currentHeader = this.customHeader || this.builtInHeader;
		const index = this.headerContainer.children.indexOf(currentHeader);

		if (factory) {
			// Create and add custom header
			this.customHeader = factory(this.ui, theme);
			if (isExpandable(this.customHeader)) {
				this.customHeader.setExpanded(this.toolOutputExpanded);
			}
			if (index !== -1) {
				this.headerContainer.children[index] = this.customHeader;
			} else {
				// If not found (e.g. builtInHeader was never added), add at the top
				this.headerContainer.children.unshift(this.customHeader);
			}
		} else {
			// Restore built-in header
			this.customHeader = undefined;
			if (isExpandable(this.builtInHeader)) {
				this.builtInHeader.setExpanded(this.toolOutputExpanded);
			}
			if (index !== -1) {
				this.headerContainer.children[index] = this.builtInHeader;
			}
		}

		this.ui.requestRender();
	}

	private addExtensionTerminalInputListener(
		handler: (data: string) => { consume?: boolean; data?: string } | undefined,
	): () => void {
		const subscription = { handler, unsubscribe: this.ui.addInputListener(handler) };
		this.extensionTerminalInputSubscriptions.add(subscription);
		return () => {
			subscription.unsubscribe();
			this.extensionTerminalInputSubscriptions.delete(subscription);
		};
	}

	/** Re-subscribe extension terminal input handlers onto the active renderer after a mode switch. */
	private rebindExtensionTerminalInputListeners(): void {
		for (const subscription of this.extensionTerminalInputSubscriptions) {
			subscription.unsubscribe();
			subscription.unsubscribe = this.ui.addInputListener(subscription.handler);
		}
	}

	private clearExtensionTerminalInputListeners(): void {
		for (const subscription of this.extensionTerminalInputSubscriptions) subscription.unsubscribe();
		this.extensionTerminalInputSubscriptions.clear();
	}

	/**
	 * Create the ExtensionUIContext for extensions.
	 */
	private createProjectTrustContext(cwd: string): ProjectTrustContext {
		const ui = this.createExtensionUIContext();
		return {
			cwd,
			mode: "tui",
			hasUI: true,
			ui: {
				select: ui.select,
				confirm: ui.confirm,
				input: ui.input,
				notify: ui.notify,
			},
		};
	}

	private createExtensionUIContext(): ExtensionUIContext {
		return {
			select: (title, options, opts) => this.showExtensionSelector(title, options, opts),
			confirm: (title, message, opts) => this.showExtensionConfirm(title, message, opts),
			input: (title, placeholder, opts) => this.showExtensionInput(title, placeholder, opts),
			requestUserQuestion: (payload, opts) => this.showUserQuestionPrompt(payload.questions, opts),
			notify: (message, type) => this.showExtensionNotify(message, type),
			onTerminalInput: (handler) => this.addExtensionTerminalInputListener(handler),
			setStatus: (key, text) => this.setExtensionStatus(key, text),
			setWorkingMessage: (message) => {
				this.workingMessage = message;
				if (this.activeStatusIndicator?.kind === "working") {
					this.activeStatusIndicator.setMessage(message ?? this.currentWorkingVerb);
				}
			},
			setWorkingVisible: (visible) => this.setWorkingVisible(visible),
			setWorkingIndicator: (options) => this.setWorkingIndicator(options),
			setHiddenThinkingLabel: (label) => this.setHiddenThinkingLabel(label),
			setWidget: (key, content, options) => this.setExtensionWidget(key, content, options),
			setFooter: (factory) => this.setExtensionFooter(factory),
			setHeader: (factory) => this.setExtensionHeader(factory),
			setTitle: (title) => this.ui.terminal.setTitle(title),
			custom: (factory, options) => this.showExtensionCustom(factory, options),
			pasteToEditor: (text) => this.editor.handleInput(`\x1b[200~${text}\x1b[201~`),
			setEditorText: (text) => this.editor.setText(text),
			getEditorText: () => this.editor.getExpandedText?.() ?? this.editor.getText(),
			editor: (title, prefill) => this.showExtensionEditor(title, prefill),
			addAutocompleteProvider: (factory) => {
				this.autocompleteProviderWrappers.push(factory);
				this.setupAutocompleteProvider();
			},
			setEditorComponent: (factory) => this.setCustomEditorComponent(factory),
			getEditorComponent: () => this.editorComponentFactory,
			get theme() {
				return theme;
			},
			getAllThemes: () => getAvailableThemesWithPaths(),
			getTheme: (name) => getThemeByName(name),
			setTheme: (themeOrName) => {
				if (themeOrName instanceof Theme) {
					return this.themeController.setThemeInstance(themeOrName);
				}
				const result = this.themeController.setThemeName(themeOrName);
				if (result.success) {
					if (this.settingsManager.getTheme() !== themeOrName) {
						this.settingsManager.setTheme(themeOrName);
					}
				}
				return result;
			},
			getToolsExpanded: () => this.toolOutputExpanded,
			setToolsExpanded: (expanded) => this.setToolsExpanded(expanded),
		};
	}

	/**
	 * Show a selector for extensions.
	 */
	private showExtensionSelector(
		title: string,
		options: string[],
		opts?: ExtensionUIDialogOptions,
	): Promise<string | undefined> {
		return new Promise((resolve) => {
			if (opts?.signal?.aborted) {
				resolve(undefined);
				return;
			}

			const onAbort = () => {
				this.hideExtensionSelector();
				resolve(undefined);
			};
			opts?.signal?.addEventListener("abort", onAbort, { once: true });

			this.setTerminalTitleState("attention");
			this.extensionSelector = new ExtensionSelectorComponent(
				title,
				options,
				(option) => {
					opts?.signal?.removeEventListener("abort", onAbort);
					this.hideExtensionSelector();
					resolve(option);
				},
				() => {
					opts?.signal?.removeEventListener("abort", onAbort);
					this.hideExtensionSelector();
					resolve(undefined);
				},
				{ tui: this.ui, timeout: opts?.timeout, onToggleToolsExpanded: () => this.toggleToolOutputExpansion() },
			);

			this.editorContainer.clear();
			this.editorContainer.addChild(this.extensionSelector);
			this.ui.setFocus(this.extensionSelector);
			this.ui.requestRender();
		});
	}

	/**
	 * Hide the extension selector.
	 */
	private hideExtensionSelector(): void {
		this.extensionSelector?.dispose?.();
		this.editorContainer.clear();
		this.editorContainer.addChild(this.editor);
		this.extensionSelector = undefined;
		this.ui.setFocus(this.editor);
		this.setTerminalTitleState(this.session?.isStreaming ? "running" : "idle");
		this.ui.requestRender();
	}

	/**
	 * Show the structured multiple-choice question prompt (ask_user_question tool).
	 * Returns the user's answers keyed by question text, or undefined when declined.
	 */
	private showUserQuestionPrompt(
		questions: UserQuestion[],
		opts?: ExtensionUIDialogOptions,
	): Promise<{ answers: Record<string, string> } | undefined> {
		return new Promise((resolve) => {
			if (opts?.signal?.aborted) {
				resolve(undefined);
				return;
			}

			const onAbort = () => {
				this.hideExtensionSelector();
				resolve(undefined);
			};
			opts?.signal?.addEventListener("abort", onAbort, { once: true });

			const component = new QuestionPromptComponent(questions, (answers) => {
				opts?.signal?.removeEventListener("abort", onAbort);
				this.hideExtensionSelector();
				resolve(answers ? { answers } : undefined);
			});

			// Container-compatible overlay; no cast needed since the field accepts
			// any editor overlay with an optional dispose().
			this.setTerminalTitleState("attention");
			this.extensionSelector = component;
			this.editorContainer.clear();
			this.editorContainer.addChild(component);
			this.ui.setFocus(component);
			this.ui.requestRender();
		});
	}

	/**
	 * Show a confirmation dialog for extensions.
	 */
	private async showExtensionConfirm(
		title: string,
		message: string,
		opts?: ExtensionUIDialogOptions,
	): Promise<boolean> {
		const result = await this.showExtensionSelector(`${title}\n${message}`, ["Yes", "No"], opts);
		return result === "Yes";
	}

	/**
	 * Build a preview string for the permission prompt, showing the actual
	 * change for Edit (diff), Write (file content), and Bash (command).
	 * Returns undefined for tools without a preview.
	 */
	private formatPermissionPreview(toolName: string, args?: Record<string, unknown>): string | undefined {
		if (!args) return undefined;

		if (toolName === "edit") {
			const oldStr = typeof args.old_string === "string" ? args.old_string : undefined;
			const newStr = typeof args.new_string === "string" ? args.new_string : undefined;
			const filePath =
				typeof args.path === "string" ? args.path : typeof args.file_path === "string" ? args.file_path : undefined;
			if (oldStr === undefined || newStr === undefined) return undefined;
			const { diff } = generateDiffString(oldStr, newStr, 3);
			const header = filePath
				? `${theme.fg("accent", theme.bold("Edit"))} ${theme.fg("muted", filePath)}`
				: theme.fg("accent", theme.bold("Edit"));
			return `${header}\n${renderDiff(diff)}`;
		}

		if (toolName === "write") {
			const content = typeof args.content === "string" ? args.content : undefined;
			const filePath =
				typeof args.path === "string" ? args.path : typeof args.file_path === "string" ? args.file_path : undefined;
			if (content === undefined) return undefined;
			const lines = content.split("\n");
			const maxLines = 20;
			const shown = lines.slice(0, maxLines);
			const hidden = lines.length - shown.length;
			const gutterWidth = String(lines.length).length;
			const body = shown
				.map((line, i) => `${theme.fg("muted", String(i + 1).padStart(gutterWidth, " "))}  ${line}`)
				.join("\n");
			const footer =
				hidden > 0 ? `\n${theme.fg("muted", `... +${hidden} more line${hidden === 1 ? "" : "s"}`)}` : "";
			const header = filePath
				? `${theme.fg("accent", theme.bold("Write"))} ${theme.fg("muted", filePath)}`
				: theme.fg("accent", theme.bold("Write"));
			return `${header}\n${body}${footer}`;
		}

		if (toolName === "bash") {
			const command = typeof args.command === "string" ? args.command : undefined;
			if (command === undefined) return undefined;
			const lines = command.split("\n");
			const maxLines = 8;
			const shown = lines.slice(0, maxLines);
			const hidden = lines.length - shown.length;
			const body = shown.map((line) => `${theme.fg("muted", "$")} ${line}`).join("\n");
			const footer =
				hidden > 0 ? `\n${theme.fg("muted", `... +${hidden} more line${hidden === 1 ? "" : "s"}`)}` : "";
			return `${theme.fg("accent", theme.bold("Bash"))}\n${body}${footer}`;
		}

		return undefined;
	}

	private async promptForMissingSessionCwd(error: MissingSessionCwdError): Promise<string | undefined> {
		const confirmed = await this.showExtensionConfirm(
			"Session cwd not found",
			formatMissingSessionCwdPrompt(error.issue),
		);
		return confirmed ? error.issue.fallbackCwd : undefined;
	}

	/**
	 * Show a text input for extensions.
	 */
	private showExtensionInput(
		title: string,
		placeholder?: string,
		opts?: ExtensionUIDialogOptions,
	): Promise<string | undefined> {
		return new Promise((resolve) => {
			if (opts?.signal?.aborted) {
				resolve(undefined);
				return;
			}

			const onAbort = () => {
				this.hideExtensionInput();
				resolve(undefined);
			};
			opts?.signal?.addEventListener("abort", onAbort, { once: true });

			this.extensionInput = new ExtensionInputComponent(
				title,
				placeholder,
				(value) => {
					opts?.signal?.removeEventListener("abort", onAbort);
					this.hideExtensionInput();
					resolve(value);
				},
				() => {
					opts?.signal?.removeEventListener("abort", onAbort);
					this.hideExtensionInput();
					resolve(undefined);
				},
				{ tui: this.ui, timeout: opts?.timeout },
			);

			this.editorContainer.clear();
			this.editorContainer.addChild(this.extensionInput);
			this.ui.setFocus(this.extensionInput);
			this.ui.requestRender();
		});
	}

	/**
	 * Hide the extension input.
	 */
	private hideExtensionInput(): void {
		this.extensionInput?.dispose();
		this.editorContainer.clear();
		this.editorContainer.addChild(this.editor);
		this.extensionInput = undefined;
		this.ui.setFocus(this.editor);
		this.ui.requestRender();
	}

	/**
	 * Show a multi-line editor for extensions (with Ctrl+G support).
	 */
	private showExtensionEditor(title: string, prefill?: string): Promise<string | undefined> {
		return new Promise((resolve) => {
			this.extensionEditor = new ExtensionEditorComponent(
				this.ui,
				this.keybindings,
				title,
				prefill,
				(value) => {
					this.hideExtensionEditor();
					resolve(value);
				},
				() => {
					this.hideExtensionEditor();
					resolve(undefined);
				},
				undefined,
				this.settingsManager.getExternalEditorCommand(),
			);

			this.editorContainer.clear();
			this.editorContainer.addChild(this.extensionEditor);
			this.ui.setFocus(this.extensionEditor);
			this.ui.requestRender();
		});
	}

	/**
	 * Hide the extension editor.
	 */
	private hideExtensionEditor(): void {
		this.editorContainer.clear();
		this.editorContainer.addChild(this.editor);
		this.extensionEditor = undefined;
		this.ui.setFocus(this.editor);
		this.ui.requestRender();
	}

	/**
	 * Set a custom editor component from an extension.
	 * Pass undefined to restore the default editor.
	 */
	private setCustomEditorComponent(factory: EditorFactory | undefined): void {
		this.editorComponentFactory = factory;

		// Save text from current editor before switching
		const currentText = this.editor.getText();

		this.editorContainer.clear();

		if (factory) {
			// Create the custom editor with tui, theme, and keybindings
			const newEditor = factory(this.ui, getEditorTheme(), this.keybindings);

			// Wire up callbacks from the default editor
			newEditor.onSubmit = this.defaultEditor.onSubmit;
			newEditor.onChange = this.defaultEditor.onChange;

			// Copy text from previous editor
			newEditor.setText(currentText);

			// Copy appearance settings if supported
			if (newEditor.borderColor !== undefined) {
				newEditor.borderColor = this.defaultEditor.borderColor;
			}
			if (newEditor.setPaddingX !== undefined) {
				newEditor.setPaddingX(this.defaultEditor.getPaddingX());
			}

			// Set autocomplete if supported
			if (newEditor.setAutocompleteProvider && this.autocompleteProvider) {
				newEditor.setAutocompleteProvider(this.autocompleteProvider);
			}

			// If extending CustomEditor, copy app-level handlers
			// Use duck typing since instanceof fails across jiti module boundaries
			const customEditor = newEditor as unknown as Record<string, unknown>;
			if ("actionHandlers" in customEditor && customEditor.actionHandlers instanceof Map) {
				if (!customEditor.onEscape) {
					customEditor.onEscape = () => this.defaultEditor.onEscape?.();
				}
				if (!customEditor.onCtrlD) {
					customEditor.onCtrlD = () => this.defaultEditor.onCtrlD?.();
				}
				if (!customEditor.onPasteImage) {
					customEditor.onPasteImage = () => this.defaultEditor.onPasteImage?.();
				}
				if (!customEditor.onExtensionShortcut) {
					customEditor.onExtensionShortcut = (data: string) => this.defaultEditor.onExtensionShortcut?.(data);
				}
				// Copy action handlers (clear, suspend, model switching, etc.)
				for (const [action, handler] of this.defaultEditor.actionHandlers) {
					(customEditor.actionHandlers as Map<string, () => void>).set(action, handler);
				}
			}

			this.editor = newEditor;
		} else {
			// Restore default editor with text from custom editor
			this.defaultEditor.setText(currentText);
			this.editor = this.defaultEditor;
		}

		this.editorContainer.addChild(this.editor as Component);
		if (this.activeStatusIndicator) {
			this.statusContainer.clear();
			this.activeWorkingIndicatorEmbedded = this.setEditorWorkingStatusIndicator(this.activeStatusIndicator);
			if (!this.activeWorkingIndicatorEmbedded) {
				this.statusContainer.addChild(this.activeStatusIndicator);
			}
		}
		this.ui.setFocus(this.editor as Component);
		this.ui.requestRender();
	}

	/**
	 * Show a notification for extensions.
	 */
	private showExtensionNotify(message: string, type?: "info" | "warning" | "error"): void {
		if (type === "error") {
			this.showError(message);
		} else if (type === "warning") {
			this.showWarning(message);
		} else {
			this.showStatus(message);
		}
	}

	/** Show a custom component with keyboard focus. Overlay mode renders on top of existing content. */
	private async showExtensionCustom<T>(
		factory: (
			tui: TUI,
			theme: Theme,
			keybindings: KeybindingsManager,
			done: (result: T) => void,
		) => (Component & { dispose?(): void }) | Promise<Component & { dispose?(): void }>,
		options?: {
			overlay?: boolean;
			overlayOptions?: OverlayOptions | (() => OverlayOptions);
			onHandle?: (handle: OverlayHandle) => void;
		},
	): Promise<T> {
		const savedText = this.editor.getText();
		const isOverlay = options?.overlay ?? false;

		const restoreEditor = () => {
			this.editorContainer.clear();
			this.editorContainer.addChild(this.editor);
			this.editor.setText(savedText);
			this.ui.setFocus(this.editor);
			this.ui.requestRender();
		};

		return new Promise((resolve, reject) => {
			let component: Component & { dispose?(): void };
			let closed = false;

			const close = (result: T) => {
				if (closed) return;
				closed = true;
				if (isOverlay) this.ui.hideOverlay();
				else restoreEditor();
				// Note: both branches above already call requestRender
				resolve(result);
				try {
					component?.dispose?.();
				} catch {
					/* ignore dispose errors */
				}
			};

			Promise.resolve(factory(this.ui, theme, this.keybindings, close))
				.then((c) => {
					if (closed) return;
					component = c;
					if (isOverlay) {
						// Resolve overlay options - can be static or dynamic function
						const resolveOptions = (): OverlayOptions | undefined => {
							if (options?.overlayOptions) {
								const opts =
									typeof options.overlayOptions === "function"
										? options.overlayOptions()
										: options.overlayOptions;
								return opts;
							}
							// Fallback: use component's width property if available
							const w = (component as { width?: number }).width;
							return w ? { width: w } : undefined;
						};
						const handle = this.ui.showOverlay(component, resolveOptions());
						// Expose handle to caller for visibility control
						options?.onHandle?.(handle);
					} else {
						this.editorContainer.clear();
						this.editorContainer.addChild(component);
						this.ui.setFocus(component);
						this.ui.requestRender();
					}
				})
				.catch((err) => {
					if (closed) return;
					if (!isOverlay) restoreEditor();
					reject(err);
				});
		});
	}

	/**
	 * Show an extension error in the UI.
	 */
	private showExtensionError(extensionPath: string, error: string, stack?: string): void {
		const errorMsg = `Extension "${extensionPath}" error: ${error}`;
		const errorText = new Text(theme.fg("error", errorMsg), 1, 0);
		this.chatContainer.addChild(errorText);
		if (stack) {
			// Show stack trace in dim color, indented
			const stackLines = stack
				.split("\n")
				.slice(1) // Skip first line (duplicates error message)
				.map((line) => theme.fg("dim", `  ${line.trim()}`))
				.join("\n");
			if (stackLines) {
				this.chatContainer.addChild(new Text(stackLines, 1, 0));
			}
		}
		this.ui.requestRender();
	}

	// =========================================================================
	// Key Handlers
	// =========================================================================

	private setupKeyHandlers(): void {
		// Set up handlers on defaultEditor - they use this.editor for text access
		// so they work correctly regardless of which editor is active
		this.defaultEditor.onEscape = () => {
			if (this.session.isStreaming) {
				this.restoreQueuedMessagesToEditor({ abort: true });
			} else if (this.session.isBashRunning) {
				this.session.abortBash();
			} else if (this.isBashMode) {
				this.editor.setText("");
				this.isBashMode = false;
				this.updateEditorBorderColor();
			} else if (!this.editor.getText().trim()) {
				// Double-escape with empty editor triggers /tree, /fork, or nothing based on setting
				const action = this.settingsManager.getDoubleEscapeAction();
				if (action !== "none") {
					const now = Date.now();
					if (now - this.lastEscapeTime < 500) {
						if (action === "tree") {
							this.showTreeSelector();
						} else {
							this.showUserMessageSelector();
						}
						this.lastEscapeTime = 0;
					} else {
						this.lastEscapeTime = now;
					}
				}
			}
		};

		// Register app action handlers
		this.defaultEditor.onAction("app.help", () => this.showCommandHelp());
		this.defaultEditor.onAction("app.clear", () => this.handleCtrlC());
		this.defaultEditor.onCtrlD = () => this.handleCtrlD();
		this.defaultEditor.onAction("app.suspend", () => this.handleCtrlZ());
		this.defaultEditor.onAction("app.thinking.cycle", () => this.cycleThinkingLevel());
		this.defaultEditor.onAction("app.model.cycleForward", () => this.cycleModel("forward"));
		this.defaultEditor.onAction("app.model.cycleBackward", () => this.cycleModel("backward"));

		// Global debug handler on TUI (works regardless of focus)
		this.ui.onDebug = () => this.handleDebugCommand();
		this.defaultEditor.onAction("app.model.select", () => this.showModelSelector());
		this.defaultEditor.onAction("app.tools.expand", () => this.toggleMostRecentToolExpansion());
		this.defaultEditor.onAction("app.tools.expandAll", () => this.toggleToolOutputExpansion());
		this.defaultEditor.onAction("app.transcript.toggle", () => this.toggleTranscriptOverlay());
		this.defaultEditor.onAction("app.history.search", () => this.showHistorySearch());
		this.defaultEditor.onAction("app.thinking.toggle", () => this.toggleThinkingBlockVisibility());
		this.defaultEditor.onAction("app.editor.external", () => this.openExternalEditor());
		this.defaultEditor.onAction(
			"app.message.copy",
			() => void this.handleCopyCommand({ flashConfirmation: true, preferSelection: true }),
		);
		this.defaultEditor.onAction("app.message.followUp", () => this.handleFollowUp());
		this.defaultEditor.onAction("app.message.dequeue", () => this.handleDequeue());
		this.defaultEditor.onAction("app.session.new", () => this.handleClearCommand());
		this.defaultEditor.onAction("app.session.tree", () => this.showTreeSelector());
		this.defaultEditor.onAction("app.session.fork", () => this.showUserMessageSelector());
		this.defaultEditor.onAction("app.session.resume", () => this.showSessionSelector());
		this.defaultEditor.onAction("app.permissionMode.select", () => this.showPermissionModeSelector());
		this.defaultEditor.onAction("app.subagents.view", () => this.showRunningTasksViewer());
		this.defaultEditor.onAction("app.backgrounds.view", () => this.showRunningTasksViewer());
		this.defaultEditor.onAction("app.tasks.view", () => this.showRunningTasksViewer());
		this.defaultEditor.onAction("app.tasks.toggle", () => this.taskPanel.toggle());
		this.defaultEditor.hasRunningTasks = () =>
			this.session.listSubAgents().some((r) => r.status === "running") ||
			getBackgroundProcesses().some((r) => r.status === "running");
		this.defaultEditor.onAction("app.bash.background", () => this.backgroundCurrentBashCommand());
		this.defaultEditor.onAction("app.planMode.toggle", () => this.togglePlanMode());

		this.defaultEditor.onChange = (text: string) => {
			const wasBashMode = this.isBashMode;
			this.isBashMode = text.trimStart().startsWith("!");
			if (wasBashMode !== this.isBashMode) {
				this.updateEditorBorderColor();
			}
		};

		// Handle clipboard image paste (triggered on Ctrl+V)
		this.defaultEditor.onPasteImage = () => {
			void this.handleClipboardPaste();
		};
	}

	private async handleRightClickPaste(): Promise<void> {
		const target = this.renderer.getFocusedComponent();
		const handleInput = target?.handleInput;
		if (!target || !handleInput) return;
		try {
			const text = await readClipboardText();
			if (!text || this.renderer.getFocusedComponent() !== target) return;
			handleInput.call(target, `\x1b[200~${text}\x1b[201~`);
			this.ui.requestRender();
		} catch {
			// Silently ignore clipboard errors (may not have permission, etc.)
		}
	}

	private async handleClipboardPaste(): Promise<void> {
		try {
			const filePaths = await readClipboardFilePaths();
			if (filePaths) {
				if (filePaths.some((filePath) => /\p{Cc}/u.test(filePath))) {
					throw new Error("Clipboard file path contains control characters");
				}
				const paths = this.isBashMode ? filePaths.map(quoteIfNeeded).join(" ") : filePaths.join("\n");
				const cursor = (this.editor as { getCursor?(): { line: number; col: number } }).getCursor?.();
				const currentLine = cursor ? (this.editor.getText().split("\n")[cursor.line] ?? "") : "";
				const characterBeforeCursor = cursor && cursor.col > 0 ? currentLine[cursor.col - 1] : "";
				const characterAfterCursor = cursor ? currentLine[cursor.col] : "";
				const leadingSpace = characterBeforeCursor && !/\s/.test(characterBeforeCursor) ? " " : "";
				const trailingSpace = characterAfterCursor && !/\s/.test(characterAfterCursor) ? " " : "";
				this.editor.insertTextAtCursor?.(`${leadingSpace}${paths}${trailingSpace}`);
				this.ui.requestRender();
				return;
			}

			const image = await readClipboardImage();
			if (image) {
				const tmpDir = os.tmpdir();
				const ext = extensionForImageMimeType(image.mimeType) ?? "png";
				const fileName = `pi-clipboard-${crypto.randomUUID()}.${ext}`;
				const filePath = path.join(tmpDir, fileName);
				fs.writeFileSync(filePath, Buffer.from(image.bytes));

				this.editor.insertTextAtCursor?.(filePath);
				this.ui.requestRender();
				return;
			}

			const text = await readClipboardText();
			if (text) {
				this.editor.insertTextAtCursor?.(text);
				this.ui.requestRender();
			}
		} catch (error) {
			this.showError(`Failed to paste from clipboard: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	private setupEditorSubmitHandler(): void {
		this.defaultEditor.onSubmit = async (text: string) => {
			text = text.trim();
			if (!text) return;

			// One registry resolves the command (name, aliases, argument shape);
			// one table dispatches its handler. Unknown names fall through below.
			if (text === "/") {
				this.editor.setText("");
				this.showCommandHelp();
				return;
			}
			const invocation = resolveSlashCommand(text);
			if (invocation) {
				await this.slashCommandHandlers[invocation.command.handler](invocation);
				return;
			}

			// A leading slash is a command namespace. Sending an unknown command
			// to the model silently turns a typo into a paid turn, so report it and
			// keep the user in the editor. Absolute paths (e.g. /tmp/file) are not
			// commands and still fall through as ordinary prompts.
			const unknown = /^\/([^\s/]+)(?:\s|$)/.exec(text);
			if (unknown && !this.getKnownSlashCommandNames().has(unknown[1])) {
				const firstToken = text.split(/\s+/, 1)[0] ?? "";
				if (!firstToken || !fs.existsSync(firstToken)) {
					this.editor.setText(text);
					const suggestion = suggestSlashCommandName(unknown[1], this.getKnownSlashCommandNames());
					const hint = suggestion ? ` Did you mean /${suggestion}?` : "";
					this.showError(`Unknown command: /${unknown[1]}.${hint} Type / to browse commands or /help to search.`);
					return;
				}
			}

			// Handle bash command (! for normal, !! for excluded from context)
			if (text.startsWith("!")) {
				const isExcluded = text.startsWith("!!");
				const command = isExcluded ? text.slice(2).trim() : text.slice(1).trim();
				if (command) {
					if (this.session.isBashRunning) {
						this.showWarning("A bash command is already running. Press Esc to cancel it first.");
						this.editor.setText(text);
						return;
					}
					this.editor.addToHistory?.(text);
					await this.handleBashCommand(command, isExcluded);
					this.isBashMode = false;
					this.updateEditorBorderColor();
					return;
				}
			}

			// Queue input during compaction (extension commands execute immediately)
			if (this.session.isCompacting) {
				if (this.isExtensionCommand(text)) {
					this.editor.addToHistory?.(text);
					this.editor.setText("");
					await this.session.prompt(text);
				} else {
					this.queueCompactionMessage(text, "steer");
				}
				return;
			}

			// If streaming, use prompt() with steer behavior
			// This handles extension commands (execute immediately), prompt template expansion, and queueing
			if (this.session.isStreaming) {
				this.editor.addToHistory?.(text);
				this.editor.setText("");
				await this.session.prompt(text, { streamingBehavior: "steer" });
				this.updatePendingMessagesDisplay();
				this.ui.requestRender();
				return;
			}

			// Normal message submission
			// First, move any pending bash components to chat
			this.flushPendingBashComponents();

			// Inject any pending background sub-agent completion notifications
			// (easy-agent's <task-notification>) into the user's next message so
			// the model sees them without polling. Commands and bash-mode input
			// return earlier, so this only touches plain chat submits.
			const notes = this.session.drainPendingNotifications();
			if (notes.length > 0) {
				text = `${notes.join("\n\n")}\n\n${text}`;
			}

			if (this.onInputCallback) {
				this.onInputCallback(text);
			} else {
				this.pendingUserInputs.push(text);
				this.showStatus?.("Message queued — finishing startup");
			}
			this.editor.addToHistory?.(text);
		};
	}

	/**
	 * Build the status-line component when `ui.statusLine` is configured and
	 * schedule its first refresh. Undefined without the setting.
	 */
	private initStatusLine(): void {
		const command = this.settingsManager.getStatusLineCommand();
		if (!command) return;
		const component = new StatusLineComponent(command, () => this.ui.requestRender());
		this.statusLineComponent = component;
		component.refresh(this.statusLineContext());
	}

	private statusLineContext(): StatusLineContext {
		const usage = this.session.getContextUsage();
		let input = 0;
		let output = 0;
		for (const entry of this.session.sessionManager.getEntries()) {
			if (entry.type === "message" && entry.message.role === "assistant") {
				input += entry.message.usage.input;
				output += entry.message.usage.output;
			}
		}
		return {
			model: this.session.model ? `${this.session.model.provider}/${this.session.model.id}` : "",
			cwd: this.sessionManager.getCwd(),
			permissionMode: this.session.permissionMode,
			...(usage?.percent != null ? { contextPercent: Math.round(usage.percent) } : {}),
			tokens: { input, output },
		};
	}

	private refreshStatusLine(): void {
		this.statusLineComponent?.refresh(this.statusLineContext());
	}

	private subscribeToAgent(): void {
		this.unsubscribe = this.session.subscribe(async (event) => {
			await this.handleEvent(event);
			this.refreshStatusLine();
		});
		this.unsubscribeSubAgents?.();
		this.unsubscribeSubAgents = this.session.subscribeSubAgents((records) => this.syncStatusRail(records));

		// Background processes: subscribe to the store; the merged sync keeps
		// the status rail and the task viewer live.
		this.unsubscribeBackgroundProcesses?.();
		this.unsubscribeBackgroundProcesses = subscribeBackgroundProcesses(() => {
			this.syncStatusRail();
		});
		this.syncStatusRail();
	}

	/**
	 * Sync the consolidated status rail (sub-agents + background terminal
	 * processes, one line below the editor) and the running-tasks viewer.
	 * A shared 1s tick (while anything is running) keeps live durations moving
	 * between progress events — the per-event refresh alone made elapsed time
	 * freeze during quiet stretches.
	 */
	private syncStatusRail(records?: InProcessSubAgentRecord[]): void {
		const subs = records ?? this.session.listSubAgents();
		const processes = getBackgroundProcesses();
		this.statusRail.update(subs, processes);
		this.runningTasksViewer?.update(subs, processes);

		const anyRunning = subs.some((r) => r.status === "running") || processes.some((p) => p.status === "running");
		if (anyRunning && !this.statusRailTimer) {
			this.statusRailTimer = setInterval(() => {
				this.statusRail.invalidate();
				this.ui.requestRender();
			}, 1000);
		} else if (!anyRunning && this.statusRailTimer) {
			clearInterval(this.statusRailTimer);
			this.statusRailTimer = undefined;
		}

		this.ui.requestRender();
	}

	private async handleEvent(event: AgentSessionEvent): Promise<void> {
		if (!this.isInitialized) {
			await this.init();
		}

		this.footer.invalidate();
		// The session file, and with it the resume command, appears when the first prompt is written, which
		// happens after its message_end reaches listeners. The reply's message_start or the run's end sees it.
		if (event.type === "message_start" || event.type === "agent_end") this.programResume?.reportIfNone();

		switch (event.type) {
			case "agent_start":
				this.setTerminalTitleState("running");
				this.clearPendingTools();
				if (this.turnStartedAt === undefined) this.turnStartedAt = Date.now();
				this.footer.setTurnTiming(this.turnStartedAt, undefined);
				this.currentWorkingVerb = pickLoadingVerb(theme.spinner.verbs);
				this.updateActiveFormLabel();
				// Restore main escape handler if retry handler is still active
				// (retry success event fires later, but we need main handler now)
				if (this.retryEscapeHandler) {
					this.defaultEditor.onEscape = this.retryEscapeHandler;
					this.retryEscapeHandler = undefined;
				}
				break;

			case "turn_start":
				if (this.settingsManager.getShowTerminalProgress()) {
					this.ui.terminal.setProgress(true);
				}
				if (this.workingVisible) {
					if (this.activeStatusIndicator?.kind !== "working") {
						this.showStatusIndicator(
							new WorkingStatusIndicator(
								this.ui,
								this.workingMessage ?? this.activeFormLabel ?? this.currentWorkingVerb,
								this.workingIndicatorOptions ?? this.themeWorkingIndicatorOptions(),
							),
						);
					}
				} else {
					this.clearStatusIndicator();
				}
				this.ui.requestRender();
				break;

			case "session_start":
				this.chatContainer.clear();
				this.notices.clear();
				this.statusRail.update([], []);
				this.taskPanel.update([], []);
				this.pendingMessagesContainer.clear();
				this.compactionQueuedMessages = [];
				this.streamingComponent?.dispose();
				this.streamingComponent = undefined;
				this.streamingMessage = undefined;
				this.clearPendingTools();
				this.renderInitialMessages();
				this.ui.requestRender();
				// A child process spawned during the session replacement (e.g. by an
				// extension hook) may have reset the TTY line discipline, re-enabling
				// ICRNL so Enter arrives as "\n" (which the editor treats as a newline
				// instead of submit). Re-assert raw mode on the next tick — after any
				// synchronous session-start hooks have run — to restore "\r" for Enter.
				// Resets that happen later are handled by the raw-mode watchdog that
				// runs while the TUI owns the terminal.
				setImmediate(() => {
					this.ui.terminal.ensureRawMode?.();
				});
				break;

			case "queue_update":
				this.updatePendingMessagesDisplay();
				this.ui.requestRender();
				break;

			case "entry_appended":
				if (event.entry.type === "custom") {
					this.addCustomEntryToChat(event.entry);
					this.ui.requestRender();
				}
				break;

			case "session_info_changed":
				this.updateTerminalTitle();
				this.footer.invalidate();
				this.ui.requestRender();
				break;

			case "thinking_level_changed":
				this.footer.invalidate();
				this.updateEditorBorderColor();
				break;

			case "plan_mode_changed":
				this.updatePlanModeStatus(event.enabled);
				break;

			case "message_start":
				if (event.message.role === "custom") {
					this.addMessageToChat(event.message);
					this.ui.requestRender();
				} else if (event.message.role === "user") {
					this.addMessageToChat(event.message);
					this.updatePendingMessagesDisplay();
					this.ui.requestRender();
				} else if (event.message.role === "assistant") {
					// A new streaming round starts — fold the previous round's thinking.
					this.applyThinkingFolding();
					this.streamingComponent = new AssistantMessageComponent(
						undefined,
						this.hideThinkingBlock,
						this.getMarkdownThemeWithSettings(),
						this.hiddenThinkingLabel,
						this.outputPad,
						this.getMarkdownTransformers(),
					);
					this.streamingMessage = event.message;
					this.chatContainer.addChild(this.streamingComponent);
					this.streamingComponent.updateContent(this.streamingMessage, true);
					this.ui.requestRender();
				}
				break;

			case "message_update":
				if (this.streamingComponent && event.message.role === "assistant") {
					this.streamingMessage = event.message;
					this.streamingComponent.updateContent(this.streamingMessage);

					for (const content of this.streamingMessage.content) {
						if (content.type === "toolCall") {
							if (!this.pendingTools.has(content.id)) {
								const component = new ToolExecutionComponent(
									content.name,
									content.id,
									content.arguments,
									{
										showImages: this.settingsManager.getShowImages(),
										imageWidthCells: this.settingsManager.getImageWidthCells(),
									},
									this.getRegisteredToolDefinition(content.name),
									this.ui,
									this.sessionManager.getCwd(),
								);
								component.setExpanded(this.toolOutputExpanded);
								this.chatContainer.addChild(component);
								this.pendingTools.set(content.id, component);
							} else {
								const component = this.pendingTools.get(content.id);
								if (component) {
									component.updateArgs(content.arguments);
								}
							}
						}
					}
					this.ui.requestRender();
				}
				break;

			case "message_end":
				if (event.message.role === "user") break;
				if (event.message.role === "toolResult") {
					const tr = event.message as {
						toolName?: string;
					};
					if (tr.toolName === "todo") {
						// The tool result carries the full todo list (authoritative).
						const todos = (event.message as { details?: { todos?: TodoItem[] } }).details?.todos;
						void this.syncTaskPanel(todos);
					} else if (tr.toolName === "task_create" || tr.toolName === "task_update") {
						// Task store mutations fire their own subscription events.
						void this.syncTaskPanel();
					}
				}
				if (this.streamingComponent && event.message.role === "assistant") {
					this.streamingMessage = event.message;
					let errorMessage: string | undefined;
					if (this.streamingMessage.stopReason === "aborted") {
						const retryAttempt = this.session.retryAttempt;
						errorMessage =
							retryAttempt > 0
								? `Aborted after ${retryAttempt} retry attempt${retryAttempt > 1 ? "s" : ""}`
								: "Operation aborted";
						this.streamingMessage.errorMessage = errorMessage;
					}
					this.streamingComponent.flush();
					this.streamingComponent.updateContent(this.streamingMessage);
					this.streamingComponent.flush();

					if (this.streamingMessage.stopReason === "aborted" || this.streamingMessage.stopReason === "error") {
						if (!errorMessage) {
							errorMessage = this.streamingMessage.errorMessage || "Error";
						}
						for (const [, component] of this.pendingTools.entries()) {
							component.updateResult({
								content: [{ type: "text", text: errorMessage }],
								isError: true,
							});
						}
						this.clearPendingTools();
					} else {
						// Args are now complete - trigger diff computation for edit tools
						for (const [, component] of this.pendingTools.entries()) {
							component.setArgsComplete();
						}
					}
					this.streamingComponent = undefined;
					this.streamingMessage = undefined;
					this.footer.invalidate();
				}
				this.ui.requestRender();
				break;

			case "tool_permission_update": {
				const component = this.pendingTools.get(event.toolCallId);
				if (component) {
					if (event.waiting) component.markWaitingPermission();
					else component.clearWaitingPermission();
					this.ui.requestRender();
				}
				break;
			}

			case "tool_execution_start": {
				let component = this.pendingTools.get(event.toolCallId);
				if (!component) {
					component = new ToolExecutionComponent(
						event.toolName,
						event.toolCallId,
						event.args,
						{
							showImages: this.settingsManager.getShowImages(),
							imageWidthCells: this.settingsManager.getImageWidthCells(),
						},
						this.getRegisteredToolDefinition(event.toolName),
						this.ui,
						this.sessionManager.getCwd(),
					);
					component.setExpanded(this.toolOutputExpanded);
					this.chatContainer.addChild(component);
					this.pendingTools.set(event.toolCallId, component);
				}
				component.clearWaitingPermission();
				component.markExecutionStarted();
				this.activityFeed.start(event.toolCallId, event.toolName, event.args);
				this.ui.requestRender();
				break;
			}

			case "tool_execution_update": {
				const component = this.pendingTools.get(event.toolCallId);
				if (component) {
					component.updateResult({ ...event.partialResult, isError: false }, true);
					this.ui.requestRender();
				}
				break;
			}

			case "tool_execution_end": {
				this.activityFeed.finish(event.toolCallId);
				const component = this.pendingTools.get(event.toolCallId);
				this.lastToolOutput = {
					toolName: event.toolName,
					args: component?.getArgs() ?? {},
					result: event.result,
				};
				if (component) {
					component.updateResult({ ...event.result, isError: event.isError });
					this.pendingTools.delete(event.toolCallId);
					this.ui.requestRender();
				}
				// Update spinner label + inline panel from in-progress todo/task.
				if (event.toolName === "todo") {
					this.updateActiveFormLabel();
					const todos = (event.result as { details?: { todos?: TodoItem[] } } | undefined)?.details?.todos;
					void this.syncTaskPanel(todos);
				} else if (event.toolName === "task_create" || event.toolName === "task_update") {
					this.updateActiveFormLabel();
					void this.syncTaskPanel();
				}
				// Collapse consecutive read-only tool calls into a grouped card.
				if (isCollapsibleTool(event.toolName) && !event.isError) {
					this.tryCollapseConsecutiveTools();
				}
				break;
			}

			case "agent_end":
				if (event.willRetry !== true) {
					const turnMs = this.turnStartedAt === undefined ? 0 : Date.now() - this.turnStartedAt;
					if (this.settingsManager.getTurnCompleteBell() && turnMs >= 5000) {
						this.ui.terminal.write("\x07");
					}
					this.setTerminalTitleState("idle");
				}
				// Branch commits tool results at turn end — refresh the inline
				// task board now (mid-turn branch reads were stale/empty).
				void this.syncTaskPanel();
				// Session events double as cron event triggers (`on:turn-end`
				// jobs for this project); CronService coalesces via cooldowns.
				if (event.willRetry !== true) {
					this.cronTui.notifyTurnEnd();
				}
				if (this.settingsManager.getShowTerminalProgress()) {
					this.ui.terminal.setProgress(false);
				}
				this.clearStatusIndicator("working");
				if (event.willRetry !== true) {
					this.turnStartedAt = undefined;
					this.footer.setTurnTiming(undefined, Date.now());
				}
				if (this.streamingComponent) {
					this.streamingComponent.flush();
					this.streamingComponent.dispose();
					this.chatContainer.removeChild(this.streamingComponent);
					this.streamingComponent = undefined;
					this.streamingMessage = undefined;
				}
				this.clearPendingTools();

				await this.checkShutdownRequested();

				this.ui.requestRender();
				break;

			case "compaction_start": {
				if (this.settingsManager.getShowTerminalProgress()) {
					this.ui.terminal.setProgress(true);
				}
				// Keep editor active; submissions are queued during compaction.
				this.autoCompactionEscapeHandler = this.defaultEditor.onEscape;
				this.defaultEditor.onEscape = () => {
					this.session.abortCompaction();
				};
				this.showStatusIndicator(new CompactionStatusIndicator(this.ui, event.reason));
				this.ui.requestRender();
				break;
			}

			case "compaction_progress": {
				if (this.activeStatusIndicator instanceof CompactionStatusIndicator) {
					this.activeStatusIndicator.setProgress(event.phase);
				}
				this.ui.requestRender();
				break;
			}

			case "compaction_end": {
				if (this.settingsManager.getShowTerminalProgress()) {
					this.ui.terminal.setProgress(false);
				}
				if (this.autoCompactionEscapeHandler) {
					this.defaultEditor.onEscape = this.autoCompactionEscapeHandler;
					this.autoCompactionEscapeHandler = undefined;
				}
				this.clearStatusIndicator("compaction");
				if (event.aborted) {
					if (event.reason === "manual") {
						this.showError("Compaction cancelled");
					} else {
						this.showStatus("Auto-compaction cancelled");
					}
				} else if (event.result) {
					this.chatContainer.clear();
					this.rebuildChatFromMessages();
					this.addMessageToChat(
						createCompactionSummaryMessage(
							event.result.summary,
							event.result.tokensBefore,
							new Date().toISOString(),
						),
					);
					this.footer.invalidate();
				} else if (event.errorMessage) {
					if (event.reason === "manual") {
						this.showError(event.errorMessage);
					} else {
						this.chatContainer.addChild(new Spacer(1));
						this.chatContainer.addChild(new Text(theme.fg("error", event.errorMessage), 1, 0));
					}
				}
				void this.flushCompactionQueue({ willRetry: event.willRetry });
				this.ui.requestRender();
				break;
			}

			case "auto_retry_start": {
				// Set up escape to abort retry
				this.retryEscapeHandler = this.defaultEditor.onEscape;
				this.defaultEditor.onEscape = () => {
					this.session.abortRetry();
				};
				this.showStatusIndicator(
					new RetryStatusIndicator(this.ui, event.attempt, event.maxAttempts, event.delayMs),
				);
				this.ui.requestRender();
				break;
			}

			case "auto_retry_end": {
				// Restore escape handler
				if (this.retryEscapeHandler) {
					this.defaultEditor.onEscape = this.retryEscapeHandler;
					this.retryEscapeHandler = undefined;
				}
				this.clearStatusIndicator("retry");
				// Show error only on final failure (success shows normal response)
				if (!event.success) {
					this.showError(`Retry failed after ${event.attempt} attempts: ${event.finalError || "Unknown error"}`);
				}
				this.ui.requestRender();
				break;
			}

			case "project_fit_assessed": {
				const fit = event.assessment;
				this.showStatus(
					`Project fit: ${fit.recommendation} (confidence ${fit.confidence.toFixed(2)}, budget ${fit.budgetTier})`,
				);
				this.ui.requestRender();
				break;
			}
			case "auto_continue_decision": {
				const p = event.probabilities.continue;
				const probability = typeof p === "number" ? ` p=${p.toFixed(2)}` : "";
				const progress = ` progress=${event.progress.toFixed(2)}`;
				const completion = typeof event.completion === "number" ? ` completion=${event.completion.toFixed(2)}` : "";
				const model = event.model ? ` ${event.model}` : "";
				const label =
					event.action === "continue"
						? "Auto-continuing"
						: event.action === "ask_user"
							? event.blocker
								? `Auto-continue paused for input (${event.blocker.replace(/_/g, " ")})`
								: "Auto-continue paused for input"
							: "Auto-continue stopped";
				this.showStatus(`${label}${probability}${progress}${completion}${model}`);
				this.ui.requestRender();
				break;
			}
		}
	}

	/** Extract text content from a user message */
	private getUserMessageText(message: Message): string {
		if (message.role !== "user") return "";
		const textBlocks =
			typeof message.content === "string"
				? [{ type: "text", text: message.content }]
				: message.content.filter((c: { type: string }) => c.type === "text");
		return textBlocks.map((c) => (c as { text: string }).text).join("");
	}

	/**
	 * Show a status message in the chat.
	 *
	 * If multiple status messages are emitted back-to-back (without anything else being added to the chat),
	 * we update the previous status line instead of appending new ones to avoid log spam.
	 */
	private showStatus(message: string): void {
		const children = this.chatContainer.children;
		const last = children.length > 0 ? children[children.length - 1] : undefined;
		const secondLast = children.length > 1 ? children[children.length - 2] : undefined;

		if (last && secondLast && last === this.lastStatusText && secondLast === this.lastStatusSpacer) {
			this.lastStatusText.setText(theme.fg("dim", message));
			this.ui.requestRender();
			return;
		}

		const spacer = new Spacer(1);
		const text = new Text(theme.fg("dim", message), 1, 0);
		this.chatContainer.addChild(spacer);
		this.chatContainer.addChild(text);
		this.lastStatusSpacer = spacer;
		this.lastStatusText = text;
		this.ui.requestRender();
	}

	private addCustomEntryToChat(entry: Extract<SessionEntry, { type: "custom" }>): void {
		const renderer = this.session.extensionRunner.getEntryRenderer(entry.customType);
		if (!renderer) {
			return;
		}
		const component = new CustomEntryComponent(entry, renderer);
		component.setExpanded(this.toolOutputExpanded);
		if (!component.hasContent()) {
			return;
		}

		if (this.streamingComponent) {
			const streamingIndex = this.chatContainer.children.indexOf(this.streamingComponent);
			if (streamingIndex >= 0) {
				this.chatContainer.children.splice(streamingIndex, 0, component);
				return;
			}
		}

		this.chatContainer.addChild(component);
	}

	private addMessageToChat(message: AgentMessage, options?: { populateHistory?: boolean }): void {
		switch (message.role) {
			case "bashExecution": {
				const component = new BashExecutionComponent(message.command, this.ui, message.excludeFromContext);
				if (message.output) {
					component.appendOutput(message.output);
				}
				component.setComplete(
					message.exitCode,
					message.cancelled,
					message.truncated ? ({ truncated: true } as TruncationResult) : undefined,
					message.fullOutputPath,
				);
				this.chatContainer.addChild(component);
				break;
			}
			case "custom": {
				if (message.display) {
					const renderer = this.session.extensionRunner.getMessageRenderer(message.customType);
					const component = new CustomMessageComponent(message, renderer, this.getMarkdownThemeWithSettings());
					component.setExpanded(this.toolOutputExpanded);
					this.chatContainer.addChild(component);
				}
				break;
			}
			case "compactionSummary": {
				this.chatContainer.addChild(new Spacer(1));
				const component = new CompactionSummaryMessageComponent(message, this.getMarkdownThemeWithSettings());
				component.setExpanded(this.toolOutputExpanded);
				this.chatContainer.addChild(component);
				break;
			}
			case "branchSummary": {
				this.chatContainer.addChild(new Spacer(1));
				const component = new BranchSummaryMessageComponent(message, this.getMarkdownThemeWithSettings());
				component.setExpanded(this.toolOutputExpanded);
				this.chatContainer.addChild(component);
				break;
			}
			case "user": {
				const textContent = this.getUserMessageText(message);
				if (textContent) {
					if (this.chatContainer.children.length > 0) {
						this.chatContainer.addChild(new Spacer(1));
					}
					const skillBlock = parseSkillBlock(textContent);
					if (skillBlock) {
						// Render skill block (collapsible)
						const component = new SkillInvocationMessageComponent(
							skillBlock,
							this.getMarkdownThemeWithSettings(),
						);
						component.setExpanded(this.toolOutputExpanded);
						this.chatContainer.addChild(component);
						// Render user message separately if present
						if (skillBlock.userMessage) {
							this.chatContainer.addChild(new Spacer(1));
							const userComponent = new UserMessageComponent(
								skillBlock.userMessage,
								this.getMarkdownThemeWithSettings(),
								this.outputPad,
								this.getMarkdownTransformers(),
								message.timestamp,
							);
							this.chatContainer.addChild(userComponent);
						}
					} else {
						const userComponent = new UserMessageComponent(
							textContent,
							this.getMarkdownThemeWithSettings(),
							this.outputPad,
							this.getMarkdownTransformers(),
							message.timestamp,
						);
						this.chatContainer.addChild(userComponent);
					}
					if (options?.populateHistory) {
						this.editor.addToHistory?.(textContent);
					}
				}
				break;
			}
			case "assistant": {
				const assistantComponent = new AssistantMessageComponent(
					message,
					this.hideThinkingBlock,
					this.getMarkdownThemeWithSettings(),
					this.hiddenThinkingLabel,
					this.outputPad,
					this.getMarkdownTransformers(),
				);
				this.chatContainer.addChild(assistantComponent);
				// The new message may carry the latest thinking — re-fold the rest.
				this.applyThinkingFolding();
				break;
			}
			case "toolResult": {
				// Tool results are rendered inline with tool calls, handled separately
				break;
			}
			case "system": {
				// System entries belong to durable transcripts, not the TUI session view.
				break;
			}
			default: {
				const _exhaustive: never = message;
			}
		}
	}

	private renderSessionItems(
		items: readonly RenderSessionItem[],
		options: { updateFooter?: boolean; populateHistory?: boolean } = {},
	): void {
		this.clearPendingTools();
		const renderedPendingTools = new Map<string, ToolExecutionComponent>();

		if (options.updateFooter) {
			this.footer.invalidate();
			this.updateEditorBorderColor();
		}

		for (const item of items) {
			if (isCustomSessionEntry(item)) {
				this.addCustomEntryToChat(item);
				continue;
			}

			const message = item;
			// Assistant messages need special handling for tool calls
			if (message.role === "assistant") {
				this.addMessageToChat(message);
				// Render tool call components
				for (const content of message.content) {
					if (content.type === "toolCall") {
						const component = new ToolExecutionComponent(
							content.name,
							content.id,
							content.arguments,
							{
								showImages: this.settingsManager.getShowImages(),
								imageWidthCells: this.settingsManager.getImageWidthCells(),
							},
							this.getRegisteredToolDefinition(content.name),
							this.ui,
							this.sessionManager.getCwd(),
						);
						component.setExpanded(this.toolOutputExpanded);
						this.chatContainer.addChild(component);

						if (message.stopReason === "aborted" || message.stopReason === "error") {
							let errorMessage: string;
							if (message.stopReason === "aborted") {
								const retryAttempt = this.session.retryAttempt;
								errorMessage =
									retryAttempt > 0
										? `Aborted after ${retryAttempt} retry attempt${retryAttempt > 1 ? "s" : ""}`
										: "Operation aborted";
							} else {
								errorMessage = message.errorMessage || "Error";
							}
							component.updateResult({ content: [{ type: "text", text: errorMessage }], isError: true });
						} else {
							renderedPendingTools.set(content.id, component);
						}
					}
				}
			} else if (message.role === "toolResult") {
				// Match tool results to pending tool components
				const component = renderedPendingTools.get(message.toolCallId);
				if (component) {
					component.updateResult(message);
					renderedPendingTools.delete(message.toolCallId);
				}
			} else {
				// All other messages use standard rendering
				this.addMessageToChat(message, options);
			}
		}

		for (const [toolCallId, component] of renderedPendingTools) {
			this.pendingTools.set(toolCallId, component);
		}
		this.applyThinkingFolding();
		this.ui.requestRender();
	}

	/**
	 * easy-agent hidePastThinking parity: only the latest round's thinking is
	 * shown — thinking traces in earlier assistant messages fold away entirely
	 * (the verbose transcript temporarily unfolds them). The global
	 * hide-thinking setting still takes precedence.
	 */
	private applyThinkingFolding(): void {
		const assistants = this.chatContainer.children.filter(
			(child): child is AssistantMessageComponent => child instanceof AssistantMessageComponent,
		);
		let lastThinkingIndex = -1;
		for (let i = assistants.length - 1; i >= 0; i--) {
			const message = assistants[i].getMessage();
			if (message?.content.some((c) => c.type === "thinking" && c.thinking.trim())) {
				lastThinkingIndex = i;
				break;
			}
		}
		for (let i = 0; i < assistants.length; i++) {
			assistants[i].setFoldPastThinking(i !== lastThinkingIndex);
		}
	}

	/** Unfold (false) or re-fold (true) thinking in every rendered assistant message. */
	private setChatThinkingFolded(folded: boolean): void {
		for (const child of this.chatContainer.children) {
			if (child instanceof AssistantMessageComponent && folded !== child.isFolded()) {
				child.setFoldPastThinking(folded);
			}
		}
	}

	/**
	 * Render session entries to chat. Used for initial load and rebuild after compaction.
	 * @param entries Compaction-aware session entries to render
	 * @param options.updateFooter Update footer state
	 * @param options.populateHistory Add user messages to editor history
	 */
	private renderSessionEntries(
		entries: SessionEntry[],
		options: { updateFooter?: boolean; populateHistory?: boolean } = {},
	): void {
		const items = entries.flatMap((entry): RenderSessionItem[] => {
			if (entry.type === "custom") {
				return [entry];
			}
			return sessionEntryToContextMessages(entry);
		});
		this.renderSessionItems(items, options);
	}

	renderInitialMessages(): void {
		const entries = this.sessionManager.buildContextEntries();
		this.renderSessionEntries(entries, {
			updateFooter: true,
			populateHistory: true,
		});
		this.renderProjectTrustWarningIfNeeded();

		// Show compaction info if session was compacted
		const allEntries = this.sessionManager.getEntries();
		const compactionCount = allEntries.filter((e) => e.type === "compaction").length;
		if (compactionCount > 0) {
			const times = compactionCount === 1 ? "1 time" : `${compactionCount} times`;
			this.showStatus(`Session compacted ${times}`);
		}
	}

	private renderProjectTrustWarningIfNeeded(): void {
		if (this.settingsManager.isProjectTrusted() || !hasTrustRequiringProjectResources(this.sessionManager.getCwd())) {
			return;
		}

		if (this.chatContainer.children.length > 0) {
			this.chatContainer.addChild(new Spacer(1));
		}
		this.chatContainer.addChild(
			new Text(
				theme.fg(
					"warning",
					`This project is not trusted. Project ${CONFIG_DIR_NAME} resources and packages are ignored. Use /trust to save a trust decision, then restart a-coder.`,
				),
				1,
				0,
			),
		);
	}

	async getUserInput(): Promise<string> {
		const queuedInput = this.pendingUserInputs.shift();
		if (queuedInput !== undefined) {
			return queuedInput;
		}

		return new Promise((resolve) => {
			this.onInputCallback = (text: string) => {
				this.onInputCallback = undefined;
				resolve(text);
			};
		});
	}

	private rebuildChatFromMessages(): void {
		this.chatContainer.clear();
		this.renderSessionEntries(this.sessionManager.buildContextEntries());
	}

	// =========================================================================
	// Key handlers
	// =========================================================================

	private handleCtrlC(): void {
		const now = Date.now();
		if (now - this.lastSigintTime < 500) {
			void this.shutdown();
		} else {
			this.clearEditor();
			this.lastSigintTime = now;
		}
	}

	private handleCtrlD(): void {
		// Only called when editor is empty (enforced by CustomEditor)
		void this.shutdown();
	}

	/**
	 * Gracefully shutdown the agent.
	 * Stops the TUI before emitting shutdown events so extension UI cleanup cannot
	 * repaint the final frame while the process is exiting.
	 */
	private isShuttingDown = false;

	private async shutdown(options?: { fromSignal?: boolean }): Promise<void> {
		if (this.isShuttingDown) return;
		this.isShuttingDown = true;
		// Keep signal handlers registered until terminal cleanup has completed.
		// `signal-exit` checks the listener list during the same SIGTERM/SIGHUP
		// dispatch and re-sends the signal if only its own listeners remain.

		if (options?.fromSignal) {
			// Signal-triggered shutdown (SIGTERM/SIGHUP). Emit extension cleanup
			// (session_shutdown) BEFORE touching the terminal. Extension teardown
			// such as removing sockets does not write to the tty, so it must not be
			// skipped if a later terminal-restore write fails on a dead or stalled
			// terminal. If the terminal is gone, the restore writes below emit EIO,
			// which the stdout/stderr error handler turns into emergencyTerminalExit;
			// the render loop is already idle, so this cannot hot-spin (see #4144).
			await this.runtimeHost.dispose();
			this.themeController.disableAutoSync();
			await this.ui.terminal.drainInput(1000);
			this.stop();
			process.exit(0);
		}

		// Interactive quit (Ctrl+D, Ctrl+C, /quit, extension shutdown()). Stop the
		// TUI before emitting shutdown events so extension UI cleanup cannot repaint
		// the final frame while the process is exiting.
		// Drain any in-flight Kitty key release events before stopping.
		// This prevents escape sequences from leaking to the parent shell over slow SSH.
		this.themeController.disableAutoSync();
		await this.ui.terminal.drainInput(1000);
		// The user ended pi, so the terminal must not bring it back. Signal shutdowns above keep the command.
		this.programResume?.clear();

		this.stop();
		await this.runtimeHost.dispose();

		await captureCliSessionEnd(this.session, this.settingsManager).catch(() => undefined);

		const resumeCommand = formatResumeCommand(this.sessionManager);
		if (resumeCommand) {
			// Own line so the command can be selected with a triple-click (#12237).
			process.stdout.write(`${chalk.dim("To resume this session:")}\n${resumeCommand}\n`);
		}

		process.exit(0);
	}

	private emergencyTerminalExit(): never {
		this.isShuttingDown = true;
		this.unregisterSignalHandlers();
		killTrackedDetachedChildren();
		clearAllBackgroundProcesses();
		// The terminal is gone. Do not run normal shutdown because TUI and
		// extension cleanup can write restore sequences and re-trigger EIO.
		process.exit(129);
	}

	/**
	 * Last-resort handler for uncaught exceptions. The TUI puts stdin into raw
	 * mode and hides the cursor; without this handler, an uncaught throw from
	 * anywhere (e.g. an extension's async `ChildProcess.on("exit")` callback)
	 * tears down the process while leaving the terminal in raw mode with no
	 * cursor, requiring `stty sane && reset` to recover.
	 *
	 * Unlike emergencyTerminalExit, the terminal is still alive here, so we
	 * call ui.stop() to restore cooked mode, the cursor, and disable bracketed
	 * paste / Kitty / modifyOtherKeys sequences.
	 */
	private uncaughtCrash(error: Error): never {
		if (this.isShuttingDown) {
			process.exit(1);
		}
		this.isShuttingDown = true;
		try {
			this.unregisterSignalHandlers();
		} catch {}
		try {
			killTrackedDetachedChildren();
			clearAllBackgroundProcesses();
		} catch {}
		try {
			this.ui.stop();
		} catch {}
		console.error("pi exiting due to uncaughtException:");
		console.error(error);
		process.exit(1);
	}

	/**
	 * Check if shutdown was requested and perform shutdown if so.
	 */
	private async checkShutdownRequested(): Promise<void> {
		if (!this.shutdownRequested) return;
		await this.shutdown();
	}

	private registerSignalHandlers(): void {
		this.unregisterSignalHandlers();

		const signals: NodeJS.Signals[] = ["SIGTERM"];
		if (process.platform !== "win32") {
			signals.push("SIGHUP");
		}

		for (const signal of signals) {
			const handler = () => {
				// SIGHUP no longer hard-exits: graceful shutdown emits session_shutdown
				// first, then attempts terminal restore. A genuinely dead terminal
				// surfaces as an EIO on the restore writes, which the stdout/stderr
				// error handler converts into emergencyTerminalExit (see #4144, #5080).
				killTrackedDetachedChildren();
				clearAllBackgroundProcesses();
				void this.shutdown({ fromSignal: true });
			};
			process.prependListener(signal, handler);
			this.signalCleanupHandlers.push(() => process.off(signal, handler));
		}

		const terminalErrorHandler = (error: Error) => {
			if (isDeadTerminalError(error)) {
				this.emergencyTerminalExit();
			}
			throw error;
		};
		process.stdout.on("error", terminalErrorHandler);
		process.stderr.on("error", terminalErrorHandler);
		this.signalCleanupHandlers.push(() => process.stdout.off("error", terminalErrorHandler));
		this.signalCleanupHandlers.push(() => process.stderr.off("error", terminalErrorHandler));

		// Restore the terminal before the process dies on any uncaught throw.
		// Without this, an unhandled exception from extension code (or anywhere
		// in pi) leaves the terminal in raw mode with no cursor.
		const uncaughtExceptionHandler = (error: Error) => this.uncaughtCrash(error);
		process.prependListener("uncaughtException", uncaughtExceptionHandler);
		this.signalCleanupHandlers.push(() => process.off("uncaughtException", uncaughtExceptionHandler));
	}

	private unregisterSignalHandlers(): void {
		for (const cleanup of this.signalCleanupHandlers) {
			cleanup();
		}
		this.signalCleanupHandlers = [];
	}

	private handleCtrlZ(): void {
		if (process.platform === "win32") {
			this.showStatus("Suspend to background is not supported on Windows");
			return;
		}

		// Keep the event loop alive while suspended. Without this, stopping the TUI
		// can leave Node with no ref'ed handles, causing the process to exit on fg
		// before the SIGCONT handler gets a chance to restore the terminal.
		const suspendKeepAlive = setInterval(() => {}, 2 ** 30);

		// Ignore SIGINT while suspended so Ctrl+C in the terminal does not
		// kill the backgrounded process. The handler is removed on resume.
		const ignoreSigint = () => {};
		process.on("SIGINT", ignoreSigint);

		// Set up handler to restore TUI when resumed
		process.once("SIGCONT", () => {
			clearInterval(suspendKeepAlive);
			process.removeListener("SIGINT", ignoreSigint);
			this.ui.start();
			this.programResume?.reportAgain();
			this.ui.requestRender(true);
		});

		try {
			// Stop the TUI (restore terminal to normal mode)
			this.ui.stop();

			// Send SIGTSTP to process group (pid=0 means all processes in group)
			process.kill(0, "SIGTSTP");
		} catch (error) {
			clearInterval(suspendKeepAlive);
			process.removeListener("SIGINT", ignoreSigint);
			throw error;
		}
	}

	private async handleFollowUp(): Promise<void> {
		const text = (this.editor.getExpandedText?.() ?? this.editor.getText()).trim();
		if (!text) return;

		// Queue input during compaction (extension commands execute immediately)
		if (this.session.isCompacting) {
			if (this.isExtensionCommand(text)) {
				this.editor.addToHistory?.(text);
				this.editor.setText("");
				await this.session.prompt(text);
			} else {
				this.queueCompactionMessage(text, "followUp");
			}
			return;
		}

		// Alt+Enter queues a follow-up message (waits until agent finishes)
		// This handles extension commands (execute immediately), prompt template expansion, and queueing
		if (this.session.isStreaming) {
			this.editor.addToHistory?.(text);
			this.editor.setText("");
			await this.session.prompt(text, { streamingBehavior: "followUp" });
			this.updatePendingMessagesDisplay();
			this.ui.requestRender();
		}
		// If not streaming, Alt+Enter acts like regular Enter (trigger onSubmit)
		else if (this.editor.onSubmit) {
			this.editor.setText("");
			this.editor.onSubmit(text);
		}
	}

	private handleDequeue(): void {
		const restored = this.restoreQueuedMessagesToEditor();
		if (restored === 0) {
			this.showStatus("No queued messages to restore");
		} else {
			this.showStatus(`Restored ${restored} queued message${restored > 1 ? "s" : ""} to editor`);
		}
	}

	private updateEditorBorderColor(): void {
		if (this.isBashMode) {
			this.editor.borderColor = theme.getBashModeBorderColor();
		} else {
			const level = this.session.thinkingLevel || "off";
			this.editor.borderColor = theme.getThinkingBorderColor(level);
		}
		this.activeStatusIndicator?.invalidate();
		this.ui.requestRender();
	}

	private cycleThinkingLevel(): void {
		const newLevel = this.session.cycleThinkingLevel();
		if (newLevel === undefined) {
			this.showStatus("Current model does not support thinking");
		} else {
			this.footer.invalidate();
			this.updateEditorBorderColor();
			this.showStatus(`Thinking level: ${newLevel}`);
		}
	}

	/** /thinking [level]: open the thinking selector, or set the level directly. */
	private handleThinkingCommand(searchTerm?: string): void {
		const availableLevels = this.session.getAvailableThinkingLevels();
		if (!searchTerm) {
			this.showThinkingSelector();
			return;
		}

		const normalized = searchTerm.trim().toLowerCase();
		const level = availableLevels.find((candidate) => candidate.toLowerCase() === normalized);
		if (!level) {
			this.showError(`Unknown thinking level "${searchTerm}". Available levels: ${availableLevels.join(", ")}.`);
			return;
		}

		this.selectThinkingLevel(level, false);
	}

	private selectThinkingLevel(level: SessionThinkingLevel, persist: boolean): void {
		try {
			this.session.setThinkingLevel(level, { persist });
			this.footer.invalidate();
			this.updateEditorBorderColor();
			this.showStatus(persist ? `Default thinking level: ${level}` : `Thinking level: ${level}`);
		} catch (error) {
			this.showError(error instanceof Error ? error.message : String(error));
		}
	}

	private showThinkingSelector(): void {
		this.showSelector((done) => {
			const selectLevel = (level: SessionThinkingLevel, persist: boolean) => {
				this.selectThinkingLevel(level, persist);
				done();
			};
			const selector = new ThinkingSelectorComponent(
				this.session.thinkingLevel ?? DEFAULT_THINKING_LEVEL,
				this.session.getAvailableThinkingLevels(),
				(level) => selectLevel(level, false),
				() => {
					done();
					this.ui.requestRender();
				},
				(level) => selectLevel(level, true),
				this.settingsManager.getDefaultThinkingLevel() ?? DEFAULT_THINKING_LEVEL,
			);
			return { component: selector, focus: selector };
		});
	}

	private async cycleModel(direction: "forward" | "backward"): Promise<void> {
		try {
			const result = await this.session.cycleModel(direction);
			if (result === undefined) {
				const msg = this.session.scopedModels.length > 0 ? "Only one model in scope" : "Only one model available";
				this.showStatus(msg);
			} else {
				this.footer.invalidate();
				this.updateEditorBorderColor();
				this.updateWelcomeBannerModel();
				const thinkingStr =
					result.model.reasoning && result.thinkingLevel !== "off" ? ` (thinking: ${result.thinkingLevel})` : "";
				this.showStatus(`Switched to ${result.model.name || result.model.id}${thinkingStr}`);
				void this.maybeWarnAboutAnthropicSubscriptionAuth(result.model);
			}
		} catch (error) {
			this.showError(error instanceof Error ? error.message : String(error));
		}
	}

	/** Keep the startup banner's model line in sync with the live session. */
	private updateWelcomeBannerModel(): void {
		if (!this.welcomeBanner) return;
		this.welcomeBanner.setModelId(this.session.model?.id);
		this.ui.requestRender();
	}

	private toggleToolOutputExpansion(): void {
		this.setToolsExpanded(!this.toolOutputExpanded);
	}

	/**
	 * Expand or collapse the most recent settled tool row (card or group card).
	 * Falls back to the global toggle when no tool row exists yet — that keeps
	 * the startup-help affordance working on a fresh session.
	 */
	private toggleMostRecentToolExpansion(): void {
		for (const container of [this.chatContainer, this.loadedResourcesContainer]) {
			const children = container.children;
			for (let i = children.length - 1; i >= 0; i--) {
				const child = children[i];
				if (child instanceof ToolExecutionComponent || child instanceof GroupedToolCardComponent) {
					child.toggleExpanded();
					this.ui.requestRender();
					return;
				}
			}
		}
		this.toggleToolOutputExpansion();
	}

	private toggleTranscriptOverlay(): void {
		if (this.transcriptOverlayHandle) {
			this.hideTranscriptOverlay();
			return;
		}

		// Build transcript lines from the chat container's rendered output.
		// easy-agent parity: the verbose transcript shows ALL thinking, so the
		// folded historical thinking is temporarily unfolded for the render and
		// restored afterwards.
		const width = this.ui.terminal.columns;
		this.setChatThinkingFolded(false);
		const lines: string[] = [];
		for (const container of [this.loadedResourcesContainer, this.chatContainer]) {
			const rendered = container.render(width);
			lines.push(...rendered);
		}
		this.setChatThinkingFolded(true);

		this.transcriptOverlay = new TranscriptOverlayComponent({
			tui: this.ui,
			lines,
			onClose: () => this.hideTranscriptOverlay(),
		});

		this.transcriptOverlayHandle = this.ui.showOverlay(this.transcriptOverlay, {
			width: "100%",
			row: 0,
			col: 0,
		});
		this.ui.setFocus(this.transcriptOverlay);
		this.ui.requestRender();
	}

	private hideTranscriptOverlay(): void {
		this.transcriptOverlay?.dispose();
		this.transcriptOverlayHandle?.hide();
		this.transcriptOverlayHandle = undefined;
		this.transcriptOverlay = undefined;
		this.ui.setFocus(this.editor);
		this.ui.requestRender();
	}

	private setToolsExpanded(expanded: boolean): void {
		this.toolOutputExpanded = expanded;
		const activeHeader = this.customHeader ?? this.builtInHeader;
		if (isExpandable(activeHeader)) {
			activeHeader.setExpanded(expanded);
		}
		for (const container of [this.loadedResourcesContainer, this.chatContainer]) {
			for (const child of container.children) {
				if (isExpandable(child)) {
					child.setExpanded(expanded);
				}
			}
		}
		this.ui.requestRender();
	}

	private toggleThinkingBlockVisibility(): void {
		this.hideThinkingBlock = !this.hideThinkingBlock;
		this.settingsManager.setHideThinkingBlock(this.hideThinkingBlock);

		// Rebuild chat from session messages
		this.chatContainer.clear();
		this.rebuildChatFromMessages();

		// If streaming, re-add the streaming component with updated visibility and re-render
		if (this.streamingComponent && this.streamingMessage) {
			this.streamingComponent.setHideThinkingBlock(this.hideThinkingBlock);
			this.streamingComponent.updateContent(this.streamingMessage);
			this.chatContainer.addChild(this.streamingComponent);
		}

		this.showStatus(`Thinking blocks: ${this.hideThinkingBlock ? "hidden" : "visible"}`);
	}

	private async openExternalEditor(): Promise<void> {
		const editorCmd = this.settingsManager.getExternalEditorCommand();
		if (!editorCmd) {
			this.showWarning("No editor configured. Set externalEditor in settings.json or $VISUAL/$EDITOR.");
			return;
		}

		const currentText = this.editor.getExpandedText?.() ?? this.editor.getText();
		const tmpFile = path.join(os.tmpdir(), `pi-editor-${Date.now()}.pi.md`);

		try {
			// Write current content to temp file
			fs.writeFileSync(tmpFile, currentText, "utf-8");

			// Stop TUI to release terminal
			this.ui.stop();

			// Split by space to support editor arguments (e.g., "code --wait")
			const [editor, ...editorArgs] = editorCmd.split(" ");

			process.stdout.write(`Launching external editor: ${editorCmd}\nPi will resume when the editor exits.\n`);

			// Do not use spawnSync here. On Windows, synchronous child_process calls can keep
			// Node/libuv's console input read active after ui.stop() pauses stdin, racing
			// vim/nvim for the console input buffer until Ctrl+C cancels the pending read.
			const status = await new Promise<number | null>((resolve) => {
				const child = spawn(editor, [...editorArgs, tmpFile], {
					stdio: "inherit",
					shell: process.platform === "win32",
				});
				child.on("error", () => resolve(null));
				child.on("close", (code) => resolve(code));
			});

			// On successful exit (status 0), replace editor content
			if (status === 0) {
				const newContent = fs.readFileSync(tmpFile, "utf-8").replace(/\n$/, "");
				this.editor.setText(newContent);
			}
			// On non-zero exit, keep original text (no action needed)
		} finally {
			// Clean up temp file
			try {
				fs.unlinkSync(tmpFile);
			} catch {
				// Ignore cleanup errors
			}

			// Restart TUI
			this.ui.start();
			// Force full re-render since external editor uses alternate screen
			this.ui.requestRender(true);
		}
	}

	// =========================================================================
	// UI helpers
	// =========================================================================

	clearEditor(): void {
		this.editor.setText("");
		this.ui.requestRender();
	}

	showError(errorMessage: string): void {
		this.notices.add("error", errorMessage);
		this.ui.requestRender();
	}

	showWarning(warningMessage: string): void {
		this.notices.add("warning", warningMessage);
		this.ui.requestRender();
	}

	/**
	 * Auto-update on startup: if a newer release is available and we're not
	 * mid-response or mid-compaction, tear down the TUI, run the one-shot
	 * installer, and re-exec the CLI. Guarded by a per-tag cooldown (see
	 * {@link shouldAttemptAutoUpdate}) so a failed/partial update doesn't yank
	 * the TUI on every startup.
	 */
	private async maybeAutoSelfUpdate(release: LatestPiRelease): Promise<void> {
		// Don't interrupt an active response or compaction; defer to the next startup.
		if (this.streamingComponent || this.session.isCompacting) {
			this.showNewVersionNotification(release);
			return;
		}
		if (!shouldAttemptAutoUpdate(release.version)) {
			this.showNewVersionNotification(release);
			return;
		}
		await this.performAutoSelfUpdate(release.version);
	}

	private async performAutoSelfUpdate(version: string): Promise<void> {
		recordAutoUpdateAttempt(version);
		// Tear down the TUI so the installer's output renders cleanly in a cooked
		// terminal and the relaunched child starts from a clean terminal state.
		this.isShuttingDown = true;
		try {
			this.unregisterSignalHandlers();
		} catch {}
		try {
			this.themeController.disableAutoSync();
		} catch {}
		try {
			await this.ui.terminal.drainInput(1000);
		} catch {}
		try {
			this.stop();
		} catch {}
		try {
			await this.runtimeHost.dispose();
		} catch {}

		process.stdout.write(`\n${chalk.cyan(`Updating ${APP_NAME} to v${version}…`)}\n`);
		// Handoff marker: written before the installer so the relaunched CLI (or
		// the next manual start after a failed install) can report what happened.
		writeUpdateHandoff(version);
		const result = await runInstallerSelfUpdate(version);
		if (!result.ok) {
			process.stderr.write(`${chalk.red(`\nAuto-update failed${result.error ? `: ${result.error}` : ""}.`)}\n`);
			process.stderr.write(`${chalk.dim(`Run \`${APP_NAME} update\` manually.`)}\n`);
			process.exit(1);
		}
		process.stdout.write(`${chalk.green(`\nUpdated to v${version}. Restarting…`)}\n`);
		relaunchSelf();
	}

	/**
	 * Report the outcome of a previous self-update handoff. Matching tag: the
	 * update landed — confirm it. Mismatch: the installer ran but the relaunch
	 * is still on the old version — surface the failure with a retry hint.
	 */
	private showUpdateHandoffNote(handoff: UpdateHandoff): void {
		const currentTag = this.version.startsWith("v") ? this.version : `v${this.version}`;
		if (handoff.tag === currentTag) {
			this.chatContainer.addChild(new Text(theme.fg("success", `${APP_NAME} updated to ${handoff.tag}.`), 1, 0));
		} else {
			const retry = theme.fg("accent", `${APP_NAME} update`);
			this.chatContainer.addChild(
				new Text(
					`${theme.fg("warning", `An update to ${handoff.tag} did not complete.`)} ${theme.fg("muted", `This session is running ${currentTag}. Run `)}${retry}`,
					1,
					0,
				),
			);
		}
		this.ui.requestRender();
	}

	showNewVersionNotification(release: LatestPiRelease): void {
		const action = theme.fg("accent", `${APP_NAME} update`);
		const updateInstruction = theme.fg("muted", `New version ${release.version} is available. Run `) + action;
		const changelogUrl = "https://a-coder-cli.dev/changelog";
		const changelogLink = getCapabilities().hyperlinks
			? hyperlink(theme.fg("accent", changelogUrl), changelogUrl)
			: theme.fg("accent", changelogUrl);
		const changelogLine = theme.fg("muted", "Changelog: ") + changelogLink;
		const note = release.note?.trim();

		this.chatContainer.addChild(new Spacer(1));
		this.chatContainer.addChild(new DynamicBorder((text) => theme.fg("warning", text)));
		this.chatContainer.addChild(
			new Text(`${theme.bold(theme.fg("warning", "Update Available"))}\n${updateInstruction}`, 1, 0),
		);
		if (note) {
			this.chatContainer.addChild(new Spacer(1));
			this.chatContainer.addChild(
				new Markdown(note, 1, 0, this.getMarkdownThemeWithSettings(), {
					color: (text) => theme.fg("muted", text),
				}),
			);
			this.chatContainer.addChild(new Spacer(1));
		}
		this.chatContainer.addChild(new Text(changelogLine, 1, 0));
		this.chatContainer.addChild(new DynamicBorder((text) => theme.fg("warning", text)));
		this.ui.requestRender();
	}

	showPackageUpdateNotification(packages: string[]): void {
		const action = theme.fg("accent", `${APP_NAME} update --extensions`);
		const updateInstruction = theme.fg("muted", "Package updates are available. Run ") + action;
		const packageLines = packages.map((pkg) => `- ${pkg}`).join("\n");

		this.chatContainer.addChild(new Spacer(1));
		this.chatContainer.addChild(new DynamicBorder((text) => theme.fg("warning", text)));
		this.chatContainer.addChild(
			new Text(
				`${theme.bold(theme.fg("warning", "Package Updates Available"))}\n${updateInstruction}\n${theme.fg("muted", "Packages:")}\n${packageLines}`,
				1,
				0,
			),
		);
		this.chatContainer.addChild(new DynamicBorder((text) => theme.fg("warning", text)));
		this.ui.requestRender();
	}

	/**
	 * Get all queued messages (read-only).
	 * Combines session queue and compaction queue.
	 */
	private getAllQueuedMessages(): { steering: string[]; followUp: string[] } {
		return {
			steering: [
				...this.session.getSteeringMessages(),
				...this.compactionQueuedMessages.filter((msg) => msg.mode === "steer").map((msg) => msg.text),
			],
			followUp: [
				...this.session.getFollowUpMessages(),
				...this.compactionQueuedMessages.filter((msg) => msg.mode === "followUp").map((msg) => msg.text),
			],
		};
	}

	/**
	 * Clear all queued messages and return their contents.
	 * Clears both session queue and compaction queue.
	 */
	private clearAllQueues(): { steering: string[]; followUp: string[] } {
		const { steering, followUp } = this.session.clearQueue();
		const compactionSteering = this.compactionQueuedMessages
			.filter((msg) => msg.mode === "steer")
			.map((msg) => msg.text);
		const compactionFollowUp = this.compactionQueuedMessages
			.filter((msg) => msg.mode === "followUp")
			.map((msg) => msg.text);
		this.compactionQueuedMessages = [];
		return {
			steering: [...steering, ...compactionSteering],
			followUp: [...followUp, ...compactionFollowUp],
		};
	}

	private updatePendingMessagesDisplay(): void {
		this.pendingMessagesContainer.clear();
		const { steering: steeringMessages, followUp: followUpMessages } = this.getAllQueuedMessages();
		if (steeringMessages.length > 0 || followUpMessages.length > 0) {
			this.pendingMessagesContainer.addChild(new Spacer(1));
			for (const message of steeringMessages) {
				const text = theme.fg("dim", `Steering: ${message}`);
				this.pendingMessagesContainer.addChild(new TruncatedText(text, 1, 0));
			}
			for (const message of followUpMessages) {
				const text = theme.fg("dim", `Follow-up: ${message}`);
				this.pendingMessagesContainer.addChild(new TruncatedText(text, 1, 0));
			}
			const dequeueHint = this.getAppKeyDisplay("app.message.dequeue");
			const hintText = theme.fg("dim", `↳ ${dequeueHint} to edit all queued messages`);
			this.pendingMessagesContainer.addChild(new TruncatedText(hintText, 1, 0));
		}
	}

	private restoreQueuedMessagesToEditor(options?: { abort?: boolean; currentText?: string }): number {
		const { steering, followUp } = this.clearAllQueues();
		const allQueued = [...steering, ...followUp];
		if (allQueued.length === 0) {
			this.updatePendingMessagesDisplay();
			if (options?.abort) {
				this.agent.abort();
			}
			return 0;
		}
		const queuedText = allQueued.join("\n\n");
		const currentText = options?.currentText ?? this.editor.getText();
		const combinedText = [queuedText, currentText].filter((t) => t.trim()).join("\n\n");
		this.editor.setText(combinedText);
		this.updatePendingMessagesDisplay();
		if (options?.abort) {
			this.agent.abort();
		}
		return allQueued.length;
	}

	private queueCompactionMessage(text: string, mode: "steer" | "followUp"): void {
		this.compactionQueuedMessages.push({ text, mode });
		this.editor.addToHistory?.(text);
		this.editor.setText("");
		this.updatePendingMessagesDisplay();
		this.showStatus("Queued message for after compaction");
	}

	private getCommandHelpItems(): CommandHelpItem[] {
		const items: CommandHelpItem[] = [];
		const seen = new Set<string>();
		const add = (item: CommandHelpItem): void => {
			if (seen.has(item.name)) return;
			seen.add(item.name);
			items.push(item);
		};

		for (const command of BUILTIN_SLASH_COMMANDS) {
			add({ name: command.name, description: command.description, source: "builtin" });
		}
		for (const template of this.session.promptTemplates) {
			add({
				name: template.name,
				description: template.description,
				argumentHint: template.argumentHint,
				source: "prompt",
			});
		}

		const builtinNames = new Set(BUILTIN_SLASH_COMMANDS.map((command) => command.name));
		for (const command of this.session.extensionRunner.getRegisteredCommands()) {
			// An extension command that loses a built-in name collision is only
			// reachable through its invocation name, and is omitted entirely when
			// it has no alias.
			if (builtinNames.has(command.name) && command.invocationName === command.name) continue;
			add({
				name: command.invocationName,
				description: command.description,
				source: "extension",
			});
		}

		if (this.settingsManager.getEnableSkillCommands()) {
			for (const skill of this.session.resourceLoader.getSkills().skills) {
				add({ name: `skill:${skill.name}`, description: skill.description, source: "skill" });
			}
		}

		return items;
	}

	private getKnownSlashCommandNames(): Set<string> {
		const names = new Set<string>();
		// Registry names, aliases and hidden easter eggs all count as known so a
		// typo suggestion never offers an unhandled spelling.
		for (const command of SLASH_COMMANDS) {
			names.add(command.name);
			for (const alias of command.aliases ?? []) names.add(alias);
		}
		for (const template of this.session.promptTemplates) names.add(template.name);
		for (const command of this.session.extensionRunner.getRegisteredCommands()) {
			names.add(command.name);
			names.add(command.invocationName);
		}
		if (this.settingsManager.getEnableSkillCommands()) {
			for (const skill of this.session.resourceLoader.getSkills().skills) {
				names.add(`skill:${skill.name}`);
			}
		}
		return names;
	}

	private showCommandHelp(query = ""): void {
		const commands = this.getCommandHelpItems();
		if (commands.length === 0) {
			this.showStatus("No commands are available.");
			return;
		}
		this.showSelector((done) => {
			const component = new CommandHelpComponent(
				commands,
				(name) => {
					done();
					this.defaultEditor.setText(`/${name}`);
					this.ui.setFocus(this.defaultEditor);
					this.ui.requestRender();
				},
				() => {
					done();
					this.ui.requestRender();
				},
				query,
			);
			return { component, focus: component };
		});
	}

	private isExtensionCommand(text: string): boolean {
		if (!text.startsWith("/")) return false;

		const extensionRunner = this.session.extensionRunner;

		const spaceIndex = text.indexOf(" ");
		const commandName = spaceIndex === -1 ? text.slice(1) : text.slice(1, spaceIndex);
		return !!extensionRunner.getCommand(commandName);
	}

	private async flushCompactionQueue(options?: { willRetry?: boolean }): Promise<void> {
		if (this.compactionQueuedMessages.length === 0) {
			return;
		}

		const queuedMessages = [...this.compactionQueuedMessages];
		this.compactionQueuedMessages = [];
		this.updatePendingMessagesDisplay();

		const restoreQueue = (error: unknown) => {
			this.session.clearQueue();
			this.compactionQueuedMessages = queuedMessages;
			this.updatePendingMessagesDisplay();
			this.showError(
				`Failed to send queued message${queuedMessages.length > 1 ? "s" : ""}: ${
					error instanceof Error ? error.message : String(error)
				}`,
			);
		};

		try {
			if (options?.willRetry) {
				// When retry is pending, queue messages for the retry turn
				for (const message of queuedMessages) {
					if (this.isExtensionCommand(message.text)) {
						await this.session.prompt(message.text);
					} else if (message.mode === "followUp") {
						await this.session.followUp(message.text);
					} else {
						await this.session.steer(message.text);
					}
				}
				this.updatePendingMessagesDisplay();
				return;
			}

			// Find first non-extension-command message to use as prompt
			const firstPromptIndex = queuedMessages.findIndex((message) => !this.isExtensionCommand(message.text));
			if (firstPromptIndex === -1) {
				// All extension commands - execute them all
				for (const message of queuedMessages) {
					await this.session.prompt(message.text);
				}
				return;
			}

			// Execute any extension commands before the first prompt
			const preCommands = queuedMessages.slice(0, firstPromptIndex);
			const firstPrompt = queuedMessages[firstPromptIndex];
			const rest = queuedMessages.slice(firstPromptIndex + 1);

			for (const message of preCommands) {
				await this.session.prompt(message.text);
			}

			// Send first prompt (starts streaming)
			const promptPromise = this.session.prompt(firstPrompt.text).catch((error) => {
				restoreQueue(error);
			});

			// Queue remaining messages
			for (const message of rest) {
				if (this.isExtensionCommand(message.text)) {
					await this.session.prompt(message.text);
				} else if (message.mode === "followUp") {
					await this.session.followUp(message.text);
				} else {
					await this.session.steer(message.text);
				}
			}
			this.updatePendingMessagesDisplay();
			void promptPromise;
		} catch (error) {
			restoreQueue(error);
		}
	}

	/** Move pending bash components from pending area to chat */
	private flushPendingBashComponents(): void {
		for (const component of this.pendingBashComponents) {
			this.pendingMessagesContainer.removeChild(component);
			this.chatContainer.addChild(component);
		}
		this.pendingBashComponents = [];
	}

	// =========================================================================
	// Selectors
	// =========================================================================

	/**
	 * Shows a selector component in place of the editor.
	 * @param create Factory that receives a `done` callback and returns the component and focus target
	 */
	private showSelector(create: (done: () => void) => { component: Component; focus: Component }): void {
		const done = () => {
			this.editorContainer.clear();
			this.editorContainer.addChild(this.editor);
			this.ui.setFocus(this.editor);
		};
		const { component, focus } = create(done);
		this.editorContainer.clear();
		this.editorContainer.addChild(component);
		this.ui.setFocus(focus);
		this.ui.requestRender();
	}

	private showTodosPanel(): void {
		const todos = readTodosFromBranch(this.sessionManager.getBranch() as Array<{ type: string; message?: unknown }>);
		this.showSelector((done) => {
			const component = new TodoListComponent(todos, done);
			return { component, focus: component };
		});
	}

	/** Ctrl+R: filter this session's prompts and put the choice back in the editor. */
	private showHistorySearch(): void {
		const history = this.defaultEditor.getHistory();
		if (history.length === 0) {
			this.showStatus("No prompt history yet.");
			return;
		}
		this.showSelector((done) => {
			const component = new HistorySearchComponent(
				history,
				(text) => {
					done();
					this.defaultEditor.setText(text);
					this.ui.setFocus(this.defaultEditor);
					this.ui.requestRender();
				},
				() => {
					done();
					this.ui.requestRender();
				},
			);
			return { component, focus: component };
		});
	}

	private async showTasksPanel(): Promise<void> {
		const taskListId = getTaskListId(this.sessionManager.getSessionId());
		const { live, archived } = await listTasksWithArchive(taskListId);
		this.showSelector((done) => {
			const component = new TaskListComponent(live, archived.length, done);
			return { component, focus: component };
		});
	}

	/** `/theme` — preview themes live; Enter persists, Esc restores the previous theme. */
	private showThemeSelector(): void {
		const original = this.themeController.getThemeSelection();
		const themes = getAvailableThemesWithPaths();
		this.showSelector((done) => {
			const component = new ThemeGalleryComponent({
				themes,
				current: original,
				onPreview: (name) => this.themeController.preview(name),
				onConfirm: (name) => {
					done();
					const result = this.themeController.setThemeName(name, true);
					if (result.success) {
						this.settingsManager.setTheme(name);
						this.showStatus(`Theme: ${name}`);
					}
				},
				onCancel: () => {
					done();
					if (original) this.themeController.preview(original);
				},
			});
			return { component, focus: component };
		});
	}

	private showSettingsSelector(): void {
		this.showSelector((done) => {
			let selector: SettingsSelectorComponent | undefined;
			const defaultProvider = this.settingsManager.getDefaultProvider();
			const defaultModelId = this.settingsManager.getDefaultModel();
			const defaultModel = defaultProvider && defaultModelId ? `${defaultProvider}/${defaultModelId}` : "not set";
			selector = new SettingsSelectorComponent(
				{
					autoCompact: this.session.autoCompactionEnabled,
					compactionAutoContinue: this.session.compactionAutoContinue,
					compactionKeepRecentTokens: this.settingsManager.getCompactionKeepRecentTokens(this.session.model),
					defaultModel,
					currentModel: this.session.model,
					availableDefaultModels: this.session.modelRegistry.getAvailable(),
					showImages: this.settingsManager.getShowImages(),
					imageWidthCells: this.settingsManager.getImageWidthCells(),
					autoResizeImages: this.settingsManager.getImageAutoResize(),
					blockImages: this.settingsManager.getBlockImages(),
					enableSkillCommands: this.settingsManager.getEnableSkillCommands(),
					computerUse: this.settingsManager.getComputerUseEnabled(),
					diffusionVisuals: this.settingsManager.getDiffusionVisuals(),
					steeringMode: this.session.steeringMode,
					followUpMode: this.session.followUpMode,
					transport: this.settingsManager.getTransport(),
					httpIdleTimeoutMs: this.settingsManager.getHttpIdleTimeoutMs(),
					cacheWarmingMode: this.settingsManager.getCacheWarmingMode(),
					thinkingLevel: this.settingsManager.getDefaultThinkingLevel() ?? DEFAULT_THINKING_LEVEL,
					availableThinkingLevels: this.session.getAvailableThinkingLevels(),
					modelThinkingLevels: this.settingsManager.getAllModelThinkingLevels(),
					currentTheme:
						this.themeController.getThemeSelection() ?? this.settingsManager.getThemeSetting() ?? "dark",
					terminalTheme: this.themeController.getTerminalTheme(),
					availableThemes: getAvailableThemes(),
					hideThinkingBlock: this.hideThinkingBlock,
					mermaidRenderingMode: this.settingsManager.getMermaidRenderingMode(),
					collapseChangelog: this.settingsManager.getCollapseChangelog(),
					enableInstallTelemetry: this.settingsManager.getEnableInstallTelemetry(),
					doubleEscapeAction: this.settingsManager.getDoubleEscapeAction(),
					treeFilterMode: this.settingsManager.getTreeFilterMode(),
					showHardwareCursor: this.settingsManager.getShowHardwareCursor(),
					showCacheMissNotices: this.settingsManager.getShowCacheMissNotices(),
					defaultProjectTrust: this.settingsManager.getDefaultProjectTrust(),
					editorPaddingX: this.settingsManager.getEditorPaddingX(),
					outputPad: this.settingsManager.getOutputPad(),
					autocompleteMaxVisible: this.settingsManager.getAutocompleteMaxVisible(),
					quietStartup: this.settingsManager.getQuietStartup(),
					clearOnShrink: this.settingsManager.getClearOnShrink(),
					showTerminalProgress: this.settingsManager.getShowTerminalProgress(),
					turnCompleteBell: this.settingsManager.getTurnCompleteBell(),
					reducedMotion: this.settingsManager.getReducedMotion(),
					tuiMode: this.ui.mode,
					fullscreenExitOutput: this.settingsManager.getFullscreenExitOutput(),
					fullscreenScrollbar: this.settingsManager.getFullscreenScrollbar(),
					fullscreenCopyOnSelect: this.settingsManager.getFullscreenCopyOnSelect(),
					fullscreenWheelScrollLines: this.settingsManager.getFullscreenWheelScrollLines(),
					warnings: this.settingsManager.getWarnings(),
				},
				{
					onAutoCompactChange: (enabled) => {
						this.session.setAutoCompactionEnabled(enabled);
						this.footer.setAutoCompactEnabled(enabled);
					},
					onCompactionAutoContinueChange: (enabled) => {
						this.session.setCompactionAutoContinue(enabled);
					},
					onCompactionKeepRecentTokensChange: (tokens) => {
						this.settingsManager.setCompactionKeepRecentTokens(tokens);
					},
					onShowImagesChange: (enabled) => {
						this.settingsManager.setShowImages(enabled);
						for (const child of this.chatContainer.children) {
							if (child instanceof ToolExecutionComponent) {
								child.setShowImages(enabled);
							}
						}
					},
					onImageWidthCellsChange: (width) => {
						this.settingsManager.setImageWidthCells(width);
						for (const child of this.chatContainer.children) {
							if (child instanceof ToolExecutionComponent) {
								child.setImageWidthCells(width);
							}
						}
					},
					onAutoResizeImagesChange: (enabled) => {
						this.settingsManager.setImageAutoResize(enabled);
					},
					onBlockImagesChange: (blocked) => {
						this.settingsManager.setBlockImages(blocked);
					},
					onEnableSkillCommandsChange: (enabled) => {
						this.settingsManager.setEnableSkillCommands(enabled);
						this.setupAutocompleteProvider();
					},
					onComputerUseChange: (enabled) => {
						// Persisted here; takes effect when a session (re)builds its tool
						// runtime (new session or /reload).
						this.settingsManager.setComputerUseEnabled(enabled);
					},
					onDiffusionVisualsChange: (enabled) => {
						this.session.setDiffusionVisualsEnabled(enabled);
					},
					onSteeringModeChange: (mode) => {
						this.session.setSteeringMode(mode);
					},
					onFollowUpModeChange: (mode) => {
						this.session.setFollowUpMode(mode);
					},
					onTransportChange: (transport) => {
						this.settingsManager.setTransport(transport);
						this.session.agent.transport = transport;
					},
					onHttpIdleTimeoutMsChange: (timeoutMs) => {
						this.settingsManager.setHttpIdleTimeoutMs(timeoutMs);
						configureHttpDispatcher(timeoutMs);
						this.showStatus(`HTTP idle timeout: ${formatHttpIdleTimeoutMs(timeoutMs)}`);
					},
					onCacheWarmingModeChange: (mode) => {
						this.settingsManager.setCacheWarmingMode(mode);
						this.showStatus(`Cache warming: ${mode}`);
					},
					onModelThinkingLevelChange: (provider, modelId, level) => {
						this.settingsManager.setModelThinkingLevel(provider, modelId, level);
						// If the override is for the current model, apply it to the session too
						const current = this.session.model;
						if (current && current.provider === provider && current.id === modelId) {
							this.session.setThinkingLevel(level);
							this.footer.invalidate();
							this.updateEditorBorderColor();
						}
					},
					onModelThinkingLevelRemove: (provider, modelId) => {
						this.settingsManager.removeModelThinkingLevel(provider, modelId);
						// If the override was for the current model, revert to global default
						const current = this.session.model;
						if (current && current.provider === provider && current.id === modelId) {
							const globalDefault = this.settingsManager.getDefaultThinkingLevel() ?? DEFAULT_THINKING_LEVEL;
							this.session.setThinkingLevel(globalDefault);
							this.footer.invalidate();
							this.updateEditorBorderColor();
						}
					},
					onThemeChange: (themeSetting) => {
						this.settingsManager.setTheme(themeSetting);
						this.themeController.setThemeSetting(themeSetting);
					},
					onThemePreview: (themeName) => this.themeController.preview(themeName),
					onHideThinkingBlockChange: (hidden) => {
						this.hideThinkingBlock = hidden;
						this.settingsManager.setHideThinkingBlock(hidden);

						this.chatContainer.clear();
						this.rebuildChatFromMessages();
					},
					onMermaidRenderingModeChange: (mode) => {
						this.settingsManager.setMermaidRenderingMode(mode);
						this.chatContainer.invalidate();
						this.ui.requestRender();
					},
					onShowCacheMissNoticesChange: (shown) => {
						this.settingsManager.setShowCacheMissNotices(shown);
						this.rebuildChatFromMessages();
					},
					onCollapseChangelogChange: (collapsed) => {
						this.settingsManager.setCollapseChangelog(collapsed);
					},
					onEnableInstallTelemetryChange: (enabled) => {
						this.settingsManager.setEnableInstallTelemetry(enabled);
					},
					onQuietStartupChange: (quiet) => {
						this.settingsManager.setQuietStartup(quiet);
					},
					onDefaultProjectTrustChange: (defaultProjectTrust) => {
						this.settingsManager.setDefaultProjectTrust(defaultProjectTrust);
					},
					onDoubleEscapeActionChange: (action) => {
						this.settingsManager.setDoubleEscapeAction(action);
					},
					onTreeFilterModeChange: (mode) => {
						this.settingsManager.setTreeFilterMode(mode);
					},
					onShowHardwareCursorChange: (enabled) => {
						this.settingsManager.setShowHardwareCursor(enabled);
						this.ui.setShowHardwareCursor(enabled);
					},
					onEditorPaddingXChange: (padding) => {
						this.settingsManager.setEditorPaddingX(padding);
						this.defaultEditor.setPaddingX(padding);
						if (this.editor !== this.defaultEditor && this.editor.setPaddingX !== undefined) {
							this.editor.setPaddingX(padding);
						}
					},
					onOutputPadChange: (padding) => {
						this.settingsManager.setOutputPad(padding);
						this.outputPad = padding;
						if (this.streamingComponent || this.session.isStreaming) {
							for (const child of this.chatContainer.children) {
								if (
									(child instanceof AssistantMessageComponent ||
										child instanceof CustomMessageComponent ||
										child instanceof UserMessageComponent) &&
									typeof (child as AssistantMessageComponent).setOutputPad === "function"
								) {
									(child as AssistantMessageComponent).setOutputPad(padding);
								}
							}
							if (this.streamingComponent) {
								this.streamingComponent.setOutputPad(padding);
							}
							this.ui.requestRender();
							return;
						}
						this.rebuildChatFromMessages();
					},
					onAutocompleteMaxVisibleChange: (maxVisible) => {
						this.settingsManager.setAutocompleteMaxVisible(maxVisible);
						this.defaultEditor.setAutocompleteMaxVisible(maxVisible);
						if (this.editor !== this.defaultEditor && this.editor.setAutocompleteMaxVisible !== undefined) {
							this.editor.setAutocompleteMaxVisible(maxVisible);
						}
					},
					onClearOnShrinkChange: (enabled) => {
						this.settingsManager.setClearOnShrink(enabled);
						this.ui.setClearOnShrink(enabled);
						if (!enabled && !this.activeStatusIndicator) {
							this.statusContainer.clear();
						}
					},
					onReducedMotionChange: (enabled) => {
						this.settingsManager.setReducedMotion(enabled);
						setReducedMotion(enabled);
					},
					onShowTerminalProgressChange: (enabled) => {
						this.settingsManager.setShowTerminalProgress(enabled);
					},
					onTurnCompleteBellChange: (enabled) => {
						this.settingsManager.setTurnCompleteBell(enabled);
					},
					onTuiModeChange: (mode) => {
						if (!this.switchTuiMode(mode)) {
							selector?.getSettingsList().updateValue("tui-mode", this.ui.mode);
							this.showStatus("Close active overlays before changing TUI mode");
							return;
						}
						this.settingsManager.setTuiMode(mode);
						if (!this.activeStatusIndicator) this.statusContainer.clear();
						this.showStatus(`TUI mode: ${mode}`);
					},
					onFullscreenExitOutputChange: (output) => {
						this.settingsManager.setFullscreenExitOutput(output);
					},
					onFullscreenScrollbarChange: (mode) => {
						this.settingsManager.setFullscreenScrollbar(mode);
						this.applyFullscreenScrollbarSetting();
					},
					onFullscreenCopyOnSelectChange: (enabled) => {
						this.settingsManager.setFullscreenCopyOnSelect(enabled);
						if (this.renderer instanceof TuiAltScreen) this.renderer.setCopyOnSelect(enabled);
					},
					onFullscreenWheelScrollLinesChange: (lines) => {
						this.settingsManager.setFullscreenWheelScrollLines(lines);
						if (this.renderer instanceof TuiAltScreen) this.renderer.setWheelScrollLines(lines);
					},
					onWarningsChange: (warnings) => {
						this.settingsManager.setWarnings(warnings);
					},
					onCancel: () => {
						done();
						this.ui.requestRender();
					},
				},
			);
			return { component: selector, focus: selector.getSettingsList() };
		});
	}

	private async handleModelCommand(searchTerm?: string): Promise<void> {
		if (!searchTerm) {
			this.showModelSelector();
			return;
		}

		const model = await this.findExactModelMatch(searchTerm);
		if (model) {
			try {
				await this.session.setModel(model);
				this.footer.invalidate();
				this.updateEditorBorderColor();
				this.updateWelcomeBannerModel();
				this.showStatus(`Model: ${model.id}`);
				void this.maybeWarnAboutAnthropicSubscriptionAuth(model);
				this.checkDaxnutsEasterEgg(model);
			} catch (error) {
				this.showError(error instanceof Error ? error.message : String(error));
			}
			return;
		}

		this.showModelSelector(searchTerm);
	}

	private async findExactModelMatch(searchTerm: string): Promise<Model<any> | undefined> {
		const models = await this.getModelCandidates();
		return findExactModelReferenceMatch(searchTerm, models);
	}

	private async getModelCandidates(): Promise<Model<any>[]> {
		if (this.session.scopedModels.length > 0) {
			return this.session.scopedModels.map((scoped) => scoped.model);
		}

		this.session.modelRegistry.refresh();
		try {
			await this.session.modelRegistry.refreshDynamicModels();
			return this.session.modelRegistry.getAvailable();
		} catch {
			return [];
		}
	}

	/** Update the footer's available provider count from current model candidates */
	private async updateAvailableProviderCount(): Promise<void> {
		const models = await this.getModelCandidates();
		const uniqueProviders = new Set(models.map((m) => m.provider));
		this.footerDataProvider.setAvailableProviderCount(uniqueProviders.size);
	}

	private async maybeWarnAboutAnthropicSubscriptionAuth(
		model: Model<any> | undefined = this.session.model,
	): Promise<void> {
		if (this.settingsManager.getWarnings().anthropicExtraUsage === false) {
			return;
		}
		if (this.anthropicSubscriptionWarningShown) {
			return;
		}
		if (!model || model.provider !== "anthropic") {
			return;
		}

		const storedCredential = this.session.modelRegistry.authStorage.get("anthropic");
		if (storedCredential?.type === "oauth") {
			this.anthropicSubscriptionWarningShown = true;
			this.showWarning(ANTHROPIC_SUBSCRIPTION_AUTH_WARNING);
			return;
		}

		try {
			const apiKey = await this.session.modelRegistry.getApiKeyForProvider(model.provider);
			if (!isAnthropicSubscriptionAuthKey(apiKey)) {
				return;
			}
			this.anthropicSubscriptionWarningShown = true;
			this.showWarning(ANTHROPIC_SUBSCRIPTION_AUTH_WARNING);
		} catch {
			// Ignore auth lookup failures for warning-only checks.
		}
	}

	private maybeSaveImplicitProjectTrustAfterReload(): boolean {
		const cwd = this.sessionManager.getCwd();
		if (this.autoTrustOnReloadCwd !== cwd) {
			return false;
		}
		if (!this.settingsManager.isProjectTrusted() || !hasTrustRequiringProjectResources(cwd)) {
			return false;
		}

		const trustStore = new ProjectTrustStore(this.runtimeHost.services.agentDir);
		try {
			if (trustStore.get(cwd) !== null) {
				this.autoTrustOnReloadCwd = undefined;
				return false;
			}
			trustStore.set(cwd, true);
			this.autoTrustOnReloadCwd = undefined;
			return true;
		} catch (error) {
			this.showWarning(
				`Could not save project trust after reload: ${error instanceof Error ? error.message : String(error)}`,
			);
			return false;
		}
	}

	private showTrustSelector(): void {
		const cwd = this.sessionManager.getCwd();
		const trustStore = new ProjectTrustStore(this.runtimeHost.services.agentDir);
		const savedDecision = trustStore.getEntry(cwd);
		this.showSelector((done) => {
			const selector = new TrustSelectorComponent({
				cwd,
				savedDecision,
				projectTrusted: this.settingsManager.isProjectTrusted(),
				onSelect: (selection) => {
					trustStore.setMany(selection.updates);
					done();
					this.showStatus(
						`Saved trust decision: ${selection.trusted ? "trusted" : "untrusted"}. Restart a-coder for this to take effect.`,
					);
				},
				onCancel: () => {
					done();
					this.ui.requestRender();
				},
			});
			return { component: selector, focus: selector };
		});
	}

	private showModelSelector(initialSearchInput?: string): void {
		this.showSelector((done) => {
			const selector = new ModelSelectorComponent(
				this.ui,
				this.session.model,
				this.settingsManager,
				this.session.modelRegistry,
				async (model) => {
					try {
						await this.session.setModel(model);
						this.footer.invalidate();
						this.updateEditorBorderColor();
						this.updateWelcomeBannerModel();
						done();
						this.showStatus(`Model: ${model.id}`);
						void this.maybeWarnAboutAnthropicSubscriptionAuth(model);
						this.checkDaxnutsEasterEgg(model);
					} catch (error) {
						done();
						this.showError(error instanceof Error ? error.message : String(error));
					}
				},
				() => {
					done();
					this.ui.requestRender();
				},
				initialSearchInput,
			);
			return { component: selector, focus: selector };
		});
	}

	private showPermissionModeSelector(): void {
		this.showSelector((done) => {
			const selector = new PermissionModeSelectorComponent(
				this.session.permissionMode,
				(mode) => {
					this.session.setPermissionMode(mode);
					done();
					this.showStatus(`Permission mode: ${mode}`);
				},
				() => {
					done();
					this.ui.requestRender();
				},
			);
			return { component: selector, focus: selector };
		});
	}

	/** Build the memory-file list for the /memory picker. */
	private getMemoryFileEntries(): MemoryFileEntry[] {
		const entries: MemoryFileEntry[] = [
			{
				key: "global",
				label: "Global memory",
				path: getMemoryPath(),
				isNew: !fs.existsSync(getMemoryPath()),
			},
		];
		const sessionDir = this.sessionManager.getSessionDir();
		if (sessionDir) {
			const workspacePath = getWorkspaceMemoryPath(sessionDir);
			entries.push({
				key: "workspace",
				label: "Project memory",
				path: workspacePath,
				isNew: !fs.existsSync(workspacePath),
			});
			const sessionId = this.sessionManager.getSessionId();
			if (sessionId) {
				const sessionPath = getSessionMemoryPath(sessionDir, sessionId);
				entries.push({
					key: "session",
					label: "Session memory",
					path: sessionPath,
					isNew: !fs.existsSync(sessionPath),
				});
			}
		}
		return entries;
	}

	private async showMemoryPicker(): Promise<void> {
		const entries = this.getMemoryFileEntries();
		if (entries.length === 0) {
			this.showWarning("No memory locations available (start a session to get project and session memory).");
			return;
		}
		this.showSelector((done) => {
			const selector = new MemoryPickerComponent(
				buildMemoryItems(entries),
				(key) => {
					done();
					const entry = entries.find((e) => e.key === key);
					if (entry) void this.openMemoryFileInEditor(entry);
				},
				() => {
					done();
					this.ui.requestRender();
				},
			);
			return { component: selector, focus: selector };
		});
	}

	/** Open one memory file in the external editor, creating it with a template when new. */
	private async openMemoryFileInEditor(entry: MemoryFileEntry): Promise<void> {
		if (entry.isNew) {
			fs.mkdirSync(path.dirname(entry.path), { recursive: true });
			fs.writeFileSync(entry.path, MEMORY_NEW_FILE_TEMPLATE, "utf-8");
		}
		if (await this.openPathInExternalEditor(entry.path)) {
			this.showStatus(`Memory file closed: ${path.basename(entry.path)} (the agent reads it fresh next turn)`);
		}
	}

	private handleOutputStyleCommand(arg: string | undefined): void {
		// Re-scan disk so newly added custom styles show up without a full /reload.
		loadOutputStyles({ cwd: this.session.cwd });
		if (arg) {
			this.applyOutputStyle(arg);
			return;
		}
		this.showOutputStyleSelector();
	}

	private showOutputStyleSelector(): void {
		const current = getActiveOutputStyleName();
		this.showSelector((done) => {
			const selector = new OutputStyleSelectorComponent(
				current,
				(styleName) => {
					this.applyOutputStyle(styleName);
					done();
				},
				() => {
					done();
					this.ui.requestRender();
				},
			);
			return { component: selector, focus: selector };
		});
	}

	private applyOutputStyle(styleName: string): void {
		if (!setActiveOutputStyleName(styleName)) {
			const available = listOutputStyles()
				.map((s) => s.name)
				.join(", ");
			this.showStatus(`Unknown output style "${styleName}". Available: ${available}`);
			return;
		}
		this.settingsManager.setOutputStyle(styleName);
		// Rebuild the system prompt so the new style applies to the next turn.
		void this.session.rebuildSystemPrompt();
		const style = getOutputStyle(styleName);
		this.showStatus(
			style && styleName !== "default"
				? `Output style: ${styleName} — ${style.description}`
				: `Output style: default`,
		);
	}

	private async handleModeCommand(arg: string | undefined): Promise<void> {
		// Re-scan disk so newly added custom modes show up without a full /reload.
		loadAgentModes({ cwd: this.session.cwd, projectTrusted: this.session.settingsManager.isProjectTrusted() });
		const modes = listAgentModes();

		if (arg) {
			const [name, level] = arg.split(/\s+/);
			if (!name) return;
			if (level && !this.isModeLevel(level)) {
				this.showStatus(`Unknown level "${level}". Use beginner, intermediate or advanced.`);
				return;
			}
			this.applyAgentMode(name, level);
			return;
		}

		const labels = modes.map((mode) => `${mode.name} — ${mode.description}`);
		const choice = await this.showExtensionSelector(`Agent mode (active: ${this.session.agentModeName})`, labels);
		if (!choice) {
			this.ui.requestRender();
			return;
		}
		const selected = modes.find((mode) => choice.startsWith(`${mode.name} —`));
		if (selected) this.applyAgentMode(selected.name);
		this.ui.requestRender();
	}

	private isModeLevel(value: string): value is "beginner" | "intermediate" | "advanced" {
		return value === "beginner" || value === "intermediate" || value === "advanced";
	}

	private applyAgentMode(name: string, level?: string): void {
		const variables = level && this.isModeLevel(level) ? { level } : undefined;
		if (!this.session.setAgentMode(name, variables, { persist: true, recordInSession: true })) {
			const available = listAgentModes()
				.map((mode) => mode.name)
				.join(", ");
			this.showStatus(`Unknown mode "${name}". Available: ${available}`);
			return;
		}
		const active = this.session.agentModeName;
		const levelLabel = level ? ` (${level})` : "";
		this.showStatus(`Mode: ${active}${levelLabel}`);
	}

	private showPermissionRulesSelector(): void {
		const render = () => {
			const policies = this.settingsManager.getPermissionPolicies();
			this.showSelector((done) => {
				const selector = new PermissionRulesSelectorComponent(policies, {
					onSelect: async (action: PermissionRuleAction) => {
						if (action.kind === "add") {
							const rule = await this.showExtensionInput(
								`Add ${action.category} rule`,
								"e.g. bash, edit, write, mcp__server__*, $defaults",
							);
							const value = rule?.trim();
							if (value) {
								this.mutatePermissionRule(action.category, value, "add");
								this.showStatus(`Added ${action.category} rule: ${value}`);
							}
						} else {
							const confirmed = await this.showExtensionConfirm(`Remove ${action.category} rule?`, action.rule);
							if (confirmed) {
								this.mutatePermissionRule(action.category, action.rule, "remove");
								this.showStatus(`Removed ${action.category} rule: ${action.rule}`);
							}
						}
						done();
						// Reopen so the list reflects the change.
						render();
					},
					onCancel: () => {
						done();
						this.ui.requestRender();
					},
				});
				return { component: selector, focus: selector };
			});
		};
		render();
	}

	/** Add or remove a single permission policy rule in a category, then persist. */
	private mutatePermissionRule(category: "allow" | "softDeny" | "hardDeny", rule: string, op: "add" | "remove"): void {
		const policies = this.settingsManager.getPermissionPolicies();
		const list = [...(policies[category] ?? [])];
		if (op === "add") {
			if (!list.includes(rule)) list.push(rule);
		} else {
			const idx = list.indexOf(rule);
			if (idx >= 0) list.splice(idx, 1);
		}
		const next: typeof policies = { ...policies };
		next[category] = list.length > 0 ? list : undefined;
		this.settingsManager.setPermissionPolicies(next);
	}

	private togglePlanMode(): void {
		const enabled = !this.session.planMode;
		this.session.setPlanMode(enabled);
		this.updatePlanModeStatus(enabled);
		this.showStatus(`Plan mode ${enabled ? "enabled" : "disabled"}`);
	}

	private updatePlanModeStatus(enabled: boolean): void {
		if (!enabled) this.planAutoAccept = false;
		this.footerDataProvider.setExtensionStatus("planMode", enabled ? "Plan mode: on" : undefined);
		this.ui.requestRender();
	}

	private async showModelsSelector(): Promise<void> {
		// Get all available models
		this.session.modelRegistry.refresh();
		await this.session.modelRegistry.refreshDynamicModels();
		const allModels = this.session.modelRegistry.getAvailable();

		if (allModels.length === 0) {
			this.showStatus("No models available");
			return;
		}

		// Check if session has scoped models (from previous session-only changes or CLI --models)
		const sessionScopedModels = this.session.scopedModels;
		const hasSessionScope = sessionScopedModels.length > 0;

		// Build enabled model IDs from session state or settings
		let currentEnabledIds: string[] | null = null;

		if (hasSessionScope) {
			// Use current session's scoped models
			currentEnabledIds = sessionScopedModels.map((scoped) => `${scoped.model.provider}/${scoped.model.id}`);
		} else {
			// Fall back to settings
			const patterns = this.settingsManager.getEnabledModels();
			if (patterns !== undefined && patterns.length > 0) {
				const scopedModels = await resolveModelScope(patterns, this.session.modelRegistry);
				currentEnabledIds = scopedModels.map((scoped) => `${scoped.model.provider}/${scoped.model.id}`);
			}
		}

		// Helper to update session's scoped models (session-only, no persist)
		const updateSessionModels = async (enabledIds: string[] | null) => {
			currentEnabledIds = enabledIds === null ? null : [...enabledIds];
			if (enabledIds && enabledIds.length > 0 && enabledIds.length < allModels.length) {
				const newScopedModels = await resolveModelScope(enabledIds, this.session.modelRegistry);
				this.session.setScopedModels(
					newScopedModels.map((sm) => ({
						model: sm.model,
						thinkingLevel: sm.thinkingLevel,
					})),
				);
			} else {
				// All enabled or none enabled = no filter
				this.session.setScopedModels([]);
			}
			await this.updateAvailableProviderCount();
			this.ui.requestRender();
		};

		this.showSelector((done) => {
			const selector = new ScopedModelsSelectorComponent(
				{
					allModels,
					enabledModelIds: currentEnabledIds,
				},
				{
					onChange: async (enabledIds) => {
						await updateSessionModels(enabledIds);
					},
					onPersist: (enabledIds) => {
						// Persist to settings
						const newPatterns =
							enabledIds === null || enabledIds.length === allModels.length
								? undefined // All enabled = clear filter
								: enabledIds;
						this.settingsManager.setEnabledModels(newPatterns ? [...newPatterns] : undefined);
						this.showStatus("Model selection saved to settings");
					},
					onCancel: () => {
						done();
						this.ui.requestRender();
					},
				},
			);
			return { component: selector, focus: selector };
		});
	}

	private showUserMessageSelector(): void {
		const userMessages = this.session.getUserMessagesForForking();

		if (userMessages.length === 0) {
			this.showStatus("No messages to fork from");
			return;
		}

		const initialSelectedId = userMessages[userMessages.length - 1]?.entryId;

		this.showSelector((done) => {
			const selector = new UserMessageSelectorComponent(
				userMessages.map((m) => ({ id: m.entryId, text: m.text })),
				async (entryId) => {
					try {
						const result = await this.runtimeHost.fork(entryId);
						if (result.cancelled) {
							done();
							this.ui.requestRender();
							return;
						}

						this.editor.setText(result.selectedText ?? "");
						done();
						this.showStatus("Forked to new session");
					} catch (error: unknown) {
						done();
						this.showError(error instanceof Error ? error.message : String(error));
					}
				},
				() => {
					done();
					this.ui.requestRender();
				},
				initialSelectedId,
			);
			return { component: selector, focus: selector.getMessageList() };
		});
	}

	private async handleCloneCommand(): Promise<void> {
		const leafId = this.sessionManager.getLeafId();
		if (!leafId) {
			this.showStatus("Nothing to clone yet");
			return;
		}

		try {
			const result = await this.runtimeHost.fork(leafId, { position: "at" });
			if (result.cancelled) {
				this.ui.requestRender();
				return;
			}

			this.editor.setText("");
			this.showStatus("Cloned to new session");
		} catch (error: unknown) {
			this.showError(error instanceof Error ? error.message : String(error));
		}
	}

	private showTreeSelector(initialSelectedId?: string): void {
		const tree = this.sessionManager.getTree();
		const realLeafId = this.sessionManager.getLeafId();
		const initialFilterMode = this.settingsManager.getTreeFilterMode();

		if (tree.length === 0) {
			this.showStatus("No entries in session");
			return;
		}

		this.showSelector((done) => {
			const selector = new TreeSelectorComponent(
				tree,
				realLeafId,
				this.ui.terminal.rows,
				async (entryId) => {
					// Selecting the current leaf is a no-op (already there)
					if (entryId === realLeafId) {
						done();
						this.showStatus("Already at this point");
						return;
					}

					// Ask about summarization
					done(); // Close selector first

					// Loop until user makes a complete choice or cancels to tree
					let wantsSummary = false;
					let customInstructions: string | undefined;

					// Check if we should skip the prompt (user preference to always default to no summary)
					if (!this.settingsManager.getBranchSummarySkipPrompt()) {
						while (true) {
							const summaryChoice = await this.showExtensionSelector("Summarize branch?", [
								"No summary",
								"Summarize",
								"Summarize with custom prompt",
							]);

							if (summaryChoice === undefined) {
								// User pressed escape - re-show tree selector with same selection
								this.showTreeSelector(entryId);
								return;
							}

							wantsSummary = summaryChoice !== "No summary";

							if (summaryChoice === "Summarize with custom prompt") {
								customInstructions = await this.showExtensionEditor("Custom summarization instructions");
								if (customInstructions === undefined) {
									// User cancelled - loop back to summary selector
									continue;
								}
							}

							// User made a complete choice
							break;
						}
					}

					// Set up escape handler and status indicator if summarizing
					let showingSummaryIndicator = false;
					const originalOnEscape = this.defaultEditor.onEscape;

					if (wantsSummary) {
						this.defaultEditor.onEscape = () => {
							this.session.abortBranchSummary();
						};
						this.chatContainer.addChild(new Spacer(1));
						this.showStatusIndicator(new BranchSummaryStatusIndicator(this.ui));
						showingSummaryIndicator = true;
						this.ui.requestRender();
					}

					try {
						const result = await this.session.navigateTree(entryId, {
							summarize: wantsSummary,
							customInstructions,
						});

						if (result.aborted) {
							// Summarization aborted - re-show tree selector with same selection
							this.showStatus("Branch summarization cancelled");
							this.showTreeSelector(entryId);
							return;
						}
						if (result.cancelled) {
							this.showStatus("Navigation cancelled");
							return;
						}

						// Update UI
						this.chatContainer.clear();
						this.renderInitialMessages();
						if (result.editorText && !this.editor.getText().trim()) {
							this.editor.setText(result.editorText);
						}
						this.showStatus("Navigated to selected point");
						void this.flushCompactionQueue({ willRetry: false });
					} catch (error) {
						this.showError(error instanceof Error ? error.message : String(error));
					} finally {
						if (showingSummaryIndicator) {
							this.clearStatusIndicator("branchSummary");
						}
						this.defaultEditor.onEscape = originalOnEscape;
					}
				},
				() => {
					done();
					this.ui.requestRender();
				},
				(entryId, label) => {
					this.sessionManager.appendLabelChange(entryId, label);
					this.ui.requestRender();
				},
				initialSelectedId,
				initialFilterMode,
			);
			return { component: selector, focus: selector };
		});
	}

	private showSessionSelector(): void {
		this.showSelector((done) => {
			const selector = new SessionSelectorComponent(
				(onProgress) =>
					SessionManager.list(this.sessionManager.getCwd(), this.sessionManager.getSessionDir(), onProgress),
				(onProgress) =>
					this.sessionManager.usesDefaultSessionDir()
						? SessionManager.listAll(onProgress)
						: SessionManager.listAll(this.sessionManager.getSessionDir(), onProgress),
				async (sessionPath) => {
					done();
					await this.handleResumeSession(sessionPath);
				},
				() => {
					done();
					this.ui.requestRender();
				},
				() => {
					void this.shutdown();
				},
				() => this.ui.requestRender(),
				{
					renameSession: async (sessionFilePath: string, nextName: string | undefined) => {
						const next = (nextName ?? "").trim();
						if (!next) return;
						const mgr = SessionManager.open(sessionFilePath);
						mgr.appendSessionInfo(next);
					},
					showRenameHint: true,
					keybindings: this.keybindings,
				},

				this.sessionManager.getSessionFile(),
			);
			return { component: selector, focus: selector };
		});
	}

	private async handleResumeSession(
		sessionPath: string,
		options?: Parameters<ExtensionCommandContext["switchSession"]>[1],
	): Promise<{ cancelled: boolean }> {
		this.clearStatusIndicator();
		try {
			const result = await this.runtimeHost.switchSession(sessionPath, {
				withSession: options?.withSession,
				projectTrustContextFactory: (cwd) => this.createProjectTrustContext(cwd),
			});
			if (result.cancelled) {
				return result;
			}
			this.showStatus("Resumed session");
			return result;
		} catch (error: unknown) {
			if (error instanceof MissingSessionCwdError) {
				const selectedCwd = await this.promptForMissingSessionCwd(error);
				if (!selectedCwd) {
					this.showStatus("Resume cancelled");
					return { cancelled: true };
				}
				const result = await this.runtimeHost.switchSession(sessionPath, {
					cwdOverride: selectedCwd,
					withSession: options?.withSession,
					projectTrustContextFactory: (cwd) => this.createProjectTrustContext(cwd),
				});
				if (result.cancelled) {
					return result;
				}
				this.showStatus("Resumed session in current cwd");
				return result;
			}
			return this.handleFatalRuntimeError("Failed to resume session", error);
		}
	}

	private getLoginProviderOptions(authType?: "oauth" | "api_key"): AuthSelectorProvider[] {
		const authStorage = this.session.modelRegistry.authStorage;
		const oauthProviders = authStorage.getOAuthProviders();
		const oauthProviderIds = new Set(oauthProviders.map((provider) => provider.id));
		const options: AuthSelectorProvider[] = oauthProviders.map((provider) => ({
			id: provider.id,
			name: provider.name,
			authType: "oauth",
		}));

		const modelProviders = new Set(this.session.modelRegistry.getAll().map((model) => model.provider));
		for (const providerId of modelProviders) {
			if (!isApiKeyLoginProvider(providerId, oauthProviderIds)) {
				continue;
			}
			options.push({
				id: providerId,
				name: this.session.modelRegistry.getProviderDisplayName(providerId),
				authType: "api_key",
			});
		}

		const filteredOptions = authType ? options.filter((option) => option.authType === authType) : options;
		return filteredOptions.sort((a, b) => a.name.localeCompare(b.name));
	}

	private getLogoutProviderOptions(): AuthSelectorProvider[] {
		const authStorage = this.session.modelRegistry.authStorage;
		const options: AuthSelectorProvider[] = [];

		for (const providerId of authStorage.list()) {
			const credential = authStorage.get(providerId);
			if (!credential) {
				continue;
			}
			options.push({
				id: providerId,
				name: this.session.modelRegistry.getProviderDisplayName(providerId),
				authType: credential.type,
			});
		}

		return options.sort((a, b) => a.name.localeCompare(b.name));
	}

	private showLoginAuthTypeSelector(): void {
		const subscriptionLabel = "Use a subscription";
		const apiKeyLabel = "Use an API key";
		this.showSelector((done) => {
			const selector = new ExtensionSelectorComponent(
				"Select authentication method:",
				[subscriptionLabel, apiKeyLabel],
				(option) => {
					done();
					const authType = option === subscriptionLabel ? "oauth" : "api_key";
					this.showLoginProviderSelector(authType);
				},
				() => {
					done();
					this.ui.requestRender();
				},
			);
			return { component: selector, focus: selector };
		});
	}

	private showLoginProviderSelector(authType: "oauth" | "api_key"): void {
		const providerOptions = this.getLoginProviderOptions(authType);
		if (providerOptions.length === 0) {
			this.showStatus(
				authType === "oauth" ? "No subscription providers available." : "No API key providers available.",
			);
			return;
		}

		this.showSelector((done) => {
			const selector = new OAuthSelectorComponent(
				"login",
				this.session.modelRegistry.authStorage,
				providerOptions,
				async (providerId: string) => {
					done();

					const providerOption = providerOptions.find((provider) => provider.id === providerId);
					if (!providerOption) {
						return;
					}

					if (providerOption.authType === "oauth") {
						await this.showLoginDialog(providerOption.id, providerOption.name);
					} else if (providerOption.id === BEDROCK_PROVIDER_ID) {
						this.showBedrockSetupDialog(providerOption.id, providerOption.name);
					} else if (KEYLESS_LOCAL_PROVIDERS.has(providerOption.id)) {
						await this.showBaseUrlLoginDialog(providerOption.id, providerOption.name);
					} else {
						await this.showApiKeyLoginDialog(providerOption.id, providerOption.name);
					}
				},
				() => {
					done();
					this.showLoginAuthTypeSelector();
				},
				(providerId) => this.session.modelRegistry.getProviderAuthStatus(providerId),
			);
			return { component: selector, focus: selector };
		});
	}

	private async showOAuthSelector(mode: "login" | "logout"): Promise<void> {
		if (mode === "login") {
			this.showLoginAuthTypeSelector();
			return;
		}

		const providerOptions = this.getLogoutProviderOptions();
		if (providerOptions.length === 0) {
			this.showStatus(
				"No stored credentials to remove. /logout only removes credentials saved by /login; environment variables and models.json config are unchanged.",
			);
			return;
		}

		this.showSelector((done) => {
			const selector = new OAuthSelectorComponent(
				mode,
				this.session.modelRegistry.authStorage,
				providerOptions,
				async (providerId: string) => {
					done();

					const providerOption = providerOptions.find((provider) => provider.id === providerId);
					if (!providerOption) {
						return;
					}

					try {
						this.session.modelRegistry.authStorage.logout(providerOption.id);
						this.session.modelRegistry.refresh();
						await this.updateAvailableProviderCount();
						const message =
							providerOption.authType === "oauth"
								? `Logged out of ${providerOption.name}`
								: `Removed stored API key for ${providerOption.name}. Environment variables and models.json config are unchanged.`;
						this.showStatus(message);
					} catch (error: unknown) {
						this.showError(`Logout failed: ${error instanceof Error ? error.message : String(error)}`);
					}
				},
				() => {
					done();
					this.ui.requestRender();
				},
			);
			return { component: selector, focus: selector };
		});
	}

	private async completeProviderAuthentication(
		providerId: string,
		providerName: string,
		authType: "oauth" | "api_key",
		previousModel: Model<any> | undefined,
	): Promise<void> {
		this.session.modelRegistry.refresh();
		await this.session.modelRegistry.refreshDynamicModels();

		const actionLabel = authType === "oauth" ? `Logged in to ${providerName}` : `Saved API key for ${providerName}`;

		let selectedModel: Model<any> | undefined;
		let selectionError: string | undefined;
		if (isUnknownModel(previousModel)) {
			const availableModels = this.session.modelRegistry.getAvailable();
			const providerModels = availableModels.filter((model) => model.provider === providerId);
			if (!hasDefaultModelProvider(providerId)) {
				selectionError = `${actionLabel}, but no default model is configured for provider "${providerId}". Use /model to select a model.`;
			} else if (providerModels.length === 0) {
				selectionError = `${actionLabel}, but no models are available for that provider. Use /model to select a model.`;
			} else {
				const defaultModelId = defaultModelPerProvider[providerId];
				selectedModel = providerModels.find((model) => model.id === defaultModelId);
				if (!selectedModel) {
					selectionError = `${actionLabel}, but its default model "${defaultModelId}" is not available. Use /model to select a model.`;
				} else {
					try {
						await this.session.setModel(selectedModel);
						this.updateWelcomeBannerModel();
					} catch (error: unknown) {
						selectedModel = undefined;
						const errorMessage = error instanceof Error ? error.message : String(error);
						selectionError = `${actionLabel}, but selecting its default model failed: ${errorMessage}. Use /model to select a model.`;
					}
				}
			}
		}

		await this.updateAvailableProviderCount();
		this.footer.invalidate();
		this.updateEditorBorderColor();
		if (selectedModel) {
			this.showStatus(`${actionLabel}. Selected ${selectedModel.id}. Credentials saved to ${getAuthPath()}`);
			void this.maybeWarnAboutAnthropicSubscriptionAuth(selectedModel);
			this.checkDaxnutsEasterEgg(selectedModel);
		} else {
			this.showStatus(`${actionLabel}. Credentials saved to ${getAuthPath()}`);
			if (selectionError) {
				this.showError(selectionError);
			} else {
				void this.maybeWarnAboutAnthropicSubscriptionAuth();
			}
		}
	}

	private showBedrockSetupDialog(providerId: string, providerName: string): void {
		const restoreEditor = () => {
			this.editorContainer.clear();
			this.editorContainer.addChild(this.editor);
			this.ui.setFocus(this.editor);
			this.ui.requestRender();
		};

		const dialog = new LoginDialogComponent(
			this.ui,
			providerId,
			() => restoreEditor(),
			providerName,
			"Amazon Bedrock setup",
		);
		dialog.showInfo([
			theme.fg("text", "Amazon Bedrock uses AWS credentials instead of a single API key."),
			theme.fg("text", "Configure an AWS profile, IAM keys, bearer token, or role-based credentials."),
			theme.fg("muted", "See:"),
			theme.fg("accent", `  ${path.join(getDocsPath(), "providers.md")}`),
		]);

		this.editorContainer.clear();
		this.editorContainer.addChild(dialog);
		this.ui.setFocus(dialog);
		this.ui.requestRender();
	}

	private async showApiKeyLoginDialog(providerId: string, providerName: string): Promise<void> {
		const previousModel = this.session.model;

		const dialog = new LoginDialogComponent(
			this.ui,
			providerId,
			(_success, _message) => {
				// Completion handled below
			},
			providerName,
		);

		this.editorContainer.clear();
		this.editorContainer.addChild(dialog);
		this.ui.setFocus(dialog);
		this.ui.requestRender();

		const restoreEditor = () => {
			this.editorContainer.clear();
			this.editorContainer.addChild(this.editor);
			this.ui.setFocus(this.editor);
			this.ui.requestRender();
		};

		try {
			const apiKey = (await dialog.showPrompt("Enter API key:")).trim();
			if (!apiKey) {
				throw new Error("API key cannot be empty.");
			}

			this.session.modelRegistry.authStorage.set(providerId, { type: "api_key", key: apiKey });

			restoreEditor();
			await this.completeProviderAuthentication(providerId, providerName, "api_key", previousModel);
		} catch (error: unknown) {
			restoreEditor();
			const errorMsg = error instanceof Error ? error.message : String(error);
			if (errorMsg !== "Login cancelled") {
				this.showError(`Failed to save API key for ${providerName}: ${errorMsg}`);
			}
		}
	}

	private async showBaseUrlLoginDialog(providerId: string, providerName: string): Promise<void> {
		const previousModel = this.session.model;
		const envVar =
			KEYLESS_LOCAL_PROVIDER_ENV[providerId] ?? `${providerId.toUpperCase().replace(/-/g, "_")}_BASE_URL`;
		const defaultUrl = KEYLESS_LOGIN_DEFAULT_URLS[providerId] ?? "http://localhost:8080/v1";

		const dialog = new LoginDialogComponent(
			this.ui,
			providerId,
			(_success, _message) => {
				// Completion handled below
			},
			providerName,
			`Set ${providerName} base URL`,
		);

		this.editorContainer.clear();
		this.editorContainer.addChild(dialog);
		this.ui.setFocus(dialog);
		this.ui.requestRender();

		const restoreEditor = () => {
			this.editorContainer.clear();
			this.editorContainer.addChild(this.editor);
			this.ui.setFocus(this.editor);
			this.ui.requestRender();
		};

		try {
			const input = (await dialog.showPrompt(`Enter ${providerName} base URL:`, defaultUrl)).trim();
			const baseUrl = input || defaultUrl;

			this.session.modelRegistry.authStorage.set(providerId, {
				type: "api_key",
				key: KEYLESS_LOCAL_API_KEY,
				env: { [envVar]: baseUrl },
			});

			restoreEditor();
			await this.completeProviderAuthentication(providerId, providerName, "api_key", previousModel);
		} catch (error: unknown) {
			restoreEditor();
			const errorMsg = error instanceof Error ? error.message : String(error);
			if (errorMsg !== "Login cancelled") {
				this.showError(`Failed to save base URL for ${providerName}: ${errorMsg}`);
			}
		}
	}

	private showOAuthLoginSelect(dialog: LoginDialogComponent, prompt: OAuthSelectPrompt): Promise<string | undefined> {
		return new Promise((resolve) => {
			const restoreDialog = () => {
				this.editorContainer.clear();
				this.editorContainer.addChild(dialog);
				this.ui.setFocus(dialog);
				this.ui.requestRender();
			};
			const labels = prompt.options.map((option) => option.label);
			const selector = new ExtensionSelectorComponent(
				prompt.message,
				labels,
				(optionLabel) => {
					restoreDialog();
					resolve(prompt.options.find((option) => option.label === optionLabel)?.id);
				},
				() => {
					restoreDialog();
					resolve(undefined);
				},
			);
			this.editorContainer.clear();
			this.editorContainer.addChild(selector);
			this.ui.setFocus(selector);
			this.ui.requestRender();
		});
	}

	private async showLoginDialog(providerId: string, providerName: string): Promise<void> {
		const providerInfo = this.session.modelRegistry.authStorage
			.getOAuthProviders()
			.find((provider) => provider.id === providerId);
		const previousModel = this.session.model;

		// Providers that use callback servers (can paste redirect URL)
		const usesCallbackServer = providerInfo?.usesCallbackServer ?? false;

		// Create login dialog component
		const dialog = new LoginDialogComponent(
			this.ui,
			providerId,
			(_success, _message) => {
				// Completion handled below
			},
			providerName,
		);

		// Show dialog in editor container
		this.editorContainer.clear();
		this.editorContainer.addChild(dialog);
		this.ui.setFocus(dialog);
		this.ui.requestRender();

		// Promise for manual code input (racing with callback server)
		let manualCodeResolve: ((code: string) => void) | undefined;
		let manualCodeReject: ((err: Error) => void) | undefined;
		const manualCodePromise = new Promise<string>((resolve, reject) => {
			manualCodeResolve = resolve;
			manualCodeReject = reject;
		});

		// Restore editor helper
		const restoreEditor = () => {
			this.editorContainer.clear();
			this.editorContainer.addChild(this.editor);
			this.ui.setFocus(this.editor);
			this.ui.requestRender();
		};

		try {
			await this.session.modelRegistry.authStorage.login(providerId as OAuthProviderId, {
				onAuth: (info: { url: string; instructions?: string }) => {
					dialog.showAuth(info.url, info.instructions);

					if (usesCallbackServer) {
						// Show input for manual paste, racing with callback
						dialog
							.showManualInput("Paste redirect URL below, or complete login in browser:")
							.then((value) => {
								if (value && manualCodeResolve) {
									manualCodeResolve(value);
									manualCodeResolve = undefined;
								}
							})
							.catch(() => {
								if (manualCodeReject) {
									manualCodeReject(new Error("Login cancelled"));
									manualCodeReject = undefined;
								}
							});
					}
					// For Anthropic: onPrompt is called immediately after
				},

				onDeviceCode: (info) => {
					dialog.showDeviceCode(info);
					dialog.showWaiting("Waiting for authentication...");
				},

				onPrompt: async (prompt: { message: string; placeholder?: string }) => {
					return dialog.showPrompt(prompt.message, prompt.placeholder);
				},

				onProgress: (message: string) => {
					dialog.showProgress(message);
				},

				onSelect: (prompt: OAuthSelectPrompt) => this.showOAuthLoginSelect(dialog, prompt),

				onManualCodeInput: () => manualCodePromise,

				getDeviceId: () => this.settingsManager.getOrCreateDeviceId(),
				signal: dialog.signal,
			});

			// Success
			restoreEditor();
			await this.completeProviderAuthentication(providerId, providerName, "oauth", previousModel);
		} catch (error: unknown) {
			restoreEditor();
			const errorMsg = error instanceof Error ? error.message : String(error);
			if (errorMsg !== "Login cancelled") {
				this.showError(`Failed to login to ${providerName}: ${errorMsg}`);
			}
		}
	}

	// =========================================================================
	// Command handlers
	// =========================================================================

	private async handleReloadCommand(): Promise<void> {
		if (this.isReloading) {
			this.showWarning("A reload is already in progress.");
			return;
		}
		if (this.session.isStreaming) {
			this.showWarning("Wait for the current response to finish before reloading.");
			return;
		}
		if (this.session.isCompacting) {
			this.showWarning("Wait for compaction to finish before reloading.");
			return;
		}

		this.isReloading = true;
		const startedAt = Date.now();
		let draftText = "";
		const snapshot = () => ({
			extensions: this.session.resourceLoader.getExtensions().extensions.length,
			skills: this.session.resourceLoader.getSkills().skills.length,
			prompts: this.session.resourceLoader.getPrompts().prompts.length,
			themes: this.session.resourceLoader.getThemes().themes.length,
		});
		const editorBeforeReload = this.editor;
		let previousEditor = editorBeforeReload;
		let reloadBoxDismissed = false;
		let phase = "preparing";
		const dismissReloadBox = (editor: EditorComponent) => {
			this.editorContainer.clear();
			this.editorContainer.addChild(editor);
			this.ui.setFocus(editor);
			this.ui.requestRender();
		};
		const restoreDraft = (editor: EditorComponent) => {
			if (draftText.length > 0 && (editor.getText?.() ?? "").length === 0) {
				editor.setText?.(draftText);
			}
		};

		try {
			draftText = this.editor.getText?.() ?? "";
			const before = snapshot();
			this.resetExtensionUI();
			previousEditor = this.editor;

			const reloadBox = new Container();
			const borderColor = (s: string) => theme.fg("border", s);
			reloadBox.addChild(new DynamicBorder(borderColor));
			reloadBox.addChild(new Spacer(1));
			reloadBox.addChild(
				new Text(
					theme.fg("muted", "Reloading keybindings, extensions, skills, prompts, themes, MCP servers..."),
					1,
					0,
				),
			);
			reloadBox.addChild(new Spacer(1));
			reloadBox.addChild(new DynamicBorder(borderColor));

			this.editorContainer.clear();
			this.editorContainer.addChild(reloadBox);
			this.ui.setFocus(reloadBox);
			this.ui.requestRender(true);
			await new Promise((resolve) => process.nextTick(resolve));

			let chatRestoredBeforeSessionStart = false;
			const restoreChatBeforeSessionStart = () => {
				if (chatRestoredBeforeSessionStart) {
					return;
				}
				this.hideThinkingBlock = this.settingsManager.getHideThinkingBlock();
				this.outputPad = this.settingsManager.getOutputPad();
				this.rebuildChatFromMessages();
				chatRestoredBeforeSessionStart = true;
			};

			phase = "session resources";
			await this.session.reload({ beforeSessionStart: restoreChatBeforeSessionStart });
			restoreChatBeforeSessionStart();
			configureHttpDispatcher(this.settingsManager.getHttpIdleTimeoutMs());

			phase = "keybindings";
			try {
				this.keybindings.reload();
			} catch (error) {
				this.showWarning(
					`Keybindings were not reloaded: ${error instanceof Error ? error.message : String(error)}`,
				);
			}

			phase = "startup display";
			const activeHeader = this.customHeader ?? this.builtInHeader;
			if (isExpandable(activeHeader)) {
				activeHeader.setExpanded(this.toolOutputExpanded);
			}
			setRegisteredThemes(this.session.resourceLoader.getThemes().themes);
			this.applyRuntimeSettings();

			phase = "theme";
			await this.themeController.applyFromSettings();

			phase = "editor settings";
			const editorPaddingX = this.settingsManager.getEditorPaddingX();
			const autocompleteMaxVisible = this.settingsManager.getAutocompleteMaxVisible();
			this.defaultEditor.setPaddingX(editorPaddingX);
			this.defaultEditor.setAutocompleteMaxVisible(autocompleteMaxVisible);
			if (this.editor !== this.defaultEditor) {
				this.editor.setPaddingX?.(editorPaddingX);
				this.editor.setAutocompleteMaxVisible?.(autocompleteMaxVisible);
			}
			this.ui.setShowHardwareCursor(this.settingsManager.getShowHardwareCursor());
			const clearOnShrink = this.settingsManager.getClearOnShrink();
			this.ui.setClearOnShrink(clearOnShrink);
			if (!clearOnShrink && !this.activeStatusIndicator) {
				this.statusContainer.clear();
			}

			phase = "extensions";
			this.setupAutocompleteProvider();
			const runner = this.session.extensionRunner;
			this.setupExtensionShortcuts(runner);

			phase = "startup resources";
			this.showLoadedResources({
				force: false,
				showDiagnosticsWhenQuiet: true,
			});

			phase = "finalizing";
			const savedImplicitProjectTrust = this.maybeSaveImplicitProjectTrustAfterReload();
			const modelsJsonError = this.session.modelRegistry.getError();
			if (modelsJsonError) {
				this.showError(`models.json error: ${modelsJsonError}`);
			}
			restoreDraft(this.editor);
			this.updateEditorBorderColor();

			const after = snapshot();
			const count = (label: string, oldValue: number, newValue: number): string => {
				const delta = newValue - oldValue;
				return `${label} ${newValue}${delta === 0 ? "" : ` (${delta > 0 ? "+" : ""}${delta})`}`;
			};
			const parts: string[] = [];
			const addCount = (label: string, oldValue: number, newValue: number): void => {
				if (oldValue === 0 && newValue === 0) return;
				parts.push(count(label, oldValue, newValue));
			};
			addCount("extensions", before.extensions, after.extensions);
			addCount("skills", before.skills, after.skills);
			addCount("prompts", before.prompts, after.prompts);
			addCount("themes", before.themes, after.themes);
			const mcpStates = getMcpServerStates();
			if (mcpStates.length > 0) {
				const down = mcpStates.filter((state) => state.status === "error").length;
				const connecting = mcpStates.filter((state) => state.status === "connecting").length;
				const mcpState = down > 0 ? `${down} down` : connecting > 0 ? `${connecting} connecting` : "";
				parts.push(`MCP ${mcpStates.length}${mcpState ? ` (${mcpState})` : ""}`);
			}
			const elapsedMs = Date.now() - startedAt;
			const elapsed = elapsedMs < 1000 ? `${elapsedMs}ms` : `${(elapsedMs / 1000).toFixed(1)}s`;
			const details = parts.join(" · ");
			this.showStatus(
				`Reloaded in ${elapsed}${details ? ` · ${details}` : ""}${savedImplicitProjectTrust ? " · project trust saved" : ""}`,
			);
			dismissReloadBox(this.editor);
			reloadBoxDismissed = true;
		} catch (error) {
			if (!reloadBoxDismissed) {
				restoreDraft(previousEditor);
				dismissReloadBox(previousEditor);
			}
			this.showError(`Reload failed during ${phase}: ${error instanceof Error ? error.message : String(error)}`);
		} finally {
			this.isReloading = false;
		}
	}

	private async handleSubagentsCommand(): Promise<void> {
		this.showRunningTasksViewer();
	}

	/**
	 * Open the interactive durable-projects dashboard (`/project`): a live list
	 * of projects and an attached detail view with plan, pending requests and
	 * transcript. Replaces the editor until closed (Esc) like the task viewer.
	 */
	private async showProjectsViewer(): Promise<void> {
		if (this.projectsViewer) {
			this.ui.requestRender();
			return;
		}
		const service = await this.projectTui.getProjectService();
		let viewer: ProjectsViewerComponent;
		const close = () => {
			viewer.dispose();
			if (this.projectsViewer === viewer) this.projectsViewer = undefined;
			this.editorContainer.clear();
			this.editorContainer.addChild(this.editor);
			this.ui.setFocus(this.editor);
			this.ui.requestRender();
		};
		viewer = new ProjectsViewerComponent({
			service,
			cwd: this.session.cwd,
			tui: { requestRender: () => this.ui.requestRender(), terminal: this.ui.terminal },
			onClose: close,
			actions: {
				run: (id, prompt) => this.projectTui.runInBackground(id, prompt),
				answer: (id, key, answer) => service.resolvePending(id, key, answer),
				stop: (id) => service.stop(id),
				remove: async (id) => service.remove(id),
				create: (goal) => this.projectTui.createAndRun(goal),
			},
		});
		this.projectsViewer = viewer;
		this.editorContainer.clear();
		this.editorContainer.addChild(viewer);
		this.ui.setFocus(viewer);
		this.ui.requestRender();
	}

	/**
	 * Open the unified running-tasks viewer: a picker over background bash
	 * processes AND sub-agents (Claude Code's Down-arrow model). Enter opens a
	 * live view (bash output tail or sub-agent transcript), Esc/Left backs out,
	 * 'k' kills. Bound to Down (empty editor), Shift+Down, Ctrl+Shift+B.
	 */
	private showRunningTasksViewer(): void {
		if (this.runningTasksViewer) return; // Already open.
		this.runningTasksViewer = new RunningTasksViewerComponent(
			this.session.listSubAgents(),
			getBackgroundProcesses(),
			() => {
				this.runningTasksViewer?.dispose();
				this.runningTasksViewer = undefined;
				this.hideExtensionSelector();
			},
			(item) => {
				if (item.kind === "agent") this.session.killSubAgent(item.record.id, "user");
				else this.killBackgroundProcess(item.record.id);
			},
			this.ui,
			{
				openPath: (filePath) => {
					void this.openPathInExternalEditor(filePath);
				},
				copyText: (text) => copyToClipboard(text),
				diffStat: (worktreePath) => this.worktreeDiffStat(worktreePath),
				rerunAgent: (record) => this.rerunSubAgent(record),
				removeAgent: (record) => this.session.removeSubAgent(record.id),
			},
		);
		this.editorContainer.clear();
		this.editorContainer.addChild(this.runningTasksViewer);
		this.ui.setFocus(this.runningTasksViewer);
		this.ui.requestRender();
	}

	/**
	 * Open any file or directory in the configured external editor, suspending
	 * the TUI while the child runs. Returns false when no editor is configured.
	 */
	private async openPathInExternalEditor(targetPath: string): Promise<boolean> {
		const editorCmd = this.settingsManager.getExternalEditorCommand();
		if (!editorCmd) {
			this.showWarning("No editor configured. Set externalEditor in settings.json or $VISUAL/$EDITOR.");
			return false;
		}

		try {
			this.ui.stop();
			process.stdout.write(`Opening ${targetPath} in ${editorCmd}...\n`);

			const [editor, ...editorArgs] = editorCmd.split(" ");
			await new Promise<number | null>((resolve) => {
				const child = spawn(editor, [...editorArgs, targetPath], {
					stdio: "inherit",
					shell: process.platform === "win32",
				});
				child.on("error", () => resolve(null));
				child.on("close", (code) => resolve(code));
			});
		} finally {
			this.ui.start();
			this.ui.requestRender(true);
		}
		return true;
	}

	/** Status + diffstat for a kept sub-agent worktree, rendered inline in the viewer. */
	private worktreeDiffStat(worktreePath: string): string {
		try {
			const status = execFileSync("git", ["-C", worktreePath, "status", "--short"], {
				encoding: "utf-8",
				timeout: 4000,
			}).trim();
			const stat = execFileSync("git", ["-C", worktreePath, "diff", "HEAD", "--stat"], {
				encoding: "utf-8",
				timeout: 4000,
			}).trim();
			if (!status && !stat) return "Worktree is clean (no changes vs HEAD).";
			const lines = [status, stat].filter(Boolean).join("\n").split("\n");
			const max = 14;
			const body =
				lines.length > max
					? `${lines.slice(0, max).join("\n")}\n… ${lines.length - max} more lines`
					: lines.join("\n");
			return `${body}\n(${worktreePath})`;
		} catch (error) {
			return `Could not read the worktree diff: ${error instanceof Error ? error.message : String(error)}`;
		}
	}

	/** Re-spawn a finished sub-agent with its original prompt, model, and isolation. */
	private rerunSubAgent(record: InProcessSubAgentRecord): { id: string } | { error: string } {
		const prompt = record.prompt ?? record.goal;
		if (!prompt) return { error: "No prompt recorded for this sub-agent." };
		const model = record.model
			? record.modelProvider
				? this.session.modelRegistry.find(record.modelProvider, record.model)
				: this.session.modelRegistry.getAll().find((m) => m.id === record.model)
			: undefined;
		const id = `${record.agentType}-rerun-${Date.now().toString(36)}`;
		try {
			this.session.runSubAgentBackground({
				id,
				agentType: record.agentType,
				prompt,
				model,
				detached: true,
				isolation: record.isolation,
				name: record.teammateName,
				teamName: record.teamName,
			});
			return { id };
		} catch (error) {
			return { error: `Could not rerun: ${error instanceof Error ? error.message : String(error)}` };
		}
	}

	/**
	 * Background the currently running foreground bash command (Ctrl+B).
	 * Finds the most recent running bash tool in pendingTools and sets the
	 * background request flag. The bash tool's execute function polls this
	 * flag and detaches the process on the next check.
	 */
	private backgroundCurrentBashCommand(): void {
		// Find running bash tools — the last one is the most recent.
		let bashToolCallId: string | undefined;
		for (const [id, component] of this.pendingTools) {
			if (component.getToolName() === "bash" && component.isRunning()) {
				bashToolCallId = id;
			}
		}
		if (!bashToolCallId) {
			this.showStatus("No running bash command to background");
			return;
		}
		requestBackground(bashToolCallId);
		this.showStatus("Backgrounding bash command…");
	}

	/** Kill a background process by its tool call id. */
	private killBackgroundProcess(id: string): void {
		const record = getBackgroundProcesses().find((r) => r.id === id);
		if (record?.pid) {
			try {
				killProcessTree(record.pid);
			} catch {
				// Process may have already exited.
			}
		}
		completeBackgroundProcess(id, undefined, true);
	}

	/**
	 * Only files are rewound; the conversation log is left intact. Ports
	 * easy-agent's `/rewind` command.
	 */
	private async handleRewindCommand(arg: string): Promise<void> {
		const fileHistory = this.session.fileHistory;
		const print = (message: string, kind: "info" | "error" = "info") => {
			this.chatContainer.addChild(new Spacer(1));
			this.chatContainer.addChild(new DynamicBorder());
			this.chatContainer.addChild(
				new Text(kind === "error" ? theme.fg("error", message) : theme.fg("text", message), 1, 0),
			);
			this.chatContainer.addChild(new DynamicBorder());
			this.chatContainer.addChild(new Spacer(1));
			this.ui.requestRender();
		};

		if (!fileHistory.isEnabled()) {
			print("File history is disabled. Nothing to rewind.");
			return;
		}

		const total = fileHistory.snapshotCount();
		if (total === 0) {
			print("No file-history snapshots yet — make an edit first.");
			return;
		}

		let steps = 1;
		if (arg) {
			const parsed = Number(arg);
			if (!Number.isInteger(parsed) || parsed < 1) {
				print(`Invalid step count: ${arg}. Usage: /rewind [n] where n ≥ 1.`, "error");
				return;
			}
			steps = parsed;
		}

		const target = fileHistory.getSnapshotByOffset(steps);
		if (!target) {
			print(`Cannot rewind ${steps} step(s): only ${total} snapshot(s) available.`, "error");
			return;
		}

		const cwd = this.sessionManager.getCwd();
		const rel = (p: string): string => {
			const r = path.relative(cwd, p);
			return r && !r.startsWith("..") ? r : p;
		};

		let stats: { insertions: number; deletions: number } | undefined;
		try {
			stats = await fileHistory.getDiffStats(target.messageId);
		} catch {
			stats = undefined;
		}

		let changed: string[];
		try {
			changed = await fileHistory.rewind(target.messageId);
		} catch (error) {
			const msg = error instanceof Error ? error.message : String(error);
			print(`Rewind failed: ${msg}`, "error");
			return;
		}

		if (changed.length === 0) {
			print(`Already at that state — no files changed (rewound ${steps} turn(s)).`);
			return;
		}

		const lines = [
			`Rewound ${steps} turn(s). Restored ${changed.length} file(s)${stats ? ` (+${stats.insertions} -${stats.deletions})` : ""}:`,
			...changed.map((p) => `  ${rel(p)}`),
		];
		print(lines.join("\n"));
	}

	/**
	 * `/clear` — reset the current session in place: drop the conversation but
	 * keep the same session file/identity. Distinct from `/new`, which starts a
	 * brand-new session.
	 */
	private async handleClearConversationCommand(): Promise<void> {
		this.clearStatusIndicator();
		try {
			const result = await this.runtimeHost.clearConversation();
			if (result.cancelled) {
				return;
			}
			this.chatContainer.addChild(new Spacer(1));
			this.chatContainer.addChild(new Text(theme.fg("accent", "✓ Conversation cleared"), 1, 1));
			this.ui.requestRender();
		} catch (error: unknown) {
			await this.handleFatalRuntimeError("Failed to clear conversation", error);
		}
	}

	private async handleExportCommand(text: string): Promise<void> {
		const outputPath = this.getPathCommandArgument(text, "/export");

		try {
			if (outputPath?.endsWith(".jsonl")) {
				const filePath = this.session.exportToJsonl(outputPath);
				this.showStatus(`Session exported to: ${filePath}`);
			} else {
				const filePath = await this.session.exportToHtml(outputPath);
				this.showStatus(`Session exported to: ${filePath}`);
			}
		} catch (error: unknown) {
			this.showError(`Failed to export session: ${error instanceof Error ? error.message : "Unknown error"}`);
		}
	}

	private getPathCommandArgument(text: string, command: "/export" | "/import"): string | undefined {
		if (text === command) {
			return undefined;
		}
		if (!text.startsWith(`${command} `)) {
			return undefined;
		}

		const argsString = text.slice(command.length + 1).trimStart();
		if (!argsString) {
			return undefined;
		}

		const firstChar = argsString[0];
		if (firstChar === '"' || firstChar === "'") {
			const closingQuoteIndex = argsString.indexOf(firstChar, 1);
			if (closingQuoteIndex < 0) {
				return undefined;
			}
			return argsString.slice(1, closingQuoteIndex);
		}

		const firstWhitespaceIndex = argsString.search(/\s/);
		if (firstWhitespaceIndex < 0) {
			return argsString;
		}
		return argsString.slice(0, firstWhitespaceIndex);
	}

	private async handleImportCommand(text: string): Promise<void> {
		const inputPath = this.getPathCommandArgument(text, "/import");
		if (!inputPath) {
			this.showError("Usage: /import <path.jsonl>");
			return;
		}

		const confirmed = await this.showExtensionConfirm("Import session", `Replace current session with ${inputPath}?`);
		if (!confirmed) {
			this.showStatus("Import cancelled");
			return;
		}

		try {
			this.clearStatusIndicator();
			const result = await this.runtimeHost.importFromJsonl(inputPath);
			if (result.cancelled) {
				this.showStatus("Import cancelled");
				return;
			}
			this.showStatus(`Session imported from: ${inputPath}`);
		} catch (error: unknown) {
			if (error instanceof MissingSessionCwdError) {
				const selectedCwd = await this.promptForMissingSessionCwd(error);
				if (!selectedCwd) {
					this.showStatus("Import cancelled");
					return;
				}
				const result = await this.runtimeHost.importFromJsonl(inputPath, selectedCwd);
				if (result.cancelled) {
					this.showStatus("Import cancelled");
					return;
				}
				this.showStatus(`Session imported from: ${inputPath}`);
				return;
			}
			if (error instanceof SessionImportFileNotFoundError) {
				this.showError(`Failed to import session: ${error.message}`);
				return;
			}
			await this.handleFatalRuntimeError("Failed to import session", error);
		}
	}

	private async handleShareCommand(): Promise<void> {
		// Check if gh is available and logged in
		try {
			const authResult = spawnSync("gh", ["auth", "status"], { encoding: "utf-8" });
			if (authResult.status !== 0) {
				this.showError("GitHub CLI is not logged in. Run 'gh auth login' first.");
				return;
			}
		} catch {
			this.showError("GitHub CLI (gh) is not installed. Install it from https://cli.github.com/");
			return;
		}

		// Export to a temp file
		const tmpFile = path.join(os.tmpdir(), "session.html");
		try {
			await this.session.exportToHtml(tmpFile);
		} catch (error: unknown) {
			this.showError(`Failed to export session: ${error instanceof Error ? error.message : "Unknown error"}`);
			return;
		}

		// Show cancellable loader, replacing the editor
		const loader = new BorderedLoader(this.ui, theme, "Creating gist...");
		this.editorContainer.clear();
		this.editorContainer.addChild(loader);
		this.ui.setFocus(loader);
		this.ui.requestRender();

		const restoreEditor = () => {
			loader.dispose();
			this.editorContainer.clear();
			this.editorContainer.addChild(this.editor);
			this.ui.setFocus(this.editor);
			try {
				fs.unlinkSync(tmpFile);
			} catch {
				// Ignore cleanup errors
			}
		};

		// Create a secret gist asynchronously
		let proc: ReturnType<typeof spawn> | null = null;

		loader.onAbort = () => {
			proc?.kill();
			restoreEditor();
			this.showStatus("Share cancelled");
		};

		try {
			const result = await new Promise<{ stdout: string; stderr: string; code: number | null }>((resolve) => {
				proc = spawn("gh", ["gist", "create", "--public=false", tmpFile]);
				let stdout = "";
				let stderr = "";
				proc.stdout?.on("data", (data) => {
					stdout += data.toString();
				});
				proc.stderr?.on("data", (data) => {
					stderr += data.toString();
				});
				proc.on("close", (code) => resolve({ stdout, stderr, code }));
			});

			if (loader.signal.aborted) return;

			restoreEditor();

			if (result.code !== 0) {
				const errorMsg = result.stderr?.trim() || "Unknown error";
				this.showError(`Failed to create gist: ${errorMsg}`);
				return;
			}

			// Extract gist ID from the URL returned by gh
			// gh returns something like: https://gist.github.com/username/GIST_ID
			const gistUrl = result.stdout?.trim();
			const gistId = gistUrl?.split("/").pop();
			if (!gistId) {
				this.showError("Failed to parse gist ID from gh output");
				return;
			}

			// Create the preview URL
			const previewUrl = getShareViewerUrl(gistId);
			this.showStatus(`Share URL: ${previewUrl}\nGist: ${gistUrl}`);
		} catch (error: unknown) {
			if (!loader.signal.aborted) {
				restoreEditor();
				this.showError(`Failed to create gist: ${error instanceof Error ? error.message : "Unknown error"}`);
			}
		}
	}

	private async handleCopyCommand(
		options: { flashConfirmation?: boolean; preferSelection?: boolean } = {},
	): Promise<void> {
		if (
			options.preferSelection &&
			this.ui instanceof TuiAltScreen &&
			!this.ui.getCopyOnSelect() &&
			this.ui.hasActiveSelection()
		) {
			await this.ui.copyActiveSelectionToClipboard();
			return;
		}

		const text = this.session.getLastAssistantText();
		if (!text) {
			this.showError("No agent messages to copy yet.");
			return;
		}

		try {
			await copyToClipboard(text);
			if (options.flashConfirmation && this.ui instanceof TuiAltScreen) {
				this.ui.flash("Copied!");
			} else {
				this.showStatus("Copied last agent message to clipboard");
			}
		} catch (error) {
			this.showError(error instanceof Error ? error.message : String(error));
		}
	}

	private handleNameCommand(text: string): void {
		const name = text.replace(/^\/name\s*/, "").trim();
		if (!name) {
			const currentName = this.sessionManager.getSessionName();
			if (currentName) {
				this.chatContainer.addChild(new Spacer(1));
				this.chatContainer.addChild(new Text(theme.fg("dim", `Session name: ${currentName}`), 1, 0));
			} else {
				this.showWarning("Usage: /name <name>");
			}
			this.ui.requestRender();
			return;
		}

		this.session.setSessionName(name);
		const sessionName = this.sessionManager.getSessionName();
		if (sessionName !== name) {
			this.showWarning(`Session name was normalized from ${JSON.stringify(name)} to ${JSON.stringify(sessionName)}`);
		}
		this.chatContainer.addChild(new Spacer(1));
		this.chatContainer.addChild(new Text(theme.fg("dim", `Session name set: ${sessionName ?? name}`), 1, 0));
		this.ui.requestRender();
	}

	/**
	 * `/mcp`: render per-server MCP connection status to the chat. The subtle
	 * footer chip (set by the MCP extension via setStatus) shows only a combined
	 * count of failed servers; this command shows the full per-server detail,
	 * including the error message, on demand.
	 */
	/** Print a plain multi-line block into the transcript. */
	private printInfoBlock(text: string): void {
		this.chatContainer.addChild(new Spacer(1));
		this.chatContainer.addChild(new Text(text, 1, 0));
		this.ui.requestRender();
	}

	/** `/llama`: live llama.cpp server capabilities and loaded model controls. */
	private async handleLlamaCommand(): Promise<void> {
		this.showStatus("Inspecting llama.cpp server…");
		let status: LlamaCppStatus;
		try {
			status = await this.session.getLlamaCppStatus();
		} catch (error) {
			this.clearStatusIndicator();
			this.showError(`llama.cpp status failed: ${error instanceof Error ? error.message : String(error)}`);
			return;
		}
		this.clearStatusIndicator();

		if (!status.reachable) {
			this.printInfoBlock(
				`${theme.bold("llama.cpp")}  ${theme.fg("dim", status.baseUrl)}\n\n` +
					`${theme.fg("error", "Not reachable")}: ${status.error ?? "connection failed"}\n\n` +
					`Start llama-server or set Settings → Local models → llama.cpp address.`,
			);
			return;
		}

		const lines = [`${theme.bold("llama.cpp")}  ${theme.fg("dim", status.baseUrl)}`, ""];
		if (status.buildInfo) lines.push(`${theme.fg("muted", "Build")}      ${status.buildInfo}`);
		if (status.modelPath) lines.push(`${theme.fg("muted", "Model")}      ${status.modelPath}`);
		if (status.contextWindow)
			lines.push(`${theme.fg("muted", "Context")}    ${status.contextWindow.toLocaleString()} tokens`);
		lines.push(`${theme.fg("muted", "Vision")}     ${status.vision ? "yes" : "no"}`);
		lines.push(
			`${theme.fg("muted", "Thinking")}   ${
				status.reasoning
					? `yes (${status.reasoningFormat}${status.thinkingFormat ? `, ${status.thinkingFormat}` : ""})`
					: "no"
			}`,
		);
		lines.push(`${theme.fg("muted", "Tools")}      ${status.supportsTools ? "yes" : "no"}`);
		lines.push(`${theme.fg("muted", "Effort")}     ${status.supportsReasoningEffort ? "yes" : "no"}`);
		lines.push("");

		if (status.models.length === 0) {
			lines.push(theme.fg("dim", "No llama.cpp models registered yet. Run /reload or refresh models."));
		} else {
			lines.push(theme.bold("Models"));
			for (const model of status.models) {
				const thinking = model.reasoning ? model.thinkingLevels.join(", ") : "off";
				const sampling = model.samplingParams
					? `  ${theme.fg(
							"dim",
							Object.entries(model.samplingParams)
								.map(([key, value]) => `${key}=${String(value)}`)
								.join(" "),
						)}`
					: "";
				lines.push(
					`  ${model.id}  ${theme.fg("dim", `${model.contextWindow.toLocaleString()} ctx`)}  ` +
						`${theme.fg("muted", `thinking: ${thinking}`)}${sampling}`,
				);
			}
		}

		this.printInfoBlock(lines.join("\n"));
	}

	/** `/search <text>` — content search across stored session transcripts. */
	private async handleSearchCommand(query: string): Promise<void> {
		const trimmed = query.trim();
		if (!trimmed) {
			this.printInfoBlock(
				`${theme.bold("Search sessions")}\n\nUsage: /search <text>\nSearches message text, session names, and working folders.`,
			);
			return;
		}
		this.showStatus(`Searching sessions for “${trimmed}”…`);
		let hits: Awaited<ReturnType<typeof searchSessions>> = [];
		try {
			hits = await searchSessions(trimmed, { limit: 40 });
		} finally {
			this.clearStatusIndicator();
		}
		if (hits.length === 0) {
			this.printInfoBlock(`No stored session matches ${theme.bold(trimmed)}.`);
			return;
		}
		this.showSelector((done) => {
			const selector = new SessionPickSelectorComponent(
				hits.map((hit, index) => ({
					value: String(index),
					label: hit.session.name?.trim() || (hit.session.firstMessage || "Untitled session").slice(0, 60),
					description: hit.snippet,
				})),
				{
					onSelect: (value) => {
						done();
						const hit = hits[Number(value)];
						if (hit) void this.handleResumeSession(hit.session.path);
					},
					onCancel: () => {
						done();
						this.ui.requestRender();
					},
				},
			);
			return { component: selector, focus: selector };
		});
	}

	private async handleImageCommand(arg: string): Promise<void> {
		const image = this.findLastImage();
		if (!image) {
			this.showWarning("No image in this session yet.");
			return;
		}
		const [subcommand, ...rest] = arg.split(/\s+/).filter(Boolean);
		const extension = extensionForImageMimeType(image.mimeType) ?? "png";
		const defaultPath = path.join(
			this.sessionManager.getCwd(),
			`a-coder-image-${new Date().toISOString().replace(/[:.]/g, "-")}.${extension}`,
		);

		if (!subcommand) {
			const lines = [
				`${theme.bold("Last image")}  ${image.mimeType}${image.path ? ` · ${image.path}` : ""}`,
				theme.fg("dim", "Use /image open, /image save [path], or /image copy."),
			];
			this.printInfoBlock(lines.join("\n"));
			return;
		}

		if (subcommand === "open") {
			const target = image.path && fs.existsSync(image.path) ? image.path : this.saveImage(image, defaultPath);
			if (target) await this.openExternalTarget(target);
			else this.showError("Could not open the image.");
			return;
		}

		if (subcommand === "save") {
			const requested = rest.join(" ").trim();
			const target = requested ? path.resolve(this.sessionManager.getCwd(), requested) : defaultPath;
			const saved = this.saveImage(image, target);
			if (saved) this.showStatus(`Saved image to ${saved}`);
			else this.showError(`Could not save the image to ${target}`);
			return;
		}

		if (subcommand === "copy") {
			let target = image.path;
			if (!target || !fs.existsSync(target)) target = this.saveImage(image, defaultPath) ?? undefined;
			if (!target) {
				this.showError("Could not prepare the image path.");
				return;
			}
			try {
				await copyToClipboard(target);
				this.showStatus(`Copied image path: ${target}`);
			} catch (error) {
				this.showError(`Copy failed: ${error instanceof Error ? error.message : String(error)}`);
			}
			return;
		}

		this.showWarning("Usage: /image [open | save [path] | copy]");
	}

	private findLastImage(): { data?: string; mimeType: string; path?: string } | undefined {
		for (let i = this.session.messages.length - 1; i >= 0; i--) {
			const message = this.session.messages[i];
			if (message.role !== "toolResult") continue;
			const image = message.content.find((block): block is ImageContent => block.type === "image");
			if (!image) continue;
			let imagePath: string | undefined;
			if (message.toolName === "read") {
				for (let j = i - 1; j >= 0; j--) {
					const previous = this.session.messages[j];
					if (previous.role !== "assistant") continue;
					const call = previous.content.find(
						(block) => block.type === "toolCall" && block.id === message.toolCallId,
					);
					if (call?.type === "toolCall" && typeof call.arguments.path === "string") {
						imagePath = path.isAbsolute(call.arguments.path)
							? call.arguments.path
							: path.resolve(this.sessionManager.getCwd(), call.arguments.path);
						break;
					}
				}
			}
			return { data: image.data, mimeType: image.mimeType, path: imagePath };
		}
		return undefined;
	}

	private saveImage(image: { data?: string; mimeType: string; path?: string }, target: string): string | undefined {
		try {
			fs.mkdirSync(path.dirname(target), { recursive: true });
			if (image.path && path.resolve(image.path) === path.resolve(target) && fs.existsSync(image.path)) {
				return target;
			}
			if (image.path && fs.existsSync(image.path)) {
				fs.copyFileSync(image.path, target);
			} else if (image.data) {
				fs.writeFileSync(target, Buffer.from(image.data, "base64"));
			} else {
				return undefined;
			}
			return target;
		} catch {
			return undefined;
		}
	}

	private async handleOpenCommand(arg: string): Promise<void> {
		const trimmed = arg.trim();
		if (trimmed && trimmed !== "external" && trimmed !== "-e") {
			await this.openExternalTarget(trimmed);
			return;
		}

		const artifact = this.getLastToolOutput();
		if (!artifact) {
			this.showWarning("No tool output yet. Use /open <path>.");
			return;
		}

		if (trimmed) {
			const target = this.resolveToolArtifactPath(artifact);
			if (!target) {
				this.showWarning(`The last ${artifact.toolName} result has no file path to open.`);
				return;
			}
			await this.openExternalTarget(target);
			return;
		}

		const target = this.resolveToolArtifactPath(artifact);
		if (target && this.isImagePath(target)) {
			await this.openExternalTarget(target);
			return;
		}

		const text = target ? this.readPagerFile(target) : this.toolOutputText(artifact);
		if (!text.trim()) {
			this.showWarning("The last tool result has no text to show.");
			return;
		}
		this.showOutputPager(`${artifact.toolName} output`, text, target);
	}

	private getLastToolOutput(): LastToolOutput | undefined {
		if (this.lastToolOutput) return this.lastToolOutput;
		for (let i = this.session.messages.length - 1; i >= 0; i--) {
			const message = this.session.messages[i];
			if (message.role !== "toolResult") continue;
			const toolName = (message as { toolName?: unknown }).toolName;
			if (typeof toolName !== "string") continue;
			return {
				toolName,
				args: {},
				result: { content: message.content as LastToolOutput["result"]["content"], details: message.details },
			};
		}
		return undefined;
	}

	private resolveToolArtifactPath(artifact: LastToolOutput): string | undefined {
		const details = artifact.result.details as { fullOutputPath?: unknown } | undefined;
		if (typeof details?.fullOutputPath === "string" && details.fullOutputPath) {
			return details.fullOutputPath;
		}
		const argPath = artifact.args.path;
		if (typeof argPath === "string" && argPath) {
			return path.isAbsolute(argPath) ? argPath : path.resolve(this.sessionManager.getCwd(), argPath);
		}
		return undefined;
	}

	private toolOutputText(artifact: LastToolOutput): string {
		return (artifact.result.content ?? [])
			.filter((block) => block.type === "text" && typeof block.text === "string")
			.map((block) => block.text as string)
			.join("\n");
	}

	private readPagerFile(filePath: string): string {
		try {
			const stat = fs.statSync(filePath);
			if (!stat.isFile()) return "";
			if (stat.size > 2_000_000) {
				const fd = fs.openSync(filePath, "r");
				try {
					const buffer = Buffer.alloc(2_000_000);
					const read = fs.readSync(fd, buffer, 0, buffer.length, 0);
					return `${buffer.subarray(0, read).toString("utf8")}\n\n[truncated: file is ${(stat.size / 1024 / 1024).toFixed(1)} MB; showing the first 2 MB]`;
				} finally {
					fs.closeSync(fd);
				}
			}
			return fs.readFileSync(filePath, "utf8");
		} catch {
			return "";
		}
	}

	private isImagePath(filePath: string): boolean {
		return /\.(avif|bmp|gif|jpe?g|png|tiff?|webp)$/i.test(filePath);
	}

	private async openExternalTarget(target: string): Promise<void> {
		const opened = await this.openPathInExternalEditor(target);
		if (opened) this.showStatus(`Opened ${target}`);
		else this.showError(`Could not open ${target}`);
	}

	private showOutputPager(title: string, text: string, sourcePath: string | undefined): void {
		this.hideTranscriptOverlay();
		this.hideOutputPager();
		const width = Math.max(20, this.ui.terminal.columns - 1);
		const sourceLines = stripAnsi(text).replace(/\r/g, "").split("\n");
		const maxLines = 20_000;
		const lines: string[] = [];
		for (const line of sourceLines.slice(0, maxLines)) {
			if (line.length === 0) {
				lines.push("");
				continue;
			}
			lines.push(...wrapTextWithAnsi(theme.fg("toolOutput", line), width));
		}
		if (sourceLines.length > maxLines) {
			lines.push(
				theme.fg(
					"warning",
					`[showing ${maxLines.toLocaleString()} of ${sourceLines.length.toLocaleString()} lines]`,
				),
			);
		}

		this.pagerOverlay = new TranscriptOverlayComponent({
			tui: this.ui,
			title,
			lines,
			onCopy: (plain) => {
				void copyToClipboard(plain)
					.then(() => this.showStatus(`Copied ${plain.length.toLocaleString()} characters`))
					.catch((error) =>
						this.showError(`Copy failed: ${error instanceof Error ? error.message : String(error)}`),
					);
			},
			onOpenExternal: sourcePath
				? () => {
						this.hideOutputPager();
						void this.openExternalTarget(sourcePath);
					}
				: undefined,
			onClose: () => this.hideOutputPager(),
		});
		this.pagerOverlayHandle = this.ui.showOverlay(this.pagerOverlay, {
			width: "100%",
			row: 0,
			col: 0,
		});
		this.ui.setFocus(this.pagerOverlay);
		this.ui.requestRender();
	}

	private hideOutputPager(): void {
		this.pagerOverlay?.dispose();
		this.pagerOverlayHandle?.hide();
		this.pagerOverlayHandle = undefined;
		this.pagerOverlay = undefined;
		if (!this.transcriptOverlayHandle) this.ui.setFocus(this.editor);
		this.ui.requestRender();
	}

	/** `/skills` — loaded skills, conflict actions, and a winner/loser report. */
	private async handleSkillsCommand(arg: string): Promise<void> {
		const result = this.session.resourceLoader.getSkills();
		const sourceInfos = new Map<string, SourceInfo>();
		for (const skill of result.skills) {
			if (skill.sourceInfo) sourceInfos.set(skill.filePath, skill.sourceInfo);
		}

		const collisions = new Map<string, ResourceDiagnostic[]>();
		const warnings: ResourceDiagnostic[] = [];
		for (const diagnostic of result.diagnostics) {
			if (diagnostic.type === "collision" && diagnostic.collision) {
				const list = collisions.get(diagnostic.collision.name) ?? [];
				list.push(diagnostic);
				collisions.set(diagnostic.collision.name, list);
			} else if (diagnostic.type !== "collision") {
				warnings.push(diagnostic);
			}
		}

		const [subcommand, ...rest] = arg.split(/\s+/).filter(Boolean);
		if (subcommand === "disabled") {
			const paths = this.settingsManager.getDisabledSkills();
			const lines = [`${theme.bold("Disabled skills")}  ${theme.fg("dim", `${paths.length} hidden`)}`];
			if (paths.length === 0) lines.push("", "No skills are disabled.");
			else for (const entry of paths) lines.push(`  ${entry}`);
			lines.push("", theme.fg("dim", "Use /skills enable <path> to restore one."));
			this.printInfoBlock(lines.join("\n"));
			return;
		}
		if (subcommand === "enable") {
			const target = rest.join(" ").trim();
			if (!target) {
				this.showWarning("Usage: /skills enable <path>");
				return;
			}
			this.settingsManager.removeDisabledSkill(target);
			this.printInfoBlock(
				`Enabled ${theme.bold(target)}\n${theme.fg("dim", "Run /reload to apply the skill index.")}`,
			);
			return;
		}
		if (subcommand === "disable" || subcommand === "open") {
			const skipped = rest[rest.length - 1] === "skipped";
			const name = (skipped ? rest.slice(0, -1) : rest).join(" ").trim();
			const list = name ? collisions.get(name) : undefined;
			const collision = list?.[0]?.collision;
			if (!collision) {
				this.showWarning(
					name
						? `No conflict named "${name}". Use /skills conflicts to list names.`
						: `Usage: /skills ${subcommand} <name>${subcommand === "open" ? " [skipped]" : ""}`,
				);
				return;
			}
			if (subcommand === "open") {
				const target = skipped ? collision.loserPath : collision.winnerPath;
				await this.openExternalTarget(target);
				return;
			}
			this.settingsManager.addDisabledSkill(collision.loserPath);
			this.printInfoBlock(
				`Disabled ${theme.bold(collision.name)} duplicate\n  ${collision.loserPath}\n${theme.fg("dim", "Run /reload to apply; /skills disabled lists hidden paths.")}`,
			);
			return;
		}

		const filter = arg.startsWith("conflicts")
			? arg.slice("conflicts".length).trim().toLowerCase()
			: arg.toLowerCase();
		const names = [...collisions.keys()]
			.filter((name) => !filter || name.toLowerCase().includes(filter))
			.sort((a, b) => a.localeCompare(b));
		const shown = names.slice(0, 25);
		const parts = [`${result.skills.length} loaded`];
		if (collisions.size > 0) parts.push(`${collisions.size} name collision${collisions.size === 1 ? "" : "s"}`);
		if (warnings.length > 0) parts.push(`${warnings.length} warning${warnings.length === 1 ? "" : "s"}`);
		const lines = [`${theme.bold("Skills")}  ${theme.fg("dim", parts.join(" · "))}`];

		if (shown.length === 0) {
			lines.push("", filter ? `No conflicts match "${filter}".` : "No skill name conflicts.");
		} else {
			lines.push("");
			for (const name of shown) {
				const list = collisions.get(name) ?? [];
				const first = list[0]?.collision;
				if (!first) continue;
				lines.push(theme.fg("warning", `"${name}"`));
				lines.push(
					`  ${theme.fg("success", "✓")} ${this.formatPathWithSource(first.winnerPath, this.findSourceInfoForPath(first.winnerPath, sourceInfos))}`,
				);
				for (const diagnostic of list) {
					if (!diagnostic.collision) continue;
					lines.push(
						`  ${theme.fg("warning", "✗")} ${this.formatPathWithSource(diagnostic.collision.loserPath, this.findSourceInfoForPath(diagnostic.collision.loserPath, sourceInfos))} ${theme.fg("dim", "(skipped)")}`,
					);
				}
			}
			if (names.length > shown.length) {
				lines.push(theme.fg("dim", `+${names.length - shown.length} more; /skills conflicts <name>`));
			}
			lines.push(
				"",
				theme.fg(
					"dim",
					"Resolve: /skills open <name> [skipped] · /skills disable <name> · /skills disabled · then /reload.",
				),
			);
		}

		if (warnings.length > 0) {
			lines.push("", theme.fg("warning", "Warnings"));
			for (const warning of warnings.slice(0, 5)) {
				const where = warning.path
					? `${this.formatPathWithSource(warning.path, this.findSourceInfoForPath(warning.path, sourceInfos))}: `
					: "";
				lines.push(`  ${where}${warning.message}`);
			}
			if (warnings.length > 5) lines.push(theme.fg("dim", `+${warnings.length - 5} more`));
		}

		this.printInfoBlock(lines.join("\n"));
	}

	/** `/sessions` — store stats; archive/compact maintenance. */
	private async handleSessionsCommand(arg: string): Promise<void> {
		if (arg === "compact" || arg === "compact apply") {
			const apply = arg.endsWith(" apply");
			if (apply) {
				const confirmed = await this.showExtensionConfirm(
					"Compact session files?",
					"Rewrites oversized files, dropping only redundant metadata entries. Originals are copied to .trash first.",
				);
				if (!confirmed) return;
			}
			try {
				const report = compactSessionStore({
					activePath: this.sessionManager.getSessionFile(),
					apply,
				});
				const lines = [
					theme.bold(apply ? "Sessions compacted" : "Session compaction (dry run)"),
					"",
					`Scanned: ${report.scanned}`,
					`Candidates: ${report.candidates}`,
					`Entries: -${report.entriesDropped}`,
					`Size: ${formatBytes(report.bytesBefore)} → ${formatBytes(report.bytesAfter)} (saved ${formatBytes(report.bytesSaved)})`,
				];
				if (apply) {
					lines.push(`Originals: ${report.trashPaths.length} copied to ${report.dir}/.trash`);
				} else {
					lines.push("", theme.fg("dim", "Apply with: /sessions compact apply"));
				}
				this.printInfoBlock(lines.join("\n"));
			} catch (e) {
				this.printInfoBlock(`Compaction failed: ${e instanceof Error ? e.message : String(e)}`);
			}
			return;
		}

		if (arg === "archive") {
			let sessions: Awaited<ReturnType<typeof SessionManager.listAll>> = [];
			try {
				sessions = await SessionManager.listAll();
			} catch (e) {
				this.printInfoBlock(`Could not list sessions: ${e instanceof Error ? e.message : String(e)}`);
				return;
			}
			const sorted = [...sessions].sort((a, b) => b.modified.getTime() - a.modified.getTime());
			if (sorted.length === 0) {
				this.printInfoBlock("No stored sessions to archive.");
				return;
			}
			const activePath = this.sessionManager.getSessionFile();
			this.showSelector((done) => {
				const selector = new SessionPickSelectorComponent(
					sorted.map((session) => ({
						value: session.path,
						label: session.name?.trim() || (session.firstMessage || "Untitled session").slice(0, 60),
						description: `${session.modified.toLocaleDateString()} · ${session.cwd.split(/[/\\]/).filter(Boolean).at(-1) ?? session.cwd}`,
					})),
					{
						onSelect: (path) => {
							done();
							void (async () => {
								if (path === activePath) {
									this.printInfoBlock("Cannot archive the open session — switch to another session first.");
									return;
								}
								const confirmed = await this.showExtensionConfirm(
									"Archive this session?",
									"It moves to the sessions .trash folder and can be restored from there.",
								);
								if (!confirmed) return;
								try {
									const { trashPath } = archiveSessionFile(path, { activePath });
									this.printInfoBlock(`Archived to ${trashPath}`);
								} catch (e) {
									this.printInfoBlock(`Archive failed: ${e instanceof Error ? e.message : String(e)}`);
								}
							})();
						},
						onCancel: () => {
							done();
							this.ui.requestRender();
						},
					},
				);
				return { component: selector, focus: selector };
			});
			return;
		}

		const stats = getSessionStoreStats();
		const lines: string[] = [
			theme.bold("Sessions"),
			"",
			`Stored: ${stats.count}`,
			`Size: ${formatBytes(stats.totalBytes)}`,
			`Folder: ${theme.fg("dim", stats.dir)}`,
		];
		if (stats.newest) {
			lines.push(`Newest: ${stats.newest.modified.toLocaleString()}`);
		}
		if (stats.oldest) {
			lines.push(`Oldest: ${stats.oldest.modified.toLocaleString()}`);
		}
		if (stats.largest.length > 0) {
			lines.push("", theme.bold("Largest"));
			for (const item of stats.largest) {
				lines.push(`  ${formatBytes(item.bytes).padStart(8)}  ${theme.fg("dim", item.path)}`);
			}
		}
		lines.push("", theme.fg("dim", "Archive one: /sessions archive   ·   Search transcripts: /search <text>"));
		this.printInfoBlock(lines.join("\n"));
	}

	private async handleMcpCommand(arg = ""): Promise<void> {
		const trimmed = arg.trim();
		if (trimmed === "connect" || trimmed.startsWith("connect ")) {
			await this.handleMcpConnect(trimmed.slice("connect".length).trim());
			return;
		}
		if (trimmed === "disconnect" || trimmed.startsWith("disconnect ")) {
			await this.handleMcpDisconnect(trimmed.slice("disconnect".length).trim());
			return;
		}
		if (trimmed === "reconnect" || trimmed.startsWith("reconnect ")) {
			const name = trimmed.slice("reconnect".length).trim() || undefined;
			this.showStatus(`Reconnecting ${name ?? "MCP servers"}…`);
			const result = await reconnectMcpServer(name);
			this.clearStatusIndicator();
			this.printInfoBlock(
				result.ok
					? `Reconnected ${name ?? "MCP servers"}.`
					: `Reconnect failed${name ? ` for ${name}` : ""}: ${result.error ?? "unknown error"}`,
			);
			this.showMcpMenu();
			return;
		}
		this.showMcpMenu();
	}

	/** Snapshot for the menu: configured servers joined with live connection state. */
	private getMcpMenuServers(): McpMenuServer[] {
		const states = new Map(getMcpServerStates().map((state) => [state.name, state]));
		const tools = this.session.getAllTools();
		return this.settingsManager.getMcpServers(this.session.surface).map((config) => {
			const prefix = firstClassToolPrefix(config.name);
			return {
				config: config as McpServerWithSource,
				state: states.get(config.name),
				toolCount: tools.filter((tool) => tool.name.startsWith(prefix)).length,
				credentialState: getMcpOAuthCredentialState(config.name),
			};
		});
	}

	private showMcpMenu(): void {
		const servers = this.getMcpMenuServers();
		this.showSelector((done) => {
			const component = new McpMenuComponent(servers, {
				onOpenServer: (server) => {
					done();
					this.showMcpServerMenu(server);
				},
				onAdd: () => {
					done();
					this.showMcpServerForm("add");
				},
				onCatalog: () => {
					done();
					this.showMcpCatalog();
				},
				onSettings: () => {
					done();
					void this.openMcpSettings();
				},
				onReconnectAll: () => {
					done();
					void this.reconnectAllMcp();
				},
				onCancel: () => {
					done();
					this.ui.requestRender();
				},
			});
			return { component, focus: component };
		});
	}

	private showMcpServerMenu(server: McpMenuServer): void {
		// Re-read so status, tool count and OAuth state reflect the last action.
		const fresh = this.getMcpMenuServers().find((entry) => entry.config.name === server.config.name) ?? server;
		this.showSelector((done) => {
			const component = new McpServerMenuComponent(
				fresh,
				(action) => {
					done();
					void this.handleMcpServerAction(fresh, action);
				},
				() => {
					done();
					this.showMcpMenu();
				},
			);
			return { component, focus: component };
		});
	}

	private showMcpTools(server: McpMenuServer): void {
		const tools = this.session.getAllTools();
		this.showSelector((done) => {
			const component = new McpToolsComponent(server, tools, () => {
				done();
				this.showMcpServerMenu(server);
			});
			return { component, focus: component };
		});
	}

	private showMcpCatalog(): void {
		const installed = new Set(this.settingsManager.getMcpServers().map((server) => server.name));
		this.showSelector((done) => {
			const component = new McpCatalogComponent(
				installed,
				(entry) => {
					done();
					void this.addMcpCatalogEntry(entry);
				},
				() => {
					done();
					this.showMcpMenu();
				},
			);
			return { component, focus: component };
		});
	}

	private showMcpServerForm(
		mode: "add" | "edit",
		server?: McpMenuServer,
		initial?: Partial<McpServerFormValues>,
		error?: string,
	): void {
		const values: Partial<McpServerFormValues> | undefined =
			initial ??
			(server
				? {
						name: server.config.name,
						transport: server.config.transport,
						commandOrUrl: server.config.commandOrUrl,
						argsText: server.config.args?.join(" ") ?? "",
						description: server.config.description ?? "",
						enabled: !server.config.disabled,
						oauth: Boolean(server.config.oauth),
						scope: server.config.source === "project" ? "project" : "global",
					}
				: undefined);
		this.showSelector((done) => {
			const component = new McpServerFormComponent({
				mode,
				initial: values,
				canUseProject: this.settingsManager.isProjectTrusted(),
				initialError: error,
				onSubmit: (formValues) => {
					done();
					void this.saveMcpServerForm(mode, server, formValues);
				},
				onCancel: () => {
					done();
					this.showMcpMenu();
				},
			});
			return { component, focus: component };
		});
	}

	/** Build a settings entry from the form, preserving advanced fields on edit. */
	private buildMcpServerConfig(values: McpServerFormValues, base?: McpServerConfig): McpServerConfig {
		const { source: _source, ...rest } = (base ?? {}) as McpServerWithSource;
		const config: McpServerConfig = {
			...rest,
			name: values.name.trim(),
			transport: values.transport,
			commandOrUrl: values.commandOrUrl.trim(),
		};
		const description = values.description.trim();
		if (description) config.description = description;
		else delete config.description;
		if (values.transport === "stdio") {
			const args = splitArgs(values.argsText);
			if (args.length > 0) config.args = args;
			else delete config.args;
			delete config.headers;
			delete config.oauth;
		} else {
			// args/env/cwd belong to a stdio process; keeping them on an HTTP entry
			// would only confuse the next edit.
			delete config.args;
			delete config.env;
			delete config.cwd;
			if (values.oauth) config.oauth = true;
			else delete config.oauth;
		}
		if (values.enabled) delete config.disabled;
		else config.disabled = true;
		return config;
	}

	private async saveMcpServerForm(
		mode: "add" | "edit",
		server: McpMenuServer | undefined,
		values: McpServerFormValues,
	): Promise<void> {
		if (this.session.isStreaming) {
			this.showError("Wait for the current turn to finish before changing MCP servers.");
			this.showMcpMenu();
			return;
		}
		const name = values.name.trim();
		if (mode === "add" && this.settingsManager.getMcpServers().some((entry) => entry.name === name)) {
			this.showMcpServerForm("add", undefined, { ...values, name }, `An MCP server named "${name}" already exists.`);
			return;
		}
		const scope = mode === "edit" ? (server?.config.source ?? "global") : values.scope;
		const source =
			scope === "project" ? this.settingsManager.getProjectMcpServers() : this.settingsManager.getGlobalMcpServers();
		let next: McpServerConfig[];
		if (mode === "add") {
			next = [...source, this.buildMcpServerConfig(values)];
		} else {
			const index = source.findIndex((entry) => entry.name === server?.config.name);
			if (index === -1) {
				this.showError(`Could not find ${server?.config.name ?? "the server"} in ${scope} settings.`);
				this.showMcpMenu();
				return;
			}
			next = [...source];
			next[index] = this.buildMcpServerConfig(values, source[index]);
		}
		try {
			this.persistMcpServers(scope, next);
		} catch (error) {
			this.showError(`Could not save MCP settings: ${error instanceof Error ? error.message : String(error)}`);
			this.showMcpMenu();
			return;
		}
		await this.reloadMcpServers(`${mode === "add" ? "Added" : "Updated"} ${name}.`);
		this.showMcpMenu();
	}

	private persistMcpServers(scope: "global" | "project", servers: McpServerConfig[]): void {
		if (scope === "project") this.settingsManager.setProjectMcpServers(servers);
		else this.settingsManager.setMcpServers(servers);
	}

	private async reloadMcpServers(message: string): Promise<void> {
		this.showStatus("Reloading MCP servers…");
		try {
			await this.session.reload();
			this.clearStatusIndicator();
			this.printInfoBlock(message);
		} catch (error) {
			this.clearStatusIndicator();
			this.showError(`Saved, but the reload failed: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	private async handleMcpServerAction(server: McpMenuServer, action: McpServerAction): Promise<void> {
		const name = server.config.name;
		if (action === "back") {
			this.showMcpMenu();
			return;
		}
		if (action === "tools") {
			this.showMcpTools(server);
			return;
		}
		if (action === "signin") {
			await this.handleMcpConnect(name);
			this.showMcpMenu();
			return;
		}
		if (action === "signout") {
			await this.handleMcpDisconnect(name);
			this.showMcpMenu();
			return;
		}
		if (action === "reconnect") {
			this.showStatus(`Reconnecting ${name}…`);
			const result = await reconnectMcpServer(name);
			this.clearStatusIndicator();
			this.printInfoBlock(
				result.ok ? `Reconnected ${name}.` : `Reconnect failed for ${name}: ${result.error ?? "unknown error"}`,
			);
			this.showMcpServerMenu(server);
			return;
		}
		if (action === "edit") {
			this.showMcpServerForm("edit", server);
			return;
		}
		if (this.session.isStreaming) {
			this.showError("Wait for the current turn to finish before changing MCP servers.");
			this.showMcpMenu();
			return;
		}
		const scope = server.config.source === "project" ? "project" : "global";
		const source =
			scope === "project" ? this.settingsManager.getProjectMcpServers() : this.settingsManager.getGlobalMcpServers();
		if (action === "enable" || action === "disable") {
			const next = source.map((entry) => {
				if (entry.name !== name) return entry;
				const copy = { ...entry };
				if (action === "disable") copy.disabled = true;
				else delete copy.disabled;
				return copy;
			});
			try {
				this.persistMcpServers(scope, next);
			} catch (error) {
				this.showError(`Could not save MCP settings: ${error instanceof Error ? error.message : String(error)}`);
				this.showMcpMenu();
				return;
			}
			await this.reloadMcpServers(`${action === "enable" ? "Enabled" : "Disabled"} ${name}.`);
			this.showMcpMenu();
			return;
		}
		if (action === "remove") {
			const next = source.filter((entry) => entry.name !== name);
			try {
				this.persistMcpServers(scope, next);
			} catch (error) {
				this.showError(`Could not save MCP settings: ${error instanceof Error ? error.message : String(error)}`);
				this.showMcpMenu();
				return;
			}
			await this.reloadMcpServers(`Removed ${name}.`);
			this.showMcpMenu();
		}
	}

	private async addMcpCatalogEntry(entry: McpAppCatalogEntry): Promise<void> {
		if (this.session.isStreaming) {
			this.showError("Wait for the current turn to finish before adding MCP servers.");
			this.showMcpMenu();
			return;
		}
		if (this.settingsManager.getMcpServers().some((server) => server.name === entry.name)) {
			this.showError(`${entry.title} is already configured.`);
			this.showMcpCatalog();
			return;
		}
		const next = [...this.settingsManager.getGlobalMcpServers(), { ...entry.config, disabled: false }];
		try {
			this.settingsManager.setMcpServers(next);
		} catch (error) {
			this.showError(`Could not save MCP settings: ${error instanceof Error ? error.message : String(error)}`);
			this.showMcpMenu();
			return;
		}
		await this.reloadMcpServers(`Added ${entry.title}.`);
		this.showMcpMenu();
	}

	private async reconnectAllMcp(): Promise<void> {
		this.showStatus("Reconnecting MCP servers…");
		const result = await reconnectMcpServer();
		this.clearStatusIndicator();
		this.printInfoBlock(
			result.ok ? "Reconnected MCP servers." : `Reconnect failed: ${result.error ?? "unknown error"}`,
		);
		this.showMcpMenu();
	}

	private async openMcpSettings(): Promise<void> {
		const settingsPath = path.join(getAgentDir(), "settings.json");
		const opened = await this.openPathInExternalEditor(settingsPath);
		if (!opened) {
			this.showMcpMenu();
			return;
		}
		await this.reloadMcpServers("Settings saved; MCP servers reloaded.");
		this.showMcpMenu();
	}

	/** `/mcp connect <server>` — browser OAuth for an HTTP/SSE MCP server. */
	private async handleMcpConnect(name: string): Promise<void> {
		if (!name) {
			this.printInfoBlock("Usage: /mcp connect <server>");
			return;
		}
		if (this.session.isStreaming) {
			this.showError("Wait for the current turn to finish before starting MCP OAuth.");
			return;
		}
		const server = this.session.settingsManager
			.getMcpServers(this.session.surface)
			.find((entry) => entry.name === name && entry.transport !== "stdio" && entry.oauth);
		if (!server) {
			this.showError(`No OAuth-enabled HTTP/SSE MCP server named "${name}".`);
			return;
		}
		if (server.disabled) {
			this.showError(`MCP server "${name}" is disabled. Enable it in settings.json first.`);
			return;
		}

		this.showStatus(`Starting OAuth for ${name}…`);
		try {
			await startMcpOAuthFlow(server, (event) => {
				this.printInfoBlock(
					`${theme.bold(`Sign in to ${name}`)}\n\n${event.url}\n\n${theme.fg("dim", "The browser should open automatically. Waiting for the callback…")}`,
				);
				openBrowser(event.url);
				this.showStatus(`Waiting for ${name} sign-in…`);
			});
			this.showStatus(`Reconnecting ${name}…`);
			let result = await reconnectMcpServer(name);
			if (!result.ok) {
				await this.session.reload();
				result = await reconnectMcpServer(name);
			}
			this.clearStatusIndicator();
			if (result.ok) {
				this.printInfoBlock(`${theme.fg("success", `Signed in to ${name}.`)}`);
			} else {
				this.showError(`Signed in, but ${name} did not reconnect: ${result.error ?? "unknown error"}`);
			}
		} catch (error) {
			this.clearStatusIndicator();
			this.showError(`OAuth failed for ${name}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	/** `/mcp disconnect <server>` — remove stored OAuth and reconnect. */
	private async handleMcpDisconnect(name: string): Promise<void> {
		if (!name) {
			this.printInfoBlock("Usage: /mcp disconnect <server>");
			return;
		}
		if (this.session.isStreaming) {
			this.showError("Wait for the current turn to finish before changing MCP credentials.");
			return;
		}
		clearMcpOAuth(name);
		this.showStatus(`Removed OAuth credentials for ${name}; reloading…`);
		try {
			await this.session.reload();
			this.clearStatusIndicator();
			this.printInfoBlock(`Removed OAuth credentials for ${name}.`);
		} catch (error) {
			this.clearStatusIndicator();
			this.showError(`Could not reload after sign-out: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	/** Print an office block into the chat transcript. */
	private printOfficeText(text: string): void {
		this.chatContainer.addChild(new Spacer(1));
		this.chatContainer.addChild(new Text(text, 1, 0));
		this.ui.requestRender();
	}

	/** Print a cron block into the chat transcript. */
	private printCronText(text: string): void {
		this.printOfficeText(text);
	}

	private handleSessionCommand(): void {
		const stats = this.session.getSessionStats();
		const sessionName = this.sessionManager.getSessionName();

		let info = `${theme.bold("Session Info")}\n\n`;
		if (sessionName) {
			info += `${theme.fg("dim", "Name:")} ${sessionName}\n`;
		}
		info += `${theme.fg("dim", "File:")} ${stats.sessionFile ?? "In-memory"}\n`;
		info += `${theme.fg("dim", "ID:")} ${stats.sessionId}\n\n`;
		info += `${theme.bold("Messages")}\n`;
		info += `${theme.fg("dim", "User:")} ${stats.userMessages}\n`;
		info += `${theme.fg("dim", "Assistant:")} ${stats.assistantMessages}\n`;
		info += `${theme.fg("dim", "Tool Calls:")} ${stats.toolCalls}\n`;
		info += `${theme.fg("dim", "Tool Results:")} ${stats.toolResults}\n`;
		info += `${theme.fg("dim", "Total:")} ${stats.totalMessages}\n\n`;
		info += `${theme.bold("Tokens")}\n`;
		info += `${theme.fg("dim", "Input:")} ${stats.tokens.input.toLocaleString()}\n`;
		info += `${theme.fg("dim", "Output:")} ${stats.tokens.output.toLocaleString()}\n`;
		if (stats.tokens.cacheRead > 0) {
			info += `${theme.fg("dim", "Cache Read:")} ${stats.tokens.cacheRead.toLocaleString()}\n`;
		}
		if (stats.tokens.cacheWrite > 0) {
			info += `${theme.fg("dim", "Cache Write:")} ${stats.tokens.cacheWrite.toLocaleString()}\n`;
		}
		info += `${theme.fg("dim", "Total:")} ${stats.tokens.total.toLocaleString()}\n`;

		if (stats.cost > 0) {
			info += `\n${theme.bold("Cost")}\n`;
			info += `${theme.fg("dim", "Total:")} ${stats.cost.toFixed(4)}`;
		}

		this.chatContainer.addChild(new Spacer(1));
		this.chatContainer.addChild(new Text(info, 1, 0));
		this.ui.requestRender();
	}

	/** Render a slash command's pre-formatted output block in the chat. */
	private addCommandOutput(lines: string[]): void {
		this.chatContainer.addChild(new Spacer(1));
		this.chatContainer.addChild(new Text(lines.join("\n"), 1, 0));
		this.ui.requestRender();
	}

	/** `/usage` — Ollama Cloud account usage and balance. */
	private async handleUsageCommand(arg?: string): Promise<void> {
		const parsed = parseCloudUsageArgs(arg);
		if ("error" in parsed) {
			this.showStatus(parsed.error);
			return;
		}
		try {
			const report = await this.session.getCloudUsage(parsed);
			this.addCommandOutput(formatCloudUsage(report));
		} catch (error) {
			this.showError(error instanceof Error ? error.message : String(error));
		}
	}

	/** `/context` — context-window breakdown (system prompt / tools / history / free). */
	private handleContextCommand(): void {
		const model = this.session.model;
		const contextWindow = model?.contextWindow ?? 0;
		if (!model || contextWindow <= 0) {
			this.addCommandOutput(["Context usage unknown — no model with a known context window is selected."]);
			return;
		}
		const systemPrompt = this.session.systemPrompt;
		const tools = this.session.agent.state.tools ?? [];
		const toolsJson = JSON.stringify(
			tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })),
		);
		const messages = this.sessionManager.buildContextEntries().flatMap(sessionEntryToContextMessages);
		const historyTokens = estimateContextTokens(messages).tokens;
		this.addCommandOutput(
			buildContextBreakdownLines({ modelId: model.id, contextWindow, systemPrompt, toolsJson, historyTokens }),
		);
	}

	/** `/diff [n]` — working-tree changes + file-history edits for the last n turns. */
	private async handleDiffCommand(turns: number): Promise<void> {
		const lines = await runDiffCommand({
			session: this.session,
			cwd: this.sessionManager.getCwd(),
			turns,
		});
		this.addCommandOutput(lines);
	}

	private handleChangelogCommand(): void {
		const changelogPath = getChangelogPath();
		const allEntries = parseChangelog(changelogPath);

		const changelogMarkdown =
			allEntries.length > 0
				? allEntries
						.reverse()
						.map((e) => normalizeChangelogLinks(e.content, e))
						.join("\n\n")
				: "No changelog entries found.";

		this.chatContainer.addChild(new Spacer(1));
		this.chatContainer.addChild(new DynamicBorder());
		this.chatContainer.addChild(new Text(theme.bold(theme.fg("accent", "What's New")), 1, 0));
		this.chatContainer.addChild(new Spacer(1));
		this.chatContainer.addChild(new Markdown(changelogMarkdown, 1, 1, this.getMarkdownThemeWithSettings()));
		this.chatContainer.addChild(new DynamicBorder());
		this.ui.requestRender();
	}

	/**
	 * Get capitalized display string for an app keybinding action.
	 */
	private getAppKeyDisplay(action: AppKeybinding): string {
		return keyDisplayText(action);
	}

	/**
	 * Get capitalized display string for an editor keybinding action.
	 */
	private getEditorKeyDisplay(action: Keybinding): string {
		return keyDisplayText(action);
	}

	private handleHotkeysCommand(): void {
		// Navigation keybindings
		const cursorUp = this.getEditorKeyDisplay("tui.editor.cursorUp");
		const cursorDown = this.getEditorKeyDisplay("tui.editor.cursorDown");
		const cursorLeft = this.getEditorKeyDisplay("tui.editor.cursorLeft");
		const cursorRight = this.getEditorKeyDisplay("tui.editor.cursorRight");
		const cursorWordLeft = this.getEditorKeyDisplay("tui.editor.cursorWordLeft");
		const cursorWordRight = this.getEditorKeyDisplay("tui.editor.cursorWordRight");
		const cursorLineStart = this.getEditorKeyDisplay("tui.editor.cursorLineStart");
		const cursorLineEnd = this.getEditorKeyDisplay("tui.editor.cursorLineEnd");
		const jumpForward = this.getEditorKeyDisplay("tui.editor.jumpForward");
		const jumpBackward = this.getEditorKeyDisplay("tui.editor.jumpBackward");
		const pageUp = this.getEditorKeyDisplay("tui.editor.pageUp");
		const pageDown = this.getEditorKeyDisplay("tui.editor.pageDown");

		// Editing keybindings
		const submit = this.getEditorKeyDisplay("tui.input.submit");
		const newLine = this.getEditorKeyDisplay("tui.input.newLine");
		const deleteWordBackward = this.getEditorKeyDisplay("tui.editor.deleteWordBackward");
		const deleteWordForward = this.getEditorKeyDisplay("tui.editor.deleteWordForward");
		const deleteToLineStart = this.getEditorKeyDisplay("tui.editor.deleteToLineStart");
		const deleteToLineEnd = this.getEditorKeyDisplay("tui.editor.deleteToLineEnd");
		const yank = this.getEditorKeyDisplay("tui.editor.yank");
		const yankPop = this.getEditorKeyDisplay("tui.editor.yankPop");
		const undo = this.getEditorKeyDisplay("tui.editor.undo");
		const tab = this.getEditorKeyDisplay("tui.input.tab");

		// App keybindings
		const help = this.getAppKeyDisplay("app.help");
		const interrupt = this.getAppKeyDisplay("app.interrupt");
		const clear = this.getAppKeyDisplay("app.clear");
		const exit = this.getAppKeyDisplay("app.exit");
		const suspend = this.getAppKeyDisplay("app.suspend");
		const cycleThinkingLevel = this.getAppKeyDisplay("app.thinking.cycle");
		const cycleModelForward = this.getAppKeyDisplay("app.model.cycleForward");
		const selectModel = this.getAppKeyDisplay("app.model.select");
		const expandTools = this.getAppKeyDisplay("app.tools.expand");
		const toggleThinking = this.getAppKeyDisplay("app.thinking.toggle");
		const externalEditor = this.getAppKeyDisplay("app.editor.external");
		const cycleModelBackward = this.getAppKeyDisplay("app.model.cycleBackward");
		const followUp = this.getAppKeyDisplay("app.message.followUp");
		const dequeue = this.getAppKeyDisplay("app.message.dequeue");
		const pasteImage = this.getAppKeyDisplay("app.clipboard.pasteImage");
		const selectPermissionMode = this.getAppKeyDisplay("app.permissionMode.select");
		const togglePlanMode = this.getAppKeyDisplay("app.planMode.toggle");
		const toggleTranscript = this.getAppKeyDisplay("app.transcript.toggle");
		const historySearch = this.getAppKeyDisplay("app.history.search");
		const copyMessage = this.getAppKeyDisplay("app.message.copy");
		const expandAllTools = this.getAppKeyDisplay("app.tools.expandAll");
		const backgroundsView = this.getAppKeyDisplay("app.backgrounds.view");
		const subagentsView = this.getAppKeyDisplay("app.subagents.view");
		const tasksToggle = this.getAppKeyDisplay("app.tasks.toggle");
		const tasksView = this.getAppKeyDisplay("app.tasks.view");
		const transcriptSearch = this.getEditorKeyDisplay("tui.altScreen.search");
		const previousPrompt = this.getEditorKeyDisplay("tui.altScreen.previousPrompt");
		const nextPrompt = this.getEditorKeyDisplay("tui.altScreen.nextPrompt");
		const transcriptTop = this.getEditorKeyDisplay("tui.altScreen.top");
		const transcriptBottom = this.getEditorKeyDisplay("tui.altScreen.bottom");

		let hotkeys = `
**Navigation**
| Key | Action |
|-----|--------|
| \`${cursorUp}\` / \`${cursorDown}\` / \`${cursorLeft}\` / \`${cursorRight}\` | Move cursor / browse history |
| \`${cursorWordLeft}\` / \`${cursorWordRight}\` | Move by word |
| \`${cursorLineStart}\` | Start of line |
| \`${cursorLineEnd}\` | End of line |
| \`${jumpForward}\` | Jump forward to character |
| \`${jumpBackward}\` | Jump backward to character |
| \`${pageUp}\` / \`${pageDown}\` | Scroll by page |

**Editing**
| Key | Action |
|-----|--------|
| \`${submit}\` | Send message |
| \`${newLine}\` | New line${process.platform === "win32" ? " (Ctrl+Enter on Windows Terminal)" : ""} |
| \`${deleteWordBackward}\` | Delete word backwards |
| \`${deleteWordForward}\` | Delete word forwards |
| \`${deleteToLineStart}\` | Delete to start of line |
| \`${deleteToLineEnd}\` | Delete to end of line |
| \`${yank}\` | Paste the most-recently-deleted text |
| \`${yankPop}\` | Cycle through the deleted text after pasting |
| \`${undo}\` | Undo |

**Fullscreen transcript**
| Key | Action |
|-----|--------|
| \`${previousPrompt}\` / \`${nextPrompt}\` | Jump to the previous / next message |
| \`${transcriptSearch}\` | Search the transcript |
| \`${transcriptTop}\` / \`${transcriptBottom}\` | Jump to the top / bottom |

**Other**
| Key | Action |
|-----|--------|
| \`${tab}\` | Path completion / accept autocomplete |
| \`${help}\` | Open command help |
| \`${interrupt}\` | Cancel autocomplete / abort streaming |
| \`${clear}\` | Clear editor (first) / exit (second) |
| \`${exit}\` | Exit (when editor is empty) |
| \`${suspend}\` | Suspend to background |
| \`${cycleThinkingLevel}\` | Cycle thinking level |
| \`${cycleModelForward}\` / \`${cycleModelBackward}\` | Cycle models |
| \`${selectModel}\` | Open model selector |
| \`${expandTools}\` | Toggle tool output expansion |
| \`${expandAllTools}\` | Expand or collapse every tool result |
| \`${toggleTranscript}\` | Toggle transcript overlay |
| \`${historySearch}\` | Search prompt history |
| \`${toggleThinking}\` | Toggle thinking block visibility |
| \`${externalEditor}\` | Edit message in external editor |
| \`${followUp}\` | Queue follow-up message |
| \`${dequeue}\` | Restore queued messages |
| \`${pasteImage}\` | Paste image from clipboard |
| \`${copyMessage}\` | Copy the last agent message |
| \`${backgroundsView}\` | Open background processes |
| \`${subagentsView}\` | Open running sub-agents |
| \`${tasksToggle}\` | Expand or collapse the task list |
| \`${tasksView}\` (empty editor) | Open running tasks |
| \`${selectPermissionMode}\` | Open permission mode selector |
| \`${togglePlanMode}\` | Toggle plan mode |
| \`/\` | Slash commands |
| \`!\` | Run bash command |
| \`!!\` | Run bash command (excluded from context) |
`;

		// Add extension-registered shortcuts
		const extensionRunner = this.session.extensionRunner;
		const shortcuts = extensionRunner.getShortcuts(this.keybindings.getEffectiveConfig());
		if (shortcuts.size > 0) {
			hotkeys += `
**Extensions**
| Key | Action |
|-----|--------|
`;
			for (const [key, shortcut] of shortcuts) {
				const description = shortcut.description ?? shortcut.extensionPath;
				const keyDisplay = formatKeyText(key, { capitalize: true });
				hotkeys += `| \`${keyDisplay}\` | ${description} |\n`;
			}
		}

		this.chatContainer.addChild(new Spacer(1));
		this.chatContainer.addChild(new DynamicBorder());
		this.chatContainer.addChild(new Text(theme.bold(theme.fg("accent", "Keyboard Shortcuts")), 1, 0));
		this.chatContainer.addChild(new Spacer(1));
		this.chatContainer.addChild(new Markdown(hotkeys.trim(), 1, 1, this.getMarkdownThemeWithSettings()));
		this.chatContainer.addChild(new DynamicBorder());
		this.ui.requestRender();
	}

	private async handleClearCommand(): Promise<void> {
		this.clearStatusIndicator();
		try {
			const result = await this.runtimeHost.newSession();
			if (result.cancelled) {
				return;
			}
			this.chatContainer.addChild(new Spacer(1));
			this.chatContainer.addChild(new Text(`${theme.fg("accent", "✓ New session started")}`, 1, 1));
			this.ui.requestRender();
		} catch (error: unknown) {
			await this.handleFatalRuntimeError("Failed to create session", error);
		}
	}

	private handleDebugCommand(): void {
		const width = this.ui.terminal.columns;
		const height = this.ui.terminal.rows;
		const allLines = this.ui.render(width);

		const debugLogPath = getDebugLogPath();
		const debugData = [
			`Debug output at ${new Date().toISOString()}`,
			`Terminal: ${width}x${height}`,
			`Total lines: ${allLines.length}`,
			"",
			"=== All rendered lines with visible widths ===",
			...allLines.map((line, idx) => {
				const vw = visibleWidth(line);
				const escaped = JSON.stringify(line);
				return `[${idx}] (w=${vw}) ${escaped}`;
			}),
			"",
			"=== Agent messages (JSONL) ===",
			...this.session.messages.map((msg) => JSON.stringify(msg)),
			"",
		].join("\n");

		fs.mkdirSync(path.dirname(debugLogPath), { recursive: true });
		fs.writeFileSync(debugLogPath, debugData);

		this.chatContainer.addChild(new Spacer(1));
		this.chatContainer.addChild(
			new Text(`${theme.fg("accent", "✓ Debug log written")}\n${theme.fg("muted", debugLogPath)}`, 1, 1),
		);
		this.ui.requestRender();
	}

	private handleArminSaysHi(): void {
		this.chatContainer.addChild(new Spacer(1));
		this.chatContainer.addChild(new ArminComponent(this.ui));
		this.ui.requestRender();
	}

	private handleDementedDelves(): void {
		this.chatContainer.addChild(new Spacer(1));
		this.chatContainer.addChild(new EarendilAnnouncementComponent());
		this.ui.requestRender();
	}

	private handleDaxnuts(): void {
		this.chatContainer.addChild(new Spacer(1));
		this.chatContainer.addChild(new DaxnutsComponent(this.ui));
		this.ui.requestRender();
	}

	private checkDaxnutsEasterEgg(model: { provider: string; id: string }): void {
		if (model.provider === "opencode" && model.id.toLowerCase().includes("kimi-k2.5")) {
			this.handleDaxnuts();
		}
	}

	private async handleBashCommand(command: string, excludeFromContext = false): Promise<void> {
		const extensionRunner = this.session.extensionRunner;

		// Emit user_bash event to let extensions intercept
		const eventResult = await extensionRunner.emitUserBash({
			type: "user_bash",
			command,
			excludeFromContext,
			cwd: this.sessionManager.getCwd(),
		});

		// If extension returned a full result, use it directly
		if (eventResult?.result) {
			const result = eventResult.result;

			// Create UI component for display
			this.bashComponent = new BashExecutionComponent(command, this.ui, excludeFromContext);
			if (this.session.isStreaming) {
				this.pendingMessagesContainer.addChild(this.bashComponent);
				this.pendingBashComponents.push(this.bashComponent);
			} else {
				this.chatContainer.addChild(this.bashComponent);
			}

			// Show output and complete
			if (result.output) {
				this.bashComponent.appendOutput(result.output);
			}
			this.bashComponent.setComplete(
				result.exitCode,
				result.cancelled,
				result.truncated ? ({ truncated: true, content: result.output } as TruncationResult) : undefined,
				result.fullOutputPath,
			);

			// Record the result in session
			this.session.recordBashResult(command, result, { excludeFromContext });
			this.bashComponent = undefined;
			this.ui.requestRender();
			return;
		}

		// Normal execution path (possibly with custom operations)
		const isDeferred = this.session.isStreaming;
		this.bashComponent = new BashExecutionComponent(command, this.ui, excludeFromContext);

		if (isDeferred) {
			// Show in pending area when agent is streaming
			this.pendingMessagesContainer.addChild(this.bashComponent);
			this.pendingBashComponents.push(this.bashComponent);
		} else {
			// Show in chat immediately when agent is idle
			this.chatContainer.addChild(this.bashComponent);
		}
		this.ui.requestRender();

		try {
			const result = await this.session.executeBash(
				command,
				(chunk) => {
					if (this.bashComponent) {
						this.bashComponent.appendOutput(chunk);
						this.ui.requestRender();
					}
				},
				{ excludeFromContext, operations: eventResult?.operations },
			);

			if (this.bashComponent) {
				this.bashComponent.setComplete(
					result.exitCode,
					result.cancelled,
					result.truncated ? ({ truncated: true, content: result.output } as TruncationResult) : undefined,
					result.fullOutputPath,
				);
			}
		} catch (error) {
			if (this.bashComponent) {
				this.bashComponent.setComplete(undefined, false);
			}
			this.showError(`Bash command failed: ${error instanceof Error ? error.message : "Unknown error"}`);
		}

		this.bashComponent = undefined;
		this.ui.requestRender();
	}

	private async handleCompactCommand(customInstructions?: string): Promise<void> {
		this.clearStatusIndicator();

		try {
			await this.session.compact(customInstructions);
		} catch {
			// Ignore, will be emitted as an event
		}
	}

	stop(): void {
		if (this.settingsManager.getShowTerminalProgress()) {
			this.ui.terminal.setProgress(false);
		}
		this.clearStatusIndicator();
		this.themeController.disableAutoSync();
		void this.officeTui.dispose();
		void this.cronTui.dispose();
		this.clearExtensionTerminalInputListeners();
		this.activityFeed.dispose();
		this.footer.dispose();
		this.footerDataProvider.dispose();
		if (this.unsubscribe) {
			this.unsubscribe();
		}
		if (this.unsubscribeSubAgents) {
			this.unsubscribeSubAgents();
			this.unsubscribeSubAgents = undefined;
		}
		if (this.statusRailTimer) {
			clearInterval(this.statusRailTimer);
			this.statusRailTimer = undefined;
		}
		if (this.unsubscribeBackgroundProcesses) {
			this.unsubscribeBackgroundProcesses();
			this.unsubscribeBackgroundProcesses = undefined;
		}
		if (this.taskStoreUnsubscribe) {
			this.taskStoreUnsubscribe();
			this.taskStoreUnsubscribe = undefined;
		}
		if (this.isInitialized) {
			this.stopInteractiveTui(this.settingsManager.getFullscreenExitOutput());
			this.isInitialized = false;
		}
		this.unregisterSignalHandlers();
	}
}
