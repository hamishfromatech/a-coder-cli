/**
 * Model registry - manages built-in and custom models, provides API key resolution.
 */

import {
	type AnthropicMessagesCompat,
	type Api,
	type AssistantImages,
	type AssistantMessageEventStream,
	type AuthOperationOptions,
	builtinProviders,
	type ClassifierApi,
	type ClassifierContext,
	type ClassifierModel,
	type ClassifierResult,
	type Context,
	createAssistantMessageEventStream,
	getModels,
	getProviders,
	type ImageApi,
	type ImageModel,
	type ImagesContext,
	type Model,
	type ModelsClassifierOptions,
	type ModelsImagesOptions,
	type ModelType,
	type ModelTypeMap,
	type OAuthProviderInterface,
	type OpenAICompletionsCompat,
	type OpenAIResponsesCompat,
	registerApiProvider,
	resetApiProviders,
	type SimpleStreamOptions,
	streamSimple,
	type TranscriptContext,
} from "@earendil-works/pi-ai/compat";
import { registerOAuthProvider, resetOAuthProviders } from "@earendil-works/pi-ai/oauth";
import { fetchAmaaraModels } from "@earendil-works/pi-ai/providers/amaara";
import { fetchInceptionModels } from "@earendil-works/pi-ai/providers/inception";
import { fetchLlamaCppModels } from "@earendil-works/pi-ai/providers/llama-cpp";
import { fetchLMStudioModels } from "@earendil-works/pi-ai/providers/lm-studio";
import { fetchOllamaModels } from "@earendil-works/pi-ai/providers/ollama";
import { fetchOllamaCloudModels } from "@earendil-works/pi-ai/providers/ollama-cloud";
import { fetchOllamaContextWindow, looksLikeOllama } from "@earendil-works/pi-ai/providers/ollama-context";
import { fetchOpenAdapterModels } from "@earendil-works/pi-ai/providers/openadapter";
import { fetchOpenRouterModels } from "@earendil-works/pi-ai/providers/openrouter";
import { fetchSgLangModels } from "@earendil-works/pi-ai/providers/sglang";
import { fetchUnslothModels } from "@earendil-works/pi-ai/providers/unsloth";
import { fetchVllmModels } from "@earendil-works/pi-ai/providers/vllm";
import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { type Static, Type } from "typebox";
import { Compile } from "typebox/compile";
import type { TLocalizedValidationError } from "typebox/error";
import { getAgentDir } from "../config.ts";
import { stripJsonComments } from "../utils/json.ts";
import { normalizePath } from "../utils/paths.ts";
import type { AuthStatus, AuthStorage } from "./auth-storage.ts";
import {
	KEYLESS_LOCAL_API_KEY,
	KEYLESS_LOCAL_PROVIDERS,
	resolveLocalProviderBaseUrl,
	withLocalProviderEnv,
} from "./local-providers.ts";
import type { ModelRuntime } from "./model-runtime.ts";
import type {
	ExtensionOAuthConfig,
	ProviderConfigInput as ModelRuntimeProviderConfigInput,
} from "./provider-composer.ts";
import { BUILT_IN_PROVIDER_DISPLAY_NAMES } from "./provider-display-names.ts";
import {
	clearConfigValueCache,
	getConfigValueEnvVarNames,
	isCommandConfigValue,
	isConfigValueConfigured,
	resolveConfigValueOrThrow,
	resolveConfigValueUncached,
	resolveHeadersOrThrow,
} from "./resolve-config-value.ts";
import type { VirtualModelDefinition } from "./virtual-models.ts";

// Schema for OpenRouter routing preferences
const PercentileCutoffsSchema = Type.Object({
	p50: Type.Optional(Type.Number()),
	p75: Type.Optional(Type.Number()),
	p90: Type.Optional(Type.Number()),
	p99: Type.Optional(Type.Number()),
});

const OpenRouterRoutingSchema = Type.Object({
	allow_fallbacks: Type.Optional(Type.Boolean()),
	require_parameters: Type.Optional(Type.Boolean()),
	data_collection: Type.Optional(Type.Union([Type.Literal("deny"), Type.Literal("allow")])),
	zdr: Type.Optional(Type.Boolean()),
	enforce_distillable_text: Type.Optional(Type.Boolean()),
	order: Type.Optional(Type.Array(Type.String())),
	only: Type.Optional(Type.Array(Type.String())),
	ignore: Type.Optional(Type.Array(Type.String())),
	quantizations: Type.Optional(Type.Array(Type.String())),
	sort: Type.Optional(
		Type.Union([
			Type.String(),
			Type.Object({
				by: Type.Optional(Type.String()),
				partition: Type.Optional(Type.Union([Type.String(), Type.Null()])),
			}),
		]),
	),
	max_price: Type.Optional(
		Type.Object({
			prompt: Type.Optional(Type.Union([Type.Number(), Type.String()])),
			completion: Type.Optional(Type.Union([Type.Number(), Type.String()])),
			image: Type.Optional(Type.Union([Type.Number(), Type.String()])),
			audio: Type.Optional(Type.Union([Type.Number(), Type.String()])),
			request: Type.Optional(Type.Union([Type.Number(), Type.String()])),
		}),
	),
	preferred_min_throughput: Type.Optional(Type.Union([Type.Number(), PercentileCutoffsSchema])),
	preferred_max_latency: Type.Optional(Type.Union([Type.Number(), PercentileCutoffsSchema])),
});

// Schema for Vercel AI Gateway routing preferences
const VercelGatewayRoutingSchema = Type.Object({
	only: Type.Optional(Type.Array(Type.String())),
	order: Type.Optional(Type.Array(Type.String())),
});

// Schema for thinking level support and provider-specific values
const ThinkingLevelMapValueSchema = Type.Union([Type.String(), Type.Null()]);
const ThinkingLevelMapSchema = Type.Object({
	off: Type.Optional(ThinkingLevelMapValueSchema),
	minimal: Type.Optional(ThinkingLevelMapValueSchema),
	low: Type.Optional(ThinkingLevelMapValueSchema),
	medium: Type.Optional(ThinkingLevelMapValueSchema),
	high: Type.Optional(ThinkingLevelMapValueSchema),
	xhigh: Type.Optional(ThinkingLevelMapValueSchema),
});

const ChatTemplateKwargScalarSchema = Type.Union([Type.String(), Type.Number(), Type.Boolean(), Type.Null()]);
const ChatTemplateKwargVariableSchema = Type.Object({
	$var: Type.Union([
		Type.Literal("thinking.enabled"),
		Type.Literal("thinking.effort"),
		Type.Literal("thinking.budget"),
	]),
	omitWhenOff: Type.Optional(Type.Boolean()),
});
const ChatTemplateKwargSchema = Type.Union([ChatTemplateKwargScalarSchema, ChatTemplateKwargVariableSchema]);

const OpenAICompletionsCompatSchema = Type.Object({
	supportsStore: Type.Optional(Type.Boolean()),
	supportsDeveloperRole: Type.Optional(Type.Boolean()),
	supportsReasoningEffort: Type.Optional(Type.Boolean()),
	supportsUsageInStreaming: Type.Optional(Type.Boolean()),
	maxTokensField: Type.Optional(Type.Union([Type.Literal("max_completion_tokens"), Type.Literal("max_tokens")])),
	requiresToolResultName: Type.Optional(Type.Boolean()),
	requiresAssistantAfterToolResult: Type.Optional(Type.Boolean()),
	requiresThinkingAsText: Type.Optional(Type.Boolean()),
	requiresReasoningContentOnAssistantMessages: Type.Optional(Type.Boolean()),
	thinkingFormat: Type.Optional(
		Type.Union([
			Type.Literal("openai"),
			Type.Literal("openrouter"),
			Type.Literal("together"),
			Type.Literal("deepseek"),
			Type.Literal("zai"),
			Type.Literal("qwen"),
			Type.Literal("chat-template"),
			Type.Literal("qwen-chat-template"),
			Type.Literal("llama-cpp"),
			Type.Literal("string-thinking"),
			Type.Literal("ant-ling"),
		]),
	),
	chatTemplateKwargs: Type.Optional(Type.Record(Type.String(), ChatTemplateKwargSchema)),
	thinkingTokenBudgetField: Type.Optional(
		Type.Union([
			Type.Literal("thinking_token_budget"),
			Type.Literal("thinking_budget"),
			Type.Literal("thinking_budget_tokens"),
		]),
	),
	supportsThinkingTokenBudget: Type.Optional(Type.Boolean()),
	cacheControlFormat: Type.Optional(Type.Literal("anthropic")),
	openRouterRouting: Type.Optional(OpenRouterRoutingSchema),
	vercelGatewayRouting: Type.Optional(VercelGatewayRoutingSchema),
	supportsStrictMode: Type.Optional(Type.Boolean()),
	supportsLongCacheRetention: Type.Optional(Type.Boolean()),
});

const OpenAIResponsesCompatSchema = Type.Object({
	supportsDeveloperRole: Type.Optional(Type.Boolean()),
	sendSessionIdHeader: Type.Optional(Type.Boolean()),
	supportsLongCacheRetention: Type.Optional(Type.Boolean()),
});

const AnthropicMessagesCompatSchema = Type.Object({
	supportsEagerToolInputStreaming: Type.Optional(Type.Boolean()),
	supportsLongCacheRetention: Type.Optional(Type.Boolean()),
	sendSessionAffinityHeaders: Type.Optional(Type.Boolean()),
	supportsCacheControlOnTools: Type.Optional(Type.Boolean()),
	forceAdaptiveThinking: Type.Optional(Type.Boolean()),
});

const ProviderCompatSchema = Type.Union([
	OpenAICompletionsCompatSchema,
	OpenAIResponsesCompatSchema,
	AnthropicMessagesCompatSchema,
]);

// Schema for custom model definition
// Most fields are optional with sensible defaults for local models (Ollama, LM Studio, etc.)
const ModelDefinitionSchema = Type.Object({
	id: Type.String({ minLength: 1 }),
	name: Type.Optional(Type.String({ minLength: 1 })),
	api: Type.Optional(Type.String({ minLength: 1 })),
	baseUrl: Type.Optional(Type.String({ minLength: 1 })),
	reasoning: Type.Optional(Type.Boolean()),
	thinkingLevelMap: Type.Optional(ThinkingLevelMapSchema),
	input: Type.Optional(Type.Array(Type.Union([Type.Literal("text"), Type.Literal("image")]))),
	cost: Type.Optional(
		Type.Object({
			input: Type.Number(),
			output: Type.Number(),
			cacheRead: Type.Number(),
			cacheWrite: Type.Number(),
		}),
	),
	contextWindow: Type.Optional(Type.Number()),
	maxTokens: Type.Optional(Type.Number()),
	headers: Type.Optional(Type.Record(Type.String(), Type.String())),
	compat: Type.Optional(ProviderCompatSchema),
	samplingParams: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
});

// Schema for per-model overrides (all fields optional, merged with built-in model)
const ModelOverrideSchema = Type.Object({
	name: Type.Optional(Type.String({ minLength: 1 })),
	reasoning: Type.Optional(Type.Boolean()),
	thinkingLevelMap: Type.Optional(ThinkingLevelMapSchema),
	input: Type.Optional(Type.Array(Type.Union([Type.Literal("text"), Type.Literal("image")]))),
	cost: Type.Optional(
		Type.Object({
			input: Type.Optional(Type.Number()),
			output: Type.Optional(Type.Number()),
			cacheRead: Type.Optional(Type.Number()),
			cacheWrite: Type.Optional(Type.Number()),
		}),
	),
	contextWindow: Type.Optional(Type.Number()),
	maxTokens: Type.Optional(Type.Number()),
	headers: Type.Optional(Type.Record(Type.String(), Type.String())),
	compat: Type.Optional(ProviderCompatSchema),
	samplingParams: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
});

type ModelOverride = Static<typeof ModelOverrideSchema>;

const ProviderConfigSchema = Type.Object({
	name: Type.Optional(Type.String({ minLength: 1 })),
	baseUrl: Type.Optional(Type.String({ minLength: 1 })),
	apiKey: Type.Optional(Type.String({ minLength: 1 })),
	api: Type.Optional(Type.String({ minLength: 1 })),
	headers: Type.Optional(Type.Record(Type.String(), Type.String())),
	compat: Type.Optional(ProviderCompatSchema),
	samplingParams: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
	authHeader: Type.Optional(Type.Boolean()),
	models: Type.Optional(Type.Array(ModelDefinitionSchema)),
	modelOverrides: Type.Optional(Type.Record(Type.String(), ModelOverrideSchema)),
});

const ModelsConfigSchema = Type.Object({
	providers: Type.Record(Type.String(), ProviderConfigSchema),
});

const validateModelsConfig = Compile(ModelsConfigSchema);

type ModelsConfig = Static<typeof ModelsConfigSchema>;

function formatValidationPath(error: TLocalizedValidationError): string {
	if (error.keyword === "required") {
		const requiredProperties = (error.params as { requiredProperties?: string[] }).requiredProperties;
		const requiredProperty = requiredProperties?.[0];
		if (requiredProperty) {
			const basePath = error.instancePath.replace(/^\//, "").replace(/\//g, ".");
			return basePath ? `${basePath}.${requiredProperty}` : requiredProperty;
		}
	}
	const path = error.instancePath.replace(/^\//, "").replace(/\//g, ".");
	return path || "root";
}

/** Provider override config (baseUrl, compat) without request auth/headers */
interface ProviderOverride {
	baseUrl?: string;
	compat?: Model<Api>["compat"];
	samplingParams?: Record<string, unknown>;
}

interface ProviderRequestConfig {
	apiKey?: string;
	headers?: Record<string, string>;
	authHeader?: boolean;
}

export type ResolvedRequestAuth =
	| {
			ok: true;
			apiKey?: string;
			headers?: Record<string, string>;
			env?: Record<string, string>;
	  }
	| {
			ok: false;
			error: string;
	  };

/** Result of loading custom models from models.json */
interface CustomModelsResult {
	models: Model<Api>[];
	/** Providers with baseUrl/headers/apiKey overrides for built-in models */
	overrides: Map<string, ProviderOverride>;
	/** Per-model overrides: provider -> modelId -> override */
	modelOverrides: Map<string, Map<string, ModelOverride>>;
	error: string | undefined;
}

function emptyCustomModelsResult(error?: string): CustomModelsResult {
	return { models: [], overrides: new Map(), modelOverrides: new Map(), error };
}

function mergeSamplingParams(
	base: Record<string, unknown> | undefined,
	override: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
	if (!base && !override) return undefined;
	return { ...base, ...override };
}

function mergeCompat(
	baseCompat: Model<Api>["compat"],
	overrideCompat: ModelOverride["compat"],
): Model<Api>["compat"] | undefined {
	if (!overrideCompat) return baseCompat;

	const base = baseCompat as OpenAICompletionsCompat | OpenAIResponsesCompat | AnthropicMessagesCompat | undefined;
	const override = overrideCompat as OpenAICompletionsCompat | OpenAIResponsesCompat | AnthropicMessagesCompat;
	const merged = { ...base, ...override } as OpenAICompletionsCompat | OpenAIResponsesCompat | AnthropicMessagesCompat;

	const baseCompletions = base as OpenAICompletionsCompat | undefined;
	const overrideCompletions = override as OpenAICompletionsCompat;
	const mergedCompletions = merged as OpenAICompletionsCompat;

	if (baseCompletions?.openRouterRouting || overrideCompletions.openRouterRouting) {
		mergedCompletions.openRouterRouting = {
			...baseCompletions?.openRouterRouting,
			...overrideCompletions.openRouterRouting,
		};
	}

	if (baseCompletions?.vercelGatewayRouting || overrideCompletions.vercelGatewayRouting) {
		mergedCompletions.vercelGatewayRouting = {
			...baseCompletions?.vercelGatewayRouting,
			...overrideCompletions.vercelGatewayRouting,
		};
	}

	if (baseCompletions?.chatTemplateKwargs || overrideCompletions.chatTemplateKwargs) {
		mergedCompletions.chatTemplateKwargs = {
			...baseCompletions?.chatTemplateKwargs,
			...overrideCompletions.chatTemplateKwargs,
		};
	}

	return merged as Model<Api>["compat"];
}

/**
 * Deep merge a model override into a model.
 * Handles nested objects (cost, compat) by merging rather than replacing.
 */
function applyModelOverride(model: Model<Api>, override: ModelOverride): Model<Api> {
	const result = { ...model };

	// Simple field overrides
	if (override.name !== undefined) result.name = override.name;
	if (override.reasoning !== undefined) result.reasoning = override.reasoning;
	if (override.thinkingLevelMap !== undefined) {
		result.thinkingLevelMap = { ...model.thinkingLevelMap, ...override.thinkingLevelMap };
	}
	if (override.input !== undefined) result.input = override.input as ("text" | "image")[];
	if (override.contextWindow !== undefined) result.contextWindow = override.contextWindow;
	if (override.maxTokens !== undefined) result.maxTokens = override.maxTokens;

	// Merge cost (partial override)
	if (override.cost) {
		result.cost = {
			input: override.cost.input ?? model.cost.input,
			output: override.cost.output ?? model.cost.output,
			cacheRead: override.cost.cacheRead ?? model.cost.cacheRead,
			cacheWrite: override.cost.cacheWrite ?? model.cost.cacheWrite,
		};
	}

	// Deep merge compat
	result.compat = mergeCompat(model.compat, override.compat);

	// Merge sampling defaults, with per-model keys winning.
	result.samplingParams = mergeSamplingParams(result.samplingParams, override.samplingParams);

	return result;
}

/** Clear the config value command cache. Exported for testing. */
export const clearApiKeyCache = clearConfigValueCache;

/**
 * Model registry - loads and manages models, resolves API keys via AuthStorage.
 */
export function failedAssistantStream(model: Model<Api>, errorMessage: string): AssistantMessageEventStream {
	const stream = createAssistantMessageEventStream();
	stream.push({
		type: "error",
		reason: "error",
		error: {
			role: "assistant",
			content: [{ type: "text", text: "" }],
			api: model.api,
			provider: model.provider,
			model: model.id,
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "error",
			errorMessage,
			timestamp: Date.now(),
		},
	});
	return stream;
}

export class ModelRegistry {
	private models: Model<Api>[] = [];
	private providerRequestConfigs: Map<string, ProviderRequestConfig> = new Map();
	private modelRequestHeaders: Map<string, Record<string, string>> = new Map();
	private registeredProviders: Map<string, ProviderConfigInput> = new Map();
	/** Model runtime that mirrors extension provider registrations when attached. */
	private modelRuntime: ModelRuntime | undefined;
	/** Pending runtime refresh triggered by registry reloads. */
	private modelRuntimeRefresh: Promise<void> = Promise.resolve();
	/** Providers whose dynamic catalogs are fetched at refresh time (local servers, live model lists). */
	private static readonly DYNAMIC_MODEL_PROVIDERS = [
		"ollama-cloud",
		"amaara",
		"openadapter",
		"openrouter",
		"inception",
		"lm-studio",
		"llama-cpp",
		"unsloth",
		"vllm",
		"sglang",
		"ollama",
	] as const;
	/** Last runtime dynamic refresh outcome, mirroring the per-provider fetch caches of the built-in path. */
	private runtimeDynamicRefresh: { at: number; ok: boolean } | undefined;
	private static readonly RUNTIME_DYNAMIC_REFRESH_MS = 2 * 60 * 1000;
	private static readonly RUNTIME_DYNAMIC_FAILURE_RETRY_MS = 15 * 1000;
	private loadError: string | undefined = undefined;
	readonly authStorage: AuthStorage;
	private modelsJsonPath: string | undefined;
	private providerOverrides = new Map<string, ProviderOverride>();
	private modelOverrides = new Map<string, Map<string, ModelOverride>>();
	private ollamaCloudRefreshPromise: Promise<void> | undefined;
	private ollamaCloudLastSuccess = 0;
	/** Last refresh failure message, surfaced only for forced (explicit) refreshes. */
	private ollamaCloudLastError: string | undefined = undefined;
	private ollamaCloudLastAttempt = 0;
	private static readonly OLLAMA_CLOUD_REFRESH_MS = 5 * 60 * 1000;
	private static readonly OLLAMA_CLOUD_FAILURE_RETRY_MS = 30 * 1000;
	private amaaraRefreshPromise: Promise<void> | undefined;
	private amaaraLastSuccess = 0;
	private amaaraLastError: string | undefined = undefined;
	private amaaraLastAttempt = 0;
	private static readonly AMAARA_REFRESH_MS = 5 * 60 * 1000;
	private static readonly AMAARA_FAILURE_RETRY_MS = 30 * 1000;
	/** One unreachable local or cloud endpoint must not stall model discovery. */
	private static readonly DYNAMIC_MODEL_REFRESH_TIMEOUT_MS = 3_000;
	private openadapterRefreshPromise: Promise<void> | undefined;
	private openadapterLastSuccess = 0;
	private openadapterLastAttempt = 0;
	private static readonly OPENADAPTER_REFRESH_MS = 5 * 60 * 1000;
	private static readonly OPENADAPTER_FAILURE_RETRY_MS = 30 * 1000;
	private openrouterRefreshPromise: Promise<void> | undefined;
	private openrouterLastSuccess = 0;
	private openrouterLastAttempt = 0;
	private openrouterLastError: string | undefined = undefined;
	private static readonly OPENROUTER_REFRESH_MS = 5 * 60 * 1000;
	private static readonly OPENROUTER_FAILURE_RETRY_MS = 30 * 1000;
	private inceptionRefreshPromise: Promise<void> | undefined;
	private inceptionLastSuccess = 0;
	private inceptionLastAttempt = 0;
	private inceptionLastError: string | undefined = undefined;
	private static readonly INCEPTION_REFRESH_MS = 5 * 60 * 1000;
	private static readonly INCEPTION_FAILURE_RETRY_MS = 30 * 1000;
	private lmStudioRefreshPromise: Promise<void> | undefined;
	private lmStudioLastSuccess = 0;
	private lmStudioLastAttempt = 0;
	private static readonly LM_STUDIO_REFRESH_MS = 2 * 60 * 1000;
	private static readonly LM_STUDIO_FAILURE_RETRY_MS = 15 * 1000;
	private llamaCppRefreshPromise: Promise<void> | undefined;
	private llamaCppLastSuccess = 0;
	private llamaCppLastAttempt = 0;
	private static readonly LLAMA_CPP_REFRESH_MS = 2 * 60 * 1000;
	private static readonly LLAMA_CPP_FAILURE_RETRY_MS = 15 * 1000;
	private unslothRefreshPromise: Promise<void> | undefined;
	private unslothLastSuccess = 0;
	private unslothLastAttempt = 0;
	private static readonly UNSLOTH_REFRESH_MS = 2 * 60 * 1000;
	private static readonly UNSLOTH_FAILURE_RETRY_MS = 15 * 1000;
	private vllmRefreshPromise: Promise<void> | undefined;
	private vllmLastSuccess = 0;
	private vllmLastAttempt = 0;
	private static readonly VLLM_REFRESH_MS = 2 * 60 * 1000;
	private static readonly VLLM_FAILURE_RETRY_MS = 15 * 1000;
	private sgLangRefreshPromise: Promise<void> | undefined;
	private sgLangLastSuccess = 0;
	private sgLangLastAttempt = 0;
	private static readonly SGLANG_REFRESH_MS = 2 * 60 * 1000;
	private static readonly SGLANG_FAILURE_RETRY_MS = 15 * 1000;
	private ollamaRefreshPromise: Promise<void> | undefined;
	private ollamaLastSuccess = 0;
	private ollamaLastAttempt = 0;
	private static readonly OLLAMA_REFRESH_MS = 2 * 60 * 1000;
	private static readonly OLLAMA_FAILURE_RETRY_MS = 15 * 1000;
	// Dynamic context-window lookups (Ollama /api/show). Cached per model so a
	// reselect within the TTL reuses the value instead of refetching the server.
	private contextWindowCache: Map<string, { value: number | undefined; fetchedAt: number }> = new Map();
	private static readonly CONTEXT_WINDOW_REFRESH_MS = 10 * 60 * 1000;

	private constructor(authStorage: AuthStorage, modelsJsonPath: string | undefined) {
		this.authStorage = authStorage;
		this.modelsJsonPath = modelsJsonPath ? normalizePath(modelsJsonPath) : undefined;
		this.loadModels();
	}

	static create(authStorage: AuthStorage, modelsJsonPath: string = join(getAgentDir(), "models.json")): ModelRegistry {
		return new ModelRegistry(authStorage, modelsJsonPath);
	}

	static inMemory(authStorage: AuthStorage): ModelRegistry {
		return new ModelRegistry(authStorage, undefined);
	}

	/**
	 * Reload models from disk (built-in + custom from models.json).
	 */
	refresh(): void {
		this.providerRequestConfigs.clear();
		this.modelRequestHeaders.clear();
		this.loadError = undefined;

		// Ensure dynamic API/OAuth registrations are rebuilt from current provider state.
		resetApiProviders();
		resetOAuthProviders();

		this.loadModels();

		for (const [providerName, config] of this.registeredProviders.entries()) {
			this.applyProviderConfig(providerName, config);
		}

		// Reloading from disk resets the built-in catalog (and any models.json
		// placeholders), so invalidate the dynamic refresh caches so the next
		// refreshDynamicModels() fetches live models instead of reusing a stale
		// cached list or skipping because static entries exist.
		this.ollamaCloudLastSuccess = 0;
		this.ollamaCloudLastAttempt = 0;
		this.ollamaCloudLastError = undefined;
		this.ollamaCloudRefreshPromise = undefined;
		this.amaaraLastSuccess = 0;
		this.amaaraLastAttempt = 0;
		this.amaaraLastError = undefined;
		this.amaaraRefreshPromise = undefined;
		this.openadapterLastSuccess = 0;
		this.openadapterLastAttempt = 0;
		this.openadapterRefreshPromise = undefined;
		this.openrouterLastSuccess = 0;
		this.openrouterLastAttempt = 0;
		this.openrouterLastError = undefined;
		this.openrouterRefreshPromise = undefined;
		this.inceptionLastSuccess = 0;
		this.inceptionLastAttempt = 0;
		this.inceptionLastError = undefined;
		this.inceptionRefreshPromise = undefined;
		this.lmStudioLastSuccess = 0;
		this.lmStudioLastAttempt = 0;
		this.lmStudioRefreshPromise = undefined;
		this.llamaCppLastSuccess = 0;
		this.llamaCppLastAttempt = 0;
		this.llamaCppRefreshPromise = undefined;
		this.unslothLastSuccess = 0;
		this.unslothLastAttempt = 0;
		this.unslothRefreshPromise = undefined;
		this.vllmLastSuccess = 0;
		this.vllmLastAttempt = 0;
		this.vllmRefreshPromise = undefined;
		this.sgLangLastSuccess = 0;
		this.sgLangLastAttempt = 0;
		this.sgLangRefreshPromise = undefined;
		this.ollamaLastSuccess = 0;
		this.ollamaLastAttempt = 0;
		this.ollamaRefreshPromise = undefined;
		// Reloading models.json can change baseUrl/model ids, so stale
		// /api/show lookups no longer apply.
		this.contextWindowCache.clear();
		void this.syncModelRuntime();
	}

	/**
	 * Ask the attached runtime to rebuild providers and refresh its auth snapshot. The runtime
	 * answers availability reads when the session uses it, so it must follow registry reloads
	 * (models.json edits, login/logout).
	 */
	private syncModelRuntime(): Promise<void> {
		const runtime = this.modelRuntime;
		if (!runtime) return Promise.resolve();
		this.modelRuntimeRefresh = runtime
			.refresh({ allowNetwork: false })
			.then(() => undefined)
			.catch(() => undefined);
		return this.modelRuntimeRefresh;
	}

	/**
	 * Get any error from loading models.json (undefined if no error).
	 */
	getError(): string | undefined {
		return this.loadError;
	}

	private loadModels(): void {
		// Load custom models and overrides from models.json
		const {
			models: customModels,
			overrides,
			modelOverrides,
			error,
		} = this.modelsJsonPath ? this.loadCustomModels(this.modelsJsonPath) : emptyCustomModelsResult();

		if (error) {
			this.loadError = error;
			// Keep built-in models even if custom models failed to load
		}

		this.providerOverrides = overrides;
		this.modelOverrides = modelOverrides;
		const builtInModels = this.loadBuiltInModels();
		let combined = this.mergeCustomModels(builtInModels, customModels);

		// Let OAuth providers modify their models (e.g., update baseUrl)
		for (const oauthProvider of this.authStorage.getOAuthProviders()) {
			const cred = this.authStorage.get(oauthProvider.id);
			if (cred?.type === "oauth" && oauthProvider.modifyModels) {
				combined = (oauthProvider.modifyModels(combined, cred) ?? combined) as Model<Api>[];
			}
		}

		this.models = combined;
	}

	/** Apply models.json provider/model overrides to a built-in or dynamically discovered model. */
	private applyStoredOverrides(model: Model<Api>, provider: string): Model<Api> {
		let result = model;
		const providerOverride = this.providerOverrides.get(provider);
		if (providerOverride) {
			result = {
				...result,
				baseUrl: providerOverride.baseUrl ?? result.baseUrl,
				compat: mergeCompat(result.compat, providerOverride.compat),
				samplingParams: mergeSamplingParams(result.samplingParams, providerOverride.samplingParams),
			};
		}

		const modelOverride = this.modelOverrides.get(provider)?.get(model.id);
		if (modelOverride) {
			result = applyModelOverride(result, modelOverride);
		}
		return result;
	}

	/** Load built-in models and apply provider/model overrides */
	private loadBuiltInModels(): Model<Api>[] {
		const models: Model<Api>[] = [];
		for (const provider of getProviders()) {
			for (const model of getModels(provider as Parameters<typeof getModels>[0]) as Model<Api>[]) {
				models.push(this.applyStoredOverrides(model, provider));
			}
		}
		// Purely dynamic providers (Amaara, OrcaRouter, Radius) have no generated
		// catalog but still ship a placeholder; refreshDynamicModels replaces it
		// with the live list once auth is configured.
		const catalogProviders = new Set<string>(getProviders());
		for (const provider of builtinProviders()) {
			if (catalogProviders.has(provider.id)) continue;
			try {
				for (const model of provider.getModels()) {
					models.push(this.applyStoredOverrides(model, provider.id));
				}
			} catch {
				// A provider catalog must not throw, but a dynamic placeholder is not
				// worth failing startup over.
			}
		}
		return models;
	}

	/** Merge custom models into built-in list by provider+id (custom wins on conflicts). */
	private mergeCustomModels(builtInModels: Model<Api>[], customModels: Model<Api>[]): Model<Api>[] {
		const merged = [...builtInModels];
		for (const customModel of customModels) {
			const existingIndex = merged.findIndex((m) => m.provider === customModel.provider && m.id === customModel.id);
			if (existingIndex >= 0) {
				merged[existingIndex] = customModel;
			} else {
				merged.push(customModel);
			}
		}
		return merged;
	}

	private loadCustomModels(modelsJsonPath: string): CustomModelsResult {
		if (!existsSync(modelsJsonPath)) {
			return emptyCustomModelsResult();
		}

		try {
			const content = readFileSync(modelsJsonPath, "utf-8");
			const parsed = JSON.parse(stripJsonComments(content)) as unknown;

			if (!validateModelsConfig.Check(parsed)) {
				const errors =
					validateModelsConfig
						.Errors(parsed)
						.map((error) => `  - ${formatValidationPath(error)}: ${error.message}`)
						.join("\n") || "Unknown schema error";
				return emptyCustomModelsResult(`Invalid models.json schema:\n${errors}\n\nFile: ${modelsJsonPath}`);
			}

			const config = parsed as ModelsConfig;

			// Additional validation
			this.validateConfig(config);

			const overrides = new Map<string, ProviderOverride>();
			const modelOverrides = new Map<string, Map<string, ModelOverride>>();

			for (const [providerName, providerConfig] of Object.entries(config.providers)) {
				if (providerConfig.baseUrl || providerConfig.compat || providerConfig.samplingParams) {
					overrides.set(providerName, {
						baseUrl: providerConfig.baseUrl,
						compat: providerConfig.compat,
						samplingParams: providerConfig.samplingParams,
					});
				}

				this.storeProviderRequestConfig(providerName, providerConfig);

				if (providerConfig.modelOverrides) {
					modelOverrides.set(providerName, new Map(Object.entries(providerConfig.modelOverrides)));
					for (const [modelId, modelOverride] of Object.entries(providerConfig.modelOverrides)) {
						this.storeModelHeaders(providerName, modelId, modelOverride.headers);
					}
				}
			}

			return { models: this.parseModels(config), overrides, modelOverrides, error: undefined };
		} catch (error) {
			if (error instanceof SyntaxError) {
				return emptyCustomModelsResult(`Failed to parse models.json: ${error.message}\n\nFile: ${modelsJsonPath}`);
			}
			return emptyCustomModelsResult(
				`Failed to load models.json: ${error instanceof Error ? error.message : error}\n\nFile: ${modelsJsonPath}`,
			);
		}
	}

	private validateConfig(config: ModelsConfig): void {
		const builtInProviders = new Set<string>(getProviders());

		for (const [providerName, providerConfig] of Object.entries(config.providers)) {
			const isBuiltIn = builtInProviders.has(providerName);
			const hasProviderApi = !!providerConfig.api;
			const models = providerConfig.models ?? [];
			const hasModelOverrides =
				providerConfig.modelOverrides && Object.keys(providerConfig.modelOverrides).length > 0;

			if (models.length === 0) {
				// Override-only config: needs baseUrl, headers, compat, modelOverrides, or some combination.
				if (
					!providerConfig.baseUrl &&
					!providerConfig.headers &&
					!providerConfig.compat &&
					!providerConfig.samplingParams &&
					!hasModelOverrides
				) {
					throw new Error(
						`Provider ${providerName}: must specify "baseUrl", "headers", "compat", "samplingParams", "modelOverrides", or "models".`,
					);
				}
			} else if (!isBuiltIn) {
				// Non-built-in providers with custom models require an endpoint.
				// Auth can come from auth.json, --api-key, or provider request config.
				if (!providerConfig.baseUrl) {
					throw new Error(`Provider ${providerName}: "baseUrl" is required when defining custom models.`);
				}
			}
			// Built-in providers with custom models: baseUrl/apiKey/api are optional,
			// inherited from built-in models. Auth comes from env vars / auth storage.

			for (const modelDef of models) {
				const hasModelApi = !!modelDef.api;

				if (!hasProviderApi && !hasModelApi && !isBuiltIn) {
					throw new Error(
						`Provider ${providerName}, model ${modelDef.id}: no "api" specified. Set at provider or model level.`,
					);
				}
				// For built-in providers, api is optional — inherited from built-in models.

				if (!modelDef.id) throw new Error(`Provider ${providerName}: model missing "id"`);
				// Validate contextWindow/maxTokens only if provided (they have defaults)
				if (modelDef.contextWindow !== undefined && modelDef.contextWindow <= 0)
					throw new Error(`Provider ${providerName}, model ${modelDef.id}: invalid contextWindow`);
				if (modelDef.maxTokens !== undefined && modelDef.maxTokens <= 0)
					throw new Error(`Provider ${providerName}, model ${modelDef.id}: invalid maxTokens`);
			}
		}
	}

	private parseModels(config: ModelsConfig): Model<Api>[] {
		const models: Model<Api>[] = [];
		const builtInProviders = new Set<string>(getProviders());

		// Cache built-in defaults (api, baseUrl) per provider, extracted from first model.
		const builtInDefaultsCache = new Map<string, { api: string; baseUrl: string }>();
		const getBuiltInDefaults = (providerName: string): { api: string; baseUrl: string } | undefined => {
			if (!builtInProviders.has(providerName)) return undefined;
			if (builtInDefaultsCache.has(providerName)) return builtInDefaultsCache.get(providerName);
			const builtIn = getModels(providerName as Parameters<typeof getModels>[0]) as Model<Api>[];
			if (builtIn.length === 0) return undefined;
			// Multi-api providers (e.g. OpenRouter serves mostly openai-completions with a
			// handful of native-anthropic entries): inherit the DOMINANT surface rather than
			// whatever happens to sort first in the catalog.
			const apiCounts = new Map<string, number>();
			for (const model of builtIn) {
				apiCounts.set(model.api, (apiCounts.get(model.api) ?? 0) + 1);
			}
			const dominantApi = [...apiCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? builtIn[0].api;
			const baseline = builtIn.find((model) => model.api === dominantApi) ?? builtIn[0];
			const defaults = { api: dominantApi, baseUrl: baseline.baseUrl };
			builtInDefaultsCache.set(providerName, defaults);
			return defaults;
		};

		for (const [providerName, providerConfig] of Object.entries(config.providers)) {
			const modelDefs = providerConfig.models ?? [];
			if (modelDefs.length === 0) continue; // Override-only, no custom models

			const builtInDefaults = getBuiltInDefaults(providerName);

			for (const modelDef of modelDefs) {
				const api = modelDef.api ?? providerConfig.api ?? builtInDefaults?.api;
				if (!api) continue;

				const baseUrl = modelDef.baseUrl ?? providerConfig.baseUrl ?? builtInDefaults?.baseUrl;
				if (!baseUrl) continue;

				const compat = mergeCompat(providerConfig.compat, modelDef.compat);
				const samplingParams = mergeSamplingParams(providerConfig.samplingParams, modelDef.samplingParams);
				this.storeModelHeaders(providerName, modelDef.id, modelDef.headers);

				const defaultCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
				models.push({
					id: modelDef.id,
					name: modelDef.name ?? modelDef.id,
					api: api as Api,
					provider: providerName,
					baseUrl,
					reasoning: modelDef.reasoning ?? false,
					thinkingLevelMap: modelDef.thinkingLevelMap,
					input: (modelDef.input ?? ["text"]) as ("text" | "image")[],
					cost: modelDef.cost ?? defaultCost,
					contextWindow: modelDef.contextWindow ?? 128000,
					maxTokens: modelDef.maxTokens ?? 16384,
					headers: undefined,
					compat,
					samplingParams,
				} as Model<Api>);
			}
		}

		return models;
	}

	/**
	 * Get all models (built-in + custom).
	 * If models.json had errors, returns only built-in models.
	 */
	getAll(): Model<Api>[] {
		return this.models;
	}

	/**
	 * Get only models that have auth configured.
	 * Keyless local providers (LM Studio, llama.cpp) are treated as configured
	 * because their auth resolver always returns a no-key credential.
	 */
	getAvailable(): Model<Api>[] {
		const configured = this.models.filter(
			(m) => this.hasConfiguredAuth(m) || KEYLESS_LOCAL_PROVIDERS.has(m.provider),
		);
		// Provider-level model filters (e.g. GitHub Copilot limits models to the
		// account picker's availableModelIds) see all of their models at once.
		const byProvider = new Map<string, Model<Api>[]>();
		for (const model of configured) {
			let group = byProvider.get(model.provider);
			if (!group) {
				group = [];
				byProvider.set(model.provider, group);
			}
			group.push(model);
		}
		const providersById = new Map(builtinProviders().map((provider) => [provider.id, provider]));
		const result: Model<Api>[] = [];
		for (const [providerId, models] of byProvider) {
			const credential = this.authStorage.get(providerId);
			const provider = providersById.get(providerId);
			result.push(...(provider?.filterModels?.(models, credential) ?? models));
		}
		return result;
	}

	/** Providers that currently have models in the registry. */
	getRegisteredProviders(): string[] {
		return [...new Set(this.models.map((m) => m.provider))];
	}

	/** Whether the registry has any model for the given provider. */
	hasProvider(provider: string): boolean {
		return this.models.some((m) => m.provider === provider);
	}

	/**
	 * Refresh dynamic provider model lists. Ollama Cloud, OpenAdapter, OpenRouter,
	 * and Inception fetch their /v1/models endpoints when auth is configured. Best-effort: failures
	 * leave the existing static models in place. Concurrent calls share one
	 * in-flight fetch per provider.
	 *
	 * @param force When true, bypass the success/failure caches and fetch
	 * immediately. Used by the explicit "refresh models" command.
	 * @returns An error message if a forced refresh failed, otherwise undefined.
	 */
	async refreshDynamicModels(force = false): Promise<string | undefined> {
		const runtime = this.modelRuntime;
		if (runtime) return await this.refreshDynamicModelsFromRuntime(runtime, force);
		// Providers are independent. Run them together so one slow endpoint does
		// not add to every other provider's latency, and bound each request so a
		// black-holed host (or an MCP-heavy startup) cannot hang `--list-models`.
		const results = await Promise.all([
			this.refreshOllamaCloudModels(force),
			this.refreshAmaaraModels(force),
			this.refreshOpenAdapterModels(force),
			this.refreshOpenRouterModels(force),
			this.refreshInceptionModels(force),
			this.refreshLMStudioModels(force),
			this.refreshLlamaCppModels(force),
			this.refreshUnslothModels(force),
			this.refreshVllmModels(force),
			this.refreshSgLangModels(force),
			this.refreshOllamaModels(force),
		]);
		const errors = results.filter((error): error is string => typeof error === "string" && error.length > 0);
		// Keep the runtime's availability snapshot in step with the refreshed catalog and auth.
		await this.syncModelRuntime();
		return errors.length > 0 ? errors.join("; ") : undefined;
	}

	/**
	 * Refresh one keyless local provider on demand (scripted local chat/model
	 * lookup). Uses the attached runtime when present so Ollama/LM Studio/llama.cpp
	 * discovery follows the same `/v1/models` path as startup; failures are best-effort.
	 */
	async refreshLocalProvider(providerId: string): Promise<void> {
		const runtime = this.modelRuntime;
		if (!runtime) {
			await this.refreshDynamicModels(true);
			return;
		}
		try {
			await runtime.refresh({
				allowNetwork: true,
				force: true,
				providers: [providerId],
				signal: AbortSignal.timeout(ModelRegistry.DYNAMIC_MODEL_REFRESH_TIMEOUT_MS),
			});
			this.adoptRuntimeCatalog(runtime);
		} catch {
			// Best effort, like startup discovery: a missing local server keeps prior models.
		}
	}

	/**
	 * Unified dynamic discovery: when a runtime is attached, its providers' `refreshModels`
	 * (local servers and live `/v1/models` endpoints) are the only fetch path. The registry then
	 * adopts the runtime's refreshed catalog so its own consumers see the discovered models.
	 */
	private async refreshDynamicModelsFromRuntime(runtime: ModelRuntime, force: boolean): Promise<string | undefined> {
		if (!force && this.runtimeDynamicRefresh) {
			const window = this.runtimeDynamicRefresh.ok
				? ModelRegistry.RUNTIME_DYNAMIC_REFRESH_MS
				: ModelRegistry.RUNTIME_DYNAMIC_FAILURE_RETRY_MS;
			if (Date.now() - this.runtimeDynamicRefresh.at < window) return undefined;
		}
		// Only providers with configured auth are fetched on automatic startup, as on the
		// built-in path: an unconfigured local server or a keyless provider the user never
		// set up is not probed. An explicit forced refresh also probes keyless local servers
		// (Ollama, LM Studio, llama.cpp, ...), which is what `models.chat` and the refresh
		// action use to find newly installed local models.
		const providers = ModelRegistry.DYNAMIC_MODEL_PROVIDERS.filter(
			(providerId) =>
				(force && KEYLESS_LOCAL_PROVIDERS.has(providerId)) || this.hasConfiguredAuthForProvider(providerId),
		);
		// Explicit refreshes probe every provider (including keyless local servers),
		// so allow more time than the bounded startup/background pass. A short
		// shared timeout here could abort every catalog mid-fetch whenever one
		// local endpoint hangs, leaving stale placeholder models in the picker.
		const timeoutMs = force ? 10_000 : ModelRegistry.DYNAMIC_MODEL_REFRESH_TIMEOUT_MS;
		let result: { aborted: boolean; errors: ReadonlyMap<string, Error> };
		try {
			result = await runtime.refresh({
				allowNetwork: providers.length > 0,
				force,
				providers,
				signal: AbortSignal.timeout(timeoutMs),
			});
		} catch (error) {
			return error instanceof Error ? error.message : String(error);
		}
		if (result.aborted) {
			// The timeout cut the network pass short; rebuild the availability snapshot without network.
			try {
				await runtime.refresh({ allowNetwork: false, providers });
			} catch {
				// Best effort: the snapshot refreshes on the next pass.
			}
		}
		this.adoptRuntimeCatalog(runtime);
		const errors = [...result.errors.entries()].map(([providerId, error]) => `${providerId}: ${error.message}`);
		this.runtimeDynamicRefresh = { at: Date.now(), ok: errors.length === 0 };
		return errors.length > 0 ? errors.join("; ") : undefined;
	}

	/** Replace the registry catalog with the runtime's refreshed catalog (built-in + models.json + discovered). */
	private adoptRuntimeCatalog(runtime: ModelRuntime): void {
		const models = [...runtime.getModels()];
		if (models.length > 0) this.models = models;
	}

	/**
	 * Refresh Ollama Cloud's model list from https://ollama.com/v1/models.
	 * Best-effort: on failure the existing (static) models remain. Concurrent
	 * calls share one in-flight fetch.
	 *
	 * @param force When true, bypass the success/failure caches and fetch
	 * immediately. Returns an error message if the refresh fails.
	 */
	private async refreshOllamaCloudModels(force = false): Promise<string | undefined> {
		if (!this.hasConfiguredAuthForProvider("ollama-cloud")) return;

		const now = Date.now();
		const recentlySucceeded = now - this.ollamaCloudLastSuccess < ModelRegistry.OLLAMA_CLOUD_REFRESH_MS;
		const recentlyAttempted = now - this.ollamaCloudLastAttempt < ModelRegistry.OLLAMA_CLOUD_FAILURE_RETRY_MS;
		if (!force && (this.ollamaCloudRefreshPromise || recentlyAttempted)) {
			return (this.ollamaCloudRefreshPromise ?? Promise.resolve()).then(() => undefined);
		}

		this.ollamaCloudRefreshPromise = (async () => {
			this.ollamaCloudLastAttempt = Date.now();
			this.ollamaCloudLastError = undefined;
			// Automatic background refreshes can skip when we recently succeeded
			// and already have live Ollama Cloud models. Explicit forced refreshes
			// bypass this cache.
			if (!force && recentlySucceeded && this.models.some((m) => m.provider === "ollama-cloud")) {
				this.ollamaCloudRefreshPromise = undefined;
				return;
			}
			try {
				const apiKey = await this.getApiKeyForProvider("ollama-cloud");
				if (!apiKey) return;

				const refreshed = await fetchOllamaCloudModels(
					apiKey,
					AbortSignal.timeout(ModelRegistry.DYNAMIC_MODEL_REFRESH_TIMEOUT_MS),
				);
				if (refreshed.length === 0) return;

				// Replace existing ollama-cloud models with the refreshed list.
				this.models = this.models.filter((m) => m.provider !== "ollama-cloud");
				this.models.push(...refreshed);
				this.ollamaCloudLastSuccess = Date.now();
			} catch (error) {
				// Best-effort: leave last-known models in place and keep the CLI
				// running. A rejected refresh used to escape to the top level and
				// crash the CLI at startup when the provider was unreachable.
				const message = error instanceof Error ? error.message : String(error);
				console.error(
					`Failed to refresh Ollama Cloud models — keeping last known models. (${message.split("\n")[0]})`,
				);
				this.ollamaCloudLastError = message;
			} finally {
				this.ollamaCloudRefreshPromise = undefined;
			}
		})();
		const promise = this.ollamaCloudRefreshPromise;

		await promise;
		if (force && this.ollamaCloudLastError) return this.ollamaCloudLastError;
		return undefined;
	}

	/**
	 * Refresh OpenRouter's model list from https://openrouter.ai/api/v1/models.
	 * Best-effort: on failure the existing (static + previously fetched) models
	 * remain. Only models missing from the registry are appended, so live
	 * catalog additions cannot overwrite models.json overrides.
	 *
	 * @param force When true, bypass the success/failure caches and fetch
	 * immediately. Returns an error message if the refresh fails.
	 */
	private async refreshOpenRouterModels(force = false): Promise<string | undefined> {
		if (!this.hasConfiguredAuthForProvider("openrouter")) return;

		const now = Date.now();
		const recentlySucceeded = now - this.openrouterLastSuccess < ModelRegistry.OPENROUTER_REFRESH_MS;
		const recentlyAttempted = now - this.openrouterLastAttempt < ModelRegistry.OPENROUTER_FAILURE_RETRY_MS;
		if (!force && (this.openrouterRefreshPromise || recentlyAttempted)) {
			return (this.openrouterRefreshPromise ?? Promise.resolve()).then(() => undefined);
		}

		this.openrouterRefreshPromise = (async () => {
			this.openrouterLastAttempt = Date.now();
			this.openrouterLastError = undefined;
			if (!force && recentlySucceeded && this.models.some((m) => m.provider === "openrouter")) {
				this.openrouterRefreshPromise = undefined;
				return;
			}
			try {
				const apiKey = await this.getApiKeyForProvider("openrouter");
				const refreshed = await fetchOpenRouterModels(
					apiKey,
					AbortSignal.timeout(ModelRegistry.DYNAMIC_MODEL_REFRESH_TIMEOUT_MS),
				);
				if (refreshed.length === 0) return;

				// Additive merge: keep the generated catalog and any models.json
				// overrides/custom entries, and append models OpenRouter added since
				// the last release.
				const existingIds = new Set(
					this.models.filter((model) => model.provider === "openrouter").map((model) => model.id),
				);
				const additions = refreshed.filter((model) => !existingIds.has(model.id));
				if (additions.length > 0) this.models.push(...additions);
				this.openrouterLastSuccess = Date.now();
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				console.error(
					`Failed to refresh OpenRouter models — keeping last known models. (${message.split("\n")[0]})`,
				);
				this.openrouterLastError = message;
			} finally {
				this.openrouterRefreshPromise = undefined;
			}
		})();
		const promise = this.openrouterRefreshPromise;

		await promise;
		if (force && this.openrouterLastError) return this.openrouterLastError;
		return undefined;
	}

	/**
	 * Refresh Inception's model list from /v1/models. Best-effort: on failure
	 * the generated catalog remains. Concurrent calls share one in-flight
	 * fetch, and models.json overrides are never overwritten.
	 *
	 * @param force When true, bypass the success/failure caches and fetch
	 * immediately. Returns an error message if the refresh fails.
	 */
	private async refreshInceptionModels(force = false): Promise<string | undefined> {
		if (!this.hasConfiguredAuthForProvider("inception")) return;

		const now = Date.now();
		const recentlySucceeded = now - this.inceptionLastSuccess < ModelRegistry.INCEPTION_REFRESH_MS;
		const recentlyAttempted = now - this.inceptionLastAttempt < ModelRegistry.INCEPTION_FAILURE_RETRY_MS;
		if (!force && (this.inceptionRefreshPromise || recentlyAttempted)) {
			return (this.inceptionRefreshPromise ?? Promise.resolve()).then(() => undefined);
		}

		this.inceptionRefreshPromise = (async () => {
			this.inceptionLastAttempt = Date.now();
			this.inceptionLastError = undefined;
			if (!force && recentlySucceeded && this.models.some((model) => model.provider === "inception")) {
				this.inceptionRefreshPromise = undefined;
				return;
			}
			try {
				const apiKey = await this.getApiKeyForProvider("inception");
				const refreshed = await fetchInceptionModels(
					apiKey,
					AbortSignal.timeout(ModelRegistry.DYNAMIC_MODEL_REFRESH_TIMEOUT_MS),
				);
				if (refreshed.length === 0) return;

				// Additive merge, like OpenRouter: preserve the generated catalog
				// and any models.json overrides, and append models added upstream.
				const existingIds = new Set(
					this.models.filter((model) => model.provider === "inception").map((model) => model.id),
				);
				const additions = refreshed.filter((model) => !existingIds.has(model.id));
				if (additions.length > 0) this.models.push(...additions);
				this.inceptionLastSuccess = Date.now();
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				console.error(
					`Failed to refresh Inception models — keeping last known models. (${message.split("\n")[0]})`,
				);
				this.inceptionLastError = message;
			} finally {
				this.inceptionRefreshPromise = undefined;
			}
		})();
		const promise = this.inceptionRefreshPromise;

		await promise;
		if (force && this.inceptionLastError) return this.inceptionLastError;
		return undefined;
	}

	/**
	 * Refresh Amaara Cloud's model list from https://monitor.atechds.com/v1/models.
	 * The catalog is authoritative, so the refreshed list replaces the placeholder
	 * and any previously fetched entries. Best-effort: on failure the last-known
	 * list remains. Concurrent calls share one in-flight fetch.
	 *
	 * @param force When true, bypass the success/failure caches and fetch
	 * immediately. Returns an error message if the refresh fails.
	 */
	private async refreshAmaaraModels(force = false): Promise<string | undefined> {
		if (!this.hasConfiguredAuthForProvider("amaara")) return;

		const now = Date.now();
		const recentlySucceeded = now - this.amaaraLastSuccess < ModelRegistry.AMAARA_REFRESH_MS;
		const recentlyAttempted = now - this.amaaraLastAttempt < ModelRegistry.AMAARA_FAILURE_RETRY_MS;
		if (!force && (this.amaaraRefreshPromise || recentlyAttempted)) {
			return (this.amaaraRefreshPromise ?? Promise.resolve()).then(() => undefined);
		}

		this.amaaraRefreshPromise = (async () => {
			this.amaaraLastAttempt = Date.now();
			this.amaaraLastError = undefined;
			if (!force && recentlySucceeded && this.models.some((model) => model.provider === "amaara")) {
				this.amaaraRefreshPromise = undefined;
				return;
			}
			try {
				const apiKey = await this.getApiKeyForProvider("amaara");
				if (!apiKey) return;

				const refreshed = await fetchAmaaraModels(
					apiKey,
					AbortSignal.timeout(ModelRegistry.DYNAMIC_MODEL_REFRESH_TIMEOUT_MS),
				);
				if (refreshed.length === 0) return;

				this.models = this.models.filter((model) => model.provider !== "amaara");
				this.models.push(...refreshed);
				this.amaaraLastSuccess = Date.now();
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				console.error(
					`Failed to refresh Amaara Cloud models — keeping last known models. (${message.split("\n")[0]})`,
				);
				this.amaaraLastError = message;
			} finally {
				this.amaaraRefreshPromise = undefined;
			}
		})();
		const promise = this.amaaraRefreshPromise;

		await promise;
		if (force && this.amaaraLastError) return this.amaaraLastError;
		return undefined;
	}

	/**
	 * Refresh OpenAdapter's model list from https://api.openadapter.in/v1/models.
	 * Best-effort: on failure the existing (static) models remain. Concurrent
	 * calls share one in-flight fetch.
	 *
	 * @param force When true, bypass the success/failure caches and fetch
	 * immediately. Returns an error message if the refresh fails.
	 */
	private async refreshOpenAdapterModels(force = false): Promise<string | undefined> {
		if (!this.hasConfiguredAuthForProvider("openadapter")) return;

		const now = Date.now();
		const recentlySucceeded = now - this.openadapterLastSuccess < ModelRegistry.OPENADAPTER_REFRESH_MS;
		const recentlyAttempted = now - this.openadapterLastAttempt < ModelRegistry.OPENADAPTER_FAILURE_RETRY_MS;
		if (!force && (this.openadapterRefreshPromise || recentlyAttempted)) {
			return (this.openadapterRefreshPromise ?? Promise.resolve()).then(() => undefined);
		}

		this.openadapterRefreshPromise = (async () => {
			this.openadapterLastAttempt = Date.now();
			// Automatic background refreshes can skip when we recently succeeded
			// and already have live OpenAdapter models. Explicit forced refreshes
			// bypass this cache.
			if (!force && recentlySucceeded && this.models.some((m) => m.provider === "openadapter")) {
				this.openadapterRefreshPromise = undefined;
				return;
			}
			try {
				const apiKey = await this.getApiKeyForProvider("openadapter");
				if (!apiKey) return;

				const refreshed = await fetchOpenAdapterModels(
					apiKey,
					AbortSignal.timeout(ModelRegistry.DYNAMIC_MODEL_REFRESH_TIMEOUT_MS),
				);
				if (refreshed.length === 0) return;

				// Replace existing openadapter models with the refreshed list.
				this.models = this.models.filter((m) => m.provider !== "openadapter");
				this.models.push(...refreshed);
				this.openadapterLastSuccess = Date.now();
			} catch (error) {
				// Leave last-known models in place. Failures retry after a short
				// delay so a user can recover by saving a key and retrying /model.
				const message = error instanceof Error ? error.message : String(error);
				console.error("Failed to refresh OpenAdapter models:", error);
				throw new Error(message);
			} finally {
				this.openadapterRefreshPromise = undefined;
			}
		})();
		const promise = this.openadapterRefreshPromise;

		if (force) {
			try {
				await promise;
			} catch (error) {
				return error instanceof Error ? error.message : String(error);
			}
		}

		return promise.then(() => undefined);
	}

	/**
	 * Refresh LM Studio's model list from the local /v1/models endpoint.
	 * Keyless local provider: always attempts to reach the server. A missing
	 * server is expected and is silently ignored.
	 */
	private async refreshLMStudioModels(force = false): Promise<string | undefined> {
		const now = Date.now();
		const recentlySucceeded = now - this.lmStudioLastSuccess < ModelRegistry.LM_STUDIO_REFRESH_MS;
		const recentlyAttempted = now - this.lmStudioLastAttempt < ModelRegistry.LM_STUDIO_FAILURE_RETRY_MS;
		if (!force && (this.lmStudioRefreshPromise || recentlyAttempted)) {
			return (this.lmStudioRefreshPromise ?? Promise.resolve()).then(() => undefined);
		}

		this.lmStudioRefreshPromise = (async () => {
			this.lmStudioLastAttempt = Date.now();
			if (!force && recentlySucceeded && this.models.some((m) => m.provider === "lm-studio")) {
				this.lmStudioRefreshPromise = undefined;
				return;
			}
			try {
				const env = this.authStorage.getProviderEnv("lm-studio");
				const refreshed = await fetchLMStudioModels(
					resolveLocalProviderBaseUrl("lm-studio", env),
					AbortSignal.timeout(ModelRegistry.DYNAMIC_MODEL_REFRESH_TIMEOUT_MS),
				);
				if (refreshed.length === 0) return;
				this.models = this.models.filter((m) => m.provider !== "lm-studio");
				this.models.push(...refreshed);
				this.lmStudioLastSuccess = Date.now();
			} catch {
				// Server not running is expected for a keyless local provider.
			} finally {
				this.lmStudioRefreshPromise = undefined;
			}
		})();

		await this.lmStudioRefreshPromise;
		return undefined;
	}

	/**
	 * Refresh llama.cpp's model list from the configured /v1/models endpoint.
	 * Keyless local provider: always attempts to reach the server. A missing
	 * server is expected and is silently ignored.
	 */
	async refreshLlamaCppModels(force = false): Promise<string | undefined> {
		const now = Date.now();
		const recentlySucceeded = now - this.llamaCppLastSuccess < ModelRegistry.LLAMA_CPP_REFRESH_MS;
		const recentlyAttempted = now - this.llamaCppLastAttempt < ModelRegistry.LLAMA_CPP_FAILURE_RETRY_MS;
		if (!force && (this.llamaCppRefreshPromise || recentlyAttempted)) {
			return (this.llamaCppRefreshPromise ?? Promise.resolve()).then(() => undefined);
		}

		this.llamaCppRefreshPromise = (async () => {
			this.llamaCppLastAttempt = Date.now();
			if (!force && recentlySucceeded && this.models.some((m) => m.provider === "llama-cpp")) {
				this.llamaCppRefreshPromise = undefined;
				return;
			}
			try {
				const env = this.authStorage.getProviderEnv("llama-cpp");
				const refreshed = await fetchLlamaCppModels(
					resolveLocalProviderBaseUrl("llama-cpp", env),
					AbortSignal.timeout(ModelRegistry.DYNAMIC_MODEL_REFRESH_TIMEOUT_MS),
				);
				if (refreshed.length === 0) return;
				this.models = this.models.filter((m) => m.provider !== "llama-cpp");
				this.models.push(...refreshed.map((model) => this.applyStoredOverrides(model, "llama-cpp")));
				this.llamaCppLastSuccess = Date.now();
			} catch {
				// Server not running is expected for a keyless local provider.
			} finally {
				this.llamaCppRefreshPromise = undefined;
			}
		})();

		await this.llamaCppRefreshPromise;
		return undefined;
	}

	/**
	 * Refresh the Unsloth server's model list from the configured /v1/models
	 * endpoint. Keyless local provider: always attempts to reach the server. A
	 * missing server is expected and is silently ignored.
	 */
	private async refreshUnslothModels(force = false): Promise<string | undefined> {
		const now = Date.now();
		const recentlySucceeded = now - this.unslothLastSuccess < ModelRegistry.UNSLOTH_REFRESH_MS;
		const recentlyAttempted = now - this.unslothLastAttempt < ModelRegistry.UNSLOTH_FAILURE_RETRY_MS;
		if (!force && (this.unslothRefreshPromise || recentlyAttempted)) {
			return (this.unslothRefreshPromise ?? Promise.resolve()).then(() => undefined);
		}

		this.unslothRefreshPromise = (async () => {
			this.unslothLastAttempt = Date.now();
			if (!force && recentlySucceeded && this.models.some((m) => m.provider === "unsloth")) {
				this.unslothRefreshPromise = undefined;
				return;
			}
			try {
				const env = this.authStorage.getProviderEnv("unsloth");
				const refreshed = await fetchUnslothModels(
					resolveLocalProviderBaseUrl("unsloth", env),
					AbortSignal.timeout(ModelRegistry.DYNAMIC_MODEL_REFRESH_TIMEOUT_MS),
				);
				if (refreshed.length === 0) return;
				this.models = this.models.filter((m) => m.provider !== "unsloth");
				this.models.push(...refreshed);
				this.unslothLastSuccess = Date.now();
			} catch {
				// Server not running is expected for a keyless local provider.
			} finally {
				this.unslothRefreshPromise = undefined;
			}
		})();

		await this.unslothRefreshPromise;
		return undefined;
	}

	/**
	 * Refresh the local vLLM server's model list from /v1/models.
	 * Keyless local provider: always attempts to reach the server. A missing
	 * server is expected and is silently ignored. The served context window
	 * arrives in the model entry (`max_model_len`); older builds omit it and
	 * the default applies.
	 */
	private async refreshVllmModels(force = false): Promise<string | undefined> {
		const now = Date.now();
		const recentlySucceeded = now - this.vllmLastSuccess < ModelRegistry.VLLM_REFRESH_MS;
		const recentlyAttempted = now - this.vllmLastAttempt < ModelRegistry.VLLM_FAILURE_RETRY_MS;
		if (!force && (this.vllmRefreshPromise || recentlyAttempted)) {
			return (this.vllmRefreshPromise ?? Promise.resolve()).then(() => undefined);
		}
		if (!force && recentlySucceeded && this.models.some((m) => m.provider === "vllm")) {
			this.vllmRefreshPromise = undefined;
			return;
		}

		this.vllmRefreshPromise = (async () => {
			this.vllmLastAttempt = Date.now();
			try {
				const env = this.authStorage.getProviderEnv("vllm");
				const refreshed = await fetchVllmModels(
					resolveLocalProviderBaseUrl("vllm", env),
					AbortSignal.timeout(ModelRegistry.DYNAMIC_MODEL_REFRESH_TIMEOUT_MS),
				);
				if (refreshed.length === 0) return;
				this.models = this.models.filter((m) => m.provider !== "vllm");
				this.models.push(...refreshed);
				this.vllmLastSuccess = Date.now();
			} catch {
				// Server not running is expected for a keyless local provider.
			} finally {
				this.vllmRefreshPromise = undefined;
			}
		})();

		await this.vllmRefreshPromise;
		return undefined;
	}

	/**
	 * Refresh the local SGLang server's model list from /v1/models.
	 * Keyless local provider: always attempts to reach the server. A missing
	 * server is expected and is silently ignored. SGLang reports the served
	 * window (`max_model_len`) on newer builds; otherwise the default applies.
	 */
	private async refreshSgLangModels(force = false): Promise<string | undefined> {
		const now = Date.now();
		const recentlySucceeded = now - this.sgLangLastSuccess < ModelRegistry.SGLANG_REFRESH_MS;
		const recentlyAttempted = now - this.sgLangLastAttempt < ModelRegistry.SGLANG_FAILURE_RETRY_MS;
		if (!force && (this.sgLangRefreshPromise || recentlyAttempted)) {
			return (this.sgLangRefreshPromise ?? Promise.resolve()).then(() => undefined);
		}
		if (!force && recentlySucceeded && this.models.some((m) => m.provider === "sglang")) {
			this.sgLangRefreshPromise = undefined;
			return;
		}

		this.sgLangRefreshPromise = (async () => {
			this.sgLangLastAttempt = Date.now();
			try {
				const env = this.authStorage.getProviderEnv("sglang");
				const refreshed = await fetchSgLangModels(
					resolveLocalProviderBaseUrl("sglang", env),
					AbortSignal.timeout(ModelRegistry.DYNAMIC_MODEL_REFRESH_TIMEOUT_MS),
				);
				if (refreshed.length === 0) return;
				this.models = this.models.filter((m) => m.provider !== "sglang");
				this.models.push(...refreshed);
				this.sgLangLastSuccess = Date.now();
			} catch {
				// Server not running is expected for a keyless local provider.
			} finally {
				this.sgLangRefreshPromise = undefined;
			}
		})();

		await this.sgLangRefreshPromise;
		return undefined;
	}

	/**
	 * Refresh the local Ollama server's model list from /v1/models.
	 * Keyless local provider: always attempts to reach the server. A missing
	 * server is expected and is silently ignored. Real context windows are
	 * discovered separately via {@link resolveDynamicContextWindow} (/api/show).
	 */
	private async refreshOllamaModels(force = false): Promise<string | undefined> {
		const now = Date.now();
		const recentlySucceeded = now - this.ollamaLastSuccess < ModelRegistry.OLLAMA_REFRESH_MS;
		const recentlyAttempted = now - this.ollamaLastAttempt < ModelRegistry.OLLAMA_FAILURE_RETRY_MS;
		if (!force && (this.ollamaRefreshPromise || recentlyAttempted)) {
			return (this.ollamaRefreshPromise ?? Promise.resolve()).then(() => undefined);
		}

		this.ollamaRefreshPromise = (async () => {
			this.ollamaLastAttempt = Date.now();
			if (!force && recentlySucceeded && this.models.some((m) => m.provider === "ollama")) {
				this.ollamaRefreshPromise = undefined;
				return;
			}
			try {
				const env = this.authStorage.getProviderEnv("ollama");
				const refreshed = await fetchOllamaModels(
					resolveLocalProviderBaseUrl("ollama", env),
					AbortSignal.timeout(ModelRegistry.DYNAMIC_MODEL_REFRESH_TIMEOUT_MS),
				);
				if (refreshed.length === 0) return;
				this.models = this.models.filter((m) => m.provider !== "ollama");
				this.models.push(...refreshed);
				this.ollamaLastSuccess = Date.now();
			} catch {
				// Server not running is expected for a keyless local provider.
			} finally {
				this.ollamaRefreshPromise = undefined;
			}
		})();

		await this.ollamaRefreshPromise;
		return undefined;
	}

	/**
	 * Best-effort: discover and apply a model's real context window from its
	 * provider. Only Ollama is probed today (via the native /api/show endpoint),
	 * because OpenAI and Anthropic ship correct static values in the catalog.
	 * Cached per model for {@link ModelRegistry.CONTEXT_WINDOW_REFRESH_MS};
	 * failures fall back to the model's existing contextWindow. Returns the
	 * updated model (new reference, also replaced in the registry) when the
	 * value changed, otherwise undefined. Never throws.
	 */
	async resolveDynamicContextWindow(model: Model<Api>): Promise<Model<Api> | undefined> {
		if (!looksLikeOllama(model)) return undefined;
		const key = `${model.provider}:${model.id}`;
		const now = Date.now();
		const cached = this.contextWindowCache.get(key);
		if (cached && now - cached.fetchedAt < ModelRegistry.CONTEXT_WINDOW_REFRESH_MS) {
			return this.applyCachedContextWindow(model, cached.value);
		}

		let value: number | undefined;
		try {
			value = await fetchOllamaContextWindow(model.baseUrl, model.id);
		} catch {
			value = undefined;
		}
		this.contextWindowCache.set(key, { value, fetchedAt: now });
		return this.applyCachedContextWindow(model, value);
	}

	private applyCachedContextWindow(model: Model<Api>, value: number | undefined): Model<Api> | undefined {
		if (value === undefined || value <= 0 || value === model.contextWindow) return undefined;
		const idx = this.models.findIndex((m) => m.provider === model.provider && m.id === model.id);
		// Only update contextWindow; do not bump maxTokens, because the value
		// is the model's total context budget (input + output), not its
		// per-request output-token cap.
		const updated: Model<Api> = { ...model, contextWindow: value };
		if (idx >= 0) this.models[idx] = { ...this.models[idx]!, contextWindow: value };
		return updated;
	}

	/**
	 * Check whether a provider has any configured auth (without needing a model).
	 */
	private hasConfiguredAuthForProvider(provider: string): boolean {
		return (
			this.authStorage.hasAuth(provider) ||
			(this.providerRequestConfigs.get(provider)?.apiKey !== undefined &&
				isConfigValueConfigured(this.providerRequestConfigs.get(provider)!.apiKey!))
		);
	}

	/**
	 * Find a model by provider and ID.
	 */
	find(provider: string, modelId: string): Model<Api> | undefined {
		return this.models.find((m) => m.provider === provider && m.id === modelId);
	}

	/**
	 * Get API key for a model.
	 *
	 * Keyless local providers (LM Studio, llama.cpp, Ollama local) never need
	 * stored credentials — their auth resolver supplies a no-key credential —
	 * so they are treated as configured here too, matching {@link getAvailable}.
	 */
	hasConfiguredAuth(model: Model<Api>): boolean {
		if (KEYLESS_LOCAL_PROVIDERS.has(model.provider)) return true;
		const providerApiKey = this.providerRequestConfigs.get(model.provider)?.apiKey;
		return (
			this.authStorage.hasAuth(model.provider) ||
			(providerApiKey !== undefined && isConfigValueConfigured(providerApiKey))
		);
	}

	private getModelRequestKey(provider: string, modelId: string): string {
		return `${provider}:${modelId}`;
	}

	private storeProviderRequestConfig(
		providerName: string,
		config: {
			apiKey?: string;
			headers?: Record<string, string>;
			authHeader?: boolean;
		},
	): void {
		if (!config.apiKey && !config.headers && !config.authHeader) {
			return;
		}

		this.providerRequestConfigs.set(providerName, {
			apiKey: config.apiKey,
			headers: config.headers,
			authHeader: config.authHeader,
		});
	}

	private storeModelHeaders(providerName: string, modelId: string, headers?: Record<string, string>): void {
		const key = this.getModelRequestKey(providerName, modelId);
		if (!headers || Object.keys(headers).length === 0) {
			this.modelRequestHeaders.delete(key);
			return;
		}
		this.modelRequestHeaders.set(key, headers);
	}

	/**
	 * Get API key and request headers for a model.
	 *
	 * OAuth credentials resolve through AuthStorage, which refreshes and persists
	 * tokens with less than five minutes remaining (or `minOAuthValidityMs`, when
	 * the caller requires a longer window).
	 */
	/**
	 * Stream a model call through the configured provider with request-time
	 * authentication resolved by this registry. Extension-facing: setup failures
	 * (missing credentials, config errors) surface as error events on the
	 * returned stream instead of throwing.
	 *
	 * This fork routes all provider streaming through streamSimple, so custom
	 * providers registered via registerProvider are consulted the same way the
	 * main loop streams (upstream parity for #9272/#8964).
	 */
	async stream(
		model: Model<Api>,
		context: Context,
		options?: SimpleStreamOptions,
	): Promise<AssistantMessageEventStream> {
		return this.streamSimple(model, context, options);
	}

	/** Stream with provider-neutral options and request-time authentication. */
	async streamSimple(
		model: Model<Api>,
		context: Context,
		options?: SimpleStreamOptions,
	): Promise<AssistantMessageEventStream> {
		const auth = await this.getApiKeyAndHeaders(model);
		if (!auth.ok) {
			return failedAssistantStream(model, auth.error);
		}
		return streamSimple(model, context, {
			...options,
			apiKey: auth.apiKey,
			headers: auth.headers,
			env: auth.env,
		});
	}

	async getApiKeyAndHeaders(
		model: Model<Api>,
		options: { minOAuthValidityMs?: number } = {},
	): Promise<ResolvedRequestAuth> {
		try {
			const providerConfig = this.providerRequestConfigs.get(model.provider);
			const providerEnv = withLocalProviderEnv(model.provider, this.authStorage.getProviderEnv(model.provider));
			const apiKeyFromAuthStorage = await this.authStorage.getApiKey(model.provider, {
				includeFallback: false,
				minOAuthValidityMs: options.minOAuthValidityMs,
			});
			const apiKey =
				apiKeyFromAuthStorage ??
				(providerConfig?.apiKey
					? resolveConfigValueOrThrow(
							providerConfig.apiKey,
							`API key for provider "${model.provider}"`,
							providerEnv,
						)
					: undefined) ??
				// Keyless local servers don't need a key, but the API layer requires a
				// non-empty one; supply the same placeholder credential /login stores.
				(KEYLESS_LOCAL_PROVIDERS.has(model.provider) ? KEYLESS_LOCAL_API_KEY : undefined);

			const providerHeaders = resolveHeadersOrThrow(
				providerConfig?.headers,
				`provider "${model.provider}"`,
				providerEnv,
			);
			const modelHeaders = resolveHeadersOrThrow(
				this.modelRequestHeaders.get(this.getModelRequestKey(model.provider, model.id)),
				`model "${model.provider}/${model.id}"`,
				providerEnv,
			);

			let headers =
				model.headers || providerHeaders || modelHeaders
					? { ...model.headers, ...providerHeaders, ...modelHeaders }
					: undefined;

			if (providerConfig?.authHeader) {
				if (!apiKey) {
					return { ok: false, error: `No API key found for "${model.provider}"` };
				}
				headers = { ...headers, Authorization: `Bearer ${apiKey}` };
			}

			return {
				ok: true,
				apiKey,
				headers: headers && Object.keys(headers).length > 0 ? headers : undefined,
				env: providerEnv && Object.keys(providerEnv).length > 0 ? providerEnv : undefined,
			};
		} catch (error) {
			return {
				ok: false,
				error: error instanceof Error ? error.message : String(error),
			};
		}
	}

	/**
	 * Return auth status for a provider, including request auth configured in models.json.
	 * This intentionally does not execute command-backed config values.
	 */
	getProviderAuthStatus(provider: string): AuthStatus {
		const authStatus = this.authStorage.getAuthStatus(provider);
		if (authStatus.source) {
			return authStatus;
		}

		const providerApiKey = this.providerRequestConfigs.get(provider)?.apiKey;
		if (!providerApiKey) {
			return authStatus;
		}

		if (isCommandConfigValue(providerApiKey)) {
			return { configured: true, source: "models_json_command" };
		}

		const envVarNames = getConfigValueEnvVarNames(providerApiKey);
		if (envVarNames.length > 0) {
			return isConfigValueConfigured(providerApiKey)
				? { configured: true, source: "environment", label: envVarNames.join(", ") }
				: { configured: false };
		}

		return { configured: true, source: "models_json_key" };
	}

	/**
	 * Get display name for a provider.
	 */
	getProviderDisplayName(provider: string): string {
		const registeredProvider = this.registeredProviders.get(provider);
		const oauthProvider = this.authStorage.getOAuthProviders().find((p) => p.id === provider);

		return (
			registeredProvider?.name ??
			registeredProvider?.oauth?.name ??
			oauthProvider?.name ??
			BUILT_IN_PROVIDER_DISPLAY_NAMES[provider] ??
			provider
		);
	}

	/**
	 * Get API key for a provider.
	 */
	async getApiKeyForProvider(provider: string): Promise<string | undefined> {
		const apiKey = await this.authStorage.getApiKey(provider);
		if (apiKey !== undefined) {
			return apiKey;
		}

		const providerApiKey = this.providerRequestConfigs.get(provider)?.apiKey;
		return providerApiKey
			? resolveConfigValueUncached(
					providerApiKey,
					withLocalProviderEnv(provider, this.authStorage.getProviderEnv(provider)),
				)
			: undefined;
	}

	/**
	 * Check if a model is using OAuth credentials (subscription).
	 */
	isUsingOAuth(model: Model<Api>): boolean {
		const cred = this.authStorage.get(model.provider);
		return cred?.type === "oauth";
	}

	/**
	 * Attach the model runtime that mirrors extension provider registrations, and
	 * replay providers registered before the runtime existed.
	 */
	/** Every known model of a type (chat, image, classifier), optionally for one provider. */
	getModelsOfType<TType extends ModelType>(type: TType, provider?: string): readonly ModelTypeMap[TType][] {
		const runtime = this.modelRuntime;
		if (runtime) return runtime.getModelsOfType(type, provider);
		if (type !== "chat") return [];
		const models = (provider
			? this.getAll().filter((model) => model.provider === provider)
			: this.getAll()) as unknown as readonly ModelTypeMap[TType][];
		return models;
	}

	/** Models of a type whose provider has working credentials. */
	getAvailableOfType<TType extends ModelType>(
		type: TType,
		provider?: string,
		options?: AuthOperationOptions,
	): Promise<readonly ModelTypeMap[TType][]> {
		const runtime = this.modelRuntime;
		if (runtime) return runtime.getAvailableOfType(type, provider, options);
		if (type !== "chat") return Promise.resolve([]);
		const available = provider
			? this.getAvailable().filter((model) => model.provider === provider)
			: this.getAvailable();
		return Promise.resolve(available as unknown as readonly ModelTypeMap[TType][]);
	}

	getModelOfType<TType extends ModelType>(
		type: TType,
		provider: string,
		modelId: string,
	): ModelTypeMap[TType] | undefined {
		const runtime = this.modelRuntime;
		if (runtime) return runtime.getModelOfType(type, provider, modelId);
		if (type !== "chat") return undefined;
		return this.find(provider, modelId) as unknown as ModelTypeMap[TType] | undefined;
	}

	/** Classify structured state with request-time authentication. Never rejects. */
	classify(
		model: ClassifierModel<ClassifierApi>,
		context: ClassifierContext,
		options?: ModelsClassifierOptions,
	): Promise<ClassifierResult> {
		const runtime = this.modelRuntime;
		if (!runtime) {
			return Promise.resolve({
				stopReason: "error",
				errorMessage: "Model runtime is not configured for classification",
			} as ClassifierResult);
		}
		return runtime.classify(model, context, options);
	}

	/** Generate images with request-time authentication. Never rejects. */
	generateImages(
		model: ImageModel<ImageApi>,
		context: ImagesContext,
		options?: ModelsImagesOptions,
	): Promise<AssistantImages> {
		const runtime = this.modelRuntime;
		if (!runtime) {
			return Promise.resolve({
				output: [],
				stopReason: "error",
				errorMessage: "Model runtime is not configured for image generation",
			} as unknown as AssistantImages);
		}
		return runtime.generateImages(model, context, options);
	}

	/** Register a virtual model on the model runtime (no-op without a runtime). */
	registerVirtualModel(definition: VirtualModelDefinition<any>): void {
		const runtime = this.modelRuntime;
		if (!runtime) throw new Error("Model runtime is not configured");
		runtime.registerVirtualModel(definition);
		this.adoptRuntimeCatalog(runtime);
	}

	/** Remove a virtual model from the model runtime. */
	unregisterVirtualModel(provider: string, id: string): void {
		const runtime = this.modelRuntime;
		if (!runtime) throw new Error("Model runtime is not configured");
		runtime.unregisterVirtualModel(provider, id);
		this.adoptRuntimeCatalog(runtime);
	}

	setModelRuntime(runtime: ModelRuntime): void {
		this.modelRuntime = runtime;
		for (const [providerName, config] of this.registeredProviders) {
			this.registerProviderOnRuntime(providerName, config);
		}
	}

	private registerProviderOnRuntime(providerName: string, config: ProviderConfigInput): void {
		if (!this.modelRuntime) return;
		try {
			this.modelRuntime.registerProvider(providerName, toModelRuntimeProviderConfig(config));
		} catch {
			// The registry stays authoritative for legacy custom providers the runtime cannot compose.
		}
	}

	/**
	 * Register a provider dynamically (from extensions).
	 *
	 * If provider has models: replaces all existing models for this provider.
	 * If provider has only baseUrl/headers: overrides existing models' URLs.
	 * If provider has oauth: registers OAuth provider for /login support.
	 */
	registerProvider(providerName: string, config: ProviderConfigInput): void {
		this.validateProviderConfig(providerName, config);
		this.applyProviderConfig(providerName, config);
		this.upsertRegisteredProvider(providerName, config);
		this.registerProviderOnRuntime(providerName, config);
	}

	/**
	 * Unregister a previously registered provider.
	 *
	 * Removes the provider from the registry and reloads models from disk so that
	 * built-in models overridden by this provider are restored to their original state.
	 * Also resets dynamic OAuth and API stream registrations before reapplying
	 * remaining dynamic providers.
	 * Has no effect if the provider was never registered.
	 */
	unregisterProvider(providerName: string): void {
		if (!this.registeredProviders.has(providerName)) return;
		this.registeredProviders.delete(providerName);
		try {
			this.modelRuntime?.unregisterProvider(providerName);
		} catch {
			// Mirroring is best-effort; the registry is the source of truth for legacy providers.
		}
		this.refresh();
	}

	/**
	 * Upsert a provider config into registeredProviders.
	 * If the provider is already registered, defined values in the incoming config
	 * override existing ones; undefined values are preserved from the stored config.
	 * If the provider is not registered, the incoming config is stored as-is.
	 */
	private upsertRegisteredProvider(providerName: string, config: ProviderConfigInput): void {
		const existing = this.registeredProviders.get(providerName);
		if (!existing) {
			this.registeredProviders.set(providerName, config);
			return;
		}
		for (const k of Object.keys(config) as (keyof ProviderConfigInput)[]) {
			if (config[k] !== undefined) {
				(existing as Record<string, unknown>)[k] = config[k];
			}
		}
	}

	private validateProviderConfig(providerName: string, config: ProviderConfigInput): void {
		if (config.streamSimple && !config.api) {
			throw new Error(`Provider ${providerName}: "api" is required when registering streamSimple.`);
		}

		if (!config.models || config.models.length === 0) {
			return;
		}

		if (!config.baseUrl) {
			throw new Error(`Provider ${providerName}: "baseUrl" is required when defining models.`);
		}
		if (!config.apiKey && !config.oauth) {
			throw new Error(`Provider ${providerName}: "apiKey" or "oauth" is required when defining models.`);
		}

		for (const modelDef of config.models) {
			const api = modelDef.api || config.api;
			if (!api) {
				throw new Error(`Provider ${providerName}, model ${modelDef.id}: no "api" specified.`);
			}
		}
	}

	private applyProviderConfig(providerName: string, config: ProviderConfigInput): void {
		// Register OAuth provider if provided
		if (config.oauth) {
			// Ensure the OAuth provider ID matches the provider name
			const oauthProvider: OAuthProviderInterface = {
				...config.oauth,
				id: providerName,
			};
			registerOAuthProvider(oauthProvider);
		}

		if (config.streamSimple) {
			const streamSimple = config.streamSimple;
			registerApiProvider(
				{
					api: config.api!,
					stream: (model, context, options) => streamSimple(model, context, options as SimpleStreamOptions),
					streamSimple,
				},
				`provider:${providerName}`,
			);
		}

		this.storeProviderRequestConfig(providerName, config);

		if (config.models && config.models.length > 0) {
			// Full replacement: remove existing models for this provider
			this.models = this.models.filter((m) => m.provider !== providerName);

			// Parse and add new models
			for (const modelDef of config.models) {
				const api = modelDef.api || config.api;
				this.storeModelHeaders(providerName, modelDef.id, modelDef.headers);

				this.models.push({
					id: modelDef.id,
					name: modelDef.name,
					api: api as Api,
					provider: providerName,
					baseUrl: modelDef.baseUrl ?? config.baseUrl!,
					reasoning: modelDef.reasoning,
					thinkingLevelMap: modelDef.thinkingLevelMap,
					input: modelDef.input as ("text" | "image")[],
					cost: modelDef.cost,
					contextWindow: modelDef.contextWindow,
					maxTokens: modelDef.maxTokens,
					headers: undefined,
					compat: modelDef.compat,
					samplingParams: mergeSamplingParams(config.samplingParams, modelDef.samplingParams),
				} as Model<Api>);
			}

			// Apply OAuth modifyModels if credentials exist (e.g., to update baseUrl)
			if (config.oauth?.modifyModels) {
				const cred = this.authStorage.get(providerName);
				if (cred?.type === "oauth") {
					this.models = (config.oauth.modifyModels(this.models, cred) ?? this.models) as Model<Api>[];
				}
			}
		} else if (config.baseUrl || config.headers) {
			// Override-only: update baseUrl for existing models. Request headers are resolved per request.
			this.models = this.models.map((m) => {
				if (m.provider !== providerName) return m;
				return {
					...m,
					baseUrl: config.baseUrl ?? m.baseUrl,
				};
			});
		}
	}
}

/**
 * Input type for registerProvider API.
 */
export interface ProviderConfigInput {
	name?: string;
	baseUrl?: string;
	apiKey?: string;
	api?: Api;
	streamSimple?: (
		model: Model<Api>,
		context: TranscriptContext,
		options?: SimpleStreamOptions,
	) => AssistantMessageEventStream;
	headers?: Record<string, string>;
	authHeader?: boolean;
	samplingParams?: Record<string, unknown>;
	/** OAuth provider for /login support */
	oauth?: Omit<OAuthProviderInterface, "id">;
	models?: Array<{
		id: string;
		name: string;
		api?: Api;
		baseUrl?: string;
		reasoning: boolean;
		thinkingLevelMap?: Model<Api>["thinkingLevelMap"];
		input: ("text" | "image")[];
		cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
		contextWindow: number;
		maxTokens: number;
		headers?: Record<string, string>;
		compat?: Model<Api>["compat"];
		samplingParams?: Record<string, unknown>;
	}>;
}

/**
 * Adapt a legacy `registerProvider` config to the model runtime's provider config.
 *
 * The registry's config predates the runtime's chat/image/classifier model union and its
 * async-only OAuth hooks, so the overlap is mapped and OAuth hooks are wrapped.
 */
export function toModelRuntimeProviderConfig(config: ProviderConfigInput): ModelRuntimeProviderConfigInput {
	return {
		...(config.name === undefined ? {} : { name: config.name }),
		...(config.baseUrl === undefined ? {} : { baseUrl: config.baseUrl }),
		...(config.apiKey === undefined ? {} : { apiKey: config.apiKey }),
		...(config.api === undefined ? {} : { api: config.api }),
		...(config.streamSimple ? { streamSimple: config.streamSimple } : {}),
		...(config.headers === undefined ? {} : { headers: config.headers }),
		...(config.authHeader === undefined ? {} : { authHeader: config.authHeader }),
		...(config.oauth ? { oauth: toRuntimeOAuthConfig(config.oauth) } : {}),
		...(config.models
			? {
					models: config.models.map((model) => ({
						type: "chat" as const,
						id: model.id,
						name: model.name,
						...(model.api === undefined ? {} : { api: model.api }),
						...(model.baseUrl === undefined ? {} : { baseUrl: model.baseUrl }),
						reasoning: model.reasoning,
						...(model.thinkingLevelMap === undefined ? {} : { thinkingLevelMap: model.thinkingLevelMap }),
						input: model.input,
						cost: model.cost,
						contextWindow: model.contextWindow,
						maxTokens: model.maxTokens,
						...(model.headers === undefined ? {} : { headers: model.headers }),
						...(model.compat === undefined ? {} : { compat: model.compat }),
						...(mergeSamplingParams(config.samplingParams, model.samplingParams) === undefined
							? {}
							: { samplingParams: mergeSamplingParams(config.samplingParams, model.samplingParams) }),
					})),
				}
			: {}),
	};
}

function toRuntimeOAuthConfig(oauth: Omit<OAuthProviderInterface, "id">): ExtensionOAuthConfig {
	return {
		name: oauth.name,
		...(oauth.isSubscription === undefined ? {} : { isSubscription: oauth.isSubscription }),
		login: async (callbacks) => await oauth.login(callbacks),
		refreshToken: async (credentials) => await oauth.refreshToken(credentials),
		getApiKey: (credentials) => oauth.getApiKey(credentials) as string,
		...(oauth.modifyModels
			? {
					modifyModels: (models, credentials) => oauth.modifyModels!(models, credentials) as Model<Api>[],
				}
			: {}),
	};
}
