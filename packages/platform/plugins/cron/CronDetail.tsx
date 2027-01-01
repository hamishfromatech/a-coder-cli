/**
 * Routine detail — a focused view over one scheduled task: configuration,
 * run history, a combined activity timeline, and restorable revision history.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
	Bot,
	CalendarClock,
	Check,
	History,
	Loader2,
	Pause,
	Pencil,
	Play,
	RotateCcw,
	X,
} from "lucide-react";
import { type CronJob, type CronJobRevision, type CronRun } from "@a-coder/plugin-ui";
import { Button } from "@a-coder/plugin-ui";
import {
	cronRestoreRevision,
	cronRevisions,
	cronRunNow,
	cronRuns,
	cronUpdate,
	useCronStore,
} from "./store.ts";
import { CronRunDialog } from "./CronRunDialog.tsx";
import { CronRunDetails, CronRunRow, groupRunsByDay } from "./CronRunRow.tsx";

type DetailTab = "overview" | "runs" | "activity" | "history";

function scheduleLabel(schedule: CronJob["schedule"]): string {
	if (schedule.kind === "every") {
		const minutes = Math.max(5, Math.floor(schedule.minutes));
		if (minutes % (60 * 24) === 0) return `every ${minutes / (60 * 24)}d`;
		if (minutes % 60 === 0) return `every ${minutes / 60}h`;
		return `every ${minutes}m`;
	}
	if (schedule.kind === "daily") return `daily ${schedule.time}`;
	if (schedule.kind === "weekly") {
		const names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
		return `weekly ${schedule.days.map((day) => names[day] ?? String(day)).join(", ")} ${schedule.time}`;
	}
	if (schedule.kind === "event") return schedule.trigger === "turn_end" ? "on turn end" : "on commit";
	return "once";
}

function relativeTime(ms: number | undefined): string {
	if (!ms) return "";
	const delta = Date.now() - ms;
	if (delta < 60_000) return "just now";
	if (delta < 3_600_000) return `${Math.floor(delta / 60_000)}m ago`;
	if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)}h ago`;
	return `${Math.floor(delta / 86_400_000)}d ago`;
}

function duration(run: CronRun): string {
	if (!run.finishedAt) return "running";
	const ms = run.finishedAt - run.startedAt;
	if (ms < 1000) return `${ms}ms`;
	if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
	return `${Math.floor(ms / 60_000)}m ${Math.floor((ms % 60_000) / 1000)}s`;
}

function triageLabel(triage: CronRun["triage"]): string | undefined {
	if (!triage) return undefined;
	if (triage.outcome === "unavailable") return "triage unavailable";
	if (triage.recommendedAction === "notify") return "needs attention";
	if (triage.recommendedAction === "quiet") return "quiet";
	return `${triage.recommendedAction} suggested`;
}

export function CronDetail({
	job: initialJob,
	onClose,
	onEdit,
}: {
	job: CronJob;
	onClose: () => void;
	onEdit: (job: CronJob) => void;
}) {
	const [tab, setTab] = useState<DetailTab>("overview");
	const [job, setJob] = useState(initialJob);
	const [runs, setRuns] = useState<CronRun[]>([]);
	const [revisions, setRevisions] = useState<CronJobRevision[]>([]);
	const [loading, setLoading] = useState(true);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [runDialog, setRunDialog] = useState(false);
	const refreshStore = useCronStore((state) => state.refresh);
	const liveRuns = useCronStore((state) => state.runs);
	const liveJob = useCronStore((state) => state.jobs.find((entry) => entry.id === initialJob.id));
	const [confirmRestore, setConfirmRestore] = useState<CronJobRevision | null>(null);

	const load = useCallback(async (silent = false) => {
		if (!silent) setLoading(true);
		setError(null);
		try {
			const [runResult, revisionResult] = await Promise.all([cronRuns(job.id), cronRevisions(job.id)]);
			setRuns(runResult.runs);
			setRevisions(revisionResult.revisions);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		} finally {
			if (!silent) setLoading(false);
		}
	}, [job.id]);

	useEffect(() => {
		void load();
	}, [load]);

	// A run started/finished while this pane is open: refresh the authoritative
	// list when the job's last-run marker moves (cron_update).
	useEffect(() => {
		if (liveJob?.lastRunAt) void load(true);
	}, [liveJob?.lastRunAt, load]);

	// Overlay live run events so a running row appears before the refetch.
	const mergedRuns = useMemo(() => {
		const byId = new Map(runs.map((run) => [run.id, run]));
		for (const run of liveRuns) {
			if (run.jobId === job.id) byId.set(run.id, run);
		}
		return [...byId.values()].sort((a, b) => b.startedAt - a.startedAt);
	}, [runs, liveRuns, job.id]);

	const runNow = async () => {
		if ((job.variables ?? []).length > 0) {
			setRunDialog(true);
			return;
		}
		setBusy(true);
		setError(null);
		try {
			await cronRunNow(job.id);
			await refreshStore();
			await load();
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		} finally {
			setBusy(false);
		}
	};

	const toggleEnabled = async () => {
		setBusy(true);
		setError(null);
		try {
			const result = await cronUpdate(job.id, { enabled: !job.enabled });
			setJob(result.job);
			await refreshStore();
			await load();
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		} finally {
			setBusy(false);
		}
	};

	const restore = async (revision: CronJobRevision) => {
		setConfirmRestore(null);
		setBusy(true);
		setError(null);
		try {
			const result = await cronRestoreRevision(job.id, revision.id);
			setJob(result.job);
			await refreshStore();
			await load();
			setTab("overview");
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		} finally {
			setBusy(false);
		}
	};

	const activity = useMemo(() => {
		const items = [
			...revisions.map((revision) => ({
				id: `revision:${revision.id}`,
				at: revision.createdAt,
				title: `Configuration v${revision.revision} ${revision.reason}`,
				detail: `${revision.config.name} · ${scheduleLabel(revision.config.schedule)}`,
				kind: "revision" as const,
			})),
			...runs.map((run) => ({
				id: `run:${run.id}`,
				at: run.finishedAt ?? run.startedAt,
				title: `Run ${run.status}`,
				detail: `${run.trigger} · ${run.delivery} · ${duration(run)}${run.triage ? ` · ${triageLabel(run.triage)}` : ""}`,
				kind: "run" as const,
			})),
		];
		return items.sort((a, b) => b.at - a.at);
	}, [revisions, runs]);

	return (
		<div className="flex h-full min-h-0 flex-col">
					<header className="flex shrink-0 items-start justify-between gap-3 border-b border-pi-border px-4 pb-3 pt-4">
						<div className="min-w-0">
							<div className="pi-eyebrow text-pi-text-faint">
								Routine{job.revision !== undefined ? ` · v${job.revision}` : ""}
								{!job.enabled ? " · paused" : ""}
							</div>
							<h2 className="mt-1 truncate font-serif text-[24px] leading-tight tracking-tight text-pi-text">
								{job.name}
							</h2>
							<div className="mt-1.5 text-2xs text-pi-text-muted">
								{scheduleLabel(job.schedule)} · {job.enabled ? `next ${job.nextRunAt ? new Date(job.nextRunAt).toLocaleString() : "awaiting event"}` : "paused"}
							</div>
						</div>
						<div className="flex shrink-0 items-center gap-1">
							<Button variant="ghost" size="icon-sm" icon={Pencil} aria-label="Edit routine" onClick={() => onEdit(job)} />
							<Button
								variant="ghost"
								size="icon-sm"
								icon={job.enabled ? Pause : Play}
								aria-label={job.enabled ? "Pause routine" : "Resume routine"}
								disabled={busy}
								onClick={() => void toggleEnabled()}
							/>
							<Button variant="primary" size="sm" icon={Bot} loading={busy} onClick={() => void runNow()}>
								Run now
							</Button>
							<Button variant="ghost" size="icon-sm" icon={X} aria-label="Back to routines" onClick={onClose} />
						</div>
					</header>

					<div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-pi-border px-2 py-1.5 [scrollbar-width:none]">
						{(["overview", "runs", "activity", "history"] as const).map((value) => (
							<Button
								key={value}
								variant={tab === value ? "secondary" : "ghost"}
								size="sm"
								onClick={() => setTab(value)}
							>
								{value === "overview" ? "Overview" : value === "runs" ? `Runs${runs.length ? ` ${runs.length}` : ""}` : value === "activity" ? "Activity" : `History${revisions.length ? ` ${revisions.length}` : ""}`}
							</Button>
						))}
						{loading && <Loader2 className="ml-auto h-3.5 w-3.5 animate-spin text-pi-text-faint" />}
					</div>

					<div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
						{error && <div className="mb-2 rounded-md bg-pi-error/10 px-2.5 py-2 text-2xs text-pi-error">{error}</div>}
						{confirmRestore && (
							<div className="mb-3 flex flex-wrap items-center gap-2 rounded-pi-lg bg-pi-surface-raised px-3 py-2 text-2xs">
								<span className="min-w-0 flex-1 leading-relaxed text-pi-text-muted">
									Restore “{job.name}” to v{confirmRestore.revision}? This replaces the current
									configuration; run history is kept.
								</span>
								<Button variant="ghost" size="xs" onClick={() => setConfirmRestore(null)}>
									Cancel
								</Button>
								<Button
									variant="primary"
									size="xs"
									loading={busy}
									onClick={() => void restore(confirmRestore)}
								>
									Confirm restore
								</Button>
							</div>
						)}

						{tab === "overview" && (
							<div className="space-y-3">
								<div className="grid gap-2 sm:grid-cols-2">
									<Property label="Schedule" value={scheduleLabel(job.schedule)} />
									<Property label="Project" value={job.cwd} mono />
									<Property label="Overlap" value={job.concurrencyPolicy ?? "coalesce_if_active"} />
									<Property label="Missed windows" value={job.catchUpPolicy ?? "run_once"} />
									<Property label="Execution" value={job.isolated === false ? "Live session" : "Isolated subagent"} />
									<Property
										label="Runs in"
										value={job.sessionId === undefined ? "A session of its own" : `Session ${job.sessionId}`}
									/>
									<Property label="Last run" value={job.lastRunAt ? `${relativeTime(job.lastRunAt)}${job.lastStatus ? ` · ${job.lastStatus}` : ""}` : "never"} />
									<Property label="Last triage" value={triageLabel(job.lastTriage) ?? "none"} />
								<Property label="Last model" value={runs[0]?.model ? `${runs[0].model}${runs[0].modelSource ? ` (${runs[0].modelSource})` : ""}` : "not recorded"} />
								</div>
								{(job.variables ?? []).length > 0 && (
									<div>
										<div className="mb-1 text-2xs font-medium uppercase tracking-wide text-pi-text-faint">Inputs</div>
										<div className="flex flex-wrap gap-1.5">
											{(job.variables ?? []).map((variable) => (
												<span key={variable.name} className="rounded-full bg-pi-surface-raised px-2 py-0.5 font-mono text-2xs text-pi-text-muted">
													{variable.name}={variable.value || "—"}
												</span>
											))}
										</div>
									</div>
								)}
								<div>
									<div className="mb-1 text-2xs font-medium uppercase tracking-wide text-pi-text-faint">Task</div>
									<pre className="whitespace-pre-wrap rounded-md bg-pi-surface-raised px-2.5 py-2 text-2xs leading-relaxed text-pi-text">{job.prompt}</pre>
								</div>
								{job.lastTriage?.outcome === "unavailable" && job.lastTriage.error && (
									<div className="text-2xs text-pi-text-faint">Triage: {job.lastTriage.error}</div>
								)}
							</div>
						)}

						{tab === "runs" && <RunList runs={mergedRuns} loading={loading} />}
						{tab === "activity" && (
							<div className="space-y-1">
								{activity.length === 0 ? (
									<div className="py-6 text-center text-2xs text-pi-text-faint">No activity yet.</div>
								) : (
									activity.map((item) => (
										<div key={item.id} className="flex items-start gap-2 rounded-md px-1.5 py-1.5 hover:bg-pi-surface-raised">
											{item.kind === "revision" ? (
												<History className="mt-0.5 h-3 w-3 shrink-0 text-pi-text-faint" />
											) : (
												<CalendarClock className="mt-0.5 h-3 w-3 shrink-0 text-pi-text-faint" />
											)}
											<div className="min-w-0 flex-1">
												<div className="text-xs text-pi-text">{item.title}</div>
												<div className="truncate text-2xs text-pi-text-muted">{item.detail}</div>
											</div>
											<span className="shrink-0 text-2xs text-pi-text-faint">{relativeTime(item.at)}</span>
										</div>
									))
								)}
							</div>
						)}
						{tab === "history" && (
							<div className="space-y-1">
								{revisions.length === 0 ? (
									<div className="py-6 text-center text-2xs text-pi-text-faint">No saved revisions yet.</div>
								) : (
									revisions.map((revision) => (
										<div key={revision.id} className="flex items-start gap-2 rounded-md px-1.5 py-1.5 hover:bg-pi-surface-raised">
											<div className="min-w-0 flex-1">
												<div className="flex items-center gap-1.5 text-xs text-pi-text">
													v{revision.revision}
													<span className="text-2xs text-pi-text-faint">{revision.reason}</span>
													{revision.revision === job.revision && <Check className="h-3 w-3 text-pi-success" />}
												</div>
												<div className="truncate text-2xs text-pi-text-muted">
													{revision.config.name} · {scheduleLabel(revision.config.schedule)}
												</div>
												<div className="text-2xs text-pi-text-faint">{new Date(revision.createdAt).toLocaleString()}</div>
											</div>
											<Button
												variant="ghost"
												size="sm"
												icon={RotateCcw}
												disabled={busy || revision.revision === job.revision}
												onClick={() => setConfirmRestore(revision)}
											>
												Restore
											</Button>
										</div>
									))
								)}
							</div>
						)}
						{runDialog && (
							<div className="mt-3">
								<CronRunDialog
									job={job}
									onClose={() => setRunDialog(false)}
									onRan={() => {
										void refreshStore();
										void load();
									}}
								/>
							</div>
						)}
					</div>
		</div>
	);
}

function Property({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
	return (
		<div className="min-w-0 border-t border-pi-border pt-2">
			<div className="font-mono text-4xs uppercase tracking-[0.16em] text-pi-text-faint">
				{label}
			</div>
			<div
				className={`mt-1 truncate text-xs text-pi-text ${mono ? "font-mono" : ""}`}
				title={value}
			>
				{value}
			</div>
		</div>
	);
}

function RunList({ runs, loading }: { runs: CronRun[]; loading: boolean }) {
	const [selected, setSelected] = useState<CronRun | null>(null);
	if (loading) return <div className="py-6 text-center text-2xs text-pi-text-faint">Loading runs…</div>;
	if (runs.length === 0) return <div className="py-6 text-center text-2xs text-pi-text-faint">No runs yet.</div>;
	return (
		<div className="space-y-1">
			{groupRunsByDay(runs).map((group) => (
				<div key={group.label}>
					<div className="flex items-center gap-2 px-1.5 pb-1 pt-2">
						<span className="font-mono text-3xs font-semibold uppercase tracking-wider text-pi-text-faint">
							{group.label}
						</span>
						<span className="h-px flex-1 bg-pi-border" />
					</div>
					{group.runs.map((run) => (
						<CronRunRow key={run.id} run={run} onOpen={() => setSelected(run)} />
					))}
				</div>
			))}
			{selected && <CronRunDetails run={selected} onClose={() => setSelected(null)} />}
		</div>
	);
}
