/**
 * Home — the launch surface. Not a dashboard: a hero composer, then only the
 * three things that bring you back into work (recent sessions, what waits for
 * you, the next scheduled run) and one row of quick actions.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import {
	CalendarClock,
	ChevronDown,
	Clock,
	Code2,
	CornerDownLeft,
	FolderOpen,
	Plus,
	ShieldAlert,
} from "lucide-react";
import { useSessionStore } from "../stores/session-store";
import { useCronStore } from "../stores/cron-store";
import {
	formatRelativeTime,
	type GroupableSession,
} from "../lib/session-grouping";

interface HomeDashboardProps {
	open: boolean;
	onClose: () => void;
	sessions: GroupableSession[];
	onOpenSession: (sessionId: string) => void;
	onOpenProject: (path: string) => void;
	onNewSession: (projectPath?: string) => void;
	projectName: string;
	projectPath: string | null;
	onOpenApprovals: () => void;
	onOpenScheduled: () => void;
	onOpenIde: () => void;
	onOpenProjectPicker: () => void;
	onOpenAllSessions: () => void;
	onOpenModelPicker: () => void;
	onStartTask: (text: string) => void;
}

export function HomeDashboard({
	open,
	onClose,
	sessions,
	onOpenSession,
	onNewSession,
	projectName,
	onOpenApprovals,
	onOpenScheduled,
	onOpenIde,
	onOpenProjectPicker,
	onOpenAllSessions,
	onOpenModelPicker,
	onStartTask,
}: HomeDashboardProps) {
	const [text, setText] = useState("");
	const inputRef = useRef<HTMLTextAreaElement>(null);
	const model = useSessionStore((s) => s.model);
	const thinkingLevel = useSessionStore((s) => s.thinkingLevel);
	const pendingApprovals = useSessionStore(
		(s) => s.uiRequests.filter((request) => request.kind === "permission").length,
	);
	const cronJobs = useCronStore((s) => s.jobs);
	const refreshCron = useCronStore((s) => s.refresh);

	useEffect(() => {
		if (!open) return;
		setText("");
		if (cronJobs.length === 0) void refreshCron();
		const timer = window.setTimeout(() => inputRef.current?.focus(), 30);
		return () => window.clearTimeout(timer);
		}, [open]);

	useEffect(() => {
		if (!open) return;
		const handler = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				event.preventDefault();
				onClose();
			}
		};
		window.addEventListener("keydown", handler);
		return () => window.removeEventListener("keydown", handler);
	}, [open, onClose]);

	const recent = useMemo(() => {
		return [...sessions].sort((a, b) => b.lastActive - a.lastActive).slice(0, 3);
	}, [sessions]);

	const nextScheduled = useMemo(() => {
		const upcoming = cronJobs
			.filter((job) => job.enabled && typeof job.nextRunAt === "number")
			.sort((a, b) => (a.nextRunAt ?? 0) - (b.nextRunAt ?? 0));
		const job = upcoming[0];
		if (!job || !job.nextRunAt) return null;
		return { name: job.name || job.prompt, when: new Date(job.nextRunAt).toLocaleString() };
	}, [cronJobs]);

	if (!open) return null;

	const modelLabel = model ? model.name || model.id : "No model";
	const submit = () => {
		const trimmed = text.trim();
		if (!trimmed) return;
		onStartTask(trimmed);
	};

	return (
		<div className="relative flex min-h-0 flex-1 flex-col overflow-auto bg-pi-bg">
			<div
				aria-hidden
				className="pointer-events-none absolute inset-x-0 top-0 h-96 bg-[radial-gradient(720px_320px_at_50%_0%,var(--pi-accent-soft),transparent_72%)]"
			/>
			<div className="relative mx-auto flex w-full max-w-3xl flex-1 flex-col px-8 pb-10 pt-14">
				<h2 className="m-0 font-serif text-[36px] font-semibold leading-tight tracking-[-0.025em] text-pi-text">
					What are we building?
				</h2>
				<p className="mb-6 mt-1.5 text-xs text-pi-text-muted">
					Working in{" "}
					<span className="font-mono text-2xs text-pi-text-secondary">{projectName || "no folder"}</span>
					, with{" "}
					<span className="font-mono text-2xs text-pi-text-secondary">{modelLabel}</span>
					{thinkingLevel && thinkingLevel !== "off" ? (
						<>
							{" "}
							at <span className="font-mono text-2xs text-pi-text-secondary">{thinkingLevel}</span>{" "}
							thinking
						</>
					) : null}
					.
				</p>

				{/* Hero composer: hands the drafted task straight to the chat composer. */}
				<div className="pi-glass pi-accent-edge relative rounded-[14px] border border-pi-border/70 p-2 shadow-card">
					<textarea
						ref={inputRef}
						value={text}
						onChange={(event) => setText(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Enter" && !event.shiftKey) {
								event.preventDefault();
								submit();
							}
						}}
						rows={3}
						placeholder="Describe a task, paste an error, or drop a file…"
						aria-label="Start a task"
						className="min-h-[64px] w-full resize-none rounded-[10px] bg-transparent px-2.5 py-2 text-sm leading-relaxed text-pi-text placeholder:text-pi-text-faint focus:outline-none"
					/>
					<div className="flex items-center gap-2 px-1 pb-0.5 pt-1">
						<button
							type="button"
							onClick={onOpenModelPicker}
							data-model-trigger=""
							aria-label="Change model"
							aria-haspopup="dialog"
							className="flex items-center gap-1.5 rounded-pi-md px-1.5 py-1 text-2xs text-pi-text-secondary hover-paint hover:bg-pi-surface-raised hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none"
						>
							<ChevronDown className="h-3 w-3 text-pi-text-faint" />
							{modelLabel}
							{thinkingLevel && thinkingLevel !== "off" && (
								<>
									<span className="text-pi-text-faint">·</span>
									<span className="font-mono text-3xs text-pi-accent">{thinkingLevel}</span>
								</>
							)}
						</button>
						<div className="flex-1" />
						<button
							type="button"
							onClick={submit}
							disabled={!text.trim()}
							aria-label="Start task"
							title="Start task"
							className="flex h-7 w-7 items-center justify-center rounded-full bg-pi-accent text-pi-accent-foreground shadow-[0_1px_6px_var(--pi-accent-ring)] transition-hover hover:bg-pi-accent-hover disabled:opacity-40"
						>
							<CornerDownLeft className="h-3.5 w-3.5" />
						</button>
					</div>
				</div>

				<div className="mt-4 flex flex-wrap items-center gap-1.5">
					<QuickAction icon={FolderOpen} label="Open project" onClick={onOpenProjectPicker} />
					<QuickAction icon={Code2} label="Open IDE" onClick={onOpenIde} />
					<QuickAction icon={CalendarClock} label="Scheduled tasks" onClick={onOpenScheduled} />
					<QuickAction
						icon={Plus}
						label="New session"
						onClick={() => onNewSession()}
					/>
				</div>

				<div className="mt-7 grid grid-cols-1 gap-4 md:grid-cols-[1.25fr_1fr]">
					<section className="rounded-pi-xl border border-pi-border bg-pi-surface/80 p-3">
						<div className="mb-2 flex items-center gap-2 font-sans text-3xs font-semibold uppercase tracking-[0.14em] text-pi-text-faint">
							Recent sessions
							<button
								type="button"
								onClick={onOpenAllSessions}
								className="ml-auto normal-case tracking-normal text-pi-accent transition-hover hover:text-pi-accent-hover focus-visible:outline-none"
							>
								see all
							</button>
						</div>
						{recent.length === 0 ? (
							<div className="px-1.5 py-2 text-2xs text-pi-text-faint">No sessions yet.</div>
						) : (
							recent.map((session) => (
								<button
									key={session.id}
									type="button"
									onClick={() => onOpenSession(session.id)}
									className="flex w-full items-center gap-2 rounded-pi-md px-1.5 py-1.5 text-left text-xs text-pi-text-secondary transition-hover hover:bg-pi-surface-raised hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none"
								>
									<span className="h-1.5 w-1.5 shrink-0 rounded-full bg-pi-success" aria-hidden />
									<span className="min-w-0 flex-1 truncate text-pi-text">
										{session.name || "Untitled session"}
									</span>
									<span className="shrink-0 font-mono text-3xs text-pi-text-faint">
										{formatRelativeTime(session.lastActive)}
									</span>
								</button>
							))
						)}
					</section>

					<div className="flex flex-col gap-4">
						<section className="rounded-pi-xl border border-pi-border bg-pi-surface/80 p-3">
							<div className="mb-2 flex items-center gap-2 font-sans text-3xs font-semibold uppercase tracking-[0.14em] text-pi-text-faint">
								Waiting for you
								<span className="ml-auto text-pi-accent">{pendingApprovals}</span>
							</div>
							{pendingApprovals > 0 ? (
								<button
									type="button"
									onClick={onOpenApprovals}
									className="flex w-full items-center gap-2 rounded-pi-lg border border-pi-warning/30 bg-pi-warning/10 px-2 py-1.5 text-left text-xs text-pi-text transition-hover hover:border-pi-warning/50 focus-visible:shadow-focus focus-visible:outline-none"
								>
									<ShieldAlert className="h-3.5 w-3.5 shrink-0 text-pi-warning" />
									<span className="min-w-0 flex-1 truncate">
										{pendingApprovals} {pendingApprovals === 1 ? "approval needs" : "approvals need"} a
										decision
									</span>
									<span className="shrink-0 rounded-pi-md bg-pi-accent px-2 py-0.5 text-2xs font-medium text-pi-accent-foreground">
										Review
									</span>
								</button>
							) : (
								<div className="px-1.5 py-1 text-2xs text-pi-text-faint">Nothing needs you right now.</div>
							)}
						</section>

						<section className="rounded-pi-xl border border-pi-border bg-pi-surface/80 p-3">
							<div className="mb-2 flex items-center gap-2 font-sans text-3xs font-semibold uppercase tracking-[0.14em] text-pi-text-faint">
								Next scheduled
								<span className="ml-auto text-pi-accent">{cronJobs.length} total</span>
							</div>
							{nextScheduled ? (
								<button
									type="button"
									onClick={onOpenScheduled}
									className="flex w-full items-center gap-2 rounded-pi-md px-1.5 py-1.5 text-left text-xs text-pi-text-secondary transition-hover hover:bg-pi-surface-raised hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none"
								>
									<Clock className="h-3 w-3 shrink-0 text-pi-text-faint" />
									<span className="min-w-0 flex-1 truncate text-pi-text">{nextScheduled.name}</span>
									<span className="shrink-0 font-mono text-3xs text-pi-text-faint">
										{nextScheduled.when}
									</span>
								</button>
							) : (
								<div className="px-1.5 py-1 text-2xs text-pi-text-faint">Nothing scheduled.</div>
							)}
						</section>
					</div>
				</div>
			</div>
		</div>
	);
}

function QuickAction({
	icon: Icon,
	label,
	onClick,
}: {
	icon: typeof FolderOpen;
	label: string;
	onClick: () => void;
}) {
	return (
		<button
			type="button"
			onClick={onClick}
			className="flex h-8 items-center gap-1.5 rounded-pi-lg border border-pi-border px-2.5 text-xs text-pi-text-secondary transition-hover hover:border-pi-border-strong hover:bg-pi-surface-raised hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none"
		>
			<Icon className="h-3.5 w-3.5" />
			{label}
		</button>
	);
}
