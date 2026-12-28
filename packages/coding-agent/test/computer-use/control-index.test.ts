import { describe, expect, it } from "vitest";
import { buildControlIndex, normalizeControlLabel } from "../../src/core/tools/computer-use/control-index.ts";
import type { PlannerElementInfo } from "../../src/core/tools/computer-use/planner.ts";

function el(index: number, role: string, label: string): PlannerElementInfo {
	return { index, role, label };
}

describe("normalizeControlLabel", () => {
	it("lowercases, trims, collapses whitespace and strips a leading article", () => {
		expect(normalizeControlLabel("  The Search Button ")).toBe("search button");
		expect(normalizeControlLabel("OK")).toBe("ok");
		expect(normalizeControlLabel("Save\u00a0changes")).toBe("save changes");
	});

	it("strips trailing punctuation", () => {
		expect(normalizeControlLabel("Submit!")).toBe("submit");
		expect(normalizeControlLabel("Cancel.")).toBe("cancel");
	});
});

describe("buildControlIndex lookup", () => {
	it("finds a unique exact label", () => {
		const index = buildControlIndex([el(1, "button", "Search"), el(2, "button", "Cancel")]);
		const result = index.lookup("Search");
		expect(result.kind).toBe("found");
		if (result.kind === "found") expect(result.entry.index).toBe(1);
	});

	it("is case-insensitive and ignores a leading article", () => {
		const index = buildControlIndex([el(1, "button", "Search")]);
		expect(index.lookup("the search").kind).toBe("found");
		expect(index.lookup("SEARCH").kind).toBe("found");
	});

	it("matches label + role", () => {
		const index = buildControlIndex([el(1, "button", "Search")]);
		expect(index.lookup("search button").kind).toBe("found");
	});

	it("returns none for an unmatched or empty label", () => {
		const index = buildControlIndex([el(1, "button", "Search")]);
		expect(index.lookup("Download").kind).toBe("none");
		expect(index.lookup("").kind).toBe("none");
	});

	it("skips unlabeled controls", () => {
		const index = buildControlIndex([el(1, "button", ""), el(2, "button", "OK")]);
		expect(index.entries).toHaveLength(1);
		expect(index.lookup("OK").kind).toBe("found");
	});

	it("reports ambiguity when two controls share a label", () => {
		const index = buildControlIndex([el(1, "button", "Next"), el(2, "button", "Next")]);
		const result = index.lookup("Next");
		expect(result.kind).toBe("ambiguous");
		if (result.kind === "ambiguous") expect(result.count).toBe(2);
	});

	it("prefers the single non-listitem when a list item shares the name", () => {
		const index = buildControlIndex([el(1, "listitem", "Inbox"), el(2, "button", "Inbox")]);
		const result = index.lookup("Inbox");
		expect(result.kind).toBe("found");
		if (result.kind === "found") expect(result.entry.index).toBe(2);
	});

	it("stays ambiguous when two list items share a name", () => {
		const index = buildControlIndex([el(1, "listitem", "Inbox"), el(2, "listitem", "Inbox")]);
		expect(index.lookup("Inbox").kind).toBe("ambiguous");
	});

	it("exposes the indexed entries", () => {
		const index = buildControlIndex([el(1, "button", "Search"), el(2, "textfield", "")]);
		expect(index.entries).toHaveLength(1);
		expect(index.entries[0]?.normalized).toBe("search");
	});
});
