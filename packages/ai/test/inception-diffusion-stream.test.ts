import { describe, expect, it } from "vitest";
import { stream as streamOpenAICompletions } from "../src/api/openai-completions.ts";
import type { Model, TextContent, TranscriptContext } from "../src/types.ts";
import { normalizeContext } from "../src/utils/transcript.ts";

// Inception's diffusion models stream intermediate denoising steps: every
// chunk carries the full text so far, so the provider must emit a rewrite
// instead of appending. These tests feed a canned SSE body and assert both the
// request payload and the assembled message.

const FINAL_TEXT = "The answer is four.";

const model: Model<"openai-completions"> = {
	id: "mercury-2",
	name: "Mercury 2",
	api: "openai-completions",
	provider: "inception",
	baseUrl: "https://api.inceptionlabs.ai/v1",
	reasoning: false,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 128_000,
	maxTokens: 50_000,
	compat: { supportsDiffusion: true },
};

const context: TranscriptContext = normalizeContext({
	messages: [{ role: "user", content: "What is two plus two?", timestamp: 0 }],
});

const chatChunk = (content: string | null, finishReason: string | null = null) =>
	`data: ${JSON.stringify({
		id: "chatcmpl-diffusion",
		object: "chat.completion.chunk",
		created: 1,
		model: "mercury-2",
		choices: [{ index: 0, delta: content === null ? {} : { content }, finish_reason: finishReason }],
	})}\n\n`;

function diffusionEvents(): string[] {
	return [
		chatChunk("The"),
		chatChunk("The answer"),
		chatChunk("The answer is"),
		chatChunk("The answer is 4"),
		// Denoising step that rewrites earlier words instead of appending.
		chatChunk("The answer is four"),
		chatChunk(FINAL_TEXT, "stop"),
		"data: [DONE]\n\n",
	];
}

/** A fetch that records the request body and replays the canned SSE body. */
function sseFetch(record: { body?: Record<string, unknown> }): typeof fetch {
	return async (_input, init) => {
		if (typeof init?.body === "string") record.body = JSON.parse(init.body) as Record<string, unknown>;
		const encoder = new TextEncoder();
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(encoder.encode(diffusionEvents().join("")));
				controller.close();
			},
		});
		return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
	};
}

async function streamOnce(modelForRun: Model<"openai-completions">, diffusion: boolean) {
	const request: { body?: Record<string, unknown> } = {};
	const events: { delta: string; replace: boolean; text: string }[] = [];
	const stream = streamOpenAICompletions(modelForRun, context, {
		apiKey: "test-key",
		diffusion,
		fetch: sseFetch(request),
	});
	for await (const event of stream) {
		if (event.type !== "text_delta") continue;
		const block = event.partial.content[event.contentIndex] as TextContent;
		events.push({ delta: event.delta, replace: event.replace === true, text: block.text });
	}
	return { request, events, message: await stream.result() };
}

describe("Inception diffusion streaming", () => {
	it("requests diffusing: true without changing any other payload field", async () => {
		const off = await streamOnce(model, false);
		const on = await streamOnce(model, true);

		expect(off.request.body?.diffusing).toBeUndefined();
		expect(on.request.body?.diffusing).toBe(true);

		const withoutFlag = { ...on.request.body };
		delete withoutFlag.diffusing;
		expect(withoutFlag).toEqual(off.request.body);
	});

	it("ignores diffusion for a model without the capability", async () => {
		const plain = await streamOnce({ ...model, compat: {} }, true);
		expect(plain.request.body?.diffusing).toBeUndefined();
	});

	it("turns cumulative chunks into appends and rewrites", async () => {
		const { events, message } = await streamOnce(model, true);

		expect(events).toEqual([
			{ delta: "The", replace: false, text: "The" },
			{ delta: " answer", replace: false, text: "The answer" },
			{ delta: " is", replace: false, text: "The answer is" },
			{ delta: " 4", replace: false, text: "The answer is 4" },
			{ delta: "", replace: true, text: "The answer is four" },
			{ delta: ".", replace: false, text: FINAL_TEXT },
		]);

		// A consumer that honours `replace` rebuilds the final text exactly once.
		let assembled = "";
		for (const event of events) assembled = event.replace ? event.text : assembled + event.delta;
		expect(assembled).toBe(FINAL_TEXT);
		expect(assembled.split(FINAL_TEXT)).toHaveLength(2);

		// An append-only consumer (deltas only) never duplicates text.
		const appended = events.map((event) => event.delta).join("");
		expect(appended).toBe("The answer is 4.");

		expect(message.content).toEqual([{ type: "text", text: FINAL_TEXT }]);
	});
});
