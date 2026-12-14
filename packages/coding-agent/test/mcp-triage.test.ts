/**
 * MCP triage — one yes/no per server, thresholds, the server cap, batching, and
 * the gate that holds tool registration until the selection lands.
 */

import type { DecisionResult, DecisionsModel } from "@earendil-works/pi-ai";
import type { DecisionsModels } from "@earendil-works/pi-ai/compat";
import { describe, expect, it, vi } from "vitest";
import {
	applyMcpSelection,
	createMcpToolGate,
	offerMcpServerTools,
	selectAllMcpServers,
} from "../src/core/mcp/gate.ts";
import { decideMcpTriage } from "../src/core/mcp/triage.ts";
import type { McpServerConfig } from "../src/core/mcp/types.ts";

const MODEL = {
	id: "clef:27b",
	provider: "ollama-cloud",
	api: "systemone",
	name: "Clef 27B",
	input: ["text"],
	contextWindow: 65536,
} as unknown as DecisionsModel<"systemone">;

function server(name: string, disabled = false): McpServerConfig {
	return {
		name,
		transport: "http",
		commandOrUrl: `https://example.test/${name}/mcp`,
		...(disabled ? { disabled: true } : {}),
	};
}

const SERVERS = [server("github"), server("trypost"), server("comfy"), server("context7")];

function modelsAnswering(probabilities: Record<string, number>): DecisionsModels {
	return {
		postDecisions: vi.fn(async (_model: unknown, context: { questions: Record<string, unknown> }) => {
			const answers: Record<string, unknown> = {};
			for (const key of Object.keys(context.questions)) {
				answers[key] = { type: "noul", noul: probabilities[key] ?? 0 };
			}
			return {
				stopReason: "stop",
				answers,
				usage: { inputTokens: 120, outputTokens: 4 },
			} as unknown as DecisionResult;
		}),
	} as unknown as DecisionsModels;
}

describe("decideMcpTriage", () => {
	it("selects servers above the probability floor and skips the rest", async () => {
		const models = modelsAnswering({ github: 0.93, trypost: 0.04, comfy: 0.02, context7: 0.6 });
		const result = await decideMcpTriage({ requestText: "open a PR on the repo", servers: SERVERS }, models, MODEL);
		expect(result.source).toBe("decision");
		expect(result.selected.map((entry) => entry.name)).toEqual(["github", "context7"]);
		expect(result.skipped.map((entry) => entry.name)).toEqual(["trypost", "comfy"]);
		expect(result.tokensIn).toBe(120);
	});

	it("keeps alwaysInclude servers whatever the model says", async () => {
		const models = modelsAnswering({ github: 0.1 });
		const result = await decideMcpTriage(
			{ requestText: "write a caption", servers: SERVERS, alwaysInclude: ["context7"] },
			models,
			MODEL,
		);
		expect(result.selected.map((entry) => entry.name)).toContain("context7");
	});

	it("caps the selection and prefers the most likely servers", async () => {
		const models = modelsAnswering({ github: 0.9, trypost: 0.8, comfy: 0.7, context7: 0.6 });
		const result = await decideMcpTriage({ requestText: "anything", servers: SERVERS, maxServers: 2 }, models, MODEL);
		expect(result.selected.map((entry) => entry.name)).toEqual(["github", "trypost"]);
	});

	it("never selects a disabled server", async () => {
		const models = modelsAnswering({ github: 0.99 });
		const result = await decideMcpTriage(
			{ requestText: "anything", servers: [...SERVERS, server("godot", true)] },
			models,
			MODEL,
		);
		expect(result.selected.map((entry) => entry.name)).not.toContain("godot");
	});

	it("falls back to every enabled server when the model throws", async () => {
		const models = {
			postDecisions: vi.fn(async () => {
				throw new Error("connect ECONNREFUSED");
			}),
		} as unknown as DecisionsModels;
		const result = await decideMcpTriage({ requestText: "anything", servers: SERVERS }, models, MODEL);
		expect(result.source).toBe("all");
		expect(result.selected).toHaveLength(4);
	});

	it("puts the chosen skills into the state so the classifier sees how the task runs", async () => {
		const postDecisions = vi.fn(
			async (..._args: unknown[]) => ({ stopReason: "stop", answers: {} }) as DecisionResult,
		);
		const models = { postDecisions } as unknown as DecisionsModels;
		await decideMcpTriage(
			{
				requestText: "reply to the comments",
				servers: SERVERS,
				skills: [{ name: "tiktok-comment-replies", description: "Reply via Studio in Chrome DevTools" }],
			},
			models,
			MODEL,
		);
		const context = postDecisions.mock.calls[0]?.[1] as unknown as { state: string };
		expect(context.state).toContain("tiktok-comment-replies");
		expect(context.state).toContain("Request:");
	});

	it("batches beyond the 64-question wire limit", async () => {
		const many = Array.from({ length: 70 }, (_, index) => server(`server-${index}`));
		const postDecisions = vi.fn(
			async (..._args: unknown[]) => ({ stopReason: "stop", answers: {} }) as DecisionResult,
		);
		const models = { postDecisions } as unknown as DecisionsModels;
		const result = await decideMcpTriage({ requestText: "anything", servers: many }, models, MODEL);
		expect(postDecisions).toHaveBeenCalledTimes(2);
		// No answers -> the safe path is every server.
		expect(result.source).toBe("all");
	});
});

describe("mcp tool gate", () => {
	it("holds registrations until a selection lands, then releases only the chosen servers", () => {
		const gate = createMcpToolGate(SERVERS);
		const registered: string[] = [];
		offerMcpServerTools(gate, "github", () => registered.push("github"));
		offerMcpServerTools(gate, "trypost", () => registered.push("trypost"));
		expect(registered).toEqual([]);
		applyMcpSelection(gate, ["github"]);
		expect(registered).toEqual(["github"]);
	});

	it("registers immediately once a selection exists", () => {
		const gate = createMcpToolGate(SERVERS);
		applyMcpSelection(gate, ["trypost"]);
		const registered: string[] = [];
		offerMcpServerTools(gate, "trypost", () => registered.push("trypost"));
		offerMcpServerTools(gate, "github", () => registered.push("github"));
		expect(registered).toEqual(["trypost"]);
	});

	it("releases every enabled server when triage is skipped", () => {
		const gate = createMcpToolGate(SERVERS);
		const registered: string[] = [];
		for (const entry of SERVERS) offerMcpServerTools(gate, entry.name, () => registered.push(entry.name));
		selectAllMcpServers(gate);
		expect(registered).toEqual(["github", "trypost", "comfy", "context7"]);
	});

	it("registers straight away when there is no gate", () => {
		const registered: string[] = [];
		offerMcpServerTools(undefined, "github", () => registered.push("github"));
		expect(registered).toEqual(["github"]);
	});
});
