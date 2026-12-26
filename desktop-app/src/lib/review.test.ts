import { describe, expect, it } from "vitest";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import {
	addedFileDiff,
	collectLastTurnChanges,
	lineAnchor,
	parseBranchDiff,
	parseDisplayDiff,
	parseUnifiedDiff,
} from "../../../packages/platform/plugins/review/review.ts";

describe("parseUnifiedDiff", () => {
	it("numbers added, removed and context lines", () => {
		const raw = [
			"diff --git a/a.ts b/a.ts",
			"index 111..222 100644",
			"--- a/a.ts",
			"+++ b/a.ts",
			"@@ -8,3 +8,4 @@ export const x",
			" line eight",
			"-old nine",
			"+new nine",
			"+new ten",
			" line eleven",
		].join("\n");
		const parsed = parseUnifiedDiff(raw);
		expect(parsed.added).toBe(2);
		expect(parsed.removed).toBe(1);
		expect(parsed.lines[0]).toEqual({ kind: "hunk", text: "@@ -8,3 +8,4 @@ export const x" });
		expect(parsed.lines[1]).toMatchObject({ kind: "ctx", text: "line eight", oldNo: 8, newNo: 8 });
		expect(parsed.lines[2]).toMatchObject({ kind: "del", text: "old nine", oldNo: 9 });
		expect(parsed.lines[3]).toMatchObject({ kind: "add", text: "new nine", newNo: 9 });
		expect(parsed.lines[4]).toMatchObject({ kind: "add", text: "new ten", newNo: 10 });
		expect(parsed.lines[5]).toMatchObject({ kind: "ctx", text: "line eleven", oldNo: 10, newNo: 11 });
	});

	it("keeps line numbers after a deletion", () => {
		const raw = ["@@ -1,2 +1,3 @@", " a", "-b", "+b2", "+c", " d"].join("\n");
		const parsed = parseUnifiedDiff(raw);
		expect(parsed.lines.map((line) => line.kind)).toEqual(["hunk", "ctx", "del", "add", "add", "ctx"]);
		expect(lineAnchor(parsed.lines[2]!)).toBe(2);
		expect(lineAnchor(parsed.lines[3]!)).toBe(2);
		expect(lineAnchor(parsed.lines[4]!)).toBe(3);
	});
});

describe("parseDisplayDiff", () => {
	it("reads the edit tool's padded line-number rows", () => {
		const raw = [
			"  9 export const tabs = create(() => ({",
			"-10   tabs: [],",
			"+10   tabs: loadTabs(),",
			"+11   persist: () => saveTabs(),",
		].join("\n");
		const parsed = parseDisplayDiff(raw);
		expect(parsed.added).toBe(2);
		expect(parsed.removed).toBe(1);
		expect(parsed.lines[0]).toMatchObject({ kind: "ctx", text: "export const tabs = create(() => ({", newNo: 9 });
		expect(parsed.lines[1]).toMatchObject({ kind: "del", text: "  tabs: [],", oldNo: 10 });
		expect(parsed.lines[2]).toMatchObject({ kind: "add", text: "  tabs: loadTabs(),", newNo: 10 });
	});
});

describe("addedFileDiff", () => {
	it("numbers a new file from line 1", () => {
		const parsed = addedFileDiff("one\ntwo\n");
		expect(parsed.added).toBe(2);
		expect(parsed.lines.map((line) => [line.newNo, line.text])).toEqual([
			[1, "one"],
			[2, "two"],
		]);
	});
});

describe("collectLastTurnChanges", () => {
	it("merges edits in the latest turn and ignores earlier turns", () => {
		const messages = [
			{ role: "user", content: "old" },
			{
				role: "assistant",
				content: [{ type: "toolCall", id: "old-call", name: "edit", arguments: { path: "old.ts" } }],
			},
			{
				role: "toolResult",
				toolCallId: "old-call",
				isError: false,
				details: { diff: "+1 added" },
				content: [],
			},
			{ role: "user", content: "new" },
			{
				role: "assistant",
				content: [
					{ type: "toolCall", id: "call-1", name: "edit", arguments: { file_path: "src/a.ts" } },
					{ type: "toolCall", id: "call-2", name: "write", arguments: { path: "src/new.ts", content: "x\ny" } },
					{ type: "toolCall", id: "call-3", name: "edit", arguments: { path: "src/a.ts" } },
				],
			},
			{
				role: "toolResult",
				toolCallId: "call-1",
				isError: false,
				details: { diff: "  1 one\n+2 two" },
				content: [],
			},
			{ role: "toolResult", toolCallId: "call-2", isError: false, details: undefined, content: [] },
			{
				role: "toolResult",
				toolCallId: "call-3",
				isError: false,
				details: { diff: "-2 two\n+2 three" },
				content: [],
			},
		] as unknown as AgentMessage[];
		const files = collectLastTurnChanges(messages);
		expect(files.map((file) => file.path)).toEqual(["src/a.ts", "src/new.ts"]);
		expect(files[0]).toMatchObject({ added: 2, removed: 1 });
		expect(files[0]!.lines.map((line) => line.text)).toEqual(["one", "two", "two", "three"]);
		expect(files[1]).toMatchObject({ added: 2, removed: 0 });
	});
});

describe("parseBranchDiff", () => {
	it("splits a multi-file diff into per-file entries with stats", () => {
		const raw = [
			"diff --git a/src/a.ts b/src/a.ts",
			"index 111..222 100644",
			"--- a/src/a.ts",
			"+++ b/src/a.ts",
			"@@ -1,2 +1,3 @@",
			" one",
			"-two",
			"+two-b",
			"+three",
			"diff --git a/src/removed.ts b/src/removed.ts",
			"deleted file mode 100644",
			"index 333..000",
			"--- a/src/removed.ts",
			"+++ /dev/null",
			"@@ -1 +0,0 @@",
			"-gone",
			"diff --git a/img.png b/img.png",
			"index 444..555 100644",
			"Binary files a/img.png and b/img.png differ",
		].join("\n");
		const files = parseBranchDiff(raw);
		expect(files.map((file) => file.path)).toEqual(["src/a.ts", "src/removed.ts"]);
		expect(files[0]).toMatchObject({ added: 2, removed: 1, status: "modified", source: "git" });
		expect(files[1]).toMatchObject({ added: 0, removed: 1, status: "deleted" });
		expect(files[1]!.lines[0]).toMatchObject({ kind: "hunk" });
	});
});
