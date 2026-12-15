import { describe, expect, it } from "vitest";
import {
	buildAssistantTimeline,
	reasoningDurationMs,
	reasoningLabel,
	reasoningText,
	shouldRenderReasoning,
	type ReasoningPart,
} from "./reasoning";

const complete = (startedAt: number, completedAt: number, thinking = "working"): ReasoningPart => ({
	type: "thinking",
	thinking,
	startedAt,
	completedAt,
});

describe("reasoningLabel", () => {
	it("counts up while the block is live, so a long pass reads as work in progress", () => {
		expect(reasoningLabel(complete(0, 12_000), true)).toBe("Thinking for 12s");
		expect(reasoningLabel({ type: "thinking", thinking: "…" }, true)).toBe("Thinking");
	});

	it("reports the measured duration once complete, in seconds then minutes", () => {
		expect(reasoningLabel(complete(0, 12_000), false)).toBe("Thought for 12s");
		expect(reasoningLabel(complete(5_000, 65_000), false)).toBe("Thought for 1m");
		expect(reasoningLabel(complete(0, 68_400), false)).toBe("Thought for 1m 8s");
		expect(reasoningLabel(complete(5_000, 68_000), false)).toBe("Thought for 1m 3s");
	});

	it("says Thought briefly below half a second, then reports whole seconds", () => {
		expect(reasoningLabel(complete(1_000, 1_000), false)).toBe("Thought briefly");
		expect(reasoningLabel(complete(1_000, 1_400), false)).toBe("Thought briefly");
		expect(reasoningLabel(complete(1_000, 1_499), false)).toBe("Thought briefly");
		expect(reasoningLabel(complete(1_000, 1_500), false)).toBe("Thought for 1s");
		expect(reasoningLabel(complete(1_000, 1_999), false)).toBe("Thought for 1s");
		expect(reasoningLabel(complete(1_000, 2_000), false)).toBe("Thought for 1s");
	});

	it("says plain Thought when timing is absent (older sessions, aborted streams)", () => {
		expect(reasoningLabel({ type: "thinking", thinking: "old" }, false)).toBe("Thought");
		expect(reasoningLabel({ type: "thinking", thinking: "half", startedAt: 10 }, false)).toBe("Thought");
		expect(reasoningLabel({ type: "thinking", thinking: "half", completedAt: 20 }, false)).toBe("Thought");
	});

	it("names the provider, never a duration, for a redacted block", () => {
		expect(reasoningLabel({ type: "thinking", thinking: "", redacted: true }, false)).toBe(
			"Reasoning hidden by provider",
		);
		expect(reasoningLabel({ type: "thinking", thinking: "", redacted: true, startedAt: 0, completedAt: 9_000 }, false)).toBe(
			"Reasoning hidden by provider",
		);
	});

	it("ignores a negative or non-finite measurement", () => {
		expect(reasoningDurationMs(complete(5_000, 1_000))).toBeUndefined();
		expect(reasoningLabel(complete(5_000, 1_000), false)).toBe("Thought");
	});
});

describe("empty reasoning rule", () => {
	it("drops empty and whitespace-only blocks", () => {
		expect(shouldRenderReasoning({ type: "thinking", thinking: "" })).toBe(false);
		expect(shouldRenderReasoning({ type: "thinking", thinking: " \n\t " })).toBe(false);
		expect(reasoningText({ type: "thinking", thinking: "" })).toBe("");
	});

	it("keeps a block with any real text", () => {
		expect(shouldRenderReasoning({ type: "thinking", thinking: "hmm" })).toBe(true);
	});

	it("keeps one quiet row for a redacted block and never exposes its placeholder as a body", () => {
		const redacted: ReasoningPart = {
			type: "thinking",
			thinking: "[Reasoning redacted]",
			redacted: true,
		};
		expect(shouldRenderReasoning(redacted)).toBe(true);
		expect(reasoningText(redacted)).toBe("");
	});
});

describe("buildAssistantTimeline", () => {
	const thinking = (thinking: string, startedAt = 0, completedAt = 1_000): ReasoningPart => ({
		type: "thinking",
		thinking,
		startedAt,
		completedAt,
	});
	const tool = { type: "toolCall" as const, id: "call-1", name: "read", arguments: { path: "a" } };

	it("interleaves reasoning, prose and tool rows in source order", () => {
		const items = buildAssistantTimeline(
			[
				thinking("first"),
				{ type: "text", text: "A sentence." },
				tool,
				thinking("second", 2_000, 5_000),
			],
			{ showReasoning: true },
		);
		expect(items.map((item) => item.kind)).toEqual(["reasoning", "text", "tool", "reasoning"]);
		expect(items[0]).toMatchObject({ kind: "reasoning", part: { thinking: "first" } });
		expect(items[1]).toMatchObject({ kind: "text", text: "A sentence." });
		expect(items[3]).toMatchObject({ kind: "reasoning", part: { thinking: "second" } });
	});

	it("merges consecutive text parts into one prose row", () => {
		const items = buildAssistantTimeline(
			[
				{ type: "text", text: "Hello " },
				{ type: "text", text: "world" },
				thinking("why"),
			],
			{ showReasoning: true },
		);
		expect(items.map((item) => item.kind)).toEqual(["text", "reasoning"]);
		expect(items[0]).toMatchObject({ kind: "text", text: "Hello world" });
	});

	it("drops empty reasoning rows but keeps the prose around them", () => {
		const items = buildAssistantTimeline(
			[
				thinking(""),
				{ type: "text", text: "before" },
				thinking("   "),
				{ type: "text", text: "after" },
			],
			{ showReasoning: true },
		);
		expect(items.map((item) => item.kind)).toEqual(["text", "text"]);
	});

	it("renders no reasoning at all when asked to hide it", () => {
		const items = buildAssistantTimeline([thinking("secret"), { type: "text", text: "answer" }], {
			showReasoning: false,
		});
		expect(items.map((item) => item.kind)).toEqual(["text"]);
	});

	it("keeps a stable key per block so a toggle survives streaming updates", () => {
		const before = buildAssistantTimeline([thinking("a"), { type: "text", text: "x" }], {
			showReasoning: true,
		});
		const after = buildAssistantTimeline([thinking("a and more"), { type: "text", text: "x y" }], {
			showReasoning: true,
		});
		expect(after.map((item) => item.key)).toEqual(before.map((item) => item.key));
	});
});
