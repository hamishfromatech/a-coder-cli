import { invoke } from "@tauri-apps/api/core";
import { Check, Copy, MoreHorizontal, Pencil, Pin, PinOff, Plus, Search, SlidersHorizontal, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import * as rpc from "../lib/rpc";
import { startNewSession } from "../lib/new-session";
import { useRuntimeStatusStore } from "../stores/runtime-status-store";
import { useSessionStore } from "../stores/session-store";
import { useTabsStore } from "../stores/tabs-store";
import { toast } from "../stores/toast-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import { performSessionSwitch } from "../lib/session-switch";
import { useSwitchStore } from "../stores/switch-store";
import { triggerHaptic } from "../lib/haptics";
import { readPinnedSessions, togglePin } from "../lib/session-pins";
import { applySessionOrder, readSessionOrder, writeSessionOrder } from "../lib/session-order";
import { sessionJsonlToMarkdown } from "../lib/session-export";
import { confirm } from "../stores/confirm-store";
import {
	DEFAULT_SESSION_LIST_PREFS,
	readSessionListPrefs,
	SESSION_LIST_DENSITIES,
	SESSION_META_ITEMS,
	type SessionListPrefs,
	writeSessionListPrefs,
} from "../lib/session-list-prefs";
import { Tip } from "./ui/Tip";
import {
	newPlatformSession,
	openPlatformSession,
	platformSessionId,
	platformWorkspace,
	usePlatformChatEnabled,
} from "../lib/platform-chat";
import { usePlatformSessionStore } from "../stores/platform-session-store";
import { usePlatformTabsStore } from "../stores/platform-tabs-store";
import {
	platformDeleteSession,
	platformRenameSession,
	platformSessions,
	type PlatformSessionSummary,
} from "../lib/platform-server";

/** Sessions shown before the list is capped (the full history lives behind the
 *  ⌘P picker). */
const MAX_ROWS = 50;

function relativeTime(iso: string): string {
	const d = new Date(iso).getTime();
	if (!Number.isFinite(d)) return "";
	const diffMs = Date.now() - d;
	const mins = Math.floor(diffMs / 60000);
	if (mins < 1) return "now";
	if (mins < 60) return `${mins}m`;
	const hours = Math.floor(mins / 60);
	if (hours < 24) return `${hours}h`;
	const days = Math.floor(hours / 24);
	if (days < 7) return `${days}d`;
	if (days < 30) return `${Math.floor(days / 7)}w`;
	return `${Math.floor(days / 30)}mo`;
}

function compactNumber(value: number): string {
	if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}m`;
	if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 10_000 ? 0 : 1)}k`;
	return String(value);
}

function costLabel(value: number | undefined): string | null {
	if (!value || value < 0.0001) return null;
	return value >= 1 ? `$${value.toFixed(2)}` : `$${value.toFixed(4)}`;
}

function modelLabel(model: string | undefined): string | null {
	const leaf = model?.split("/").at(-1)?.trim();
	return leaf || null;
}

const MACHINE_LABEL = /^(?:pi|a-coder)-(?:rewind|runtime-events)-|^[0-9a-f]{8}-[0-9a-f-]{16,}$/i;

/** Rewind snapshots, runtime-event logs and test-server sessions are engine
 *  bookkeeping, not conversations. They used to flood the rail with
 *  30-character ids. */
function isInternalSession(s: rpc.RpcSessionInfo): boolean {
	const first = s.firstMessage.trim();
	const name = s.name?.trim() ?? "";
	const location = `${s.path} ${s.cwd}`.toLowerCase();
	return (
		MACHINE_LABEL.test(first) ||
		MACHINE_LABEL.test(name) ||
		["pi-rewind-", "pi-runtime-", "pi-rpc-", "pi-test-"].some((marker) => location.includes(marker)) ||
		/(?:^|[-/\\])pi-\d{2,}-/.test(location)
	);
}

function sessionTitle(s: rpc.RpcSessionInfo): string {
	const name = s.name?.trim();
	if (name && !MACHINE_LABEL.test(name)) return name;
	const preview = s.firstMessage.trim().replace(/\s+/g, " ");
	if (!preview || MACHINE_LABEL.test(preview) || (preview.length > 32 && !preview.includes(" "))) {
		return "Untitled session";
	}
	return preview.length > 60 ? `${preview.slice(0, 60)}…` : preview;
}

function platformSessionToInfo(session: PlatformSessionSummary): rpc.RpcSessionInfo {
	return {
		path: session.sessionFile,
		id: session.id,
		cwd: session.cwd,
		name: session.name,
		created: session.createdAt,
		modified: new Date(session.updatedAt).toISOString(),
		messageCount: session.messageCount,
		firstMessage: session.name,
		...(session.workspaceId === undefined ? {} : { workspaceId: session.workspaceId }),
		...(session.workspaceName === undefined ? {} : { workspaceName: session.workspaceName }),
		...(session.readAt !== undefined && (session.answeredAt ?? 0) > session.readAt ? { unread: true } : {}),
	};
}

function cwdLeaf(cwd: string): string {
	return cwd.split(/[/\\]/).filter(Boolean).at(-1) ?? cwd;
}

/** A preview is only useful when it says something the title does not. Long
 *  machine identifiers (rewind ids, raw paths) are noise in a one-line row. */
function readablePreview(session: rpc.RpcSessionInfo, title: string): string | null {
	const preview = session.firstMessage.trim().replace(/\s+/g, " ");
	if (!preview || preview === title) return null;
	if (preview.length > 32 && !preview.includes(" ")) return null;
	return preview.length > 90 ? `${preview.slice(0, 90)}…` : preview;
}

/** Calendar-day buckets for the list, Hermes-rail style: the newest group is
 *  "Today", then "Yesterday", "This week" (last 7 days), everything older is
 *  "Earlier". Empty groups are skipped. */
type DateGroup = { label: string; sessions: rpc.RpcSessionInfo[] };

function groupByDate(sessions: rpc.RpcSessionInfo[], now = new Date()): DateGroup[] {
	const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
	const startOfYesterday = startOfToday - 86_400_000;
	const weekAgo = startOfToday - 6 * 86_400_000;
	const groups: DateGroup[] = [
		{ label: "Today", sessions: [] },
		{ label: "Yesterday", sessions: [] },
		{ label: "Previous 7 days", sessions: [] },
		{ label: "Earlier", sessions: [] },
	];
	for (const s of sessions) {
		const t = new Date(s.modified).getTime();
		if (!Number.isFinite(t)) {
			groups[3]!.sessions.push(s);
		} else if (t >= startOfToday) {
			groups[0]!.sessions.push(s);
		} else if (t >= startOfYesterday) {
			groups[1]!.sessions.push(s);
		} else if (t >= weekAgo) {
			groups[2]!.sessions.push(s);
		} else {
			groups[3]!.sessions.push(s);
		}
	}
	return groups.filter((g) => g.sessions.length > 0);
}

function groupByProject(sessions: rpc.RpcSessionInfo[]): DateGroup[] {
	const groups = new Map<string, rpc.RpcSessionInfo[]>();
	for (const session of sessions) {
		const label = cwdLeaf(session.cwd) || "No folder";
		const list = groups.get(label) ?? [];
		list.push(session);
		groups.set(label, list);
	}
	return [...groups.entries()]
		.sort(([left], [right]) => left.localeCompare(right))
		.map(([label, list]) => ({ label, sessions: list }));
}

/** Row status dot: what the session needs from the user right now, mirroring
 *  the tab strip's badges — blocked-on-input (amber, pulsing) > turn running
 *  (accent, pulsing) > finished-while-away (green) > quiet (grey). */
function SessionDot({ path }: { path: string }) {
	const needsInput = useRuntimeStatusStore((s) => s.needsInput[path]);
	const running = useRuntimeStatusStore((s) => s.running[path]);
	const finished = useRuntimeStatusStore((s) => s.finishedWhileAway[path]);

	if (needsInput) {
		return <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-pi-warning" aria-label="needs your input" />;
	}
	if (running) {
		return <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-pi-accent" aria-label="running" />;
	}
	if (finished) {
		return <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-pi-success" aria-label="turn finished" />;
	}
	return <span className="h-1.5 w-1.5 shrink-0 rounded-full border border-pi-border-strong/60" aria-hidden />;
}

interface MenuAnchor {
	path: string;
	top: number;
	left: number;
}

/**
 * Persistent session rail for the left sidebar — every stored session in the
 * profile with a status dot (blocked / running / finished-unread / idle),
 * readable titles (user-set name → first user message), recency grouping, and
 * type-to-filter. Click resumes (same switch path as the tab strip). Keyboard:
 * ↑/↓ move between rows, Enter resumes, F2 renames, Delete asks to delete.
 * The modal picker (⌘P) remains the keyboard-driven "resume any session"
 * surface; this list is the at-a-glance "what sessions exist and what are they
 * doing" answer.
 */
export function SessionList() {
	const [sessions, setSessions] = useState<rpc.RpcSessionInfo[]>([]);
	const [loading, setLoading] = useState(true);
	const [query, setQuery] = useState("");
	const switchPending = useSwitchStore((s) => s.pending);
	const pendingPath = switchPending?.kind === "session" ? switchPending.path : null;
	const [pins, setPins] = useState<string[]>(() => readPinnedSessions());
	const [editingPath, setEditingPath] = useState<string | null>(null);
	const [menu, setMenu] = useState<MenuAnchor | null>(null);
	const [prefs, setPrefs] = useState<SessionListPrefs>(() => readSessionListPrefs());
	const [order, setOrder] = useState<string[]>(() => readSessionOrder());
	const [draggedPath, setDraggedPath] = useState<string | null>(null);
	const [viewMenu, setViewMenu] = useState<{ top: number; left: number } | null>(null);
	const viewButtonRef = useRef<HTMLButtonElement | null>(null);
	const listRef = useRef<HTMLDivElement | null>(null);
	const sessionFile = useSessionStore((s) => s.sessionFile);
	const isStreaming = useSessionStore((s) => s.isStreaming);
	const engineActivePath = useTabsStore((s) => s.activePath);
	const workspaceCurrent = useWorkspaceStore((s) => s.current);
	const platformMode = usePlatformChatEnabled();
	// Reactive: any surface that opens a platform session (rail, platform server
	// panel, project switcher) moves the rail's active row with it.
	const platformActiveId = usePlatformSessionStore((s) => s.activeId);
	const [filterWorkspace, setFilterWorkspace] = useState<boolean>(() => {
		try {
			return localStorage.getItem("a-coder-platform-session-filter") !== "all";
		} catch {
			return true;
		}
	});
	const activeWorkspace = platformMode ? platformWorkspace() : null;
	const activePath = platformMode
		? (sessions.find((s) => s.id === (platformActiveId ?? platformSessionId()))?.path ?? null)
		: engineActivePath;

	const refetch = async () => {
		try {
			if (platformMode) {
				const rows = await platformSessions();
				const infos = rows.map(platformSessionToInfo);
				setSessions(infos);
				const activeId = usePlatformSessionStore.getState().activeId ?? platformSessionId();
				for (const info of infos) {
					const existing = usePlatformTabsStore.getState().tabs.find((tab) => tab.id === info.id);
					if (!existing && info.id !== activeId) continue;
					const title = sessionTitle(info);
					usePlatformTabsStore.getState().ensureTab({
						id: info.id,
						name: title === "Untitled session" && existing ? existing.name : title,
						...(info.workspaceId === undefined
							? {}
							: { workspaceId: info.workspaceId, workspaceName: info.workspaceName ?? info.workspaceId }),
						...(info.cwd ? { cwd: info.cwd } : {}),
					});
				}
			} else {
				const res = await rpc.listSessions(50);
				setSessions(res.sessions ?? []);
			}
		} catch {
			/* engine restarting or unreachable — keep the stale list */
		} finally {
			setLoading(false);
		}
	};

	// Refresh on mount, whenever the active session changes (covers new
	// sessions + renames riding a session_start), and on window focus. A slow
	// interval keeps modified-time/message-count fresh without polling per
	// status tick.
	useEffect(() => {
		void refetch();
	}, [sessionFile, workspaceCurrent, platformMode]);

	useEffect(() => {
		const onFocus = () => void refetch();
		const onChanged = () => void refetch();
		window.addEventListener("focus", onFocus);
		window.addEventListener("a-coder:sessions-changed", onChanged);
		const interval = window.setInterval(() => void refetch(), 120_000);
		return () => {
			window.removeEventListener("focus", onFocus);
			window.removeEventListener("a-coder:sessions-changed", onChanged);
			window.clearInterval(interval);
		};
	}, []);

	// New sessions appear at the top of the manual order instead of after every
	// ranked path. The saved order is expanded once per unseen path.
	useEffect(() => {
		if (sessions.length === 0) return;
		setOrder((previous) => {
			const known = new Set(previous);
			const fresh = sessions.map((session) => session.path).filter((path) => !known.has(path));
			if (fresh.length === 0) return previous;
			const next = [...fresh, ...previous];
			writeSessionOrder(next);
			return next;
		});
	}, [sessions]);

	// A turn just ended: session metadata (modified, messageCount) changed.
	const wasStreaming = useRef(isStreaming);
	useEffect(() => {
		if (wasStreaming.current && !isStreaming) void refetch();
		wasStreaming.current = isStreaming;
	}, [isStreaming]);

	// A menu anchored to a row must not survive scrolling or resizing — its
	// fixed coordinates would point at the wrong row.
	useEffect(() => {
		if (!menu) return;
		const close = () => {
			setMenu(null);
		};
		window.addEventListener("scroll", close, true);
		window.addEventListener("resize", close);
		return () => {
			window.removeEventListener("scroll", close, true);
			window.removeEventListener("resize", close);
		};
	}, [menu]);

	useEffect(() => {
		try {
			localStorage.setItem("a-coder-platform-session-filter", filterWorkspace ? "workspace" : "all");
		} catch {
			// storage unavailable
		}
	}, [filterWorkspace]);

	const visible = useMemo(
		() =>
			sessions
				.filter((s) => !isInternalSession(s))
				.filter((s) => {
					if (!platformMode || !filterWorkspace || activeWorkspace === null) return true;
					if (s.workspaceId !== undefined) return s.workspaceId === activeWorkspace.id;
					return Boolean(activeWorkspace.cwd) && s.cwd === activeWorkspace.cwd;
				}),
		[sessions, platformMode, filterWorkspace, activeWorkspace?.id, activeWorkspace?.cwd],
	);

	const filtered = useMemo(() => {
		const q = query.trim().toLowerCase();
		const sorted = applySessionOrder(
			[...visible].sort((a, b) => new Date(b.modified).getTime() - new Date(a.modified).getTime()),
			order,
		);
		if (!q) return sorted.slice(0, MAX_ROWS);
		return sorted
			.filter((s) => {
				const hay = `${sessionTitle(s)} ${s.firstMessage} ${s.cwd}`.toLowerCase();
				return hay.includes(q);
			})
			.slice(0, MAX_ROWS);
	}, [visible, query, order]);

	const groups = useMemo(() => {
		if (query.trim()) return filtered.length > 0 ? [{ label: "Results", sessions: filtered }] : [];
		const pinned = filtered.filter((s) => pins.includes(s.path));
		const rest = filtered.filter((s) => !pins.includes(s.path));
		const restGroups = prefs.grouping === "project" ? groupByProject(rest) : groupByDate(rest);
		return pinned.length > 0 ? [{ label: "Pinned", sessions: pinned }, ...restGroups] : restGroups;
	}, [filtered, query, pins, prefs.grouping]);

	const switchTo = useCallback(
		async (path: string) => {
			const session = sessions.find((entry) => entry.path === path);
			if (platformMode) {
				if (!session || session.path === activePath) return;
				try {
					const workspace =
						session.workspaceId !== undefined
							? {
									id: session.workspaceId,
									name: session.workspaceName ?? session.workspaceId,
									...(session.cwd ? { cwd: session.cwd } : {}),
								}
							: undefined;
					await (workspace !== undefined
						? openPlatformSession(session.id, sessionTitle(session), workspace)
						: openPlatformSession(session.id, sessionTitle(session)));
				} catch (e) {
					toast.error("Failed to open platform session", e instanceof Error ? e.message : String(e));
				}
				return;
			}
			if (path === activePath || useSwitchStore.getState().pending) return;
			await performSessionSwitch(path, { name: session ? sessionTitle(session) : null });
		},
		[activePath, sessions, platformMode],
	);

	const startNew = async () => {
		try {
			triggerHaptic("selection");
			if (platformMode) {
				await newPlatformSession();
				// The prepared session is only in the list after a refetch.
				void refetch();
				return;
			}
			await startNewSession();
		} catch (e) {
			toast.error("Failed to start new session", e instanceof Error ? e.message : String(e));
		}
	};

	const togglePinned = (path: string) => {
		const next = togglePin(path);
		setPins(next);
	};

	const renameSession = async (path: string, name: string) => {
		const trimmed = name.trim();
		setEditingPath(null);
		if (!trimmed) return;
		try {
			if (platformMode) {
				const session = sessions.find((entry) => entry.path === path);
				if (!session) return;
				await platformRenameSession(session.id, trimmed);
				usePlatformTabsStore.getState().renameTab(session.id, trimmed);
			} else {
				await rpc.sendCommand({ type: "rename_session", sessionPath: path, name: trimmed });
			}
			await refetch();
		} catch (e) {
			toast.error("Failed to rename session", e instanceof Error ? e.message : String(e));
		}
	};

	const deleteSession = async (path: string) => {
		try {
			if (platformMode) {
				const session = sessions.find((entry) => entry.path === path);
				if (!session) return;
				await platformDeleteSession(session.id);
				const wasActive =
					(usePlatformSessionStore.getState().activeId ?? platformSessionId()) === session.id;
				usePlatformTabsStore.getState().closeTab(session.id);
				if (wasActive) {
					const next = usePlatformTabsStore.getState().tabs[0];
					if (next) {
						const workspace =
							next.workspaceId !== undefined
								? {
										id: next.workspaceId,
										name: next.workspaceName ?? next.workspaceId,
										...(next.cwd ? { cwd: next.cwd } : {}),
									}
								: undefined;
						await openPlatformSession(next.id, next.name, workspace);
					} else {
						await newPlatformSession();
					}
				}
			} else {
				await rpc.sendCommand({ type: "delete_session", sessionPath: path });
			}
			setMenu(null);
			setPins((current) => current.filter((p) => p !== path));
			await refetch();
			toast.success(
				"Session deleted",
				platformMode ? "The session JSONL file was removed." : "Moved to the sessions trash folder.",
			);
		} catch (e) {
			toast.error("Failed to delete session", e instanceof Error ? e.message : String(e));
		}
	};

	const copyTranscript = async (session: rpc.RpcSessionInfo) => {
		setMenu(null);
		try {
			const raw = await invoke<string>("read_text_file", { path: session.path });
			const { markdown, messageCount } = sessionJsonlToMarkdown(raw);
			await navigator.clipboard.writeText(markdown);
			toast.success("Transcript copied", `${messageCount} messages as Markdown.`);
		} catch (e) {
			toast.error("Failed to copy transcript", e instanceof Error ? e.message : String(e));
		}
	};

	const reorderSessions = (dragPath: string, targetPath: string) => {
		if (dragPath === targetPath) return;
		const ordered = filtered.map((session) => session.path).filter((path) => path !== dragPath);
		const index = ordered.indexOf(targetPath);
		ordered.splice(index < 0 ? ordered.length : index, 0, dragPath);
		const tail = order.filter((path) => !ordered.includes(path));
		const next = [...ordered, ...tail];
		setOrder(next);
		writeSessionOrder(next);
	};

	// Roving focus across rows: browser-native tab order would stop on every
	// row plus its menu button, which makes arrow keys the only sane way to
	// sweep a 50-row list.
	const moveFocus = (direction: 1 | -1) => {
		const rows = Array.from(listRef.current?.querySelectorAll<HTMLElement>("[data-session-row]") ?? []);
		if (rows.length === 0) return;
		const index = rows.indexOf(document.activeElement as HTMLElement);
		const next = index === -1 ? (direction === 1 ? 0 : rows.length - 1) : index + direction;
		rows[Math.min(Math.max(next, 0), rows.length - 1)]?.focus();
	};

	const onListKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
		if (e.key === "ArrowDown") {
			e.preventDefault();
			moveFocus(1);
		} else if (e.key === "ArrowUp") {
			e.preventDefault();
			moveFocus(-1);
		} else if (e.key === "Home") {
			e.preventDefault();
			listRef.current?.querySelector<HTMLElement>("[data-session-row]")?.focus();
		} else if (e.key === "End") {
			e.preventDefault();
			const rows = listRef.current?.querySelectorAll<HTMLElement>("[data-session-row]");
			rows?.[rows.length - 1]?.focus();
		}
	};

	const menuSession = menu ? sessions.find((s) => s.path === menu.path) : undefined;

	return (
		<div>
			{/* Search + view options + new session */}
			<div className="sticky top-0 z-10 -mx-1 border-b border-pi-border/50 bg-pi-surface/95 px-1 pb-2 pt-1 backdrop-blur">
				<div className="mb-2 flex items-end justify-between px-1">
					<span className="font-mono text-3xs uppercase tracking-[0.18em] text-pi-text-faint">
						Sessions
					</span>
					<span className="font-mono text-3xs tabular-nums text-pi-text-faint">
						{visible.length}
					</span>
				</div>
				{platformMode && activeWorkspace !== null && (
					<div className="mb-1.5 flex items-center justify-between gap-2 px-1 text-3xs text-pi-text-faint">
						<span className="truncate font-mono uppercase tracking-[0.14em]" title={activeWorkspace.cwd}>
							Workspace · {activeWorkspace.name}
						</span>
						<button
							type="button"
							onClick={() => setFilterWorkspace((value) => !value)}
							className="shrink-0 rounded px-1 py-0.5 font-medium text-pi-text-muted transition-hover hover:bg-pi-surface-raised hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none"
						>
							{filterWorkspace ? "Show all" : "This workspace"}
						</button>
					</div>
				)}
				<div className="flex items-center gap-1.5">
					<div className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-pi-md border border-pi-border/70 bg-pi-bg/35 px-2 transition-colors focus-within:border-pi-border-strong">
						<Search className="h-3.5 w-3.5 shrink-0 text-pi-text-faint" aria-hidden />
						<input
							value={query}
							onChange={(e) => setQuery(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "ArrowDown" || e.key === "Enter") {
									e.preventDefault();
									moveFocus(1);
								}
							}}
							placeholder="Search…"
							className="min-w-0 flex-1 bg-transparent text-xs text-pi-text placeholder:text-pi-text-faint focus:outline-none"
							aria-label="Filter sessions"
							spellCheck={false}
							autoComplete="off"
						/>
						{query && (
							<button
								type="button"
								onClick={() => setQuery("")}
								className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-pi-text-faint transition-hover hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none"
								aria-label="Clear search"
							>
								<X className="h-3 w-3" />
							</button>
						)}
					</div>
					<Tip content="Session list view" placement="toolbar-end">
						<button
							ref={viewButtonRef}
							type="button"
							onClick={() => {
								const rect = viewButtonRef.current?.getBoundingClientRect();
								if (!rect) return;
								setViewMenu(
									viewMenu
										? null
										: {
												top: rect.bottom + 4,
												left: Math.max(8, rect.right - 216),
											},
								);
							}}
							className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-pi-md border border-pi-border/70 transition-hover hover:bg-pi-surface-raised hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none ${viewMenu ? "bg-pi-surface-raised text-pi-text" : "text-pi-text-muted"}`}
							aria-label="Session list view"
							aria-haspopup="menu"
							aria-expanded={Boolean(viewMenu)}
						>
							<SlidersHorizontal className="h-3.5 w-3.5" />
						</button>
					</Tip>
					<Tip content="New session" placement="toolbar-end">
						<button
							type="button"
							onClick={() => void startNew()}
							className="flex h-8 w-8 shrink-0 items-center justify-center rounded-pi-md bg-pi-accent text-pi-accent-foreground hover-paint hover:bg-pi-accent-hover focus-visible:shadow-focus focus-visible:outline-none"
							aria-label="New session"
						>
							<Plus className="h-4 w-4" />
						</button>
					</Tip>
				</div>
			</div>

			{loading ? (
				<div className="space-y-1.5 px-1 py-3">
					{[0, 1, 2].map((index) => (
						<div key={index} className="h-10 animate-pulse rounded-pi-md bg-pi-surface-raised/50" />
					))}
				</div>
			) : groups.length === 0 ? (
				<div className="flex flex-col items-center px-5 py-12 text-center">
					<div className="flex h-10 w-10 items-center justify-center rounded-full border border-pi-border/70 bg-pi-surface-raised/50 text-pi-text-faint">
						{visible.length === 0 ? <Plus className="h-4 w-4" /> : <Search className="h-4 w-4" />}
					</div>
					<p className="mt-3 text-xs font-medium text-pi-text-secondary">
						{visible.length === 0 ? "No sessions yet" : "No matches"}
					</p>
					<p className="mt-1 max-w-[13rem] text-2xs leading-relaxed text-pi-text-faint">
						{visible.length === 0
							? "Start a conversation and it will appear here."
							: `Nothing matches “${query.trim()}”.`}
					</p>
					<button
						type="button"
						onClick={() => (visible.length === 0 ? void startNew() : setQuery(""))}
						className="mt-3 rounded-pi-md border border-pi-border/70 px-2.5 py-1 text-2xs text-pi-text-muted transition-hover hover:bg-pi-surface-raised hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none"
					>
						{visible.length === 0 ? "New session" : "Clear search"}
					</button>
				</div>
			) : (
				<div ref={listRef} role="listbox" aria-label="Sessions" onKeyDown={onListKeyDown}>
					{groups.map((group) => (
						<div key={group.label} className="mb-3" role="group" aria-label={group.label}>
							<div className="flex items-center gap-2 px-2 pb-1.5 pt-3">
								<span className="font-mono text-3xs uppercase tracking-[0.18em] text-pi-text-faint">
									{group.label}
								</span>
								<span className="h-px flex-1 bg-pi-border/50" />
								<span className="font-mono text-3xs tabular-nums text-pi-text-faint">
									{group.sessions.length}
								</span>
							</div>
							<div className="space-y-1">
								{group.sessions.map((s) => (
									<SessionRow
										key={s.path}
										session={s}
										current={s.path === (platformMode ? activePath : sessionFile)}
										workspaceLeaf={workspaceCurrent ? cwdLeaf(workspaceCurrent) : ""}
										pending={pendingPath === s.path}
										streaming={s.path === activePath && isStreaming}
										unread={s.unread === true}
										pinned={pins.includes(s.path)}
										editing={editingPath === s.path}
										density={prefs.density}
										meta={prefs.meta}
										onResume={() => void switchTo(s.path)}
										onTogglePin={() => togglePinned(s.path)}
										onOpenBackground={() => {
											if (platformMode) {
												const workspace = platformWorkspace();
												usePlatformTabsStore.getState().ensureTab({
													id: s.id,
													name: sessionTitle(s),
													...(s.workspaceId !== undefined
														? {
																workspaceId: s.workspaceId,
																workspaceName: s.workspaceName ?? s.workspaceId,
															}
														: workspace !== null
																? {
																		workspaceId: workspace.id,
																		workspaceName: workspace.name,
																		...(workspace.cwd ? { cwd: workspace.cwd } : {}),
																	}
																: {}),
													...(s.cwd ? { cwd: s.cwd } : {}),
												});
												return;
											}
											useTabsStore.getState().openBackgroundTab(s.path, sessionTitle(s));
										}}
										onStartRename={() => setEditingPath(s.path)}
										dragging={draggedPath === s.path}
										onDragStart={() => setDraggedPath(s.path)}
										onDragEnd={() => setDraggedPath(null)}
										onDrop={() => {
											if (draggedPath && draggedPath !== s.path) reorderSessions(draggedPath, s.path);
											setDraggedPath(null);
										}}
										onMenu={(top, left) => {
											if (menu?.path === s.path) {
												setMenu(null);
											} else {
												setMenu({ path: s.path, top, left });
											}
										}}
										onCommitRename={(name) => void renameSession(s.path, name)}
										onCancelRename={() => setEditingPath(null)}
									/>
								))}
							</div>
						</div>
					))}
				</div>
			)}
			{!query && visible.length > MAX_ROWS && (
				<p className="px-2.5 pt-1 text-3xs text-pi-text-faint">
					+{visible.length - MAX_ROWS} older — search all with ⌘P
				</p>
			)}

			{viewMenu && (
				<SessionViewMenu
					anchor={viewMenu}
					prefs={prefs}
					onChange={(next) => {
						setPrefs(next);
						writeSessionListPrefs(next);
					}}
					onClose={() => setViewMenu(null)}
				/>
			)}

			{menu && menuSession && (
				<SessionMenu
					anchor={menu}
					session={menuSession}
					pinned={pins.includes(menuSession.path)}
					active={menuSession.path === activePath}
					onClose={() => setMenu(null)}
					onTogglePin={() => {
						togglePinned(menuSession.path);
						setMenu(null);
					}}
					onRename={() => {
						setMenu(null);
						setEditingPath(menuSession.path);
					}}
					onCopy={() => void copyTranscript(menuSession)}
					onDelete={() => {
						setMenu(null);
						void confirm({
							title: "Delete session?",
							message: platformMode
								? `${sessionTitle(menuSession)} will be permanently deleted from the platform server.`
								: `${sessionTitle(menuSession)} is moved to the sessions trash folder — you can restore the file from there.`,
							confirmLabel: "Delete",
							danger: true,
							onConfirm: () => deleteSession(menuSession.path),
						});
					}}
				/>
			)}
		</div>
	);
}

interface SessionRowProps {
	session: rpc.RpcSessionInfo;
	current: boolean;
	/** Leaf name of the current workspace, for tagging cross-project sessions. */
	workspaceLeaf: string;
	pending: boolean;
	streaming: boolean;
	unread: boolean;
	pinned: boolean;
	editing: boolean;
	density: SessionListPrefs["density"];
	meta: SessionListPrefs["meta"];
	onResume: () => void;
	onTogglePin: () => void;
	onOpenBackground: () => void;
	dragging: boolean;
	onDragStart: () => void;
	onDragEnd: () => void;
	onDrop: () => void;
	onStartRename: () => void;
	onMenu: (top: number, left: number) => void;
	onCommitRename: (name: string) => void;
	onCancelRename: () => void;
}

function SessionRow({
	session,
	current,
	workspaceLeaf,
	pending,
	streaming,
	unread,
	pinned,
	editing,
	density,
	meta,
	onResume,
	onTogglePin,
	onOpenBackground,
	dragging,
	onDragStart,
	onDragEnd,
	onDrop,
	onStartRename,
	onMenu,
	onCommitRename,
	onCancelRename,
}: SessionRowProps) {
	const title = sessionTitle(session);
	const projectLeaf = workspaceLeaf && cwdLeaf(session.cwd) !== workspaceLeaf ? cwdLeaf(session.cwd) : null;
	const preview = readablePreview(session, title);
	const showPreview = !editing && density !== "compact" && Boolean(preview);
	const model = meta.includes("model") ? modelLabel(session.model) : null;
	const figures = [
		meta.includes("messages") && session.messageCount > 0
			? `${compactNumber(session.messageCount)} msg`
			: null,
		meta.includes("tokens") && session.totalTokens ? `${compactNumber(session.totalTokens)} tok` : null,
		meta.includes("cost") ? costLabel(session.totalCost) : null,
	].filter((value): value is string => Boolean(value));
	const menuButtonRef = useRef<HTMLButtonElement | null>(null);
	const rowRef = useRef<HTMLDivElement | null>(null);
	// Enter commits and unmounts the input, which also fires blur — finish
	// must be idempotent so a rename isn't appended twice (and Escape must
	// not commit the unchanged value on the way out).
	const renameDoneRef = useRef(false);
	const finishRename = (name: string | null) => {
		if (renameDoneRef.current) return;
		renameDoneRef.current = true;
		if (name === null) onCancelRename();
		else onCommitRename(name);
	};

	const openMenu = () => {
		const rect = menuButtonRef.current?.getBoundingClientRect();
		if (rect) onMenu(rect.bottom + 4, Math.max(8, rect.right - 176));
	};

	return (
		<div
			ref={rowRef}
			role="option"
			aria-selected={current}
			data-session-row
			tabIndex={-1}
			draggable={!editing}
			onDragStart={(e) => {
				e.dataTransfer.effectAllowed = "move";
				e.dataTransfer.setData("text/plain", session.path);
				onDragStart();
			}}
			onDragEnd={onDragEnd}
			onDragOver={(e) => {
				e.preventDefault();
				e.dataTransfer.dropEffect = "move";
			}}
			onDrop={(e) => {
				e.preventDefault();
				onDrop();
			}}
			onClick={(e) => {
				if (e.shiftKey) {
					e.preventDefault();
					onTogglePin();
					return;
				}
				if (e.metaKey || e.ctrlKey) {
					e.preventDefault();
					onOpenBackground();
					return;
				}
				onResume();
			}}
			onAuxClick={(e) => {
				if (e.button !== 1) return;
				e.preventDefault();
				onOpenBackground();
			}}
			onKeyDown={(e) => {
				if (editing) return;
				if (e.key === "Enter" && e.shiftKey) {
					e.preventDefault();
					onTogglePin();
				} else if (e.key === "Enter" || e.key === " ") {
					e.preventDefault();
					onResume();
				} else if (e.key === "F2") {
					e.preventDefault();
					onStartRename();
				} else if (e.key === "Delete" || e.key === "Backspace") {
					e.preventDefault();
					openMenu();
				}
			}}
			className={`group relative flex w-full cursor-pointer items-start gap-2.5 rounded-pi-md border pl-2.5 pr-2 text-left transition-colors focus-visible:shadow-focus focus-visible:outline-none ${
				current
					? "border-pi-border/70 bg-pi-surface-raised/65"
					: "border-transparent hover:border-pi-border hover:bg-pi-surface-raised/60"
			} ${density === "compact" ? "py-1.5" : density === "comfortable" ? "py-2" : "py-2.5"} ${
				pending ? "opacity-60" : ""
			} ${dragging ? "opacity-40" : ""}`}
		>
			{current && <span aria-hidden className="absolute inset-y-2 left-0 w-0.5 rounded-full bg-pi-accent" />}
			<span className={density === "compact" ? "self-center" : "self-start pt-1"}>
				<SessionDot path={session.path} />
			</span>
			<div className="min-w-0 flex-1">
				<div className="flex min-w-0 items-center gap-1.5">
					{editing ? (
						<input
							autoFocus
							defaultValue={title}
							onClick={(e) => e.stopPropagation()}
							onKeyDown={(e) => {
								e.stopPropagation();
								if (e.key === "Enter") {
									e.preventDefault();
									finishRename((e.target as HTMLInputElement).value);
								} else if (e.key === "Escape") {
									e.preventDefault();
									finishRename(null);
								}
							}}
							onBlur={(e) => finishRename(e.target.value)}
							className="min-w-0 flex-1 rounded-pi-sm border border-pi-border bg-pi-surface px-1 py-0.5 text-xs text-pi-text focus:border-pi-accent focus:outline-none"
							aria-label="Session name"
						/>
					) : (
						<span
							className={`min-w-0 flex-1 truncate text-xs leading-4 ${
								current ? "font-medium text-pi-text" : "font-medium text-pi-text-secondary"
							} ${title === "Untitled session" ? "italic font-normal text-pi-text-faint" : ""}`}
						>
							{title}
						</span>
					)}
					{unread && (
						<span className="h-1.5 w-1.5 shrink-0 rounded-full bg-pi-accent" aria-label="unread" data-session-unread />
					)}
					{pinned && <Pin className="h-2.5 w-2.5 shrink-0 text-pi-accent/80" aria-label="pinned" />}
					{streaming && (
						<span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-pi-accent" aria-label="streaming" />
					)}
					<div className="ml-auto flex shrink-0 items-center gap-0.5">
						<span className="font-mono pi-tabular text-3xs text-pi-text-faint transition-opacity group-hover:opacity-0">
							{relativeTime(session.modified)}
						</span>
						<Tip content="Session actions" placement="row">
							<button
								ref={menuButtonRef}
								type="button"
								onClick={(e) => {
									e.stopPropagation();
									openMenu();
								}}
								className="flex h-5 w-5 shrink-0 items-center justify-center rounded-pi-sm text-pi-text-faint opacity-0 transition-hover hover:bg-pi-surface-overlay hover:text-pi-text focus-visible:opacity-100 focus-visible:shadow-focus focus-visible:outline-none group-hover:opacity-100"
								aria-label="Session actions"
							>
								<MoreHorizontal className="h-3.5 w-3.5" />
							</button>
						</Tip>
					</div>
				</div>
				{density !== "compact" && (projectLeaf || showPreview || figures.length > 0 || model) && (
					<div className="mt-1 flex min-w-0 items-center gap-1.5 text-[10.5px] leading-snug text-pi-text-faint">
						{projectLeaf && (
							<span className="max-w-24 shrink-0 truncate font-mono text-[9px] uppercase tracking-[0.1em]">
								{projectLeaf}
							</span>
						)}
						{showPreview ? (
							<span className="min-w-0 truncate">{preview}</span>
						) : (
							<span className="min-w-0 truncate">{figures.join(" · ")}</span>
						)}
						{model && (
							<span className="ml-auto max-w-24 shrink-0 truncate font-mono text-[9px]">{model}</span>
						)}
					</div>
				)}
			</div>
		</div>
	);
}

interface SessionViewMenuProps {
	anchor: { top: number; left: number };
	prefs: SessionListPrefs;
	onChange: (prefs: SessionListPrefs) => void;
	onClose: () => void;
}

function SessionViewMenu({ anchor, prefs, onChange, onClose }: SessionViewMenuProps) {
	const ref = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		const onPointerDown = (event: PointerEvent) => {
			if (ref.current && !ref.current.contains(event.target as Node)) onClose();
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") onClose();
		};
		window.addEventListener("pointerdown", onPointerDown, true);
		window.addEventListener("keydown", onKeyDown, true);
		return () => {
			window.removeEventListener("pointerdown", onPointerDown, true);
			window.removeEventListener("keydown", onKeyDown, true);
		};
	}, [onClose]);

	const setDensity = (density: SessionListPrefs["density"]) => onChange({ ...prefs, density });
	const setGrouping = (grouping: SessionListPrefs["grouping"]) => onChange({ ...prefs, grouping });

	const toggleMeta = (id: SessionListPrefs["meta"][number]) => {
		const meta = prefs.meta.includes(id)
			? prefs.meta.filter((value) => value !== id)
			: [...prefs.meta, id];
		onChange({ ...prefs, meta });
	};

	const row =
		"flex w-full items-center gap-2 rounded-pi-sm px-2 py-1.5 text-left text-2xs text-pi-text-secondary transition-hover hover:bg-pi-surface-raised hover:text-pi-text focus-visible:bg-pi-surface-raised focus-visible:outline-none";

	return (
		<div
			ref={ref}
			role="menu"
			aria-label="Session list view"
			style={{ position: "fixed", top: Math.max(8, anchor.top), left: anchor.left, width: 216, zIndex: 80 }}
			className="rounded-pi-md border border-pi-border bg-pi-surface-overlay p-1 shadow-lg backdrop-blur"
		>
			<div className="px-2 pb-1 pt-0.5 text-4xs font-semibold uppercase tracking-[0.08em] text-pi-text-faint">
				Row density
			</div>
			{SESSION_LIST_DENSITIES.map((option) => {
				const active = prefs.density === option.id;
				return (
					<button
						key={option.id}
						type="button"
						role="menuitemradio"
						aria-checked={active}
						onClick={() => setDensity(option.id)}
						className={row}
					>
						<Check className={`h-3 w-3 shrink-0 ${active ? "text-pi-accent" : "opacity-0"}`} />
						<span className="flex-1">
							<span className="block font-medium">{option.label}</span>
							<span className="block text-3xs text-pi-text-faint">{option.detail}</span>
						</span>
					</button>
				);
			})}
			<div className="my-1 h-px bg-pi-border" />
			<div className="px-2 pb-1 text-4xs font-semibold uppercase tracking-[0.08em] text-pi-text-faint">
				Group by
			</div>
			{(["date", "project"] as const).map((grouping) => {
				const active = prefs.grouping === grouping;
				return (
					<button
						key={grouping}
						type="button"
						role="menuitemradio"
						aria-checked={active}
						onClick={() => setGrouping(grouping)}
						className={row}
					>
						<Check className={`h-3 w-3 shrink-0 ${active ? "text-pi-accent" : "opacity-0"}`} />
						<span className="flex-1 capitalize">{grouping === "date" ? "Recent activity" : "Project"}</span>
					</button>
				);
			})}
			<div className="my-1 h-px bg-pi-border" />
			<div className="px-2 pb-1 text-4xs font-semibold uppercase tracking-[0.08em] text-pi-text-faint">
				Show
			</div>
			{SESSION_META_ITEMS.map((item) => {
				const active = prefs.meta.includes(item.id);
				return (
					<button
						key={item.id}
						type="button"
						role="menuitemcheckbox"
						aria-checked={active}
						onClick={() => toggleMeta(item.id)}
						className={row}
					>
						<Check className={`h-3 w-3 shrink-0 ${active ? "text-pi-accent" : "opacity-0"}`} />
						<span className="flex-1">{item.label}</span>
					</button>
				);
			})}
			<div className="my-1 h-px bg-pi-border" />
			<button
				type="button"
				role="menuitem"
				onClick={() => onChange({ ...DEFAULT_SESSION_LIST_PREFS, meta: [...DEFAULT_SESSION_LIST_PREFS.meta] })}
				className="flex w-full items-center gap-2 rounded-pi-sm px-2 py-1.5 text-left text-2xs text-pi-text-muted transition-hover hover:bg-pi-surface-raised hover:text-pi-text"
			>
				<span className="w-3 shrink-0" />
				Reset view
			</button>
		</div>
	);
}

interface SessionMenuProps {
	anchor: MenuAnchor;
	session: rpc.RpcSessionInfo;
	pinned: boolean;
	active: boolean;
	onClose: () => void;
	onTogglePin: () => void;
	onRename: () => void;
	onCopy: () => void;
	onDelete: () => void;
}

function SessionMenu({
	anchor,
	session,
	pinned,
	active,
	onClose,
	onTogglePin,
	onRename,
	onCopy,
	onDelete,
}: SessionMenuProps) {
	const ref = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		const onPointerDown = (e: PointerEvent) => {
			if (ref.current && !ref.current.contains(e.target as Node)) onClose();
		};
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") onClose();
		};
		window.addEventListener("pointerdown", onPointerDown, true);
		window.addEventListener("keydown", onKeyDown, true);
		return () => {
			window.removeEventListener("pointerdown", onPointerDown, true);
			window.removeEventListener("keydown", onKeyDown, true);
		};
	}, [onClose]);

	const item =
		"flex w-full items-center gap-2 rounded-pi-sm px-2 py-1.5 text-left text-2xs text-pi-text transition-hover hover:bg-pi-surface-raised focus-visible:bg-pi-surface-raised focus-visible:outline-none";

	return (
		<div
			ref={ref}
			role="menu"
			aria-label={`Actions for ${sessionTitle(session)}`}
			style={{ position: "fixed", top: Math.max(8, anchor.top), left: anchor.left, width: 176, zIndex: 80 }}
			className="rounded-pi-md border border-pi-border bg-pi-surface-overlay p-1 shadow-lg backdrop-blur"
		>
			<button type="button" role="menuitem" className={item} onClick={onRename}>
				<Pencil className="h-3 w-3" /> Rename
			</button>
			<button type="button" role="menuitem" className={item} onClick={onTogglePin}>
				{pinned ? <PinOff className="h-3 w-3" /> : <Pin className="h-3 w-3" />}
				{pinned ? "Unpin" : "Pin to top"}
			</button>
			<button type="button" role="menuitem" className={item} onClick={onCopy}>
				<Copy className="h-3 w-3" /> Copy transcript
			</button>
			<div className="my-1 h-px bg-pi-border" />
			<button
				type="button"
				role="menuitem"
				className={`${item} ${active ? "opacity-40" : ""}`}
				onClick={onDelete}
				disabled={active}
			>
				<Trash2 className="h-3 w-3" />
				{active ? "Cannot delete open session" : "Delete session"}
			</button>
		</div>
	);
}
