import { describe, expect, it } from "vitest";
import { canRequestCompletions, MIN_PREFIX_CHARS, supportsInlineCompletions } from "../../../../packages/platform/plugins/ide/fim/language-gating.ts";

describe("supportsInlineCompletions", () => {
	it("accepts programming languages", () => {
		for (const language of ["typescript", "javascript", "python", "rust", "go", "shell"]) {
			expect(supportsInlineCompletions(language)).toBe(true);
		}
	});

	it("rejects data formats and prose", () => {
		for (const language of ["json", "jsonc", "yaml", "toml", "markdown", "html", "xml", "css", "plaintext"]) {
			expect(supportsInlineCompletions(language)).toBe(false);
		}
	});

	it("rejects a missing language id", () => {
		expect(supportsInlineCompletions(undefined)).toBe(false);
	});
});

describe("canRequestCompletions", () => {
	it("refuses outside an allowed language even with plenty of text", () => {
		expect(canRequestCompletions("json", true, `  "name": "a`)).toBe(false);
	});

	it("allows a code language once there is something to continue", () => {
		expect(canRequestCompletions("typescript", true, "  const val")).toBe(true);
	});

	it("refuses when characters are selected", () => {
		expect(canRequestCompletions("typescript", false, "  const value = 1")).toBe(false);
	});

	it(`needs at least ${MIN_PREFIX_CHARS} non-space characters on the line`, () => {
		expect(canRequestCompletions("typescript", true, "")).toBe(false);
		expect(canRequestCompletions("typescript", true, "a")).toBe(false);
		expect(canRequestCompletions("typescript", true, "ab")).toBe(false);
		expect(canRequestCompletions("typescript", true, "abc")).toBe(true);
	});

	it("ignores leading whitespace when measuring the prefix", () => {
		expect(canRequestCompletions("typescript", true, "\t\t")).toBe(false);
		expect(canRequestCompletions("typescript", true, "\t\tif (x")).toBe(true);
	});
});
