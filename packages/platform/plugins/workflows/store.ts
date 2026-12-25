// Platform-backed task store for the Running tasks panel: `GET /api/tasks` gives the project's snapshot (this
// plugin's server facet resolves the project to its session) and the actions drive that session's task routes. No
// legacy desktop RPC or session store is used.

import type {
	SessionBackgroundProcessRecord,
	SessionSubAgentRecord,
	SessionWorkflowRunSummary,
} from "@earendil-works/a-coder-platform/v1/web";
import { create } from "zustand";
import * as tasksApi from "./api.ts";

/** Whether any task in the snapshot is still running (the panel ticks elapsed times and polls faster while it is). */
export function hasRunningTasks(state: {
	readonly subAgents: readonly SessionSubAgentRecord[];
	readonly backgroundProcesses: readonly SessionBackgroundProcessRecord[];
	readonly workflowRuns: readonly SessionWorkflowRunSummary[];
}): boolean {
	return (
		state.subAgents.some((agent) => agent.status === "running") ||
		state.backgroundProcesses.some((process) => process.status === "running") ||
		// A paused run is still in flight: it can be stopped, and its elapsed time is still shown.
		state.workflowRuns.some((run) => run.status === "running" || run.status === "paused")
	);
}

interface TasksState {
	/** The project the snapshot belongs to: the right sidebar's project path, null when no project is open. */
	project: string | null;
	/** The session that owns the snapshot; null when the project has no session yet. */
	session: string | null;
	subAgents: SessionSubAgentRecord[];
	backgroundProcesses: SessionBackgroundProcessRecord[];
	workflowRuns: SessionWorkflowRunSummary[];
	/** Why the last snapshot load failed, if it did; cleared by a successful one. */
	error: string | null;
	/** Reload the snapshot for `project` (a snapshot for a project the panel already left is dropped). */
	refresh: (project: string | null) => Promise<void>;
	/** Abort a running sub-agent. */
	killSubagent: (id: string) => Promise<void>;
	/** Start a settled sub-agent again; resolves with the new sub-agent's id. */
	rerunSubagent: (id: string) => Promise<string>;
	/** Drop a settled sub-agent record; false when it was unknown or still running. */
	removeSubagent: (id: string) => Promise<boolean>;
	/** Stop a running workflow run; false when it is unknown or already settled. */
	stopWorkflowRun: (id: string) => Promise<boolean>;
}

export const useTasksStore = create<TasksState>()((set, get) => {
	const sessionOf = (): string => {
		const session = get().session;
		if (session === null) throw new Error("No session is open for this project.");
		return session;
	};
	const reload = (): Promise<void> => get().refresh(get().project);
	return {
		project: null,
		session: null,
		subAgents: [],
		backgroundProcesses: [],
		workflowRuns: [],
		error: null,

		refresh: async (project) => {
			if (project === null || project === "") {
				set({ project, session: null, subAgents: [], backgroundProcesses: [], workflowRuns: [], error: null });
				return;
			}
			set({ project });
			try {
				const snapshot = await tasksApi.projectTasks(project);
				if (get().project !== project) return;
				set({
					session: snapshot.session,
					subAgents: [...snapshot.tasks.subAgents],
					backgroundProcesses: [...snapshot.tasks.backgroundProcesses],
					workflowRuns: [...snapshot.tasks.workflowRuns],
					error: null,
				});
			} catch (error) {
				if (get().project !== project) return;
				set({ error: error instanceof Error ? error.message : String(error) });
			}
		},

		killSubagent: async (id) => {
			await tasksApi.killSubagent(sessionOf(), id);
			await reload();
		},

		rerunSubagent: async (id) => {
			const newId = await tasksApi.rerunSubagent(sessionOf(), id);
			await reload();
			return newId;
		},

		removeSubagent: async (id) => {
			const removed = await tasksApi.removeSubagent(sessionOf(), id);
			await reload();
			return removed;
		},

		stopWorkflowRun: async (id) => {
			const stopped = await tasksApi.stopWorkflowRun(sessionOf(), id);
			await reload();
			return stopped;
		},
	};
});
