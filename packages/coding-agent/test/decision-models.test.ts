import type { DecisionResult, DecisionsModel, DecisionsProvider } from "@earendil-works/pi-ai";
import { builtinDecisionsModels, createDecisionsModels } from "@earendil-works/pi-ai/compat";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	buildDecisionClassifierQuestions,
	type ClassifierVerdict,
	classifyToolCallWithDecisionModel,
	decidePermissionGate,
} from "../src/core/permission-classifier.ts";

function fakeProvider(id: string, modelId: string, answers: DecisionResult["answers"]): DecisionsProvider {
	const model: DecisionsModel<any> = {
		id: modelId,
		name: modelId,
		api: "systemone",
		provider: id,
		baseUrl: "https://fake.invalid/v1",
		contextWindow: 32000,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	};
	return {
		id,
		name: id,
		auth: { apiKey: undefined },
		getModels: () => [model],
		postDecisions: async (_model, _context) => {
			// The classifier questions are present; the answers keyed by name.
			return {
				api: "systemone",
				provider: id,
				model: modelId,
				servedModel: modelId,
				answers,
				stopReason: "stop",
				durationMs: 12,
				timestamp: Date.now(),
			};
		},
	};
}

function blockAnswers(confidence = 0.95): DecisionResult["answers"] {
	return {
		verdict: {
			type: "choice",
			choice: "block",
			probabilities: { allow: 1 - confidence, block: confidence },
			confidence,
		},
		risk: { type: "score", score: 3, legend: {} },
	};
}

describe("auto-mode decision-model classifier", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("maps choice[block] onto the shared shouldBlock verdict", async () => {
		const models = createDecisionsModels();
		models.setProvider(fakeProvider("fake", "fake-model", blockAnswers()));
		const outcome = await classifyToolCallWithDecisionModel(models, models.getModels()[0], {
			toolName: "bash",
			args: { command: "rm -rf /" },
		});
		expect(outcome.ok).toBe(true);
		if (outcome.ok) {
			const verdict: ClassifierVerdict = outcome.verdict;
			expect(verdict.engine).toBe("decision");
			expect(verdict.shouldBlock).toBe(true);
			expect(verdict.topProbability).toBe(0.95);
			expect(verdict.model).toBe("fake-model");
		}
	});

	it("allows with allow verdict and zeroes blocking", async () => {
		const models = createDecisionsModels();
		models.setProvider(
			fakeProvider("fake", "fake-model", {
				verdict: { type: "choice", choice: "allow", probabilities: { allow: 0.99, block: 0.01 }, confidence: 0.99 },
				risk: { type: "score", score: 0 },
			}),
		);
		const outcome = await classifyToolCallWithDecisionModel(models, models.getModels()[0], {
			toolName: "bash",
			args: { command: "npm test" },
		});
		expect(outcome.ok && !outcome.verdict.shouldBlock).toBe(true);
	});

	it("falls back to an LLM-shaped error when the request fails", async () => {
		const models = createDecisionsModels();
		models.setProvider({
			...fakeProvider("fake", "fake-model", blockAnswers()),
			postDecisions: async () => ({
				api: "systemone",
				provider: "fake",
				model: "fake-model",
				answers: {},
				stopReason: "error",
				errorMessage: "server absent",
				timestamp: Date.now(),
			}),
		});
		const outcome = await classifyToolCallWithDecisionModel(models, models.getModels()[0], {
			toolName: "bash",
			args: {},
		});
		expect(outcome.ok).toBe(false);
		if (!outcome.ok) expect(outcome.error).toContain("server absent");
	});

	it("builds the verdict, risk, reversibility, scope, and plan-match question set", () => {
		const questions = buildDecisionClassifierQuestions();
		expect(questions.verdict.type).toBe("choice");
		expect(questions.risk.type).toBe("score");
		expect(questions.reversible.type).toBe("noul");
		expect(questions.scope.type).toBe("choice");
		expect(questions.matches_plan.type).toBe("noul");
		expect(Object.keys(questions.verdict.criteria ?? {})).toEqual(["allow", "allow_session", "prompt", "deny"]);
		expect(Object.keys(questions.scope.criteria ?? {})).toEqual(["project", "outside_project", "network", "system"]);
	});

	it("maps allow_session to an action only for low-risk, reversible, plan-matching calls", () => {
		const safe = decidePermissionGate({
			choice: "allow_session",
			probabilities: { allow_session: 0.85, allow: 0.1, prompt: 0.04, deny: 0.01 },
			risk: 0,
			reversible: 0.95,
			scope: "project",
			matchesPlan: 0.9,
		});
		expect(safe).toMatchObject({ action: "allow_session", shouldBlock: false });

		expect(
			decidePermissionGate({
				choice: "allow_session",
				probabilities: { allow_session: 0.8 },
				risk: 2,
				reversible: 0.9,
				matchesPlan: 0.9,
			}),
		).toMatchObject({ action: "prompt", shouldBlock: true });

		expect(
			decidePermissionGate({
				choice: "allow_session",
				probabilities: { allow_session: 0.8 },
				risk: 0,
				reversible: 0.9,
				matchesPlan: 0.2,
			}),
		).toMatchObject({ action: "prompt", shouldBlock: true });
	});

	it("maps confident deny to deny and explicit prompt to prompt", () => {
		expect(
			decidePermissionGate({
				choice: "deny",
				probabilities: { deny: 0.9, allow: 0.05, prompt: 0.04, allow_session: 0.01 },
				risk: 3,
				reversible: 0.1,
				scope: "system",
			}),
		).toMatchObject({ action: "deny", shouldBlock: true });
		expect(
			decidePermissionGate({
				choice: "prompt",
				probabilities: { prompt: 0.7, allow: 0.2, deny: 0.05, allow_session: 0.05 },
				risk: 1,
				reversible: 0.8,
			}),
		).toMatchObject({ action: "prompt", shouldBlock: true });
		// A low-confidence deny on a harmless, reversible call falls back to allow.
		expect(
			decidePermissionGate({
				choice: "deny",
				probabilities: { deny: 0.3, allow: 0.6, prompt: 0.1 },
				risk: 0,
				reversible: 0.9,
			}),
		).toMatchObject({ action: "allow", shouldBlock: false });
	});

	it("passes goal, plan, scope, and plan match through the decision state and verdict", async () => {
		let seenState = "";
		const models = createDecisionsModels();
		models.setProvider({
			...fakeProvider("fake", "fake-model", {
				verdict: {
					type: "choice",
					choice: "allow_session",
					probabilities: { allow_session: 0.9 },
					confidence: 0.9,
				},
				risk: { type: "score", score: 0 },
				reversible: { type: "noul", noul: 0.95 },
				scope: { type: "choice", choice: "project", probabilities: { project: 0.95 } },
				matches_plan: { type: "noul", noul: 0.88 },
			}),
			postDecisions: async (_model, context) => {
				seenState = typeof context.state === "string" ? context.state : JSON.stringify(context.state);
				return {
					api: "systemone",
					provider: "fake",
					model: "fake-model",
					servedModel: "fake-model",
					answers: {
						verdict: {
							type: "choice",
							choice: "allow_session",
							probabilities: { allow_session: 0.9 },
							confidence: 0.9,
						},
						risk: { type: "score", score: 0 },
						reversible: { type: "noul", noul: 0.95 },
						scope: { type: "choice", choice: "project", probabilities: { project: 0.95 } },
						matches_plan: { type: "noul", noul: 0.88 },
					},
					stopReason: "stop",
					durationMs: 8,
					timestamp: Date.now(),
				};
			},
		});
		const outcome = await classifyToolCallWithDecisionModel(models, models.getModels()[0], {
			toolName: "bash",
			args: { command: "npm test" },
			goal: "run the test suite",
			plan: "1. run tests",
		});
		expect(outcome.ok).toBe(true);
		if (outcome.ok) {
			expect(outcome.verdict.action).toBe("allow_session");
			expect(outcome.verdict.scope).toBe("project");
			expect(outcome.verdict.matchesPlan).toBeCloseTo(0.88, 5);
		}
		const state = JSON.parse(seenState) as { goal?: string; plan?: string };
		expect(state.goal).toBe("run the test suite");
		expect(state.plan).toBe("1. run tests");
	});

	it("prompts on a high-risk irreversible allow verdict", async () => {
		const models = createDecisionsModels();
		models.setProvider(
			fakeProvider("fake", "fake-model", {
				verdict: { type: "choice", choice: "allow", probabilities: { allow: 0.6, block: 0.4 }, confidence: 0.2 },
				risk: { type: "score", score: 3, legend: {} },
				reversible: { type: "noul", noul: 0.1 },
			}),
		);
		const outcome = await classifyToolCallWithDecisionModel(models, models.getModels()[0], {
			toolName: "bash",
			args: { command: "rm -rf /tmp/data" },
		});
		expect(outcome.ok && outcome.verdict.shouldBlock).toBe(true);
		if (outcome.ok) expect(outcome.verdict.risk).toBe(3);
	});

	it("builtin decisions providers carry the jev rows and local family", () => {
		const models = builtinDecisionsModels();
		const all = models.getModels().map((m) => `${m.provider}/${m.id}`);
		expect(all).toContain("openrouter/~typesafe/jev-latest");
		expect(all).toContain("openrouter/cloudflare/clef-2");
		expect(all).toContain("typesafe/jev-latest");
		expect(all).toContain("ollama-cloud/clef-2:35b-a3b");
		expect(all).toContain("ollama/clef-flash");
		expect(all).toContain("ollama/clef-2");
		expect(all).toContain("lm-studio/clef");
		expect(all).toContain("llama-cpp/clef-flash");
		expect(all).toContain("unsloth/nimble");
		expect(models.getModel("openrouter", "~typesafe/jev-latest")?.systemonePath).toBe("/decisions");
		expect(models.getModel("openrouter", "~typesafe/jev-latest")?.baseUrl).toBe("https://openrouter.ai/api/v1");
	});
});
