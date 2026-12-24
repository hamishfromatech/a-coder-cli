import { describe, expect, it } from "vitest";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import type { AssistantTimelineItem } from "../lib/reasoning";
import { groupTimeline, summarizeToolGroup } from "../lib/work-log-groups";

type ToolItem = Extract<AssistantTimelineItem, { kind: "tool" }>;

function toolItem(key: string, name: string, args: Record<string, unknown>, id = key): ToolItem {
	return {
		kind: "tool",
		key,
		toolCall: { type: "toolCall", id, name, arguments: args },
	};
}

function toolResult(id: string, details?: unknown, isError = false): ToolResultMessage {
	return { role: "toolResult", toolCallId: id, details, isError, content: [] } as unknown as ToolResultMessage;
}

describe("groupTimeline", () => {
	it("merges consecutive calls of the same category and keeps reasoning between", () => {
		const items: AssistantTimelineItem[] = [
			toolItem("1", "read", { path: "a.ts" }),
			toolItem("2", "read", { path: "b.ts" }),
			{ kind: "reasoning", key: "r", part: { type: "reasoning", thinking: "hmm" } as never },
			toolItem("3", "edit", { path: "a.ts" }),
			toolItem("4", "edit", { path: "b.ts" }),
			toolItem("5", "bash", { command: "npm run check" }),
			toolItem("6", "bash", { command: "npm test" }),
		];
		const rows = groupTimeline(items);
		expect(rows.map((row) => row.kind)).toEqual(["toolGroup", "reasoning", "toolGroup", "toolGroup"]);
		expect(rows[0]!.kind === "toolGroup" && rows[0]!.items.length).toBe(2);
		expect(rows[3]!.kind === "toolGroup" && rows[3]!.items.length).toBe(2);
	});
});

describe("summarizeToolGroup", () => {
	it("counts edited files and diff stats across calls", () => {
		const items = [
			toolItem("1", "edit", { path: "src/a.ts" }),
			toolItem("2", "write", { path: "src/new.ts", content: "one\ntwo\n" }),
		];
		const results = new Map<string, ToolResultMessage>([
			["1", toolResult("1", { diff: "  1 one\n-2 two\n+2 three\n+3 four" })],
		]);
		const summary = summarizeToolGroup(items, results);
		expect(summary).toMatchObject({ verb: "Edited", detail: "2 files", added: 4, removed: 1 });
	});

	it("summarizes reads, searches and commands", () => {
		const reads = summarizeToolGroup(
			[toolItem("1", "read", { path: "src/a.ts" }), toolItem("2", "read", { path: "src/b.ts" })],
			new Map(),
		);
		expect(reads).toMatchObject({ verb: "Read", detail: "2 files" });

		const search = summarizeToolGroup([toolItem("1", "grep", { pattern: "openTabs" })], new Map());
		expect(search).toMatchObject({ verb: "Searched", detail: '"openTabs"' });

		const ran = summarizeToolGroup(
			[toolItem("1", "bash", { command: "vitest" }), toolItem("2", "bash", { command: "npm run check" })],
			new Map([["1", toolResult("1")]]),
		);
		expect(ran).toMatchObject({ verb: "Ran", detail: "2 commands", note: "passed", noteTone: "ok" });

		const failed = summarizeToolGroup(
			[toolItem("1", "bash", { command: "vitest" })],
			new Map([["1", toolResult("1", undefined, true)]]),
		);
		expect(failed).toMatchObject({ note: "1 failed", noteTone: "error" });
	});
});
