import { llamaCppClassifyApi } from "../../api/llama-cpp-classify.lazy.ts";
import { registerClassifierApiProvider } from "../../classifier-api-registry.ts";
import type { ProviderClassifier } from "../../types.ts";

/** Every built-in classifier API the fork ships. The implementations load their code on first use. */
const BUILTIN_CLASSIFIER_APIS: Partial<Record<string, ProviderClassifier>> = {
	"llama-cpp-classify": llamaCppClassifyApi(),
};

export function registerBuiltInClassifierApiProviders(): void {
	for (const [api, implementation] of Object.entries(BUILTIN_CLASSIFIER_APIS)) {
		if (implementation) registerClassifierApiProvider({ api: api as never, classify: implementation.classify });
	}
}

registerBuiltInClassifierApiProviders();
