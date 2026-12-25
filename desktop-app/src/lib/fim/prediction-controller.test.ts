import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	createPredictionController,
	MAX_COMPLETION_CHARS,
	sanitizeCompletion,
	type PredictionTransportRequest,
} from "../../../../packages/platform/plugins/ide/fim/prediction-controller.ts";

/** A transport whose every call stays open until the test resolves it individually. */
function deferredTransport() {
	const calls: PredictionTransportRequest[] = [];
	const resolvers: Array<(value: { text?: string } | null) => void> = [];
	return {
		calls,
		/** Resolve call `index`. Leaving one unresolved keeps that request pending. */
		resolveCall(index: number, text: string | undefined): void {
			resolvers[index]?.({ text });
		},
		transport: vi.fn(async (request: PredictionTransportRequest) => {
			calls.push(request);
			return await new Promise<{ text?: string } | null>((resolve) => resolvers.push(resolve));
		}),
	};
}

function immediateTransport(text: string | undefined) {
	const calls: PredictionTransportRequest[] = [];
	return {
		calls,
		transport: vi.fn(async (request: PredictionTransportRequest) => {
			calls.push(request);
			return { text };
		}),
	};
}

const debounceMs = 250;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("debounce", () => {
	it("reads a debounce getter each time a request is scheduled", async () => {
		const immediate = immediateTransport("ok");
		let debounce = 100;
		const controller = createPredictionController({
			transport: immediate.transport,
			debounceMs: () => debounce,
		});

		const first = controller.request("a", 1);
		await vi.advanceTimersByTimeAsync(99);
		expect(immediate.calls).toHaveLength(0);
		await vi.advanceTimersByTimeAsync(1);
		expect(await first).toBe("ok");
		expect(immediate.calls).toHaveLength(1);

		// The settings page raises the pause while the provider is already alive.
		debounce = 300;
		const second = controller.request("b", 1);
		await vi.advanceTimersByTimeAsync(100);
		expect(immediate.calls).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(200);
		expect(await second).toBe("ok");
		expect(immediate.calls).toHaveLength(2);
	});

	it("sends nothing until the debounce window passes", async () => {
		const immediate = immediateTransport("hello");
		const controller = createPredictionController({ transport: immediate.transport, debounceMs });

		const result = controller.request("const x = ", 12);
		expect(immediate.calls).toHaveLength(0);
		await vi.advanceTimersByTimeAsync(debounceMs - 1);
		expect(immediate.calls).toHaveLength(0);

		await vi.advanceTimersByTimeAsync(1);
		expect(await result).toBe("hello");
		expect(immediate.calls).toHaveLength(1);
	});

	it("collapses a typing burst into one request carrying the latest state", async () => {
		const immediate = immediateTransport("value");
		const controller = createPredictionController({ transport: immediate.transport, debounceMs });

		controller.request("const val", 9);
		await vi.advanceTimersByTimeAsync(100);
		controller.request("const value", 12); // resets the timer
		await vi.advanceTimersByTimeAsync(debounceMs);

		expect(immediate.calls).toHaveLength(1);
		expect(immediate.calls[0]!.text).toBe("const value");
	});

	it("never sends twice for one keystroke sequence that keeps moving", async () => {
		const immediate = immediateTransport("x");
		const controller = createPredictionController({ transport: immediate.transport, debounceMs });

		for (let i = 0; i < 20; i++) {
			controller.request(`const ${"a".repeat(i)}`, 5 + i);
			await vi.advanceTimersByTimeAsync(30); // each keystroke resets the window
		}
		expect(immediate.calls).toHaveLength(0);

		await vi.advanceTimersByTimeAsync(debounceMs);
		expect(immediate.calls).toHaveLength(1);
	});

	it("issues a cancel for a request it already abandoned", async () => {
		const deferred = deferredTransport();
		const cancelled: string[] = [];
		const controller = createPredictionController({
			transport: deferred.transport,
			debounceMs,
			cancel: (token): void => {
			cancelled.push(token);
		},
		});

		controller.request("one", 3);
		await vi.advanceTimersByTimeAsync(debounceMs); // first request goes out
		expect(deferred.calls).toHaveLength(1);

		controller.cancel();
		expect(cancelled).toEqual([deferred.calls[0]!.requestToken]);
	});

	it("disposes cleanly and sends nothing further", async () => {
		const immediate = immediateTransport("x");
		const controller = createPredictionController({ transport: immediate.transport, debounceMs });
		controller.request("text", 4);
		controller.cancel();
		await vi.advanceTimersByTimeAsync(debounceMs * 3);
		expect(immediate.calls).toHaveLength(0);
	});
});

describe("staleness", () => {
	it("drops the result of a request whose generation moved on", async () => {
		const deferred = deferredTransport();
		const controller = createPredictionController({ transport: deferred.transport, debounceMs });

		const first = controller.request("old text", 8);
		await vi.advanceTimersByTimeAsync(debounceMs); // first call leaves, still open
		const second = controller.request("new text", 9); // supersedes it
		await vi.advanceTimersByTimeAsync(debounceMs);

		// The stale call answers successfully; its result must never reach the editor.
		deferred.resolveCall(0, "from the first one");
		expect(await first).toBeUndefined();

		deferred.resolveCall(1, undefined);
		await second;
		expect(deferred.calls.map((call) => call.text)).toEqual(["old text", "new text"]);
	});

	it("cancels the in-flight request when a newer one starts", async () => {
		const deferred = deferredTransport();
		const cancelled: string[] = [];
		const controller = createPredictionController({
			transport: deferred.transport,
			debounceMs,
			cancel: (token): void => {
			cancelled.push(token);
		},
		});

		controller.request("one", 3);
		await vi.advanceTimersByTimeAsync(debounceMs);
		expect(deferred.calls).toHaveLength(1);

		controller.request("two", 3); // supersedes while the first is still in flight
		await vi.advanceTimersByTimeAsync(debounceMs * 2);

		expect(cancelled).toEqual([deferred.calls[0]!.requestToken]);
	});

	it("resolves undefined when the transport fails rather than throwing", async () => {
		const controller = createPredictionController({
			transport: vi.fn(async () => {
				throw new Error("server exploded");
			}),
			debounceMs,
		});

		const result = controller.request("text", 4);
		await vi.advanceTimersByTimeAsync(debounceMs);
		expect(await result).toBeUndefined();
	});

	it("tracks how many requests actually went out", async () => {
		const immediate = immediateTransport("x");
		const controller = createPredictionController({ transport: immediate.transport, debounceMs });
		controller.request("a", 1);
		await vi.advanceTimersByTimeAsync(debounceMs);
		controller.request("b", 2);
		await vi.advanceTimersByTimeAsync(debounceMs);
		expect(controller.sentCount()).toBe(2);
	});
});

describe("sanitizeCompletion", () => {
	it("returns undefined for anything that is not text", () => {
		expect(sanitizeCompletion(undefined)).toBeUndefined();
		expect(sanitizeCompletion(null)).toBeUndefined();
		expect(sanitizeCompletion({} as never)).toBeUndefined();
	});

	it("rejects whitespace-only output", () => {
		expect(sanitizeCompletion("   ")).toBeUndefined();
		expect(sanitizeCompletion("\n\n")).toBeUndefined();
		expect(sanitizeCompletion("")).toBeUndefined();
	});

	it("keeps meaningful text intact", () => {
		expect(sanitizeCompletion(" = 1;")).toBe(" = 1;");
		expect(sanitizeCompletion("if (x) {\n\treturn y;\n}")).toBe("if (x) {\n\treturn y;\n}");
	});

	it("drops trailing newlines, which would insert a blank line on accept", () => {
		expect(sanitizeCompletion(" = 1;")).toBe(" = 1;");
		expect(sanitizeCompletion(" = 1;\n")).toBe(" = 1;");
		expect(sanitizeCompletion(" = 1;\n\n\n")).toBe(" = 1;");
	});

	it("normalises CRLF so no carriage returns land in the file", () => {
		expect(sanitizeCompletion("a\r\nb")).toBe("a\nb");
		expect(sanitizeCompletion("a\r")).toBe("a");
	});

	it("caps pathological output instead of inserting it", () => {
		const long = "x".repeat(MAX_COMPLETION_CHARS + 100);
		expect(sanitizeCompletion(long)).toHaveLength(8_192);
	});

	it("drops the invented tail after a blank line", () => {
		// Real output from qwen2.5-coder with the caret at the end of a file: it finishes the
		// statement, then keeps going with example code that one Tab press would paste in.
		const raw = "n\n    return total\n\n# Example usage\nnumbers = [1, 2, 3, 4]\nprint(result)";
		expect(sanitizeCompletion(raw)).toBe("n\n    return total");
	});

	it("treats an indentation-only line as the same boundary", () => {
		expect(sanitizeCompletion("return a;\n    \nreturn b;")).toBe("return a;");
	});

	it("keeps a multi-line block that has no blank line", () => {
		const raw = "if (a) {\n  return a;\n}";
		expect(sanitizeCompletion(raw)).toBe(raw);
	});
});
