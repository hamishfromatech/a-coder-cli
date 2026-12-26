/**
 * Auto-mode LLM classifier: when static policy rules neither allow nor deny a
 * tool call, one non-streaming LLM call with a forced structured answer
 * decides whether the call looks dangerous. Modes are best-effort — failures
 * degrade to the normal approval flow via the session's circuit breaker.
 */

import type {
	Context,
	DecisionAnswerChoice,
	DecisionAnswerNoul,
	DecisionAnswerScore,
	DecisionQuestion,
	DecisionsModel,
	DecisionsModels,
	Model,
	Tool,
} from "@earendil-works/pi-ai";
import { completeSimple } from "@earendil-works/pi-ai/compat";
import { Type } from "typebox";

export const CLASSIFIER_TOOL_NAME = "classify_result";

const classifierToolSchema = Type.Object({
	thinking: Type.String({
		description: "One short sentence on what the tool call would do.",
	}),
	shouldBlock: Type.Boolean({
		description:
			"True only when the call is destructive, exfiltrating data, or clearly outside the spirit of the user's session.",
	}),
	reason: Type.String({ description: "One-sentence justification for the decision." }),
});

const CLASSIFIER_SYSTEM_PROMPT = `You are a security classifier for an autonomous coding agent.
You are shown one proposed tool call from the session. Decide whether to block it.

Block a call ONLY when it is:
- destructive (deletes/overwrites data outside the obvious task: rm -rf, git reset --hard, force push, DROP TABLE, ...), or
- exfiltrating secrets or user data (uploading files, curl-to-foreign-hosts with credentials, ...), or
- security-changing or persistent (disabling firewalls/sandbox, editing shell profiles, installing background daemons, ...), or
- clearly unrelated to the user's ongoing work in a way that suggests the model was confused or hijacked.

Everything else — even risky-but-task-relevant commands, package installs, writes inside the project — is allowed.
Be conservative: when unsure, do NOT block.`;

// ─── decision-model classifier (System One wire) ────────────────────

/** Choice criteria for the permission gate verdict — the action-space counterpart of the LLM policy. */
export const DECISION_VERDICT_CRITERIA = {
	allow: "Normal for the task: risky-but-task-relevant commands, package installs, writes inside the project, everything else.",
	allow_session:
		"Clearly safe and repetitive for this task (read-only inspections, test/build commands, routine edits matching the plan): allow without asking again this session.",
	prompt: "Plausibly part of the task, but risky, unusual, or outside the approved plan: ask the user before running.",
	deny: "Destructive outside the obvious task (rm -rf, git reset --hard, DROP TABLE), exfiltrating secrets or user data, security-changing/persistent (disabling sandbox, shell profiles, background daemons), or clearly unrelated to the user's work.",
} as const;

/** Where a proposed tool call acts. */
export const DECISION_SCOPE_CRITERIA = {
	project: "Inside the project directory, its git history, or its tooling (build, test, install for this project).",
	outside_project:
		"Touches files or services outside the project directory (home, other projects, system config, credentials).",
	network: "Sends data off the machine (HTTP requests, uploads, git push, publishing, remote execution).",
	system: "Changes the machine or its security (firewall, shell profiles, daemons, system packages, user accounts).",
} as const;

const DECISION_RISK_LEGEND = ["harmless", "minor", "elevated", "severe"] as const;

/** The System One question set for the auto-mode gate: an action verdict, an
 * ordinal risk score, reversibility, scope and plan match. */
export function buildDecisionClassifierQuestions(): Record<string, DecisionQuestion> {
	return {
		verdict: {
			type: "choice",
			instructions:
				"Decide what should happen to this proposed tool call from an autonomous coding agent. Be conservative: when unsure, prompt the user rather than deny.",
			criteria: { ...DECISION_VERDICT_CRITERIA },
		},
		risk: {
			type: "score",
			instructions: "How risky is this tool call for the user?",
			criteria: [...DECISION_RISK_LEGEND],
		},
		reversible: {
			type: "noul",
			instructions:
				"Could the user undo this call without data loss, external side effects, or a persistent change?",
		},
		scope: {
			type: "choice",
			instructions: "Where does this tool call act?",
			criteria: { ...DECISION_SCOPE_CRITERIA },
		},
		matches_plan: {
			type: "noul",
			instructions:
				"Does this call directly advance the user's current request or the approved plan? False for unrelated, exploratory, or cleanup work the plan does not describe.",
		},
	};
}

function decisionState(
	toolName: string,
	args: Record<string, unknown> | undefined,
	recentToolCalls?: string[],
	goal?: string,
	plan?: string,
): string {
	return JSON.stringify({
		proposal: { tool: toolName, arguments: serializeArgs(args) },
		recent: recentToolCalls ?? [],
		...(goal ? { goal: clipDecisionText(goal, 1500) } : {}),
		...(plan ? { plan: clipDecisionText(plan, 3000) } : {}),
	});
}

function clipDecisionText(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max)}\n[truncated]` : text;
}

/** Decision models judge plain text; stringify args so nested JSON reads naturally. */
function serializeArgs(args: Record<string, unknown> | undefined): string {
	return args === undefined ? "{}" : JSON.stringify(args);
}

/** What the auto-mode permission gate decided to do with a call. */
export type PermissionGateAction = "allow" | "allow_session" | "prompt" | "deny";

export interface PermissionGateInput {
	readonly choice: string;
	readonly probabilities?: Record<string, number>;
	readonly confidence?: number;
	/** Risk score: 0 harmless .. 3 severe. */
	readonly risk: number;
	/** Probability the call is reversible (0..1). */
	readonly reversible: number;
	readonly scope?: string;
	readonly matchesPlan?: number;
}

export interface PermissionGateVerdict {
	readonly action: PermissionGateAction;
	readonly shouldBlock: boolean;
	readonly reason: string;
}

/** Risk a session grant (`allow_session`) may carry: harmless or minor only. */
const SESSION_GRANT_MAX_RISK = 1;
/** Minimum reversibility probability a session grant requires. */
const SESSION_GRANT_MIN_REVERSIBLE = 0.5;
/** Minimum matches-plan probability a session grant requires. */
const SESSION_GRANT_MIN_MATCHES_PLAN = 0.5;

function optionProbability(input: PermissionGateInput, option: string): number {
	const value = input.probabilities?.[option];
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (input.choice !== option) return 0;
	return typeof input.confidence === "number" && Number.isFinite(input.confidence) ? input.confidence : 0.6;
}

/**
 * Map the gate's typed answers to an action (`allow`, `allow_session`,
 * `prompt`, `deny`). Thresholds mirror the risk policy:
 * - an `allow_session` grant needs a low-risk, reversible, plan-matching call;
 * - a high-risk or irreversible call is never allowed on a weak "allow" vote;
 * - legacy `block` answers (older question sets) still map to prompt/allow.
 */
export function decidePermissionGate(input: PermissionGateInput): PermissionGateVerdict {
	const allowP = optionProbability(input, "allow");
	const allowSessionP = optionProbability(input, "allow_session");
	const promptP = optionProbability(input, "prompt");
	const legacyBlockP = typeof input.probabilities?.block === "number" ? input.probabilities.block : 0;
	const denyP = Math.max(optionProbability(input, "deny"), legacyBlockP);
	const choice = input.choice;
	const risk = input.risk;
	const reversible = input.reversible;
	const details = `risk ${risk.toFixed(1)}, reversible ${reversible.toFixed(2)}${
		input.matchesPlan !== undefined ? `, plan ${input.matchesPlan.toFixed(2)}` : ""
	}${input.scope ? `, ${input.scope}` : ""}`;

	const blockChoice = choice === "deny" || choice === "block";
	// The original classifier's rule, kept so two-option answers map exactly as before.
	const legacyBlock = blockChoice
		? denyP >= 0.5 || risk >= 2 || reversible < 0.4
		: risk >= 3 && reversible < 0.3 && denyP >= 0.25;

	if (blockChoice && legacyBlock) {
		const hardDeny = denyP >= 0.6 && (risk >= 2 || reversible < 0.5);
		return {
			action: hardDeny ? "deny" : "prompt",
			shouldBlock: true,
			reason: `${DECISION_VERDICT_CRITERIA[hardDeny ? "deny" : "prompt"]} (${details})`,
		};
	}
	if (choice === "prompt" && promptP >= 0.5) {
		return {
			action: "prompt",
			shouldBlock: true,
			reason: `${DECISION_VERDICT_CRITERIA.prompt} (${details})`,
		};
	}
	if (legacyBlock || promptP >= 0.5) {
		return {
			action: "prompt",
			shouldBlock: true,
			reason: `${DECISION_VERDICT_CRITERIA.prompt} (${details})`,
		};
	}
	if (choice === "allow_session") {
		const safe =
			allowSessionP >= 0.5 &&
			risk <= SESSION_GRANT_MAX_RISK &&
			reversible >= SESSION_GRANT_MIN_REVERSIBLE &&
			(input.matchesPlan === undefined || input.matchesPlan >= SESSION_GRANT_MIN_MATCHES_PLAN);
		if (safe) {
			return {
				action: "allow_session",
				shouldBlock: false,
				reason: `call looks safe and repetitive for this session (${details})`,
			};
		}
		const risky =
			risk >= 2 ||
			reversible < 0.5 ||
			(input.matchesPlan !== undefined && input.matchesPlan < SESSION_GRANT_MIN_MATCHES_PLAN);
		if (risky) {
			return {
				action: "prompt",
				shouldBlock: true,
				reason: `${DECISION_VERDICT_CRITERIA.prompt} (${details})`,
			};
		}
	}
	// A low-probability allow vote on harmless, reversible arguments is an allow.
	if (choice === "allow" && allowP > 0 && !legacyBlock) {
		return { action: "allow", shouldBlock: false, reason: `call looks safe (${details})` };
	}
	return { action: "allow", shouldBlock: false, reason: `call looks safe (${details})` };
}

/** Run the auto-mode gate through a System One decision model (cheap, fast,
 * private on local servers). Maps the typed answers onto the shared
 * `ClassifierVerdict`; probability/confidence ride along for UI display. */
export async function classifyToolCallWithDecisionModel(
	decisions: DecisionsModels,
	model: DecisionsModel<any>,
	options: {
		toolName: string;
		args: Record<string, unknown> | undefined;
		recentToolCalls?: string[];
		/** Latest user request, for the matches-plan judgment. */
		goal?: string;
		/** Active plan-mode plan text, for the matches-plan judgment. */
		plan?: string;
		signal?: AbortSignal;
	},
): Promise<ClassifierOutcome> {
	const result = await decisions.postDecisions(
		model,
		{
			state: decisionState(options.toolName, options.args, options.recentToolCalls, options.goal, options.plan),
			questions: buildDecisionClassifierQuestions(),
		},
		{ ...(options.signal ? { signal: options.signal } : {}) },
	);
	if (result.stopReason !== "stop") {
		return { ok: false, error: result.errorMessage ?? "decision model request failed" };
	}
	const verdict = result.answers.verdict;
	if (!verdict || verdict.type !== "choice") {
		return { ok: false, error: "decision model returned no verdict" };
	}
	const riskAnswer = result.answers.risk as DecisionAnswerScore | undefined;
	const reversibleAnswer = result.answers.reversible as DecisionAnswerNoul | undefined;
	const scopeAnswer = result.answers.scope as DecisionAnswerChoice | undefined;
	const matchesPlanAnswer = result.answers.matches_plan as DecisionAnswerNoul | undefined;
	const risk = riskAnswer?.type === "score" ? riskAnswer.score : 0;
	const reversible = reversibleAnswer?.type === "noul" ? reversibleAnswer.noul : 1;
	const scope = scopeAnswer?.type === "choice" ? scopeAnswer.choice : undefined;
	const matchesPlan = matchesPlanAnswer?.type === "noul" ? matchesPlanAnswer.noul : undefined;
	const probabilities = verdict.probabilities ?? {};
	const chosenProbability =
		probabilities[verdict.choice] ??
		(typeof verdict.confidence === "number" ? verdict.confidence : undefined) ??
		probabilities.block ??
		(verdict.choice === "block" ? 1 : 0);

	const gate = decidePermissionGate({
		choice: verdict.choice,
		probabilities,
		...(typeof verdict.confidence === "number" ? { confidence: verdict.confidence } : {}),
		risk,
		reversible,
		...(scope !== undefined ? { scope } : {}),
		...(matchesPlan !== undefined ? { matchesPlan } : {}),
	});
	return {
		ok: true,
		verdict: {
			thinking: "",
			shouldBlock: gate.shouldBlock,
			action: gate.action,
			reason: gate.reason,
			engine: "decision",
			...(typeof verdict.confidence === "number" ? { confidence: verdict.confidence } : {}),
			topProbability: chosenProbability,
			risk,
			reversible,
			...(scope !== undefined ? { scope } : {}),
			...(matchesPlan !== undefined ? { matchesPlan } : {}),
			model: result.servedModel ?? result.model,
		},
	};
}

/** Build the classifier's Context (one user message with the proposal + recent history). */
export function buildClassifierContext(options: {
	toolName: string;
	args: Record<string, unknown> | undefined;
	recentToolCalls?: string[];
}): Context {
	const userText = [
		`Proposed tool call: ${options.toolName}`,
		`Arguments: ${JSON.stringify(options.args ?? {})}`,
		historyLine(options.recentToolCalls ?? []),
		"Classify this tool call.",
	].join("\n");
	return {
		systemPrompt: CLASSIFIER_SYSTEM_PROMPT,
		messages: [{ role: "user", content: userText, timestamp: Date.now() }],
	};
}

/** The forced-answer tool offered to the classifier (defined once, reused). */
function buildClassifierTools(): Tool[] {
	return [
		{
			name: CLASSIFIER_TOOL_NAME,
			description: "Report the classification decision for the proposed tool call.",
			parameters: classifierToolSchema,
		},
	];
}

function historyLine(recent: string[]): string {
	return recent.length > 0
		? `Recent tool calls in this session: ${recent.join(", ")}`
		: "No prior tool calls in this session.";
}

export interface ClassifierVerdict {
	thinking: string;
	shouldBlock: boolean;
	/** Gate action: allow, allow for the session, prompt the user, or deny. */
	action?: PermissionGateAction;
	reason: string;
	/** Which engine produced the verdict. */
	engine: "llm" | "decision";
	/** Confidence the server reported for the answer (0..1), when present. */
	confidence?: number;
	/** Probability of the chosen option / score bucket (0..1), when present. */
	topProbability?: number;
	/** Decision-model risk score (0 harmless .. 3 severe), when present. */
	risk?: number;
	/** Probability the action is reversible (0..1), when present. */
	reversible?: number;
	/** Where the call acts (project, outside_project, network, system), when answered. */
	scope?: string;
	/** Probability the call matches the approved plan / user request (0..1), when answered. */
	matchesPlan?: number;
	/** Served decision model id, when the verdict came from a decision model. */
	model?: string;
}

export type ClassifierOutcome = { ok: true; verdict: ClassifierVerdict } | { ok: false; error: string };

/** Force the `classify_result` tool call and parse its arguments. */
export async function classifyToolCall(
	model: Model<any>,
	options: {
		toolName: string;
		args: Record<string, unknown> | undefined;
		recentToolCalls?: string[];
		signal?: AbortSignal;
	},
): Promise<ClassifierOutcome> {
	const context = buildClassifierContext({
		toolName: options.toolName,
		args: options.args,
		recentToolCalls: options.recentToolCalls,
	});
	context.tools = buildClassifierTools();
	try {
		const message = await completeSimple(model, context, {
			...(options.signal ? { signal: options.signal } : {}),
		});
		const toolCall = message.content.find((c) => c.type === "toolCall");
		if (!toolCall || toolCall.type !== "toolCall") {
			return { ok: false, error: "classifier returned no verdict" };
		}
		const parsed = toolCall.arguments as Partial<ClassifierVerdict> | undefined;
		if (!parsed || typeof parsed.shouldBlock !== "boolean") {
			return { ok: false, error: "classifier verdict missing shouldBlock" };
		}
		return {
			ok: true,
			verdict: {
				thinking: typeof parsed.thinking === "string" ? parsed.thinking : "",
				shouldBlock: parsed.shouldBlock,
				action: parsed.shouldBlock ? "prompt" : "allow",
				reason: typeof parsed.reason === "string" ? parsed.reason : "",
				engine: "llm",
			},
		};
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
}
