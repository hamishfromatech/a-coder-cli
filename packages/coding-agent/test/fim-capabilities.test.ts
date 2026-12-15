import { describe, expect, it } from "vitest";
import { FIM_BASE_URL_OVERRIDE, FIM_FORMAT_BY_PROVIDER, supportsFim } from "../src/core/prediction/fim-capabilities.ts";

/** Providers with no FIM path at all. Listed explicitly because "no row here" is a
 * decision, not an accident, and it should fail if someone adds one by mistake. */
const NO_FIM_PROVIDERS = ["anthropic", "openai", "google", "vertex", "xai"];

describe("supportsFim", () => {
	it("accepts the providers that speak a FIM protocol", () => {
		for (const provider of ["mistral", "deepseek", "ollama", "llama-cpp", "lm-studio", "vllm", "litellm"]) {
			expect(supportsFim(provider)).toBe(true);
		}
	});

	it("rejects providers with no FIM endpoint", () => {
		for (const provider of NO_FIM_PROVIDERS) {
			expect(supportsFim(provider)).toBe(false);
		}
	});

	it("is not fooled by a near-miss provider name", () => {
		expect(supportsFim("anthr")).toBe(false);
		expect(supportsFim("openai-compatible")).toBe(false);
	});
});

describe("FIM_FORMAT_BY_PROVIDER", () => {
	it("maps each supported provider to its wire format", () => {
		expect(FIM_FORMAT_BY_PROVIDER["llama-cpp"]).toBe("llama-cpp-infill");
		expect(FIM_FORMAT_BY_PROVIDER.ollama).toBe("ollama");
		expect(FIM_FORMAT_BY_PROVIDER.mistral).toBe("mistral");
	});

	it("leaves OpenAI-compatible servers on the default", () => {
		for (const provider of ["lm-studio", "vllm", "litellm", "deepseek"]) {
			expect(FIM_FORMAT_BY_PROVIDER[provider]).toBe("openai-compatible");
		}
	});

	it("has no entry for a provider that cannot do FIM", () => {
		for (const provider of NO_FIM_PROVIDERS) {
			expect(FIM_FORMAT_BY_PROVIDER[provider]).toBeUndefined();
		}
	});
});

describe("FIM_BASE_URL_OVERRIDE", () => {
	it("sends DeepSeek to its beta host, not the chat endpoint", () => {
		// DeepSeek serves FIM on https://api.deepseek.com/beta only. Without this entry
		// every request would 404 against the normal chat base URL.
		expect(FIM_BASE_URL_OVERRIDE.deepseek).toBe("https://api.deepseek.com/beta");
	});

	it("overrides only providers whose host actually differs", () => {
		for (const provider of ["ollama", "llama-cpp", "lm-studio", "mistral"]) {
			expect(FIM_BASE_URL_OVERRIDE[provider]).toBeUndefined();
		}
	});
});
