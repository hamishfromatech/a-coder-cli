// Lightweight one-shot inference helpers for platform plugin facets: inline FIM predictions and commit-message
// generation. Resolves the user's configured model/auth from the agent directory without loading the full CLI
// entrypoint (MCP/extension runtime).

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import { getAgentDir } from "../../config.ts";
import { AuthStorage } from "../auth-storage.ts";
import { AuthStorageCredentialStore } from "../auth-storage-credential-store.ts";
import { generateCommitMessage } from "../git/commit-message.ts";
import { ModelRegistry } from "../model-registry.ts";
import { ModelRuntime } from "../model-runtime.ts";
import { buildFimContext } from "../prediction/context.ts";
import { FIM_BASE_URL_OVERRIDE, FIM_FORMAT_BY_PROVIDER, supportsFim } from "../prediction/fim-capabilities.ts";
import { sendFimRequest } from "../prediction/fim-client.ts";
import { PredictionRequestRegistry } from "../prediction/request-registry.ts";
import type { PredictionSettings } from "../settings-manager.ts";

export interface InferenceSettings {
	readonly defaultProvider?: string;
	readonly defaultModel?: string;
	readonly prediction?: PredictionSettings;
}

export interface PredictionRequestInput {
	readonly text: string;
	readonly cursorOffset: number;
	readonly model?: string;
	readonly maxTokens?: number;
	readonly timeoutMs?: number;
	readonly suffixLimit?: number;
	readonly requestToken?: string;
	readonly cwd?: string;
}

export interface PredictionResponse {
	readonly text: string;
	readonly rejected?: boolean;
	readonly reason?: string;
	readonly model?: string;
	readonly maxTokens?: number;
}

export interface CommitMessageRequestInput {
	readonly stat: string;
	readonly diff: string;
	readonly model?: string;
	readonly cwd?: string;
}

const predictionRegistry = new PredictionRequestRegistry();

async function readSettingsFile(path: string): Promise<InferenceSettings> {
	try {
		const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
		if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
		return parsed as InferenceSettings;
	} catch {
		return {};
	}
}

async function readInferenceSettings(agentDir: string, cwd?: string): Promise<InferenceSettings> {
	const global = await readSettingsFile(join(agentDir, "settings.json"));
	if (cwd === undefined || cwd.trim() === "") return global;
	const project = await readSettingsFile(join(cwd, ".a-coder-cli", "settings.json"));
	return {
		...global,
		...(project.defaultProvider !== undefined ? { defaultProvider: project.defaultProvider } : {}),
		...(project.defaultModel !== undefined ? { defaultModel: project.defaultModel } : {}),
		...(global.prediction !== undefined || project.prediction !== undefined
			? { prediction: { ...global.prediction, ...project.prediction } }
			: {}),
	};
}

async function createModelRegistry(agentDir: string): Promise<ModelRegistry> {
	const authStorage = AuthStorage.create(join(agentDir, "auth.json"));
	const registry = ModelRegistry.create(authStorage, join(agentDir, "models.json"));
	const runtime = await ModelRuntime.create({
		credentials: new AuthStorageCredentialStore(authStorage),
		modelsPath: join(agentDir, "models.json"),
	});
	registry.setModelRuntime?.(runtime);
	return registry;
}

async function resolveModel(
	registry: ModelRegistry,
	settings: InferenceSettings,
	requested: string | undefined,
): Promise<Model<Api> | undefined> {
	const available = registry.getAvailable();
	const spec =
		requested !== undefined && requested.trim() !== ""
			? requested.trim()
			: settings.defaultProvider !== undefined && settings.defaultModel !== undefined
				? `${settings.defaultProvider}/${settings.defaultModel}`
				: undefined;
	if (spec !== undefined) {
		const exact = available.find((model) => `${model.provider}/${model.id}` === spec);
		if (exact !== undefined) return exact;
		const slash = spec.indexOf("/");
		if (slash > 0) {
			const provider = spec.slice(0, slash);
			const id = spec.slice(slash + 1);
			return available.find((model) => model.provider === provider && model.id === id);
		}
		return available.find((model) => model.id === spec);
	}
	return available[0];
}

/** Read the merged prediction settings (global + optional project) for UI debounce/picker hints. */
export async function readAgentPredictionSettings(cwd?: string): Promise<PredictionSettings> {
	const settings = await readInferenceSettings(getAgentDir(), cwd);
	return settings.prediction ?? {};
}

/** Cancel an in-flight prediction (idempotent; returns whether a request was registered under the token). */
export function cancelAgentPrediction(requestToken: string): boolean {
	return predictionRegistry.cancel(requestToken);
}

/** Run one inline FIM prediction using the configured prediction settings and model credentials. */
export async function requestAgentPrediction(input: PredictionRequestInput): Promise<PredictionResponse> {
	const agentDir = getAgentDir();
	const settings = await readInferenceSettings(agentDir, input.cwd);
	const prediction = settings.prediction ?? {};
	if (prediction.enabled !== true) {
		return { text: "", rejected: true, reason: "prediction disabled" };
	}
	const context = buildFimContext(input.text, input.cursorOffset, {
		suffixLimit: prediction.suffixLimit ?? input.suffixLimit,
	});
	if (!context.ok) return { text: "", rejected: true, reason: context.reason };

	const registry = await createModelRegistry(agentDir);
	const requested = input.model ?? prediction.model;
	const model = await resolveModel(registry, settings, requested);
	if (model === undefined) {
		return { text: "", rejected: true, reason: `unknown model ${requested ?? "(default)"}` };
	}
	if (!supportsFim(model.provider, model.id)) {
		return { text: "", rejected: true, reason: "model has no FIM support" };
	}

	const maxTokens = prediction.maxTokens ?? input.maxTokens;
	const timeout = prediction.timeoutMs ?? input.timeoutMs;
	let controller: AbortController | undefined;
	if (input.requestToken !== undefined && input.requestToken !== "") {
		controller = predictionRegistry.register(input.requestToken);
	}
	try {
		const auth = await registry.getApiKeyAndHeaders(model);
		if (!auth.ok) throw new Error(auth.error);
		const result = await sendFimRequest({
			prefix: context.prefix,
			suffix: context.suffix,
			format: FIM_FORMAT_BY_PROVIDER[model.provider] ?? "openai-compatible",
			model: model.id,
			baseUrl: FIM_BASE_URL_OVERRIDE[model.provider] ?? model.baseUrl,
			...(maxTokens === undefined ? {} : { maxTokens }),
			...(timeout === undefined ? {} : { timeout }),
			...(controller === undefined ? {} : { signal: controller.signal }),
			auth: { apiKey: auth.apiKey, headers: auth.headers },
			provider: model.provider,
		});
		if (!result.ok && result.reason === "aborted") {
			return { text: "", rejected: true, reason: "cancelled" };
		}
		if (!result.ok) throw new Error(result.error);
		return {
			text: result.text,
			model: `${model.provider}/${model.id}`,
			...(maxTokens === undefined ? {} : { maxTokens }),
		};
	} finally {
		if (input.requestToken !== undefined && input.requestToken !== "" && controller !== undefined) {
			predictionRegistry.release(input.requestToken, controller);
		}
	}
}

/** Generate a one-shot commit message from a staged diff with the configured model. */
export async function generateAgentCommitMessage(
	input: CommitMessageRequestInput,
): Promise<{ readonly message: string }> {
	const agentDir = getAgentDir();
	const settings = await readInferenceSettings(agentDir, input.cwd);
	const registry = await createModelRegistry(agentDir);
	const model = await resolveModel(registry, settings, input.model);
	if (model === undefined) throw new Error("No available model for commit message generation");
	const auth = await registry.getApiKeyAndHeaders(model);
	if (!auth.ok) throw new Error(auth.error);
	return await generateCommitMessage({
		model,
		apiKey: auth.apiKey,
		headers: auth.headers,
		env: auth.env,
		stat: input.stat,
		diff: input.diff,
	});
}

export type { PredictionSettings };
