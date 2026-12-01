import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getPackageDir } from "../src/config.ts";
import { getMcpAppCatalog } from "../src/core/mcp/builtin-app-servers.ts";
import { loadSkillsFromDir } from "../src/core/skills.ts";

const skillsDir = join(getPackageDir(), "skills");
const catalog = getMcpAppCatalog();

/** A skill ships for every entry in the desktop "App integrations" catalog.
 *  This test keeps the catalog and `skills/mcp-<id>/` from drifting apart. */
describe("MCP app skills", () => {
	it("has one skill directory per catalog entry", () => {
		const missing = catalog
			.filter((entry) => !existsSync(join(skillsDir, `mcp-${entry.id}`, "SKILL.md")))
			.map((entry) => `mcp-${entry.id}`);
		expect(missing).toEqual([]);

		const catalogDirs = new Set(catalog.map((entry) => `mcp-${entry.id}`));
		const orphans = readdirSync(skillsDir, { withFileTypes: true })
			.filter((entry) => entry.isDirectory() && entry.name.startsWith("mcp-") && !catalogDirs.has(entry.name))
			.map((entry) => entry.name);
		expect(orphans).toEqual([]);
	});

	describe.each(catalog.map((entry) => [`mcp-${entry.id}`, entry] as const))("%s", (dirName, entry) => {
		const file = join(skillsDir, dirName, "SKILL.md");

		it("loads with valid frontmatter", () => {
			const { skills, diagnostics } = loadSkillsFromDir({ dir: join(skillsDir, dirName), source: "bundled" });
			expect(diagnostics).toEqual([]);
			expect(skills).toHaveLength(1);
			expect(skills[0]?.name).toBe(dirName);
			expect(skills[0]?.description.startsWith("Use when ")).toBe(true);
			expect(skills[0]?.description.length).toBeLessThanOrEqual(60);
		});

		it("names the real tool prefix and the upstream docs", () => {
			const body = readFileSync(file, "utf8");
			expect(body).toContain(`mcp__${entry.name}__`);
			expect(body).toContain(entry.docsUrl);
		});

		it("stays within the short-skill budget", () => {
			const lines = readFileSync(file, "utf8").split("\n").length;
			expect(lines).toBeGreaterThanOrEqual(60);
			expect(lines).toBeLessThanOrEqual(110);
		});
	});
});
