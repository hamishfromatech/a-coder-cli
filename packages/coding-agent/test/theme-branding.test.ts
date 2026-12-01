import { describe, expect, it } from "vitest";
import {
	DEFAULT_THEME_BRANDING,
	DEFAULT_THEME_SPINNER,
	DEFAULT_TOOL_GLYPH,
	getThemeByName,
	initTheme,
} from "../src/modes/interactive/theme/theme.ts";

initTheme("dark", false);

describe("theme branding, spinner and tool glyphs", () => {
	it("loads the optional blocks from a theme JSON", () => {
		const themed = getThemeByName("a-tech");
		expect(themed?.branding.agentName).toBe("A-Coder");
		expect(themed?.branding.promptSymbol).toBe("❯");
		expect(themed?.branding.toolPrefix).toBe("┊");
		expect(themed?.spinner.verbs).toContain("Calibrating");
		expect(themed?.spinner.thinkingFrames.length).toBeGreaterThan(1);
		expect(themed?.getToolGlyph("read")).toBe("▤");
		expect(themed?.getToolGlyph("not-a-tool")).toBe(DEFAULT_TOOL_GLYPH);
	});

	it("keeps every existing theme working without the new blocks", () => {
		const plain = getThemeByName("nord");
		expect(plain?.branding).toEqual(DEFAULT_THEME_BRANDING);
		expect(plain?.spinner.thinkingFrames).toEqual(DEFAULT_THEME_SPINNER.thinkingFrames);
		// Absent verbs keep falling back to LOADING_VERBS at the call site.
		expect(plain?.spinner.verbs).toBeUndefined();
		expect(plain?.toolGlyphs).toEqual({});
	});

	it("lets a theme omit verbs while still overriding frames", () => {
		const dark = getThemeByName("dark");
		expect(dark?.spinner.verbs).toBeUndefined();
		expect(dark?.spinner.thinkingFrames.length).toBeGreaterThan(1);
	});
});
