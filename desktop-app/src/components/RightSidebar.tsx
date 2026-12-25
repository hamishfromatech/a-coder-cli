import { type ComponentType, useEffect } from "react";
import {
	CalendarClock,
	FileDiff,
	FileText,
	GitBranch,
	Globe,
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
import { ActivityPanel } from "./activity/ActivityPanel";
import { BrowserPanel } from "./browser/BrowserPanel";
import { ReviewPanel } from "./review/ReviewPanel";
import { TasksPanel } from "./TasksPanel";
import { ProjectsPanel } from "./projects/ProjectsPanel";
import { useProjectsStore } from "../stores/projects-store";
import { LayoutGrid, ListChecks } from "lucide-react";
import { useRightSidebarPanels } from "../extensions";
import type { RightSidebarPanelEntry } from "../extensions/contracts";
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
	"activity",
	"tasks",
	"projects",
]);

const TABS: {
	id: RightSidebarTab;
	label: string;
	short: string;
	icon: typeof GitBranch;
	order: number;
}[] = [
	{ id: "review", label: "Review changes", short: "Review", icon: FileDiff, order: 10 },
	{ id: "files", label: "Files", short: "Files", icon: FileText, order: 20 },
	{ id: "tasks", label: "Running tasks", short: "Tasks", icon: ListTodo, order: 30 },
	{ id: "projects", label: "Durable projects", short: "Projects", icon: ListChecks, order: 40 },
	{ id: "browser", label: "Browser", short: "Web", icon: Globe, order: 50 },
	{ id: "office", label: "Office", short: "Office", icon: CalendarClock, order: 60 },
	{ id: "voice", label: "Voice call", short: "Voice", icon: PhoneCall, order: 70 },
	{ id: "activity", label: "Decisions", short: "Log", icon: Inbox, order: 90 },
	{ id: "widgets", label: "Widgets", short: "Widgets", icon: LayoutGrid, order: 110 },
	{ id: "documents", label: "Documents", short: "Docs", icon: FileText, order: 120 },
	{ id: "canvases", label: "Canvas boards", short: "Canvas", icon: LayoutGrid, order: 130 },
	{ id: "share", label: "Roam & Share", short: "Share", icon: Globe, order: 140 },
];

interface SidebarTab {
	readonly id: string;
	readonly label: string;
	readonly short: string;
	readonly icon?: ComponentType<{ readonly className?: string; readonly "aria-hidden"?: boolean }>;
	readonly order: number;
	readonly plugin?: RightSidebarPanelEntry;
	readonly staticTab?: (typeof TABS)[number];
}

export function RightSidebar({ projectPath }: Props) {
	const { rightSidebarTab, setRightSidebarTab, selectedArtifactPath, rightSidebarWidth, setRightSidebarWidth } =
		useUiStore();
	const attention = useActivityAttentionCount();
	const pendingProjects = useProjectsStore((s) => s.projects.reduce((count, project) => count + project.pending.length, 0));
	const runningProjects = useProjectsStore((s) => s.projects.filter((project) => project.status === "running").length);
	const callActive = useVoiceCallStore((s) => s.active);
	const officeCallActive = useHuddleCallStore((s) => s.active);
	const pluginPanels = useRightSidebarPanels();
	const byId = new Map<string, SidebarTab>();
	for (const tab of TABS) {
		byId.set(tab.id, {
			id: tab.id,
			label: tab.label,
			short: tab.short,
			icon: tab.icon,
			order: tab.order,
			staticTab: tab,
		});
	}
	for (const { value } of pluginPanels) {
		const existing = byId.get(value.id);
		byId.set(value.id, {
			id: value.id,
			label: value.title,
			short: value.short ?? value.title,
			icon: value.icon,
			order: value.order ?? existing?.order ?? 100,
			plugin: value,
		});
	}
	const tabs = [...byId.values()].sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
	const activeId = tabs.some((tab) => tab.id === rightSidebarTab) ? rightSidebarTab : (tabs[0]?.id ?? "files");
	const activeTab = tabs.find((tab) => tab.id === activeId);
	const activeLabel = activeTab?.label ?? "";
	const pluginIds = new Set(pluginPanels.map(({ value }) => value.id));
	const hasOwnHeader = PANELS_WITH_OWN_HEADER.has(activeId as RightSidebarTab) || pluginIds.has(activeId);
	const ActivePlugin = activeTab?.plugin?.component;

	// The review needs room for a change tree beside a diff; the browser needs
	// room for a page. Widen once when either tab opens (the user can always
	// resize back).
	useEffect(() => {
		if (activeId === "browser" && rightSidebarWidth < 420) {
			setRightSidebarWidth(480);
		}
		if (activeId === "review" && rightSidebarWidth < 440) {
			setRightSidebarWidth(472);
		}
		if (activeId === "projects" && rightSidebarWidth < 360) {
			setRightSidebarWidth(380);
		}
	}, [activeId, rightSidebarWidth, setRightSidebarWidth]);

	return (
		<div
			className={`flex h-full w-full flex-col shadow-card ${
				activeId === "browser" ? "bg-transparent" : "bg-pi-surface"
			}`}
		>
			{/* Horizontal tab strip: Review leads, the rest are a quiet row. */}
			<div
				role="tablist"
				aria-label="Right sidebar panels"
				className="flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-pi-border bg-pi-surface px-2 pt-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
			>
				{tabs.map((tab) => {
					const { id, label, short, icon: Icon } = tab;
					const active = activeId === id;
					const Indicator = tab.plugin?.indicator;
					return (
						<button
							key={id}
							role="tab"
							aria-selected={active}
							title={label}
							onClick={() => {
								triggerHaptic("selection");
								setRightSidebarTab(id as RightSidebarTab);
							}}
							className={`relative flex shrink-0 cursor-pointer items-center gap-1 border-b-[1.5px] px-1.5 pb-1.5 pt-0.5 text-2xs transition-hover focus-visible:outline-none ${
								active
									? "border-pi-accent text-pi-text"
									: "border-transparent text-pi-text-muted hover:text-pi-text-secondary"
							}`}
						>
							{Icon && <Icon className="h-3 w-3" aria-hidden />}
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
							{Indicator && !active && (
								<span className="ml-0.5 inline-flex items-center">
									<Indicator />
								</span>
							)}
						</button>
					);
				})}
			</div>

			{/* Content: a slim active-panel header where the panel brings none. */}
			<div className="flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden">
				{activeId !== "browser" && !hasOwnHeader && (
					<div className="flex h-9 shrink-0 items-center border-b border-pi-border px-3">
						<span className="font-mono text-3xs uppercase tracking-[0.2em] text-pi-text-faint">
							{activeLabel}
						</span>
					</div>
				)}
				<div className="flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden">
					{ActivePlugin ? (
						<ActivePlugin projectPath={projectPath} />
					) : (
						<>
							{activeId === "review" && <ReviewPanel projectPath={projectPath} />}
							{activeId === "files" &&
								(selectedArtifactPath ? (
									<ArtifactViewer projectPath={projectPath} path={selectedArtifactPath} />
								) : (
									<FileExplorer projectPath={projectPath} />
								))}
							{activeId === "office" && <OfficePanel />}
							{activeId === "voice" && <VoicePanel />}
							{activeId === "tasks" && <TasksPanel />}
							{activeId === "projects" && <ProjectsPanel />}
							{activeId === "activity" && <ActivityPanel />}
							{activeId === "widgets" && <WidgetsPanel />}
							{activeId === "documents" && <DocumentsPanel />}
							{activeId === "canvases" && <CanvasesPanel />}
							{activeId === "share" && <ReachSharePanel />}
							{activeId === "browser" && (
								<BrowserPanel onClose={() => setRightSidebarTab("files")} />
							)}
						</>
					)}
				</div>
			</div>
		</div>
	);
}
