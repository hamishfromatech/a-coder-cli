// Platform routes for the Running tasks panel. The snapshot comes from this plugin's server facet (`GET /api/tasks`),
// which resolves the panel's project to its live session; the actions go to the session plugin's routes for that
// session, where the work actually runs.

import { platformRequest } from "@earendil-works/a-coder-platform/v1/web";
import type { SessionSubAgentRecord, SessionTasksSnapshot } from "@earendil-works/a-coder-platform/v1/web";

/** A project's tasks: the session they belong to (null when the project has no session yet) and its snapshot. */
export type ProjectTasks = {
	readonly session: string | null;
	readonly tasks: SessionTasksSnapshot;
};

async function tasksJson<T>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<T> {
	const response = await platformRequest<T>(method, path, body);
	if (response.status < 200 || response.status >= 300) {
		const raw = response.body;
		let reason: unknown;
		if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
			const record = raw as { readonly message?: unknown; readonly error?: unknown };
			reason = record.message ?? record.error;
		}
		throw new Error(typeof reason === "string" && reason !== "" ? reason : `Tasks request failed (${response.status})`);
	}
	return response.body;
}

/** The task snapshot of the session that runs the project at `cwd`. */
export async function projectTasks(cwd: string): Promise<ProjectTasks> {
	return await tasksJson<ProjectTasks>("GET", `/api/tasks?cwd=${encodeURIComponent(cwd)}`);
}

/** Abort a running sub-agent; resolves with the record the session marked as stopped. */
export async function killSubagent(session: string, id: string): Promise<SessionSubAgentRecord> {
	const result = await tasksJson<{ readonly subagent: SessionSubAgentRecord }>(
		"POST",
		`/api/sessions/${encodeURIComponent(session)}/subagents/${encodeURIComponent(id)}/kill`,
	);
	return result.subagent;
}

/** Start a settled sub-agent again from the parameters its first run kept; resolves with the new id. */
export async function rerunSubagent(session: string, id: string): Promise<string> {
	const result = await tasksJson<{ readonly id: string }>(
		"POST",
		`/api/sessions/${encodeURIComponent(session)}/subagents/${encodeURIComponent(id)}/rerun`,
	);
	return result.id;
}

/** Drop a settled sub-agent record from the session's store; false when it was unknown or still running. */
export async function removeSubagent(session: string, id: string): Promise<boolean> {
	const result = await tasksJson<{ readonly removed: boolean }>(
		"DELETE",
		`/api/sessions/${encodeURIComponent(session)}/subagents/${encodeURIComponent(id)}`,
	);
	return result.removed;
}

/** Stop a running workflow run; false when it is unknown or already settled. */
export async function stopWorkflowRun(session: string, id: string): Promise<boolean> {
	const result = await tasksJson<{ readonly stopped: boolean }>(
		"POST",
		`/api/sessions/${encodeURIComponent(session)}/workflow-runs/${encodeURIComponent(id)}/stop`,
	);
	return result.stopped;
}
