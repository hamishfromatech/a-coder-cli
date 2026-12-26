import { useEffect, useMemo, useState } from "react";
import {
	AlertCircle,
	CheckCircle2,
	ChevronDown,
	ChevronRight,
	Copy,
	FolderOpen,
	Loader2,
	RotateCcw,
	Square,
	Terminal,
	X,
} from "lucide-react";
import { Button, IconButton } from "@a-coder/plugin-ui";
import { openPlatformPath as openPath } from "./shell.ts";
import type {
	SessionBackgroundProcessRecord,
	SessionSubAgentRecord,
	SessionSubAgentTimelineEvent,
	SessionWorkflowRunSummary,
} from "@earendil-works/a-coder-platform/v1/web";
import { hasRunningTasks, useTasksStore } from "./store.ts";

/** How often the panel re-reads its task snapshot: fast while something runs, slow while everything is settled. */
const RUNNING_POLL_MS = 2000;
const IDLE_POLL_MS = 8000;

/** Escalating duration: ms -> seconds -> 1m -> 1h -> 1d (whole units). */
function formatDuration(ms: number): string {
	const t = Math.max(0, Math.round(ms));
	if (t < 1000) return `${t}ms`;
	if (t < 60_000) return `${(t / 1000).toFixed(t < 10_000 ? 1 : 0)}s`;
	if (t < 3_600_000) return `${Math.floor(t / 60_000)}m`;
	if (t < 86_400_000) return `${Math.floor(t / 3_600_000)}h`;
	return `${Math.floor(t / 86_400_000)}d`;
}

function formatTokens(n: number | undefined): string {
	if (!n || n <= 0) return "";
	if (n < 1000) return `${n} tok`;
	if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k tok`;
	return `${(n / 1_000_000).toFixed(1)}M tok`;
}

function formatBytes(n: number): string {
	if (n < 1024) return `${n}B`;
	if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)}KB`;
	return `${(n / (1024 * 1024)).toFixed(1)}MB`;
}

function StatusIcon({ status }: { status: SessionSubAgentRecord["status"] }) {
	if (status === "running") return <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-pi-accent" />;
	if (status === "completed") return <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-pi-success" />;
	return <AlertCircle className="h-3.5 w-3.5 shrink-0 text-pi-error" />;
}

/** Workflow run agents carry ids like <workflow>-<ts13>-<step>-r0-3(-v2). */
const WORKFLOW_ID_RE = /^(.+)-\d{13}-[a-z0-9_-]+-r\d+-\d+(?:-v\d+)?$/;

/** Extract the workflow name from a workflow-run agent id, or undefined. */
function workflowNameFor(id: string): string | undefined {
	return WORKFLOW_ID_RE.exec(id)?.[1];
}

const STATUS_LABEL: Record<SessionSubAgentRecord["status"], string> = {
	running: "Running",
	completed: "Done",
	failed: "Failed",
	killed: "Stopped",
};

const WORKFLOW_RUN_GLYPHS: Record<SessionWorkflowRunSummary["status"], string> = {
	running: "▶",
	paused: "❙❙",
	completed: "●",
	failed: "✗",
	stopped: "■",
};

/** Whether a workflow run is still in flight: a paused run can be stopped and counts as active. */
function isActiveRun(run: SessionWorkflowRunSummary): boolean {
	return run.status === "running" || run.status === "paused";
}

function TimelineEntry({ event }: { event: SessionSubAgentTimelineEvent }) {
	switch (event.type) {
		case "tool_use_start":
			return <div className="font-mono text-3xs text-pi-text-muted">→ {event.toolName}</div>;
		case "tool_use_done":
			return (
				<div className={`font-mono text-3xs ${event.isError ? "text-pi-error" : "text-pi-text-muted"}`}>
					{event.isError ? "✗" : "✓"} {event.toolName}
					{event.resultPreview !== undefined && (
						<div className="truncate text-pi-text-faint">⎿ {event.resultPreview}</div>
					)}
				</div>
			);
		case "text": {
			const text = event.text.trim();
			if (!text) return null;
			return (
				<div className="max-h-20 overflow-auto whitespace-pre-wrap text-3xs leading-relaxed text-pi-text-secondary">
					{text}
				</div>
			);
		}
		case "turn_complete":
			return (
				<div className="text-3xs text-pi-text-faint">
					— turn {event.turnCount}
					{event.usage ? ` · ${event.usage.totalTokens.toLocaleString()} tok` : ""}
				</div>
			);
		case "completed":
			return (
				<div className="text-3xs text-pi-success">
					— completed after {event.turnCount} turns, {event.toolUseCount} tools
				</div>
			);
		case "aborted":
			return <div className="text-3xs text-pi-error">— aborted</div>;
	}
}

function RowAction({
	label,
	icon,
	onClick,
	disabled,
	tone = "ghost",
}: {
	label: string;
	icon: React.ComponentType<{ className?: string }>;
	onClick: () => void;
	disabled?: boolean;
	tone?: "ghost" | "ghost-danger";
}) {
	return (
		<Button size="xs" variant={tone} icon={icon} onClick={onClick} disabled={disabled}>
			{label}
		</Button>
	);
}

function SubagentRow({
	record,
	now,
	onKill,
	onRerun,
	onDismiss,
}: {
	record: SessionSubAgentRecord;
	now: number;
	onKill: (id: string) => Promise<void>;
	onRerun: (id: string) => Promise<string>;
	onDismiss: (id: string) => Promise<unknown>;
}) {
	const [open, setOpen] = useState(record.status === "running");
	const [busy, setBusy] = useState<string | undefined>();
	const [notice, setNotice] = useState<string | undefined>();
	const name = record.teammateName ? `${record.teammateName} · ${record.agentType}` : record.agentType;
	const workflow = workflowNameFor(record.id);
	const result = record.finalText?.trim();
	const logPath = record.outputFile;
	const worktreePath = record.worktreePath;
	const subtitle = [
		record.model,
		record.turnCount > 0 ? `${record.turnCount} turns` : "",
		record.toolUseCount > 0 ? `${record.toolUseCount} tools` : "",
		record.lastToolName ? `last ${record.lastToolName}` : "",
		formatTokens(record.totalTokens),
		formatDuration((record.status === "running" ? now : record.updatedAt) - record.startedAt),
	]
		.filter(Boolean)
		.join(" · ");

	const run = async (key: string, fn: () => Promise<unknown>, done?: string) => {
		setBusy(key);
		setNotice(undefined);
		try {
			await fn();
			if (done) setNotice(done);
		} catch (error) {
			setNotice(error instanceof Error ? error.message : String(error));
		} finally {
			setBusy(undefined);
		}
	};

	return (
		<div className="border-t border-pi-border first:border-t-0">
			<button
				type="button"
				onClick={() => setOpen((v) => !v)}
				className="group flex w-full items-start gap-2.5 py-2.5 text-left"
			>
				<StatusIcon status={record.status} />
				<div className="min-w-0 flex-1">
					<div className="flex items-center gap-2">
						<span className="truncate text-xs font-medium text-pi-text">{name}</span>
						{workflow ? (
							<span className="shrink-0 rounded bg-pi-accent/10 px-1.5 py-0.5 font-mono text-3xs text-pi-accent">
								{workflow}
							</span>
						) : null}
						<span className="text-3xs text-pi-text-faint">{STATUS_LABEL[record.status]}</span>
					</div>
					{record.goal ? <p className="mt-1 truncate text-2xs text-pi-text-secondary">{record.goal}</p> : null}
					{record.status === "completed" && result ? (
						<p className="mt-1 truncate text-2xs text-pi-text-secondary">{result.split("\n")[0]}</p>
					) : null}
					{subtitle ? <p className="mt-1 font-mono text-3xs text-pi-text-muted">{subtitle}</p> : null}
					{record.status === "failed" && record.error ? (
						<p className="mt-1.5 rounded bg-pi-error/10 px-2 py-1 text-2xs text-pi-error">{record.error}</p>
					) : null}
				</div>
				{open ? (
					<ChevronDown className="h-3.5 w-3.5 shrink-0 text-pi-text-faint" />
				) : (
					<ChevronRight className="h-3.5 w-3.5 shrink-0 text-pi-text-faint" />
				)}
			</button>
			{open ? (
				<div className="flex flex-col gap-2 border-t border-pi-border px-3 py-2">
					{record.status !== "running" ? (
						<div className="rounded bg-pi-surface px-2 py-1.5">
							<div className="text-3xs font-medium tracking-wider text-pi-text-faint uppercase">
								{record.status === "completed" ? "Result" : record.status === "failed" ? "Failure" : "Stopped"}
							</div>
							{record.error ? (
								<p className="mt-1 whitespace-pre-wrap text-2xs text-pi-error">{record.error}</p>
							) : null}
							{result ? (
								<pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono text-3xs leading-relaxed text-pi-text-secondary">
									{result}
								</pre>
							) : record.status === "completed" ? (
								<p className="mt-1 text-3xs text-pi-text-faint">(no final text recorded)</p>
							) : null}
						</div>
					) : null}

					<div className="flex flex-wrap items-center gap-1">
						{record.status === "running" ? (
							<RowAction
								label="Stop"
								icon={Square}
								tone="ghost-danger"
								disabled={busy !== undefined}
								onClick={() => void run("stop", () => onKill(record.id), "Stop requested.")}
							/>
						) : (
							<>
								<RowAction
									label="Rerun"
									icon={RotateCcw}
									disabled={busy !== undefined || !record.prompt}
									onClick={() =>
										void run("rerun", async () => {
											const id = await onRerun(record.id);
											setNotice(`Rerunning as ${id}`);
										})
									}
								/>
								<RowAction
									label="Dismiss"
									icon={X}
									disabled={busy !== undefined}
									onClick={() => void run("dismiss", () => onDismiss(record.id), "Dismissed.")}
								/>
							</>
						)}
						{logPath ? (
							<RowAction
								label="Open log"
								icon={FolderOpen}
								disabled={busy !== undefined}
								onClick={() => void run("log", () => openPath(logPath), "Opened the log.")}
							/>
						) : null}
						{worktreePath ? (
							<RowAction
								label="Open worktree"
								icon={FolderOpen}
								disabled={busy !== undefined}
								onClick={() => void run("worktree", () => openPath(worktreePath), "Opened the worktree.")}
							/>
						) : null}
						{result || record.error ? (
							<RowAction
								label="Copy result"
								icon={Copy}
								disabled={busy !== undefined}
								onClick={() =>
									void run(
										"copy",
										() => navigator.clipboard.writeText(result ?? record.error ?? ""),
										"Copied the result.",
									)
								}
							/>
						) : null}
					</div>
					{notice ? <div className="text-3xs text-pi-text-faint">{notice}</div> : null}

					{record.timeline && record.timeline.length > 0 ? (
						<>
							<div className="text-3xs font-medium tracking-wider text-pi-text-faint uppercase">Activity</div>
							{record.timeline.slice(-12).map((event, i) => (
								<TimelineEntry event={event} key={i} />
							))}
						</>
					) : (
						<div className="text-3xs text-pi-text-faint">(no activity yet)</div>
					)}
					{logPath ? (
						<div className="truncate font-mono text-3xs text-pi-text-faint">log: {logPath}</div>
					) : null}
					{worktreePath ? (
						<div className="truncate font-mono text-3xs text-pi-text-faint">worktree: {worktreePath}</div>
					) : null}
				</div>
			) : null}
		</div>
	);
}

function WorkflowRunRow({
	run,
	onStop,
}: {
	run: SessionWorkflowRunSummary;
	onStop: (id: string) => Promise<boolean>;
}) {
	const [open, setOpen] = useState(isActiveRun(run));
	const [stopping, setStopping] = useState(false);
	const [notice, setNotice] = useState<string | undefined>();
	const failedSteps = Object.values(run.steps).filter((s) => s.error !== undefined);
	const stepCount = Object.keys(run.steps).length;

	const stopRun = async (): Promise<void> => {
		setStopping(true);
		setNotice(undefined);
		try {
			const stopped = await onStop(run.id);
			if (!stopped) setNotice("This run has already settled.");
		} catch (error) {
			setNotice(error instanceof Error ? error.message : String(error));
		} finally {
			setStopping(false);
		}
	};

	return (
		<div className="border-t border-pi-border first:border-t-0">
			<button type="button" onClick={() => setOpen((v) => !v)} className="group flex w-full items-start gap-2.5 py-2.5 text-left">
				<span className="mt-0.5 shrink-0 font-mono text-3xs text-pi-text-muted">{WORKFLOW_RUN_GLYPHS[run.status]}</span>
				<div className="min-w-0 flex-1">
					<div className="flex items-center gap-2">
						<span className="truncate font-mono text-xs font-medium text-pi-text">{run.workflowName}</span>
						<span className="text-3xs text-pi-text-faint">{run.status}</span>
					</div>
					<p className="mt-1 font-mono text-3xs text-pi-text-muted">
						{run.agentCount} agent(s)
						{stepCount > 0 ? ` · ${stepCount} step(s)` : ""}
						{run.error ? " · errored" : ""}
					</p>
					{run.error ? (
						<p className="mt-1.5 rounded bg-pi-error/10 px-2 py-1 text-2xs text-pi-error">{run.error}</p>
					) : null}
				</div>
				<div className="flex shrink-0 items-center gap-1">
					{isActiveRun(run) ? (
						<IconButton
							variant="ghost"
							size="sm"
							icon={Square}
							onClick={(e) => {
								e.stopPropagation();
								void stopRun();
							}}
							aria-label={stopping ? "Stopping…" : "Stop workflow run"}
							disabled={stopping}
						/>
					) : null}
					{open ? (
						<ChevronDown className="h-3.5 w-3.5 shrink-0 text-pi-text-faint" />
					) : (
						<ChevronRight className="h-3.5 w-3.5 shrink-0 text-pi-text-faint" />
					)}
				</div>
			</button>
			{open ? (
				<div className="flex flex-col gap-1 border-t border-pi-border px-3 py-2">
					{stepCount > 0 ? (
						<>
							<div className="text-3xs font-medium tracking-wider text-pi-text-faint uppercase">Steps</div>
							{Object.values(run.steps).map((step) => (
								<div key={step.stepId} className="font-mono text-3xs text-pi-text-secondary">
									{failedSteps.some((f) => f.stepId === step.stepId) ? "✗" : "●"} {step.stepId}
									<span className="text-pi-text-faint"> · {step.rounds} round(s)</span>
									{step.error ? <span className="text-pi-error"> — {step.error}</span> : null}
								</div>
							))}
						</>
					) : (
						<div className="text-3xs text-pi-text-faint">(no steps executed yet)</div>
					)}
					{run.status === "failed" || run.status === "stopped" ? (
						<div className="mt-1 truncate font-mono text-3xs text-pi-text-faint">
							{`resume: run_workflow { workflow: "${run.workflowName}", resume: "${run.id}" }`}
						</div>
					) : null}
					{notice ? <div className="text-3xs text-pi-text-faint">{notice}</div> : null}
				</div>
			) : null}
		</div>
	);
}

function BgProcessRow({ record, now }: { record: SessionBackgroundProcessRecord; now: number }) {
	const [open, setOpen] = useState(record.status === "running");
	const elapsed = (record.endedAt ?? now) - record.startedAt;
	const subtitle = [
		record.pid ? `pid ${record.pid}` : "",
		`${record.totalLines} lines`,
		record.totalBytes > 0 ? formatBytes(record.totalBytes) : "",
		formatDuration(elapsed),
		record.exitCode !== undefined ? `exit ${record.exitCode}` : "",
	]
		.filter(Boolean)
		.join(" · ");
	const tail = record.output.split("\n").filter((l) => l.length > 0).slice(-15);
	return (
		<div className="border-t border-pi-border first:border-t-0">
			<button
				type="button"
				onClick={() => setOpen((v) => !v)}
				className="group flex w-full items-start gap-2.5 py-2.5 text-left"
			>
				<StatusIcon
					status={
						record.status === "done"
							? "completed"
							: record.status === "error" || record.status === "killed"
								? "failed"
								: "running"
					}
				/>
				<div className="min-w-0 flex-1">
					<div className="flex items-center gap-2">
						<Terminal className="h-3.5 w-3.5 shrink-0 text-pi-text-faint" />
						<span className="truncate font-mono text-xs text-pi-text">$ {record.command}</span>
					</div>
					{subtitle ? <p className="mt-1 font-mono text-3xs text-pi-text-muted">{subtitle}</p> : null}
				</div>
				{open ? (
					<ChevronDown className="h-3.5 w-3.5 shrink-0 text-pi-text-faint" />
				) : (
					<ChevronRight className="h-3.5 w-3.5 shrink-0 text-pi-text-faint" />
				)}
			</button>
			{open ? (
				<div className="flex flex-col gap-1 border-t border-pi-border px-3 py-2">
					{record.fullOutputPath ? (
						<div className="truncate font-mono text-3xs text-pi-text-faint">log: {record.fullOutputPath}</div>
					) : null}
					{tail.length > 0 ? (
						<>
							<div className="text-3xs font-medium tracking-wider text-pi-text-faint uppercase">Output</div>
							{tail.map((line, i) => (
								<div key={i} className="truncate font-mono text-3xs text-pi-text-secondary">
									{line}
								</div>
							))}
						</>
					) : (
						<div className="text-3xs text-pi-text-faint">(no output yet)</div>
					)}
				</div>
			) : null}
		</div>
	);
}

interface Props {
	/** The project the panel sits in: its path names the session whose tasks are shown (null when no project is open). */
	projectPath: string | null;
}

/** Running tasks — the project session's sub-agents, background processes and workflow runs, read from the platform
 *  route that resolves the project to its session and driven by the session's own task actions. */
export function TasksPanel({ projectPath }: Props) {
	const subAgents = useTasksStore((s) => s.subAgents);
	const backgroundProcesses = useTasksStore((s) => s.backgroundProcesses);
	const workflowRuns = useTasksStore((s) => s.workflowRuns);
	const error = useTasksStore((s) => s.error);
	const refresh = useTasksStore((s) => s.refresh);
	const killSubagent = useTasksStore((s) => s.killSubagent);
	const rerunSubagent = useTasksStore((s) => s.rerunSubagent);
	const removeSubagent = useTasksStore((s) => s.removeSubagent);
	const stopWorkflowRun = useTasksStore((s) => s.stopWorkflowRun);
	const running = hasRunningTasks({ subAgents, backgroundProcesses, workflowRuns });
	// Tick elapsed times every second while any sub-agent, process or run is running.
	const [now, setNow] = useState(() => Date.now());
	const [filter, setFilter] = useState<"active" | "all">("all");
	const [clearing, setClearing] = useState(false);
	useEffect(() => {
		if (!running) return;
		const id = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(id);
	}, [running]);
	// Read the project's snapshot now and follow it while the panel is open.
	useEffect(() => {
		void refresh(projectPath);
		const period = running ? RUNNING_POLL_MS : IDLE_POLL_MS;
		const id = window.setInterval(() => void refresh(projectPath), period);
		return () => window.clearInterval(id);
	}, [refresh, projectPath, running]);

	const sortedAgents = useMemo(
		() =>
			[...subAgents].sort(
				(a, b) =>
					Number(b.status === "running") - Number(a.status === "running") ||
					b.startedAt - a.startedAt,
			),
		[subAgents],
	);
	const sortedProcesses = useMemo(
		() =>
			[...backgroundProcesses].sort(
				(a, b) =>
					Number(b.status === "running") - Number(a.status === "running") ||
					b.startedAt - a.startedAt,
			),
		[backgroundProcesses],
	);
	const sortedRuns = useMemo(
		() =>
			[...workflowRuns].sort(
				(a, b) => Number(isActiveRun(b)) - Number(isActiveRun(a)) || b.startedAt - a.startedAt,
			),
		[workflowRuns],
	);
	const active =
		sortedAgents.filter((a) => a.status === "running").length +
		sortedProcesses.filter((p) => p.status === "running").length +
		sortedRuns.filter(isActiveRun).length;
	const total = sortedAgents.length + sortedProcesses.length + sortedRuns.length;
	const finishedAgents = sortedAgents.filter((agent) => agent.status !== "running");
	const visibleAgents = filter === "active" ? sortedAgents.filter((agent) => agent.status === "running") : sortedAgents;
	const visibleProcesses =
		filter === "active"
			? sortedProcesses.filter((process) => process.status === "running")
			: sortedProcesses;
	const visibleRuns = filter === "active" ? sortedRuns.filter(isActiveRun) : sortedRuns;
	const visibleTotal = visibleAgents.length + visibleProcesses.length + visibleRuns.length;
	const dismissAgent = async (id: string): Promise<void> => {
		try {
			await removeSubagent(id);
		} catch {
			// The project may have no live session (or an older engine may not dismiss records); leave it in place.
		}
	};
	const clearFinished = async (): Promise<void> => {
		setClearing(true);
		try {
			await Promise.all(finishedAgents.map((agent) => dismissAgent(agent.id)));
		} finally {
			setClearing(false);
		}
	};

	return (
		<div className="flex h-full min-h-0 flex-col">
				<div className="flex shrink-0 items-start justify-between gap-3 border-b border-pi-border bg-pi-surface px-4 pb-3 pt-4">
					<div>
						<div className="font-sans text-2xs font-semibold uppercase tracking-[0.12em] text-pi-text-faint">
							Tasks
						</div>
						<h2 className="mt-1.5 font-serif text-[22px] font-semibold leading-tight tracking-tight text-pi-text">
							Running tasks
						</h2>
						<div className="mt-1.5 flex items-center gap-2 font-mono text-3xs text-pi-text-muted">
							<span>{total} total</span>
							<span className="h-2.5 w-px bg-pi-border" />
							<span className={active > 0 ? "text-pi-accent" : undefined}>
								{active} active
							</span>
						</div>
					</div>
				</div>

				{error ? (
					<div className="mx-3 mt-2 rounded-md bg-pi-error-soft px-2.5 py-1.5 text-2xs text-pi-error">
						{error}
					</div>
				) : null}

				<div className="flex shrink-0 items-center gap-4 border-b border-pi-border px-4 pb-2">
					<button
						type="button"
						aria-pressed={filter === "active"}
						className={`-mb-px pb-1 font-sans text-2xs font-semibold tracking-tight transition-colors ${
							filter === "active"
								? "border-b border-pi-accent text-pi-text"
								: "border-b border-transparent text-pi-text-faint hover:text-pi-text-muted"
						}`}
						onClick={() => setFilter("active")}
					>
						Active {active}
					</button>
					<button
						type="button"
						aria-pressed={filter === "all"}
						className={`-mb-px pb-1 font-sans text-2xs font-semibold tracking-tight transition-colors ${
							filter === "all"
								? "border-b border-pi-accent text-pi-text"
								: "border-b border-transparent text-pi-text-faint hover:text-pi-text-muted"
						}`}
						onClick={() => setFilter("all")}
					>
						All {total}
					</button>
					{finishedAgents.length > 0 && (
						<Button
							variant="ghost"
							size="xs"
							className="ml-auto"
							disabled={clearing}
							loading={clearing}
							onClick={() => void clearFinished()}
						>
							Clear finished
						</Button>
					)}
				</div>

				<div className="min-h-0 flex-1 overflow-auto">
					{visibleTotal === 0 ? (
						<div className="py-10 text-center">
							<p className="text-[13px] font-medium text-pi-text-secondary">{filter === "active" ? "No active tasks" : "No tasks"}</p>
							<p className="mt-2 text-2xs leading-relaxed text-pi-text-muted">
								{projectPath === null
									? "Open a project to see the background processes, sub-agents and workflow runs its session owns."
									: filter === "active"
										? "Finished tasks are hidden. Switch to All to inspect earlier runs."
										: "Background bash processes, delegated sub-agents, and workflow runs show up here while they run. Ask the assistant to delegate a task, background a command, or run a workflow."}
							</p>
						</div>
					) : (
						<div className="flex flex-col">
							{visibleRuns.map((run) => (
								<WorkflowRunRow key={run.id} run={run} onStop={stopWorkflowRun} />
							))}
							{visibleRuns.length > 0 && visibleAgents.length + visibleProcesses.length > 0 ? (
								<div className="my-1 border-t border-pi-border" />
							) : null}
							{visibleAgents.map((agent) => (
								<SubagentRow
									key={agent.id}
									record={agent}
									now={now}
									onKill={killSubagent}
									onRerun={rerunSubagent}
									onDismiss={dismissAgent}
								/>
							))}
							{visibleAgents.length > 0 && visibleProcesses.length > 0 ? (
								<div className="my-1 border-t border-pi-border" />
							) : null}
							{visibleProcesses.map((proc) => (
								<BgProcessRow key={proc.id} record={proc} now={now} />
							))}
						</div>
					)}
				</div>
		</div>
	);
}