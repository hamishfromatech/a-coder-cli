/**
 * Skill triage — pick the skills worth injecting into a session's prompt.
 *
 * Stage 1 is deterministic (`rankSkills`, BM25). Stage 2 asks a System One
 * decision model to choose among that shortlist with a single `choice`
 * question, which is why the shortlist exists at all: `choice` accepts at most
 * 26 options, and a full library is far larger. Any failure — no model, a
 * timeout, a `none` answer, low confidence — falls back to the deterministic
 * ranking, so triage can never leave a session worse off than no triage.
 */

import type { DecisionAnswer, DecisionsContext, DecisionsModel } from "@earendil-works/pi-ai";
import type { DecisionsModels } from "@earendil-works/pi-ai/compat";
import { rankSkills, type Skill } from "./skills.ts";

/** Choice questions take 2-26 options; leave room for the "none" option. */
const MAX_SHORTLIST = 25;

const DEFAULTS = {
	shortlistLimit: 24,
	inject: 2,
	minConfidence: 0.35,
	/** A skill is injected when the classifier says the request needs it. */
	minProbability: 0.5,
	/** Below this, even the best candidate is not worth pinning to the prompt. */
	floorProbability: 0.2,
	maxStateChars: 4000,
} as const;

const NONE_CHOICE = "none";

export interface SkillTriageOptions {
	/** The request the session is about to work on. */
	requestText: string;
	/** Every loadable skill, in discovery order. */
	skills: Skill[];
	shortlistLimit?: number;
	inject?: number;
	minConfidence?: number;
	minProbability?: number;
	maxStateChars?: number;
	/**
	 * How the decision model adjudicates the shortlist. `noul` asks one yes/no
	 * per candidate, which returns a set; `choice` asks for a single best pick,
	 * which is what this used to do and what the ablation keeps.
	 */
	strategy?: "choice" | "noul";
	/** Cancels the decision-model round trip. */
	signal?: AbortSignal;
}

export type SkillTriageSource = "decision" | "rank" | "off";

export interface SkillTriageResult {
	/** Skills to inject into the system prompt, in order of preference. */
	inject: Skill[];
	/** Confidence reported by the decision model, or 0 for the rank fallback. */
	confidence: number;
	source: SkillTriageSource;
	/** Why the fallback was taken, when one was. */
	reason?: string;
	tokensIn?: number;
	tokensOut?: number;
}

/**
 * Trim a request down to the part a decision model can judge: the opening
 * lines carry the intent, and a long issue body would otherwise blow the
 * cloud endpoint's 65,536-token input limit. Deterministic, so the same
 * request always produces the same state.
 */
export function buildSkillTriageState(requestText: string, maxChars: number = DEFAULTS.maxStateChars): string {
	const text = requestText.replace(/\r\n/g, "\n").trim();
	if (text.length <= maxChars) return text;
	const head = text.slice(0, maxChars);
	const cut = head.lastIndexOf("\n");
	return `${cut > maxChars / 2 ? head.slice(0, cut) : head}\n\n[request truncated: ${text.length - maxChars} characters omitted]`;
}

function rankFallback(skills: Skill[], state: string, inject: number, reason: string | undefined): SkillTriageResult {
	return {
		inject: rankSkills(skills, state, Math.max(1, inject)).map((entry) => entry.skill),
		confidence: 0,
		source: "rank",
		...(reason ? { reason } : {}),
	};
}

/** Deterministic selection, for `triage.skills.mode: "rank"` and for callers with no decision model. */
export function rankSkillSelection(
	skills: Skill[],
	requestText: string,
	inject: number = DEFAULTS.inject,
): SkillTriageResult {
	const candidates = skills.filter((skill) => !skill.disableModelInvocation);
	if (candidates.length === 0) return { inject: [], confidence: 0, source: "off", reason: "no loadable skills" };
	const state = buildSkillTriageState(requestText);
	return rankFallback(candidates, state, Math.max(1, inject), "rank mode");
}

function choiceAnswer(answer: DecisionAnswer | undefined): { choice: string; confidence: number } | undefined {
	if (!answer || answer.type !== "choice") return undefined;
	const confidence =
		typeof answer.confidence === "number"
			? answer.confidence
			: typeof answer.probabilities?.[answer.choice] === "number"
				? (answer.probabilities[answer.choice] as number)
				: 0;
	return { choice: answer.choice, confidence };
}

/**
 * Choose the skills to inject for a request.
 *
 * `models` and `model` come from the same resolution the `decide` tool and
 * smart auto-continue use (`resolveDecideModel`), so triage shares their
 * provider detection instead of adding a second one.
 */
export async function decideSkillTriage(
	options: SkillTriageOptions,
	models: DecisionsModels,
	model: DecisionsModel<never> | DecisionsModel<string>,
): Promise<SkillTriageResult> {
	const inject = Math.max(1, options.inject ?? DEFAULTS.inject);
	const minConfidence = options.minConfidence ?? DEFAULTS.minConfidence;
	const shortlistLimit = Math.min(options.shortlistLimit ?? DEFAULTS.shortlistLimit, MAX_SHORTLIST);
	const candidates = options.skills.filter((skill) => !skill.disableModelInvocation);

	if (candidates.length === 0) {
		return { inject: [], confidence: 0, source: "off", reason: "no loadable skills" };
	}
	if (candidates.length <= inject) {
		return { inject: candidates, confidence: 1, source: "rank", reason: "fewer skills than the injection limit" };
	}

	const state = buildSkillTriageState(options.requestText, options.maxStateChars);
	const shortlist = rankSkills(candidates, state, shortlistLimit);

	if ((options.strategy ?? "noul") === "noul") {
		return decideSkillSet({ candidates, shortlist, state, inject, options, models, model });
	}

	const byOption = new Map<string, Skill>();
	const criteria: Record<string, string> = {};
	shortlist.forEach((entry, index) => {
		const option = `skill_${index + 1}`;
		byOption.set(option, entry.skill);
		const description = entry.skill.description.replace(/\s+/g, " ").trim();
		criteria[option] =
			`${entry.skill.name}: ${description.length > 200 ? `${description.slice(0, 200)}…` : description}`;
	});
	criteria[NONE_CHOICE] = "No listed skill applies to this request";

	const context: DecisionsContext = {
		state,
		questions: {
			primary: {
				type: "choice",
				instructions: "Which skill should load first for this request?",
				criteria,
			},
		},
	};

	try {
		const result = await models.postDecisions(model, context, options.signal ? { signal: options.signal } : {});
		if (result.stopReason !== "stop") {
			return rankFallback(candidates, state, inject, result.errorMessage ?? "decision model failed");
		}
		const answer = choiceAnswer(result.answers.primary);
		if (!answer) {
			return rankFallback(candidates, state, inject, "decision model returned no choice");
		}
		if (answer.choice === NONE_CHOICE) {
			return rankFallback(candidates, state, inject, "decision model chose none");
		}
		if (answer.confidence < minConfidence) {
			return rankFallback(
				candidates,
				state,
				inject,
				`confidence ${answer.confidence.toFixed(2)} below ${minConfidence}`,
			);
		}
		const primary = byOption.get(answer.choice);
		if (!primary) {
			return rankFallback(candidates, state, inject, `unknown option ${answer.choice}`);
		}
		const injectList = [primary];
		for (const entry of shortlist) {
			if (injectList.length >= inject) break;
			if (entry.skill.name === primary.name) continue;
			injectList.push(entry.skill);
		}
		return {
			inject: injectList,
			confidence: answer.confidence,
			source: "decision",
			...(result.usage?.inputTokens !== undefined ? { tokensIn: result.usage.inputTokens } : {}),
			...(result.usage?.outputTokens !== undefined ? { tokensOut: result.usage.outputTokens } : {}),
		};
	} catch (error) {
		return rankFallback(candidates, state, inject, error instanceof Error ? error.message : String(error));
	}
}

interface SkillSetInput {
	candidates: Skill[];
	shortlist: ReturnType<typeof rankSkills>;
	state: string;
	inject: number;
	options: SkillTriageOptions;
	models: DecisionsModels;
	model: DecisionsModel<never> | DecisionsModel<string>;
}

/**
 * Ask one yes/no question per shortlisted skill.
 *
 * A 25-way `choice` answers "which one is best" and throws away everything else,
 * which for a task needing two skills means the second is guesswork. A set of
 * `noul` answers is the shape of the question: each candidate is judged on its
 * own merits, the survivors are ranked by probability, and the top `inject`
 * are used. One request, 24 questions.
 */
async function decideSkillSet(input: SkillSetInput): Promise<SkillTriageResult> {
	const minProbability = input.options.minProbability ?? DEFAULTS.minProbability;
	const questions: DecisionsContext["questions"] = {};
	const byKey = new Map<string, Skill>();
	input.shortlist.forEach((entry, index) => {
		const key = `skill_${index + 1}`;
		byKey.set(key, entry.skill);
		const description = entry.skill.description.replace(/\s+/g, " ").trim();
		const body = description.length > 240 ? `${description.slice(0, 240)}…` : description;
		questions[key] = {
			type: "noul",
			instructions: `Does this request need the skill "${entry.skill.name}"? ${body}`,
		};
	});

	try {
		const result = await input.models.postDecisions(
			input.model,
			{ state: input.state, questions },
			input.options.signal ? { signal: input.options.signal } : {},
		);
		if (result.stopReason !== "stop") {
			return rankFallback(
				input.candidates,
				input.state,
				input.inject,
				result.errorMessage ?? "decision model failed",
			);
		}
		const scored: Array<{ skill: Skill; probability: number }> = [];
		for (const [key, answer] of Object.entries(result.answers)) {
			if (answer.type !== "noul") continue;
			const skill = byKey.get(key);
			if (skill) scored.push({ skill, probability: answer.noul });
		}
		if (scored.length === 0) {
			return rankFallback(input.candidates, input.state, input.inject, "decision model returned no answers");
		}
		scored.sort((left, right) => right.probability - left.probability);
		const selected = scored.filter((entry) => entry.probability >= minProbability).slice(0, input.inject);
		if (selected.length === 0) {
			const best = scored[0];
			const floor =
				input.options.minProbability !== undefined
					? Math.min(DEFAULTS.floorProbability, input.options.minProbability)
					: DEFAULTS.floorProbability;
			if (best.probability < floor) {
				return rankFallback(
					input.candidates,
					input.state,
					input.inject,
					"no candidate reached the probability floor",
				);
			}
			selected.push(best);
		}
		return {
			inject: selected.map((entry) => entry.skill),
			confidence: selected[0].probability,
			source: "decision",
			...(result.usage?.inputTokens !== undefined ? { tokensIn: result.usage.inputTokens } : {}),
			...(result.usage?.outputTokens !== undefined ? { tokensOut: result.usage.outputTokens } : {}),
		};
	} catch (error) {
		return rankFallback(
			input.candidates,
			input.state,
			input.inject,
			error instanceof Error ? error.message : String(error),
		);
	}
}
