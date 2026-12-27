/**
 * Built-in decision-model providers and their live catalogs.
 *
 * Cloud providers are discovered from the providers' current APIs rather than
 * a frozen list: TypeSafe GET /v1/models, OpenRouter GET /api/v1/models with
 * output_modalities=decisions, and Ollama Cloud GET /api/tags (decision
 * capability). Local servers use `/api/tags` on Ollama and the OpenAI/LM Studio
 * model list on the other keyless hosts. Static rows remain as a fallback when
 * a provider is offline or has no credentials yet so settings can still name a
 * target.
 */

import { systemoneDecisionsApi } from "../../api/systemone.lazy.ts";
import { envApiKeyAuth } from "../../auth/helpers.ts";
import type { ProviderAuth } from "../../auth/types.ts";
import {
	createDecisionsProvider,
	type DecisionsProvider,
	type DecisionsRefreshContext,
} from "../../decisions-models.ts";
import type { DecisionsModel } from "../../types.ts";
import { resolveOllamaBaseUrl } from "../ollama.ts";
import {
	type OllamaTagsModel,
	type OllamaTagsResponse,
	ollamaNativeOrigin,
	parseContextLengthFromModelInfo,
} from "../ollama-context.ts";

const VISION_INPUT: readonly ("text" | "image")[] = ["text", "image"];
const TEXT_INPUT: readonly ("text" | "image")[] = ["text"];

/** Local decision-model families currently shipped across the keyless hosts. */
export const LOCAL_DECISION_MODELS = [
	"clef-flash",
	"clef",
	"clef-2",
	"nimble",
	"nimble-v3",
	"tev1",
	"pplx-decider",
	"strands-decider",
	"kev",
	"laya",
] as const;

function localModels(providerId: string, defaultBaseUrl: string): DecisionsModel<"systemone">[] {
	return [
		{
			id: "clef-flash",
			name: "Clef Flash (9B decision model, vision)",
			api: "systemone",
			provider: providerId,
			baseUrl: defaultBaseUrl,
			contextWindow: 64000,
			input: [...VISION_INPUT],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		},
		{
			id: "clef",
			name: "Clef (27B decision model, vision)",
			api: "systemone",
			provider: providerId,
			baseUrl: defaultBaseUrl,
			contextWindow: 64000,
			input: [...VISION_INPUT],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		},
		{
			id: "clef-2",
			name: "Clef 2 (35B decision model, vision)",
			api: "systemone",
			provider: providerId,
			baseUrl: defaultBaseUrl,
			contextWindow: 65536,
			input: [...VISION_INPUT],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		},
		{
			id: "nimble",
			name: "Nimble (decision model)",
			api: "systemone",
			provider: providerId,
			baseUrl: defaultBaseUrl,
			contextWindow: 32000,
			input: [...TEXT_INPUT],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		},
	];
}

const DEFAULT_DECISION_CONTEXT = 32768;

function prettyDecisionId(id: string): string {
	const [base, variant] = id.split(":", 2);
	const words = (value: string) =>
		value
			.split(/[-_]/)
			.filter(Boolean)
			.map((word) =>
				/\d/.test(word)
					? word.toUpperCase()
					: /^[a-z]/.test(word) && word.length > 1
						? word[0]!.toUpperCase() + word.slice(1)
						: word.toUpperCase(),
			)
			.join(" ");
	const baseName = base ? words(base) : id;
	const variantName = variant ? words(variant) : "";
	return variantName ? `${baseName} ${variantName}` : baseName;
}

function createTagDecisionModel(
	providerId: string,
	baseUrl: string,
	tag: OllamaTagsModel,
	defaultContext: number,
): DecisionsModel<"systemone"> {
	const rawName = tag.name || tag.model || "";
	const id = rawName.replace(/:latest$/, "");
	const caps = tag.capabilities ?? [];
	const vision = caps.includes("vision");
	const contextWindow =
		parseContextLengthFromModelInfo(tag.model_info) ??
		(tag.details as { context_length?: number } | undefined)?.context_length ??
		(id.startsWith("clef") ? defaultContext : DEFAULT_DECISION_CONTEXT);
	const name =
		providerId === "ollama-cloud"
			? `${prettyDecisionId(id)} (cloud, decision${vision ? ", vision" : ""})`
			: `${rawName} (decision${vision ? ", vision" : ""})`;
	return {
		id,
		name,
		api: "systemone",
		provider: providerId,
		baseUrl,
		contextWindow,
		input: vision ? [...VISION_INPUT] : [...TEXT_INPUT],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	};
}

export interface OllamaDecisionFetchOptions {
	/** Provider id recorded on the discovered rows (default `ollama`). */
	readonly providerId?: string;
	/** Bearer key for Ollama Cloud; omitted for keyless local servers. */
	readonly apiKey?: string;
	readonly headers?: Record<string, string>;
}

/**
 * Discover decision-capable models from an Ollama server's `/api/tags`
 * endpoint (Ollama local or Ollama Cloud). `/api/tags` advertises the
 * `decision` capability before a model is loaded, so it is the source of truth.
 */
export async function fetchOllamaDecisionModels(
	baseUrl = resolveOllamaBaseUrl(),
	signal?: AbortSignal,
	options: OllamaDecisionFetchOptions = {},
): Promise<DecisionsModel<"systemone">[]> {
	const origin = ollamaNativeOrigin(baseUrl);
	if (!origin) return [];
	const headers: Record<string, string> = { accept: "application/json", ...options.headers };
	if (options.apiKey) headers.authorization = `Bearer ${options.apiKey}`;
	const res = await fetch(`${origin}/api/tags`, {
		headers,
		signal: signal ?? AbortSignal.timeout(3000),
	});
	if (!res.ok) throw new Error(`Ollama decision model refresh failed: ${res.status} ${res.statusText}`);
	const json = (await res.json()) as OllamaTagsResponse;
	const providerId = options.providerId ?? "ollama";
	const defaultContext = providerId === "ollama-cloud" ? 65536 : 64000;
	const seen = new Set<string>();
	const models: DecisionsModel<"systemone">[] = [];
	for (const tag of json.models ?? []) {
		if (!tag.name || !tag.capabilities?.includes("decision")) continue;
		const model = createTagDecisionModel(providerId, baseUrl, tag, defaultContext);
		if (seen.has(model.id)) continue;
		seen.add(model.id);
		models.push(model);
	}
	return models;
}

function jevModel(id: string, name: string, provider: "typesafe", baseUrl: string): DecisionsModel<"systemone"> {
	return {
		id,
		name,
		api: "systemone",
		provider,
		baseUrl,
		contextWindow: 262144,
		input: [...VISION_INPUT],
		cost: { input: 0.042, output: 0, cacheRead: 0, cacheWrite: 0 },
	};
}

interface TypeSafeModelMetadata {
	readonly name?: string;
	readonly description?: string;
	readonly release_date?: string;
}

/** Discover the authenticated account's TypeSafe models and aliases. */
export async function fetchTypesafeDecisionModels(
	apiKey: string,
	baseUrl = "https://api.typesafe.ai/v1",
	signal?: AbortSignal,
): Promise<DecisionsModel<"systemone">[]> {
	const clean = baseUrl.replace(/\/+$/, "");
	const res = await fetch(`${clean}/models`, {
		headers: { accept: "application/json", authorization: `Bearer ${apiKey}` },
		signal: signal ?? AbortSignal.timeout(8000),
	});
	if (!res.ok) throw new Error(`TypeSafe decision model refresh failed: ${res.status} ${res.statusText}`);
	const json = (await res.json()) as { readonly models?: readonly TypeSafeModelMetadata[] };
	const models: DecisionsModel<"systemone">[] = [];
	for (const entry of json.models ?? []) {
		const name = typeof entry.name === "string" ? entry.name.trim() : "";
		if (name === "") continue;
		const description = typeof entry.description === "string" ? entry.description.trim() : "";
		models.push(jevModel(name, description ? `${name} — ${description}` : name, "typesafe", clean));
	}
	return models;
}

/** TypeSafe direct is early access behind a waitlist. */
export function typesafeDecisionsProvider(): DecisionsProvider {
	const fallback = [
		jevModel("jev-latest", "Jev (latest)", "typesafe", "https://api.typesafe.ai/v1"),
		jevModel("jev-1.16", "Jev 1.16", "typesafe", "https://api.typesafe.ai/v1"),
	];
	return createDecisionsProvider({
		id: "typesafe",
		name: "TypeSafe (System One)",
		auth: { apiKey: envApiKeyAuth("TypeSafe API key", ["TYPESAFE_API_KEY"]) },
		models: fallback,
		api: systemoneDecisionsApi(),
		refreshModels: async (context?: DecisionsRefreshContext) => {
			const apiKey = context?.auth?.apiKey;
			if (!apiKey || apiKey === "not-needed") return fallback;
			const baseUrl = context?.auth?.baseUrl ?? "https://api.typesafe.ai/v1";
			const refreshed = await fetchTypesafeDecisionModels(apiKey, baseUrl, context?.signal);
			return refreshed.length > 0 ? refreshed : fallback;
		},
	});
}

function cloudDecisionModel(
	id: string,
	name: string,
	input: readonly ("text" | "image")[] = VISION_INPUT,
): DecisionsModel<"systemone"> {
	return {
		id,
		name,
		api: "systemone",
		provider: "ollama-cloud",
		baseUrl: "https://ollama.com/v1",
		contextWindow: 65536,
		input: [...input],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	};
}

/**
 * Ollama Cloud decision models. The System One endpoint is served straight from
 * ollama.com (`https://ollama.com/v1/systemone`) under a Bearer key. The
 * catalog is discovered from `/api/tags` (`capabilities: ["decision"]`), which
 * currently includes Clef 27B and Clef 2 35B A3B.
 */
export function ollamaCloudDecisionsProvider(): DecisionsProvider {
	const fallback = [
		cloudDecisionModel("clef:27b", "Clef 27B (cloud, decision, vision)"),
		cloudDecisionModel("clef-2:35b-a3b", "Clef 2 35B A3B (cloud, decision, vision)"),
	];
	return createDecisionsProvider({
		id: "ollama-cloud",
		name: "Ollama Cloud (System One)",
		auth: { apiKey: envApiKeyAuth("Ollama API key", ["OLLAMA_API_KEY"]) },
		models: fallback,
		api: systemoneDecisionsApi(),
		refreshModels: async (context?: DecisionsRefreshContext) => {
			const apiKey = context?.auth?.apiKey;
			if (!apiKey || apiKey === "not-needed") return fallback;
			const baseUrl = context?.auth?.baseUrl ?? "https://ollama.com/v1";
			const refreshed = await fetchOllamaDecisionModels(baseUrl, context?.signal ?? AbortSignal.timeout(10_000), {
				providerId: "ollama-cloud",
				apiKey,
			});
			return refreshed.length > 0 ? refreshed : fallback;
		},
	});
}

const OPENROUTER_DECISIONS_BASE = "https://openrouter.ai/api/v1";

function perMillion(value: unknown): number {
	const parsed = typeof value === "string" ? Number(value) : typeof value === "number" ? value : Number.NaN;
	return Number.isFinite(parsed) && parsed > 0 ? parsed * 1_000_000 : 0;
}

interface OpenRouterModelRow {
	readonly id?: string;
	readonly name?: string;
	readonly context_length?: number;
	readonly architecture?: { readonly input_modalities?: readonly string[] };
	readonly pricing?: {
		readonly prompt?: string;
		readonly completion?: string;
		readonly input_cache_read?: string;
	};
}

/** Discover current OpenRouter Decisions models (`output_modalities=decisions`). */
export async function fetchOpenRouterDecisionModels(signal?: AbortSignal): Promise<DecisionsModel<"systemone">[]> {
	const res = await fetch(`${OPENROUTER_DECISIONS_BASE}/models?output_modalities=decisions`, {
		headers: { accept: "application/json" },
		signal: signal ?? AbortSignal.timeout(10_000),
	});
	if (!res.ok) throw new Error(`OpenRouter decision model refresh failed: ${res.status} ${res.statusText}`);
	const json = (await res.json()) as { readonly data?: readonly OpenRouterModelRow[] };
	const models: DecisionsModel<"systemone">[] = [];
	for (const entry of json.data ?? []) {
		const id = typeof entry.id === "string" ? entry.id.trim() : "";
		if (id === "") continue;
		const input: ("text" | "image")[] = ["text"];
		if (entry.architecture?.input_modalities?.includes("image")) input.push("image");
		const contextWindow =
			typeof entry.context_length === "number" && entry.context_length > 0 ? entry.context_length : 32768;
		models.push({
			id,
			name: typeof entry.name === "string" && entry.name.trim() !== "" ? entry.name.trim() : id,
			api: "systemone",
			provider: "openrouter",
			baseUrl: OPENROUTER_DECISIONS_BASE,
			systemonePath: "/decisions",
			contextWindow,
			input,
			cost: {
				input: perMillion(entry.pricing?.prompt),
				output: perMillion(entry.pricing?.completion),
				cacheRead: perMillion(entry.pricing?.input_cache_read),
				cacheWrite: 0,
			},
		});
	}
	return models;
}

function openRouterDecisionModel(
	id: string,
	name: string,
	contextWindow: number,
	costInput: number,
): DecisionsModel<"systemone"> {
	return {
		id,
		name,
		api: "systemone",
		provider: "openrouter",
		baseUrl: OPENROUTER_DECISIONS_BASE,
		systemonePath: "/decisions",
		contextWindow,
		input: [...VISION_INPUT],
		cost: { input: costInput, output: 0, cacheRead: 0, cacheWrite: 0 },
	};
}

export function openrouterDecisionsProvider(): DecisionsProvider {
	const fallback = [
		openRouterDecisionModel("~typesafe/jev-latest", "TypeSafe: Jev Latest", 262144, 0.021),
		openRouterDecisionModel("typesafe/jev-1.16", "TypeSafe: Jev 1.16", 262144, 0.021),
		openRouterDecisionModel("cloudflare/clef-2", "Cloudflare: Clef 2", 65536, 0.24),
		openRouterDecisionModel("cloudflare/clef-flash", "Cloudflare: Clef Flash", 24576, 0.038),
	];
	return createDecisionsProvider({
		id: "openrouter",
		name: "OpenRouter (Decisions API)",
		auth: { apiKey: envApiKeyAuth("OpenRouter API key", ["OPENROUTER_API_KEY"]) },
		models: fallback,
		api: systemoneDecisionsApi(),
		refreshModels: async (context?: DecisionsRefreshContext) => {
			const refreshed = await fetchOpenRouterDecisionModels(context?.signal);
			return refreshed.length > 0 ? refreshed : fallback;
		},
	});
}

interface LocalServerSpec {
	/** Provider id: matches the chat-side local provider so auth/env conventions carry over. */
	id: string;
	name: string;
	defaultBaseUrl: string;
	envVar: string;
}

export const LOCAL_DECISION_SERVERS: LocalServerSpec[] = [
	{ id: "ollama", name: "Ollama", defaultBaseUrl: "http://localhost:11434/v1", envVar: "OLLAMA_BASE_URL" },
	{ id: "lm-studio", name: "LM Studio", defaultBaseUrl: "http://localhost:1234/v1", envVar: "LM_STUDIO_BASE_URL" },
	{ id: "llama-cpp", name: "llama.cpp", defaultBaseUrl: "http://localhost:8080/v1", envVar: "LLAMACPP_BASE_URL" },
	{ id: "unsloth", name: "Unsloth", defaultBaseUrl: "http://localhost:8888/v1", envVar: "UNSLOTH_BASE_URL" },
];

function keylessLocalAuth(server: LocalServerSpec): ProviderAuth {
	return {
		apiKey: {
			name: server.name,
			resolve: async ({ ctx }) => {
				const baseUrl = await ctx.env(server.envVar);
				return {
					auth: { apiKey: "not-needed", baseUrl: baseUrl || undefined },
					source: "keyless local server",
				};
			},
		},
	};
}

function originOf(baseUrl: string): string {
	try {
		return new URL(baseUrl).origin;
	} catch {
		return baseUrl.replace(/\/v1\/?$/, "");
	}
}

const DECISION_ID_PATTERN =
	/(?:^|[/:_-])(clef(?:-2|-flash|-omni)?|jev|nimble|tev\d*|pplx(?:-decider)?|strands(?:-decider)?|kev|lay[a]?|decider|decision|classifier)(?:[/:_-]|$)/i;

function looksLikeDecisionModel(id: string, entry: Record<string, unknown>): boolean {
	if (DECISION_ID_PATTERN.test(id)) return true;
	const type = typeof entry.type === "string" ? entry.type.toLowerCase() : "";
	if (type === "decision" || type === "classifier") return true;
	const caps = Array.isArray(entry.capabilities)
		? entry.capabilities
				.filter((value): value is string => typeof value === "string")
				.map((value) => value.toLowerCase())
		: [];
	return caps.includes("decision");
}

function entrySupportsVision(entry: Record<string, unknown>): boolean {
	const caps = Array.isArray(entry.capabilities)
		? entry.capabilities
				.filter((value): value is string => typeof value === "string")
				.map((value) => value.toLowerCase())
		: [];
	if (caps.includes("vision")) return true;
	const architecture = entry.architecture;
	if (architecture !== null && typeof architecture === "object" && !Array.isArray(architecture)) {
		const modalities = (architecture as { readonly input_modalities?: unknown }).input_modalities;
		if (Array.isArray(modalities) && modalities.includes("image")) return true;
	}
	const inputModalities = entry.input_modalities;
	return Array.isArray(inputModalities) && inputModalities.includes("image");
}

function entryContextWindow(entry: Record<string, unknown>, id: string): number {
	for (const key of ["max_context_length", "loaded_context_length", "context_length", "contextWindow"]) {
		const value = entry[key];
		if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
	}
	const meta = entry.meta;
	if (meta !== null && typeof meta === "object" && !Array.isArray(meta)) {
		const value = (meta as { readonly n_ctx_train?: unknown }).n_ctx_train;
		if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
	}
	return id.startsWith("clef") ? 64000 : DEFAULT_DECISION_CONTEXT;
}

/**
 * Discover decision-capable models on a keyless local server (LM Studio,
 * llama.cpp, Unsloth). LM Studio's native `/api/v0/models` is tried first;
 * OpenAI-compatible `/models` is the fallback. Only known decision families or
 * entries that explicitly advertise a decision type are returned.
 */
export async function fetchOpenAICompatibleDecisionModels(
	providerId: string,
	baseUrl: string,
	signal?: AbortSignal,
): Promise<DecisionsModel<"systemone">[]> {
	const clean = baseUrl.replace(/\/+$/, "");
	const urls =
		providerId === "lm-studio" ? [`${originOf(clean)}/api/v0/models`, `${clean}/models`] : [`${clean}/models`];
	for (const url of urls) {
		let entries: Record<string, unknown>[];
		try {
			const res = await fetch(url, {
				headers: { accept: "application/json" },
				signal: signal ?? AbortSignal.timeout(3000),
			});
			if (!res.ok) continue;
			const json = (await res.json()) as { readonly data?: unknown; readonly models?: unknown };
			const raw = Array.isArray(json.data) ? json.data : Array.isArray(json.models) ? json.models : [];
			entries = raw.filter(
				(entry): entry is Record<string, unknown> =>
					entry !== null && typeof entry === "object" && !Array.isArray(entry),
			);
		} catch {
			continue;
		}
		const models: DecisionsModel<"systemone">[] = [];
		for (const entry of entries) {
			const rawId = entry.id ?? entry.name ?? entry.model;
			const id = typeof rawId === "string" ? rawId.trim().replace(/:latest$/, "") : "";
			if (id === "" || !looksLikeDecisionModel(id, entry)) continue;
			const vision = entrySupportsVision(entry);
			models.push({
				id,
				name: `${id} (decision${vision ? ", vision" : ""})`,
				api: "systemone",
				provider: providerId,
				baseUrl: clean,
				contextWindow: entryContextWindow(entry, id),
				input: vision ? [...VISION_INPUT] : [...TEXT_INPUT],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			});
		}
		if (models.length > 0) return models;
	}
	return [];
}

/** One provider per keyless local host that speaks the System One wire. */
export function localDecisionsProviders(): DecisionsProvider[] {
	return LOCAL_DECISION_SERVERS.map((server) => {
		const fallback = localModels(server.id, server.defaultBaseUrl);
		return createDecisionsProvider({
			id: server.id,
			name: `${server.name} (System One)`,
			auth: keylessLocalAuth(server),
			models: fallback,
			api: systemoneDecisionsApi(),
			refreshModels: async (context?: DecisionsRefreshContext) => {
				const baseUrl = context?.auth?.baseUrl ?? server.defaultBaseUrl;
				const refreshed =
					server.id === "ollama"
						? await fetchOllamaDecisionModels(baseUrl, context?.signal)
						: await fetchOpenAICompatibleDecisionModels(server.id, baseUrl, context?.signal);
				// Keep the static rows when the server is reachable but has no
				// decision models installed; a later refresh can still find one.
				return refreshed.length > 0 ? refreshed : fallback;
			},
		});
	});
}
