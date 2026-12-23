import { describe, expect, it } from "vitest";
import { deriveSessionAllowRule, rulesMatch } from "../src/core/permission-policy.ts";

describe("session allow rule derivation", () => {
	it("narrows bash commands by prefix and rejects operators and evaluators", () => {
		const gitStatus = deriveSessionAllowRule("bash", { command: "git status -sb" });
		expect(gitStatus).toBe("bash(git status*)");
		expect(rulesMatch([gitStatus!], "bash", { command: "git status --short" })).toBe(true);
		expect(rulesMatch([gitStatus!], "bash", { command: "git push origin main" })).toBe(false);

		expect(deriveSessionAllowRule("bash", { command: "git push origin main" })).toBeUndefined();
		expect(deriveSessionAllowRule("bash", { command: "echo hi; rm -rf /" })).toBeUndefined();
		expect(deriveSessionAllowRule("bash", { command: "node -e 'process.exit(0)'" })).toBeUndefined();
		expect(deriveSessionAllowRule("bash", { command: "rm -rf dist" })).toBeUndefined();

		expect(deriveSessionAllowRule("bash", { command: "npm run test -- foo" })).toBe("bash(npm run test*)");
		expect(deriveSessionAllowRule("bash", { command: "ls" })).toBe("bash(ls)");
		expect(rulesMatch(["bash(ls)"], "bash", { command: "ls" })).toBe(true);
		expect(rulesMatch(["bash(ls)"], "bash", { command: "ls -la" })).toBe(false);
	});

	it("scopes file tools to the path or its directory and grants named tools", () => {
		const projectWrites = deriveSessionAllowRule("write", { path: "src/a.ts" });
		expect(projectWrites).toBe("write(src/*)");
		expect(rulesMatch([projectWrites!], "write", { path: "src/b.ts" })).toBe(true);
		expect(rulesMatch([projectWrites!], "write", { path: "other/b.ts" })).toBe(false);
		expect(deriveSessionAllowRule("edit", { path: "a.ts" })).toBe("edit(a.ts)");
		expect(deriveSessionAllowRule("mcp__docs__search", { query: "x" })).toBe("mcp__docs__search");
		expect(rulesMatch(["mcp__docs__search"], "mcp__docs__search", { query: "x" })).toBe(true);
	});
});
