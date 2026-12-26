import { useMemo, useState } from "react";
import { Check, ChevronDown, User } from "lucide-react";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import { useSessionStore } from "../stores/session-store";
import { cn } from "../lib/cn";

export interface TaskItem {
	id: string;
	subject: string;
	description: string;
	activeForm?: string;
	owner?: string;
	status: "pending" | "in_progress" | "completed";
	blocks: string[];
	blockedBy: string[];
	metadata?: Record<string, unknown>;
	/** ISO timestamp of the completion transition (newer snapshots carry it). */
	completedAt?: string;
}

interface TaskDetails {
	tasks?: TaskItem[];
	/** Older completed tasks auto-archived beyond the live window (count only). */
	archivedCount?: number;
}

const SNAPSHOT_TOOLS = new Set(["task_create", "task_list", "task_update"]);

// Persistent task-graph panel. Mirrors the built-in task tools and renders as
// a Hermes-style collapsible status section above the composer.
export function TaskPanel() {
	const messages = useSessionStore((s) => s.messages);

	const tasks = useMemo<TaskItem[]>(() => {
		for (let i = messages.length - 1; i >= 0; i--) {
			const msg = messages[i];
			if (msg.role !== "toolResult") continue;
			const result = msg as ToolResultMessage;
			if (!SNAPSHOT_TOOLS.has(result.toolName)) continue;
			const details = result.details as TaskDetails | undefined;
			return details?.tasks ?? [];
		}
		return [];
	}, [messages]);

	const archivedCount = useMemo<number>(() => {
		for (let i = messages.length - 1; i >= 0; i--) {
			const msg = messages[i];
			if (msg.role !== "toolResult") continue;
			const result = msg as ToolResultMessage;
			if (!SNAPSHOT_TOOLS.has(result.toolName)) continue;
			const details = result.details as TaskDetails | undefined;
			return details?.archivedCount ?? 0;
		}
		return 0;
	}, [messages]);

	const [collapsed, setCollapsed] = useState(false);

	if (tasks.length === 0 && archivedCount === 0) return null;

	// Frontier-first: in_progress, pending, then the completed tail.
	const rank = (t: TaskItem): number => (t.status === "in_progress" ? 0 : t.status === "pending" ? 1 : 2);
	const sorted = tasks
		.slice()
		.sort((a, b) => rank(a) - rank(b) || Number(a.id) - Number(b.id));
	const done = sorted.filter((t) => t.status === "completed").length;
	const inProgress = sorted.find((t) => t.status === "in_progress");
	const percent = Math.round((done / sorted.length) * 100);
	const unresolvedIds = new Set(sorted.filter((t) => t.status !== "completed").map((t) => t.id));
	const running = Boolean(inProgress);

	return (
		<div className="chat-composer shrink-0 pb-1 pt-2">
			<div className="chat-column">
				<div className="border-t border-pi-border">
					<button
						type="button"
						onClick={() => setCollapsed((v) => !v)}
						aria-expanded={!collapsed}
						className="group flex w-full items-center gap-2.5 py-1.5 text-left hover-paint"
					>
						<span className="font-mono text-3xs uppercase tracking-[0.2em] text-pi-text-faint">
							Task graph
						</span>
						<span className="font-mono pi-tabular text-3xs text-pi-text-muted">
							{done}/{tasks.length}
						</span>
						{archivedCount > 0 && (
							<span className="font-mono pi-tabular text-4xs text-pi-text-faint">
								+{archivedCount} archived
							</span>
						)}
						{running && (
							<span className="flex items-center gap-1 font-mono text-3xs text-pi-accent">
								<span className="pi-dot h-1 w-1 animate-pulse rounded-full bg-pi-accent" />
								live
							</span>
						)}
						<span className="ml-auto flex items-center gap-2">
							<span className="h-1 w-16 overflow-hidden rounded-full bg-pi-surface-raised">
								<span
									className="block h-full rounded-full bg-pi-accent transition-all"
									style={{ width: `${Math.min(100, percent)}%` }}
								/>
							</span>
							<ChevronDown
								className={cn(
									"h-3 w-3 shrink-0 text-pi-text-faint opacity-0 transition-smooth group-hover:opacity-100",
									collapsed && "-rotate-90",
								)}
							/>
						</span>
					</button>

					{!collapsed && (
						<ul className="divide-y divide-pi-border/60 border-t border-pi-border">
							{sorted.map((task) => (
								<TaskRow
									key={task.id}
									task={task}
									openBlockers={task.blockedBy.filter((id) => unresolvedIds.has(id))}
								/>
							))}
						</ul>
					)}
				</div>
			</div>
		</div>
	);
}

function TaskRow({
	task,
	openBlockers,
}: {
	task: TaskItem;
	openBlockers: string[];
}) {
	const blocked = openBlockers.length > 0;
	const working = task.status === "in_progress" && task.activeForm;
	return (
		<li className="group flex min-h-7 items-start gap-2.5 py-1 hover-paint">
			<span className="flex size-3.5 shrink-0 items-center justify-center pt-0.5" aria-hidden>
				{task.status === "completed" ? (
					<Check className="h-3 w-3 text-pi-success" />
				) : task.status === "in_progress" ? (
					<span className="pi-dot h-2 w-2 rounded-full bg-pi-accent" />
				) : (
					<span className="box-border size-[0.45rem] rounded-full border border-dashed border-pi-text-faint" />
				)}
			</span>
			<span
				className={cn(
					"min-w-0 flex-1 text-xs leading-4",
					task.status === "completed"
						? "text-pi-text-faint line-through"
						: task.status === "in_progress"
							? "text-pi-text"
							: "text-pi-text-muted",
				)}
			>
				<span className={cn(working && "italic")}>
					{working ? task.activeForm : task.subject}
				</span>
				{task.owner && (
					<span className="ml-1.5 inline-flex items-center gap-0.5 text-3xs text-pi-text-faint">
						<User className="h-2.5 w-2.5" />
						{task.owner}
					</span>
				)}
				{blocked && (
					<span className="ml-1.5 text-3xs text-pi-warning">
						blocked by {openBlockers.map((id) => `#${id}`).join(", ")}
					</span>
				)}
			</span>
		</li>
	);
}
