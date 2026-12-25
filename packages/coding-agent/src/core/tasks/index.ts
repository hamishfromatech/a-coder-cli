/**
 * Session task state: the sub-agents, background bash processes and workflow runs a session currently owns, plus the
 * stop/rerun/dismiss actions a task viewer drives.
 *
 * The state itself stays where the work runs: sub-agents in the `AgentSession`, background processes in the
 * process-wide background-process store and workflow runs in the workflow registry. This module is the one place that
 * reads that state as a snapshot and applies the actions, so the platform session worker (and its HTTP routes) and
 * the legacy RPC mode act on exactly the same records.
 */

import type { AgentSession } from "../agent-session.ts";
import type { InProcessSubAgentRecord, SubAgentProgressEvent } from "../extensions/types.ts";
import { type BackgroundProcessRecord, getBackgroundProcesses } from "../stores/background-process-store.ts";
import { getWorkflowRunSummaries, stopWorkflowRun, type WorkflowRunSummary } from "../workflows/registry.ts";

export type { BackgroundProcessRecord, InProcessSubAgentRecord, SubAgentProgressEvent, WorkflowRunSummary };

/** One session's live tasks: what the Running tasks panel renders. */
export type SessionTasksSnapshot = {
	readonly subAgents: InProcessSubAgentRecord[];
	readonly backgroundProcesses: BackgroundProcessRecord[];
	readonly workflowRuns: WorkflowRunSummary[];
};

/**
 * A session's current tasks. Background processes and workflow runs are process-wide registries (one session worker
 * per process), so they are reported even for a session whose AgentSession has not been loaded yet; sub-agents need
 * the session and are empty without one.
 */
export function sessionTasksSnapshot(session: AgentSession | undefined): SessionTasksSnapshot {
	return {
		subAgents: session === undefined ? [] : session.listSubAgents(),
		backgroundProcesses: getBackgroundProcesses(),
		workflowRuns: getWorkflowRunSummaries(),
	};
}

/** Abort a running sub-agent; undefined when the session knows no such record. */
export function killSessionSubAgent(session: AgentSession, id: string): InProcessSubAgentRecord | undefined {
	return session.killSubAgent(id, "user");
}

/** Drop a settled sub-agent record from the session's store. */
export function removeSessionSubAgent(session: AgentSession, id: string): boolean {
	return session.removeSubAgent(id);
}

/**
 * Start a settled sub-agent again from the parameters its first run kept (prompt, tools, model, isolation, team).
 * Throws when the id is unknown, the record is still running or nothing recorded its prompt.
 */
export function rerunSessionSubAgent(session: AgentSession, id: string): { readonly id: string } {
	const record = session.listSubAgents().find((entry) => entry.id === id);
	if (record === undefined) throw new Error(`Unknown sub-agent: ${id}`);
	if (record.status === "running") throw new Error("Sub-agent is still running. Stop it before rerunning.");
	const prompt = record.prompt ?? record.goal;
	if (!prompt) throw new Error("No prompt recorded for this sub-agent.");
	const model = record.model
		? record.modelProvider
			? session.modelRegistry.find(record.modelProvider, record.model)
			: session.modelRegistry.getAll().find((entry) => entry.id === record.model)
		: undefined;
	const rerunId = `${record.agentType}-rerun-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
	session.runSubAgentBackground({
		id: rerunId,
		agentType: record.agentType,
		prompt,
		systemPrompt: record.systemPrompt,
		tools: record.tools,
		disallowedTools: record.disallowedTools,
		maxTurns: record.maxTurns,
		model,
		detached: record.detached,
		isolation: record.isolation,
		name: record.teammateName,
		teamName: record.teamName,
	});
	return { id: rerunId };
}

/** Stop a running workflow run; false when it is unknown or already settled. */
export function stopSessionWorkflowRun(runId: string): boolean {
	return stopWorkflowRun(runId);
}
