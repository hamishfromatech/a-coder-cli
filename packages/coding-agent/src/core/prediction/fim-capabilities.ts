/**
 * Which models can do FIM, and how they want the request.
 *
 * Verified 2026-12-10 against primary docs:
 *   - Mistral has a dedicated `POST /v1/fim/completions`; `codestral-latest`'s free
 *     tier ended late 2026, so it is now paid per token.
 *   - DeepSeek's FIM is beta only: `base_url=https://api.deepseek.com/beta`, legacy
 *     `/completions` with a `suffix`, and 4K max output.
 *   - Ollama takes `suffix` on `/api/generate`.
 *   - llama.cpp exposes `/infill` (`input_prefix` / `input_suffix`), plus the newer
 *     repo-level `input_extra`.
 *   - OpenAI-compatible `/v1/completions` + `suffix` covers vLLM, LM Studio and
 *     LiteLLM.
 *
 * OpenAI is deliberately absent: `/v1/completions` is deprecated and no OpenAI model
 * advertises FIM. Anthropic and Gemini have none either. Providers without a row are
 * simply not offered autocomplete, rather than falling back to "ask the chat model".
 */

import type { FimWireFormat } from "./fim.ts";

export interface fimCapability {
	format: FimWireFormat;
	/** Models that support FIM on this provider. `null` means every listed model. */
	models: string[] | null;
	/** DeepSeek's beta endpoint is a different base URL from the chat one. */
	baseUrlOverride?: string;
	note?: string;
}

export const FIM_PROVIDERS: Record<string, fimCapability> = {
	mistral: {
		format: "mistral",
		models: null,
		note: "dedicated /v1/fim/completions endpoint; codestral is paid per token since late 2026",
	},
	deepseek: {
		format: "openai-compatible",
		models: null,
		baseUrlOverride: "https://api.deepseek.com/beta",
		note: "beta only; legacy /completions with suffix, 4K max output",
	},
	ollama: { format: "ollama", models: null },
	"llama-cpp": { format: "llama-cpp-infill", models: null, note: "/infill natively applies the model's FIM tokens" },
	"lm-studio": { format: "openai-compatible", models: null },
	vllm: { format: "openai-compatible", models: null },
	litellm: { format: "openai-compatible", models: null },
	unsloth: { format: "openai-compatible", models: null },
	sglang: { format: "openai-compatible", models: null },
};

/** True when a model on this provider is known to accept prefix/suffix. */
export function supportsFim(provider: string, modelId?: string): boolean {
	const capability = FIM_PROVIDERS[provider];
	if (!capability) return false;
	return capability.models === null || (modelId !== undefined && capability.models.includes(modelId));
}

/** Wire format per provider, from the capability table. */
export const FIM_FORMAT_BY_PROVIDER: Record<string, import("./fim.ts").FimWireFormat> = Object.fromEntries(
	Object.entries(FIM_PROVIDERS).map(([provider, capability]) => [provider, capability.format]),
);

/** Base URLs that override the model's own `baseUrl`, from the capability table. */
export const FIM_BASE_URL_OVERRIDE: Record<string, string> = Object.fromEntries(
	Object.entries(FIM_PROVIDERS)
		.filter(([, capability]) => capability.baseUrlOverride)
		.map(([provider, capability]) => [provider, capability.baseUrlOverride!]),
);
