/**
 * Fill-in-the-middle completion requests.
 *
 * One request shape per server protocol, built here and executed by the caller.
 * Splitting building from sending keeps the four protocols (Ollama, llama.cpp,
 * OpenAI-compatible, Mistral) testable without a network or a running server.
 *
 * Nothing in this file issues HTTP or touches a model. The IDE's prompt-based
 * fallback ("ask the chat model for an edit instead") is deliberately not
 * ported: `/v1/completions` is deprecated on OpenAI and Anthropic/Gemini have no
 * FIM endpoint, so that path only produced worse output more slowly.
 */

/** Default completion budget. Autocomplete should never run long enough to hold
 * the editor hostage; 300 tokens covers almost any inline block. */
export const DEFAULT_FIM_MAX_TOKENS = 300;

/** How a given server expects prefix/suffix to be sent. */
export type FimWireFormat = "openai-compatible" | "ollama" | "llama-cpp-infill" | "mistral";

/** A model that declares FIM support, from the capability table. */
export interface fimModelInfo {
	model: string;
	format: FimWireFormat;
}

export function buildOpenAICompatibleFimRequest(
	prompt: string,
	suffix: string,
	options: { model?: string; maxTokens?: number; stop?: string[] } = {},
): Record<string, unknown> {
	const request: Record<string, unknown> = {
		model: options.model ?? "",
		prompt,
		suffix,
		max_tokens: options.maxTokens ?? DEFAULT_FIM_MAX_TOKENS,
		stream: false,
	};
	if (options.stop?.length) request.stop = options.stop;
	return request;
}

/**
 * Ollama's native `/api/generate`. `num_predict` caps the reply and `raw: true`
 * stops Ollama from reformatting the completion as if it were chat output.
 */
export function buildOllamaFimRequest(
	prompt: string,
	suffix: string,
	options: { model?: string; maxTokens?: number; stop?: string[] } = {},
): Record<string, unknown> {
	const request: Record<string, unknown> = {
		model: options.model ?? "",
		prompt,
		suffix,
		raw: true,
		stream: false,
		options: { num_predict: options.maxTokens ?? DEFAULT_FIM_MAX_TOKENS },
	};
	if (options.stop?.length) {
		(request.options as Record<string, unknown>).stop = options.stop;
	}
	return request;
}

/**
 * llama.cpp's `/infill`. Unlike the others it takes explicit prefix/suffix fields
 * rather than a prompt, and `input_extra` carries repo-level context: when set,
 * llama.cpp splits on `FIM_FILE_SEP` into per-file blocks.
 */
export function buildLlamaCppInfillRequest(
	prompt: string,
	suffix: string,
	options: { maxTokens?: number; stop?: string[]; fileSep?: string; inputExtra?: string } = {},
): Record<string, unknown> {
	const request: Record<string, unknown> = {
		input_prefix: prompt,
		input_suffix: suffix,
		n_predict: options.maxTokens ?? DEFAULT_FIM_MAX_TOKENS,
		stream: false,
	};
	if (options.stop?.length) request.stop = options.stop;
	if (options.inputExtra) request.input_extra = options.inputExtra;
	return request;
}

/** Mistral's dedicated `/v1/fim/completions` endpoint. */
export function buildMistralFimRequest(
	prompt: string,
	suffix: string,
	options: { model?: string; maxTokens?: number; stop?: string[] } = {},
): Record<string, unknown> {
	const request: Record<string, unknown> = {
		model: options.model ?? "",
		prompt,
		suffix,
		max_tokens: options.maxTokens ?? DEFAULT_FIM_MAX_TOKENS,
		stream: false,
	};
	if (options.stop?.length) request.stop = options.stop;
	return request;
}

/** Endpoint path per format. `undefined` means the caller supplies an absolute URL. */
export const FIM_ENDPOINT_PATHS: Partial<Record<FimWireFormat, string>> = {
	"llama-cpp-infill": "/infill",
	mistral: "/v1/fim/completions",
};

/** Resolve a request body for a format, returning null when the format has no builder. */
export function buildFimRequest(
	format: FimWireFormat,
	prompt: string,
	suffix: string,
	options: { model?: string; maxTokens?: number; stop?: string[]; inputExtra?: string } = {},
): Record<string, unknown> {
	switch (format) {
		case "openai-compatible":
			return buildOpenAICompatibleFimRequest(prompt, suffix, options);
		case "ollama":
			return buildOllamaFimRequest(prompt, suffix, options);
		case "llama-cpp-infill":
			return buildLlamaCppInfillRequest(prompt, suffix, { ...options, inputExtra: options.inputExtra });
		case "mistral":
			return buildMistralFimRequest(prompt, suffix, options);
		// The switch covers every member of FimWireFormat, so this is unreachable for
		// a valid format; the exhaustive check keeps it honest if one is ever added.
		default: {
			const _exhaustive: never = format;
			throw new Error(`unknown FIM wire format "${_exhaustive}"`);
		}
	}
}

/** The completion text of a server response, per format. */
export function parseFimResponse(format: FimWireFormat, payload: unknown): string | undefined {
	if (!payload || typeof payload !== "object") return undefined;
	const body = payload as Record<string, unknown>;
	switch (format) {
		case "openai-compatible": {
			const choices = body.choices as Array<{ text?: string } | undefined> | undefined;
			return choices?.[0]?.text ?? undefined;
		}
		case "ollama":
			return typeof body.response === "string" ? body.response : undefined;
		case "llama-cpp-infill":
			return typeof body.content === "string" ? body.content : undefined;
		case "mistral": {
			const choices = body.choices as Array<{ message?: { content?: unknown } }> | undefined;
			const content = choices?.[0]?.message?.content;
			if (typeof content === "string") return content;
			if (Array.isArray(content)) {
				return content
					.map((chunk) =>
						typeof chunk === "object" && chunk !== null ? String((chunk as { text?: string }).text ?? "") : "",
					)
					.join("");
			}
			return undefined;
		}
		default:
			return undefined;
	}
}
