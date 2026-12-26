import { describe, expect, it } from "vitest";
import { streamSimple as streamAnthropic } from "../src/api/anthropic-messages.ts";
import { streamSimple as streamAzure } from "../src/api/azure-openai-responses.ts";
import { streamSimple as streamGoogle } from "../src/api/google-generative-ai.ts";
import { streamSimple as streamMistral } from "../src/api/mistral-conversations.ts";
import { streamSimple as streamCodex } from "../src/api/openai-codex-responses.ts";
import { streamSimple as streamOpenAICompletions } from "../src/api/openai-completions.ts";
import { streamSimple as streamOpenAIResponses } from "../src/api/openai-responses.ts";
import type { Api, AssistantMessageEventStream, Model } from "../src/types.ts";
import { normalizeContext } from "../src/utils/transcript.ts";

function model<TApi extends Api>(api: TApi): Model<TApi> {
	return {
		id: "test-model",
		name: "Test",
		api,
		provider: "test-provider",
		baseUrl: "https://example.invalid",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1_000,
		maxTokens: 100,
	};
}

function expectMissingAuthThrows(create: () => AssistantMessageEventStream): void {
	expect(create).toThrow("No API key for provider: test-provider");
}

describe("direct API authentication", () => {
	it("throws synchronously when auth is missing", () => {
		expectMissingAuthThrows(() =>
			streamAnthropic(model("anthropic-messages"), normalizeContext({ messages: [] }), {}),
		);
		expectMissingAuthThrows(() =>
			streamAzure(model("azure-openai-responses"), normalizeContext({ messages: [] }), {}),
		);
		expectMissingAuthThrows(() =>
			streamGoogle(model("google-generative-ai"), normalizeContext({ messages: [] }), {}),
		);
		expectMissingAuthThrows(() =>
			streamMistral(model("mistral-conversations"), normalizeContext({ messages: [] }), {}),
		);
		expectMissingAuthThrows(() =>
			streamCodex(model("openai-codex-responses"), normalizeContext({ messages: [] }), {}),
		);
		expectMissingAuthThrows(() =>
			streamOpenAICompletions(model("openai-completions"), normalizeContext({ messages: [] }), {}),
		);
		expectMissingAuthThrows(() =>
			streamOpenAIResponses(model("openai-responses"), normalizeContext({ messages: [] }), {}),
		);
	});
});
