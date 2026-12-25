import { useEffect } from "react";
import {
	AlarmClock,
	CalendarClock,
	FileDiff,
	FileText,
	GitBranch,
	Globe,
	GraduationCap,
	Inbox,
	ListTodo,
	PhoneCall,
} from "lucide-react";
import { useUiStore, type RightSidebarTab } from "../stores/ui-store";
import { useActivityAttentionCount } from "../stores/activity-store";
import { useVoiceCallStore } from "../lib/voice-call";
import { useHuddleCallStore } from "../lib/huddle-call";
import { triggerHaptic } from "../lib/haptics";
import { ArtifactViewer } from "./panels/ArtifactViewer";
import { FileExplorer } from "./panels/FileExplorer";
import { OfficePanel } from "./office/OfficePanel";
import { VoicePanel } from "./voice/VoicePanel";
import { CronPanel } from "./cron/CronPanel";
import { ActivityPanel } from "./activity/ActivityPanel";
import { BrowserPanel } from "./browser/BrowserPanel";
import { LearnPanel } from "./learn/LearnPanel";
import { ReviewPanel } from "./review/ReviewPanel";
import { TasksPanel } from "./TasksPanel";
import { ProjectsPanel } from "./projects/ProjectsPanel";
import { useProjectsStore } from "../stores/projects-store";
import { LayoutGrid, ListChecks } from "lucide-react";
import { WidgetsPanel } from "./widgets/WidgetsPanel";
import { DocumentsPanel } from "./documents/DocumentsPanel";
import { CanvasesPanel } from "./documents/CanvasesPanel";
import { ReachSharePanel } from "./reach/ReachSharePanel";

interface Props {
	projectPath: string | null;
}

/** Panels that render their own header; avoid stacking two titles. */
const PANELS_WITH_OWN_HEADER = new Set<RightSidebarTab>([
	"review",
	"files",
	"office",
	"cron",
	"activity",
	"learn",
	"tasks",
	"projects",
]);

const TABS: {
	id: RightSidebarTab;
	label: string;
	short: string;
	icon: typeof GitBranch;
}[] = [
	{ id: "review", label: "Review changes", short: "Review", icon: FileDiff },
	{ id: "files", label: "Files", short: "Files", icon: FileText },
	{ id: "tasks", label: "Running tasks", short: "Tasks", icon: ListTodo },
	{ id: "projects", label: "Durable projects", short: "Projects", icon: ListChecks },
	{ id: "browser", label: "Browser", short: "Web", icon: Globe },
	{ id: "office", label: "Office", short: "Office", icon: CalendarClock },
	{ id: "voice", label: "Voice call", short: "Voice", icon: PhoneCall },
	{ id: "cron", label: "Scheduled", short: "Schedule", icon: AlarmClock },
	{ id: "activity", label: "Decisions", short: "Log", icon: Inbox },
	{ id: "learn", label: "Learning", short: "Learn", icon: GraduationCap },
	{ id: "widgets", label: "Widgets", short: "Widgets", icon: LayoutGrid },
	{ id: "documents", label: "Documents", short: "Docs", icon: FileText },
	{ id: "canvases", label: "Canvas boards", short: "Canvas", icon: LayoutGrid },
	{ id: "share", label: "Roam & Share", short: "Share", icon: Globe },
];

export function RightSidebar({ projectPath }: Props) {
	const { rightSidebarTab, setRightSidebarTab, selectedArtifactPath, rightSidebarWidth, setRightSidebarWidth } =
		useUiStore();
	const attention = useActivityAttentionCount();
	const pendingProjects = useProjectsStore((s) => s.projects.reduce((count, project) => count + project.pending.length, 0));
	const runningProjects = useProjectsStore((s) => s.projects.filter((project) => project.status === "running").length);
	const callActive = useVoiceCallStore((s) => s.active);
	const officeCallActive = useHuddleCallStore((s) => s.active);
	const activeLabel = TABS.find(({ id }) => id === rightSidebarTab)?.label ?? "";

	// The review needs room for a change tree beside a diff; the browser needs
	// room for a page. Widen once when either tab opens (the user can always
	// resize back).
	useEffect(() => {
		if (rightSidebarTab === "browser" && rightSidebarWidth < 420) {
			setRightSidebarWidth(480);
		}
		if (rightSidebarTab === "review" && rightSidebarWidth < 440) {
			setRightSidebarWidth(472);
		}
		if (rightSidebarTab === "projects" && rightSidebarWidth < 360) {
			setRightSidebarWidth(380);
		}
	}, [rightSidebarTab, rightSidebarWidth, setRightSidebarWidth]);

	return (
		<div
			className={`flex h-full w-full flex-col shadow-card ${
				rightSidebarTab === "browser" ? "bg-transparent" : "bg-pi-surface"
			}`}
		>
			{/* Horizontal tab strip: Review leads, the rest are a quiet row. */}
			<div
				role="tablist"
				aria-label="Right sidebar panels"
				className="flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-pi-border bg-pi-surface px-2 pt-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
			>
				{TABS.map(({ id, label, short, icon: Icon }) => {
					const active = rightSidebarTab === id;
					return (
						<button
							key={id}
							role="tab"
							aria-selected={active}
							title={label}
							onClick={() => {
								triggerHaptic("selection");
								setRightSidebarTab(id);
							}}
							className={`relative flex shrink-0 cursor-pointer items-center gap-1 border-b-[1.5px] px-1.5 pb-1.5 pt-0.5 text-2xs transition-hover focus-visible:outline-none ${
								active
									? "border-pi-accent text-pi-text"
									: "border-transparent text-pi-text-muted hover:text-pi-text-secondary"
							}`}
						>
							<Icon className="h-3 w-3" aria-hidden />
							{short}
							{id === "voice" && callActive && !active && (
								<span className="absolute right-0.5 top-0 h-1 w-1 animate-pulse rounded-full bg-rose-400" />
							)}
							{id === "office" && officeCallActive && !active && (
								<span className="absolute right-0.5 top-0 h-1 w-1 animate-pulse rounded-full bg-emerald-400" />
							)}
							{id === "projects" && runningProjects > 0 && pendingProjects === 0 && (
								<span
									className="h-1.5 w-1.5 animate-pulse rounded-full bg-pi-accent"
									aria-label={`${runningProjects} project${runningProjects === 1 ? "" : "s"} running`}
								/>
							)}
							{id === "projects" && pendingProjects > 0 && (
								<span
									className="flex h-3 min-w-3 items-center justify-center rounded-full bg-pi-accent px-0.5 font-mono text-4xs font-semibold leading-none text-pi-accent-foreground"
									aria-label={`${pendingProjects} project requests need attention`}
								>
									{pendingProjects > 9 ? "9+" : pendingProjects}
								</span>
							)}
							{id === "activity" && attention > 0 && (
								<span
									className="flex h-3 min-w-3 items-center justify-center rounded-full bg-pi-accent px-0.5 font-mono text-4xs font-semibold leading-none text-pi-accent-foreground"
									aria-label={`${attention} items need attention`}
								>
									{attention > 9 ? "9+" : attention}
								</span>
							)}
						</button>
					);
				})}
			</div>

			{/* Content: a slim active-panel header where the panel brings none. */}
			<div className="flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden">
				{rightSidebarTab !== "browser" && !PANELS_WITH_OWN_HEADER.has(rightSidebarTab) && (
					<div className="flex h-9 shrink-0 items-center border-b border-pi-border px-3">
						<span className="font-mono text-3xs uppercase tracking-[0.2em] text-pi-text-faint">
							{activeLabel}
						</span>
					</div>
				)}
				<div className="flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden">
					{rightSidebarTab === "review" && <ReviewPanel projectPath={projectPath} />}
					{rightSidebarTab === "files" &&
						(selectedArtifactPath ? (
							<ArtifactViewer projectPath={projectPath} path={selectedArtifactPath} />
						) : (
							<FileExplorer projectPath={projectPath} />
						))}
					{rightSidebarTab === "office" && <OfficePanel />}
					{rightSidebarTab === "voice" && <VoicePanel />}
					{rightSidebarTab === "cron" && <CronPanel />}
					{rightSidebarTab === "tasks" && <TasksPanel />}
					{rightSidebarTab === "projects" && <ProjectsPanel />}
					{rightSidebarTab === "activity" && <ActivityPanel />}
					{rightSidebarTab === "learn" && <LearnPanel />}
					{rightSidebarTab === "widgets" && <WidgetsPanel />}
					{rightSidebarTab === "documents" && <DocumentsPanel />}
					{rightSidebarTab === "canvases" && <CanvasesPanel />}
					{rightSidebarTab === "share" && <ReachSharePanel />}
					{rightSidebarTab === "browser" && (
						<BrowserPanel onClose={() => setRightSidebarTab("files")} />
					)}
				</div>
			</div>
		</div>
	);
}
