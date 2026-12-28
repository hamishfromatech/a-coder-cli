import { type ComponentType, useEffect, useState } from "react";
import {
	Check,
	Ellipsis,
	FileText,
	GitBranch,
	Globe,
	Inbox,
	LayoutGrid,
	ListChecks,
	Pin,
} from "lucide-react";
import { useUiStore, type RightSidebarTab } from "../stores/ui-store";
import { usePlatformSessionStore } from "../stores/platform-session-store";
import { useActivityAttentionCount } from "../stores/activity-store";
import { triggerHaptic } from "../lib/haptics";
import { ActivityPanel } from "./activity/ActivityPanel";
import { ProjectsPanel } from "./projects/ProjectsPanel";
import { useProjectsStore } from "../stores/projects-store";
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
	"activity",
	"projects",
]);

const TABS: {
	id: RightSidebarTab;
	label: string;
	short: string;
	icon: typeof GitBranch;
	order: number;
}[] = [
	{ id: "projects", label: "Durable projects", short: "Projects", icon: ListChecks, order: 40 },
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
	const platformSessionId = usePlatformSessionStore((s) => s.activeId);
	const [moreOpen, setMoreOpen] = useState(false);
	const [customizeOpen, setCustomizeOpen] = useState(false);
	const {
		rightSidebarTab,
		setRightSidebarTab,
		rightSidebarWidth,
		setRightSidebarWidth,
		rightSidebarPinnedTabs,
		setRightSidebarPinnedTabs,
		resetRightSidebarPinnedTabs,
	} = useUiStore();
	const attention = useActivityAttentionCount();
	const pendingProjects = useProjectsStore((s) => s.projects.reduce((count, project) => count + project.pending.length, 0));
	const runningProjects = useProjectsStore((s) => s.projects.filter((project) => project.status === "running").length);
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
	const knownIds = new Set(tabs.map((tab) => tab.id));
	const pinnedIds = new Set((rightSidebarPinnedTabs ?? []).filter((id) => knownIds.has(id)));
	const primaryTabs = tabs.filter((tab) => pinnedIds.has(tab.id));
	const overflowTabs = tabs.filter((tab) => !pinnedIds.has(tab.id));
	const activeOverflow = overflowTabs.find((tab) => tab.id === activeId);
	const stripTabs = activeOverflow ? [...primaryTabs, activeOverflow] : primaryTabs;
	const pluginIds = new Set(pluginPanels.map(({ value }) => value.id));
	const hasOwnHeader = PANELS_WITH_OWN_HEADER.has(activeId as RightSidebarTab) || pluginIds.has(activeId);
	const ActivePlugin = activeTab?.plugin?.component;
	const ActiveIcon = activeTab?.icon;

	useEffect(() => {
		setMoreOpen(false);
		setCustomizeOpen(false);
	}, [activeId]);

	useEffect(() => {
		if (!moreOpen) setCustomizeOpen(false);
	}, [moreOpen]);

	const togglePinnedTab = (id: string) => {
		const next = new Set(pinnedIds);
		if (next.has(id)) next.delete(id);
		else next.add(id);
		setRightSidebarPinnedTabs([...next]);
	};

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

	const renderTabStatus = (tab: SidebarTab) => {
		const { id } = tab;
		const Indicator = tab.plugin?.indicator;
		return (
			<>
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
				{Indicator && !(tab.id === activeId) && (
					<span className="ml-0.5 inline-flex items-center">
						<Indicator />
					</span>
				)}
			</>
		);
	};

	return (
		<div
			className={`flex h-full w-full flex-col shadow-card ${
				activeId === "browser" ? "bg-transparent" : "bg-pi-surface"
			}`}
		>
			{/* Compact tab strip: the daily panels live here, the rest stay one click away. */}
			<div className="relative flex shrink-0 items-center border-b border-pi-border bg-pi-surface px-2 pt-1.5">
				<div
					role="tablist"
					aria-label="Right sidebar panels"
					className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
				>
					{stripTabs.map((tab) => {
						const { id, label, short, icon: Icon } = tab;
						const active = activeId === id;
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
								{renderTabStatus(tab)}
							</button>
						);
					})}
				</div>

				{tabs.length > 0 && (
					<button
						type="button"
						aria-label="More right sidebar panels"
						aria-haspopup="menu"
						aria-expanded={moreOpen}
						title="More panels"
						onClick={() => {
							triggerHaptic("selection");
							setMoreOpen((open) => !open);
						}}
						className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-pi-sm transition-hover focus-visible:shadow-focus focus-visible:outline-none ${
							moreOpen || activeOverflow
								? "bg-pi-surface-raised text-pi-text"
								: "text-pi-text-muted hover:bg-pi-surface-raised hover:text-pi-text"
						}`}
					>
						<Ellipsis className="h-3.5 w-3.5" aria-hidden />
					</button>
				)}

				{moreOpen && (
					<>
						<button
							type="button"
							aria-label="Close panel menu"
							tabIndex={-1}
							className="fixed inset-0 z-popover cursor-default"
							onClick={() => setMoreOpen(false)}
						/>
						<div
							role="menu"
							aria-label={customizeOpen ? "Pin right sidebar tabs" : "More right sidebar panels"}
							className="absolute right-2 top-full z-popover mt-1 max-h-96 w-56 overflow-y-auto rounded-pi-lg border border-pi-border bg-pi-surface-overlay p-1 shadow-overlay"
						>
							{customizeOpen ? (
								<>
									<div className="flex items-center justify-between px-2 py-1.5">
										<span className="font-sans text-3xs font-semibold uppercase tracking-[0.14em] text-pi-text-faint">
											Pin tabs
										</span>
										<button
											type="button"
											onClick={() => resetRightSidebarPinnedTabs()}
											className="rounded px-1 py-0.5 text-2xs text-pi-text-muted transition-hover hover:bg-pi-surface-raised hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none"
										>
											Reset
										</button>
									</div>
									{tabs.map((tab) => {
										const { id, label, icon: Icon } = tab;
										const pinned = pinnedIds.has(id);
										return (
											<button
												key={id}
												type="button"
												role="menuitemcheckbox"
												aria-checked={pinned}
												onClick={() => {
													triggerHaptic("selection");
													togglePinnedTab(id);
												}}
												className={`flex w-full items-center gap-2 rounded-pi-sm px-2 py-1.5 text-left text-2xs transition-hover focus-visible:outline-none ${
													pinned
														? "text-pi-text"
														: "text-pi-text-muted hover:bg-pi-surface-raised hover:text-pi-text"
												}`}
											>
												{Icon && <Icon className="h-3 w-3 shrink-0" aria-hidden />}
												<span className="flex-1 truncate">{label}</span>
												{pinned && <Check className="h-3 w-3 shrink-0 text-pi-accent" aria-hidden />}
											</button>
										);
									})}
									<div className="mt-1 border-t border-pi-border pt-1">
										<button
											type="button"
											onClick={() => setCustomizeOpen(false)}
											className="flex w-full items-center gap-2 rounded-pi-sm px-2 py-1.5 text-left text-2xs text-pi-text-muted transition-hover hover:bg-pi-surface-raised hover:text-pi-text focus-visible:outline-none"
										>
											Back to panels
										</button>
									</div>
								</>
							) : (
								<>
									{overflowTabs.map((tab) => {
										const { id, label, icon: Icon } = tab;
										const active = activeId === id;
										return (
											<button
												key={id}
												type="button"
												role="menuitem"
												aria-current={active ? "true" : undefined}
												onClick={() => {
													setMoreOpen(false);
													triggerHaptic("selection");
													setRightSidebarTab(id as RightSidebarTab);
												}}
												className={`flex w-full items-center gap-2 rounded-pi-sm px-2 py-1.5 text-left text-2xs transition-hover focus-visible:outline-none ${
													active
														? "bg-pi-accent-soft text-pi-accent"
														: "text-pi-text-secondary hover:bg-pi-surface-raised hover:text-pi-text"
												}`}
											>
												{Icon && <Icon className="h-3 w-3 shrink-0" aria-hidden />}
												<span className="flex-1 truncate">{label}</span>
												{renderTabStatus(tab)}
											</button>
										);
									})}
									{overflowTabs.length === 0 && (
										<p className="px-2 py-2 text-2xs text-pi-text-faint">Every panel is pinned.</p>
									)}
									<div className="mt-1 border-t border-pi-border pt-1">
										<button
											type="button"
											role="menuitem"
											onClick={() => setCustomizeOpen(true)}
											className="flex w-full items-center gap-2 rounded-pi-sm px-2 py-1.5 text-left text-2xs text-pi-text-secondary transition-hover hover:bg-pi-surface-raised hover:text-pi-text focus-visible:outline-none"
										>
											<Pin className="h-3 w-3 shrink-0" aria-hidden />
											<span className="flex-1">Customize pinned tabs</span>
										</button>
									</div>
								</>
							)}
						</div>
					</>
				)}
			</div>

			{/* Content: a slim active-panel header where the panel brings none. */}
			<div className="flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden">
				{activeId !== "browser" && !hasOwnHeader && (
					<div className="flex h-10 shrink-0 items-center gap-2 border-b border-pi-border bg-pi-surface px-3">
						{ActiveIcon && <ActiveIcon className="h-3.5 w-3.5 text-pi-text-muted" aria-hidden />}
						<span className="font-sans text-xs font-semibold text-pi-text">{activeLabel}</span>
					</div>
				)}
				<div className="flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden">
					{ActivePlugin ? (
						<ActivePlugin projectPath={projectPath} sessionId={platformSessionId} />
					) : (
						<>
							{activeId === "projects" && <ProjectsPanel />}
							{activeId === "activity" && <ActivityPanel />}
							{activeId === "widgets" && <WidgetsPanel />}
							{activeId === "documents" && <DocumentsPanel />}
							{activeId === "canvases" && <CanvasesPanel />}
							{activeId === "share" && <ReachSharePanel />}
						</>
					)}
				</div>
			</div>
		</div>
	);
}
