import { describe, expect, it, vi } from "vitest";
import { builtinProviders } from "../src/providers/all.ts";
import {
	AMAARA_OPENAI_BASE_URL,
	createAmaaraModel,
	fetchAmaaraModels,
	isChatWorthyAmaaraModel,
} from "../src/providers/amaara.ts";

describe("isChatWorthyAmaaraModel", () => {
	it("keeps chat, decision and unclassified entries", () => {
		expect(isChatWorthyAmaaraModel({ id: "a", metadata: { kind: "chat" } })).toBe(true);
		expect(isChatWorthyAmaaraModel({ id: "a", metadata: { kind: "decision" } })).toBe(true);
		expect(isChatWorthyAmaaraModel({ id: "a" })).toBe(true);
	});

	it("drops non-chat endpoints", () => {
		expect(isChatWorthyAmaaraModel({ id: "a", metadata: { kind: "embedding" } })).toBe(false);
		expect(isChatWorthyAmaaraModel({ id: "a", metadata: { kind: "image" } })).toBe(false);
		expect(isChatWorthyAmaaraModel({ id: "a", metadata: { kind: "audio" } })).toBe(false);
	});
});

describe("createAmaaraModel", () => {
	it("prefers context_window and reads vision, pricing and family metadata", () => {
		const model = createAmaaraModel("kimi-k3.1-pro", {
			id: "kimi-k3.1-pro",
			owned_by: "Ollama Cloud",
			metadata: {
				context_length: 1048576,
				context_window: 65536,
				supports_vision: true,
				input_price_per_1m: 2,
				output_price_per_1m: 10,
			},
		});
		expect(model.api).toBe("openai-completions");
		expect(model.baseUrl).toBe(AMAARA_OPENAI_BASE_URL);
		expect(model.contextWindow).toBe(65536);
		expect(model.maxTokens).toBe(32768);
		expect(model.input).toEqual(["text", "image"]);
		expect(model.cost.input).toBe(2);
		expect(model.cost.output).toBe(10);
		expect(model.reasoning).toBe(true);
		expect(model.thinkingLevelMap).toEqual({ off: "none" });
		expect(model.name).toBe("Amaara Cloud: kimi-k3.1-pro");
	});

	it("keeps Anthropic-owned models on the OpenAI endpoint", () => {
		const model = createAmaaraModel("claude-sonnet-4-5", {
			id: "claude-sonnet-4-5",
			owned_by: "Anthropic",
			metadata: { context_window: 200000, supports_vision: true },
		});
		expect(model.api).toBe("openai-completions");
		expect(model.baseUrl).toBe(AMAARA_OPENAI_BASE_URL);
		expect(model.input).toEqual(["text", "image"]);
	});

	it("gives the auto router sane defaults", () => {
		const model = createAmaaraModel("amaara/auto", { id: "amaara/auto", owned_by: "Amaara Cloud" });
		expect(model.name).toBe("Amaara Cloud: Auto");
		expect(model.contextWindow).toBe(128000);
		expect(model.maxTokens).toBe(32768);
		expect(model.input).toEqual(["text"]);
		expect(model.cost).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
	});
});

describe("fetchAmaaraModels", () => {
	it("parses the OpenAI list shape and drops non-chat entries", async () => {
		const fetchMock = vi.fn(async () =>
			Response.json({
				object: "list",
				data: [
					{
						id: "gemma4:31b",
						owned_by: "Ollama Cloud",
						metadata: { context_window: 128000, supports_vision: true },
					},
					{ id: "embed-1", metadata: { kind: "embedding" } },
				],
			}),
		);
		vi.stubGlobal("fetch", fetchMock);
		try {
			const models = await fetchAmaaraModels("aa-test");
			expect(models.map((model) => model.id)).toEqual(["gemma4:31b"]);
			expect(fetchMock).toHaveBeenCalledWith(
				`${AMAARA_OPENAI_BASE_URL}/models`,
				expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer aa-test" }) }),
			);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("surfaces a failed refresh", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response("nope", { status: 401, statusText: "Unauthorized" })),
		);
		try {
			await expect(fetchAmaaraModels("aa-test")).rejects.toThrow("Amaara Cloud model refresh failed: 401");
		} finally {
			vi.unstubAllGlobals();
		}
	});
});

describe("amaaraProvider", () => {
	it("is registered with both API implementations", () => {
		const provider = builtinProviders().find((entry) => entry.id === "amaara");
		expect(provider?.name).toBe("Amaara Cloud");
		expect(provider?.getModels().map((model) => model.id)).toContain("amaara/auto");
	});
});
