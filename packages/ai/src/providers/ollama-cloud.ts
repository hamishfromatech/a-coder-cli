import { openAICompletionsApi } from "../api/openai-completions.lazy.ts";
import { defaultProviderAuthContext } from "../auth/context.ts";
import { envApiKeyAuth } from "../auth/helpers.ts";
import { createProvider, type Provider } from "../models.ts";
import type { Model, OpenAICompletionsCompat } from "../types.ts";
import { OLLAMA_CLOUD_MODELS } from "./ollama-cloud.models.ts";
import {
	fetchOllamaShowCaps,
	type OllamaShowCaps,
	type OllamaTagsResponse,
	parseContextLengthFromModelInfo,
} from "./ollama-context.ts";

const OLLAMA_CLOUD_COMPAT: OpenAICompletionsCompat = {
	supportsStore: false,
	supportsDeveloperRole: false,
	// Ollama maps `reasoning_effort: "none"` to thinking disabled and accepts
	// the other levels as thinking on (verified against ollama.com, 2026-11).
	supportsReasoningEffort: true,
	maxTokensField: "max_tokens",
	supportsStrictMode: false,
	supportsLongCacheRetention: false,
	// Ollama Cloud's gateway rejects request bodies above ~16MB with 400
	// "failed to read request body". Images accumulate in history (every
	// turn re-sends the full conversation), so cap the total image payload
	// per request and elide the oldest images beyond it.
	maxImageBytesPerRequest: 12 * 1024 * 1024,
};

export interface OllamaCloudModelCaps {
	contextWindow?: number;
	maxTokens?: number;
	/** Server-reported capability tags (`vision`, `thinking`, `tools`, ...). */
	capabilities?: readonly string[];
}

export async function resolveOllamaCloudModelCaps(
	id: string,
	apiKey: string,
	signal?: AbortSignal,
): Promise<OllamaShowCaps | undefined> {
	return fetchOllamaShowCaps("https://ollama.com/v1", id, {
		apiKey,
		signal,
		timeoutMs: 8000,
	});
}

export function createOllamaCloudModel(id: string, caps?: OllamaCloudModelCaps): Model<"openai-completions"> {
	const idLower = id.toLowerCase();
	const isKimi = idLower.includes("kimi");
	const defaultContextWindow = isKimi ? 1048576 : 128000;
	const contextWindow = caps?.contextWindow && caps.contextWindow > 0 ? caps.contextWindow : defaultContextWindow;
	// Ollama Cloud's /api/show returns context_length (input + output budget) and
	// exposes no output-token field. The server enforces the output cap per model
	// with 400 "max_tokens exceeds model's maximum output tokens"; probed
	// 2026-09: for glm-5.3-flash the cap equals context_length (1048576), and the
	// API layer already retries without max_tokens for models whose cap is lower.
	// So default the output budget to the full context window. DeepSeek models
	// are the known exception: they cap at 65536.
	const maxTokens =
		caps?.maxTokens && caps.maxTokens > 0 && caps.maxTokens <= contextWindow
			? caps.maxTokens
			: idLower.includes("deepseek")
				? Math.min(65536, contextWindow)
				: contextWindow;
	const vision = caps?.capabilities?.includes("vision") ?? false;
	const reasoning = caps?.capabilities?.includes("thinking") ?? false;
	return {
		id,
		name: `Ollama Cloud: ${id}`,
		api: "openai-completions",
		provider: "ollama-cloud",
		baseUrl: "https://ollama.com/v1",
		compat: { ...OLLAMA_CLOUD_COMPAT },
		reasoning,
		thinkingLevelMap: reasoning ? { off: "none" } : undefined,
		input: vision ? ["text", "image"] : ["text"],
		cost: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
		},
		contextWindow,
		maxTokens,
	};
}

export async function fetchOllamaCloudModels(
	apiKey: string,
	signal?: AbortSignal,
): Promise<Model<"openai-completions">[]> {
	// Ollama Cloud serves model tags at the native /api/tags endpoint. The
	// OpenAI-compatible /v1/models list is also available but doesn't carry
	// context windows, so we prefer /api/tags and fill in details from
	// /api/show when the server exposes them.
	const tagsRes = await fetch("https://ollama.com/api/tags", {
		headers: {
			Authorization: `Bearer ${apiKey}`,
			accept: "application/json",
		},
		signal,
	});
	if (!tagsRes.ok) {
		throw new Error(`Ollama Cloud model refresh failed: ${tagsRes.status} ${tagsRes.statusText}`);
	}
	const tagsJson = (await tagsRes.json()) as OllamaTagsResponse;
	const tags = tagsJson.models ?? [];

	// Ollama Cloud `/api/tags` reports capabilities on current servers, but
	// `/api/show` remains the only source for the context window (and stays
	// authoritative for capabilities). Probe every model in parallel; fall back
	// to the tag list when a probe fails.
	const models = await Promise.all(
		tags.map(async (tag) => {
			const name = tag.name || tag.model;
			if (!name) return undefined;
			const tagsContextWindow = parseContextLengthFromModelInfo(tag.model_info);
			const caps = await resolveOllamaCloudModelCaps(name, apiKey, signal);
			return createOllamaCloudModel(name, {
				contextWindow: caps?.contextWindow ?? tagsContextWindow,
				capabilities: caps?.capabilities ?? tag.capabilities,
			});
		}),
	);
	return models.filter((m): m is Model<"openai-completions"> => m !== undefined);
}

export function ollamaCloudProvider(): Provider<"openai-completions"> {
	const auth = { apiKey: envApiKeyAuth("Ollama Cloud API key", ["OLLAMA_API_KEY"]) };

	return createProvider({
		id: "ollama-cloud",
		name: "Ollama Cloud",
		baseUrl: "https://ollama.com/v1",
		auth,
		models: Object.values(OLLAMA_CLOUD_MODELS),
		api: openAICompletionsApi(),
		refreshReplacesModels: true,
		fetchModels: async (context) => {
			const resolved = await auth.apiKey.resolve({
				ctx: defaultProviderAuthContext(),
				credential: context.credential?.type === "api_key" ? context.credential : undefined,
				signal: context.signal,
			});
			const apiKey = resolved?.auth.apiKey;
			if (!apiKey) {
				throw new Error("Ollama Cloud API key not configured");
			}
			return await fetchOllamaCloudModels(apiKey, context.signal);
		},
	});
}
