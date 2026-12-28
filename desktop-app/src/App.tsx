import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	Bell,
	Blocks,
	CalendarClock,
	ChevronsUpDown,
	Ellipsis,
	GitBranch,
	Globe,
	GraduationCap,
	House,
	MessageSquare,
	PhoneCall,
	Plus,
	Settings,
} from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { initDesktopAnalytics } from "./lib/analytics";
import { openSessionFile } from "./lib/open-session";
import { openHud, toggleHud } from "./lib/hud";
import * as rpc from "./lib/rpc";
import { processAgentEvent, mergeUserEchoes } from "./lib/agent-event-pipeline";
import { useVoiceCallStore, voiceCall } from "./lib/voice-call";
import { ESCAPE_PRIORITY, isTopEscapeLayer } from "./lib/escape-layers";
import { hydrateLinkTarget } from "./stores/browser-store";
import { abortRun } from "./lib/session-abort";
import {
	hydratePlatformTranscript,
	openPlatformSession,
	platformChatEnabled,
	platformChatSetModel,
	platformSessionId,
	usePlatformChatEnabled,
} from "./lib/platform-chat";
import { triggerHaptic } from "./lib/haptics";
import { usePresence } from "./hooks/use-presence";
import { rafCoalesce } from "./lib/raf-coalesce";
import { applyKeepAwake, keepAwakeWanted, useKeepAwakeStore } from "./lib/keep-awake";
import { onOpenWorkspace } from "./lib/launch";
import { performSessionSwitch } from "./lib/session-switch";
import { samePath } from "./lib/path-compare";
import { useSwitchStore } from "./stores/switch-store";
import { isAuthoritativeSession, setAuthoritativeSession } from "./lib/session-authority";
import { useRuntimeStatusStore } from "./stores/runtime-status-store";
import { useSessionStore, type QuestionUiRequest } from "./stores/session-store";
import { loadCliSettings, persistCliSettings, useSettingsStore, type Skin, type Theme } from "./stores/settings-store";
import { useWorkspaceStore } from "./stores/workspace-store";
import { type LeftSidebarSection } from "./stores/ui-store";
import { clampSize, ResizeHandle } from "./components/ui/ResizeHandle";
import { useSessionTreeStore } from "./stores/session-tree-store";
// Bind the desktop browser's event channel at startup: the agent's openPanel
// event must arrive even while the panel is closed, and browser-store is
// otherwise imported only by BrowserPanel (first render, too late).
import "./stores/browser-store";
import { useTabsStore } from "./stores/tabs-store";
import { useStatsStore, type SessionStats } from "./stores/stats-store";
import { type RightSidebarTab, useUiStore } from "./stores/ui-store";
import { useWidgetStore } from "./stores/widget-store";
import { useUpdateStore } from "./stores/update-store";
import { toast } from "./stores/toast-store";
import { applyNamedTheme, normalizeSkin, SKIN_LIST } from "./lib/themes";
import { useGlobalKeybindings } from "./hooks/useGlobalKeybindings";
import { useClosedTabsStore } from "./stores/closed-tabs-store";
import { useUpdateCheck } from "./hooks/useUpdateCheck";
import { Loader } from "./components/ui/Loader";
import { Tip } from "./components/ui/Tip";
import { ChangelogPage } from "./components/ChangelogPage";
import { ChatBackdrop } from "./components/ChatBackdrop";
import { CommandCenter } from "./components/CommandCenter";
import { CommandPalette, type CommandItem } from "./components/CommandPalette";
import { Composer } from "./components/Composer";
import { FindBar } from "./components/FindBar";
import { HomeDashboard } from "./components/HomeDashboard";
import { MessageList } from "./components/MessageList";
import { MemoryPage } from "./components/MemoryPage";
import { ModelDropdown } from "./components/ModelDropdown";
import { REPLAY_ONBOARDING_EVENT, isFirstRunSetupComplete, isOnboardingComplete } from "./lib/onboarding";
import { OnboardingFlow } from "./components/OnboardingFlow";
import { FirstRunSetup } from "./components/FirstRunSetup";
import { GuidedTour } from "./components/GuidedTour";
import { useTourStore } from "./stores/tour-store";
import { ProjectSwitcher } from "./components/ProjectSwitcher";
import { RightSidebar } from "./components/RightSidebar";
import { useModeView } from "./extensions";
import { SettingsPanel } from "./components/SettingsPanel";
import { listNavItems } from "./lib/settings-schema";
import { TodoPanel } from "./components/TodoPanel";
import { RuntimePanel } from "./components/RuntimePanel";
import { TaskPanel } from "./components/TaskPanel";
import { SessionActions } from "./components/Toolbar";
import { Capabilities } from "./components/Capabilities";
import { SessionList } from "./components/SessionList";
import { SessionsPage } from "./components/SessionsPage";
import { SessionTree } from "./components/SessionTree";
import { SidebarProjects } from "./components/SidebarProjects";
import { StatusBar } from "./components/StatusBar";
import { Butterbar } from "./components/Butterbar";
import { Titlebar } from "./components/Titlebar";
import { ExtensionRailSlot, ExtensionSessionHeaderSlot } from "./extensions";
import { TeamsPage } from "./components/TeamsPage";
import { Toaster } from "./components/Toaster";
import { ConfirmHost } from "./components/ui/ConfirmDialog";
import { UpdateBanner } from "./components/UpdateBanner";
import { ApprovalPrompt } from "./components/panels/ApprovalPrompt";
import { TrustPage } from "./components/TrustPage";
import { ApprovalCardStack } from "./components/ApprovalCardStack";
import { ConnectingOverlay } from "./components/ConnectingOverlay";
import { DependencySetup } from "./components/DependencySetup";
import { missingRequired, useDepsStore } from "./stores/deps-store";
import { notice } from "./stores/notice-store";
import { useShallow } from "zustand/react/shallow";
import { HISTORY_PAGE_SIZE } from "./lib/history";
import { setCachedSessionMessages } from "./lib/session-cache";
import { startNewSession } from "./lib/new-session";

const FALLBACK_CWD = "";

export default function App() {
	const [showProjectPicker, setShowProjectPicker] = useState(false);
	const [showResume, setShowResume] = useState(false);
	const [showModelPicker, setShowModelPicker] = useState(false);
	/** Viewport rect of the trigger (composer pill, Home chip) the dropdown anchors to. */
	const [modelPickerAnchor, setModelPickerAnchor] = useState<DOMRect | null>(null);
	const closeModelPicker = useCallback(() => setShowModelPicker(false), []);
	const openModelPicker = useCallback(() => {
		// Clicking the trigger again toggles the dropdown closed.
		if (showModelPicker) {
			setShowModelPicker(false);
			return;
		}
		setModelPickerAnchor(document.querySelector("[data-model-trigger]")?.getBoundingClientRect() ?? null);
		setShowModelPicker(true);
	}, [showModelPicker]);
	const [showSettings, setShowSettings] = useState(false);
	const [capabilitiesOpen, setCapabilitiesOpen] = useState(false);
	const [showFindBar, setShowFindBar] = useState(false);
	const [showCommandPalette, setShowCommandPalette] = useState(false);
	const [showCommandCenter, setShowCommandCenter] = useState(false);
	const [settingsNavId, setSettingsNavId] = useState<string | null>(null);
	const [showHome, setShowHome] = useState(false);
	const [showTeams, setShowTeams] = useState(false);
	// Session-scoped question dialogs (Phase 2): a question asked by a
	// background session is parked under its session file and promoted when
	// that session becomes active. The currently-shown question is stashed
	// back when the user switches away. The active request lives in the
	// session store so the inline AskUserQuestionCard on the pending tool row
	// can read and resolve it (hermes-style inline card, not a modal).
	const parkedQuestionsRef = useRef<Map<string, QuestionUiRequest>>(new Map());
	const shownQuestionSessionRef = useRef<string | null | undefined>(undefined);
	const [showChangelog, setShowChangelog] = useState(false);
	const [showMemory, setShowMemory] = useState(false);
	const [showOnboarding, setShowOnboarding] = useState(() => !isOnboardingComplete());
	const [showFirstRunSetup, setShowFirstRunSetup] = useState(
		() => isOnboardingComplete() && !isFirstRunSetupComplete(),
	);

	// Settings > General > welcome tour: with a workspace already loaded, skip
	// the folder modal entirely and run the interactive guided tour; without
	// one, the folder/first-run flow is still the right shape.
	useEffect(() => {
		const handler = () => {
			setShowSettings(false);
			if (useWorkspaceStore.getState().current) {
				useTourStore.getState().start();
				return;
			}
			setShowOnboarding(true);
		};
		window.addEventListener(REPLAY_ONBOARDING_EVENT, handler);
		return () => window.removeEventListener(REPLAY_ONBOARDING_EVENT, handler);
	}, []);
	const [trustPrompt, setTrustPrompt] = useState<string | null>(null);
	// The project a pending trust decision should resume switching into: the
	// project switch stops at the trust modal and only continues on accept
	// (running both at once failed the first switch every time).
	const pendingProjectRef = useRef<string | null>(null);
	// Gate first connect on the initial-workspace lookup so a `pi --desktop`
	// launch preselects the terminal's folder before the engine boots.
	const [bootReady, setBootReady] = useState(false);
	// First-launch dependency staging (bundled git/shell/gh). Kept separate from
	// bootReady because it also runs on warm launches as a fast marker check.
	const [depsReady, setDepsReady] = useState(false);
	const markDepsReady = useCallback(() => setDepsReady(true), []);
	const unlistenRef = useRef<(() => void) | null>(null);
	const switchProjectRef = useRef<(path: string) => void>(() => {});
	const loadingHistoryRef = useRef(false);
	// User echoes deferred by the history latch during the boot fetch (the
	// pipeline pushes here); drained + merged into the snapshot on arrival.
	const deferredUserEchoesRef = useRef<import("@earendil-works/pi-agent-core").AgentMessage[]>([]);
	/** Increments on every session_start. Async history loads compare their
	 *  generation before painting, so a slow fetch from a previous session can
	 *  never paint over a newer switch (the A→B cross-paint bug hermes guards
	 *  with resume request ids). */
	const sessionStartGenerationRef = useRef(0);
	const {
		setStatus,
		setCwd,
		setModel,
		setThinkingLevel,
		setPermissionMode,
		setPlanMode,
		setAgentMode,
		setSessionName,
		setSessionId,
		setSessionFile,
		setIsStreaming,
		setIsCompacting,
		setAutoCompactionEnabled,
		setSteeringMode,
		setFollowUpMode,
		setStreamingVerb,
		setMessageCount,
		setPendingMessageCount,
		setContextUsage,
		setAvailableCommands,
		appendMessage,
		setMessages,
		setHistoryPage,
		setSessionLoading,
		updateQueue,
		resetSession,
		uiRequests,
		resolveUiRequest,
		approvalInlineMounted,
		setActivationId,
	} = useSessionStore(
		useShallow((s) => ({
			status: s.status,
			error: s.error,
			cwd: s.cwd,
			sessionName: s.sessionName,
			sessionId: s.sessionId,
			sessionFile: s.sessionFile,
			model: s.model,
			thinkingLevel: s.thinkingLevel,
			permissionMode: s.permissionMode,
			isStreaming: s.isStreaming,
			isCompacting: s.isCompacting,
			autoCompactionEnabled: s.autoCompactionEnabled,
			steeringMode: s.steeringMode,
			followUpMode: s.followUpMode,
			messageCount: s.messageCount,
			pendingMessageCount: s.pendingMessageCount,
			contextUsage: s.contextUsage,
			steering: s.steering,
			followUp: s.followUp,
			streamingVerb: s.streamingVerb,
			sessionLoading: s.sessionLoading,
			availableCommands: s.availableCommands,
			questionRequest: s.questionRequest,
			uiRequests: s.uiRequests,
			approvalInlineMounted: s.approvalInlineMounted,
			setStatus: s.setStatus,
			setCwd: s.setCwd,
			setModel: s.setModel,
			setThinkingLevel: s.setThinkingLevel,
			setPermissionMode: s.setPermissionMode,
			setPlanMode: s.setPlanMode,
			setAgentMode: s.setAgentMode,
			setSessionName: s.setSessionName,
			setSessionId: s.setSessionId,
			setSessionFile: s.setSessionFile,
			setActivationId: s.setActivationId,
			setIsStreaming: s.setIsStreaming,
			setIsCompacting: s.setIsCompacting,
			setAutoCompactionEnabled: s.setAutoCompactionEnabled,
			setSteeringMode: s.setSteeringMode,
			setFollowUpMode: s.setFollowUpMode,
			setStreamingVerb: s.setStreamingVerb,
			setMessageCount: s.setMessageCount,
			setPendingMessageCount: s.setPendingMessageCount,
			setContextUsage: s.setContextUsage,
			setAvailableCommands: s.setAvailableCommands,
			appendMessage: s.appendMessage,
			setMessages: s.setMessages,
			setHistoryPage: s.setHistoryPage,
			setSessionLoading: s.setSessionLoading,
			updateQueue: s.updateQueue,
			resetSession: s.resetSession,
			resolveUiRequest: s.resolveUiRequest,
		})),
	);
	// Tool approvals (kind === "permission") render as an inline bar in the
	// transcript (with a floating fallback above the composer when that row is
	// scrolled out of view). Everything else (select/input/editor and generic
	// extension confirms) still uses the modal.
	// Session-scoped routing (Phase 2): requests for other sessions stay queued
	// until that session is active; the runtime-status orb already signals them.
	// NOTE: sessionFile must be declared BEFORE requestIsForCurrentSession — the
	// predicates below call it during this same render, and a use-before-
	// declaration here threw a TDZ ReferenceError the moment the first ui
	// request arrived, unmounting the whole tree (black window).
	const sessionFile = useSessionStore((s) => s.sessionFile);
	const requestIsForCurrentSession = (r: { sessionFile?: string }) =>
		!r.sessionFile || samePath(r.sessionFile, sessionFile);
	// Confirm-style requests (permission or generic extension confirms) render
	// inline in the transcript; full-screen modal backdrops black out on this
	// system's WKWebView (backdrop-filter compositing), so they must never be
	// used for approvals. select/input/editor keep the modal (richer input UI).
	const permissionRequests = uiRequests.filter(
		(request) =>
			(request.kind === "permission" || request.method === "confirm") &&
			requestIsForCurrentSession(request),
	);
	const engineReady = useSessionStore((s) => Boolean(s.sessionFile || s.sessionId));
	const trayWorking = useSessionStore((s) => s.isStreaming);
	const trayNeedsInput = permissionRequests.length > 0;
	useEffect(() => {
		void rpc
			.setTrayStatus(trayNeedsInput ? "needs-input" : trayWorking ? "working" : "idle")
			.catch(() => {});
	}, [trayWorking, trayNeedsInput]);

	// Keep the machine awake only while work is actually in flight. Background
	// runtimes count too: a delegated turn should not die because the user
	// switched tabs and walked away.
	const keepAwakeMode = useKeepAwakeStore((s) => s.mode);
	const isStreaming = useSessionStore((s) => s.isStreaming);
	const isCompacting = useSessionStore((s) => s.isCompacting);
	const backgroundRunning = useRuntimeStatusStore((s) => Object.values(s.running).some(Boolean));
	const keepAwakeWorking = isStreaming || isCompacting || backgroundRunning;
	useEffect(() => {
		void applyKeepAwake(keepAwakeWanted(keepAwakeMode, keepAwakeWorking));
	}, [keepAwakeMode, keepAwakeWorking]);
	useEffect(() => () => void applyKeepAwake(false), []);

	useEffect(() => {
		let dispose: (() => void) | undefined;
		void listen<string>("tray-action", (event) => {
			if (event.payload === "new-session") {
				void startNewSession();
			} else if (event.payload === "toggle-hud") {
				void toggleHud();
			}
		})
			.then((unlisten) => {
				dispose = unlisten;
			})
			.catch(() => {});
		return () => dispose?.();
	}, []);

	// The floating HUD's Stop button emits this Tauri event (another window); the voice
	// plugin listens for the window event a-coder:voice-stop in this window.
	useEffect(() => {
		let dispose: (() => void) | undefined;
		void listen<string>("a-coder:stop-realtime-call", () => {
			window.dispatchEvent(new CustomEvent("a-coder:voice-stop"));
		})
			.then((unlisten) => {
				dispose = unlisten;
			})
			.catch(() => {});
		return () => dispose?.();
	}, []);

	const modalRequest = uiRequests.find(
		(r) => r.kind !== "permission" && r.method !== "confirm" && requestIsForCurrentSession(r),
	);
	const { cliPath, theme, skin, reopenLastProject, startupModel, cliGlobalSettings } =
		useSettingsStore();
	const { setStatus: setWidgetStatus, setWidget } = useWidgetStore();
	const markRuntimeVisited = useRuntimeStatusStore((s) => s.markVisited);
	useGlobalKeybindings();
	const { status: updateStatus, update: availableUpdate, dismiss: dismissUpdate } = useUpdateStore();
	const updateCheckedRef = useRef(false);
	useUpdateCheck({
		onAvailable: (version) => {
			// Only toast on the first automatic check; manual checks via the menu
			// already show the modal, so we don't want a duplicate notification.
			if (!updateCheckedRef.current) {
				updateCheckedRef.current = true;
				return;
			}
			toast.info("Update available", `Version ${version} is ready to install.`);
		},
		onUpToDate: () => {
			// Only toast when this was a manual check (after the initial auto-check).
			if (updateCheckedRef.current) {
				toast.success("You're up to date", "A-Coder Desktop is on the latest version.");
			}
			updateCheckedRef.current = true;
		},
		onError: () => {
			if (updateCheckedRef.current) {
				toast.warning("Couldn't check for updates", "Please try again later.");
			}
			updateCheckedRef.current = true;
		},
	});
	const { current: projectPath, setCurrent: setProjectPath } = useWorkspaceStore();
	const { setTree } = useSessionTreeStore();
	const openTab = useTabsStore((s) => s.openTab);
	const sessionName = useSessionStore((s) => s.sessionName);
	const cwd = useSessionStore((s) => s.cwd);
	const { setStats } = useStatsStore();

	// Apply a get_session_stats response to both the stats store and the
	// session store's context-usage bar. The engine reports contextUsage as
	// tokens/contextWindow/percent, and after compaction it may report
	// tokens/percent as null until the next assistant response.
	const applySessionStats = useCallback(
		(stats: SessionStats & { contextUsage?: { tokens: number | null; contextWindow: number; percent: number | null } }) => {
			setStats(stats);
			if (stats.contextUsage && stats.contextUsage.contextWindow > 0) {
				setContextUsage({
					tokens: stats.contextUsage.tokens ?? null,
					contextWindow: stats.contextUsage.contextWindow,
					percent: stats.contextUsage.percent ?? null,
				});
			}
		},
		[setStats, setContextUsage],
	);
	const { leftSidebarOpen, setLeftSidebarOpen, leftSidebarSection, leftSidebarWidth, rightSidebarOpen, setRightSidebarOpen, rightSidebarWidth } = useUiStore();
	const leftSidebarPresent = usePresence(leftSidebarOpen);
	const [leftSidebarResizing, setLeftSidebarResizing] = useState(false);
	const setLeftSidebarSection = useUiStore((state) => state.setLeftSidebarSection);
	const setLeftSidebarWidth = useUiStore((state) => state.setLeftSidebarWidth);
	const rightSidebarTab = useUiStore((state) => state.rightSidebarTab);
	const interfaceMode = useUiStore((state) => state.interfaceMode);
	const setInterfaceMode = useUiStore((state) => state.setInterfaceMode);
	const simple = interfaceMode === "simple";
	const ideMode = interfaceMode === "ide";
	const IdeWorkspaceView = useModeView<{ readonly projectPath: string; readonly cwd?: string }>("ide");

	// Entering IDE mode leaves the chat-only surfaces (Home, Capabilities,
	// Settings); otherwise the titlebar says "Back to agent chat" while Home
	// is still on screen.
	useEffect(() => {
		if (!ideMode) return;
		setShowHome(false);
		setCapabilitiesOpen(false);
		setShowSettings(false);
	}, [ideMode]);
	// IDE mode wants the full editor layout: collapse the chat sidebar while
	// active (the rail is still there; the user can re-open anytime).
	useEffect(() => {
		if (!ideMode) return;
		setLeftSidebarOpen(false);
	}, [ideMode, setLeftSidebarOpen]);
	useEffect(() => {
		if (simple) setRightSidebarOpen(false);
	}, [simple, setRightSidebarOpen]);
	/** Rail click: toggle the drawer, or switch its section while open. */
	const jumpToSidebarSection = (section: LeftSidebarSection) => {
		if (leftSidebarOpen && leftSidebarSection === section) setLeftSidebarOpen(false);
		else setLeftSidebarSection(section);
	};
	const setRightSidebarTab = useUiStore((state) => state.setRightSidebarTab);
	const effectiveCwd = projectPath || FALLBACK_CWD;

	// Load settings.json on boot and on project switches, not only when the
	// settings panel mounts. Theme/skin used to stay undefined until Settings
	// opened, so a dark desktop could sit in the light palette indefinitely.
	useEffect(() => {
		let cancelled = false;
		void loadCliSettings(projectPath ?? undefined)
			.then(({ global, project }) => {
				if (cancelled) return;
				const store = useSettingsStore.getState();
				store.setCliSettings(global, project);
				const nextTheme = global.theme;
				if (nextTheme === "light" || nextTheme === "dark" || nextTheme === "system") {
					store.setTheme(nextTheme);
				}
				if (typeof global.skin === "string" && global.skin) {
					store.setSkin(normalizeSkin(global.skin));
				}
			})
			.catch(() => {
				// Settings are best-effort; local UI prefs still apply.
			});
		return () => {
			cancelled = true;
		};
	}, [projectPath]);

	// Apply theme class to the document root. Applies live (skin/mode changes
	// from the settings panel) and after the engine loads cliGlobalSettings.theme,
	// without re-running connectEngine (which would reconnect the backend).
	const resolvedTheme = (cliGlobalSettings.theme as Theme) ?? theme;
	useEffect(() => {
		applyNamedTheme(skin, resolvedTheme);
	}, [skin, resolvedTheme]);

	const themeSnapshot = useRef<{ skin: Skin; theme: Theme } | null>(null);
	useEffect(() => {
		if (showCommandPalette) {
			themeSnapshot.current ??= { skin: useSettingsStore.getState().skin, theme: resolvedTheme };
		} else {
			themeSnapshot.current = null;
		}
	}, [showCommandPalette, resolvedTheme]);

	const restoreTheme = () => {
		const snapshot = themeSnapshot.current;
		if (!snapshot) return;
		useSettingsStore.getState().setSkin(snapshot.skin);
		applyNamedTheme(snapshot.skin, snapshot.theme);
	};

	const chooseSkin = (skinName: string) => {
		const store = useSettingsStore.getState();
		store.setSkin(skinName);
		applyNamedTheme(skinName, resolvedTheme);
		store.patchCliSettings("global", { skin: skinName });
		void persistCliSettings("global", { ...store.cliGlobalSettings, skin: skinName }).catch(() => {});
	};

	const openSettingsSection = (navId: string) => {
		window.location.hash = `#${navId}`;
		setSettingsNavId(navId);
		setShowSettings(true);
	};

	// Resolve a workspace preselected by the `pi --desktop` CLI launcher
	// (A_CODER_DESKTOP_WORKSPACE) and apply it before booting the engine so the
	// terminal's folder opens directly, skipping the project picker. Runs once.
	useEffect(() => {
		let cancelled = false;
		(async () => {
			let ws: string | null = null;
			try {
				ws = await rpc.getInitialWorkspace();
			} catch {
				// best-effort: fall back to persisted project / picker
			}
			if (cancelled) return;
			if (ws) setProjectPath(ws);
			setBootReady(true);
		})();
		return () => {
			cancelled = true;
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	// A folder handed over while the app is already running: switch to it the
	// same way the workspace picker does, so the engine reconnects there.
	useEffect(() => {
		let cancelled = false;
		let unlisten: (() => void) | undefined;
		void onOpenWorkspace((path) => {
			// Same path as the workspace picker: trust gate, resume the latest
			// session there, or start a new one. The ref is assigned once
			// switchProject is defined, before any OS event can arrive.
			switchProjectRef.current(path);
		})
			.then((stop) => {
				if (cancelled) stop();
				else unlisten = stop;
			})
			.catch(() => {
				// Older core without the event: fresh launches still work.
			});
		return () => {
			cancelled = true;
			unlisten?.();
		};
	}, []);

	// Opt-in product analytics (gated by `enableAnalytics` in settings.json).
	// Fire-and-forget; no-op when opted out or misconfigured.
	useEffect(() => {
		void initDesktopAnalytics();
	}, []);

	// AudioContext priming is now handled in main.tsx on the first user gesture
	// so completion chimes and haptic click synthesis can fire automatically.

	// Reusable: pull the authoritative engine state into the session store.
	// Covers model, thinking, permission, compaction, queue modes, counts, and
	// session identity. Also derives a context-usage estimate from stats.
	const syncEngineState = useCallback(async () => {
		try {
			// One activation round trip (state + stats). Fall back to the two
			// separate reads on an engine that predates `get_session_snapshot`.
			const snapshot = await Promise.race([
				rpc.getSessionSnapshot(),
				new Promise<null>((resolve) => setTimeout(() => resolve(null), 500)),
			]);
			let s: rpc.EngineSessionState | undefined;
			let stats: import("./stores/stats-store").SessionStats | undefined;
			if (snapshot) {
				s = snapshot.state;
				stats = snapshot.stats as unknown as import("./stores/stats-store").SessionStats;
			} else {
				s = (await rpc.sendCommand({ type: "get_state" })) as rpc.EngineSessionState;
				try {
					stats = (await rpc.sendCommand({ type: "get_session_stats" })) as import("./stores/stats-store").SessionStats;
				} catch {
					// stats are best-effort
				}
			}
			// Platform sessions own their model and thinking level; the legacy engine state must not overwrite them.
			const platformMode = platformChatEnabled();
			if (s?.model && !platformMode) setModel(s.model as never);
			if (s?.thinkingLevel && !platformMode) setThinkingLevel(s.thinkingLevel);
			if (s?.permissionMode) setPermissionMode(s.permissionMode);
			// Plan mode is boolean-authoritative from the engine; apply both ways.
			setPlanMode(s?.planMode ?? false);
			// Agent mode is string-authoritative: switching to a default-mode session
			// must clear the previous session's learn mode.
			setAgentMode(s?.agentMode ?? "default", s?.agentModeVariables ?? {});
			// Always apply the name, including clearing it: switching to an unnamed
			// session must not inherit the previous session's name (the tab strip
			// derives its labels from this field). The authority marker records
			// which session the applied name is authoritative for, so the tab-sync
			// effect below never relabels a tab with a name belonging to a
			// different session.
			if (!platformMode) setSessionName(s?.sessionName ?? null);
			setAuthoritativeSession(s?.sessionFile ?? null);
			setActivationId(s?.activationId ?? 0);
			if (s?.sessionId) setSessionId(s.sessionId);
			setSessionFile(s?.sessionFile ?? null);
			if (s?.cwd) setCwd(s.cwd);
			setIsCompacting(s?.isCompacting ?? false);
			setAutoCompactionEnabled(s?.autoCompactionEnabled ?? true);
			if (s?.steeringMode) setSteeringMode(s.steeringMode);
			if (s?.followUpMode) setFollowUpMode(s.followUpMode);
			if (typeof s?.messageCount === "number") setMessageCount(s.messageCount);
			if (typeof s?.pendingMessageCount === "number")
				setPendingMessageCount(s.pendingMessageCount);
			// The engine computes contextUsage from the active model's real
			// context window (Ollama discovers it from /api/show).
			if (stats) applySessionStats(stats);
		} catch (e) {
			toast.warning("Failed to sync engine state", e instanceof Error ? e.message : String(e));
		}
	}, [
		setModel,
		setThinkingLevel,
		setPermissionMode,
		setSessionName,
		setSessionId,
		setSessionFile,
		setActivationId,
		setCwd,
		setIsCompacting,
		setAutoCompactionEnabled,
		setSteeringMode,
		setFollowUpMode,
		setMessageCount,
		setPendingMessageCount,
		applySessionStats,
	]);

	const connectEngine = useCallback(
		async (targetCwd: string, options?: { cliPath?: string; continueSession?: boolean }) => {
			setStatus("connecting");
			try {
				await rpc.connect({
					cwd: targetCwd,
					cliPath: options?.cliPath || cliPath || undefined,
					provider: startupModel?.provider,
					model: startupModel?.id,
					continueSession: options?.continueSession,
				});
				setStatus("connected");
				setCwd(targetCwd);

				// Register the event pipeline BEFORE the state fetches: events that
				// arrive during history load are latched by loadingHistoryRef, but
				// registering late silently drops anything sent in the boot window —
				// typically the user's first message after opening the app (its echo
				// never renders, and the reply lands without it).
				loadingHistoryRef.current = true;
				const unlistenEarly = await rpc.onRpcEvent((event) => {
					processAgentEvent(event, {
						loadingHistoryRef,
						sessionStartGenerationRef,
						parkedQuestionsRef: parkedQuestionsRef.current,
						deferredUserEchoesRef,
						syncEngineState,
					});
				});
				unlistenRef.current?.();
				unlistenRef.current = unlistenEarly;
				// Flush frames the engine emitted during spawn (engine_info, initial
				// registry/office snapshots) now that a listener exists.
				await rpc.markRpcReady().catch(() => 0);

				// Opt into compact deltas + coalesced batches when the engine
				// supports them; older engines keep contract-1 full events.
				try {
					// Bound the wait: an older engine ignores unknown commands and
					// would otherwise hold boot for the full 60s RPC timeout.
					await Promise.race([
						rpc.clientInfo(["delta", "batch", "tool-progress", "attachments"]),
						new Promise<void>((resolve) => setTimeout(resolve, 500)),
					]);
				} catch {
					// Legacy engine: keep contract-1 full events.
				}

				// Sync the full engine state and prompt for trust if needed.
				// Theme is applied by a dedicated effect (see resolvedTheme) — not here,
				// to avoid re-creating connectEngine and reconnecting the backend
				// whenever the appearance changes.
				await syncEngineState();
				try {
					const trusted = await rpc.getProjectTrust(targetCwd);
					if (!trusted) setTrustPrompt(targetCwd);
				} catch {
					// trust check is best-effort
				}

				// Load session tree (flat transfer; the store builds the structure).
				try {
					const treeRes = await rpc.getTree(true);
					if (treeRes?.nodes) useSessionTreeStore.getState().setFlatTree(treeRes.nodes, treeRes.leafId);
					else if (treeRes?.tree) setTree(treeRes.tree, treeRes.leafId);
				} catch (e) {
					toast.error("Failed to load session tree", e instanceof Error ? e.message : String(e));
				}

				// Load the active session's messages. When launched with --continue
				// (project switch / reconnect) this is the resumed session's history;
				// on a fresh launch it's empty. The initial session_start event is
				// not forwarded to subscribers, so we fetch the history ourselves.
				loadingHistoryRef.current = true;
				deferredUserEchoesRef.current = [];
				// Resumed sessions may take a moment to load history — show the
				// loading state instead of flashing the new-conversation EmptyState.
				if (options?.continueSession) setSessionLoading(true);
				let fetchedMessages: import("@earendil-works/pi-agent-core").AgentMessage[] | undefined;
				let fetchedPage: rpc.GetMessagesResult | undefined;
				try {
					const msgsRes = await rpc.getMessages({ limit: HISTORY_PAGE_SIZE });
					if (msgsRes?.messages) {
						fetchedMessages = msgsRes.messages;
						fetchedPage = msgsRes;
					}
				} catch (e) {
					toast.error("Failed to load session history", e instanceof Error ? e.message : String(e));
				} finally {
					// Latch off FIRST, then drain: user echoes deferred during the
					// flight (a first send inside the boot window) merge into the
					// snapshot here — the single setMessages, so nothing appended
					// live in between can be wiped and nothing is left stranded.
					loadingHistoryRef.current = false;
					const deferred = deferredUserEchoesRef.current;
					deferredUserEchoesRef.current = [];
					if ((fetchedMessages || deferred.length > 0) && !platformChatEnabled()) {
						const snapshot = fetchedMessages ? mergeUserEchoes(fetchedMessages, deferred) : deferred;
						setHistoryPage(
							snapshot,
							fetchedPage?.total ?? snapshot.length,
							fetchedPage?.start ?? 0,
						);
						const bootSessionFile = useSessionStore.getState().sessionFile;
						if (bootSessionFile) setCachedSessionMessages(bootSessionFile, snapshot);
					}
					setSessionLoading(false);
				}

				// Load available slash commands.
				try {
					const cmdsRes = await rpc.getCommands();
					setAvailableCommands(cmdsRes.commands ?? []);
				} catch (e) {
					toast.error("Failed to load slash commands", e instanceof Error ? e.message : String(e));
				}

				// Stats are pushed as session_stats at turn/compaction boundaries.
				// Keep a slow fallback for engines that predate the push.
				const statsInterval = setInterval(async () => {
					try {
						const statsRes = (await rpc.sendCommand({ type: "get_session_stats" })) as SessionStats & {
							contextUsage?: { tokens: number | null; contextWindow: number; percent: number | null };
						};
						if (statsRes) applySessionStats(statsRes);
					} catch (e) {
						console.error("Failed to refresh stats", e);
					}
				}, 30_000);
				unlistenRef.current = () => {
					unlistenEarly();
					clearInterval(statsInterval);
				};
			} catch (e) {
				setStatus("error", e instanceof Error ? e.message : String(e));
			}
		},
		[
			cliPath,
			setStatus,
			setCwd,
			setModel,
			setThinkingLevel,
			setPermissionMode,
			setSessionName,
			setTree,
			setStats,
			setIsStreaming,
			setStreamingVerb,
			setAvailableCommands,
			appendMessage,
			setMessages,
			setSessionLoading,
				updateQueue,
			resetSession,
			syncEngineState,
			setWidgetStatus,
			setWidget,
		],
	);

	// Connect once per boot shape — NOT on every workspace change. A project
	// switch is a session switch (switchProject resumes that project's session
	// in the existing engine); re-running this effect on the new cwd tore the
	// RPC connection down mid-switch, so the session_start history fetch raced
	// `disconnect` and toasted "Failed to load messages … Not connected to
	// engine" even though the reconnect then loaded the session fine.
	// The workspace is read from the store at run time, so the `--desktop`
	// preselection (applied before bootReady) still wins.
	useEffect(() => {
		let cancelled = false;

		async function bootstrap() {
			if (cancelled) return;
			if (!bootReady) return; // Wait for the initial-workspace lookup
			if (!depsReady) return; // Wait for bundled-tool verification
			if (showOnboarding) return; // Wait for onboarding to complete
			const current = useWorkspaceStore.getState().current;
			const startCwd = reopenLastProject ? (current || FALLBACK_CWD) : FALLBACK_CWD;
			// Resume the most recent session for this project so past conversation
			// history loads on open (matches Hermes desktop). When there's no
			// project selected (empty cwd) we start a fresh session instead.
			await connectEngine(startCwd, {
				continueSession: reopenLastProject && startCwd.length > 0,
			});
		}

		bootstrap();

		return () => {
			cancelled = true;
			unlistenRef.current?.();
			rpc.disconnect().catch(() => {});
		};
	}, [connectEngine, showOnboarding, reopenLastProject, bootReady, depsReady]);

	// Listen for native menu actions.
	useEffect(() => {
		let unlisten: (() => void) | null = null;

		rpc.onMenuAction((action) => {
			switch (action) {
				case "new_session":
					void startNewSession();
					break;
				case "compact":
					void rpc.sendCommand({ type: "compact" });
					break;
				case "abort":
					useSessionStore.getState().setAbortRequested(true);
					void rpc.sendCommand({ type: "abort" });
					break;
				case "settings":
					setShowSettings(true);
					break;
				case "project":
					setShowProjectPicker(true);
					break;
				case "resume":
					setShowResume(true);
					break;
				case "subagents":
					setRightSidebarTab("tasks");
					break;
				case "teams":
					setShowTeams(true);
					break;
				case "hotkeys":
					openSettingsSection("keybindings");
					break;
				case "changelog":
					setShowChangelog(true);
					break;
				case "reload":
					window.dispatchEvent(new CustomEvent("a-coder:reload"));
					break;
				case "check_updates":
					window.dispatchEvent(new CustomEvent("a-coder:check-updates"));
					break;
			}
		}).then((fn) => {
			unlisten = fn;
		});

		return () => {
			unlisten?.();
		};
	}, []);

	// Listen for the native engine process exiting. Without this the window
	// keeps rendering a dead session (sends time out silently). Surface the
	// BootFailureCard with a Retry affordance instead.
	useEffect(() => {
		let unlisten: (() => void) | null = null;
		rpc.onCliExited(() => {
			useSessionStore.getState().setStatus(
				"error",
				"The engine process exited unexpectedly. Retry restarts it and reloads the conversation.",
			);
			useSessionStore.getState().setIsStreaming(false);
		}).then((fn) => {
			unlisten = fn;
		});
		// The CLI engine is newer than this desktop build (bootstrap keeps it
		// instead of downgrading); make the skew visible.
		rpc.onEngineVersionSkew(({ cli, desktop }) => {
			toast.warning(
				"Engine newer than this app",
				`The installed CLI (v${cli}) is newer than A-Coder Desktop (v${desktop}). Most features work; update the app when convenient.`,
			);
		}).then((fn) => {
			const previous = unlisten;
			unlisten = () => {
				fn();
				previous?.();
			};
		});
		return () => {
			unlisten?.();
		};
	}, []);

	// WebKitGTK WebProcess crash on Linux: the Rust shell logs the termination
	// reason and reloads the webview in place. Nothing to restore here — the
	// reload reconnects on boot.
	useEffect(() => {
		let unlisten: (() => void) | null = null;
		rpc.onWebProcessCrashed(() => {
			console.warn("[a-coder] webview process crashed; shell is reloading");
		}).then((fn) => {
			unlisten = fn;
		});
		return () => {
			unlisten?.();
		};
	}, []);

	const handleSelectModel = async (m: { provider: string; id: string }) => {
		try {
			if (platformChatEnabled()) {
				const result = await platformChatSetModel(m.provider, m.id);
				setModel(m as never);
				if (result.thinkingLevel) setThinkingLevel(result.thinkingLevel);
				return;
			}
			await rpc.sendCommand({ type: "set_model", provider: m.provider, modelId: m.id });
			setModel(m as never);
		} catch (e) {
			console.error(e);
			throw e;
		}
	};

	// Cross-component coordination for /settings, /reload, /quit, etc.
	useEffect(() => {
		const onOpenSettings = () => setShowSettings(true);
		const onOpenFindBar = () => setShowFindBar(true);
		const onOpenCommandPalette = () => setShowCommandPalette(true);
		const onOpenHome = () => setShowHome(true);
		const onReopenClosedTab = () => {
			const tab = useClosedTabsStore.getState().take();
			if (tab) {
				if (tab.platform === true || platformChatEnabled()) {
					const workspace =
						tab.workspaceId !== undefined
							? {
									id: tab.workspaceId,
									name: tab.workspaceName ?? tab.workspaceId,
									...(tab.cwd ? { cwd: tab.cwd } : {}),
								}
							: undefined;
					void openPlatformSession(tab.sessionId, tab.sessionName, workspace);
				} else {
					void performSessionSwitch(tab.sessionPath ?? tab.sessionId, { name: tab.sessionName });
				}
			}
			setShowHome(false);
			setShowResume(false);
		};
		const onOpenAccount = () => {
			setShowSettings(true);
			// Then navigate to the account section (handled by SettingsPanel via URL hash).
			window.location.hash = "account";
		};
		const onOpenModel = openModelPicker;
		const onOpenSession = () => setShowProjectPicker(true);
		const onSwitchProject = (e: Event) => {
			const detail = (e as CustomEvent).detail as { path?: string } | undefined;
			if (typeof detail?.path === "string" && detail.path) switchProjectRef.current(detail.path);
		};
		const onOpenResume = () => setShowResume(true);
		const onOpenSubagents = () => setRightSidebarTab("tasks");
		const onOpenTeams = () => setShowTeams(true);
		const onShowHotkeys = () => openSettingsSection("keybindings");
		const onShowChangelog = () => setShowChangelog(true);
		const onReload = async () => {
			try {
				const cmdsRes = await rpc.getCommands();
				setAvailableCommands(cmdsRes.commands ?? []);
			} catch (e) {
				console.error("reload commands failed", e);
			}
		};
		const onQuit = () => {
			void getCurrentWindow().close();
		};
		const onOpenSessionEvent = (event: Event) => {
			const path = (event as CustomEvent<{ readonly path?: unknown }>).detail?.path;
			if (typeof path === "string" && path !== "") void openSessionFile(path);
		};
		const onSetInterfaceMode = (event: Event) => {
			const mode = (event as CustomEvent<{ readonly mode?: unknown }>).detail?.mode;
			if (mode === "simple" || mode === "advanced" || mode === "ide") {
				useUiStore.getState().setInterfaceMode(mode);
			}
		};
		const onSetRightSidebarOpen = (event: Event) => {
			const open = (event as CustomEvent<{ readonly open?: unknown }>).detail?.open;
			if (typeof open === "boolean") useUiStore.getState().setRightSidebarOpen(open);
		};
		const onSetRightSidebarTab = (event: Event) => {
			const tab = (event as CustomEvent<{ readonly tab?: unknown }>).detail?.tab;
			const tabs: readonly RightSidebarTab[] = [
				"review",
				"files",
				"tasks",
				"projects",
				"office",
				"cron",
				"activity",
				"browser",
				"voice",
				"learn",
				"widgets",
				"documents",
				"canvases",
				"share",
			];
			if (typeof tab === "string" && (tabs as readonly string[]).includes(tab)) {
				useUiStore.getState().setRightSidebarTab(tab as RightSidebarTab);
			}
		};

		const onCloseOverlay = () => {
			setShowSettings(false);
			setShowCommandPalette(false);
			setShowFindBar(false);
		};
		// Realtime Computer Use opens the always-on-top HUD window so the user can watch it work.
		const onRealtimeHud = () => {
			void openHud().catch(() => undefined);
		};
		window.addEventListener("a-coder:close-overlay", onCloseOverlay);
		window.addEventListener("a-coder:open-settings", onOpenSettings);
		window.addEventListener("a-coder:find-in-page", onOpenFindBar);
		window.addEventListener("a-coder:command-palette", onOpenCommandPalette);
		window.addEventListener("a-coder:open-home", onOpenHome);
			window.addEventListener("a-coder:reopen-closed-tab", onReopenClosedTab);
		window.addEventListener("a-coder:open-account", onOpenAccount);
		window.addEventListener("a-coder:open-model-picker", onOpenModel);
		window.addEventListener("a-coder:open-session-picker", onOpenSession);
		window.addEventListener("a-coder:open-session", onOpenSessionEvent);
		window.addEventListener("a-coder:set-interface-mode", onSetInterfaceMode);
		window.addEventListener("a-coder:set-right-sidebar-open", onSetRightSidebarOpen);
		window.addEventListener("a-coder:set-right-sidebar-tab", onSetRightSidebarTab);
		window.addEventListener("a-coder:switch-project", onSwitchProject as EventListener);
		window.addEventListener("a-coder:open-resume", onOpenResume);
		window.addEventListener("a-coder:open-subagents", onOpenSubagents);
		window.addEventListener("a-coder:open-teams", onOpenTeams);
		window.addEventListener("a-coder:show-hotkeys", onShowHotkeys);
		window.addEventListener("a-coder:show-changelog", onShowChangelog);
		window.addEventListener("a-coder:reload", onReload);
		window.addEventListener("a-coder:quit", onQuit);
		window.addEventListener("a-coder:realtime-hud", onRealtimeHud);

		return () => {
			window.removeEventListener("a-coder:close-overlay", onCloseOverlay);
			window.removeEventListener("a-coder:open-settings", onOpenSettings);
			window.removeEventListener("a-coder:find-in-page", onOpenFindBar);
			window.removeEventListener("a-coder:command-palette", onOpenCommandPalette);
		window.removeEventListener("a-coder:open-home", onOpenHome);
		window.removeEventListener("a-coder:reopen-closed-tab", onReopenClosedTab);
			window.removeEventListener("a-coder:open-account", onOpenAccount);
			window.removeEventListener("a-coder:open-model-picker", onOpenModel);
			window.removeEventListener("a-coder:open-session-picker", onOpenSession);
			window.removeEventListener("a-coder:open-session", onOpenSessionEvent);
			window.removeEventListener("a-coder:set-interface-mode", onSetInterfaceMode);
			window.removeEventListener("a-coder:set-right-sidebar-open", onSetRightSidebarOpen);
			window.removeEventListener("a-coder:set-right-sidebar-tab", onSetRightSidebarTab);
		window.removeEventListener("a-coder:switch-project", onSwitchProject as EventListener);
		window.removeEventListener("a-coder:open-resume", onOpenResume);
			window.removeEventListener("a-coder:open-subagents", onOpenSubagents);
			window.removeEventListener("a-coder:open-teams", onOpenTeams);
			window.removeEventListener("a-coder:show-hotkeys", onShowHotkeys);
			window.removeEventListener("a-coder:show-changelog", onShowChangelog);
			window.removeEventListener("a-coder:reload", onReload);
			window.removeEventListener("a-coder:quit", onQuit);
			window.removeEventListener("a-coder:realtime-hud", onRealtimeHud);
		};
	}, [setAvailableCommands]);

	// Push the current session onto the closed-tabs stack before switching.
	const pushCurrentToClosedTabs = useCallback(() => {
		const ss = useSessionStore.getState();
		if (ss.sessionId && ss.sessionName) {
			useClosedTabsStore.getState().push({
				sessionId: ss.sessionId,
				...(ss.sessionFile ? { sessionPath: ss.sessionFile } : {}),
				sessionName: ss.sessionName,
				projectPath: useWorkspaceStore.getState().current,
				closedAt: Date.now(),
			});
		}
	}, []);

	// Escape stops an in-flight run (mirrors the CLI's Esc interrupt). Only acts
	// at base priority: approvals, palette, find bar, pickers, menus, and voice
	// calls own Esc first, via escape-layer priorities and their own handlers.
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.key !== "Escape" || e.repeat) return;
			if (e.defaultPrevented) return; // a higher layer already handled Esc
			if (!isTopEscapeLayer(ESCAPE_PRIORITY.engineStop)) return;
			if (!useSessionStore.getState().isStreaming) return;
			if (useSessionStore.getState().uiRequests.length > 0) return; // approval Esc = deny
			if (useVoiceCallStore.getState().active) return; // Esc = hang up
			e.preventDefault();
			e.stopPropagation();
			void abortRun();
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, []);

	// Voice call keybindings: Escape ends the call, Space barges an in-progress
	// reply. Capture-phase so they outrank dialogs sitting underneath the overlay.
	const voiceCallActive = useVoiceCallStore((s) => s.active);
	useEffect(() => {
		if (!voiceCallActive) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.preventDefault();
				e.stopPropagation();
				void voiceCall.stop();
				return;
			}
			if (e.code === "Space") {
				const phase = useVoiceCallStore.getState().phase;
				if (phase !== "speaking") return; // typing/listening untouched
				// Don't eat spaces meant for text fields.
				const target = e.target as HTMLElement | null;
				if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
					return;
				}
				e.preventDefault();
				e.stopPropagation();
				voiceCall.interrupt();
			}
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, [voiceCallActive]);

	// A starting call moves the right rail to the voice panel, wherever the
	// composer button that started it lives. Ending a call leaves the panel up.
	const isVoiceCallActive = useVoiceCallStore((s) => s.active);
	useEffect(() => {
		if (!isVoiceCallActive) return;
		useUiStore.getState().setRightSidebarTab("voice");
	}, [isVoiceCallActive]);

	// Realtime Computer Use: when a realtime call goes live, open the always-on-top HUD so
	// the user can watch the agent work (the voice plugin broadcasts the same-origin
	// snapshot; the HUD window itself renders the Realtime Computer Use strip).
	useEffect(() => {
		let opened = false;
		const tick = () => {
			let live = false;
			try {
				const raw = localStorage.getItem("a-coder.realtime-voice");
				if (raw) {
					const snapshot = JSON.parse(raw) as { active?: boolean; realtime?: boolean };
					live = snapshot.active === true && snapshot.realtime === true;
				}
			} catch {
				// ignore malformed snapshot
			}
			if (live && !opened) {
				opened = true;
				void openHud().catch(() => undefined);
			} else if (!live && opened) {
				opened = false;
			}
		};
		tick();
		const timer = window.setInterval(tick, 1000);
		return () => window.clearInterval(timer);
	}, []);

	// Hydrate the link-target preference once at boot (browser.card syncs it
	// live after that).
	useEffect(() => {
		void hydrateLinkTarget();
	}, []);

	// Background-session attention: needs-input sessions take priority over
	// merely-finished ones. Both feed the sidebar rail's notification orb.
	const needsBackgroundInputCount = useRuntimeStatusStore(
		(s) => Object.entries(s.needsInput).filter(([path, value]) => value && path !== sessionFile).length,
	);
	const backgroundFinishedCount = useRuntimeStatusStore(
		(s) => Object.keys(s.finishedWhileAway).filter((path) => path !== sessionFile).length,
	);
	const needsBackgroundInput = needsBackgroundInputCount > 0;
	const hasBackgroundFinished = backgroundFinishedCount > 0;
	const focusBackgroundSession = useCallback(() => {
		const status = useRuntimeStatusStore.getState();
		const needsInputPath = Object.entries(status.needsInput).find(([path, v]) => v && path !== sessionFile)?.[0];
		const target = needsInputPath ?? Object.keys(status.finishedWhileAway).find((p) => p !== sessionFile);
		if (!target) return;
		pushCurrentToClosedTabs();
		void performSessionSwitch(target);
	}, [sessionFile, pushCurrentToClosedTabs]);

	const handleReconnect = useCallback(async () => {
		unlistenRef.current?.();
		unlistenRef.current = null;
		await rpc.disconnect().catch(() => {});
		await connectEngine(effectiveCwd, { continueSession: true });
	}, [connectEngine, effectiveCwd]);

	// Switch to a different project: update the store, drop the engine + open
	// session tabs (tabs are per-project), and reconnect against the new cwd.
	// Phase 3 multi-project: switching projects no longer restarts the engine.
	// The engine hosts runtimes for any cwd (its registry already carries
	// per-runtime services), so a project switch is a session switch: resume
	// that project's most recent session, or start a new session in it.
	// Session headers and dialogs spell the same folder differently often
	// enough (real paths, casing, Windows verbatim paths) that compares must be
	// normalization-tolerant.
	const switchProject = useCallback(
		async (path: string) => {
			// Canonicalize once and use the resolved path everywhere: the folder
			// picker returns real paths, while session headers and recent lists
			// carry whatever spelling was used when the project was first opened.
			// Strict compares on those strings missed the resume filter and made
			// every other project switch fall back to a blank new session.
			const target = await rpc.canonicalizePath(path).catch(() => undefined);
			if (!target) {
				toast.error("Cannot open project", `${path} no longer exists.`);
				return;
			}
			const current = projectPath;
			if (current && samePath(current, target)) return;
			// One switch at a time across every surface: a second project click
			// while the engine is still moving is a no-op, not a race.
			if (useSwitchStore.getState().pending) return;
			const leaf = target.split(/[/\\]/).filter(Boolean).at(-1) ?? target;
			useSwitchStore.getState().begin({ kind: "project", path: target, name: leaf });
			try {
				const trusted = await rpc.getProjectTrust(target);
				if (!trusted) {
					// Stop at the trust modal; the switch continues on accept.
					pendingProjectRef.current = target;
					setTrustPrompt(target);
					return;
				}
				const res = await rpc.listSessions();
				const latest = (res.sessions ?? [])
					.filter((s) => samePath(s.cwd, target))
					.sort((a, b) => new Date(b.modified).getTime() - new Date(a.modified).getTime())[0];
				if (latest) {
					pushCurrentToClosedTabs();
					// The project switch owns the shared slot; the resume inside it
					// must not try to claim it (nor toast over the project error).
					await performSessionSwitch(latest.path, {
						skipGuard: true,
						silent: true,
						name: latest.name ?? latest.firstMessage?.slice(0, 60) ?? leaf,
					});
				} else {
					useWorkspaceStore.getState().setCurrent(target);
					await rpc.newSession(undefined, target);
				}
			} catch (e) {
				toast.error("Failed to switch project", e instanceof Error ? e.message : String(e));
			} finally {
				useSwitchStore.getState().clear(target);
			}
		},
		[projectPath, pushCurrentToClosedTabs],
	);
	switchProjectRef.current = switchProject;

	// Platform chat mode: when the local pref is on, hydrate the conversation from the session worker's
	// transcript whenever the engine session changes (or the flag is toggled on). The engine keeps its own
	// history; platform chat uses the worker's JSONL until the flag is off (and the next session switch).
	const platformChatEnabledPref = usePlatformChatEnabled();
	const sessionStatus = useSessionStore((s) => s.status);
	const sessionIdForHydration = useSessionStore((s) => s.sessionId);
	useEffect(() => {
		if (!platformChatEnabledPref || sessionStatus !== "connected") return;
		void hydratePlatformTranscript(platformSessionId()).catch((error: unknown) => {
			console.warn("platform transcript hydration failed", error);
		});
		// sessionIdForHydration/sessionFile drive re-hydration on engine session switches.
	}, [platformChatEnabledPref, sessionStatus, sessionIdForHydration, sessionFile]);

	// Keep the session tab strip in sync with the active session: ensure a tab
	// exists whenever the engine reports a session file (connect, resume, new
	// session, fork), and relabel it only once the name is authoritative for
	// that session. The optimistic switch path sets activePath first — before
	// get_state returns — so without this gate the effect would rename the
	// freshly activated tab with the PREVIOUS session's stale name.
	useEffect(() => {
		if (!sessionFile) return;
		if (isAuthoritativeSession(sessionFile)) {
			openTab(sessionFile, sessionName ?? "Untitled session");
			return;
		}
		// Name not authoritative yet (the switch response adoption or the
		// session_start sync is still in flight, or the event was lost): open the
		// tab unlabeled and pull the authoritative identity. get_state reflects
		// the engine's CURRENT session, so this can never apply another
		// session's name.
		openTab(sessionFile);
		void syncEngineState();
	}, [sessionFile, sessionName, openTab, syncEngineState]);

	// Keep the workspace indicator in sync with the ACTIVE SESSION's workspace:
	// switching conversations across projects is a session switch, and the
	// session's own cwd is the truth for "where does this session run".
	useEffect(() => {
		// In platform chat mode the workspace selector owns the project path (platform workspaces/cwds);
		// don't snap it back to the legacy engine session's cwd.
		if (platformChatEnabledPref) return;
		const dir = cwd?.replace(/\/+$/, "");
		if (dir && !samePath(dir, projectPath)) {
			setProjectPath(dir);
		}
	}, [cwd, projectPath, setProjectPath, platformChatEnabledPref]);

	// A session the user switches to is no longer "finished while away".
	useEffect(() => {
		if (sessionFile) markRuntimeVisited(sessionFile);
	}, [sessionFile, markRuntimeVisited]);

	// Question dialogs follow their session: stash the shown one when leaving,
	// promote a parked one when arriving.
	useEffect(() => {
		const leavingSession = shownQuestionSessionRef.current;
		if (leavingSession !== undefined && leavingSession !== sessionFile) {
			const { questionRequest: current, setQuestionRequest } = useSessionStore.getState();
			if (current && leavingSession) parkedQuestionsRef.current.set(leavingSession, current);
			setQuestionRequest(parkedQuestionsRef.current.get(sessionFile ?? "") ?? null);
		}
		shownQuestionSessionRef.current = sessionFile;
	}, [sessionFile]);

	const handleTrustAccept = async () => {
		if (!trustPrompt) return;
		const resuming = pendingProjectRef.current;
		pendingProjectRef.current = null;
		try {
			await rpc.setProjectTrust(trustPrompt, true);
			toast.success("Project trusted", trustPrompt);
		} catch (e) {
			toast.error("Failed to trust project", e instanceof Error ? e.message : String(e));
		} finally {
			setTrustPrompt(null);
		}
		// The switch stopped at the trust modal - continue it now that the
		// project is trusted (this is what made a first switch "not work").
		if (resuming) switchProjectRef.current?.(resuming);
	};

	const handleTrustDeny = async () => {
		if (!trustPrompt) return;
		try {
			await rpc.setProjectTrust(trustPrompt, false);
			toast.warning("Project not trusted", trustPrompt);
		} catch (e) {
			toast.error("Failed to set trust", e instanceof Error ? e.message : String(e));
		} finally {
			setTrustPrompt(null);
		}
	};

	const projectName = projectPath
		? (projectPath.split(/[/\\]/).filter(Boolean).at(-1) ?? projectPath)
		: "No project";

	// Build the command palette items from current app state.
	const commandItems = useMemo<CommandItem[]>(
		() => [
			{ id: "new-session", label: "New session", keybinding: "⌘N", group: "session", action: () => void startNewSession() },
			{ id: "abort", label: "Abort current turn", keybinding: "⌘.", group: "session", action: () => void rpc.sendCommand({ type: "abort" }) },
			{ id: "compact", label: "Compact context", group: "session", action: () => void rpc.sendCommand({ type: "compact" }) },
			{ id: "resume", label: "Resume another session", keybinding: "⇧⌘O", group: "session", action: () => setShowResume(true) },
				{ id: "model-picker", label: "Select model", keybinding: "⌘P", group: "navigate", action: openModelPicker },
			{ id: "project-picker", label: "Open project", group: "navigate", action: () => setShowProjectPicker(true) },
			{ id: "find", label: "Find in page", keybinding: "⌘F", group: "navigate", action: () => setShowFindBar(true) },
			{ id: "guided-tour", label: "Start guided tour", group: "navigate", action: () => useTourStore.getState().start() },
			{
				id: "plan-mode",
				label: "Toggle plan mode",
				group: "session",
				action: async () => {
					const store = useSessionStore.getState();
					const next = !store.planMode;
					store.setPlanMode(next);
					try {
						await rpc.setPlanMode(next);
						toast.success(next ? "Plan mode on" : "Plan mode off");
					} catch (e) {
						store.setPlanMode(!next);
						toast.error("Failed to set plan mode", e instanceof Error ? e.message : String(e));
					}
				},
			},
			{ id: "home", label: "Open home dashboard", keybinding: "⇧⌘H", group: "navigate", action: () => setShowHome(true) },
			{ id: "reopen-closed-tab", label: "Reopen closed session", keybinding: "⇧⌘T", group: "session", action: () => window.dispatchEvent(new CustomEvent("a-coder:reopen-closed-tab")) },
			{ id: "settings", label: "Open settings", keybinding: "⌘,", group: "settings", action: () => openSettingsSection("general") },
			{
				id: "settings-sections",
				label: "Settings sections",
				keywords: ["preferences", "appearance", "models", "voice", "browser", "privacy"],
				group: "settings",
				children: listNavItems().map((item) => ({
					id: `settings-${item.id}`,
					label: item.label,
					group: "settings",
					action: () => openSettingsSection(item.id),
				})),
			},
			{
				id: "theme-picker",
				label: "Change theme",
				hint: skin,
				keywords: ["skin", "appearance", "colors", "dark", "light"],
				group: "settings",
				children: SKIN_LIST.map((item) => ({
					id: `theme-${item.name}`,
					label: item.label,
					hint: item.description,
					group: "settings",
					commitPreview: true,
					onHighlight: () => applyNamedTheme(item.name, resolvedTheme),
					action: () => chooseSkin(item.name),
				})),
			},
			{ id: "hotkeys", label: "Show keyboard shortcuts", group: "settings", action: () => openSettingsSection("keybindings") },
			{ id: "changelog", label: "Show changelog", group: "settings", action: () => setShowChangelog(true) },
			{ id: "check-updates", label: "Check for updates", group: "settings", action: () => window.dispatchEvent(new CustomEvent("a-coder:check-updates")) },
			{ id: "subagents", label: "View running tasks", group: "tools", action: () => setRightSidebarTab("tasks") },
			{ id: "teams", label: "View teams", group: "tools", action: () => setShowTeams(true) },
			{ id: "memory", label: "View memory", group: "tools", action: () => setShowMemory(true) },
			{
				id: "interface-mode",
				label: "Interface mode",
				hint: interfaceMode === "ide" ? "IDE" : simple ? "Simple" : "Advanced",
				keywords: ["ui", "layout", "chrome", "simple", "advanced", "ide", "editor"],
				group: "view",
				children: [
					{
						id: "interface-simple",
						label: "Simple interface",
						hint: "Conversation-first",
						group: "view",
						action: () => setInterfaceMode("simple"),
					},
					{
						id: "interface-advanced",
						label: "Advanced interface",
						hint: "All panels and instrumentation",
						group: "view",
						action: () => setInterfaceMode("advanced"),
					},
					{
						id: "interface-ide",
						label: "IDE workspace",
						hint: "Editor, explorer, terminal",
						group: "view",
						action: () => setInterfaceMode("ide"),
					},
				],
			},
			{ id: "command-center", label: "Open command center", group: "navigate", action: () => setShowCommandCenter(true) },
			{
				id: "decisions",
				label: "Open decisions",
				keywords: ["inbox", "attention", "approvals", "scheduled", "triage"],
				group: "navigate",
				action: () => {
					setRightSidebarTab("activity");
					setRightSidebarOpen(true);
				},
			},
			{ id: "toggle-left-sidebar", label: leftSidebarOpen ? "Hide left sidebar" : "Show left sidebar", group: "view", action: () => setLeftSidebarOpen(!leftSidebarOpen) },
			{ id: "toggle-right-sidebar", label: rightSidebarOpen ? "Hide right sidebar" : "Show right sidebar", group: "view", action: () => setRightSidebarOpen(!rightSidebarOpen) },
			{
				id: "toggle-browser-panel",
				label: rightSidebarOpen && rightSidebarTab === "browser" ? "Close browser panel" : "Open browser panel",
				group: "view",
				action: () => {
					if (rightSidebarOpen && rightSidebarTab === "browser") {
						setRightSidebarOpen(false);
					} else {
						setRightSidebarTab("browser");
						setRightSidebarOpen(true);
					}
				},
			},
		],
		[
			leftSidebarOpen,
			rightSidebarOpen,
			setLeftSidebarOpen,
			setRightSidebarOpen,
			rightSidebarTab,
			setRightSidebarTab,
			simple,
			setInterfaceMode,
			resolvedTheme,
			skin,
		],
	);

	// Session list for the Command Center.
	const sessionList = useMemo(() => {
		const tree = useSessionTreeStore.getState();
		const sessions: Array<{ id: string; name: string; lastActive: number; messageCount: number }> = [];
		const walk = (nodes: typeof tree.tree) => {
			for (const node of nodes) {
				if (node.children.length > 0) walk(node.children);
				if (node.label) {
					sessions.push({
						id: node.id,
						name: node.label,
						lastActive: 0,
						messageCount: 0,
					});
				}
			}
		};
		walk(tree.tree);
		return sessions;
	}, []);

	// Sessions for the Home Dashboard (GroupableSession[]).
	const homeSessions = useMemo(() => {
		return sessionList.map((s) => ({
			id: s.id,
			name: s.name,
			lastActive: s.lastActive || Date.now(),
			projectPath: useWorkspaceStore.getState().current,
			projectName: useWorkspaceStore.getState().current.split("/").pop() || undefined,
		}));
	}, [sessionList]);

	// Usage stats for the Command Center.
	const statsState = useStatsStore((s) => s.stats);
	const usageStats = useMemo(() => {
		return {
			totalSessions: sessionList.length,
			totalApiCalls: statsState?.toolCalls ?? 0,
			totalInputTokens: statsState?.tokens?.input ?? 0,
			totalOutputTokens: statsState?.tokens?.output ?? 0,
		};
	}, [sessionList, statsState]);

	// Missing tools degrade features, they never block a chat. Surface what is
	// unavailable once per launch with a path to the recovery action.
	useEffect(() => {
		if (!depsReady) return;
		const report = useDepsStore.getState().report;
		const missing = missingRequired(report);
		if (missing.length === 0) return;
		const gitMissing = missing.find((tool) => tool.id === "git");
		const canInstallTools = gitMissing?.fix === "xcodeCommandLineTools";
		notice({
			id: "dependencies-missing",
			title:
				missing.length === 1
					? `${missing[0].label} isn't available`
					: "Some built-in tools aren't available",
			message: `Chatting still works. These won't: ${missing
				.map((tool) => tool.blocks.toLowerCase().replace(/\.$/, ""))
				.join("; ")}.`,
			tone: "warning",
			action: canInstallTools
				? {
						label: "Install Command Line Tools",
						onSelect: () => {
							void invoke("install_xcode_command_line_tools").catch((error) => {
								console.error("Command Line Tools install failed", error);
							});
						},
					}
				: {
						label: "Open settings",
						onSelect: () => {
							window.location.hash = "general";
							setShowSettings(true);
						},
					},
		});
	}, [depsReady]);

	if (!bootReady || !depsReady) {
		return (
			<div className="flex h-full w-full items-center justify-center bg-pi-bg text-pi-text">
				<div className="flex flex-col items-center gap-3">
					<Loader className="size-8" />
					<p className="text-sm text-pi-muted">Starting A-Coder Desktop…</p>
				</div>
				{!depsReady ? <DependencySetup onDone={markDepsReady} /> : null}
			</div>
		);
	}

	if (showOnboarding) {
		return (
			<OnboardingFlow
				onComplete={(path) => {
					if (path) setProjectPath(path);
					setShowOnboarding(false);
					if (!isFirstRunSetupComplete()) setShowFirstRunSetup(true);
				}}
			/>
		);
	}

	return (
		<div className="flex h-full w-full flex-col overflow-hidden bg-pi-bg text-pi-text">
			{/* ================== Startup loading screen ================== */}
			{!showOnboarding && <ConnectingOverlay pickerOpen={showProjectPicker} />}
			{/* ================== Custom titlebar (identity + tabs + actions) ================== */}
			<Titlebar
				onOpenCommandPalette={() => setShowCommandPalette(true)}
				onShowMemory={() => setShowMemory(true)}
				onToggleBrowser={() => {
					if (rightSidebarOpen && rightSidebarTab === "browser") {
						setRightSidebarOpen(false);
					} else {
						setRightSidebarTab("browser");
						setRightSidebarOpen(true);
					}
				}}
				browserOpen={rightSidebarOpen && rightSidebarTab === "browser"}
			/>

			{/* ================== Main row ================== */}
			<div className="flex min-h-0 flex-1">
				{/* ================== Left sidebar: rail + section drawer ================== */}
				<SidebarRail
					activeSection={leftSidebarOpen ? leftSidebarSection : null}
					onOpenSettings={() => {
						setShowHome(false);
						setCapabilitiesOpen(false);
						setShowSettings(true);
					}}
					onToggleSection={jumpToSidebarSection}
					needsBackgroundInput={needsBackgroundInput}
					hasBackgroundFinished={hasBackgroundFinished}
					needsBackgroundInputCount={needsBackgroundInputCount}
					backgroundFinishedCount={backgroundFinishedCount}
					onFocusBackground={focusBackgroundSession}
					capabilitiesOpen={capabilitiesOpen}
					onOpenCapabilities={() => {
						setShowHome(false);
						setShowSettings(false);
						setCapabilitiesOpen((open) => !open);
					}}
					onOpenHome={() => {
						setCapabilitiesOpen(false);
						setShowSettings(false);
						if (interfaceMode === "ide") setInterfaceMode("advanced");
						setShowHome(true);
					}}
					homeActive={showHome}
					onOpenScheduled={() => {
						setShowHome(false);
						setCapabilitiesOpen(false);
						setRightSidebarTab("cron");
						setRightSidebarOpen(true);
					}}
					onOpenPanel={(tab) => {
						setShowHome(false);
						setCapabilitiesOpen(false);
						setRightSidebarTab(tab);
						setRightSidebarOpen(true);
					}}
				/>
				<aside
					aria-hidden={!leftSidebarOpen}
					inert={!leftSidebarOpen}
					className={`relative flex shrink-0 overflow-hidden border-r border-pi-border bg-pi-surface transition-[width,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
						leftSidebarOpen ? "opacity-100" : "pointer-events-none border-r-0 opacity-0"
					}`}
					style={{
						width: leftSidebarOpen ? leftSidebarWidth : 0,
						...(leftSidebarResizing ? { transition: "none" } : {}),
					}}
				>
					<div className="flex h-full shrink-0 flex-col" style={{ width: leftSidebarWidth }}>
						{leftSidebarPresent && (
							<SidebarContent
								section={leftSidebarSection}
								projectPath={projectPath}
								projectName={projectName}
								homeActive={showHome}
								onOpenHome={() => {
									setCapabilitiesOpen(false);
									setShowSettings(false);
									if (interfaceMode === "ide") setInterfaceMode("advanced");
									setShowHome(true);
								}}
								onCloseHome={() => setShowHome(false)}
								onOpenScheduled={() => {
									setShowHome(false);
									setCapabilitiesOpen(false);
									setRightSidebarTab("cron");
									setRightSidebarOpen(true);
								}}
								onPickProject={(path) => void switchProject(path)}
								onOpenPicker={() => setShowProjectPicker(true)}
								onOpenSettings={() => {
									setShowHome(false);
									setCapabilitiesOpen(false);
									setShowSettings(true);
								}}
							/>
						)}
					</div>
				</aside>
				<ResizeHandle
					orientation="horizontal"
					value={leftSidebarWidth}
					ariaLabel="Resize sidebar"
					onResize={(next) => setLeftSidebarWidth(clampSize(next, 232, 420))}
					onResizeStart={() => setLeftSidebarResizing(true)}
					onResizeEnd={() => setLeftSidebarResizing(false)}
					className={`shrink-0 cursor-col-resize bg-transparent transition-[width,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] hover:bg-pi-accent/30 motion-reduce:transition-none ${
						leftSidebarOpen ? "w-1 opacity-100" : "pointer-events-none w-0 opacity-0"
					}`}
				/>

				{/* ================== Main column ================== */}
				<main className="flex min-w-0 flex-1 flex-col overflow-hidden">
					{availableUpdate &&
						(updateStatus === "available" ||
							updateStatus === "downloading" ||
							updateStatus === "ready-to-relaunch" ||
							updateStatus === "error") && (
							<UpdateBanner
								update={availableUpdate}
								onDismiss={() => dismissUpdate(availableUpdate.version)}
							/>
						)}
					{trustPrompt ? (
						<TrustPage
							cwd={trustPrompt}
							onAccept={() => void handleTrustAccept()}
							onDeny={() => void handleTrustDeny()}
						/>
					) : showFirstRunSetup && engineReady && !showOnboarding ? (
						<FirstRunSetup
							onClose={() => {
								setShowFirstRunSetup(false);
								useTourStore.getState().startForNewUser();
							}}
							onOpenSettings={() => {
								setShowFirstRunSetup(false);
								setShowSettings(true);
							}}
						/>
					) : capabilitiesOpen ? (
						<Capabilities
							cwd={projectPath}
							onClose={() => setCapabilitiesOpen(false)}
						/>
					) : showMemory ? (
						<MemoryPage onClose={() => setShowMemory(false)} />
					) : showChangelog ? (
						<ChangelogPage onClose={() => setShowChangelog(false)} />
					) : showResume ? (
						<SessionsPage
							onClose={() => setShowResume(false)}
							onResume={(sessionPath) => {
								setShowResume(false);
								pushCurrentToClosedTabs();
								void performSessionSwitch(sessionPath);
							}}
						/>
					) : showTeams ? (
						<TeamsPage onClose={() => setShowTeams(false)} />
					) : showCommandCenter ? (
						<CommandCenter
							open={showCommandCenter}
							onClose={() => setShowCommandCenter(false)}
							sessions={sessionList}
							stats={usageStats}
						/>
					) : showHome ? (
						<>
							<HomeDashboard
								open={showHome}
								onClose={() => setShowHome(false)}
								sessions={homeSessions}
								projectName={projectName}
								projectPath={projectPath}
								onOpenSession={async (sessionId) => {
									setShowHome(false);
									pushCurrentToClosedTabs();
									await performSessionSwitch(sessionId);
								}}
								onOpenProject={(path) => {
									setShowHome(false);
									void switchProject(path);
								}}
								onNewSession={() => {
									setShowHome(false);
									void startNewSession().catch(() => {});
								}}
								onOpenApprovals={() => {
									setShowHome(false);
									setRightSidebarTab("activity");
									setRightSidebarOpen(true);
								}}
								onOpenScheduled={() => {
									setShowHome(false);
									setRightSidebarTab("cron");
									setRightSidebarOpen(true);
								}}
								onOpenIde={() => {
									setShowHome(false);
									setInterfaceMode("ide");
								}}
								onOpenProjectPicker={() => {
									setShowHome(false);
									setShowProjectPicker(true);
								}}
								onOpenAllSessions={() => {
									setShowHome(false);
									setShowResume(true);
								}}
								onOpenModelPicker={openModelPicker}
								onStartTask={(text) => {
									setShowHome(false);
									requestAnimationFrame(() => {
										window.dispatchEvent(
											new CustomEvent("a-coder:submit-message", { detail: { text } }),
										);
									});
								}}
							/>
							<StatusBar projectPath={projectPath} onReconnect={handleReconnect} />
						</>
					) : ideMode ? (
						projectPath ? (
							IdeWorkspaceView ? (
								<IdeWorkspaceView projectPath={projectPath} cwd={cwd ?? undefined} />
							) : (
								<div className="flex flex-1 items-center justify-center text-sm text-pi-text-muted">
									The IDE workspace plugin is not loaded.
								</div>
							)
						) : (
							<div className="flex flex-1 items-center justify-center text-sm text-pi-text-muted">
								Open a project (⌘K → Open project) to use the IDE workspace.
							</div>
						)
					) : showSettings ? (
						<SettingsPanel
							onClose={() => {
								setShowSettings(false);
								setSettingsNavId(null);
							}}
							initialNavId={settingsNavId ?? undefined}
							cwd={cwd ?? projectPath ?? undefined}
						/>
					) : (
						<>
					<ChatContainer>
						<ChatBackdrop />
						<ExtensionSessionHeaderSlot session={sessionFile ?? projectPath ?? ""} />
						<MessageList />
						<TodoPanel />
						<TaskPanel />
						<RuntimePanel />
						{modalRequest && (
							<ApprovalPrompt
								request={modalRequest}
								onResolve={(response) => resolveUiRequest(modalRequest.id, response)}
							/>
						)}
						{permissionRequests.length > 0 &&
							(!approvalInlineMounted || permissionRequests.length > 1) && (
								<ApprovalCardStack requests={permissionRequests} />
							)}
						<Composer />
					</ChatContainer>
					<Butterbar />
					<StatusBar projectPath={projectPath} onReconnect={handleReconnect} />
						</>
					)}
				</main>

				{/* ================== Right sidebar (resizable drawer) ================== */}
				<ResizableRightSidebar
					open={rightSidebarOpen}
					width={rightSidebarWidth}
					projectPath={projectPath}
				/>
			</div>

			{/* ================== Toast notifications ================== */}
			<Toaster />
			<ConfirmHost />

			{showProjectPicker && (
				<ProjectSwitcher
					onClose={() => setShowProjectPicker(false)}
					onSelect={(path) => {
						setShowProjectPicker(false);
						void switchProject(path);
					}}
				/>
			)}

			{showModelPicker && (
				<ModelDropdown
					anchor={modelPickerAnchor}
					onClose={closeModelPicker}
					onSelect={(m) => {
						setShowModelPicker(false);
						return handleSelectModel(m);
					}}
				/>
			)}

			{/* Guided tour: above everything while active, so it can spotlight
			    the surfaces it drove open. */}
			<GuidedTour />

			{/* ================== Find bar (⌘F) ================== */}
			<FindBar open={showFindBar} onClose={() => setShowFindBar(false)} />

			{/* ================== Command palette (⌘K) ================== */}
			<CommandPalette
				open={showCommandPalette}
				commands={commandItems}
				onClose={() => setShowCommandPalette(false)}
				onDismiss={restoreTheme}
			/>

		</div>
	);
}


interface SidebarContentProps {
	section: "sessions" | "projects";
	projectPath: string | null;
	projectName: string;
	homeActive: boolean;
	onOpenHome: () => void;
	onCloseHome: () => void;
	onOpenScheduled: () => void;
	onPickProject: (path: string) => void;
	onOpenPicker: () => void;
	onOpenSettings: () => void;
}

/** The left drawer is the map: Home / Sessions / Scheduled up top, recents and
 *  projects in the middle, and the working-directory switcher pinned at the
 *  bottom with its branch and permission mode. */
function SidebarContent({
	section,
	projectPath,
	projectName,
	homeActive,
	onOpenHome,
	onCloseHome,
	onOpenScheduled,
	onPickProject,
	onOpenPicker,
	onOpenSettings,
}: SidebarContentProps) {
	const simple = useUiStore((state) => state.interfaceMode === "simple");
	const recentProjectCount = useWorkspaceStore((state) => state.recentProjects.length);
	const [showTree, setShowTree] = useState(false);
	const projectsRef = useRef<HTMLDivElement | null>(null);

	// Rail "Projects" opens the drawer on the projects list.
	useEffect(() => {
		if (section === "projects") {
			projectsRef.current?.scrollIntoView({ block: "start" });
		}
	}, [section]);

	return (
		<>
			<nav className="flex flex-col gap-px border-b border-pi-border p-2" aria-label="Workspace">
				<SidebarNavItem
					icon={House}
					label="Home"
					active={homeActive}
					onClick={onOpenHome}
				/>
				<SidebarNavItem
					icon={MessageSquare}
					label="Sessions"
					active={!homeActive}
					onClick={() => {
						if (homeActive) onCloseHome();
					}}
				/>
				<SidebarNavItem icon={CalendarClock} label="Scheduled" onClick={onOpenScheduled} />
			</nav>
			<ExtensionRailSlot slot="header" root={projectPath ?? ""} />

			<div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-2 py-2">
				<SessionList />
				{!simple && showTree && (
					<div className="mt-2 border-t border-pi-border/60 pt-2">
						<SessionTree />
					</div>
				)}
				{!simple && (
					<div className="mt-3 flex items-center gap-1 rounded-pi-md border border-pi-border/60 bg-pi-bg/40 px-2 py-1">
						<span className="font-mono text-4xs uppercase tracking-[0.16em] text-pi-text-faint">
							Session
						</span>
						<div className="ml-auto flex items-center gap-0.5">
							<SessionActions />
							<Tip content={showTree ? "Hide session tree" : "Show session tree"} placement="control">
								<button
									onClick={() => setShowTree((value) => !value)}
									aria-expanded={showTree}
									aria-label={showTree ? "Hide session tree" : "Show session tree"}
									className={`flex h-6 w-6 items-center justify-center rounded-pi-sm transition-hover focus-visible:shadow-focus focus-visible:outline-none ${
										showTree
											? "bg-pi-surface-raised text-pi-text"
											: "text-pi-text-faint hover:bg-pi-surface-raised hover:text-pi-text"
									}`}
								>
									<GitBranch className="h-3.5 w-3.5" />
								</button>
							</Tip>
						</div>
					</div>
				)}

				<div ref={projectsRef} className="mt-4 border-t border-pi-border/60 pt-2.5">
					<div className="mb-1 flex items-center justify-between px-2">
						<span className="flex items-center gap-1.5 font-mono text-4xs uppercase tracking-[0.18em] text-pi-text-faint">
							Projects
							{recentProjectCount > 0 && (
								<span className="tabular-nums tracking-normal text-pi-text-muted">
									{recentProjectCount}
								</span>
							)}
						</span>
						<button
							onClick={onOpenPicker}
							className="flex h-5 items-center gap-1 rounded-pi-sm px-1.5 text-3xs text-pi-text-muted transition-hover hover:bg-pi-surface-raised hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none"
						>
							<Plus className="h-3 w-3" />
							New
						</button>
					</div>
					<SidebarProjects onSelect={onPickProject} onAdd={onOpenPicker} />
				</div>
				<ExtensionRailSlot slot="body" root={projectPath ?? ""} />
			</div>

			{/* Footer: working-directory switcher pinned bottom-left. */}
			<div className="border-t border-pi-border p-2">
				<ProjectSwitcherCard projectPath={projectPath} projectName={projectName} onClick={onOpenPicker} />
				<button
					className="flex w-full items-center gap-2.5 rounded-pi-md px-2.5 py-2 text-left text-xs text-pi-text-muted transition-hover active-press hover:bg-pi-surface-raised hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none"
					onClick={onOpenSettings}
				>
					<Settings className="h-3.5 w-3.5 transition-smooth" />
					Settings
					<span className="ml-auto font-mono text-3xs text-pi-text-faint">⌘,</span>
				</button>
			</div>
		</>
	);
}

function SidebarNavItem({
	icon: Icon,
	label,
	active = false,
	onClick,
}: {
	icon: typeof House;
	label: string;
	active?: boolean;
	onClick: () => void;
}) {
	return (
		<button
			type="button"
			onClick={onClick}
			aria-current={active ? "page" : undefined}
			className={`flex w-full items-center gap-2.5 rounded-pi-md px-2.5 py-1.5 text-left text-xs transition-hover active-press focus-visible:shadow-focus focus-visible:outline-none ${
				active
					? "bg-pi-surface-raised text-pi-text shadow-[inset_0_0_0_1px_var(--pi-border)]"
					: "text-pi-text-secondary hover:bg-pi-surface-raised hover:text-pi-text"
			}`}
		>
			<Icon className={`h-3.5 w-3.5 ${active ? "text-pi-accent" : "text-pi-text-muted"}`} />
			{label}
		</button>
	);
}

const PERMISSION_CHIP: Record<string, { label: string; tone: string }> = {
	ask: {
		label: "ask",
		tone: "bg-pi-warning/10 text-pi-warning shadow-[inset_0_0_0_1px_var(--pi-border)]",
	},
	allow: { label: "allow", tone: "bg-pi-success/10 text-pi-success shadow-[inset_0_0_0_1px_var(--pi-border)]" },
	auto: { label: "auto", tone: "bg-pi-accent-soft text-pi-accent shadow-[inset_0_0_0_1px_var(--pi-border)]" },
	"read-only": { label: "read-only", tone: "bg-pi-surface-raised text-pi-text-muted shadow-[inset_0_0_0_1px_var(--pi-border)]" },
};

/** Bottom-left working-directory card: workspace name, git branch, permission mode. */
function ProjectSwitcherCard({
	projectPath,
	projectName,
	onClick,
}: {
	projectPath: string | null;
	projectName: string;
	onClick: () => void;
}) {
	const [branch, setBranch] = useState<string | null>(null);
	const permissionMode = useSessionStore((s) => s.permissionMode);
	const chip = PERMISSION_CHIP[permissionMode] ?? PERMISSION_CHIP.ask;

	useEffect(() => {
		if (!projectPath) {
			setBranch(null);
			return;
		}
		let cancelled = false;
		const load = () => {
			void rpc
				.gitStatus(projectPath)
				.then((status) => {
					if (!cancelled) setBranch(status.branch?.name ?? null);
				})
				.catch(() => {
					if (!cancelled) setBranch(null);
				});
		};
		load();
		window.addEventListener("a-coder:agent-files-changed", load);
		window.addEventListener("focus", load);
		return () => {
			cancelled = true;
			window.removeEventListener("a-coder:agent-files-changed", load);
			window.removeEventListener("focus", load);
		};
	}, [projectPath]);

	return (
		<button
			type="button"
			onClick={onClick}
			title="Switch working folder"
			data-project-switcher=""
			aria-haspopup="dialog"
			className="mb-1 flex w-full flex-col gap-1.5 rounded-pi-lg border border-pi-border bg-pi-bg px-2.5 py-2 text-left transition-hover hover:border-pi-border-strong focus-visible:shadow-focus focus-visible:outline-none"
		>
			<span className="flex min-w-0 items-center gap-1.5">
				<ChevronsUpDown className="h-3 w-3 shrink-0 text-pi-text-faint" />
				<span className="truncate font-serif text-sm font-semibold leading-tight tracking-tight text-pi-text">
					{projectName}
				</span>
			</span>
			<span className="flex min-w-0 items-center gap-1.5 font-mono text-4xs text-pi-text-muted">
				<GitBranch className="h-2.5 w-2.5 shrink-0" />
				<span className="min-w-0 truncate">{branch ?? "no branch"}</span>
				<span className={`ml-auto shrink-0 rounded-pi-sm px-1.5 py-0.5 ${chip.tone}`}>{chip.label}</span>
			</span>
		</button>
	);
}

interface SidebarRailProps {
	/** The open drawer's section; null while the drawer is closed. */
	activeSection: "sessions" | "projects" | null;
	onOpenSettings: () => void;
	onToggleSection: (section: "sessions" | "projects") => void;
	/** A background session is blocked on a permission prompt / dialog. */
	needsBackgroundInput: boolean;
	/** A background turn finished since its session was last visited. */
	hasBackgroundFinished: boolean;
	needsBackgroundInputCount: number;
	backgroundFinishedCount: number;
	onFocusBackground: () => void;
	capabilitiesOpen: boolean;
	onOpenCapabilities: () => void;
	onOpenHome: () => void;
	homeActive: boolean;
	onOpenScheduled: () => void;
	onOpenPanel: (tab: "office" | "learn" | "browser" | "voice") => void;
}

/** 40px icon rail: Home, Sessions, Scheduled, Capabilities, More — then attention + Settings. */
function SidebarRail({
	activeSection,
	onOpenSettings,
	onToggleSection,
	needsBackgroundInput,
	hasBackgroundFinished,
	needsBackgroundInputCount,
	backgroundFinishedCount,
	onFocusBackground,
	capabilitiesOpen,
	onOpenCapabilities,
	onOpenHome,
	homeActive,
	onOpenScheduled,
	onOpenPanel,
}: SidebarRailProps) {
	const [moreOpen, setMoreOpen] = useState(false);

	const moreItems: Array<{ label: string; icon: typeof House; onClick: () => void; active?: boolean }> = [
		{ label: "Office", icon: House, onClick: () => onOpenPanel("office") },
		{ label: "Learning", icon: GraduationCap, onClick: () => onOpenPanel("learn") },
		{ label: "Browser", icon: Globe, onClick: () => onOpenPanel("browser") },
		{ label: "Voice", icon: PhoneCall, onClick: () => onOpenPanel("voice") },
	];

	return (
		<aside
			data-tour-id="tour-left-rail"
			className="relative flex w-10 shrink-0 flex-col items-center gap-1.5 border-r border-pi-border bg-pi-surface/80 py-2.5"
		>
			<RailIconButton
				icon={House}
				label="Home"
				active={homeActive}
				onClick={onOpenHome}
			/>
			<RailIconButton
				icon={MessageSquare}
				label="Sessions"
				active={activeSection === "sessions" && !homeActive}
				badge={needsBackgroundInputCount + backgroundFinishedCount}
				badgeTone={needsBackgroundInputCount > 0 ? "warning" : "success"}
				onClick={() => onToggleSection("sessions")}
			/>
			<RailIconButton
				icon={CalendarClock}
				label="Scheduled"
				onClick={onOpenScheduled}
			/>
			<RailIconButton
				icon={Blocks}
				label="Capabilities"
				active={capabilitiesOpen}
				tourId="tour-capabilities"
				onClick={onOpenCapabilities}
			/>
			<RailIconButton
				icon={Ellipsis}
				label="More"
				active={moreOpen}
				onClick={() => setMoreOpen((open) => !open)}
			/>
			{moreOpen && (
				<>
					<button
						type="button"
						aria-label="Close menu"
						tabIndex={-1}
						className="fixed inset-0 z-popover cursor-default"
						onClick={() => setMoreOpen(false)}
					/>
					<div
						role="menu"
						aria-label="More surfaces"
						className="absolute left-full top-24 z-popover ml-1 w-44 rounded-pi-lg border border-pi-border bg-pi-surface-overlay p-1 shadow-overlay"
					>
						{moreItems.map(({ label, icon: Icon, onClick, active }) => (
							<button
								key={label}
								type="button"
								role="menuitem"
								onClick={() => {
									setMoreOpen(false);
									onClick();
								}}
								className={`flex w-full items-center gap-2 rounded-pi-sm px-2 py-1.5 text-left text-2xs transition-hover focus-visible:outline-none ${
									active
										? "bg-pi-accent-soft text-pi-accent"
										: "text-pi-text-secondary hover:bg-pi-surface-raised hover:text-pi-text"
								}`}
							>
								<Icon className="h-3 w-3" />
								{label}
							</button>
						))}
					</div>
				</>
			)}

			<div className="flex-1" />
			<BackgroundAttentionOrb
				needsInput={needsBackgroundInput}
				finished={hasBackgroundFinished}
				onClick={onFocusBackground}
			/>
			<RailIconButton icon={Settings} label="Settings" onClick={onOpenSettings} />
		</aside>
	);
}

function RailIconButton({
	icon: Icon,
	label,
	active = false,
	badge = 0,
	badgeTone = "success",
	tourId,
	onClick,
}: {
	icon: typeof House;
	label: string;
	active?: boolean;
	badge?: number;
	badgeTone?: "warning" | "success";
	tourId?: string;
	onClick: () => void;
}) {
	const accessibilityLabel = badge > 0 ? `${label} (${badge} need attention)` : label;
	return (
		<button
			type="button"
			onClick={onClick}
			{...(tourId ? { "data-tour-id": tourId } : {})}
			aria-label={accessibilityLabel}
			title={label}
			className={`relative flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-pi-md transition-hover active-press focus-visible:shadow-focus focus-visible:outline-none ${
				active
					? "bg-pi-surface-raised text-pi-text shadow-[inset_0_0_0_1px_var(--pi-border)]"
					: "text-pi-text-muted hover:bg-pi-surface-raised hover:text-pi-text"
			}`}
		>
			<Icon className="h-4 w-4" />
			{badge > 0 && (
				<span
					aria-hidden
					className={`absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full ${
						badgeTone === "warning" ? "bg-pi-warning" : "bg-pi-success"
					}`}
				/>
			)}
		</button>
	);
}

/**
 * Notification orb in the sidebar rail — lights up when a background session
 * needs the user: a turn is blocked on a permission prompt / dialog (amber,
 * pulsing) or a background turn finished since the session was last visited
 * (green). Clicking jumps to the most urgent background session.
 */
function BackgroundAttentionOrb({
	needsInput,
	finished,
	onClick,
}: {
	needsInput: boolean;
	finished: boolean;
	onClick: () => void;
}) {
	if (!needsInput && !finished) return null;
	const urgent = needsInput;
	return (
		<button
			onClick={onClick}
			className="relative flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-pi-text-muted transition-hover hover:bg-pi-surface-raised hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none"
			aria-label={urgent ? "A background session needs your input" : "A background turn finished"}
			title={urgent ? "A background session needs your input" : "A background turn finished"}
		>
			<Bell className={`h-4 w-4 ${urgent ? "text-pi-warning" : ""}`} />
			<span
				className={`absolute right-1 top-1 h-2 w-2 rounded-full ${
					urgent ? "animate-pulse bg-pi-warning" : "bg-pi-success"
				}`}
				aria-hidden
			/>
		</button>
	);
}

function ResizableRightSidebar({
	open,
	width,
	projectPath,
}: {
	open: boolean;
	width: number;
	projectPath: string | null;
}) {
	const { setRightSidebarWidth } = useUiStore();
	const [isResizing, setIsResizing] = useState(false);
	const present = usePresence(open);
	// Wide enough that the rail (44px) still leaves the panels usable, e.g.
	// Git diff lines at their smallest.
	const MIN_WIDTH = 280;
	/** Wide enough to comfortably view rendered HTML artifacts. */
	const MAX_WIDTH = 960;

	// Never let the rail squeeze the chat/composer below readable width.
	const clampWidth = (w: number) => {
		const viewportMax = Math.max(MIN_WIDTH, window.innerWidth - 480);
		return Math.min(MAX_WIDTH, viewportMax, Math.max(MIN_WIDTH, w));
	};
	// A width saved on a larger display must not clip the rail off-screen when
	// the window gets smaller; only the displayed width is clamped so a later
	// resize back up can still use the saved preference.
	const effectiveWidth = clampWidth(width);

	const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
		e.preventDefault();
		setIsResizing(true);

		const handle = e.currentTarget;
		const pointerId = e.pointerId;
		const startX = e.clientX;
		const startWidth = effectiveWidth;
		const previousCursor = document.body.style.cursor;
		const previousUserSelect = document.body.style.userSelect;
		let active = true;

		handle.setPointerCapture?.(pointerId);
		document.body.style.cursor = "col-resize";
		document.body.style.userSelect = "none";

		// pointermove outpaces 60fps and each setRightSidebarWidth reflows the
		// shell, so coalesce to one apply per animation frame (commits on cleanup).
		const resize = rafCoalesce((w: number) => setRightSidebarWidth(w));

		const handleMove = (moveEvent: PointerEvent) => {
			if (!active) return;
			const delta = startX - moveEvent.clientX;
			resize.push(clampWidth(startWidth + delta));
		};

		const cleanup = () => {
			if (!active) return;
			active = false;
			resize.finish();
			document.body.style.cursor = previousCursor;
			document.body.style.userSelect = previousUserSelect;
			handle.releasePointerCapture?.(pointerId);
			window.removeEventListener("pointermove", handleMove, true);
			window.removeEventListener("pointerup", cleanup, true);
			window.removeEventListener("pointercancel", cleanup, true);
			window.removeEventListener("blur", cleanup);
			handle.removeEventListener("lostpointercapture", cleanup);
			setIsResizing(false);
		};

		window.addEventListener("pointermove", handleMove, true);
		window.addEventListener("pointerup", cleanup, true);
		window.addEventListener("pointercancel", cleanup, true);
		window.addEventListener("blur", cleanup);
		handle.addEventListener("lostpointercapture", cleanup);
	};

	return (
		<aside
			data-tour-id="tour-right-sidebar"
			aria-hidden={!open}
			inert={!open}
			className={`relative shrink-0 overflow-hidden border-l border-pi-border bg-pi-surface transition-[width,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
				open ? "opacity-100" : "pointer-events-none border-l-0 opacity-0"
			}`}
			style={{
				width: open ? effectiveWidth : 0,
				...(isResizing ? { transition: "none" } : {}),
			}}
		>
			{present && (
				<div className="flex h-full shrink-0 flex-col" style={{ width: effectiveWidth }}>
					<RightSidebar projectPath={projectPath} />
					{/* Resize handle */}
					<div
						className={`absolute left-0 top-0 z-10 h-full w-1 cursor-col-resize transition-colors hover:bg-pi-accent ${
							isResizing ? "bg-pi-accent" : "bg-transparent"
						} ${open ? "" : "pointer-events-none"}`}
						onPointerDown={handlePointerDown}
						onDoubleClick={() => {
							triggerHaptic("selection");
							setRightSidebarWidth(320);
						}}
						title="Drag to resize · double-click to reset"
					/>
				</div>
			)}
		</aside>
	);
}

function ChatContainer({ children }: { children: React.ReactNode }) {
	const { leftSidebarOpen, rightSidebarOpen, rightSidebarWidth } = useUiStore();

	// Drawer-aware rhythm. When a drawer is open we keep a compact gutter because
	// the drawer already consumes room; when collapsed we expand the gutter to
	// use the freed margin real estate.
	const leftGutter = leftSidebarOpen ? "1.75rem" : "3.5rem";
	const rightGutter = rightSidebarOpen ? "1.75rem" : "3.5rem";
	// Slightly increase the right gutter for very wide right panels so content
	// does not sit flush against the drawer.
	const rightDrawerPadding = rightSidebarOpen ? Math.max(0, rightSidebarWidth - 240) * 0.05 : 0;

	return (
		<div
			// Hermes-parity paint/layout containment on the chat bounds: gives the
			// transcript + approval surfaces their own compositing boundary, which
			// the WKWebView layer tree needs to stay stable while tool rows and
			// approval cards mount.
			className="relative flex min-h-0 flex-1 flex-col overflow-hidden [contain:layout_paint]"
			style={{
				["--chat-gutter" as string]: `clamp(1.75rem, ${leftGutter}, 4rem)`,
				["--chat-gutter-right" as string]: `calc(${rightGutter} + ${rightDrawerPadding}px)`,
			}}
		>
			{children}
		</div>
	);
}
