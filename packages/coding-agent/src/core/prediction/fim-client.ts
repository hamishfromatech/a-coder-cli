/**
 * Send one FIM completion request.
 *
 * Deliberately narrow: prefix/suffix in, text out. No tool schemas, no streaming,
 * no session, no prompt-cache write — an inline completion is a throwaway request
 * and must not be able to pollute the chat's cached context or cost anything for
 * typing a single character.
 */

import { buildFimRequest, DEFAULT_FIM_MAX_TOKENS, type FimWireFormat, parseFimResponse } from "./fim.ts";
import { supportsFim } from "./fim-capabilities.ts";

/** Requests are cheap but can hang on a half-awake local server; fail fast instead. */
export const DEFAULT_FIM_TIMEOUT_MS = 3_000;

/** Stop tokens that make a completion end at the end of an expression or block. */
export const DEFAULT_FIM_STOP: string[] = ["```", "\n\ndef ", "\n\nclass "];

export interface fimRequestOptions {
	prefix: string;
	suffix: string;
	format: FimWireFormat;
	model?: string;
	baseUrl?: string;
	maxTokens?: number;
	stop?: string[];
	signal?: AbortSignal;
	/** Repo-level context for llama.cpp's `input_extra`. */
	inputExtra?: string;
	/** Milliseconds before the request is abandoned. Default {@link DEFAULT_FIM_TIMEOUT_MS}. */
	timeout?: number;
}

export interface fimSendAuth {
	apiKey?: string | undefined;
	headers?: Record<string, string> | undefined;
}

export type fimSendResult =
	| {
			ok: true;
			text: string;
	  }
	| {
			ok: false;
			error: string;
			/**
			 * Why it failed, so a caller can tell a timeout from a deliberate cancel without parsing
			 * error prose. Callers that treat "aborted" as normal and everything else as a failure
			 * depend on this being set consistently.
			 */
			reason?: "timeout" | "aborted" | "network" | "http" | "no-content" | "bad-config";
	  };

/** Trim a base URL to an origin-ish prefix with no trailing slash. */
function normalizeBaseUrl(baseUrl: string | undefined): string | undefined {
	if (!baseUrl) return undefined;
	return baseUrl.replace(/\/+$/, "") || undefined;
}

/** Path for a format, falling back to the OpenAI-compatible completions route. */
/**
 * Append `rest` to a base that may or may not already end in `/v1`.
 *
 * Both spellings arrive here: this codebase stores OpenAI-compatible bases as
 * `https://host/v1` (that is how every provider registry entry looks), while settings and
 * hand-configured values often omit it. Joining blindly produced `/v1/v1/completions`,
 * which servers answer with a 400 or, worse, silently route elsewhere.
 */
function joinV1Aware(baseUrl: string | undefined, rest: string): string {
	const base = normalizeBaseUrl(baseUrl);
	if (!base) throw new Error("a completion request needs a base URL");

	// A base that already carries a path is an API root, not a host: DeepSeek's beta endpoint
	// is https://api.deepseek.com/beta and its completions live directly beneath that. Prefixing
	// `/v1` there produced /beta/v1/completions, which 404s for every request.
	const pathname = new URL(base).pathname.replace(/\/+$/, "") || "/";
	if (pathname !== "/") return `${base}/${rest}`;

	return `${base}/v1/${rest}`;
}

function endpointFor(format: FimWireFormat, baseUrl?: string): string | undefined {
	// Native APIs hang off the origin rather than off `/v1`: llama.cpp serves `/infill` at
	// the root while also offering an OpenAI-compatible tree under `/v1`, and Ollama's
	// `/api/*` is likewise separate from its OpenAI-compatible endpoint. Appending either
	// of these to a `/v1` base yields a 404, so both drop back to the origin.
	const base = normalizeBaseUrl(baseUrl);
	if (!base) return undefined;

	const origin = new URL(base).origin;

	switch (format) {
		case "llama-cpp-infill":
			return `${origin}/infill`;
		case "ollama":
			return `${origin}/api/generate`;
		case "mistral":
			// Mistral's FIM endpoint is a sibling of /v1/chat/completions.
			return joinV1Aware(baseUrl, "fim/completions");
		default:
			return joinV1Aware(baseUrl, "completions");
	}
}

/** Auth headers: Bearer when an API key is present, nothing otherwise. */
function authHeaders(auth: fimSendAuth | undefined): Record<string, string> {
	const headers: Record<string, string> = { "Content-Type": "application/json" };
	if (auth?.headers) Object.assign(headers, auth.headers);
	const apiKey = auth?.apiKey;
	if (apiKey && !headers.Authorization && !headers.authorization) {
		headers.Authorization = `Bearer ${apiKey}`;
	}
	return headers;
}

/**
 * Build and execute a FIM request. Returns the completion text or an error string;
 * never throws, so a dead autocomplete must never break the surrounding call site.
 */
export async function sendFimRequest(
	options: fimRequestOptions & { auth?: fimSendAuth; provider?: string },
): Promise<fimSendResult> {
	if (options.provider && !supportsFim(options.provider)) {
		return { ok: false, error: `${options.provider} models do not support FIM` };
	}

	// buildFimRequest throws on a format it does not know. That value can come from
	// configuration rather than code, so an unknown provider mapping must fail this
	// one request instead of crashing the session.
	let body: Record<string, unknown>;
	try {
		body = buildFimRequest(options.format, options.prefix, options.suffix, {
			model: options.model,
			maxTokens: options.maxTokens ?? DEFAULT_FIM_MAX_TOKENS,
			stop: options.stop ?? DEFAULT_FIM_STOP,
			inputExtra: options.inputExtra,
		});
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : String(error) };
	}

	// Both the URL and the timer belong inside this try: `joinV1Aware` rejects a base it cannot
	// parse, and the function's contract is that a bad configuration fails one request rather
	// than throwing at the caller. Either failure has to reach the same error path as the fetch.
	const controller = new AbortController();
	let timedOut = false;
	let timeout: NodeJS.Timeout | undefined;

	try {
		const url = endpointFor(options.format, options.baseUrl);
		if (!url) return { ok: false, error: "FIM request has no endpoint" };

		// `timeout: 0` means "no timeout", matching how this codebase documents zero for other
		// deadlines. Passed through unchanged it scheduled an abort on the next tick and made every
		// completion fail instantly — a setting that looked like it disabled the timer instead.
		const configuredTimeout = options.timeout;
		if (configuredTimeout === undefined || configuredTimeout > 0) {
			timeout = setTimeout(() => {
				timedOut = true;
				controller.abort();
			}, configuredTimeout ?? DEFAULT_FIM_TIMEOUT_MS);
		}

		if (options.signal) {
			if (options.signal.aborted) controller.abort();
			else options.signal.addEventListener("abort", () => controller.abort(), { once: true });
		}

		const response = await fetch(url, {
			method: "POST",
			headers: authHeaders(options.auth),
			body: JSON.stringify(body),
			signal: controller.signal,
		});
		if (!response.ok) {
			const text = await response.text().catch(() => "");
			return {
				ok: false,
				error: `${response.status} ${response.statusText}${text ? `: ${text.slice(0, 200)}` : ""}`,
				reason: "http",
			};
		}

		const payload = (await response.json().catch(() => undefined)) as unknown;
		const text = parseFimResponse(options.format, payload);
		if (typeof text !== "string") return { ok: false, error: "server returned no completion", reason: "no-content" };
		// Strip horizontal leading whitespace only. Models often prefix a completion with tabs;
		// they also start with a newline when continuing onto the next line, and removing that
		// would weld a new statement onto the current one (`if (x) {return 1;}`).
		return { ok: true, text: text.replace(/^[ \t]+/, "") };
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		// A timeout aborts the controller too, so check which flag won before guessing.
		if (timedOut)
			return {
				ok: false,
				error: `timed out after ${options.timeout ?? DEFAULT_FIM_TIMEOUT_MS}ms`,
				reason: "timeout",
			};
		// Someone who aborted deliberately gets a rejection they can act on; the same throw from
		// an unreachable server is a network error. Both abort our controller, so the caller's
		// signal decides which it was.
		if (options.signal?.aborted) return { ok: false, error: message, reason: "aborted" };
		return { ok: false, error: message, reason: "network" };
	} finally {
		if (timeout !== undefined) clearTimeout(timeout);
	}
}
