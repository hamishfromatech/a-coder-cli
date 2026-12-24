import type { AuthResolutionOverrides } from "../auth/resolve.ts";
import type {
	AuthCheck,
	AuthInteraction,
	AuthOperationOptions,
	AuthResult,
	AuthType,
	Credential,
	LoginOptions,
} from "../auth/types.ts";
import type {
	Models,
	ModelsApiStreamOptions,
	ModelsClassifierOptions,
	ModelsDeferredCancelOptions,
	ModelsDeferredFetchOptions,
	ModelsImagesOptions,
	ModelsRefreshOptions,
	ModelsSimpleStreamOptions,
	MutableModels,
	Provider,
} from "../models.ts";
import type {
	Api,
	AssistantMessage,
	ClassifierApi,
	ClassifierContext,
	ClassifierModel,
	DeferredHandle,
	ImageApi,
	ImageModel,
	ImagesContext,
	Model,
	ModelType,
} from "../types.ts";
import { PI_AI_VERSION } from "./version.ts";

/**
 * The `User-Agent` sent to providers:
 * - `"detailed"`: `pi/<version> (<platform>; <runtime>/<runtime version>; <arch>)`, or `pi/<version> (browser)`
 *   outside Node.js and Bun.
 * - `"short"`: `pi`.
 * - `{ custom }`: the given value.
 */
export type UserAgentMode = "short" | "detailed" | { custom: string };

/** Who requests are attributed to. `getAttributionHeaders()` maps the fields to each provider's headers. */
export interface ClientAttribution {
	/** App name: OpenRouter app title, NVIDIA invoke origin (first letter upper-cased), OpenCode client. */
	name: string;
	/** App URL: OpenRouter `HTTP-Referer`, the app's identity in OpenRouter's rankings, grouped by origin. */
	url: string;
	/** App categories, e.g. `["cli-agent"]`: OpenRouter `X-OpenRouter-Categories`, comma-separated. */
	categories?: string[];
}

/** pi's attribution, used by pi-agent-core, pi-durable, and the coding agent. */
export const PI_ATTRIBUTION: ClientAttribution = { name: "pi", url: "https://pi.dev", categories: ["cli-agent"] };

/**
 * How pi-ai identifies the calling app to providers. Every field is optional; absent fields use pi-ai's defaults:
 * a detailed `User-Agent` with pi-ai's version and no attribution headers. Plain JSON, so it can be persisted.
 */
export interface ClientIdentity {
	/** Default: `"detailed"`. */
	userAgent?: UserAgentMode;
	/** Provider attribution headers. Absent or `null`: none; `null` also turns off attribution set by a merged identity. */
	attribution?: ClientAttribution | null;
	/** Version in the detailed `User-Agent`. Default: the pi-ai version. */
	version?: string;
	/**
	 * Trailing product token of `"detailed"` and `"short"` `User-Agent` values in first-party requests (pi.dev and its
	 * subdomains, such as Radius) and of `formatUserAgent()`: one token without spaces, optionally with a version
	 * (`my-app`, `my-app/1.2`). Second- and third-party requests never carry it. An empty string appends none.
	 * Default: `"pi-ai"`.
	 */
	client?: string;
}

/** The provider and endpoint a request goes to. */
export interface ClientIdentityTarget {
	readonly provider: string;
	readonly baseUrl: string;
}

const NVIDIA_NIM_HOST = "integrate.api.nvidia.com";
const OPENCODE_HOST = "opencode.ai";

/** Merge identities field by field; later sources win and undefined fields are skipped. */
export function mergeClientIdentity(...sources: (ClientIdentity | undefined)[]): ClientIdentity | undefined {
	let merged: ClientIdentity | undefined;
	for (const source of sources) {
		if (!source) continue;
		merged = { ...merged };
		if (source.userAgent !== undefined) merged.userAgent = source.userAgent;
		if (source.attribution !== undefined) merged.attribution = source.attribution;
		if (source.version !== undefined) merged.version = source.version;
		if (source.client !== undefined) merged.client = source.client;
	}
	return merged;
}

/** The version in the detailed `User-Agent`. */
export function getClientVersion(identity?: ClientIdentity): string {
	return identity?.version ?? PI_AI_VERSION;
}

function runtimeDescription(): string | undefined {
	if (typeof process === "undefined") return undefined;
	const versions = process.versions;
	if (versions?.bun) return `bun/${versions.bun}`;
	if (versions?.node) return `node/${process.version}`;
	return undefined;
}

const DEFAULT_CLIENT = "pi-ai";

/** The `User-Agent` value of an identity, with its client token, for an app's own requests to pi.dev. */
export function formatUserAgent(identity?: ClientIdentity): string {
	return formatUserAgentWithClient(identity, identity?.client ?? DEFAULT_CLIENT);
}

function formatUserAgentWithClient(identity: ClientIdentity | undefined, client: string): string {
	const mode = identity?.userAgent ?? "detailed";
	if (typeof mode === "object") return mode.custom;
	const suffix = client === "" ? "" : ` ${client}`;
	if (mode === "short") return `pi${suffix}`;
	const product = `pi/${getClientVersion(identity)}`;
	const runtime = runtimeDescription();
	const base = runtime ? `${product} (${process.platform}; ${runtime}; ${process.arch})` : `${product} (browser)`;
	return `${base}${suffix}`;
}

const FIRST_PARTY_HOST = "pi.dev";

/** Whether a request goes to pi's own services: pi.dev and its subdomains, such as Radius. */
function isFirstParty(target: ClientIdentityTarget): boolean {
	try {
		const host = new URL(target.baseUrl).hostname;
		return host === FIRST_PARTY_HOST || host.endsWith(`.${FIRST_PARTY_HOST}`);
	} catch {
		return false;
	}
}

function matchesHost(baseUrl: string, expectedHost: string): boolean {
	try {
		return new URL(baseUrl).hostname === expectedHost;
	} catch {
		return false;
	}
}

function isOpenRouter(target: ClientIdentityTarget): boolean {
	return target.provider === "openrouter" || target.baseUrl.includes("openrouter.ai");
}

function isNvidiaNim(target: ClientIdentityTarget): boolean {
	return target.provider === "nvidia" || matchesHost(target.baseUrl, NVIDIA_NIM_HOST);
}

function isOpenCode(target: ClientIdentityTarget): boolean {
	return (
		target.provider === "opencode" || target.provider === "opencode-go" || matchesHost(target.baseUrl, OPENCODE_HOST)
	);
}

/** Provider attribution headers of an identity for a request target. Empty when attribution is off. */
export function getAttributionHeaders(target: ClientIdentityTarget, identity?: ClientIdentity): Record<string, string> {
	const attribution = identity?.attribution;
	if (!attribution) return {};
	const { name, url, categories } = attribution;
	if (isOpenRouter(target)) {
		return {
			"HTTP-Referer": url,
			"X-OpenRouter-Title": name,
			...(categories === undefined || categories.length === 0
				? {}
				: { "X-OpenRouter-Categories": categories.join(",") }),
		};
	}
	// NVIDIA expects a capitalized origin, such as `Pi`.
	if (isNvidiaNim(target)) return { "X-BILLING-INVOKE-ORIGIN": name.charAt(0).toUpperCase() + name.slice(1) };
	if (isOpenCode(target)) return { "x-opencode-client": name };
	return {};
}

/**
 * OpenCode's per-conversation routing header for requests to OpenCode, including custom providers pointing at it.
 * Undefined without a session or for other targets.
 */
export function getOpenCodeSessionHeaders(
	target: ClientIdentityTarget,
	sessionId: string | undefined,
): Record<string, string> | undefined {
	return sessionId && isOpenCode(target) ? { "x-opencode-session": sessionId } : undefined;
}

/**
 * Default headers an identity adds to a request: `User-Agent` and provider attribution. APIs apply them below model,
 * provider, and request headers, so configured headers override them and `null` request headers remove them.
 */
export function getIdentityHeaders(target: ClientIdentityTarget, identity?: ClientIdentity): Record<string, string> {
	// Only pi's own services learn which app built on pi-ai sent a request; second and third parties get pi's version
	// and platform alone.
	const client = isFirstParty(target) ? (identity?.client ?? DEFAULT_CLIENT) : "";
	return { "User-Agent": formatUserAgentWithClient(identity, client), ...getAttributionHeaders(target, identity) };
}

/**
 * `models` with `identity` as the default identity of its requests. This fork's providers
 * do not consume `identity` yet, so it is attached to the request options as a passthrough:
 * durable and agent-core read it, and provider wiring can adopt it without changing callers.
 */
export function withClientIdentity(models: MutableModels, identity: ClientIdentity): MutableModels;
export function withClientIdentity(models: Models, identity: ClientIdentity): Models;
export function withClientIdentity(models: Models, identity: ClientIdentity): Models {
	const withIdentity = <T>(options: T | undefined): T =>
		({
			...(options as object),
			identity: mergeClientIdentity(identity, (options as { identity?: ClientIdentity } | undefined)?.identity),
		}) as T;

	const wrapped: Models = {
		getProviders: () => models.getProviders(),
		getProvider: (id: string) => models.getProvider(id),
		getModels: (provider?: string) => models.getModels(provider),
		getModel: (provider: string, id: string) => models.getModel(provider, id),
		refresh: (options?: ModelsRefreshOptions) => models.refresh(options),
		checkAuth: (providerId: string, options?: AuthOperationOptions) => models.checkAuth(providerId, options),
		getAvailable: (providerId?: string, options?: AuthOperationOptions) => models.getAvailable(providerId, options),
		getModelsOfType: <TType extends ModelType>(type: TType, provider?: string) =>
			models.getModelsOfType(type, provider),
		getModelOfType: <TType extends ModelType>(type: TType, provider: string, id: string) =>
			models.getModelOfType(type, provider, id),
		getAllModels: (provider?: string) => models.getAllModels(provider),
		getAvailableOfType: <TType extends ModelType>(type: TType, providerId?: string, options?: AuthOperationOptions) =>
			models.getAvailableOfType(type, providerId, options),
		getAllAvailable: (providerId?: string, options?: AuthOperationOptions) =>
			models.getAllAvailable(providerId, options),
		getAuth: ((providerOrModel: string | Model<Api>, overrides?: AuthResolutionOverrides) =>
			typeof providerOrModel === "string"
				? models.getAuth(providerOrModel, overrides)
				: models.getAuth(providerOrModel, overrides)) as Models["getAuth"],
		login: (providerId: string, type: AuthType, interaction: AuthInteraction, options?: LoginOptions) =>
			models.login(providerId, type, interaction, options),
		logout: (providerId: string, options?: AuthOperationOptions) => models.logout(providerId, options),
		stream: <TApi extends Api>(
			model: Model<TApi>,
			context: Parameters<Models["stream"]>[1],
			options?: ModelsApiStreamOptions<TApi>,
		) => models.stream(model, context, withIdentity(options)),
		complete: <TApi extends Api>(
			model: Model<TApi>,
			context: Parameters<Models["complete"]>[1],
			options?: ModelsApiStreamOptions<TApi>,
		) => models.complete(model, context, withIdentity(options)),
		streamSimple: (
			model: Model<Api>,
			context: Parameters<Models["streamSimple"]>[1],
			options?: ModelsSimpleStreamOptions,
		) => models.streamSimple(model, context, withIdentity(options)),
		completeSimple: (
			model: Model<Api>,
			context: Parameters<Models["completeSimple"]>[1],
			options?: ModelsSimpleStreamOptions,
		) => models.completeSimple(model, context, withIdentity(options)),
		streamDeferred: (model: Model<Api>, handle: DeferredHandle, options?: ModelsDeferredFetchOptions) =>
			models.streamDeferred(model, handle, withIdentity(options)),
		fetchDeferred: (model: Model<Api>, handle: DeferredHandle, options?: ModelsDeferredFetchOptions) =>
			models.fetchDeferred(model, handle, withIdentity(options)),
		cancelDeferred: (model: Model<Api>, handle: DeferredHandle, options?: ModelsDeferredCancelOptions) =>
			models.cancelDeferred(model, handle, withIdentity(options)),
		classify: (
			model: ClassifierModel<ClassifierApi>,
			context: ClassifierContext,
			options?: ModelsClassifierOptions,
		) => models.classify(model, context, withIdentity(options)),
		generateImages: (model: ImageModel<ImageApi>, context: ImagesContext, options?: ModelsImagesOptions) =>
			models.generateImages(model, context, withIdentity(options)),
	};

	if (!("setProvider" in models)) return wrapped;
	const mutableModels = models as MutableModels;
	const mutable: MutableModels = {
		...wrapped,
		setProvider: (provider: Provider) => mutableModels.setProvider(provider),
		deleteProvider: (id: string) => mutableModels.deleteProvider(id),
		clearProviders: () => mutableModels.clearProviders(),
	};
	return mutable;
}

/** Re-exported for callers that only need the stream result type. */
export type { AssistantMessage, AuthCheck, AuthResult, Credential };
