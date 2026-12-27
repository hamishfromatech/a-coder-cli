import { useCallback, useEffect, useMemo, useState } from "react";
import {
	AlertCircle,
	Archive,
	ArchiveRestore,
	Check,
	ChevronDown,
	ChevronRight,
	FolderInput,
	Loader2,
	Pencil,
	Plus,
	RefreshCw,
	Server,
	Trash2,
	X,
} from "lucide-react";
import { openPlatformSession } from "../../../lib/platform-chat";
import {
	platformArchiveWorkspace,
	platformCancelCompaction,
	platformCompact,
	platformCreateWorkspace,
	platformDeleteWorkspace,
	platformEntries,
	platformInfo,
	platformLive,
	platformMoveWorkspace,
	platformRenameWorkspace,
	platformRoles,
	platformSearch,
	platformSessionInfo,
	platformSessions,
	platformSessionStatus,
	platformSetRole,
	platformThingKinds,
	platformTranscript,
	platformTurn,
	platformWorkspaces,
	type PlatformInfo,
	type PlatformLive,
	type PlatformRoleRow,
	type PlatformSearchPage,
	type PlatformSessionEntry,
	type PlatformSessionInfo,
	type PlatformSessionStatus,
	type PlatformSessionSummary,
	type PlatformThingKind,
	type PlatformTranscriptRow,
	type PlatformWorkspace,
} from "../../../lib/platform-server";
import { useSettingsStore } from "../../../stores/settings-store";
import { Badge, StatusDot } from "../../ui/Badge";
import { Button, IconButton } from "../../ui/Button";
import { Input } from "../../ui/Input";
import { Switch } from "../../ui/Switch";
import { PlatformThingsSection } from "./PlatformThingsSection";

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function formatCount(value: number | undefined): string {
	return typeof value === "number" && Number.isFinite(value) ? value.toLocaleString("en-US") : "—";
}

function formatCost(value: number | undefined): string {
	return typeof value === "number" && Number.isFinite(value) ? `$${value.toFixed(4)}` : "—";
}

function formatWhen(value: number | string | undefined): string {
	if (value === undefined) return "";
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return "";
	return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

const selectClasses =
	"cursor-pointer rounded-md border border-pi-border bg-pi-surface px-1.5 py-0.5 text-2xs text-pi-text";

const ENTRY_PAGE_SIZE = 20;
const SEARCH_LIMIT = 20;

function compactionSummary(info: PlatformSessionInfo | null): string {
	if (info === null) return "—";
	const parts: string[] = [];
	for (const row of info.compaction ?? []) {
		const retry = row.retry === undefined ? "" : ` · retry ${new Date(row.retry.at).toLocaleTimeString()}`;
		parts.push(`${row.trigger}${row.blocking ? " (blocking)" : ""} attempt ${row.attempt}${retry}`);
	}
	if (parts.length === 0) {
		return info.compactionFailure === undefined
			? "idle"
			: `last failure (${info.compactionFailure.trigger}): ${info.compactionFailure.error}`;
	}
	const failure =
		info.compactionFailure === undefined ? "" : ` · last failure (${info.compactionFailure.trigger}): ${info.compactionFailure.error}`;
	return `${parts.join(", ")}${failure}`;
}

function workerSummary(status: PlatformSessionStatus | null): string {
	if (status === null) return "—";
	if (!status.loaded) return "not loaded";
	return status.model === "" ? "loaded" : `loaded · ${status.model}`;
}

type CompactTone = "success" | "warning" | "error";

interface CompactStatus {
	readonly tone: CompactTone;
	readonly text: string;
}

function SessionStat({
	label,
	value,
	wide,
}: {
	label: string;
	value: string;
	wide?: boolean;
}) {
	return (
		<div className={wide ? "col-span-2 min-w-0" : "min-w-0"}>
			<div className="text-4xs font-medium uppercase tracking-wide text-pi-text-faint">{label}</div>
			<div className="mt-0.5 truncate font-mono text-2xs text-pi-text-secondary" title={value}>
				{value}
			</div>
		</div>
	);
}

/**
 * Settings → Platform server: first desktop connection mode for the local A-Coder platform server. It reads the
 * discovered server (`server.json` + owner token via Rust), shows health, last apply and workspaces, and can run a
 * smoke prompt in a session worker.
 *
 * The Workspaces card and the Things section are full editing surfaces (create, rename, move, archive, delete,
 * roles and records). Desktop requests always carry the owner token and the server enforces per-kind ticks with no
 * existence oracle, so controls simply surface the server's refusal when the caller may not act.
 */
export function PlatformServerSection() {
	const platformChat = useSettingsStore((state) => state.platformChat);
	const setPlatformChat = useSettingsStore((state) => state.setPlatformChat);
	const [info, setInfo] = useState<PlatformInfo | null>(null);
	const [workspaces, setWorkspaces] = useState<PlatformWorkspace[]>([]);
	const [sessions, setSessions] = useState<PlatformSessionSummary[]>([]);
	const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);

	const [sessionId, setSessionId] = useState("desktop");
	const [prompt, setPrompt] = useState("");
	const [turning, setTurning] = useState(false);
	const [reply, setReply] = useState<string | null>(null);
	const [transcript, setTranscript] = useState<PlatformTranscriptRow[]>([]);
	const [sessionError, setSessionError] = useState<string | null>(null);

	const [sessionInfo, setSessionInfo] = useState<PlatformSessionInfo | null>(null);
	const [sessionInfoLoading, setSessionInfoLoading] = useState(false);
	const [sessionInfoError, setSessionInfoError] = useState<string | null>(null);
	const [sessionStatus, setSessionStatus] = useState<PlatformSessionStatus | null>(null);
	const [sessionLive, setSessionLive] = useState<PlatformLive | null>(null);
	const [sessionDiagnosticsError, setSessionDiagnosticsError] = useState<string | null>(null);
	const [entries, setEntries] = useState<readonly PlatformSessionEntry[]>([]);
	const [entriesMore, setEntriesMore] = useState(false);
	const [entriesLoading, setEntriesLoading] = useState(false);
	const [entriesHasLoaded, setEntriesHasLoaded] = useState(false);
	const [entriesError, setEntriesError] = useState<string | null>(null);
	const [olderLoading, setOlderLoading] = useState(false);
	const [entriesRefreshTick, setEntriesRefreshTick] = useState(0);
	const [searchQuery, setSearchQuery] = useState("");
	const [searching, setSearching] = useState(false);
	const [searchResult, setSearchResult] = useState<PlatformSearchPage | null>(null);
	const [searchError, setSearchError] = useState<string | null>(null);
	const [compacting, setCompacting] = useState(false);
	const [compactStatus, setCompactStatus] = useState<CompactStatus | null>(null);

	const [showArchived, setShowArchived] = useState(false);
	const [kinds, setKinds] = useState<readonly PlatformThingKind[]>([]);
	const [wsCreating, setWsCreating] = useState(false);
	const [wsKind, setWsKind] = useState("");
	const [wsName, setWsName] = useState("");
	const [wsParent, setWsParent] = useState("");
	const [wsPrivate, setWsPrivate] = useState(false);
	const [wsRow, setWsRow] = useState<
		{ readonly id: string; readonly mode: "rename" | "delete" | "expand" } | null
	>(null);
	const [wsRenameDraft, setWsRenameDraft] = useState("");
	const [wsMoveTarget, setWsMoveTarget] = useState("");
	const [wsRoles, setWsRoles] = useState<readonly PlatformRoleRow[] | null>(null);
	const [wsRolesLoading, setWsRolesLoading] = useState(false);
	const [grantParty, setGrantParty] = useState("");
	const [grantRole, setGrantRole] = useState("viewer");
	const [wsActionError, setWsActionError] = useState<string | null>(null);
	const [wsBusy, setWsBusy] = useState(false);

	const refresh = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const next = await platformInfo();
			setInfo(next);
			if (next.found && next.healthy) {
				const [workspacesResult, sessionsResult, kindsResult] = await Promise.allSettled([
					platformWorkspaces({ includeArchived: showArchived }),
					platformSessions(),
					platformThingKinds(),
				]);
				if (workspacesResult.status === "fulfilled") {
					setWorkspaces(workspacesResult.value);
				} else {
					setWorkspaces([]);
					setError(messageOf(workspacesResult.reason));
				}
				if (sessionsResult.status === "fulfilled") {
					setSessions(sessionsResult.value);
				} else {
					setSessions([]);
				}
				setKinds(kindsResult.status === "fulfilled" ? kindsResult.value : []);
			} else {
				setWorkspaces([]);
				setSessions([]);
				setKinds([]);
			}
		} catch (loadError) {
			setError(messageOf(loadError));
		} finally {
			setLoading(false);
		}
	}, [showArchived]);

	useEffect(() => {
		void refresh();
	}, [refresh]);

	const runTurn = useCallback(async () => {
		const text = prompt.trim();
		if (text === "" || sessionId.trim() === "") return;
		setTurning(true);
		setSessionError(null);
		setReply(null);
		try {
			const result = await platformTurn(sessionId.trim(), text);
			setReply(result.reply);
			setTranscript(await platformTranscript(sessionId.trim()));
			setPrompt("");
		} catch (turnError) {
			setSessionError(messageOf(turnError));
		} finally {
			setTurning(false);
		}
	}, [prompt, sessionId]);

	const openSession = useCallback(
		async (session: PlatformSessionSummary) => {
			setPlatformChat(true);
			setActiveSessionId(session.id);
			try {
				await (session.workspaceId !== undefined
					? openPlatformSession(session.id, session.name, {
							id: session.workspaceId,
							name: session.workspaceName ?? session.workspaceId,
							...(session.cwd ? { cwd: session.cwd } : {}),
						})
					: openPlatformSession(session.id, session.name));
			} catch (openError) {
				setError(messageOf(openError));
			}
		},
		[setPlatformChat],
	);

	const workspaceKinds = useMemo(() => kinds.filter((kind) => kind.workspace), [kinds]);
	const parentCandidates = useMemo(
		() => workspaces.filter((workspace) => workspace.archived !== true),
		[workspaces],
	);

	const runWs = useCallback(async (action: () => Promise<void>) => {
		setWsBusy(true);
		setWsActionError(null);
		try {
			await action();
		} catch (reason) {
			setWsActionError(messageOf(reason));
		} finally {
			setWsBusy(false);
		}
	}, []);

	const closeWsRow = useCallback(() => {
		setWsRow(null);
		setWsRoles(null);
		setGrantParty("");
		setWsMoveTarget("");
	}, []);

	const submitCreateWorkspace = useCallback(async () => {
		const name = wsName.trim();
		if (name === "" || wsKind === "") return;
		await runWs(async () => {
			await platformCreateWorkspace({
				kind: wsKind,
				name,
				...(wsParent === "" ? {} : { parent: wsParent }),
				...(wsPrivate ? { private: true } : {}),
			});
			setWsCreating(false);
			setWsName("");
			setWsPrivate(false);
			await refresh();
		});
	}, [wsName, wsKind, wsParent, wsPrivate, runWs, refresh]);

	const submitRenameWorkspace = useCallback(
		async (workspace: PlatformWorkspace) => {
			const name = wsRenameDraft.trim();
			if (name === "" || name === workspace.name) {
				closeWsRow();
				return;
			}
			await runWs(async () => {
				await platformRenameWorkspace(workspace.id, name);
				closeWsRow();
				await refresh();
			});
		},
		[wsRenameDraft, runWs, closeWsRow, refresh],
	);

	const submitArchiveWorkspace = useCallback(
		async (workspace: PlatformWorkspace) => {
			await runWs(async () => {
				await platformArchiveWorkspace(workspace.id, workspace.archived !== true);
				closeWsRow();
				await refresh();
			});
		},
		[runWs, closeWsRow, refresh],
	);

	const submitDeleteWorkspace = useCallback(
		async (workspace: PlatformWorkspace) => {
			await runWs(async () => {
				await platformDeleteWorkspace(workspace.id);
				closeWsRow();
				await refresh();
			});
		},
		[runWs, closeWsRow, refresh],
	);

	const submitMoveWorkspace = useCallback(
		async (workspace: PlatformWorkspace) => {
			if (wsMoveTarget === workspace.id) {
				closeWsRow();
				return;
			}
			await runWs(async () => {
				await platformMoveWorkspace(workspace.id, wsMoveTarget === "" ? undefined : wsMoveTarget);
				closeWsRow();
				await refresh();
			});
		},
		[wsMoveTarget, runWs, closeWsRow, refresh],
	);

	const toggleWsRow = useCallback(
		async (workspace: PlatformWorkspace) => {
			if (wsRow?.id === workspace.id && wsRow.mode === "expand") {
				closeWsRow();
				return;
			}
			closeWsRow();
			setWsRow({ id: workspace.id, mode: "expand" });
			setWsRolesLoading(true);
			try {
				setWsRoles(await platformRoles(workspace.id));
			} catch (reason) {
				setWsRoles([]);
				setWsActionError(messageOf(reason));
			} finally {
				setWsRolesLoading(false);
			}
		},
		[wsRow, closeWsRow],
	);

	const submitGrant = useCallback(
		async (workspace: PlatformWorkspace) => {
			const party = grantParty.trim();
			if (party === "") return;
			await runWs(async () => {
				await platformSetRole(workspace.id, party, grantRole);
				setGrantParty("");
				setWsRoles(await platformRoles(workspace.id));
			});
		},
		[grantParty, grantRole, runWs],
	);

	const revokeRole = useCallback(
		async (workspace: PlatformWorkspace, party: string) => {
			await runWs(async () => {
				await platformSetRole(workspace.id, party, "none");
				setWsRoles(await platformRoles(workspace.id));
			});
		},
		[runWs],
	);

	const connected = info?.found === true && info.healthy;
	const lastApply = info?.lastApply;

	// The panel mirrors the active session, falling back to the most recent one in the list.
	const selectedSession = sessions.find((session) => session.id === activeSessionId) ?? sessions[0] ?? null;
	const selectedSessionId = selectedSession?.id ?? null;

	const refreshSessionInfo = useCallback(async () => {
		if (selectedSessionId === null) {
			setSessionInfo(null);
			setSessionStatus(null);
			setSessionLive(null);
			setSessionInfoError(null);
			setSessionDiagnosticsError(null);
			return;
		}
		setSessionInfoLoading(true);
		setSessionInfoError(null);
		try {
			setSessionInfo(await platformSessionInfo(selectedSessionId));
		} catch (infoError) {
			setSessionInfo(null);
			setSessionInfoError(messageOf(infoError));
		} finally {
			setSessionInfoLoading(false);
		}
		try {
			const [status, live] = await Promise.all([
				platformSessionStatus(selectedSessionId),
				platformLive(selectedSessionId, 0, 0),
			]);
			setSessionStatus(status);
			setSessionLive(live);
			setSessionDiagnosticsError(null);
		} catch (diagnosticsError) {
			setSessionStatus(null);
			setSessionLive(null);
			setSessionDiagnosticsError(messageOf(diagnosticsError));
		}
	}, [selectedSessionId]);

	useEffect(() => {
		setCompactStatus(null);
		setSessionStatus(null);
		setSessionLive(null);
		setSessionDiagnosticsError(null);
		void refreshSessionInfo();
	}, [refreshSessionInfo]);

	// Poll while a compaction is running (manual or threshold) so its state and cancel control stay current.
	const hasRunningCompaction = (sessionInfo?.compaction?.length ?? 0) > 0;
	useEffect(() => {
		if (selectedSessionId === null) return;
		if (!compacting && !hasRunningCompaction) return;
		const timer = window.setInterval(() => {
			void refreshSessionInfo();
		}, 1000);
		return () => window.clearInterval(timer);
	}, [selectedSessionId, compacting, hasRunningCompaction, refreshSessionInfo]);

	useEffect(() => {
		setSearchQuery("");
		setSearchResult(null);
		setSearchError(null);
		setSearching(false);
	}, [selectedSessionId]);

	useEffect(() => {
		setEntries([]);
		setEntriesMore(false);
		setEntriesError(null);
		setOlderLoading(false);
		setEntriesHasLoaded(false);
		if (selectedSessionId === null) {
			setEntriesLoading(false);
			return;
		}
		let cancelled = false;
		setEntriesLoading(true);
		void platformEntries(selectedSessionId, { limit: ENTRY_PAGE_SIZE })
			.then((page) => {
				if (cancelled) return;
				setEntries(page.items);
				setEntriesMore(page.more);
				setEntriesHasLoaded(true);
			})
			.catch((entriesFailure) => {
				if (cancelled) return;
				setEntries([]);
				setEntriesMore(false);
				setEntriesError(messageOf(entriesFailure));
				setEntriesHasLoaded(true);
			})
			.finally(() => {
				if (!cancelled) setEntriesLoading(false);
			});
		return () => {
			cancelled = true;
		};
	}, [selectedSessionId, entriesRefreshTick]);

	const loadOlderEntries = useCallback(async () => {
		if (selectedSessionId === null || entries.length === 0) return;
		const firstId = Number(entries[0]?.id);
		setOlderLoading(true);
		setEntriesError(null);
		try {
			const page = await platformEntries(selectedSessionId, {
				...(Number.isFinite(firstId) ? { minEntry: Math.max(0, firstId - 1) } : {}),
				limit: ENTRY_PAGE_SIZE,
			});
			setEntries((previous) => {
				const known = new Set(previous.map((row) => row.id));
				return [...page.items.filter((row) => !known.has(row.id)), ...previous];
			});
			setEntriesMore(page.more);
		} catch (olderError) {
			setEntriesError(messageOf(olderError));
		} finally {
			setOlderLoading(false);
		}
	}, [selectedSessionId, entries]);

	const runSearch = useCallback(async () => {
		if (selectedSessionId === null) return;
		const query = searchQuery.trim();
		if (query.length === 0) {
			setSearchResult(null);
			setSearchError(null);
			return;
		}
		setSearching(true);
		setSearchError(null);
		try {
			setSearchResult(await platformSearch(query, { session: selectedSessionId, limit: SEARCH_LIMIT }));
		} catch (searchFailure) {
			setSearchResult(null);
			setSearchError(messageOf(searchFailure));
		} finally {
			setSearching(false);
		}
	}, [selectedSessionId, searchQuery]);

	const compact = useCallback(async () => {
		if (selectedSessionId === null) return;
		setCompacting(true);
		setCompactStatus(null);
		try {
			const result = await platformCompact(selectedSessionId);
			const status = result.status === "" ? "completed" : result.status;
			setCompactStatus({
				tone: status === "unsupported" ? "warning" : "success",
				text: status,
			});
			await refreshSessionInfo();
		} catch (compactError) {
			setCompactStatus({ tone: "error", text: messageOf(compactError) });
		} finally {
			setCompacting(false);
		}
	}, [selectedSessionId, refreshSessionInfo]);

	const cancelCompact = useCallback(async () => {
		if (selectedSessionId === null) return;
		try {
			const cancelled = await platformCancelCompaction(selectedSessionId);
			if (!cancelled) {
				setCompactStatus({ tone: "warning", text: "nothing was running to cancel" });
				await refreshSessionInfo();
			}
		} catch (cancelError) {
			setCompactStatus({ tone: "error", text: messageOf(cancelError) });
		}
	}, [selectedSessionId, refreshSessionInfo]);

	return (
		<section className="space-y-3">
			<div className="overflow-hidden rounded-lg border border-pi-border bg-pi-surface-raised">
				<div className="flex items-center justify-between gap-4 px-3.5 py-3">
					<div className="flex min-w-0 items-center gap-2.5">
						<div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-pi-surface-overlay text-pi-text-muted">
							<Server className="h-3.5 w-3.5" />
						</div>
						<div className="min-w-0">
							<div className="flex items-center gap-1.5 text-xs font-medium text-pi-text">
								<StatusDot variant={loading ? "muted" : connected ? "success" : "warning"} />
								<span>{loading ? "Checking platform server…" : connected ? "Connected" : "Not connected"}</span>
								{connected && <Badge variant="success" size="sm">Local</Badge>}
							</div>
							<div className="mt-0.5 truncate font-mono text-2xs text-pi-text-muted">
								{info?.url ?? info?.dataDir ?? "—"}
							</div>
						</div>
					</div>
					<Button
						variant="secondary"
						size="sm"
						icon={loading ? Loader2 : RefreshCw}
						disabled={loading}
						onClick={() => void refresh()}
					>
						{loading ? "Checking…" : "Refresh"}
					</Button>
				</div>

				{!loading && info && !connected && (
					<div className="flex items-start gap-2 border-t border-pi-border px-3.5 py-2.5 text-2xs text-pi-text-muted">
						<AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pi-warning" />
						<div className="min-w-0 space-y-0.5">
							<div>
								{info.found ? "The platform server is not answering." : "No local platform server found."}
							</div>
							<div className="break-words text-pi-text-faint">
								{info.error ?? `Start one with a-coder server (data: ${info.dataDir}).`}
							</div>
						</div>
					</div>
				)}
				{error && (
					<div className="flex items-start gap-2 border-t border-pi-border px-3.5 py-2.5 text-2xs text-pi-text-muted">
						<AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pi-warning" />
						<span className="break-words">{error}</span>
					</div>
				)}
				<div className="flex items-center justify-between gap-4 border-t border-pi-border px-3.5 py-3">
					<div className="min-w-0">
						<label htmlFor="platform-chat-enable" className="text-2xs font-medium text-pi-text">
							Use platform session worker for chat
						</label>
						<div className="mt-0.5 text-2xs leading-relaxed text-pi-text-faint">
							Send chat prompts to <code className="font-mono">/api/sessions/:id/turn</code> instead of
							the legacy engine RPC. Steering and follow-ups use the session deliver API; attachments are not
							supported yet.
							{platformChat && !connected ? " The platform server is not connected." : ""}
						</div>
					</div>
					<Switch
						id="platform-chat-enable"
						checked={platformChat}
						onChange={() => setPlatformChat(!platformChat)}
					/>
				</div>
				{info?.found && (
					<div className="grid grid-cols-2 gap-3 border-t border-pi-border px-3.5 py-2.5 text-2xs">
						<div className="min-w-0">
							<div className="text-4xs font-medium uppercase tracking-wide text-pi-text-faint">Data directory</div>
							<div className="mt-0.5 truncate font-mono text-pi-text-secondary">{info.dataDir}</div>
						</div>
						<div className="min-w-0">
							<div className="text-4xs font-medium uppercase tracking-wide text-pi-text-faint">Last apply</div>
							<div className="mt-0.5 truncate text-pi-text-secondary">
								{lastApply?.trigger ?? "none yet"}
								{typeof lastApply?.seq === "number" ? ` · #${lastApply.seq}` : ""}
							</div>
						</div>
					</div>
				)}
			</div>

			{connected && (
				<>
					<div className="overflow-hidden rounded-lg border border-pi-border bg-pi-surface-raised">
						<div className="flex items-center justify-between gap-3 border-b border-pi-border px-3.5 py-2">
							<div className="flex min-w-0 items-center gap-2">
								<span className="text-xs font-semibold text-pi-text">Workspaces</span>
								<span className="rounded-full bg-pi-surface-overlay px-1.5 py-0.5 font-mono text-3xs pi-tabular text-pi-text-faint">{workspaces.length}</span>
							</div>
							<div className="flex items-center gap-2">
								<Button variant="ghost" size="xs" onClick={() => setShowArchived((current) => !current)}>
									{showArchived ? "Hide archived" : "Show archived"}
								</Button>
								<Button
									variant="secondary"
									size="xs"
									icon={wsCreating ? X : Plus}
									onClick={() => {
										setWsActionError(null);
										setWsCreating((current) => !current);
										setWsKind((current) => (current === "" ? (workspaceKinds[0]?.name ?? "") : current));
									}}
								>
									{wsCreating ? "Close" : "New"}
								</Button>
							</div>
						</div>
						{wsCreating && (
							<div className="flex flex-wrap items-center gap-2 border-b border-pi-border px-3.5 py-2.5">
								<select
									aria-label="Kind for the new workspace"
									value={wsKind}
									onChange={(event) => setWsKind(event.target.value)}
									className={selectClasses}
								>
									<option value="">Kind…</option>
									{workspaceKinds.map((kind) => (
										<option key={kind.name} value={kind.name}>
											{kind.title}
										</option>
									))}
								</select>
								<select
									aria-label="Parent workspace for the new workspace"
									value={wsParent}
									onChange={(event) => setWsParent(event.target.value)}
									className={selectClasses}
								>
									<option value="">Top level</option>
									{parentCandidates.map((workspace) => (
										<option key={workspace.id} value={workspace.id}>
											{workspace.name}
										</option>
									))}
								</select>
								<Input
									scale="sm"
									aria-label="Name for the new workspace"
									placeholder="Name"
									value={wsName}
									onChange={(event) => setWsName(event.target.value)}
									onKeyDown={(event) => {
										if (event.key === "Enter") void submitCreateWorkspace();
										if (event.key === "Escape") setWsCreating(false);
									}}
									className="min-w-32 flex-1"
								/>
								<label
									className="flex items-center gap-1.5 text-2xs text-pi-text-muted"
									htmlFor="workspace-private-create"
								>
									<Switch
										id="workspace-private-create"
										checked={wsPrivate}
										onChange={() => setWsPrivate(!wsPrivate)}
									/>
									Private
								</label>
								<Button
									variant="primary"
									size="xs"
									disabled={wsBusy || wsKind === "" || wsName.trim() === ""}
									onClick={() => void submitCreateWorkspace()}
								>
									Create
								</Button>
							</div>
						)}
						{wsActionError !== null && (
							<div className="flex items-start gap-2 border-b border-pi-border px-3.5 py-2.5 text-2xs text-pi-text-muted">
								<AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pi-error" />
								<span className="min-w-0 flex-1 break-words">{wsActionError}</span>
								<IconButton size="sm" icon={X} aria-label="Dismiss the error" onClick={() => setWsActionError(null)} />
							</div>
						)}
						{workspaces.length === 0 ? (
							<div className="px-3.5 py-3 text-2xs text-pi-text-muted">
								No workspaces yet. Use the New button or{" "}
								<code className="font-mono">a-coder things create-workspace</code>.
							</div>
						) : (
							<div className="divide-y divide-pi-border">
								{workspaces.map((workspace) => {
									const mode = wsRow?.id === workspace.id ? wsRow.mode : null;
									const moveCandidates = parentCandidates.filter(
										(candidate) =>
											candidate.id !== workspace.id &&
											!candidate.path.startsWith(`${workspace.path}/`),
									);
									return (
										<div key={workspace.id} className="px-3.5 py-2.5">
										<div className="flex items-center justify-between gap-3">
											<div className="min-w-0">
												<div className="truncate text-2xs font-medium text-pi-text">
													{workspace.name}
													{workspace.archived === true && (
														<span className="ml-1.5 text-2xs text-pi-text-faint">(archived)</span>
													)}
												</div>
												<div className="truncate font-mono text-3xs text-pi-text-faint">
													{workspace.kind} · {workspace.id}
												</div>
											</div>
											<div className="flex shrink-0 items-center gap-1">
												<IconButton
													size="sm"
													icon={mode === "expand" ? ChevronDown : ChevronRight}
													aria-label={
														mode === "expand"
															? `Close ${workspace.name} details`
															: `Open ${workspace.name} details`
														}
													onClick={() => void toggleWsRow(workspace)}
												/>
												<IconButton
													size="sm"
													icon={Pencil}
													aria-label={`Rename ${workspace.name}`}
													onClick={() => {
														setWsActionError(null);
														setWsCreating(false);
														setWsRow({ id: workspace.id, mode: "rename" });
														setWsRenameDraft(workspace.name);
													}}
												/>
												<IconButton
													size="sm"
													icon={workspace.archived === true ? ArchiveRestore : Archive}
													aria-label={
														workspace.archived === true
															? `Unarchive ${workspace.name}`
															: `Archive ${workspace.name}`
														}
													onClick={() => void submitArchiveWorkspace(workspace)}
												/>
												<IconButton
													size="sm"
													variant="ghost-danger"
													icon={Trash2}
													aria-label={`Delete ${workspace.name}`}
													onClick={() => {
														setWsActionError(null);
														setWsCreating(false);
														setWsRow({ id: workspace.id, mode: "delete" });
													}}
												/>
												<Badge variant="outline" size="sm">
													{workspace.kind.split(".").pop() ?? workspace.kind}
												</Badge>
											</div>
										</div>
										{mode === "rename" && (
											<div className="mt-2 flex items-center gap-2">
												<Input
													scale="sm"
													aria-label={`New name for ${workspace.name}`}
													value={wsRenameDraft}
													onChange={(event) => setWsRenameDraft(event.target.value)}
													onKeyDown={(event) => {
														if (event.key === "Enter") void submitRenameWorkspace(workspace);
														if (event.key === "Escape") closeWsRow();
													}}
													className="min-w-0 flex-1"
												/>
												<Button
													variant="secondary"
													size="xs"
													disabled={
														wsBusy ||
														wsRenameDraft.trim() === "" ||
														wsRenameDraft.trim() === workspace.name
													}
													onClick={() => void submitRenameWorkspace(workspace)}
												>
													Save
												</Button>
												<Button variant="ghost" size="xs" disabled={wsBusy} onClick={closeWsRow}>
													Cancel
												</Button>
											</div>
										)}
										{mode === "delete" && (
											<div className="mt-2 flex items-center justify-between gap-2 rounded-md border border-pi-border bg-pi-surface-overlay px-2.5 py-1.5">
												<span className="text-2xs text-pi-text-muted">
													Delete “{workspace.name}” and everything under it? Roles, records and
													child workspaces go with it.
												</span>
												<div className="flex shrink-0 items-center gap-1.5">
													<Button
														variant="destructive"
														size="xs"
														disabled={wsBusy}
														onClick={() => void submitDeleteWorkspace(workspace)}
													>
														Delete
													</Button>
													<Button variant="ghost" size="xs" disabled={wsBusy} onClick={closeWsRow}>
														Cancel
													</Button>
												</div>
											</div>
										)}
										{mode === "expand" && (
											<div className="mt-2 space-y-2 rounded-md border border-pi-border bg-pi-surface px-2.5 py-2">
												<div>
													<div className="flex items-center gap-1.5 text-4xs font-medium uppercase tracking-wide text-pi-text-faint">
														<FolderInput className="h-3 w-3" />
														Move under
													</div>
													<div className="mt-1 flex items-center gap-1.5">
														<select
															aria-label={`Move ${workspace.name} under workspace`}
															value={wsMoveTarget}
															onChange={(event) => setWsMoveTarget(event.target.value)}
															className={selectClasses}
														>
															<option value="">Top level</option>
															{moveCandidates.map((candidate) => (
																<option key={candidate.id} value={candidate.id}>
																	{candidate.name}
																</option>
															))}
														</select>
														<Button
															variant="secondary"
															size="xs"
															disabled={wsBusy}
															onClick={() => void submitMoveWorkspace(workspace)}
														>
															Move
														</Button>
													</div>
												</div>
												<div>
													<div className="flex items-center justify-between gap-2">
														<div className="text-4xs font-medium uppercase tracking-wide text-pi-text-faint">
															Roles
														</div>
														<IconButton size="sm" icon={X} aria-label="Close details" onClick={closeWsRow} />
													</div>
													{wsRolesLoading ? (
														<div className="mt-1 text-2xs text-pi-text-muted">Loading roles…</div>
													) : wsRoles === null ? (
														<div className="mt-1 text-2xs text-pi-text-muted">No roles loaded.</div>
													) : wsRoles.length === 0 ? (
														<div className="mt-1 text-2xs text-pi-text-muted">No role rows here.</div>
													) : (
														<ul className="mt-1 space-y-1">
															{wsRoles.map((role) => (
																<li
																	key={`${role.at}-${role.party}`}
																	className="flex items-center justify-between gap-2 text-2xs"
																>
																	<span className="min-w-0 truncate text-pi-text-secondary">{role.party}</span>
																	<span className="flex shrink-0 items-center gap-1.5">
																		<span className="text-pi-text">{role.role}</span>
																		<Button
																			variant="ghost-danger"
																			size="xs"
																			disabled={wsBusy}
																			onClick={() => void revokeRole(workspace, role.party)}
																		>
																			Revoke
																		</Button>
																	</span>
																</li>
															))}
														</ul>
													)}
													<div className="mt-1.5 flex items-center gap-1.5">
														<Input
															scale="sm"
															aria-label={`Party to grant a role at ${workspace.name}`}
															placeholder="person:alice or agent:session"
															value={grantParty}
															onChange={(event) => setGrantParty(event.target.value)}
															onKeyDown={(event) => {
																if (event.key === "Enter") void submitGrant(workspace);
															}}
															className="min-w-0 flex-1"
														/>
														<select
															aria-label={`Role to grant at ${workspace.name}`}
															value={grantRole}
															onChange={(event) => setGrantRole(event.target.value)}
															className={selectClasses}
														>
															<option value="viewer">viewer</option>
															<option value="participant">participant</option>
															<option value="editor">editor</option>
															<option value="admin">admin</option>
														</select>
														<Button
															variant="secondary"
															size="xs"
															disabled={wsBusy || grantParty.trim() === ""}
															onClick={() => void submitGrant(workspace)}
														>
															Grant
														</Button>
													</div>
												</div>
											</div>
										)}
									</div>
								);
							})}
							</div>
						)}
					</div>

					<PlatformThingsSection workspaces={workspaces} />

					<div className="overflow-hidden rounded-lg border border-pi-border bg-pi-surface-raised">
						<div className="flex items-center justify-between border-b border-pi-border px-3.5 py-2">
							<span className="text-xs font-semibold text-pi-text">Sessions</span>
							<span className="rounded-full bg-pi-surface-overlay px-1.5 py-0.5 font-mono text-3xs pi-tabular text-pi-text-faint">{sessions.length}</span>
						</div>
						{sessions.length === 0 ? (
							<div className="px-3.5 py-3 text-2xs text-pi-text-muted">
								No platform sessions yet. Send a prompt from the chat (or the smoke test below) while platform
								chat is enabled.
							</div>
						) : (
							<div className="divide-y divide-pi-border">
								{sessions.slice(0, 10).map((session) => (
									<div key={session.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
										<div className="min-w-0">
											<div className="truncate text-2xs font-medium text-pi-text">{session.name}</div>
											<div className="truncate font-mono text-3xs text-pi-text-faint">
												{session.messageCount} msg · {formatWhen(session.updatedAt)}
												{session.workspaceName ? ` · ${session.workspaceName}` : ""}
												{session.cwd ? ` · ${session.cwd}` : ""}
											</div>
										</div>
										<Button
											variant={activeSessionId === session.id ? "primary" : "secondary"}
											size="xs"
											onClick={() => void openSession(session)}
										>
											{activeSessionId === session.id ? "Active" : "Open"}
										</Button>
									</div>
								))}
							</div>
						)}
					</div>

					<div className="overflow-hidden rounded-lg border border-pi-border bg-pi-surface-raised">
						<div className="flex items-center justify-between gap-3 border-b border-pi-border px-3.5 py-2">
							<span className="text-xs font-semibold text-pi-text">Session</span>
							<span className="min-w-0 truncate font-mono text-2xs text-pi-text-faint">
								{selectedSessionId ?? "no active session"}
							</span>
						</div>
						{selectedSessionId === null ? (
							<div className="px-3.5 py-3 text-2xs text-pi-text-muted">
								No active platform session. Open one from the list above to inspect its model, usage and compaction.
							</div>
						) : (
							<>
								{sessionInfoLoading && sessionInfo === null ? (
									<div className="px-3.5 py-3 text-2xs text-pi-text-muted">Loading session info…</div>
								) : sessionInfoError !== null ? (
									<div className="flex items-start gap-2 px-3.5 py-3 text-2xs text-pi-text-muted">
										<AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pi-warning" />
										<span className="break-words">Could not read session info: {sessionInfoError}</span>
									</div>
								) : sessionInfo !== null ? (
									<div className="grid grid-cols-2 gap-3 px-3.5 py-2.5">
										<SessionStat label="Model" value={sessionInfo.model || "—"} />
										<SessionStat label="Entries" value={formatCount(sessionInfo.entries)} />
										<SessionStat label="Working directory" value={sessionInfo.cwd || "—"} wide />
										<SessionStat
											label="Usage"
											value={`${formatCount(sessionInfo.input)} in · ${formatCount(sessionInfo.output)} out · ${formatCount(sessionInfo.totalTokens)} total`}
											wide
										/>
										<SessionStat label="Cost" value={formatCost(sessionInfo.cost)} />
										<SessionStat label="Name" value={selectedSession?.name ?? "—"} />
									</div>
								) : null}
								<div className="border-t border-pi-border px-3.5 py-2.5">
									<div className="flex items-center justify-between gap-2">
										<span className="text-4xs font-medium uppercase tracking-wide text-pi-text-faint">
											Diagnostics
										</span>
										<Button
											variant="secondary"
											size="xs"
											icon={sessionInfoLoading ? Loader2 : RefreshCw}
											onClick={() => void refreshSessionInfo()}
										>
											Refresh
										</Button>
									</div>
									{sessionDiagnosticsError !== null && (
										<div className="mt-1.5 flex items-start gap-1.5 text-2xs text-pi-warning">
											<AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />
											<span className="break-words">Could not read diagnostics: {sessionDiagnosticsError}</span>
										</div>
									)}
									<div className="mt-1.5 grid grid-cols-2 gap-2">
										<SessionStat label="Worker" value={workerSummary(sessionStatus)} />
										<SessionStat label="Messages" value={formatCount(sessionStatus?.messages)} />
										<SessionStat label="Streaming" value={sessionStatus === null ? "—" : sessionStatus.streaming ? "yes" : "no"} />
										<SessionStat
											label="Live"
											value={
												sessionLive === null
													? "—"
													: `seq ${formatCount(sessionLive.seq)} · ${formatCount(sessionLive.approvals.length)} pending approval${sessionLive.approvals.length === 1 ? "" : "s"}`
											}
										/>
										<SessionStat label="Session file" value={sessionStatus?.sessionFile ?? "—"} wide />
										<SessionStat label="Compaction" value={compactionSummary(sessionInfo)} wide />
									</div>
								</div>
								<div className="border-t border-pi-border">
									<div className="flex items-center justify-between gap-2 px-3.5 py-2">
										<span className="text-4xs font-medium uppercase tracking-wide text-pi-text-faint">
											Transcript entries
										</span>
										<Button
											variant="secondary"
											size="xs"
											icon={entriesLoading ? Loader2 : RefreshCw}
											onClick={() => setEntriesRefreshTick((tick) => tick + 1)}
										>
											Refresh
										</Button>
									</div>
									{entriesError !== null && (
										<div className="px-3.5 pb-2 text-2xs text-pi-warning break-words">
											Could not read transcript entries: {entriesError}
										</div>
									)}
									{entriesLoading && entries.length === 0 ? (
										<div className="px-3.5 pb-2.5 text-2xs text-pi-text-muted">Loading entries…</div>
									) : entries.length === 0 ? (
										<div className="px-3.5 pb-2.5 text-2xs text-pi-text-muted">
											{entriesHasLoaded ? "No durable transcript entries yet." : "—"}
										</div>
									) : (
										<>
											{entriesMore && (
												<div className="px-3.5 pb-2">
													<Button
														variant="secondary"
														size="xs"
														loading={olderLoading}
														onClick={() => void loadOlderEntries()}
													>
														Load older
													</Button>
												</div>
											)}
											<div className="max-h-60 overflow-y-auto border-t border-pi-border">
												{entries.map((entry) => (
													<div
														key={entry.id}
														className="flex items-start gap-2 border-b border-pi-border px-3.5 py-1.5 last:border-b-0"
													>
														<span className="shrink-0 font-mono text-4xs text-pi-text-faint">#{entry.id}</span>
														<span className="shrink-0 rounded bg-pi-surface-overlay px-1 font-mono text-4xs text-pi-text-muted">
															{entry.kind}
														</span>
														<span className="min-w-0 whitespace-pre-wrap break-words font-mono text-2xs text-pi-text-secondary">
															{entry.text === "" ? "—" : entry.text}
														</span>
													</div>
												))}
											</div>
										</>
									)}
								</div>
								<div className="border-t border-pi-border px-3.5 py-2.5">
									<form
										className="flex gap-2"
										onSubmit={(event) => {
											event.preventDefault();
											void runSearch();
										}}
									>
										<Input
											scale="sm"
											value={searchQuery}
											onChange={(event) => setSearchQuery(event.target.value)}
											placeholder="Search this transcript"
											aria-label="Search this transcript"
										/>
										<Button variant="secondary" size="xs" type="submit" loading={searching}>
											Search
										</Button>
									</form>
									{searchError !== null && (
										<div className="mt-1.5 text-2xs text-pi-warning break-words">
											Search failed: {searchError}
										</div>
									)}
									{searchResult !== null && (
										<div className="mt-2">
											{searchResult.hits.length === 0 ? (
												<div className="text-2xs text-pi-text-muted">No matches in this transcript.</div>
											) : (
												<div className="max-h-48 space-y-1.5 overflow-y-auto">
													{searchResult.hits.map((hit, index) => (
														<div
															key={`${hit.line}-${hit.role}-${index}`}
															className="rounded border border-pi-border bg-pi-surface px-2 py-1"
														>
															<div className="font-mono text-4xs text-pi-text-faint">
																line {hit.line} · {hit.role}
															</div>
															<div className="mt-0.5 whitespace-pre-wrap break-words text-2xs text-pi-text-secondary">
																{hit.snippet !== "" ? hit.snippet : hit.text}
															</div>
														</div>
													))}
													{searchResult.more && (
														<div className="text-4xs text-pi-text-faint">Showing the first {searchResult.hits.length} matches.</div>
													)}
												</div>
											)}
										</div>
									)}
								</div>
								<div className="flex items-center justify-between gap-3 border-t border-pi-border px-3.5 py-2.5">
									<div className="flex items-center gap-2">
										<Button
											variant="secondary"
											size="xs"
											loading={compacting}
											onClick={() => void compact()}
										>
											{compacting ? "Compacting…" : "Compact"}
										</Button>
										{(compacting || (sessionInfo?.compaction ?? []).some((row) => !row.blocking)) && (
											<Button variant="secondary" size="xs" onClick={() => void cancelCompact()}>
												Cancel compaction
											</Button>
										)}
									</div>
									{compactStatus !== null && (
										<span
											className={
												compactStatus.tone === "error"
													? "flex min-w-0 items-start gap-1.5 text-2xs text-pi-error"
													: "flex min-w-0 items-center gap-1.5 text-2xs text-pi-text-muted"
											}
										>
											{compactStatus.tone === "success" ? (
												<Check className="h-3 w-3 shrink-0 text-pi-success" />
											) : compactStatus.tone === "warning" ? (
												<AlertCircle className="h-3 w-3 shrink-0 text-pi-warning" />
											) : (
												<AlertCircle className="h-3 w-3 shrink-0" />
											)}
											<span className="break-words">Compact: {compactStatus.text}</span>
										</span>
									)}
								</div>
							</>
						)}
					</div>

					<div className="overflow-hidden rounded-lg border border-pi-border bg-pi-surface-raised">
						<div className="border-b border-pi-border px-3.5 py-2 text-xs font-semibold text-pi-text">
							Session worker smoke test
						</div>
						<form
							className="space-y-2 px-3.5 py-3"
							onSubmit={(event) => {
								event.preventDefault();
								void runTurn();
							}}
						>
							<div className="flex gap-2">
								<Input
									scale="sm"
									mono
									aria-label="Session id"
									value={sessionId}
									onChange={(event) => setSessionId(event.target.value)}
									className="w-28 shrink-0"
									placeholder="session id"
								/>
								<Input
									scale="sm"
									aria-label="Prompt"
									value={prompt}
									onChange={(event) => setPrompt(event.target.value)}
									className="min-w-0 flex-1"
									placeholder="Send a turn through the platform worker…"
								/>
								<Button type="submit" variant="primary" size="sm" disabled={turning || prompt.trim() === ""}>
									{turning ? "Running…" : "Send"}
								</Button>
							</div>
							{sessionError && (
								<div className="flex items-start gap-1.5 text-2xs text-pi-text-muted">
									<AlertCircle className="mt-0.5 h-3 w-3 shrink-0 text-pi-warning" />
									<span className="break-words">{sessionError}</span>
								</div>
							)}
							{reply !== null && (
								<div className="flex items-start gap-1.5 text-2xs text-pi-text-secondary">
									<Check className="mt-0.5 h-3 w-3 shrink-0 text-pi-success" />
									<span className="whitespace-pre-wrap break-words">{reply}</span>
								</div>
							)}
							{transcript.length > 0 && (
								<div className="max-h-40 space-y-1 overflow-auto rounded-md bg-pi-surface-overlay px-2.5 py-2">
									{transcript.map((row, index) => (
										<div key={`${row.role}-${index}`} className="text-2xs">
											<span className="font-mono text-3xs uppercase text-pi-text-faint">{row.role}</span>
											<span className="ml-1.5 whitespace-pre-wrap break-words text-pi-text-secondary">{row.text}</span>
										</div>
									))}
								</div>
							)}
						</form>
					</div>
				</>
			)}
		</section>
	);
}
