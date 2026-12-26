/**
 * Project-fit assessment: should this plan run as a long-running durable
 * project, or does it fit one interactive session?
 *
 * A System One decision model answers typed questions over the plan and its
 * checklist; without a reachable model a deterministic local heuristic answers.
 */

import type {
	DecisionAnswerChoice,
	DecisionAnswerNoul,
	DecisionAnswerScore,
	DecisionQuestion,
} from "@earendil-works/pi-ai";
import type { DecisionGate } from "../decision-gate.ts";
import { parsePlanItems, summarizePlanText } from "./plan.ts";
import type {
	ProjectBudget,
	ProjectBudgetTier,
	ProjectFitAssessment,
	ProjectFitRecommendation,
	ProjectPlanItem,
} from "./types.ts";

const HORIZON_CRITERIA = [
	"a single short turn",
	"under an hour",
	"a few hours",
	"a day or two",
	"several days of work",
	"weeks of work",
] as const;

const CHECKPOINT_CRITERIA = [
	"never (the agent should finish on its own)",
	"only at the end",
	"at milestones",
	"about hourly",
	"every few steps",
] as const;

const LONG_PROJECT_KEYWORDS =
	/\b(migrate|refactor|implement|build|port|upgrade|rewrite|redesign|integrate|test suite|deploy)\b/gi;

/** Default caps suggested for a project-fit budget tier. */
export const PROJECT_BUDGET_TIERS: Record<ProjectBudgetTier, ProjectBudget> = {
	small: { maxRounds: 20, maxTokens: 2_000_000, maxCostUsd: 2 },
	medium: { maxRounds: 100, maxTokens: 12_000_000, maxCostUsd: 20 },
	large: { maxRounds: 500, maxTokens: 50_000_000, maxCostUsd: 100 },
};

export function budgetForTier(tier: ProjectBudgetTier): ProjectBudget {
	return { ...PROJECT_BUDGET_TIERS[tier] };
}

export function buildProjectFitQuestions(): Record<string, DecisionQuestion> {
	return {
		needs_durable: {
			type: "choice",
			instructions:
				"Should this plan run as a long-running durable project agent, or does it fit one interactive session?",
			criteria: {
				quick_session:
					"Fits one interactive session (a handful of steps, minutes to an hour); no long-running background agent is needed.",
				long_running_project:
					"A multi-step project that will take hours or days, benefits from checkpointed long-running execution, and should keep working without a human watching every step.",
				unclear: "The plan is too vague or too short to judge.",
			},
		},
		horizon: {
			type: "score",
			instructions: "How long will implementing the plan take?",
			criteria: [...HORIZON_CRITERIA],
		},
		parallel_work: {
			type: "noul",
			instructions: "Would parallel helpers (subagents) meaningfully speed this up?",
		},
		needs_remote_env: { type: "noul", instructions: "Does the work need another machine or an isolated sandbox?" },
		checkpoint_frequency: {
			type: "score",
			instructions: "How often should a human review progress?",
			criteria: [...CHECKPOINT_CRITERIA],
		},
		budget_tier: {
			type: "choice",
			instructions: "How large a budget is appropriate for this project?",
			criteria: {
				small: "A few dollars and tens of turns.",
				medium: "Tens of dollars and around a hundred turns.",
				large: "A large budget: hundreds of turns and days of work.",
			},
		},
	};
}

export interface ProjectFitInput {
	readonly goal: string;
	readonly plan?: string;
	readonly planItems?: readonly ProjectPlanItem[];
	readonly cwd?: string;
}

/** Deterministic heuristic used when no decision model is reachable. */
export function localProjectFit(input: ProjectFitInput): ProjectFitAssessment {
	const items = input.planItems ?? parsePlanItems(input.plan);
	const itemCount = items.length;
	const planChars = (input.plan ?? "").length;
	const keywords = [...(input.plan ?? "").matchAll(LONG_PROJECT_KEYWORDS)].length;
	const reasons: string[] = [];
	if (itemCount > 0) reasons.push(`${itemCount} plan item${itemCount === 1 ? "" : "s"}`);
	if (planChars > 0) reasons.push(`${planChars} characters of plan`);

	let recommendation: ProjectFitRecommendation;
	let confidence: number;
	if (itemCount >= 8 || planChars >= 2500 || (itemCount >= 5 && keywords >= 2)) {
		recommendation = "long_running_project";
		confidence = Math.min(0.85, 0.55 + itemCount / 40);
		if (keywords >= 2) reasons.push(`${keywords} large-project keywords`);
	} else if (itemCount > 0 && itemCount <= 3 && planChars < 1200) {
		recommendation = "quick_session";
		confidence = 0.6;
	} else {
		recommendation = "unclear";
		confidence = 0.5;
		if (itemCount === 0) reasons.push("no plan items to judge");
	}

	const horizon =
		recommendation === "long_running_project"
			? Math.min(1, 0.5 + itemCount / 30)
			: recommendation === "quick_session"
				? 0.15
				: 0.3;
	const budgetTier: ProjectBudgetTier =
		recommendation === "long_running_project" ? (itemCount >= 20 ? "large" : "medium") : "small";
	const checkpointFrequency = recommendation === "long_running_project" ? 0.4 : 0.2;

	return {
		recommendation,
		confidence,
		horizon,
		parallelWork: recommendation === "long_running_project" ? 0.5 : 0.2,
		needsRemoteEnv: 0.2,
		checkpointFrequency,
		budgetTier,
		reasons,
		engine: "local",
	};
}

function clip(value: string, max: number): string {
	const trimmed = value.trim();
	return trimmed.length > max ? `${trimmed.slice(0, max)}\n[truncated]` : trimmed;
}

function normalizeScore(answer: DecisionAnswerScore | undefined, criteriaCount: number): number {
	if (!answer || answer.type !== "score") return 0;
	const max = Math.max(1, criteriaCount - 1);
	return Math.min(1, Math.max(0, answer.score / max));
}

function normalizeNoul(answer: DecisionAnswerNoul | undefined): number {
	return answer?.type === "noul" ? Math.min(1, Math.max(0, answer.noul)) : 0;
}

function choiceProbability(answer: DecisionAnswerChoice, option: string): number {
	const value = answer.probabilities?.[option];
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (answer.choice !== option) return 0;
	return typeof answer.confidence === "number" && Number.isFinite(answer.confidence) ? answer.confidence : 0.5;
}

const RECOMMENDATIONS = new Set<ProjectFitRecommendation>(["quick_session", "long_running_project", "unclear"]);
const BUDGET_TIERS = new Set<ProjectBudgetTier>(["small", "medium", "large"]);

/**
 * Ask the decision model (when reachable) whether the plan needs a durable
 * project; fall back to the local heuristic. Records the verdict in the gate's
 * decision trace.
 */
export async function decideProjectFit(
	gate: DecisionGate,
	input: ProjectFitInput,
	signal?: AbortSignal,
): Promise<ProjectFitAssessment> {
	const items = input.planItems ?? parsePlanItems(input.plan);
	const model = await gate.resolve();
	if (!model) {
		const local = localProjectFit({ ...input, planItems: items });
		gate.record({
			use: "project-fit",
			engine: "local",
			action: local.recommendation,
			reason: local.reasons.join("; "),
		});
		return local;
	}

	const state = JSON.stringify({
		goal: clip(input.goal, 2000),
		cwd: input.cwd,
		plan: summarizePlanText(input.plan, 4000) ?? "",
		plan_items: items.length,
		open_items: items
			.filter((item) => !item.done)
			.map((item) => item.text.slice(0, 160))
			.slice(0, 24),
	});
	const started = Date.now();
	const result = await gate.models.postDecisions(
		model,
		{ state, questions: buildProjectFitQuestions() },
		{ ...(signal ? { signal } : {}) },
	);
	if (result.stopReason !== "stop") {
		const local = localProjectFit({ ...input, planItems: items });
		const reasons = [...local.reasons, `decision model failed: ${result.errorMessage ?? result.stopReason}`];
		gate.record({
			use: "project-fit",
			engine: "local",
			action: local.recommendation,
			reason: reasons.join("; "),
		});
		return { ...local, reasons };
	}

	const verdict = result.answers.needs_durable;
	if (!verdict || verdict.type !== "choice") {
		const local = localProjectFit({ ...input, planItems: items });
		gate.record({
			use: "project-fit",
			engine: "local",
			action: local.recommendation,
			reason: "decision model returned no needs_durable choice",
		});
		return local;
	}

	const rawChoice = verdict.choice as ProjectFitRecommendation;
	let recommendation: ProjectFitRecommendation = RECOMMENDATIONS.has(rawChoice) ? rawChoice : "unclear";
	const confidence = choiceProbability(verdict, verdict.choice);
	// A weak "long running" vote on a tiny plan is not a project.
	if (recommendation === "long_running_project" && confidence < 0.4 && items.length < 4) {
		recommendation = "unclear";
	}

	const horizon = normalizeScore(result.answers.horizon as DecisionAnswerScore | undefined, HORIZON_CRITERIA.length);
	const parallelWork = normalizeNoul(result.answers.parallel_work as DecisionAnswerNoul | undefined);
	const needsRemoteEnv = normalizeNoul(result.answers.needs_remote_env as DecisionAnswerNoul | undefined);
	const checkpointFrequency = normalizeScore(
		result.answers.checkpoint_frequency as DecisionAnswerScore | undefined,
		CHECKPOINT_CRITERIA.length,
	);
	const tierAnswer = result.answers.budget_tier as DecisionAnswerChoice | undefined;
	const tierChoice = tierAnswer?.type === "choice" ? (tierAnswer.choice as ProjectBudgetTier) : undefined;
	const budgetTier: ProjectBudgetTier = BUDGET_TIERS.has(tierChoice as ProjectBudgetTier)
		? (tierChoice as ProjectBudgetTier)
		: recommendation === "long_running_project"
			? items.length >= 20
				? "large"
				: "medium"
			: "small";

	const reasons = [
		`decision model chose ${verdict.choice} (p=${confidence.toFixed(2)})`,
		`${items.length} plan item${items.length === 1 ? "" : "s"}`,
		`horizon ${(horizon * 100).toFixed(0)}%`,
	];
	const modelId = result.servedModel ?? result.model;
	const latencyMs = result.durationMs ?? Date.now() - started;
	gate.record({
		use: "project-fit",
		engine: "decision",
		...(modelId ? { model: modelId } : {}),
		action: recommendation,
		latencyMs,
		reason: reasons.join("; "),
	});

	return {
		recommendation,
		confidence,
		horizon,
		parallelWork,
		needsRemoteEnv,
		checkpointFrequency,
		budgetTier,
		reasons,
		engine: "decision",
		...(modelId ? { model: modelId } : {}),
		latencyMs,
	};
}
