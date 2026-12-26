import { create } from "zustand";
import { persist } from "zustand/middleware";

export type RightSidebarTab =
	| "review"
	| "files"
	| "tasks"
	| "projects"
	| "office"
	| "cron"
	| "activity"
	| "browser"
	| "voice"
	| "learn"
	| "widgets"
	| "documents"
	| "canvases"
	| "share";
export type ArtifactViewMode = "raw" | "preview";
export type InterfaceMode = "simple" | "advanced" | "ide";

/** Default pinned right-sidebar panels; users can pin/unpin any panel. */
export const DEFAULT_RIGHT_SIDEBAR_PINNED_TABS: readonly string[] = [
	"review",
	"files",
	"tasks",
	"projects",
];

/** The left sidebar's active section; the rail switches it. */
export type LeftSidebarSection = "sessions" | "projects";

export interface UiState {
	leftSidebarOpen: boolean;
	leftSidebarSection: LeftSidebarSection;
	leftSidebarWidth: number;
	rightSidebarOpen: boolean;
	rightSidebarWidth: number;
	rightSidebarTab: RightSidebarTab;
	/** Tab ids pinned in the right sidebar strip; unpinned tabs live in the More menu. */
	rightSidebarPinnedTabs: string[];
	interfaceMode: InterfaceMode;

	selectedArtifactPath: string | null;
	/** Lesson opened from a Learn card; the Learn panel renders it. */
	selectedLessonPath: string | null;
	/** Canvas opened by the agent or panel; the Canvas panel renders it. */
	selectedCanvasId: string | null;
	selectedArtifactViewMode: ArtifactViewMode;

	setLeftSidebarOpen: (open: boolean) => void;
	setLeftSidebarSection: (section: LeftSidebarSection) => void;
	setLeftSidebarWidth: (width: number) => void;
	setRightSidebarOpen: (open: boolean) => void;
	setRightSidebarWidth: (width: number) => void;
	setRightSidebarTab: (tab: RightSidebarTab) => void;
	setRightSidebarPinnedTabs: (tabIds: string[]) => void;
	resetRightSidebarPinnedTabs: () => void;
	setInterfaceMode: (mode: InterfaceMode) => void;
	setSelectedArtifactPath: (path: string | null) => void;
	setSelectedLessonPath: (path: string | null) => void;
	setSelectedCanvasId: (canvasId: string | null) => void;
	openCanvas: (canvasId: string) => void;
	setSelectedArtifactViewMode: (mode: ArtifactViewMode) => void;
	toggleLeftSidebar: () => void;
	toggleRightSidebar: () => void;
	toggleInterfaceMode: () => void;
}

export const useUiStore = create<UiState>()(
	persist(
		(set, get) => ({
			leftSidebarOpen: true,
			leftSidebarSection: "sessions" as LeftSidebarSection,
			leftSidebarWidth: 272,
			rightSidebarOpen: false,
			rightSidebarWidth: 320,
			rightSidebarTab: "files",
			rightSidebarPinnedTabs: [...DEFAULT_RIGHT_SIDEBAR_PINNED_TABS],
			interfaceMode: "advanced",

			selectedArtifactPath: null,
			selectedLessonPath: null,
			selectedCanvasId: null,
			selectedArtifactViewMode: "preview",

			setLeftSidebarOpen: (open) => set({ leftSidebarOpen: open }),
			setLeftSidebarSection: (leftSidebarSection) => set({ leftSidebarSection, leftSidebarOpen: true }),
			setLeftSidebarWidth: (leftSidebarWidth) => set({ leftSidebarWidth }),
			setRightSidebarOpen: (open) => set({ rightSidebarOpen: open }),
			setRightSidebarWidth: (width) => set({ rightSidebarWidth: width }),
			setRightSidebarTab: (tab) => set({ rightSidebarTab: tab, rightSidebarOpen: true }),
			setRightSidebarPinnedTabs: (tabIds) =>
				set({ rightSidebarPinnedTabs: [...new Set(tabIds.filter((id) => typeof id === "string" && id !== ""))] }),
			resetRightSidebarPinnedTabs: () =>
				set({ rightSidebarPinnedTabs: [...DEFAULT_RIGHT_SIDEBAR_PINNED_TABS] }),
			setInterfaceMode: (interfaceMode) => set({ interfaceMode }),
			setSelectedArtifactPath: (path) => set({ selectedArtifactPath: path }),
			setSelectedLessonPath: (path) =>
				set(
					path
						? { selectedLessonPath: path, rightSidebarTab: "learn", rightSidebarOpen: true }
						: { selectedLessonPath: null },
				),
			setSelectedCanvasId: (canvasId) => set({ selectedCanvasId: canvasId }),
			openCanvas: (canvasId) =>
				set({ selectedCanvasId: canvasId, rightSidebarTab: "canvases", rightSidebarOpen: true }),
			setSelectedArtifactViewMode: (mode) => set({ selectedArtifactViewMode: mode }),
			toggleLeftSidebar: () => set({ leftSidebarOpen: !get().leftSidebarOpen }),
			toggleRightSidebar: () => set({ rightSidebarOpen: !get().rightSidebarOpen }),
			toggleInterfaceMode: () =>
				set({ interfaceMode: get().interfaceMode === "simple" ? "advanced" : "simple" }),
		}),
		{
			name: "a-coder-desktop-ui",
			version: 1,
			migrate: (persisted) => {
				const state = (persisted ?? {}) as Partial<UiState>;
				// Older persisted states used tabs like "html" / "markdown" that no longer exist.
				// Check against the real union rather than a hand-maintained subset: this whitelist
				// knew only files/git/activity, so the next version bump would have reset every user
				// with the office, browser, voice or learn tab open back to Files on first run.
				// Git changes merged into Review; old persisted states land there.
				if (state.rightSidebarTab === ("git" as string)) {
					state.rightSidebarTab = "review" as RightSidebarTab;
				}
				const validTabs = new Set<RightSidebarTab>([
					"review",
					"files",
					"tasks",
					"office",
					"cron",
					"activity",
					"browser",
					"voice",
					"learn",
				]);
				if (state.rightSidebarTab && !validTabs.has(state.rightSidebarTab)) {
					state.rightSidebarTab = "files";
				}
				return state as UiState;
			},
			partialize: (state) => ({
				leftSidebarOpen: state.leftSidebarOpen,
				leftSidebarSection: state.leftSidebarSection,
				leftSidebarWidth: state.leftSidebarWidth,
				rightSidebarOpen: state.rightSidebarOpen,
				rightSidebarWidth: state.rightSidebarWidth,
				rightSidebarTab: state.rightSidebarTab,
				rightSidebarPinnedTabs: state.rightSidebarPinnedTabs,
				interfaceMode: state.interfaceMode,
			}),
		},
	),
);
