import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getMcpAppCatalog } from "../src/core/mcp/builtin-app-servers.ts";
import { BUSINESS_MCP_COMMIT, getBusinessMcpCatalog } from "../src/core/mcp/builtin-business-servers.ts";

/**
 * Dependency-drift guard for the vendored business MCP servers.
 *
 * Mirrors packages/coding-agent/test/mcp-app-skills.test.ts: the catalogue
 * and the vendored directories are two views of the same list and must not
 * drift. The directory checks run when the bundle has been staged
 * (`npm run bundle:deps`); the catalogue's own invariants always run.
 */

const repoRoot = join(import.meta.dirname, "../../..");
const vendoredDir = join(repoRoot, "desktop-app/src-tauri/resources/bundle/business-mcp-servers");
const vendoredNames = existsSync(vendoredDir)
	? readdirSync(vendoredDir, { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.map((entry) => entry.name)
			.sort()
	: [];
const catalog = getBusinessMcpCatalog();
const catalogNames = catalog.map((entry) => entry.name).sort();

describe("business MCP catalogue", () => {
	it("is catalogue-only and prefixed", () => {
		expect(catalog.length).toBeGreaterThan(0);
		const ids = catalog.map((entry) => entry.id);
		expect(new Set(ids).size).toBe(ids.length);
		expect(new Set(catalog.map((entry) => entry.name)).size).toBe(catalog.length);
		for (const entry of catalog) {
			expect(entry.id).toBe(`business-${entry.name}`);
			expect(entry.seed).toBe(false);
			expect(entry.category).toBe("business");
			expect(entry.title.length).toBeGreaterThan(0);
			expect(entry.description.length).toBeGreaterThan(0);
			// The truth the user sees: this needs no separate Python install.
			expect(entry.requirements).toContain("bundled Python 3.12");
			expect(entry.requirements).toContain("uv");
		}
	});

	it("launches with the bundled uv + python in the server's own directory", () => {
		for (const entry of catalog) {
			const { config } = entry;
			expect(config.name).toBe(entry.name);
			expect(config.transport).toBe("stdio");
			expect(config.cwd?.endsWith(`/${entry.name}`) || config.cwd?.endsWith(`\\${entry.name}`)).toBe(true);
			expect(config.args).toContain("run");
			expect(config.args).toContain("--with-requirements");
			expect(config.args?.some((arg) => arg.endsWith(`${entry.name}/requirements.txt`))).toBe(true);
			expect(config.args?.some((arg) => arg.endsWith(`${entry.name}/server.py`))).toBe(true);
			if (process.platform === "win32") {
				expect(config.commandOrUrl).toBe("cmd");
				expect(config.args).toContain("python");
			} else {
				expect(config.commandOrUrl).toBe("uv");
				expect(config.args).toContain("python3");
			}
		}
	});

	it("merges cleanly with the app catalogue", () => {
		const merged = [...getMcpAppCatalog(), ...catalog];
		expect(new Set(merged.map((entry) => entry.id)).size).toBe(merged.length);
		expect(new Set(merged.map((entry) => entry.name)).size).toBe(merged.length);
		expect(merged.filter((entry) => entry.category === "business")).toHaveLength(catalog.length);
	});

	it("points every docsUrl at the pinned repo subdirectory", () => {
		for (const entry of catalog) {
			expect(entry.docsUrl).toBe(
				`https://github.com/hamishfromatech/business-mcp-servers/tree/${BUSINESS_MCP_COMMIT}/mcp-servers/${entry.name}`,
			);
		}
	});
});

describe.skipIf(vendoredNames.length === 0)("business MCP vendored tree", () => {
	it("matches the catalogue one-for-one in both directions", () => {
		process.stdout.write(
			`business MCP catalogue: ${catalog.length} entries, ${vendoredNames.length} vendored directories\n`,
		);
		expect({ entries: catalog.length, vendored: vendoredNames.length }).toEqual({
			entries: 49,
			vendored: 49,
		});
		expect(vendoredNames).toEqual(catalogNames);
	});

	it("records the pinned commit", () => {
		const version = readFileSync(join(vendoredDir, ".version"), "utf8").trim();
		expect(version).toBe(BUSINESS_MCP_COMMIT);
	});

	it("ships runnable server.py + requirements.txt for every directory", () => {
		for (const name of vendoredNames) {
			expect(existsSync(join(vendoredDir, name, "server.py")), name).toBe(true);
			expect(existsSync(join(vendoredDir, name, "requirements.txt")), name).toBe(true);
		}
	});

	it("has no build junk, data JSON, or unnormalised pip commands", () => {
		const offenders: string[] = [];
		const walk = (dir: string) => {
			for (const entry of readdirSync(dir, { withFileTypes: true })) {
				const path = join(dir, entry.name);
				if (entry.isDirectory()) {
					if (["node_modules", "__pycache__", ".venv", "data"].includes(entry.name)) {
						offenders.push(path);
					} else {
						walk(path);
					}
					continue;
				}
				if (
					entry.name.endsWith(".pyc") ||
					/_data\.json$/i.test(entry.name) ||
					/\.(db|sqlite|sqlite3)$/i.test(entry.name)
				) {
					offenders.push(path);
				}
				if (entry.name === "requirements.txt") {
					const text = readFileSync(path, "utf8");
					if (/^\s*pip\s+install\b/m.test(text)) offenders.push(path);
				}
			}
		};
		walk(vendoredDir);
		expect(offenders).toEqual([]);
	});

	it("every vendored directory is a directory", () => {
		for (const name of vendoredNames) {
			expect(statSync(join(vendoredDir, name)).isDirectory(), name).toBe(true);
		}
	});
});
