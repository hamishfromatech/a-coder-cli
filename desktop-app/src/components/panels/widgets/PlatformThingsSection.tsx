/**
 * Settings → Platform server → Things: read-only runtime view of the platform's
 * things (cron jobs, office coworkers, huddles, errands, config things) grouped
 * by kind. It reads `GET /api/things/kinds` and `GET /api/things/workspaces/:id/things`
 * for the workspaces the parent already loaded, so imported legacy data is
 * visible without an extra connection setup.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertCircle, Boxes, Loader2, RefreshCw } from "lucide-react";
import {
	platformThingKinds,
	platformWorkspaceThings,
	type PlatformThing,
	type PlatformThingKind,
	type PlatformWorkspace,
} from "../../../lib/platform-server";
import { Badge } from "../../ui/Badge";
import { Button } from "../../ui/Button";

interface LoadedThing {
	readonly thing: PlatformThing;
	readonly workspaceName: string;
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
	if (parts.length === 0) {
		return Object.entries(record)
			.filter(
				([, value]) => typeof value === "string" || typeof value === "number" || typeof value === "boolean",
			)
			.slice(0, 3)
			.map(([key, value]) => `${key}: ${String(value)}`)
			.join(" · ");
	}
	return parts.join(" · ");
}

export function PlatformThingsSection({ workspaces }: { readonly workspaces: readonly PlatformWorkspace[] }) {
	const [kinds, setKinds] = useState<readonly PlatformThingKind[]>([]);
	const [things, setThings] = useState<readonly LoadedThing[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [kindFilter, setKindFilter] = useState("all");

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

	return (
		<div className="overflow-hidden rounded-lg border border-pi-border bg-pi-surface-raised">
			<div className="flex items-center justify-between gap-3 border-b border-pi-border px-3.5 py-2">
				<div className="flex min-w-0 items-center gap-2">
					<Boxes className="h-3.5 w-3.5 shrink-0 text-pi-text-muted" />
					<span className="text-2xs font-medium text-pi-text">Things</span>
					<span className="font-mono text-2xs pi-tabular text-pi-text-faint">{things.length}</span>
				</div>
				<div className="flex items-center gap-2">
					{kinds.length > 0 && things.length > 0 && (
						<select
							aria-label="Filter things by kind"
							value={kindFilter}
							onChange={(event) => setKindFilter(event.target.value)}
							className="cursor-pointer rounded-md border border-pi-border bg-pi-surface px-1.5 py-0.5 text-2xs text-pi-text"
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
						icon={loading ? Loader2 : RefreshCw}
						disabled={loading}
						onClick={() => void load()}
					>
						{loading ? "Loading…" : "Refresh"}
					</Button>
				</div>
			</div>
			{error !== null && (
				<div className="flex items-start gap-2 border-b border-pi-border px-3.5 py-2.5 text-2xs text-pi-text-muted">
					<AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pi-warning" />
					<span className="break-words">{error}</span>
				</div>
			)}
			{loading && things.length === 0 ? (
				<div className="px-3.5 py-3 text-2xs text-pi-text-muted">Loading things…</div>
			) : things.length === 0 ? (
				<div className="px-3.5 py-3 text-2xs text-pi-text-muted">
					No things yet. Run the legacy import or create things through the platform API.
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
									return (
										<div
											key={thing.id}
											className="flex items-start justify-between gap-3 px-3.5 py-2.5"
										>
											<div className="min-w-0">
												<div className="truncate text-2xs font-medium text-pi-text">
													{thing.name}
												</div>
												{summary !== "" && (
													<div
														className="truncate text-2xs text-pi-text-muted"
														title={summary}
													>
														{summary}
													</div>
												)}
												<div className="truncate font-mono text-3xs text-pi-text-faint">
													{workspaceName} · {new Date(thing.createdAt).toLocaleString()}
												</div>
											</div>
											<Badge variant="outline" size="sm">
												{titleFor(thing.kind)}
											</Badge>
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
