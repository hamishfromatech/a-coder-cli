import { type PointerEvent as ReactPointerEvent, useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, Loader2, Pencil, Plus, X } from "lucide-react";
import { startNewSession } from "../lib/new-session";
import {
	newPlatformSession,
	openPlatformSession,
	platformSessionId,
	platformWorkspace,
	usePlatformChatEnabled,
} from "../lib/platform-chat";
import { usePlatformSessionStore } from "../stores/platform-session-store";
import { usePlatformTabsStore, type PlatformTab } from "../stores/platform-tabs-store";
import { useTabsStore } from "../stores/tabs-store";
import { useSessionStore } from "../stores/session-store";
import { performSessionSwitch } from "../lib/session-switch";
import { useRuntimeStatusStore } from "../stores/runtime-status-store";
import { useSessionTranscriptsStore } from "../stores/session-transcripts-store";
import { useSwitchStore } from "../stores/switch-store";
import { useClosedTabsStore } from "../stores/closed-tabs-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import { toast } from "../stores/toast-store";

function TabUnreadDot({ path, active }: { path: string; active: boolean }) {
	const unread = useSessionTranscriptsStore((s) => s.transcripts[path]?.unread ?? 0);
	if (active || unread === 0) return null;
	return <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-pi-accent" aria-label={`${unread} unread background updates`} />;
}

/** Session tab strip, mounted inside the titlebar so the app has one top row.
 *  Each tab is a session (engine file or platform worker id); clicking switches
 *  the active chat, the "+" starts a new session/tab, and the close button
 *  drops the tab (switching to a neighbor, or starting fresh if it was the last
 *  one). Tabs drag to reorder with pointer capture (mouse, pen or touch, from
 *  anywhere except tab action buttons) and close on middle click; ⌘⇧[ / ⌘⇧]
 *  cycle like browser tabs. The active engine tab carries the session-actions
 *  caret (rename / pin / fork / delete); the active platform tab carries the
 *  inline rename pencil. */
export function SessionTabs({
	onOpenMenu,
	onRename,
}: {
	onOpenMenu?: (element: HTMLElement) => void;
	/** Platform mode has no engine actions menu, so rename gets its own affordance. */
	onRename?: () => void;
}) {
	const tabs = useTabsStore((s) => s.tabs);
	const activePath = useTabsStore((s) => s.activePath);
	const closeTab = useTabsStore((s) => s.closeTab);
	const isStreaming = useSessionStore((s) => s.isStreaming);
	const sessionName = useSessionStore((s) => s.sessionName);
	const engineSessionId = useSessionStore((s) => s.sessionId);
	const engineSessionFile = useSessionStore((s) => s.sessionFile);
	const platformMode = usePlatformChatEnabled();
	const platformTabs = usePlatformTabsStore((s) => s.tabs);
	const platformActiveId = usePlatformSessionStore((s) => s.activeId);
	const pending = useSwitchStore((s) => s.pending);
	const bgRunning = useRuntimeStatusStore((s) => s.running);
	const finishedWhileAway = useRuntimeStatusStore((s) => s.finishedWhileAway);
	const bgRuntimeCount = useRuntimeStatusStore(
		(s) => Object.keys(s.running).filter((p) => p !== activePath).length,
	);
	const [draggingId, setDraggingId] = useState<string | null>(null);
	const tablistRef = useRef<HTMLDivElement | null>(null);
	const dragRef = useRef<{
		id: string;
		startX: number;
		startY: number;
		pointerId: number | undefined;
		moved: boolean;
	} | null>(null);
	const suppressClickRef = useRef(false);
	const reorderRef = useRef<(id: string, index: number) => void>(() => undefined);
	const busy = Boolean(pending);

	reorderRef.current = (id, index) => {
		if (platformMode) usePlatformTabsStore.getState().moveTabToIndex(id, index);
		else useTabsStore.getState().moveTabToIndex(id, index);
	};

	// Pointer-based tab dragging (browser behaviour): press anywhere on a tab
	// except its action buttons, drag past the reorder threshold, and move to
	// the slot under the pointer. Works in the desktop WebView without relying
	// on HTML5 drag-and-drop quirks inside scrollable strips.
	useEffect(() => {
		const onPointerMove = (event: PointerEvent) => {
			const drag = dragRef.current;
			if (!drag) return;
			if (drag.pointerId !== undefined && event.pointerId !== undefined && event.pointerId !== drag.pointerId) {
				return;
			}
			if (!drag.moved) {
				if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 4) return;
				drag.moved = true;
				setDraggingId(drag.id);
			}
			event.preventDefault();
			const list = tablistRef.current;
			if (!list) return;
			const tabEls = Array.from(list.querySelectorAll<HTMLElement>("[data-session-tab-id]"));
			if (tabEls.length === 0) return;
			const ids = tabEls.map((el) => el.dataset.sessionTabId ?? "");
			const sourceIndex = ids.indexOf(drag.id);
			if (sourceIndex < 0) return;
			let insertIndex = tabEls.length;
			for (let i = 0; i < tabEls.length; i++) {
				const rect = tabEls[i]!.getBoundingClientRect();
				if (event.clientX < rect.left + rect.width / 2) {
					insertIndex = i;
					break;
				}
			}
			let finalIndex = insertIndex;
			if (sourceIndex < insertIndex) finalIndex -= 1;
			finalIndex = Math.max(0, Math.min(tabEls.length - 1, finalIndex));
			if (finalIndex !== sourceIndex) reorderRef.current(drag.id, finalIndex);
		};
		const endDrag = (event: PointerEvent) => {
			const drag = dragRef.current;
			if (!drag) return;
			if (drag.pointerId !== undefined && event.pointerId !== undefined && event.pointerId !== drag.pointerId) {
				return;
			}
			if (drag.moved) {
				suppressClickRef.current = true;
				window.setTimeout(() => {
					suppressClickRef.current = false;
				}, 0);
			}
			dragRef.current = null;
			setDraggingId(null);
		};
		window.addEventListener("pointermove", onPointerMove, { passive: false });
		window.addEventListener("pointerup", endDrag);
		window.addEventListener("pointercancel", endDrag);
		return () => {
			window.removeEventListener("pointermove", onPointerMove);
			window.removeEventListener("pointerup", endDrag);
			window.removeEventListener("pointercancel", endDrag);
		};
	}, []);

	const beginTabDrag = (event: ReactPointerEvent<HTMLElement>, id: string) => {
		if (event.button !== 0) return;
		const target = event.target as HTMLElement | null;
		const actionButton = target?.closest("button");
		if (actionButton && !actionButton.hasAttribute("data-session-tab-label")) return;
		dragRef.current = {
			id,
			startX: event.clientX,
			startY: event.clientY,
			pointerId: event.pointerId,
			moved: false,
		};
	};

	const runUnlessDragClick = (action: () => void) => {
		if (suppressClickRef.current) {
			suppressClickRef.current = false;
			return;
		}
		action();
	};

	const activePlatformId = platformActiveId ?? platformSessionId();

	// Ensure the active platform session has a tab (startup, engine-mapped
	// sessions, sessions opened from a panel before the strip mounted) and keep
	// its title in sync with authoritative renames/new-session names.
	useEffect(() => {
		if (!platformMode) return;
		const id = platformSessionId();
		const existing = usePlatformTabsStore.getState().tabs.find((tab) => tab.id === id);
		const label = sessionName?.trim();
		if (!existing) {
			const workspace = platformWorkspace();
			usePlatformTabsStore.getState().ensureTab({
				id,
				name: label || "Platform session",
				...(workspace
					? {
							workspaceId: workspace.id,
							workspaceName: workspace.name,
							...(workspace.cwd ? { cwd: workspace.cwd } : {}),
						}
					: {}),
			});
		} else if (label && existing.name !== label) {
			usePlatformTabsStore.getState().renameTab(id, label);
		}
	}, [platformMode, platformActiveId, sessionName, engineSessionId, engineSessionFile]);

	const switchTo = useCallback(
		async (path: string) => {
			if (path === activePath || useSwitchStore.getState().pending) return;
			const tab = useTabsStore.getState().tabs.find((entry) => entry.path === path);
			await performSessionSwitch(path, { name: tab?.name ?? null });
		},
		[activePath],
	);

	const switchPlatformTab = useCallback(async (tab: PlatformTab) => {
		const current = usePlatformSessionStore.getState().activeId ?? platformSessionId();
		if (tab.id === current || useSwitchStore.getState().pending) return;
		const started = useSwitchStore.getState().begin({ kind: "session", path: tab.id, name: tab.name });
		if (!started) return;
		try {
			const workspace =
				tab.workspaceId !== undefined
					? {
							id: tab.workspaceId,
							name: tab.workspaceName ?? tab.id,
							...(tab.cwd ? { cwd: tab.cwd } : {}),
						}
					: undefined;
			await openPlatformSession(tab.id, tab.name, workspace);
		} catch (error) {
			toast.error("Failed to switch session", error instanceof Error ? error.message : String(error));
		} finally {
			useSwitchStore.getState().clear(tab.id);
		}
	}, []);

	const cycle = useCallback(
		(direction: 1 | -1) => {
			if (useSwitchStore.getState().pending) return;
			if (platformMode) {
				const platformState = usePlatformTabsStore.getState().tabs;
				if (platformState.length < 2) return;
				const currentId = usePlatformSessionStore.getState().activeId ?? platformSessionId();
				const index = platformState.findIndex((tab) => tab.id === currentId);
				const next = platformState[(index + direction + platformState.length) % platformState.length];
				if (next) void switchPlatformTab(next);
				return;
			}
			const state = useTabsStore.getState();
			if (state.tabs.length < 2) return;
			const index = state.tabs.findIndex((tab) => tab.path === state.activePath);
			const next = state.tabs[(index + direction + state.tabs.length) % state.tabs.length];
			if (next) void performSessionSwitch(next.path, { name: next.name });
		},
		[platformMode, switchPlatformTab],
	);

	// Browser-style session cycling. `code` keeps it working on layouts where
	// Shift turns the bracket into `{`/`}`.
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.defaultPrevented || !(event.metaKey || event.ctrlKey) || !event.shiftKey) return;
			if (event.code !== "BracketLeft" && event.code !== "BracketRight") return;
			event.preventDefault();
			cycle(event.code === "BracketRight" ? 1 : -1);
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [cycle]);

	const startNew = async () => {
		try {
			// In platform mode "new" means a fresh platform session (a newly
			// prepared session in the active workspace), not an engine session.
			await (platformMode ? newPlatformSession() : startNewSession());
		} catch (e) {
			toast.error("Failed to start new session", e instanceof Error ? e.message : String(e));
		}
	};

	const onClose = async (path: string) => {
		// Don't close the active tab mid-stream — the engine is writing to it.
		// Switching TO another tab mid-stream is allowed: the engine aborts the
		// in-flight turn and persists it as an aborted message before switching.
		if (path === activePath && isStreaming) return;
		const closing = tabs.find((tab) => tab.path === path);
		if (closing) {
			useClosedTabsStore.getState().push({
				sessionId: closing.path,
				sessionPath: closing.path,
				sessionName: closing.name,
				projectPath: useWorkspaceStore.getState().current ?? "",
				closedAt: Date.now(),
			});
		}
		const next = closeTab(path);
		if (next) {
			await switchTo(next);
		} else if (tabs.length <= 1) {
			await startNew();
		}
	};

	const onClosePlatform = async (tab: PlatformTab) => {
		const current = usePlatformSessionStore.getState().activeId ?? platformSessionId();
		const active = tab.id === current;
		if (active && isStreaming) return;
		const currentTabs = usePlatformTabsStore.getState().tabs;
		const index = currentTabs.findIndex((entry) => entry.id === tab.id);
		if (index < 0) return;
		const neighbor = currentTabs[index + 1] ?? currentTabs[index - 1] ?? null;
		useClosedTabsStore.getState().push({
			sessionId: tab.id,
			sessionName: tab.name,
			projectPath: tab.cwd ?? "",
			closedAt: Date.now(),
			platform: true,
			...(tab.workspaceId !== undefined
				? { workspaceId: tab.workspaceId, workspaceName: tab.workspaceName ?? tab.workspaceId }
				: {}),
			...(tab.cwd ? { cwd: tab.cwd } : {}),
		});
		usePlatformTabsStore.getState().closeTab(tab.id);
		if (!active) return;
		if (neighbor) {
			await switchPlatformTab(neighbor);
		} else {
			await startNew();
		}
	};

	if (platformMode) {
		return (
			<div
				data-tour-id="tour-session-tabs"
				className="relative flex h-full min-w-0 flex-1 items-center"
				aria-busy={busy}
			>
				<div className="flex h-full min-w-0 flex-1 items-stretch gap-0.5">
					<div
						ref={tablistRef}
						role="tablist"
						aria-label="Open sessions"
						className={`flex min-w-0 shrink items-stretch gap-0.5 overflow-x-auto ${draggingId ? "select-none" : ""}`}
					>
						{platformTabs.map((tab) => {
							const active = tab.id === activePlatformId;
							const switching = pending?.kind === "session" && pending.path === tab.id;
							return (
								<div
									key={tab.id}
									role="tab"
									aria-selected={active}
									data-session-tab-id={tab.id}
									{...(active ? { "data-platform-session-tab": "" } : {})}
									onPointerDown={(event) => beginTabDrag(event, tab.id)}
									onAuxClick={(event) => {
										if (event.button === 1) {
											event.preventDefault();
											void onClosePlatform(tab);
										}
									}}
									className={`group/tab relative my-1 flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs transition-hover ${
										active
											? "bg-pi-surface-raised text-pi-text"
											: "text-pi-text-muted hover:bg-pi-surface-raised/60 hover:text-pi-text"
									} ${draggingId === tab.id ? "opacity-50" : ""}`}
								>
									<button
										type="button"
										data-session-tab-label
										onClick={() =>
											runUnlessDragClick(() => {
												if (!active) void switchPlatformTab(tab);
											})
										}
										disabled={busy && !switching}
										className="max-w-40 truncate text-left focus-visible:outline-none disabled:cursor-default"
									>
										{switching ? (
											<span className="inline-flex items-center gap-1.5">
												<Loader2 className="h-3 w-3 animate-spin" aria-hidden />
												<span className="truncate">{tab.name || "Platform session"}</span>
											</span>
										) : (
											<span className="flex min-w-0 items-center gap-1.5">
												<span className="truncate">{tab.name || "Platform session"}</span>
												{active && isStreaming && (
													<span
														className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-pi-accent"
														aria-label="streaming"
													/>
												)}
											</span>
										)}
									</button>
									<span className="shrink-0 rounded-sm bg-pi-surface-overlay px-1 font-mono text-4xs uppercase tracking-[0.14em] text-pi-text-faint">
										platform
									</span>
									{active && onRename && (
										<button
											type="button"
											onClick={() =>
												runUnlessDragClick(() => {
													onRename();
												})
											}
											className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-pi-text-faint transition-smooth hover:bg-pi-surface-overlay hover:text-pi-text focus-visible:outline-none"
											aria-label="Rename session"
											title="Rename session"
										>
											<Pencil className="h-3 w-3" />
										</button>
									)}
									<button
										type="button"
										onClick={() =>
											runUnlessDragClick(() => {
												void onClosePlatform(tab);
											})
										}
										disabled={busy}
										className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-pi-text-faint opacity-0 transition-all hover:bg-pi-surface-overlay hover:text-pi-text disabled:cursor-default group-hover/tab:opacity-100 focus-visible:opacity-100"
										aria-label={`Close ${tab.name || "session"}`}
									>
										<X className="h-3 w-3" />
									</button>
									{switching && (
										<span className="h-1.5 w-1.5 shrink-0 rounded-full bg-pi-accent" aria-hidden />
									)}
								</div>
							);
						})}
					</div>
					<button
						type="button"
						onClick={() => void startNew()}
						disabled={busy}
						className="my-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-pi-text-muted hover-paint hover:bg-pi-surface-raised hover:text-pi-text disabled:cursor-default disabled:opacity-40 focus-visible:shadow-focus focus-visible:outline-none"
						aria-label="New session"
						title="New platform session"
					>
						<Plus className="h-3.5 w-3.5" />
					</button>
				</div>
				{pending && (
					<div className="absolute inset-x-0 -bottom-px h-0.5 overflow-hidden" aria-hidden>
						<div className="switch-progress h-full w-1/3 rounded-full bg-pi-accent/70" />
					</div>
				)}
			</div>
		);
	}

	if (tabs.length === 0) return null;

	return (
		<div
			data-tour-id="tour-session-tabs"
			className="relative flex h-full min-w-0 flex-1 items-center"
			aria-busy={busy}
		>
			<div className="flex h-full min-w-0 flex-1 items-stretch gap-0.5">
				<div
					ref={tablistRef}
					role="tablist"
					aria-label="Open sessions"
					className={`flex min-w-0 shrink items-stretch gap-0.5 overflow-x-auto ${draggingId ? "select-none" : ""}`}
				>
					{tabs.map((tab) => {
						const active = tab.path === activePath;
						const busyTab = active && isStreaming;
						const switching = pending?.kind === "session" && pending.path === tab.path;
						return (
							<div
								key={tab.path}
								role="tab"
								aria-selected={active}
								data-session-tab-id={tab.path}
								onPointerDown={(event) => beginTabDrag(event, tab.path)}
								onAuxClick={(event) => {
									if (event.button === 1) {
										event.preventDefault();
										void onClose(tab.path);
									}
								}}
								className={`group/tab relative my-1 flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs transition-hover ${
									active
										? "bg-pi-surface-raised text-pi-text"
										: "text-pi-text-muted hover:bg-pi-surface-raised/60 hover:text-pi-text"
								} ${draggingId === tab.path ? "opacity-50" : ""}`}
							>
								<button
									type="button"
									data-session-tab-label
									onClick={() => runUnlessDragClick(() => void switchTo(tab.path))}
									disabled={busy && !switching}
									className="max-w-40 truncate text-left focus-visible:outline-none disabled:cursor-default"
								>
									{switching ? (
										<span className="inline-flex items-center gap-1.5">
											<Loader2 className="h-3 w-3 animate-spin" aria-hidden />
											<span className="truncate">{tab.name || "Untitled session"}</span>
										</span>
									) : (
										<span className="flex min-w-0 items-center gap-1.5">
											<span className="truncate">{tab.name || "Untitled session"}</span>
											<TabUnreadDot path={tab.path} active={active} />
										</span>
									)}
								</button>
								{active && onOpenMenu && (
									<button
										type="button"
										onClick={(event) => {
											event.stopPropagation();
											runUnlessDragClick(() => onOpenMenu(event.currentTarget));
										}}
										disabled={busy}
										className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-pi-text-faint transition-smooth hover:bg-pi-surface-overlay hover:text-pi-text disabled:cursor-default focus-visible:outline-none"
										aria-label="Session actions"
										aria-haspopup="menu"
									>
										<ChevronDown className="h-3 w-3" />
									</button>
								)}
								<button
									type="button"
									onClick={() => runUnlessDragClick(() => void onClose(tab.path))}
									disabled={busy}
									className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-pi-text-faint opacity-0 transition-all hover:bg-pi-surface-overlay hover:text-pi-text disabled:cursor-default group-hover/tab:opacity-100 focus-visible:opacity-100"
									aria-label={`Close ${tab.name || "session"}`}
								>
									<X className="h-3 w-3" />
								</button>
								{/* Background turn still streaming on this session. */}
								{!active && bgRunning[tab.path] && (
									<span
										className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-pi-accent"
										aria-label="running in background"
									/>
								)}
								{/* A background turn finished since the last visit. */}
								{!active && !bgRunning[tab.path] && finishedWhileAway[tab.path] && (
									<span
										className="h-1.5 w-1.5 shrink-0 rounded-full bg-pi-success"
										aria-label="turn finished"
									/>
								)}
								{switching && !busyTab && (
									<span className="h-1.5 w-1.5 shrink-0 rounded-full bg-pi-accent" aria-hidden />
								)}
							</div>
						);
					})}
				</div>
				{/* New session sits right after the last tab, not at the far end of
				    the titlebar; the live-count chip follows it. */}
				<button
					type="button"
					onClick={() => void startNew()}
					disabled={busy}
					className="my-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-pi-text-muted hover-paint hover:bg-pi-surface-raised hover:text-pi-text disabled:cursor-default disabled:opacity-40 focus-visible:shadow-focus focus-visible:outline-none"
					aria-label="New session"
					title="New session"
				>
					<Plus className="h-3.5 w-3.5" />
				</button>
				{bgRuntimeCount > 0 && (
					<span
						className="my-1 flex h-7 shrink-0 items-center rounded-md px-2 font-mono text-3xs text-pi-text-faint"
						title={`${bgRuntimeCount} background session${bgRuntimeCount === 1 ? "" : "s"} live in the engine`}
					>
						{bgRuntimeCount} live
					</span>
				)}
			</div>
			{pending && (
				<div className="absolute inset-x-0 -bottom-px h-0.5 overflow-hidden" aria-hidden>
					<div className="switch-progress h-full w-1/3 rounded-full bg-pi-accent/70" />
				</div>
			)}
		</div>
	);
}
