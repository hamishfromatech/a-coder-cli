/**
 * Amaara Cloud gateway.
 *
 * The gateway also exposes Anthropic's `/v1/messages`, but its streamed
 * `message_start` event is flattened (no `message` envelope) and tool calls are
 * not forwarded, so the coding agent uses the OpenAI chat endpoint for every
 * model in the catalog.
 */
import { openAICompletionsApi } from "../api/openai-completions.lazy.ts";
import { defaultProviderAuthContext } from "../auth/context.ts";
import { envApiKeyAuth } from "../auth/helpers.ts";
import { createProvider, type Provider } from "../models.ts";
import type { Model, OpenAICompletionsCompat } from "../types.ts";

/** OpenAI requests go under `/v1`; the dashboard shares the host. */
export const AMAARA_BASE_URL = "https://monitor.atechds.com";
export const AMAARA_OPENAI_BASE_URL = `${AMAARA_BASE_URL}/v1`;

const AMAARA_OPENAI_COMPAT: OpenAICompletionsCompat = {
	supportsStore: false,
	supportsDeveloperRole: false,
	// Amaara passes reasoning_effort through to the upstream; models without
	// reasoning ignore it, and Ollama-backed models accept "none" as off.
	supportsReasoningEffort: true,
	maxTokensField: "max_tokens",
	supportsStrictMode: false,
	supportsLongCacheRetention: false,
};

export interface AmaaraModelMetadata {
	context_length?: number;
	context_window?: number;
	parameter_size?: string;
	quantization_level?: string;
	families?: string;
	size?: number;
	digest?: string;
	kind?: string;
	usage_level?: number;
	is_edge?: boolean;
	is_edge_batch?: boolean;
	supports_vision?: boolean;
	usage_multiplier?: number;
	input_price_per_1m?: number;
	output_price_per_1m?: number;
}

/** One `data` entry of Amaara's GET /v1/models (OpenAI list shape). */
export interface AmaaraModelListItem {
	id: string;
	object?: string;
	created?: number;
	owned_by?: string;
	metadata?: AmaaraModelMetadata;
}

export interface AmaaraModelListResponse {
	object?: "list";
	data: AmaaraModelListItem[];
}

/** Entries the gateway publishes for non-chat endpoints. */
const NON_CHAT_KINDS = new Set(["embedding", "audio", "image", "video", "rerank"]);

/** Chat and decision models are both usable through chat/completions. */
export function isChatWorthyAmaaraModel(entry: AmaaraModelListItem): boolean {
	const kind = entry.metadata?.kind;
	return kind === undefined || !NON_CHAT_KINDS.has(kind);
}

function positive(value: number | undefined): number | undefined {
	return typeof value === "number" && value > 0 ? value : undefined;
}

/** Amaara reports per-1M-token prices in USD; absent means the gateway did not say. */
function costOf(entry: AmaaraModelListItem): { input: number; output: number; cacheRead: number; cacheWrite: number } {
	return {
		input: positive(entry.metadata?.input_price_per_1m) ?? 0,
		output: positive(entry.metadata?.output_price_per_1m) ?? 0,
		cacheRead: 0,
		cacheWrite: 0,
	};
}

export function createAmaaraModel(id: string, entry?: AmaaraModelListItem): Model<"openai-completions"> {
	const metadata = entry?.metadata;
	const contextWindow = positive(metadata?.context_window) ?? positive(metadata?.context_length) ?? 128000;
	// No output-token field in the catalog. The API layer retries without
	// max_tokens when a model's cap is lower, so a 32k budget is safe.
	const maxTokens = Math.min(32768, contextWindow);
	const input: Array<"text" | "image"> = metadata?.supports_vision === true ? ["text", "image"] : ["text"];
	const reasoning = true;
	const name = id === "amaara/auto" ? "Amaara Cloud: Auto" : `Amaara Cloud: ${id}`;
	const common = {
		id,
		name,
		provider: "amaara",
		reasoning,
		input,
		cost: costOf({ id, metadata }),
		contextWindow,
		maxTokens,
	};

	return {
		...common,
		api: "openai-completions",
		baseUrl: AMAARA_OPENAI_BASE_URL,
		compat: { ...AMAARA_OPENAI_COMPAT },
		thinkingLevelMap: { off: "none" },
	};
}

export async function fetchAmaaraModels(apiKey: string, signal?: AbortSignal): Promise<Model<"openai-completions">[]> {
	const response = await fetch(`${AMAARA_OPENAI_BASE_URL}/models`, {
		headers: {
			Authorization: `Bearer ${apiKey}`,
			accept: "application/json",
		},
		signal,
	});
	if (!response.ok) {
		throw new Error(`Amaara Cloud model refresh failed: ${response.status} ${response.statusText}`);
	}
	const list = (await response.json()) as AmaaraModelListResponse;
	return (list.data ?? [])
		.filter((entry) => entry.id && isChatWorthyAmaaraModel(entry))
		.map((entry) => createAmaaraModel(entry.id, entry));
}

export function amaaraProvider(): Provider<"openai-completions"> {
	const auth = { apiKey: envApiKeyAuth("Amaara Cloud API key", ["AMAARA_API_KEY"]) };

	return createProvider({
		id: "amaara",
		name: "Amaara Cloud",
		baseUrl: AMAARA_OPENAI_BASE_URL,
		auth,
		models: [createAmaaraModel("amaara/auto", { id: "amaara/auto", owned_by: "Amaara Cloud" })],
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
				throw new Error("Amaara Cloud API key not configured");
			}
			return await fetchAmaaraModels(apiKey, context.signal);
		},
	});
}
