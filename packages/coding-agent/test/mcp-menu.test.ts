import { describe, expect, it } from "vitest";
import { splitArgs } from "../src/modes/interactive/components/mcp-menu.ts";

describe("splitArgs", () => {
	it("splits a plain command line", () => {
		expect(splitArgs("npx -y @modelcontextprotocol/server-filesystem .")).toEqual([
			"npx",
			"-y",
			"@modelcontextprotocol/server-filesystem",
			".",
		]);
	});

	it("keeps quoted arguments together", () => {
		expect(splitArgs(`npx -y server --root "My Projects" 'two words'`)).toEqual([
			"npx",
			"-y",
			"server",
			"--root",
			"My Projects",
			"two words",
		]);
	});

	it("honours backslash escapes", () => {
		expect(splitArgs('cmd a\\ b \\"quoted\\"')).toEqual(["cmd", "a b", '"quoted"']);
	});

	it("ignores extra whitespace and empty input", () => {
		expect(splitArgs("   ")).toEqual([]);
		expect(splitArgs("one   two\tthree")).toEqual(["one", "two", "three"]);
	});
});
