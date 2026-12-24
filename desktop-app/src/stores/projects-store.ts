/**
 * Durable projects store — long-running project records, parked approvals and
 * questions (the inbox), and the attached project's transcript. Fed by the
 * engine's project_update / project_activity events and project_list/get.
 */

import { create } from "zustand";
import * as rpc from "../lib/rpc";
import type { ProjectStartInput, ProjectSummary, ProjectTranscriptEntry } from "../lib/rpc";

interface ProjectsState {
	projects: ProjectSummary[];
	/** Project the panel is attached to (its transcript is open), if any. */
	selectedId: string | null;
	detail: ProjectSummary | null;
	entries: ProjectTranscriptEntry[];
	loading: boolean;
	/** Project whose run request is in flight, for disabling its Run button. */
	busyId: string | null;
	error: string | null;
	loadedAt: number | null;

	refresh: () => Promise<void>;
	applyProjects: (projects: ProjectSummary[]) => void;
	applyActivity: (projectId: string, entries: ProjectTranscriptEntry[]) => void;
	/** Attach to a project: fetch its summary and transcript and subscribe to its updates. */
	select: (projectId: string | null) => Promise<void>;
	refreshDetail: (projectId?: string) => Promise<void>;
	start: (input: ProjectStartInput) => Promise<string | null>;
	run: (projectId: string, prompt?: string, maxRounds?: number) => Promise<void>;
	answer: (projectId: string, key: string, answer: { allow?: boolean; text?: string }) => Promise<void>;
	stop: (projectId: string) => Promise<void>;
	remove: (projectId: string) => Promise<void>;
}

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export const useProjectsStore = create<ProjectsState>((set, get) => ({
	projects: [],
	selectedId: null,
	detail: null,
	entries: [],
	loading: false,
	busyId: null,
	error: null,
	loadedAt: null,

	refresh: async () => {
		try {
			const { projects } = await rpc.projectList();
			set((state) => ({
				projects,
				detail: state.selectedId ? (projects.find((p) => p.id === state.selectedId) ?? state.detail) : null,
				error: null,
				loadedAt: Date.now(),
			}));
		} catch (error) {
			set({ error: message(error) });
		}
	},

	applyProjects: (projects) =>
		set((state) => {
			const selected = state.selectedId;
			if (!selected) return { projects, error: null, loadedAt: Date.now() };
			const updated = projects.find((p) => p.id === selected) ?? null;
			if (!updated) {
				// The attached project was removed (or is not visible yet).
				return { projects, detail: null, entries: [], error: null, loadedAt: Date.now() };
			}
			return { projects, detail: updated, error: null, loadedAt: Date.now() };
		}),

	applyActivity: (projectId, entries) =>
		set((state) => (state.selectedId === projectId ? { entries } : {})),

	select: async (projectId) => {
		const previous = get().selectedId;
		if (previous && previous !== projectId) void rpc.projectUnsubscribe(previous).catch(() => {});
		if (!projectId) {
			set({ selectedId: null, detail: null, entries: [], loading: false });
			return;
		}
		set({ selectedId: projectId, loading: true, error: null });
		try {
			const { project, entries } = await rpc.projectGet(projectId, 200);
			if (get().selectedId !== projectId) return;
			set({ detail: project, entries, loading: false, error: null });
			void rpc.projectSubscribe(projectId).catch(() => {});
		} catch (error) {
			if (get().selectedId !== projectId) return;
			set({ loading: false, error: message(error) });
		}
	},

	refreshDetail: async (projectId) => {
		const id = projectId ?? get().selectedId;
		if (!id) return;
		try {
			const { project, entries } = await rpc.projectGet(id, 200);
			if (get().selectedId !== id) return;
			set({ detail: project, entries, error: null });
		} catch {
			// A background refresh failure keeps the last good view.
		}
	},

	start: async (input) => {
		try {
			const { project } = await rpc.projectStart(input);
			set({ error: null });
			await get().refresh();
			await get().select(project.id);
			return project.id;
		} catch (error) {
			set({ error: message(error) });
			return null;
		}
	},

	run: async (projectId, prompt, maxRounds) => {
		set({ busyId: projectId, error: null });
		let failure: string | null = null;
		try {
			await rpc.projectRun(projectId, prompt, maxRounds);
		} catch (error) {
			failure = message(error);
		} finally {
			set({ busyId: null });
			await get().refresh();
			if (get().selectedId === projectId) await get().refreshDetail(projectId);
			if (failure) set({ error: failure });
		}
	},

	answer: async (projectId, key, answer) => {
		let failure: string | null = null;
		try {
			await rpc.projectAnswer(projectId, key, answer);
		} catch (error) {
			failure = message(error);
		} finally {
			await get().refresh();
			if (get().selectedId === projectId) await get().refreshDetail(projectId);
			set({ error: failure });
		}
	},

	stop: async (projectId) => {
		let failure: string | null = null;
		try {
			await rpc.projectStop(projectId);
		} catch (error) {
			failure = message(error);
		} finally {
			await get().refresh();
			set({ error: failure });
		}
	},

	remove: async (projectId) => {
		let failure: string | null = null;
		try {
			await rpc.projectRemove(projectId);
			if (get().selectedId === projectId) {
				set({ selectedId: null, detail: null, entries: [] });
			}
		} catch (error) {
			failure = message(error);
		} finally {
			await get().refresh();
			set({ error: failure });
		}
	},
}));
