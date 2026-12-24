/**
 * Durable projects — the desktop attach/inbox surface for long-running project
 * runs. Lists projects with plan progress and usage, surfaces parked approvals
 * and questions (answered here), starts new projects from a goal/plan, and
 * attaches to a project to read its durable transcript and drive its run.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import {
	Check,
	CheckCircle2,
	ChevronLeft,
	CircleHelp,
	ListChecks,
	Loader2,
	Play,
	Plus,
	RefreshCw,
	ShieldAlert,
	Square,
	Trash2,
	X,
} from "lucide-react";
import { useProjectsStore } from "../../stores/projects-store";
import { useSessionStore } from "../../stores/session-store";
import { Button, IconButton } from "../ui/Button";
import type {
	ProjectPendingRequest,
	ProjectStatus,
	ProjectSummary,
	ProjectTranscriptEntry,
} from "../../lib/rpc";

const STATUS_TONE: Record<ProjectStatus, string> = {
	idle: "text-pi-text-faint",
	running: "text-pi-accent",
	waiting: "text-pi-warning",
	done: "text-pi-success",
	paused: "text-pi-text-secondary",
	failed: "text-pi-error",
	stopped: "text-pi-text-muted",
};

const STATUS_LABEL: Record<ProjectStatus, string> = {
	idle: "Idle",
	running: "Running",
	waiting: "Waiting for you",
	done: "Done",
	paused: "Paused",
	failed: "Failed",
	stopped: "Stopped",
};

function relativeTime(ms: number): string {
	const delta = Date.now() - ms;
	if (delta < 60_000) return "just now";
	if (delta < 3_600_000) return `${Math.floor(delta / 60_000)}m ago`;
	if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)}h ago`;
	return `${Math.floor(delta / 86_400_000)}d ago`;
}

function formatTokens(n: number): string {
	if (n < 1000) return `${n}`;
	if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
	return `${(n / 1_000_000).toFixed(1)}M`;
}

function PlanBar({ done, total, className = "" }: { done: number; total: number; className?: string }) {
	const pct = total > 0 ? Math.max(0, Math.min(100, Math.round((done / total) * 100))) : 0;
	return (
		<div
			className={`h-1 overflow-hidden rounded-full bg-pi-border ${className}`}
			role="progressbar"
			aria-label={`Plan progress ${done} of ${total}`}
			aria-valuemin={0}
			aria-valuemax={total}
			aria-valuenow={done}
		>
			<div className="h-full rounded-full bg-pi-success transition-[width] duration-500" style={{ width: `${pct}%` }} />
		</div>
	);
}

export type ProjectFilter = "all" | "active" | "waiting" | "done";

function matchesFilter(project: ProjectSummary, filter: ProjectFilter): boolean {
	if (filter === "all") return true;
	if (filter === "active") return project.status === "running" || project.status === "idle" || project.status === "paused";
	if (filter === "waiting") return project.status === "waiting" || project.pending.length > 0;
	return project.status === "done";
}

function StatusDot({ status }: { status: ProjectStatus }) {
	if (status === "running") {
		return <Loader2 className={`h-3 w-3 shrink-0 animate-spin ${STATUS_TONE[status]}`} aria-hidden />;
	}
	return <span className={`h-1.5 w-1.5 shrink-0 rounded-full bg-current ${STATUS_TONE[status]}`} aria-hidden />;
}

function planLine(project: ProjectSummary): string | undefined {
	if (!project.plan) return undefined;
	return `${project.plan.done}/${project.plan.total} plan items`;
}

function PendingCard({
	project,
	request,
	onAnswer,
}: {
	project: ProjectSummary;
	request: ProjectPendingRequest;
	onAnswer: (allow?: boolean, text?: string) => Promise<void>;
}) {
	const [text, setText] = useState("");
	const [busy, setBusy] = useState(false);
	const respond = async (allow?: boolean, reply?: string) => {
		setBusy(true);
		try {
			await onAnswer(allow, reply);
			setText("");
		} finally {
			setBusy(false);
		}
	};
	if (request.kind === "approval") {
		return (
			<div className="border-b border-pi-border px-3 py-2.5">
				<div className="flex items-start gap-2">
					<ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pi-warning" aria-hidden />
					<div className="min-w-0 flex-1">
						<div className="truncate text-xs font-medium text-pi-text">{project.title}</div>
						<div className="mt-0.5 font-mono text-3xs text-pi-text-secondary">
							{request.tool ?? "tool"}
							{request.argsPreview ? <span className="text-pi-text-faint"> {request.argsPreview}</span> : null}
						</div>
						{request.reason && (
							<div className="mt-1 line-clamp-2 text-3xs leading-snug text-pi-text-muted">{request.reason}</div>
						)}
					</div>
				</div>
				<div className="mt-2 flex justify-end gap-1.5">
					<Button size="xs" variant="outline" disabled={busy} onClick={() => void respond(false)}>
						Deny
					</Button>
					<Button size="xs" variant="primary" disabled={busy} onClick={() => void respond(true)}>
						{request.tool ? "Approve" : "Approve"}
					</Button>
				</div>
			</div>
		);
	}
	return (
		<div className="border-b border-pi-border px-3 py-2.5">
			<div className="flex items-start gap-2">
				<CircleHelp className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pi-accent" aria-hidden />
				<div className="min-w-0 flex-1">
					<div className="truncate text-xs font-medium text-pi-text">{project.title}</div>
					<div className="mt-0.5 whitespace-pre-wrap text-3xs leading-snug text-pi-text-secondary">
						{request.question ?? "The project asked a question."}
					</div>
				</div>
			</div>
			<form
				className="mt-2 flex gap-1.5"
				onSubmit={(event) => {
					event.preventDefault();
					const answer = text.trim();
					if (!answer || busy) return;
					void respond(undefined, answer);
				}}
			>
				<input
					value={text}
					onChange={(event) => setText(event.target.value)}
					placeholder="Answer…"
					className="h-6 min-w-0 flex-1 rounded-md border border-pi-border bg-pi-bg px-2 text-2xs text-pi-text placeholder:text-pi-text-faint focus:border-pi-border-strong focus:outline-none"
				/>
				<Button size="xs" variant="primary" type="submit" disabled={busy || !text.trim()}>
					Send
				</Button>
			</form>
		</div>
	);
}

function TranscriptRow({ entry }: { entry: ProjectTranscriptEntry }) {
	if (entry.role === "tool") {
		return (
			<div className="px-3 py-1">
				<div className={`font-mono text-3xs ${entry.isError ? "text-pi-error" : "text-pi-text-muted"}`}>
					{entry.isError ? "✗" : "✓"} {entry.toolName ?? "tool"}
				</div>
				{entry.text.trim() && (
					<div className="mt-0.5 max-h-24 overflow-auto whitespace-pre-wrap break-words font-mono text-4xs leading-relaxed text-pi-text-faint">
						{entry.text.trim()}
					</div>
				)}
			</div>
		);
	}
	if (entry.role === "user") {
		return (
			<div className="px-3 py-1.5">
				<div className="font-mono text-4xs uppercase tracking-[0.16em] text-pi-text-faint">You</div>
				<div className="mt-0.5 whitespace-pre-wrap break-words rounded-md bg-pi-surface-raised px-2 py-1.5 text-2xs leading-relaxed text-pi-text">
					{entry.text}
				</div>
			</div>
		);
	}
	return (
		<div className="px-3 py-1.5">
			<div className="font-mono text-4xs uppercase tracking-[0.16em] text-pi-text-faint">Agent</div>
			<div className="mt-0.5 whitespace-pre-wrap break-words text-2xs leading-relaxed text-pi-text-secondary">
				{entry.text}
			</div>
		</div>
	);
}

function ProjectDetail({ project }: { project: ProjectSummary }) {
	const entries = useProjectsStore((s) => s.entries);
	const busy = useProjectsStore((s) => s.busyId === project.id);
	const answer = useProjectsStore((s) => s.answer);
	const store = useProjectsStore.getState();
	const [prompt, setPrompt] = useState("");
	const [confirmRemove, setConfirmRemove] = useState(false);
	const scrollRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		const node = scrollRef.current;
		if (node) node.scrollTop = node.scrollHeight;
	}, [entries.length, project.id]);

	const active = project.status === "running" || project.status === "waiting";
	const runLabel = project.status === "waiting" ? "Resume" : project.status === "running" ? "Running…" : "Run";

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className="flex items-center gap-1.5 border-b border-pi-border px-2 py-1.5">
				<IconButton
					icon={ChevronLeft}
					aria-label="Back to projects"
					size="sm"
					variant="ghost"
					onClick={() => void store.select(null)}
				/>
				<div className="min-w-0 flex-1">
					<div className="truncate text-xs font-medium text-pi-text">{project.title}</div>
					<div className={`flex items-center gap-1 font-mono text-4xs uppercase tracking-[0.14em] ${STATUS_TONE[project.status]}`}>
						<StatusDot status={project.status} />
						{STATUS_LABEL[project.status]}
					</div>
				</div>
				{active && (
					<IconButton
						icon={Square}
						aria-label="Stop project"
						size="sm"
						variant="ghost-danger"
						onClick={() => void store.stop(project.id)}
					/>
				)}
				<IconButton
					icon={confirmRemove ? Check : Trash2}
					aria-label={confirmRemove ? "Confirm remove" : "Remove project"}
					size="sm"
					variant="ghost-danger"
					onClick={() => {
						if (!confirmRemove) {
							setConfirmRemove(true);
							return;
						}
						setConfirmRemove(false);
						void store.remove(project.id);
					}}
				/>
			</div>

			<div className="min-h-0 flex-1 overflow-auto">
				<div className="border-b border-pi-border px-3 py-2">
					<div className="whitespace-pre-wrap text-2xs leading-relaxed text-pi-text-secondary">{project.goal}</div>
					<div className="mt-1.5 flex flex-wrap gap-x-2 gap-y-0.5 font-mono text-4xs text-pi-text-faint">
						<span>{project.provider}/{project.modelId}</span>
						<span>rounds {project.usage.rounds}</span>
						<span>{formatTokens(project.usage.inputTokens + project.usage.outputTokens)} tok</span>
						{project.usage.costUsd > 0 && <span>${project.usage.costUsd.toFixed(3)}</span>}
						{planLine(project) && <span>{planLine(project)}</span>}
						{project.env && project.env.kind !== "local" && <span>env {project.env.kind}</span>}
						<span>updated {relativeTime(project.updatedAt)}</span>
					</div>
					{project.plan && project.plan.total > 0 && (
						<div className="mt-2 flex items-center gap-2">
							<PlanBar done={project.plan.done} total={project.plan.total} className="flex-1" />
							<span className="shrink-0 font-mono text-4xs text-pi-text-faint">
								{project.plan.done}/{project.plan.total}
							</span>
						</div>
					)}
					{project.summary && (
						<div className="mt-1.5 whitespace-pre-wrap text-2xs leading-relaxed text-pi-text-muted">
							{project.summary}
						</div>
					)}
					{project.waitingQuestion && (
						<div className="mt-1.5 rounded-md border border-pi-border bg-pi-surface-raised px-2 py-1.5 text-2xs leading-relaxed text-pi-text-secondary">
							{project.waitingQuestion}
						</div>
					)}
				</div>

				{project.pending.length > 0 && (
					<div className="border-b border-pi-border">
						<div className="px-3 pb-0.5 pt-2 font-mono text-4xs uppercase tracking-[0.2em] text-pi-warning">
							Waiting for you · {project.pending.length}
						</div>
						{project.pending.map((request) => (
							<PendingCard
								key={request.key}
								project={project}
								request={request}
								onAnswer={(allow, text) => answer(project.id, request.key, { allow, text })}
							/>
						))}
					</div>
				)}

				{project.plan && project.plan.items.length > 0 && (
					<div className="border-b border-pi-border py-1.5">
						<div className="px-3 pb-1 font-mono text-4xs uppercase tracking-[0.2em] text-pi-text-faint">
							Plan · {project.plan.done}/{project.plan.total}
						</div>
						{project.plan.items.map((item) => (
							<div key={item.index} className="flex items-start gap-1.5 px-3 py-0.5">
								{item.done ? (
									<CheckCircle2 className="mt-0.5 h-3 w-3 shrink-0 text-pi-success" aria-hidden />
								) : (
									<span className="mt-1 h-2 w-2 shrink-0 rounded-full border border-pi-border-strong" aria-hidden />
								)}
								<span
									className={`text-2xs leading-snug ${item.done ? "text-pi-text-faint line-through" : "text-pi-text-secondary"}`}
								>
									{item.text}
								</span>
							</div>
						))}
					</div>
				)}

				<div className="border-b border-pi-border py-1.5">
					<div className="flex items-center gap-1.5 px-3 pb-1 font-mono text-4xs uppercase tracking-[0.2em] text-pi-text-faint">
						<span>Transcript{entries.length > 0 ? ` · ${entries.length}` : ""}</span>
						{project.status === "running" && (
							<span className="flex items-center gap-1 text-pi-accent" aria-label="Live transcript">
								<span className="h-1.5 w-1.5 animate-pulse rounded-full bg-pi-accent" aria-hidden />
								live
							</span>
						)}
					</div>
					{entries.length === 0 ? (
						project.status === "running" ? (
							<div className="flex items-center gap-1.5 px-3 py-1.5 text-3xs text-pi-accent">
								<Loader2 className="h-2.5 w-2.5 animate-spin" aria-hidden />
								Agent is working…
							</div>
						) : (
							<div className="px-3 py-1 text-3xs text-pi-text-faint">No durable entries yet.</div>
						)
					) : (
						<div ref={scrollRef} className="max-h-72 overflow-auto">
							{entries.map((entry) => (
								<TranscriptRow key={entry.id} entry={entry} />
							))}
							{project.status === "running" && (
								<div className="flex items-center gap-1.5 px-3 py-1.5 text-3xs text-pi-accent">
									<Loader2 className="h-2.5 w-2.5 animate-spin" aria-hidden />
									Agent is working…
								</div>
							)}
						</div>
					)}
				</div>
			</div>

			<form
				className="flex shrink-0 items-center gap-1.5 border-t border-pi-border px-3 py-2"
				onSubmit={(event) => {
					event.preventDefault();
					if (busy) return;
					void store.run(project.id, prompt.trim() || undefined);
					setPrompt("");
				}}
			>
				<input
					value={prompt}
					onChange={(event) => setPrompt(event.target.value)}
					placeholder={project.status === "waiting" ? "Reply or leave empty to resume…" : "Optional prompt…"}
					className="h-6 min-w-0 flex-1 rounded-md border border-pi-border bg-pi-bg px-2 text-2xs text-pi-text placeholder:text-pi-text-faint focus:border-pi-border-strong focus:outline-none"
				/>
				<Button size="xs" variant="primary" type="submit" disabled={busy || project.status === "running"} icon={Play}>
					{runLabel}
				</Button>
			</form>
		</div>
	);
}

function ProjectRow({
	project,
	selected,
	onSelect,
}: {
	project: ProjectSummary;
	selected: boolean;
	onSelect: () => void;
}) {
	return (
		<button
			type="button"
			onClick={onSelect}
			className={`w-full border-b border-pi-border px-3 py-2 text-left transition-hover focus-visible:outline-none ${
				selected ? "bg-pi-surface-raised" : "hover:bg-pi-surface-raised"
			}`}
		>
			<div className="flex items-center gap-1.5">
				<StatusDot status={project.status} />
				<span className="min-w-0 flex-1 truncate text-xs font-medium text-pi-text">{project.title}</span>
				{project.pending.length > 0 && (
					<span className="flex h-3 min-w-3 items-center justify-center rounded-full bg-pi-accent px-1 font-mono text-4xs font-semibold leading-none text-pi-accent-foreground">
						{project.pending.length}
					</span>
				)}
			</div>
			<div className="mt-0.5 flex flex-wrap gap-x-2 font-mono text-4xs text-pi-text-faint">
				<span className={STATUS_TONE[project.status]}>{STATUS_LABEL[project.status]}</span>
				{planLine(project) && <span>{planLine(project)}</span>}
				<span>{project.usage.rounds} rounds</span>
				<span>{project.status === "running" ? "updated" : relativeTime(project.updatedAt)}</span>
			</div>
			{project.plan && project.plan.total > 0 && (
				<div className="mt-1 flex items-center gap-2">
					<PlanBar done={project.plan.done} total={project.plan.total} className="flex-1" />
					<span className="shrink-0 font-mono text-4xs text-pi-text-faint">
						{project.plan.done}/{project.plan.total}
					</span>
				</div>
			)}
			{project.plan?.next && project.status !== "done" ? (
				<div className="mt-0.5 truncate text-3xs text-pi-text-muted">
					<span className="text-pi-accent">→</span> {project.plan.next}
				</div>
			) : (
				project.status === "done" &&
				project.pending.length === 0 && (
					<div className="mt-0.5 truncate text-3xs text-pi-text-faint">{project.goal}</div>
				)
			)}
		</button>
	);
}

export function ProjectsPanel() {
	const projects = useProjectsStore((s) => s.projects);
	const selectedId = useProjectsStore((s) => s.selectedId);
	const detail = useProjectsStore((s) => s.detail);
	const loading = useProjectsStore((s) => s.loading);
	const error = useProjectsStore((s) => s.error);
	const refresh = useProjectsStore((s) => s.refresh);
	const select = useProjectsStore((s) => s.select);
	const answer = useProjectsStore((s) => s.answer);
	const start = useProjectsStore((s) => s.start);
	const sessionModel = useSessionStore((s) => s.model);
	const sessionThinking = useSessionStore((s) => s.thinkingLevel);

	const [showNew, setShowNew] = useState(false);
	const [filter, setFilter] = useState<ProjectFilter>("all");
	const [goal, setGoal] = useState("");
	const [plan, setPlan] = useState("");
	const [worktree, setWorktree] = useState(false);
	const [envKind, setEnvKind] = useState<"local" | "daemon" | "ssh">("local");
	const [sshHost, setSshHost] = useState("");
	const [sshUser, setSshUser] = useState("");
	const [sshPort, setSshPort] = useState("");
	const [sshCwd, setSshCwd] = useState("");
	const [starting, setStarting] = useState(false);

	useEffect(() => {
		void refresh();
		return () => {
			// Detach from the engine subscription when the panel unmounts.
			const id = useProjectsStore.getState().selectedId;
			if (id) void select(null);
		};
	}, [refresh, select]);

	const inbox = useMemo(
		() => projects.flatMap((project) => project.pending.map((request) => ({ project, request }))),
		[projects],
	);
	const counts = useMemo(
		() => ({
			all: projects.length,
			active: projects.filter((p) => matchesFilter(p, "active")).length,
			waiting: projects.filter((p) => matchesFilter(p, "waiting")).length,
			done: projects.filter((p) => matchesFilter(p, "done")).length,
		}),
		[projects],
	);
	const liveCount = useMemo(
		() => projects.filter((project) => project.status === "running").length,
		[projects],
	);
	const visibleProjects = useMemo(
		() => projects.filter((project) => matchesFilter(project, filter)),
		[projects, filter],
	);

	// Live follow: while anything is running or parked, poll summaries and the
	// attached transcript so progress appears even between durable checkpoints.
	const hasLiveProject =
		projects.some((project) => project.status === "running" || project.status === "waiting") ||
		detail?.status === "running" ||
		detail?.status === "waiting";
	useEffect(() => {
		if (!hasLiveProject) return;
		const timer = window.setInterval(() => {
			const state = useProjectsStore.getState();
			void state.refresh();
			if (state.selectedId) void state.refreshDetail(state.selectedId);
		}, 1200);
		return () => window.clearInterval(timer);
	}, [hasLiveProject]);

	const onStart = async () => {
		const trimmed = goal.trim();
		if (!trimmed || starting) return;
		setStarting(true);
		try {
			const parsedPort = Number.parseInt(sshPort.trim(), 10);
			const id = await start({
				goal: trimmed,
				...(plan.trim() ? { plan } : {}),
				...(envKind === "local" && worktree ? { worktree: true } : {}),
				...(envKind === "daemon" ? { env: "daemon" as const } : {}),
				...(envKind === "ssh"
					? {
							env: "ssh" as const,
							sshHost: sshHost.trim(),
							...(sshUser.trim() ? { sshUser: sshUser.trim() } : {}),
							...(Number.isFinite(parsedPort) && parsedPort > 0 ? { sshPort: parsedPort } : {}),
							...(sshCwd.trim() ? { sshCwd: sshCwd.trim() } : {}),
						}
					: {}),
				...(sessionModel ? { provider: sessionModel.provider, modelId: sessionModel.id } : {}),
				...(sessionThinking ? { thinkingLevel: sessionThinking } : {}),
				run: true,
			});
			if (id) {
				setGoal("");
				setPlan("");
				setWorktree(false);
				setEnvKind("local");
				setSshHost("");
				setSshUser("");
				setSshPort("");
				setSshCwd("");
				setShowNew(false);
			}
		} finally {
			setStarting(false);
		}
	};

	if (selectedId) {
		if (detail) return <ProjectDetail project={detail} />;
		return (
			<div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-pi-text-faint">
				{loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <span className="text-2xs">Project not found.</span>}
				<Button size="xs" variant="ghost" onClick={() => void select(null)}>
					Back to projects
				</Button>
			</div>
		);
	}

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className="flex shrink-0 items-center gap-1.5 border-b border-pi-border px-3 py-1.5">
				<ListChecks className="h-3.5 w-3.5 text-pi-text-faint" aria-hidden />
				<span className="font-mono text-3xs uppercase tracking-[0.2em] text-pi-text-faint">Durable projects</span>
				{liveCount > 0 && (
					<span className="flex items-center gap-1 rounded-full bg-pi-accent/10 px-1.5 py-0.5 font-mono text-4xs uppercase tracking-[0.12em] text-pi-accent">
						<span className="h-1.5 w-1.5 animate-pulse rounded-full bg-pi-accent" aria-hidden />
						{liveCount} live
					</span>
				)}
				<span className="flex-1" />
				<IconButton
					icon={RefreshCw}
					aria-label="Refresh projects"
					size="sm"
					variant="ghost"
					onClick={() => void refresh()}
				/>
				<IconButton
					icon={showNew ? X : Plus}
					aria-label={showNew ? "Close new project" : "New project"}
					size="sm"
					variant={showNew ? "secondary" : "ghost"}
					onClick={() => setShowNew((open) => !open)}
				/>
			</div>

			{error && (
				<div className="shrink-0 border-b border-pi-border px-3 py-1.5 text-3xs text-pi-error">{error}</div>
			)}

			<div
				role="tablist"
				aria-label="Project filters"
				className="flex shrink-0 items-center gap-1 border-b border-pi-border px-2 py-1.5"
			>
				{(["all", "active", "waiting", "done"] as const).map((id) => {
					const active = filter === id;
					const labels: Record<ProjectFilter, string> = {
						all: `All ${counts.all}`,
						active: `Active ${counts.active}`,
						waiting: `Needs you ${counts.waiting}`,
						done: `Done ${counts.done}`,
					};
					return (
						<button
							key={id}
							type="button"
							role="tab"
							aria-selected={active}
							onClick={() => setFilter(id)}
							className={`rounded-md px-1.5 py-0.5 font-mono text-4xs transition-hover focus-visible:outline-none ${
								active
									? "bg-pi-surface-raised text-pi-text"
									: "text-pi-text-faint hover:text-pi-text-secondary"
							}`}
						>
							{labels[id]}
						</button>
					);
				})}
			</div>

			{showNew && (
				<form
					className="shrink-0 space-y-2 border-b border-pi-border bg-pi-surface-raised/40 px-3 py-2.5"
					onSubmit={(event) => {
						event.preventDefault();
						void onStart();
					}}
				>
					<textarea
						value={goal}
						onChange={(event) => setGoal(event.target.value)}
						placeholder="What should the project accomplish?"
						rows={2}
						className="w-full resize-none rounded-md border border-pi-border bg-pi-bg px-2 py-1.5 text-2xs leading-relaxed text-pi-text placeholder:text-pi-text-faint focus:border-pi-border-strong focus:outline-none"
					/>
					<textarea
						value={plan}
						onChange={(event) => setPlan(event.target.value)}
						placeholder="Plan (optional markdown checklist: - [ ] step)"
						rows={3}
						className="w-full resize-none rounded-md border border-pi-border bg-pi-bg px-2 py-1.5 font-mono text-3xs leading-relaxed text-pi-text placeholder:text-pi-text-faint focus:border-pi-border-strong focus:outline-none"
					/>
					<label className="block space-y-1">
						<span className="text-3xs font-medium text-pi-text-muted">Execution environment</span>
						<select
							value={envKind}
							onChange={(event) => setEnvKind(event.target.value as "local" | "daemon" | "ssh")}
							className="h-6 w-full rounded-md border border-pi-border bg-pi-bg px-1.5 text-2xs text-pi-text focus:border-pi-border-strong focus:outline-none"
						>
							<option value="local">Local checkout</option>
							<option value="daemon">Local pi-env daemon</option>
							<option value="ssh">SSH remote host</option>
						</select>
					</label>
					{envKind === "ssh" && (
						<div className="grid grid-cols-2 gap-1.5">
							<input
								value={sshHost}
								onChange={(event) => setSshHost(event.target.value)}
								placeholder="SSH host"
								className="col-span-2 h-6 rounded-md border border-pi-border bg-pi-bg px-2 text-2xs text-pi-text placeholder:text-pi-text-faint focus:border-pi-border-strong focus:outline-none"
							/>
							<input
								value={sshUser}
								onChange={(event) => setSshUser(event.target.value)}
								placeholder="User (optional)"
								className="h-6 rounded-md border border-pi-border bg-pi-bg px-2 text-2xs text-pi-text placeholder:text-pi-text-faint focus:border-pi-border-strong focus:outline-none"
							/>
							<input
								value={sshPort}
								onChange={(event) => setSshPort(event.target.value)}
								placeholder="Port (22)"
								className="h-6 rounded-md border border-pi-border bg-pi-bg px-2 text-2xs text-pi-text placeholder:text-pi-text-faint focus:border-pi-border-strong focus:outline-none"
							/>
							<input
								value={sshCwd}
								onChange={(event) => setSshCwd(event.target.value)}
								placeholder="Remote directory (optional)"
								className="col-span-2 h-6 rounded-md border border-pi-border bg-pi-bg px-2 text-2xs text-pi-text placeholder:text-pi-text-faint focus:border-pi-border-strong focus:outline-none"
							/>
						</div>
					)}
					<div className="flex items-center justify-between gap-2">
						<label
							className={`flex items-center gap-1.5 text-3xs ${
								envKind === "local" ? "cursor-pointer text-pi-text-muted" : "cursor-not-allowed text-pi-text-faint"
							}`}
						>
							<input
								type="checkbox"
								checked={worktree}
								disabled={envKind !== "local"}
								onChange={(event) => setWorktree(event.target.checked)}
								className="h-3 w-3 accent-[var(--pi-accent)]"
							/>
							Isolated git worktree
						</label>
						<Button
							size="xs"
							variant="primary"
							type="submit"
							loading={starting}
							disabled={!goal.trim() || starting || (envKind === "ssh" && !sshHost.trim())}
						>
							Start &amp; run
						</Button>
					</div>
					{!sessionModel && (
						<div className="text-3xs text-pi-warning">Select a model in the composer first.</div>
					)}
				</form>
			)}

			<div className="min-h-0 flex-1 overflow-auto">
				{inbox.length > 0 && (
					<div>
						<div className="flex items-center gap-1.5 px-3 pb-1 pt-2">
							<span className="font-mono text-4xs uppercase tracking-[0.2em] text-pi-text-faint">
								Waiting for you · {inbox.length}
							</span>
						</div>
						{inbox.map(({ project, request }) => (
							<PendingCard
								key={`${project.id}:${request.key}`}
								project={project}
								request={request}
								onAnswer={(allow, text) => answer(project.id, request.key, { allow, text })}
							/>
						))}
					</div>
				)}

				<div className="flex items-center justify-between px-3 pb-1 pt-2">
					<span className="font-mono text-4xs uppercase tracking-[0.2em] text-pi-text-faint">
						Projects{visibleProjects.length > 0 ? ` · ${visibleProjects.length}` : ""}
					</span>
				</div>
				{visibleProjects.length === 0 ? (
					<div className="px-3 py-3 text-3xs leading-relaxed text-pi-text-faint">
						{projects.length === 0
							? "No durable projects yet. Start one from a plan or goal; it keeps running across restarts and parks here when it needs approval or an answer."
							: "No projects match this filter."}
					</div>
				) : (
					visibleProjects.map((project) => (
						<ProjectRow
							key={project.id}
							project={project}
							selected={project.id === selectedId}
							onSelect={() => void select(project.id)}
						/>
					))
				)}
			</div>
		</div>
	);
}
