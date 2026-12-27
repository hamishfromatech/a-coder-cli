import { create } from "zustand";
import { moveBefore, moveToSlot } from "../lib/tab-order";

/** One open platform session tab. Platform tabs are independent of engine
 *  session files: the tab id is the platform session worker id. */
export interface PlatformTab {
	id: string;
	name: string;
	workspaceId?: string;
	workspaceName?: string;
	cwd?: string;
}

export interface PlatformTabsState {
	tabs: PlatformTab[];
	/** Ensure a platform session has an open tab; updates its metadata if it
	 *  already exists (without wiping a saved name with a blank fallback). */
	ensureTab: (tab: PlatformTab) => void;
	closeTab: (id: string) => void;
	renameTab: (id: string, name: string) => void;
	moveTab: (id: string, beforeId: string) => void;
	moveTabToIndex: (id: string, index: number) => void;
	clear: () => void;
}

export const usePlatformTabsStore = create<PlatformTabsState>((set) => ({
	tabs: [],
	ensureTab: (tab) =>
		set((state) => {
			const index = state.tabs.findIndex((entry) => entry.id === tab.id);
			const cleanName = tab.name.trim();
			if (index < 0) {
				return {
					tabs: [...state.tabs, { ...tab, name: cleanName || "Platform session" }],
				};
			}
			const existing = state.tabs[index];
			const next: PlatformTab = {
				...existing,
				...tab,
				name: cleanName || existing.name,
				...(tab.workspaceId !== undefined
					? { workspaceId: tab.workspaceId }
					: existing.workspaceId !== undefined
						? { workspaceId: existing.workspaceId }
						: {}),
				...(tab.workspaceName !== undefined
					? { workspaceName: tab.workspaceName }
					: existing.workspaceName !== undefined
						? { workspaceName: existing.workspaceName }
						: {}),
				...(tab.cwd !== undefined ? { cwd: tab.cwd } : existing.cwd !== undefined ? { cwd: existing.cwd } : {}),
			};
			const tabs = [...state.tabs];
			tabs[index] = next;
			return { tabs };
		}),
	closeTab: (id) =>
		set((state) => {
			if (!state.tabs.some((tab) => tab.id === id)) return state;
			return { tabs: state.tabs.filter((tab) => tab.id !== id) };
		}),
	renameTab: (id, name) =>
		set((state) => {
			const trimmed = name.trim();
			if (!trimmed) return state;
			return {
				tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, name: trimmed } : tab)),
			};
		}),
	moveTab: (id, beforeId) =>
		set((state) => {
			const tabs = moveBefore(state.tabs, (tab) => tab.id, id, beforeId);
			return tabs === state.tabs ? state : { tabs };
		}),
	moveTabToIndex: (id, index) =>
		set((state) => {
			const tabs = moveToSlot(state.tabs, (tab) => tab.id, id, index);
			return tabs === state.tabs ? state : { tabs };
		}),
	clear: () => set({ tabs: [] }),
}));
