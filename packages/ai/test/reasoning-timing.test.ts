import { describe, expect, it } from "vitest";
import type { AssistantMessage, ThinkingContent, UserMessage } from "../src/types.ts";
import {
	type AssistantMessageFrame,
	AssistantMessageFrameEncoder,
	reduceAssistantMessageFrames,
} from "../src/utils/assistant-message-frame.ts";
import { markThinkingCompleted, markThinkingStarted } from "../src/utils/reasoning-timing.ts";

function assistantWithThinking(thinking: ThinkingContent): AssistantMessage {
	return {
		role: "assistant",
		content: [thinking, { type: "text", text: "answer" }],
		api: "anthropic-messages",
		provider: "anthropic",
		model: "claude-test",
		usage: {
			input: 1,
			output: 1,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 2,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: 1_700_000_000_000,
	};
}

describe("thinking timing capture", () => {
	it("marks a block once and never overwrites a replayed measurement", () => {
		const block: ThinkingContent = { type: "thinking", thinking: "why" };
		markThinkingStarted(block, 1_000);
		markThinkingCompleted(block, 3_500);
		expect(block.startedAt).toBe(1_000);
		expect(block.completedAt).toBe(3_500);

		// Replay paths (provider signature round-trip, session reload) hand the
		// same block back to us; the original numbers must survive.
		markThinkingStarted(block, 9_000);
		markThinkingCompleted(block, 9_500);
		expect(block.startedAt).toBe(1_000);
		expect(block.completedAt).toBe(3_500);
	});

	it("survives a JSON round-trip, as the session JSONL and RPC snapshots write it", () => {
		const message: UserMessage = { role: "user", content: "hello", timestamp: 1_700_000_000_000 };
		const reply = assistantWithThinking({
			type: "thinking",
			thinking: "step by step",
			thinkingSignature: "sig",
			startedAt: 1_700_000_001_000,
			completedAt: 1_700_000_013_500,
		});
		const restored = JSON.parse(JSON.stringify([message, reply])) as [UserMessage, AssistantMessage];
		expect(restored).toEqual([message, reply]);

		const block = restored[1].content[0];
		if (block.type !== "thinking") throw new Error("expected a thinking block");
		expect(block.startedAt).toBe(1_700_000_001_000);
		expect(block.completedAt).toBe(1_700_000_013_500);
	});

	it("survives the frame stream that resumes an interrupted message", () => {
		const encoder = new AssistantMessageFrameEncoder();
		const partial: AssistantMessage = {
			role: "assistant",
			content: [{ type: "thinking", thinking: "", startedAt: 1_000 }],
			api: "anthropic-messages",
			provider: "anthropic",
			model: "claude-test",
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "pending",
			timestamp: 1,
		};
		const start = encoder.encode({ type: "start", partial });
		if (!start) throw new Error("expected a start frame");
		const thinkingStart = encoder.encode({ type: "thinking_start", contentIndex: 0, partial });
		if (!thinkingStart) throw new Error("expected a thinking_start frame");
		partial.content[0] = { type: "thinking", thinking: "why", startedAt: 1_000, completedAt: 4_200 };
		const thinkingEnd = encoder.encode({
			type: "thinking_end",
			contentIndex: 0,
			content: "why",
			partial,
		});
		if (!thinkingEnd) throw new Error("expected a thinking_end frame");

		const restored = reduceAssistantMessageFrames([start, thinkingStart, thinkingEnd]);
		const block = restored?.content[0];
		if (!block || block.type !== "thinking") throw new Error("expected a thinking block");
		expect(block.startedAt).toBe(1_000);
		expect(block.completedAt).toBe(4_200);
	});

	it("keeps a redacted block's payload and timestamps intact", () => {
		const redacted = assistantWithThinking({
			type: "thinking",
			thinking: "[Reasoning redacted]",
			thinkingSignature: "opaque-encrypted-payload",
			redacted: true,
			startedAt: 10,
			completedAt: 20,
		});
		const restored = JSON.parse(JSON.stringify(redacted)) as AssistantMessage;
		const block = restored.content[0];
		if (block.type !== "thinking") throw new Error("expected a thinking block");
		expect(block.thinking).toBe("[Reasoning redacted]");
		expect(block.thinkingSignature).toBe("opaque-encrypted-payload");
		expect(block.redacted).toBe(true);
		expect(block.startedAt).toBe(10);
		expect(block.completedAt).toBe(20);
	});

	it("does not invent timing when only one end was observed", () => {
		const frames: AssistantMessageFrame[] = [];
		const encoder = new AssistantMessageFrameEncoder();
		const partial: AssistantMessage = {
			role: "assistant",
			content: [{ type: "thinking", thinking: "", startedAt: 5 }],
			api: "anthropic-messages",
			provider: "anthropic",
			model: "claude-test",
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "pending",
			timestamp: 1,
		};
		const start = encoder.encode({ type: "start", partial });
		if (start) frames.push(start);
		const thinkingStart = encoder.encode({ type: "thinking_start", contentIndex: 0, partial });
		if (thinkingStart) frames.push(thinkingStart);

		const restored = reduceAssistantMessageFrames(frames);
		const block = restored?.content[0];
		if (!block || block.type !== "thinking") throw new Error("expected a thinking block");
		expect(block.startedAt).toBe(5);
		expect(block.completedAt).toBeUndefined();
	});
});
