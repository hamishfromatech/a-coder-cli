import { describe, expect, it } from "vitest";
import { createCompletionCache } from "../../../../packages/platform/plugins/ide/fim/completion-cache.ts";
import { createPredictionController } from "../../../../packages/platform/plugins/ide/fim/prediction-controller.ts";

const base = {
	model: "ollama/qwen2.5-coder:0.5b",
	maxTokens: 64,
	language: "python",
	prefix: "def add(a, b):\n\treturn ",
	suffix: "\n\nprint(add(1, 2))",
};

describe("completion cache", () => {
	it("serves an identical request", () => {
		const cache = createCompletionCache();
		cache.set(base, "a + b");
		expect(cache.get(base)).toBe("a + b");
		expect(cache.stats().hits).toBe(1);
		expect(cache.stats().misses).toBe(0);
	});

	it("misses when the text above the caret changes, even on the same line", () => {
		// The IDE keyed on line number and never noticed this: an import inserted at the top
		// shifts every line, and the entry that was "line 3" now describes different code.
		const cache = createCompletionCache();
		cache.set(base, "a + b");
		expect(cache.get({ ...base, prefix: "import math\n\n\ndef add(a, b):\n\treturn " })).toBeUndefined();
	});

	it("misses when the prefix changes without changing length", () => {
		// Length and samples alone would pass this; the hash is what catches a same-size edit
		// like renaming a variable, which changes the answer but not the shape of the document.
		const cache = createCompletionCache();
		cache.set(base, "a + b");
		expect(cache.get({ ...base, prefix: "def mul(a, b):\n\treturn " })).toBeUndefined();
	});

	it("misses when the text below the caret changes", () => {
		const cache = createCompletionCache();
		cache.set(base, "a + b");
		expect(cache.get({ ...base, suffix: "\n\nprint(add(3, 4))" })).toBeUndefined();
	});

	it("misses for a different model or budget", () => {
		const cache = createCompletionCache();
		cache.set(base, "a + b");
		expect(cache.get({ ...base, model: "ollama/qwen2.5-coder:7b" })).toBeUndefined();
		expect(cache.get({ ...base, maxTokens: 128 })).toBeUndefined();
	});

	it("misses for a different language at the same text", () => {
		// Same characters, different grammar: a Python answer is not a TypeScript answer.
		const cache = createCompletionCache();
		cache.set(base, "a + b");
		expect(cache.get({ ...base, language: "typescript" })).toBeUndefined();
	});

	it("evicts the least recently used entry", () => {
		const cache = createCompletionCache(2);
		const other = { ...base, prefix: "x = " };
		const third = { ...base, prefix: "y = " };
		cache.set(base, "a + b");
		cache.set(other, "1");
		// Touch the first so the second becomes the oldest.
		expect(cache.get(base)).toBe("a + b");
		cache.set(third, "2");
		expect(cache.get(other)).toBeUndefined();
		expect(cache.get(base)).toBe("a + b");
		expect(cache.stats().evicted).toBe(1);
	});

	it("refuses to store an empty completion", () => {
		const cache = createCompletionCache();
		cache.set(base, "   ");
		expect(cache.get(base)).toBeUndefined();
	});
});

describe("prediction controller with a cache", () => {
	it("answers a repeated request without a second round trip", async () => {
		const cache = createCompletionCache();
		let sent = 0;
		const controller = createPredictionController({
			debounceMs: 0,
			cache,
			cacheScope: () => ({ model: "m", maxTokens: 64 }),
			transport: async () => {
				sent += 1;
				return { text: "a + b" };
			},
		});

		const text = "def add(a, b):\n\treturn ";
		expect(await controller.request(text, text.length, "python")).toBe("a + b");
		expect(await controller.request(text, text.length, "python")).toBe("a + b");
		expect(sent).toBe(1);
		// `sentCount` stays a count of RPCs, not of intents: a cache hit is not a request.
		expect(controller.sentCount()).toBe(1);
	});

	it("does not cache when the engine has not reported a model yet", async () => {
		const cache = createCompletionCache();
		let sent = 0;
		const controller = createPredictionController({
			debounceMs: 0,
			cache,
			cacheScope: () => undefined,
			transport: async () => {
				sent += 1;
				return { text: "a + b" };
			},
		});

		const text = "def add(a, b):\n\treturn ";
		await controller.request(text, text.length, "python");
		await controller.request(text, text.length, "python");
		expect(sent).toBe(2);
	});

	it("caches the sanitised text, so a hit inserts the same bytes as the original answer", async () => {
		const cache = createCompletionCache();
		const controller = createPredictionController({
			debounceMs: 0,
			cache,
			cacheScope: () => ({ model: "m", maxTokens: 64 }),
			// The live model's failure mode: it finishes the statement, then invents example
			// scaffolding after a blank line.
			transport: async () => ({ text: "a + b\n\n# Example usage\nprint(add(1, 2))" }),
		});

		const text = "def add(a, b):\n\treturn ";
		const first = await controller.request(text, text.length, "python");
		const second = await controller.request(text, text.length, "python");
		expect(first).toBe("a + b");
		expect(second).toBe(first);
	});
});
