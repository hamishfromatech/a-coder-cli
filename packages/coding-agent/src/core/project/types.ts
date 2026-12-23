/**
 * Durable project runs: a project the agent plans (typically in plan mode) and
 * then executes as a long-running durable conversation that survives restarts,
 * parks for human input, and respects a budget.
 */

import type { ModelThinkingLevel } from "@earendil-works/pi-ai";

export type ProjectStatus = "idle" | "running" | "waiting" | "done" | "paused" | "failed" | "stopped";

/** Whether a plan needs a long-running durable project or fits one session. */
export type ProjectFitRecommendation = "quick_session" | "long_running_project" | "unclear";

export type ProjectBudgetTier = "small" | "medium" | "large";

/** Caps enforced by the project supervisor across runs. */
export interface ProjectBudget {
	/** Supervisor continuations allowed in one `run()` call. */
	readonly maxRounds?: number;
	/** Total input + output tokens across the project. */
	readonly maxTokens?: number;
	/** Total model cost in USD. */
	readonly maxCostUsd?: number;
	/** Wall-clock deadline (epoch ms); checked between rounds. */
	readonly deadline?: number;
}

export interface ProjectUsage {
	rounds: number;
	inputTokens: number;
	outputTokens: number;
	costUsd: number;
}

/** Decision-model (or local heuristic) verdict on whether a plan needs a durable project. */
export interface ProjectFitAssessment {
	readonly recommendation: ProjectFitRecommendation;
	/** Probability of the recommendation (0..1). */
	readonly confidence: number;
	/** Expected horizon: 0 one short turn .. 1 weeks of work. */
	readonly horizon: number;
	/** Probability parallel helpers (subagents) help (0..1). */
	readonly parallelWork: number;
	/** Probability another machine or isolated sandbox is needed (0..1). */
	readonly needsRemoteEnv: number;
	/** Human checkpoint frequency: 0 never .. 1 every few steps. */
	readonly checkpointFrequency: number;
	readonly budgetTier: ProjectBudgetTier;
	readonly reasons: readonly string[];
	/** Which engine produced the verdict. */
	readonly engine: "decision" | "local";
	readonly model?: string;
	readonly latencyMs?: number;
}

export interface ProjectPlanItem {
	readonly index: number;
	readonly text: string;
	readonly done: boolean;
}

export type ProjectPendingKind = "approval" | "question";

/** Human input a parked durable run is waiting on. */
export interface ProjectPendingRequest {
	readonly kind: ProjectPendingKind;
	/** Signal key to answer with. */
	readonly key: string;
	/** Durable task waiting for the answer. */
	readonly taskId: number;
	readonly createdAt: number;
	/** Deadline after which the parked call expires without an answer (epoch ms). */
	readonly expiresAt?: number;
	/** Tool name, for an approval. */
	readonly tool?: string;
	/** Compact tool arguments, for an approval. */
	readonly argsPreview?: string;
	readonly reason?: string;
	/** Question text, for a question. */
	readonly question?: string;
}

/** Remote SSH execution target for `ProjectEnv.kind === "ssh"`. */
export interface ProjectSshEnv {
	readonly host: string;
	readonly user?: string;
	readonly port?: number;
	/** Directory on the remote machine (defaults to the project cwd path). */
	readonly remoteCwd?: string;
	/** Application known-hosts file for strict host-key checking (defaults under the agent dir). */
	readonly knownHostsFile?: string;
	/** ssh config alias for the host key (defaults to `pi-env-<project id>`). */
	readonly hostKeyAlias?: string;
}

/** Where a project's tools execute. */
export interface ProjectEnv {
	/**
	 * - `local`: the checkout at the project's cwd.
	 * - `worktree`: an isolated git worktree created by the project.
	 * - `daemon`: the local pi-env daemon (`LocalExecutionEnv`/`RemoteExecutionEnv` over a pipe).
	 * - `ssh`: the pi-env daemon on another machine, started over SSH (`RemoteExecutionEnv`).
	 */
	readonly kind: "local" | "worktree" | "daemon" | "ssh";
	/** Worktree path when kind === "worktree". */
	readonly path?: string;
	/** Git branch of the worktree. */
	readonly branch?: string;
	/** Base revision the worktree was created from. */
	readonly base?: string;
	/** SSH target when kind === "ssh". */
	readonly ssh?: ProjectSshEnv;
}

/** On-disk project state (`<agentDir>/projects/<id>/meta.json`). */
export interface ProjectRecord {
	id: string;
	title: string;
	goal: string;
	cwd: string;
	provider: string;
	modelId: string;
	thinkingLevel?: ModelThinkingLevel;
	/** Plan-mode plan file this project was created from, if any. */
	planFile?: string;
	/** Plan text; also saved as plan.md next to meta.json. */
	plan?: string;
	createdAt: number;
	updatedAt: number;
	status: ProjectStatus;
	/** Last summary/answer text or state reason. */
	summary?: string;
	/** Question the project is waiting on (supervisor or ask_user). */
	waitingQuestion?: string;
	budget: ProjectBudget;
	usage: ProjectUsage;
	/** Execution environment (defaults to the local checkout at cwd). */
	env?: ProjectEnv;
	fit?: ProjectFitAssessment;
	/** Human input a parked run is waiting on. */
	pending: ProjectPendingRequest[];
	/** Extra opt-in tool packs enabled for this project (e.g. "codemode"). */
	tools?: string[];
}
