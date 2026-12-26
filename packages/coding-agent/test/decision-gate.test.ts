import type { DecisionsModel, DecisionsProvider } from "@earendil-works/pi-ai";
import { createDecisionsModels } from "@earendil-works/pi-ai/compat";
import { describe, expect, it } from "vitest";
import { DecisionGate } from "../src/core/decision-gate.ts";

function fakeProvider(id: string, modelId: string): DecisionsProvider {
	const model: DecisionsModel<any> = {
		id: modelId,
		name: modelId,
		api: "systemone",
		provider: id,
		baseUrl: "https://fake.invalid/v1",
		contextWindow: 32_000,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	};
	return {
		id,
		name: id,
		auth: { apiKey: undefined },
		getModels: () => [model],
		postDecisions: async () => ({
			api: "systemone",
			provider: id,
			model: modelId,
			servedModel: modelId,
			answers: {},
			stopReason: "stop",
			timestamp: Date.now(),
		}),
	};
}

describe("DecisionGate", () => {
	it("resolves the configured target once and caches it", async () => {
		const models = createDecisionsModels();
		models.setProvider(fakeProvider("fake", "fake-model"));
		const gate = new DecisionGate({ models, getSettings: () => ({ provider: "fake", model: "fake-model" }) });
		const first = await gate.resolve();
		expect(first?.id).toBe("fake-model");
		expect(await gate.resolve()).toBe(first);
	});

	it("accepts caller overrides independent of settings.decisions", async () => {
		const models = createDecisionsModels();
		models.setProvider(fakeProvider("fake", "fake-model"));
		const gate = new DecisionGate({ models, getSettings: () => ({}) });
		const resolved = await gate.resolve({ provider: "fake", model: "fake-model" });
		expect(resolved?.id).toBe("fake-model");
	});

	it("caches an unreachable target and resolves a new target after reset()", async () => {
		const models = createDecisionsModels();
		models.setProvider(fakeProvider("fake", "fake-model"));
		let settings: { provider?: string; model?: string } = { provider: "missing", model: "missing" };
		const gate = new DecisionGate({ models, getSettings: () => settings });
		expect(await gate.resolve()).toBeUndefined();
		expect(await gate.resolve()).toBeUndefined();
		settings = { provider: "fake", model: "fake-model" };
		expect((await gate.resolve())?.id).toBe("fake-model");
		gate.reset();
		expect((await gate.resolve())?.id).toBe("fake-model");
	});

	it("keeps a bounded trace of decisions", () => {
		const models = createDecisionsModels();
		const gate = new DecisionGate({ models, getSettings: () => ({}), maxTrace: 2 });
		gate.record({ use: "permission", engine: "decision", action: "allow" });
		gate.record({ use: "auto-continue", engine: "local", action: "stop" });
		gate.record({ use: "permission", engine: "llm", action: "prompt", reason: "risky" });
		const trace = gate.getTrace();
		expect(trace).toHaveLength(2);
		expect(trace.map((entry) => entry.action)).toEqual(["stop", "prompt"]);
		expect(trace[1]).toMatchObject({ use: "permission", engine: "llm", reason: "risky" });
		expect(trace[0]?.at).toBeTypeOf("number");
		gate.clearTrace();
		expect(gate.getTrace()).toHaveLength(0);
	});
});
