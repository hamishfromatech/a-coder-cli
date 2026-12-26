import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BeforeToolCallContext } from "@earendil-works/pi-agent-core";
import type { DecisionResult, DecisionsModel } from "@earendil-works/pi-ai";
import { createDecisionsModels, type DecisionsModels, getModel } from "@earendil-works/pi-ai/compat";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAgentSession } from "../src/core/sdk.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";

function decisionModels(answers: DecisionResult["answers"], calls: { count: number }): DecisionsModels {
	const model: DecisionsModel<any> = {
		id: "fake-model",
		name: "fake-model",
		api: "systemone",
		provider: "fake",
		baseUrl: "https://fake.invalid/v1",
		contextWindow: 32_000,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	};
	const models = createDecisionsModels();
	models.setProvider({
		id: "fake",
		name: "fake",
		auth: { apiKey: undefined },
		getModels: () => [model],
		postDecisions: async () => {
			calls.count++;
			return {
				api: "systemone",
				provider: "fake",
				model: model.id,
				servedModel: model.id,
				answers,
				stopReason: "stop",
				durationMs: 5,
				timestamp: Date.now(),
			};
		},
	});
	return models;
}

function allowSessionAnswers(): DecisionResult["answers"] {
	return {
		verdict: { type: "choice", choice: "allow_session", probabilities: { allow_session: 0.9 }, confidence: 0.9 },
		risk: { type: "score", score: 0 },
		reversible: { type: "noul", noul: 0.95 },
		scope: { type: "choice", choice: "project", probabilities: { project: 0.9 } },
		matches_plan: { type: "noul", noul: 0.9 },
	};
}

function promptAnswers(): DecisionResult["answers"] {
	return {
		verdict: { type: "choice", choice: "prompt", probabilities: { prompt: 0.85 }, confidence: 0.85 },
		risk: { type: "score", score: 2 },
		reversible: { type: "noul", noul: 0.4 },
		scope: { type: "choice", choice: "outside_project", probabilities: { outside_project: 0.8 } },
		matches_plan: { type: "noul", noul: 0.3 },
	};
}

describe("auto-mode permission gate (decision model)", () => {
	let agentDir: string;
	let tempDir: string;

	beforeEach(() => {
		tempDir = mkdtempSync(join(tmpdir(), "pi-gate-test-"));
		agentDir = join(tempDir, "agent");
		mkdirSync(agentDir, { recursive: true });
	});

	afterEach(() => {
		vi.restoreAllMocks();
		if (tempDir && existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true });
	});

	function makeToolCall(name: string, args: Record<string, unknown>): BeforeToolCallContext {
		const assistantMessage = {
			role: "assistant" as const,
			content: [] as never[],
			api: "anthropic" as const,
			provider: "anthropic",
			model: "claude-sonnet-4-6",
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "toolUse" as const,
			timestamp: Date.now(),
		};
		return {
			assistantMessage,
			toolCall: { type: "toolCall" as const, name, id: "tc-1", arguments: args },
			args,
			context: { systemPrompt: "", messages: [] },
		} as unknown as BeforeToolCallContext;
	}

	async function createSession(models: DecisionsModels) {
		const settingsManager = SettingsManager.inMemory({
			permissionMode: "auto",
			permissionPolicies: { softDeny: [], allow: [], hardDeny: [] },
			autoMode: { enabled: true },
			decisions: { provider: "fake", model: "fake-model" },
		});
		const { session } = await createAgentSession({
			cwd: tempDir,
			agentDir,
			model: getModel("anthropic", "claude-sonnet-4-6")!,
			settingsManager,
			sessionManager: SessionManager.inMemory(),
		});
		session.setDecisionModels(models);
		return { session, settingsManager };
	}

	it("turns allow_session into a session allow rule and skips the gate next time", async () => {
		const calls = { count: 0 };
		const { session } = await createSession(decisionModels(allowSessionAnswers(), calls));
		const first = await session.agent.beforeToolCall?.(
			makeToolCall("bash", { command: "npm test -- src/a.test.ts" }),
		);
		expect(first).toBeUndefined();
		expect(calls.count).toBe(1);
		expect(session.getSessionAllowRules()).toContain("bash(npm test*)");

		const second = await session.agent.beforeToolCall?.(
			makeToolCall("bash", { command: "npm test -- src/b.test.ts" }),
		);
		expect(second).toBeUndefined();
		expect(calls.count).toBe(1);
		const trace = session.getDecisionTrace();
		expect(trace.some((entry) => entry.use === "permission" && entry.action === "allow_session")).toBe(true);
		expect(trace.find((entry) => entry.use === "permission")?.model).toBe("fake-model");
		session.dispose();
	});

	it("prompts for a prompt verdict and records it in the decision trace", async () => {
		const calls = { count: 0 };
		const { session } = await createSession(decisionModels(promptAnswers(), calls));
		const handler = vi.fn(async (_toolName: string, _reason?: string) => false);
		session.setPermissionPromptHandler(handler);
		const result = await session.agent.beforeToolCall?.(makeToolCall("bash", { command: "rm -rf /tmp/x" }));
		expect(calls.count).toBe(1);
		expect(handler).toHaveBeenCalledTimes(1);
		expect(String(handler.mock.calls[0]?.[1] ?? "")).toContain("Auto-mode classifier");
		expect(result).toMatchObject({ block: true });
		const trace = session.getDecisionTrace();
		expect(trace.some((entry) => entry.use === "permission" && entry.action === "prompt")).toBe(true);
		session.dispose();
	});

	it("denies headless when the gate says prompt", async () => {
		const calls = { count: 0 };
		const { session } = await createSession(decisionModels(promptAnswers(), calls));
		const result = await session.agent.beforeToolCall?.(makeToolCall("bash", { command: "rm -rf /tmp/x" }));
		expect(result?.block).toBe(true);
		session.dispose();
	});
});
