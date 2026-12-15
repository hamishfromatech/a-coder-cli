/** Throwaway smoke test against model servers already running on this machine.
 *  Not part of the suite and never runs in CI: its job is to answer "does this provider
 *  actually speak FIM?" for whatever is configured locally, which unit tests cannot know. */

import { sendFimRequest } from "../src/core/prediction/fim-client.ts";

const prefix = "function add(a: number, b: number) {\n  return ";
const suffix = ";";

const cases = [
	{ label: "ollama", format: "ollama" as const, baseUrl: "http://localhost:11434", model: "qwen3.5:0.8b" },
	{ label: "lm-studio (openai-compatible)", format: "openai-compatible" as const, baseUrl: "http://localhost:1234/v1", model: "amaara-decide-vision" },
];

for (const c of cases) {
	const started = Date.now();
	const result = await sendFimRequest({
		prefix,
		suffix,
		format: c.format,
		baseUrl: c.baseUrl,
		model: c.model,
		maxTokens: 40,
		timeout: 25000,
	});
	console.log(`--- ${c.label} (${Date.now() - started}ms) ---`);
	console.log(JSON.stringify(result).slice(0, 400));
}
