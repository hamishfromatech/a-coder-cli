// OpenRouter's per-key model list (`personalizeOpenRouterCatalog`), apart from the provider and its
// model data so a host can personalize a catalog without loading them.

import type { RefreshModelsContext } from "../models.ts";
import type { AnyModel, ModelCost, ModelCostTier } from "../types.ts";
import { isModelType } from "../utils/model-operations.ts";

/** OpenRouter's per-token prices, as decimal strings. */
export interface OpenRouterPricing {
	prompt?: string;
	completion?: string;
	input_cache_read?: string;
	input_cache_write?: string;
	/** Image output tokens; `completion` then prices the text and reasoning output of the same response. */
	image_output?: string;
	overrides?: OpenRouterPricingOverride[];
}

/** A conditional price. `min_prompt_tokens` selects prompt-length pricing; `utc_*` fields select time-of-day or weekday pricing. Missing rates keep the base price. */
export interface OpenRouterPricingOverride {
	min_prompt_tokens?: number;
	utc_start?: number;
	utc_end?: number;
	utc_days?: string[];
	prompt?: string;
	completion?: string;
	input_cache_read?: string;
	input_cache_write?: string;
}

/** The fields pi reads from a model in OpenRouter's `GET /models` and `GET /models/user`. */
export interface OpenRouterModel {
	id: string;
	context_length?: number | null;
	top_provider?: { context_length?: number | null; max_completion_tokens?: number | null };
	pricing?: OpenRouterPricing;
}

/** Convert one $/token price to $/1M tokens. 0 means free. Missing, invalid and negative prices use the fallback. */
function perMillion(value: string | undefined, fallback: number): number {
	const perToken = Number.parseFloat(value ?? "");
	return perToken >= 0 ? Number((perToken * 1_000_000).toFixed(6)) : fallback;
}

/** Convert OpenRouter's $/token prices to pi's $/1M tokens. */
export function openRouterCost(pricing: OpenRouterPricing | undefined): ModelCost {
	const base = {
		input: perMillion(pricing?.prompt, 0),
		output: perMillion(pricing?.completion, 0),
		cacheRead: perMillion(pricing?.input_cache_read, 0),
		cacheWrite: perMillion(pricing?.input_cache_write, 0),
	};
	const tiers = (pricing?.overrides ?? []).flatMap((override): ModelCostTier[] => {
		if (
			override.min_prompt_tokens === undefined ||
			override.utc_start !== undefined ||
			override.utc_end !== undefined ||
			override.utc_days !== undefined
		) {
			return [];
		}
		return [
			{
				inputTokensAbove: override.min_prompt_tokens,
				input: perMillion(override.prompt, base.input),
				output: perMillion(override.completion, base.output),
				cacheRead: perMillion(override.input_cache_read, base.cacheRead),
				cacheWrite: perMillion(override.input_cache_write, base.cacheWrite),
			},
		];
	});
	return tiers.length > 0 ? { ...base, tiers } : base;
}

/** OpenRouter's API address, the provider's default. */
export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

const OPENROUTER_USER_MODELS_TIMEOUT_MS = 15_000;

/** What `personalizeOpenRouterCatalog` reads of a refresh: the key, the provider's address and the refresh's signal. */
export type PersonalizeContext = Pick<RefreshModelsContext, "credential" | "baseUrl" | "signal">;

/**
 * Restrict an OpenRouter catalog to the chat models the key may use, with the key's limits and
 * prices from `GET /models/user`. Image and classifier models are returned unchanged. A missing
 * limit keeps the catalog value. The request uses the provider's configured base URL, so regional
 * endpoints such as `https://us.openrouter.ai/api/v1` apply their region's filtering. When the
 * endpoint rejects the key (401/403) or does not exist (404), for example with a proxy configured
 * in models.json, the catalog is returned unchanged.
 */
export async function personalizeOpenRouterCatalog(
	catalog: readonly AnyModel[],
	context: PersonalizeContext,
): Promise<readonly AnyModel[]> {
	const key = context.credential?.type === "oauth" ? context.credential.access : context.credential?.key;
	if (!key) return catalog;
	const response = await fetch(`${(context.baseUrl ?? OPENROUTER_BASE_URL).replace(/\/+$/, "")}/models/user`, {
		headers: { accept: "application/json", authorization: `Bearer ${key}` },
		signal: AbortSignal.any([context.signal, AbortSignal.timeout(OPENROUTER_USER_MODELS_TIMEOUT_MS)]),
	});
	if (response.status === 401 || response.status === 403 || response.status === 404) return catalog;
	if (!response.ok) throw new Error(`OpenRouter model list request failed: ${response.status}`);
	const body: unknown = await response.json();
	if (typeof body !== "object" || body === null || !("data" in body) || !Array.isArray(body.data)) {
		throw new Error("Invalid OpenRouter model list response");
	}
	const allowed = new Map<string, OpenRouterModel>();
	for (const entry of body.data as unknown[]) {
		if (typeof entry === "object" && entry !== null && "id" in entry && typeof entry.id === "string") {
			allowed.set(entry.id, entry as OpenRouterModel);
		}
	}
	return catalog.flatMap((model): AnyModel[] => {
		if (!isModelType(model, "chat")) return [model];
		const entry = allowed.get(model.id);
		if (!entry) return [];
		return [
			{
				...model,
				// `||`: OpenRouter reports a missing limit as absent, null or 0, like the generator's fallback.
				contextWindow: entry.top_provider?.context_length || entry.context_length || model.contextWindow,
				maxTokens: entry.top_provider?.max_completion_tokens || model.maxTokens,
				cost: entry.pricing ? openRouterCost(entry.pricing) : model.cost,
			},
		];
	});
}
