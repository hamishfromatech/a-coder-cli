import { afterEach, describe, expect, test, vi } from "vitest";
import { builtinDecisionsModels } from "../src/providers/all.ts";
import {
	fetchOpenAICompatibleDecisionModels,
	fetchOpenRouterDecisionModels,
	localDecisionsProviders,
	openrouterDecisionsProvider,
} from "../src/providers/decisions/static.ts";

describe("decision-model provider discovery", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
	});

	test("discovers OpenRouter Decisions models with current endpoint, modalities and pricing", async () => {
		const fetchMock = vi.fn(async (input: unknown) => {
			expect(String(input)).toBe("https://openrouter.ai/api/v1/models?output_modalities=decisions");
			return new Response(
				JSON.stringify({
					data: [
						{
							id: "cloudflare/clef-2",
							name: "Cloudflare: Clef 2",
							context_length: 65536,
							architecture: { input_modalities: ["text", "image"] },
							pricing: { prompt: "0.00000024", completion: "0", input_cache_read: "0.00000012" },
						},
						{
							id: "typesafe/jev-1.16",
							name: "TypeSafe: Jev 1.16",
							context_length: 262144,
							architecture: { input_modalities: ["text", "image"] },
							pricing: { prompt: "0.000000021", completion: "0" },
						},
						{
							id: "nvidia/nemotron-3.5-decision-8b",
							name: "NVIDIA: Nemotron 3.5 Decision 8B",
							context_length: 131072,
							architecture: { input_modalities: ["text"] },
							pricing: { prompt: "0.000000042", completion: "0" },
						},
					],
				}),
				{ status: 200, headers: { "content-type": "application/json" } },
			);
		});
		vi.stubGlobal("fetch", fetchMock);

		const models = await fetchOpenRouterDecisionModels();
		expect(models.map((model) => model.id)).toEqual([
			"cloudflare/clef-2",
			"typesafe/jev-1.16",
			"nvidia/nemotron-3.5-decision-8b",
		]);
		expect(models[0]).toMatchObject({
			provider: "openrouter",
			baseUrl: "https://openrouter.ai/api/v1",
			systemonePath: "/decisions",
			contextWindow: 65536,
			input: ["text", "image"],
		});
		expect(models[0]?.cost.input).toBeCloseTo(0.24, 6);
		expect(models[1]?.cost.input).toBeCloseTo(0.021, 6);
		expect(models[2]?.input).toEqual(["text"]);
	});

	test("OpenRouter provider refresh replaces the static fallback rows with the live catalog", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(
				async () =>
					new Response(
						JSON.stringify({
							data: [
								{
									id: "cloudflare/clef-2",
									name: "Cloudflare: Clef 2",
									context_length: 65536,
									architecture: { input_modalities: ["text", "image"] },
								},
							],
						}),
						{ status: 200, headers: { "content-type": "application/json" } },
					),
			),
		);
		const provider = openrouterDecisionsProvider();
		expect(provider.getModels().map((model) => model.id)).toContain("cloudflare/clef-2");
		await provider.refreshModels?.();
		expect(provider.getModels().map((model) => model.id)).toEqual(["cloudflare/clef-2"]);
		expect(provider.getModels()[0]?.systemonePath).toBe("/decisions");
	});

	test("discovers TypeSafe models from its authenticated /v1/models catalog", async () => {
		vi.stubEnv("TYPESAFE_API_KEY", "ts-secret");
		const fetchMock = vi.fn(async (input: unknown, init?: { headers?: Record<string, string> }) => {
			expect(String(input)).toBe("https://api.typesafe.ai/v1/models");
			expect(init?.headers?.authorization).toBe("Bearer ts-secret");
			return new Response(
				JSON.stringify({
					models: [
						{ name: "jev-latest", description: "Latest Jev alias", release_date: "2026-12-01" },
						{ name: "jev-1.17", description: "Jev 1.17", release_date: "2026-12-10" },
					],
				}),
				{ status: 200, headers: { "content-type": "application/json" } },
			);
		});
		vi.stubGlobal("fetch", fetchMock);
		const models = builtinDecisionsModels();
		await models.refresh("typesafe");
		const typeSafe = models.getModels("typesafe");
		expect(typeSafe.map((model) => model.id)).toEqual(["jev-latest", "jev-1.17"]);
		expect(typeSafe[1]).toMatchObject({
			provider: "typesafe",
			baseUrl: "https://api.typesafe.ai/v1",
			input: ["text", "image"],
			contextWindow: 262144,
		});
		expect(typeSafe[1]?.name).toContain("Jev 1.17");
	});

	test("refreshes Ollama Cloud decision models through builtin provider auth", async () => {
		vi.stubEnv("OLLAMA_API_KEY", "ollama-secret");
		const fetchMock = vi.fn(
			async (input: unknown) =>
				new Response(
					JSON.stringify(
						String(input).endsWith("/api/tags")
							? {
									models: [
										{ name: "clef-2:35b-a3b", model: "clef-2:35b-a3b", capabilities: ["decision", "vision"] },
										{ name: "clef:27b", model: "clef:27b", capabilities: ["decision", "vision"] },
									],
								}
							: { data: [] },
					),
					{ status: 200, headers: { "content-type": "application/json" } },
				),
		);
		vi.stubGlobal("fetch", fetchMock);
		const models = builtinDecisionsModels();
		await models.refresh("ollama-cloud");
		const cloud = models.getModels("ollama-cloud");
		expect(cloud.map((model) => model.id)).toEqual(["clef-2:35b-a3b", "clef:27b"]);
		expect(cloud[0]).toMatchObject({
			provider: "ollama-cloud",
			contextWindow: 65536,
			input: ["text", "image"],
		});
		expect(cloud[0]?.name).toContain("cloud");
	});

	test("discovers decision models on LM Studio native models API and ignores chat models", async () => {
		const fetchMock = vi.fn(async (input: unknown) => {
			expect(String(input)).toBe("http://localhost:1234/api/v0/models");
			return new Response(
				JSON.stringify({
					data: [
						{ id: "clef-2:35b-a3b", type: "llm", capabilities: ["vision"], max_context_length: 65536 },
						{ id: "qwen3:8b", type: "llm" },
					],
				}),
				{ status: 200, headers: { "content-type": "application/json" } },
			);
		});
		vi.stubGlobal("fetch", fetchMock);
		const models = await fetchOpenAICompatibleDecisionModels("lm-studio", "http://localhost:1234/v1");
		expect(models.map((model) => model.id)).toEqual(["clef-2:35b-a3b"]);
		expect(models[0]).toMatchObject({
			provider: "lm-studio",
			contextWindow: 65536,
			input: ["text", "image"],
		});
		const provider = localDecisionsProviders().find((entry) => entry.id === "lm-studio");
		await provider?.refreshModels?.({ auth: { apiKey: "not-needed", baseUrl: "http://localhost:1234/v1" } });
		expect(provider?.getModels().map((model) => model.id)).toEqual(["clef-2:35b-a3b"]);
	});
});
