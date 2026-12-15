import { useEffect } from "react";
import { AlarmClock, CalendarClock, FileText, GitBranch, Globe, GraduationCap, Inbox, PhoneCall } from "lucide-react";
import { useUiStore, type RightSidebarTab } from "../stores/ui-store";
import { useActivityAttentionCount } from "../stores/activity-store";
import { useVoiceCallStore } from "../lib/voice-call";
import { useHuddleCallStore } from "../lib/huddle-call";
import { triggerHaptic } from "../lib/haptics";
import { ArtifactViewer } from "./panels/ArtifactViewer";
import { FileExplorer } from "./panels/FileExplorer";
import { GitPanel } from "./panels/GitPanel";
import { OfficePanel } from "./office/OfficePanel";
import { VoicePanel } from "./voice/VoicePanel";
import { CronPanel } from "./cron/CronPanel";
import { ActivityPanel } from "./activity/ActivityPanel";
import { BrowserPanel } from "./browser/BrowserPanel";
import { LearnPanel } from "./learn/LearnPanel";

interface Props {
	projectPath: string | null;
}

/** Panels that render their own header; avoid stacking two titles. */
const PANELS_WITH_OWN_HEADER = new Set<RightSidebarTab>([
	"files",
	"git",
	"office",
	"cron",
	"activity",
	"learn",
]);

const TABS: {
	id: RightSidebarTab;
	label: string;
	short: string;
	icon: typeof GitBranch;
}[] = [
	{ id: "files", label: "Files", short: "Files", icon: FileText },
	{ id: "git", label: "Git changes", short: "Git", icon: GitBranch },
	{ id: "browser", label: "Browser", short: "Web", icon: Globe },
	{ id: "office", label: "Office", short: "Office", icon: CalendarClock },
	{ id: "voice", label: "Voice call", short: "Voice", icon: PhoneCall },
	{ id: "cron", label: "Scheduled", short: "Schedule", icon: AlarmClock },
	{ id: "activity", label: "Decisions", short: "Log", icon: Inbox },
	{ id: "learn", label: "Learning", short: "Learn", icon: GraduationCap },
];

export function RightSidebar({ projectPath }: Props) {
	const { rightSidebarTab, setRightSidebarTab, selectedArtifactPath, rightSidebarWidth, setRightSidebarWidth } =
		useUiStore();
	const attention = useActivityAttentionCount();
	const callActive = useVoiceCallStore((s) => s.active);
	const officeCallActive = useHuddleCallStore((s) => s.active);
	const activeLabel = TABS.find(({ id }) => id === rightSidebarTab)?.label ?? "";

	// The browser needs more than the default 320px to be usable beside the
	// chat; widen once when the tab opens (the user can always resize back).
	useEffect(() => {
		if (rightSidebarTab === "browser" && rightSidebarWidth < 420) {
			setRightSidebarWidth(480);
		}
	}, [rightSidebarTab, rightSidebarWidth, setRightSidebarWidth]);

	return (
		<div
			className={`flex h-full w-full flex-row shadow-card ${
				rightSidebarTab === "browser" ? "bg-transparent" : "bg-pi-surface"
			}`}
		>
			{/* Vertical text rail: the sidebar's inner edge, mirroring the left
			    rail so both edges of the app read the same. */}
			<div
				role="tablist"
				aria-label="Right sidebar panels"
				aria-orientation="vertical"
				className="flex w-6 shrink-0 flex-col items-center gap-2 border-l border-pi-border bg-pi-surface py-3"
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
							className={`relative flex w-full cursor-pointer items-center justify-center px-1 py-1.5 transition-hover active-press focus-visible:shadow-focus focus-visible:outline-none ${
								active ? "text-pi-text" : "text-pi-text-faint hover:text-pi-text-muted"
							}`}
						>
							<span
								className="font-mono text-3xs uppercase tracking-[0.2em] [writing-mode:vertical-rl] rotate-180"
								aria-hidden
							>
								{short}
							</span>
							<Icon className="sr-only" aria-hidden />
							{id === "voice" && callActive && !active && (
								<span className="absolute right-0.5 top-1 h-1.5 w-1.5 animate-pulse rounded-full bg-rose-400" />
							)}
							{id === "office" && officeCallActive && !active && (
								<span className="absolute right-0.5 top-1 h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
							)}
							{id === "activity" && attention > 0 && (
								<span
									className="absolute right-0 top-0.5 flex h-3 min-w-3 items-center justify-center rounded-full bg-pi-accent px-0.5 text-[8px] font-semibold leading-none text-pi-accent-foreground"
									aria-label={`${attention} items need attention`}
								>
									{attention > 9 ? "9+" : attention}
								</span>
							)}
							{active && (
								<span className="absolute inset-y-1 right-0 w-px bg-pi-accent" />
							)}
						</button>
					);
				})}
			</div>

			{/* Content: a slim active-panel header (the browser brings its own
			    chrome), then the panel itself. */}
			<div className="flex min-w-0 flex-1 flex-col">
				{rightSidebarTab !== "browser" && !PANELS_WITH_OWN_HEADER.has(rightSidebarTab) && (
					<div className="flex h-9 shrink-0 items-center border-b border-pi-border px-3">
						<span className="font-mono text-3xs uppercase tracking-[0.2em] text-pi-text-faint">
							{activeLabel}
						</span>
					</div>
				)}
				<div className="flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden">
					{rightSidebarTab === "files" &&
						(selectedArtifactPath ? (
							<ArtifactViewer projectPath={projectPath} path={selectedArtifactPath} />
						) : (
							<FileExplorer projectPath={projectPath} />
						))}
					{rightSidebarTab === "git" && <GitPanel projectPath={projectPath} />}
					{rightSidebarTab === "office" && <OfficePanel />}
					{rightSidebarTab === "voice" && <VoicePanel />}
					{rightSidebarTab === "cron" && <CronPanel />}
					{rightSidebarTab === "activity" && <ActivityPanel />}
					{rightSidebarTab === "learn" && <LearnPanel />}
				{rightSidebarTab === "browser" && (
					<BrowserPanel onClose={() => setRightSidebarTab("files")} />
				)}
				</div>
			</div>
		</div>
	);
}