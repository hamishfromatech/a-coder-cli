/**
 * Settings → Platform server → Things: runtime view of the platform's things
 * (cron jobs, office coworkers, huddles, errands, config things) grouped by
 * kind, with per-thing editing: create, rename, move, delete, and an activity
 * records panel. It reads `GET /api/things/kinds` and
 * `GET /api/things/workspaces/:id/things` for the workspaces the parent
 * already loaded, so imported legacy data is visible without extra setup.
 *
 * Writes go through the platform HTTP API. The desktop always carries the
 * owner token and the server enforces per-kind ticks (with no existence
 * oracle), so controls simply surface the server's refusal when the caller
 * may not act.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
	AlertCircle,
	Boxes,
	ChevronDown,
	ChevronRight,
	FolderInput,
	Loader2,
	Pencil,
	Plus,
	RefreshCw,
	Trash2,
	X,
} from "lucide-react";
import {
	platformAddRecord,
	platformCreateThing,
	platformDeleteThing,
	platformMoveThing,
	platformThingKinds,
	platformThingRecords,
	platformUpdateThing,
	platformWorkspaceThings,
	type PlatformRecordRow,
	type PlatformThing,
	type PlatformThingKind,
	type PlatformWorkspace,
} from "../../../lib/platform-server";
import { Badge } from "../../ui/Badge";
import { Button, IconButton } from "../../ui/Button";
import { Input } from "../../ui/Input";

interface LoadedThing {
	readonly thing: PlatformThing;
	readonly workspaceName: string;
}

interface RowState {
	readonly id: string;
	readonly mode: "rename" | "move" | "delete" | "records";
}

const selectClasses =
	"cursor-pointer rounded-md border border-pi-border bg-pi-surface px-1.5 py-0.5 text-2xs text-pi-text";

const INTERNAL_THING_KEYS = new Set([
	"id",
	"name",
	"kind",
	"workspace",
	"createdAt",
	"updatedAt",
	"currentRevision",
	"version",
	"deletedAt",
]);

function formatThingDate(value: number): string {
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return "";
	return date.toLocaleString(undefined, {
		month: "short",
		day: "numeric",
		hour: "numeric",
		minute: "2-digit",
	});
}

function friendlyKey(key: string): string {
	return key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
}

function parseRecord(data: string): Record<string, unknown> | undefined {
	try {
		const parsed: unknown = JSON.parse(data);
		return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: undefined;
	} catch {
		return undefined;
	}
}

function scheduleText(value: unknown): string | undefined {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
	const schedule = value as Record<string, unknown>;
	switch (schedule.kind) {
		case "every":
			return typeof schedule.minutes === "number" ? `every ${schedule.minutes} min` : "every …";
		case "daily":
			return typeof schedule.time === "string" ? `daily at ${schedule.time}` : "daily";
		case "weekly": {
			const days = Array.isArray(schedule.days) ? schedule.days.join(", ") : "";
			return typeof schedule.time === "string" ? `weekly ${days} at ${schedule.time}` : "weekly";
		}
		case "once":
			return typeof schedule.at === "number" ? `once at ${new Date(schedule.at).toLocaleString()}` : "once";
		case "event":
			return typeof schedule.trigger === "string" ? `on ${schedule.trigger}` : "event";
		default:
			return typeof schedule.kind === "string" ? schedule.kind : undefined;
	}
}

/** One-line summary of a thing's kind-specific JSON (cron job, coworker, huddle, errand, or generic). */
export function thingSummary(data: string): string {
	const record = parseRecord(data);
	if (record === undefined) return "";
	const parts: string[] = [];
	const schedule = scheduleText(record.schedule);
	if (schedule !== undefined) parts.push(schedule);
	if (typeof record.handle === "string" && record.handle !== "") parts.push(`@${record.handle}`);
	if (typeof record.title === "string" && record.title !== "") parts.push(record.title);
	if (Array.isArray(record.members)) {
		parts.push(`${record.members.length} member${record.members.length === 1 ? "" : "s"}`);
	}
	if (typeof record.enabled === "boolean") parts.push(record.enabled ? "enabled" : "paused");
	if (record.pinned === true) parts.push("pinned");
	if (typeof record.autonomy === "string" && record.autonomy !== "") parts.push(record.autonomy);
	if (typeof record.model === "string" && record.model !== "") parts.push(record.model);
	if (typeof record.delivery === "string" && record.delivery !== "") parts.push(`to ${record.delivery}`);
	if (typeof record.nextRunAt === "number" && Number.isFinite(record.nextRunAt) && record.nextRunAt > 0) {
		parts.push(`next ${new Date(record.nextRunAt).toLocaleString()}`);
	}
	if (typeof record.lastStatus === "string" && record.lastStatus !== "") parts.push(`last ${record.lastStatus}`);
	if (typeof record.prompt === "string" && record.prompt !== "") {
		parts.push(record.prompt.split("\n")[0]?.slice(0, 80) ?? "");
	}
	if (Array.isArray(record.elements) && parts.length === 0) {
		parts.push(
			`${record.elements.length} element${record.elements.length === 1 ? "" : "s"}`,
		);
	}
	if (parts.length === 0) {
		const fallback: string[] = [];
		for (const [key, value] of Object.entries(record)) {
			if (INTERNAL_THING_KEYS.has(key)) continue;
			if (typeof value === "boolean") {
				fallback.push(`${friendlyKey(key)}: ${value ? "yes" : "no"}`);
			} else if (typeof value === "string" && value.trim() !== "") {
				fallback.push(`${friendlyKey(key)}: ${value.trim().slice(0, 60)}`);
			} else if (typeof value === "number" && Number.isFinite(value)) {
				fallback.push(`${friendlyKey(key)}: ${value.toLocaleString()}`);
			}
			if (fallback.length === 3) break;
		}
		return fallback.join(" · ");
	}
	return parts.join(" · ");
}

export function PlatformThingsSection({ workspaces }: { readonly workspaces: readonly PlatformWorkspace[] }) {
	const [kinds, setKinds] = useState<readonly PlatformThingKind[]>([]);
	const [things, setThings] = useState<readonly LoadedThing[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [kindFilter, setKindFilter] = useState("all");
	const [creating, setCreating] = useState(false);
	const [newWorkspace, setNewWorkspace] = useState("");
	const [newKind, setNewKind] = useState("");
	const [newName, setNewName] = useState("");
	const [rowState, setRowState] = useState<RowState | null>(null);
	const [renameDraft, setRenameDraft] = useState("");
	const [moveTarget, setMoveTarget] = useState("");
	const [records, setRecords] = useState<readonly PlatformRecordRow[] | null>(null);
	const [recordsLoading, setRecordsLoading] = useState(false);
	const [recordAction, setRecordAction] = useState("");
	const [recordDetail, setRecordDetail] = useState("");
	const [actionError, setActionError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	const load = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const results = await Promise.allSettled([
				platformThingKinds(),
				...workspaces.map(async (workspace) => {
					const rows = await platformWorkspaceThings(workspace.id);
					return rows.map((thing): LoadedThing => ({ thing, workspaceName: workspace.name }));
				}),
			]);
			const [kindsResult, ...thingResults] = results;
			setKinds(kindsResult.status === "fulfilled" ? kindsResult.value : []);
			const loaded: LoadedThing[] = [];
			let failure: string | undefined;
			for (const result of thingResults) {
				if (result.status === "fulfilled") {
					loaded.push(...result.value);
				} else if (failure === undefined) {
					failure = result.reason instanceof Error ? result.reason.message : String(result.reason);
				}
			}
			setThings(loaded);
			if (failure !== undefined) setError(failure);
		} finally {
			setLoading(false);
		}
	}, [workspaces]);

	useEffect(() => {
		void load();
	}, [load]);

	const titleFor = useCallback(
		(kind: string) => kinds.find((entry) => entry.name === kind)?.title ?? kind.split(".").pop() ?? kind,
		[kinds],
	);

	const kindCounts = useMemo(() => {
		const counts = new Map<string, number>();
		for (const { thing } of things) counts.set(thing.kind, (counts.get(thing.kind) ?? 0) + 1);
		return [...counts.entries()].sort(([a], [b]) => titleFor(a).localeCompare(titleFor(b)));
	}, [things, titleFor]);

	const groups = useMemo(() => {
		const wanted = kindFilter === "all" ? things : things.filter(({ thing }) => thing.kind === kindFilter);
		const byKind = new Map<string, LoadedThing[]>();
		for (const entry of wanted) {
			const list = byKind.get(entry.thing.kind);
			if (list === undefined) byKind.set(entry.thing.kind, [entry]);
			else list.push(entry);
		}
		return [...byKind.entries()].sort(([a], [b]) => titleFor(a).localeCompare(titleFor(b)));
	}, [things, kindFilter, titleFor]);

	const thingKinds = useMemo(() => kinds.filter((kind) => !kind.workspace), [kinds]);
	const liveWorkspaces = useMemo(() => workspaces.filter((workspace) => workspace.archived !== true), [workspaces]);

	const run = useCallback(async (action: () => Promise<void>) => {
		setBusy(true);
		setActionError(null);
		try {
			await action();
		} catch (reason) {
			setActionError(reason instanceof Error ? reason.message : String(reason));
		} finally {
			setBusy(false);
		}
	}, []);

	const closeRow = useCallback(() => {
		setRowState(null);
		setRecords(null);
		setRecordAction("");
		setRecordDetail("");
	}, []);

	const openCreate = useCallback(() => {
		setActionError(null);
		setCreating(true);
		setNewWorkspace((current) => (current === "" ? (liveWorkspaces[0]?.id ?? "") : current));
		setNewKind((current) => (current === "" ? (thingKinds[0]?.name ?? "") : current));
	}, [liveWorkspaces, thingKinds]);

	const submitCreate = useCallback(async () => {
		const name = newName.trim();
		if (name === "" || newWorkspace === "" || newKind === "") return;
		await run(async () => {
			await platformCreateThing(newWorkspace, { kind: newKind, name });
			setCreating(false);
			setNewName("");
			await load();
		});
	}, [newName, newWorkspace, newKind, run, load]);

	const submitRename = useCallback(
		async (thing: PlatformThing) => {
			const name = renameDraft.trim();
			if (name === "" || name === thing.name) {
				closeRow();
				return;
			}
			await run(async () => {
				await platformUpdateThing(thing.id, { name });
				closeRow();
				await load();
			});
		},
		[renameDraft, run, closeRow, load],
	);

	const submitMove = useCallback(
		async (thing: PlatformThing) => {
			if (moveTarget === "" || moveTarget === thing.workspace) {
				closeRow();
				return;
			}
			await run(async () => {
				await platformMoveThing(thing.id, moveTarget);
				closeRow();
				await load();
			});
		},
		[moveTarget, run, closeRow, load],
	);

	const submitDelete = useCallback(
		async (thing: PlatformThing) => {
			await run(async () => {
				await platformDeleteThing(thing.id);
				closeRow();
				await load();
			});
		},
		[run, closeRow, load],
	);

	const toggleRecords = useCallback(
		async (thing: PlatformThing) => {
			if (rowState?.id === thing.id && rowState.mode === "records") {
				closeRow();
				return;
			}
			closeRow();
			setRowState({ id: thing.id, mode: "records" });
			setRecordsLoading(true);
			try {
				setRecords(await platformThingRecords(thing.id));
			} catch (reason) {
				setRecords([]);
				setActionError(reason instanceof Error ? reason.message : String(reason));
			} finally {
				setRecordsLoading(false);
			}
		},
		[rowState, closeRow],
	);

	const submitRecord = useCallback(
		async (thing: PlatformThing) => {
			const action = recordAction.trim();
			if (action === "") return;
			const detail = recordDetail.trim();
			await run(async () => {
				await platformAddRecord(thing.id, { action, ...(detail === "" ? {} : { detail }) });
				setRecordAction("");
				setRecordDetail("");
				setRecords(await platformThingRecords(thing.id));
			});
		},
		[recordAction, recordDetail, run],
	);

	return (
		<div className="overflow-hidden rounded-lg border border-pi-border bg-pi-surface-raised">
			<div className="flex items-center justify-between gap-3 border-b border-pi-border px-3.5 py-2">
				<div className="flex min-w-0 items-center gap-2">
					<Boxes className="h-3.5 w-3.5 shrink-0 text-pi-text-muted" />
					<span className="text-xs font-semibold text-pi-text">Things</span>
					<span className="rounded-full bg-pi-surface-overlay px-1.5 py-0.5 font-mono text-3xs pi-tabular text-pi-text-faint">{things.length}</span>
				</div>
				<div className="flex items-center gap-2">
					{kinds.length > 0 && things.length > 0 && (
						<select
							aria-label="Filter things by kind"
							value={kindFilter}
							onChange={(event) => setKindFilter(event.target.value)}
							className={selectClasses}
						>
							<option value="all">All kinds</option>
							{kindCounts.map(([kind, count]) => (
								<option key={kind} value={kind}>
									{titleFor(kind)} ({count})
								</option>
							))}
						</select>
					)}
					<Button
						variant="secondary"
						size="xs"
						icon={creating ? X : Plus}
						disabled={loading}
						onClick={() => (creating ? setCreating(false) : openCreate())}
					>
						{creating ? "Close" : "New"}
					</Button>
					<Button
						variant="secondary"
						size="xs"
						icon={loading ? Loader2 : RefreshCw}
						disabled={loading}
						onClick={() => void load()}
					>
						{loading ? "Loading…" : "Refresh"}
					</Button>
				</div>
			</div>
			{creating && (
				<div className="flex flex-wrap items-center gap-2 border-b border-pi-border px-3.5 py-2.5">
					<select
						aria-label="Workspace for the new thing"
						value={newWorkspace}
						onChange={(event) => setNewWorkspace(event.target.value)}
						className={selectClasses}
					>
						<option value="">Workspace…</option>
						{liveWorkspaces.map((workspace) => (
							<option key={workspace.id} value={workspace.id}>
								{workspace.name}
							</option>
						))}
					</select>
					<select
						aria-label="Kind for the new thing"
						value={newKind}
						onChange={(event) => setNewKind(event.target.value)}
						className={selectClasses}
					>
						<option value="">Kind…</option>
						{thingKinds.map((kind) => (
							<option key={kind.name} value={kind.name}>
								{kind.title}
							</option>
						))}
					</select>
					<Input
						scale="sm"
						aria-label="Name for the new thing"
						placeholder="Name"
						value={newName}
						onChange={(event) => setNewName(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Enter") void submitCreate();
							if (event.key === "Escape") setCreating(false);
						}}
						className="min-w-32 flex-1"
					/>
					<Button
						variant="primary"
						size="xs"
						disabled={busy || newWorkspace === "" || newKind === "" || newName.trim() === ""}
						onClick={() => void submitCreate()}
					>
						Create
					</Button>
				</div>
			)}
			{error !== null && (
				<div className="flex items-start gap-2 border-b border-pi-border px-3.5 py-2.5 text-2xs text-pi-text-muted">
					<AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pi-warning" />
					<span className="break-words">{error}</span>
				</div>
			)}
			{actionError !== null && (
				<div className="flex items-start gap-2 border-b border-pi-border px-3.5 py-2.5 text-2xs text-pi-text-muted">
					<AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pi-error" />
					<span className="min-w-0 flex-1 break-words">{actionError}</span>
					<IconButton size="sm" icon={X} aria-label="Dismiss the error" onClick={() => setActionError(null)} />
				</div>
			)}
			{loading && things.length === 0 ? (
				<div className="px-3.5 py-3 text-2xs text-pi-text-muted">Loading things…</div>
			) : things.length === 0 ? (
				<div className="px-3.5 py-3 text-2xs text-pi-text-muted">
					No things yet. Run the legacy import, use the New button, or create things through the platform CLI.
				</div>
			) : groups.length === 0 ? (
				<div className="px-3.5 py-3 text-2xs text-pi-text-muted">No things of this kind.</div>
			) : (
				<div className="divide-y divide-pi-border">
					{groups.map(([kind, entries]) => (
						<div key={kind}>
							<div className="flex items-center justify-between gap-3 bg-pi-surface-overlay px-3.5 py-1.5">
								<span className="truncate text-2xs font-medium text-pi-text-secondary">{titleFor(kind)}</span>
								<span className="font-mono text-3xs pi-tabular text-pi-text-faint">{entries.length}</span>
							</div>
							<div className="divide-y divide-pi-border">
								{entries.map(({ thing, workspaceName }) => {
									const summary = thingSummary(thing.data);
									const mode = rowState?.id === thing.id ? rowState.mode : null;
									const moveCandidates = liveWorkspaces.filter(
										(workspace) => workspace.id !== thing.workspace,
									);
									return (
										<div key={thing.id} className="px-3.5 py-2.5">
											<div className="flex items-start justify-between gap-3">
												<div className="min-w-0">
													<div className="truncate text-2xs font-medium text-pi-text">{thing.name}</div>
													{summary !== "" && (
														<div className="truncate text-2xs text-pi-text-muted" title={summary}>
															{summary}
														</div>
													)}
													<div className="truncate font-mono text-3xs text-pi-text-faint">
														{workspaceName} · {formatThingDate(thing.createdAt)}
													</div>
												</div>
												<div className="flex shrink-0 items-center gap-1">
													<IconButton
														size="sm"
														icon={mode === "records" ? ChevronDown : ChevronRight}
														aria-label={
															mode === "records"
																? `Close records for ${thing.name}`
																: `Show records for ${thing.name}`
														}
														onClick={() => void toggleRecords(thing)}
													/>
													<IconButton
														size="sm"
														icon={Pencil}
														aria-label={`Rename ${thing.name}`}
														onClick={() => {
															setActionError(null);
															setCreating(false);
															setRowState({ id: thing.id, mode: "rename" });
															setRenameDraft(thing.name);
														}}
													/>
													<IconButton
														size="sm"
														icon={FolderInput}
														aria-label={`Move ${thing.name}`}
														onClick={() => {
															setActionError(null);
															setCreating(false);
															setRowState({ id: thing.id, mode: "move" });
															setMoveTarget(moveCandidates[0]?.id ?? "");
														}}
													/>
													<IconButton
														size="sm"
														variant="ghost-danger"
														icon={Trash2}
														aria-label={`Delete ${thing.name}`}
														onClick={() => {
															setActionError(null);
															setCreating(false);
															setRowState({ id: thing.id, mode: "delete" });
														}}
													/>
													<Badge variant="outline" size="sm">
														{titleFor(thing.kind)}
													</Badge>
												</div>
											</div>
											{mode === "rename" && (
												<div className="mt-2 flex items-center gap-2">
													<Input
														scale="sm"
														aria-label={`New name for ${thing.name}`}
														value={renameDraft}
														onChange={(event) => setRenameDraft(event.target.value)}
														onKeyDown={(event) => {
															if (event.key === "Enter") void submitRename(thing);
															if (event.key === "Escape") closeRow();
														}}
														className="min-w-0 flex-1"
													/>
													<Button
														variant="secondary"
														size="xs"
														disabled={
															busy || renameDraft.trim() === "" || renameDraft.trim() === thing.name
														}
														onClick={() => void submitRename(thing)}
													>
														Save
													</Button>
													<Button variant="ghost" size="xs" disabled={busy} onClick={closeRow}>
														Cancel
													</Button>
												</div>
											)}
											{mode === "move" && (
												<div className="mt-2 flex items-center gap-2">
													{moveCandidates.length === 0 ? (
														<span className="text-2xs text-pi-text-muted">
															No other workspace to move this to.
														</span>
													) : (
														<select
															aria-label={`Move ${thing.name} to workspace`}
															value={moveTarget}
															onChange={(event) => setMoveTarget(event.target.value)}
															className={selectClasses}
														>
															{moveCandidates.map((workspace) => (
																<option key={workspace.id} value={workspace.id}>
																	{workspace.name}
																</option>
															))}
														</select>
													)}
													<Button
														variant="secondary"
														size="xs"
														disabled={busy || moveTarget === "" || moveTarget === thing.workspace}
														onClick={() => void submitMove(thing)}
													>
														Move
													</Button>
													<Button variant="ghost" size="xs" disabled={busy} onClick={closeRow}>
														Cancel
													</Button>
												</div>
											)}
											{mode === "delete" && (
												<div className="mt-2 flex items-center justify-between gap-2 rounded-md border border-pi-border bg-pi-surface-overlay px-2.5 py-1.5">
													<span className="text-2xs text-pi-text-muted">
														Delete “{thing.name}”? Its records, marks and roles go with it.
													</span>
													<div className="flex shrink-0 items-center gap-1.5">
														<Button
															variant="destructive"
															size="xs"
															disabled={busy}
															onClick={() => void submitDelete(thing)}
														>
															Delete
														</Button>
														<Button variant="ghost" size="xs" disabled={busy} onClick={closeRow}>
															Cancel
														</Button>
													</div>
												</div>
											)}
											{mode === "records" && (
												<div className="mt-2 rounded-md border border-pi-border bg-pi-surface px-2.5 py-2">
													<div className="flex items-center justify-between gap-2">
														<span className="text-2xs font-medium text-pi-text-secondary">Records</span>
														<IconButton
															size="sm"
															icon={X}
															aria-label="Close records"
															onClick={closeRow}
														/>
													</div>
													{recordsLoading ? (
														<div className="mt-1.5 text-2xs text-pi-text-muted">Loading records…</div>
													) : records === null ? (
														<div className="mt-1.5 text-2xs text-pi-text-muted">No records loaded.</div>
													) : records.length === 0 ? (
														<div className="mt-1.5 text-2xs text-pi-text-muted">No records yet.</div>
													) : (
														<ul className="mt-1.5 space-y-1">
															{records.map((record) => (
																<li key={record.id} className="flex items-baseline gap-2 text-2xs">
																	<span className="shrink-0 font-mono text-3xs pi-tabular text-pi-text-faint">
																		{formatThingDate(record.createdAt)}
																	</span>
																	<span className="shrink-0 text-pi-text-secondary">{record.party}</span>
																	<span className="shrink-0 text-pi-text">{record.action}</span>
																	{record.detail !== "" && (
																		<span className="truncate text-pi-text-muted" title={record.detail}>
																			{record.detail}
																		</span>
																	)}
																</li>
															))}
														</ul>
													)}
													<div className="mt-2 flex items-center gap-1.5">
														<Input
															scale="sm"
															aria-label={`Record action for ${thing.name}`}
															placeholder="Action"
															value={recordAction}
															onChange={(event) => setRecordAction(event.target.value)}
															onKeyDown={(event) => {
																if (event.key === "Enter") void submitRecord(thing);
															}}
															className="min-w-0 flex-1"
														/>
														<Input
															scale="sm"
															aria-label={`Record detail for ${thing.name}`}
															placeholder="Detail (optional)"
															value={recordDetail}
															onChange={(event) => setRecordDetail(event.target.value)}
															onKeyDown={(event) => {
																if (event.key === "Enter") void submitRecord(thing);
															}}
															className="min-w-0 flex-1"
														/>
														<Button
															variant="secondary"
															size="xs"
															disabled={busy || recordAction.trim() === ""}
															onClick={() => void submitRecord(thing)}
														>
															Add
														</Button>
													</div>
												</div>
											)}
										</div>
									);
								})}
							</div>
						</div>
					))}
				</div>
			)}
		</div>
	);
}