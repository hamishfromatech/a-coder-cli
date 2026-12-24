import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Dependency-drift guard for the tools the desktop app bundles.
 *
 * The pattern follows packages/coding-agent/test/mcp-app-skills.test.ts: the
 * manifest and the files on disk must not drift apart. Every bundled tool
 * needs a pinned version, a checksum per platform artefact, and a licence
 * file the app can display. A floating `latest` URL is a build failure.
 */

interface LicenceSpec {
	spdx: string;
	file: string;
	additionalFiles?: string[];
}

const manifestPath = join(import.meta.dirname, "../../src-tauri/deps-manifest.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
	schemaVersion: number;
	tools: Record<
		string,
		{
			version: string;
			license: LicenceSpec;
			/** Built-from-source tools (pi-env) name a Rust target instead of a download URL. */
			source?: string;
			platforms: Record<
				string,
				{ url?: string; sha256?: string; format?: string; target?: string }
			>;
		}
	>;
};

const root = join(import.meta.dirname, "../../..");
const allPlatforms = [
	"darwin-arm64",
	"darwin-x64",
	"linux-arm64",
	"linux-x64",
	"windows-arm64",
	"windows-x64",
];

describe("bundled desktop dependencies", () => {
	it("declares its schema version", () => {
		expect(manifest.schemaVersion).toBe(1);
	});

	it("vendors git for Windows, and gh/python/uv/pi-env everywhere", () => {
		expect(Object.keys(manifest.tools).sort()).toEqual(["gh", "git", "pi-env", "python", "uv"]);
		expect(Object.keys(manifest.tools.git.platforms).sort()).toEqual([
			"windows-arm64",
			"windows-x64",
		]);
		for (const tool of ["gh", "pi-env", "python", "uv"]) {
			expect(Object.keys(manifest.tools[tool].platforms).sort()).toEqual(allPlatforms);
		}
	});

	describe.each(Object.entries(manifest.tools))("%s", (name, tool) => {
		it("records a pinned version", () => {
			expect(tool.version).toMatch(/^\d+\.\d+\.\d+/);
			expect(tool.version.toLowerCase()).not.toContain("latest");
		});

		it("ships a licence file that exists", () => {
			expect(tool.license.spdx).toMatch(/^[A-Za-z0-9.+\- ()]+$/);
			const files = [tool.license.file, ...(tool.license.additionalFiles ?? [])];
			expect(files.length).toBeGreaterThan(0);
			for (const file of files) {
				expect(file.split("/").pop(), `${name} licence`).toMatch(/^LICEN[CS]E/);
				expect(existsSync(join(root, file)), `${name} ${file}`).toBe(true);
			}
		});

		it("pins every artefact by URL and SHA-256, or by build target for source-built tools", () => {
			for (const [platform, artefact] of Object.entries(tool.platforms)) {
				if (tool.source) {
					// pi-env ships from this repo's source; the target triple pins the build.
					expect(tool.source, name).toBe("packages/env/daemon");
					expect(artefact.target, `${name} ${platform}`).toMatch(/^[a-z0-9_]+-(unknown|apple|pc)-[a-z0-9-]+/);
					continue;
				}
				expect(artefact.url, `${name} ${platform}`).toMatch(/^https:\/\//);
				expect(artefact.url, `${name} ${platform}`).not.toMatch(/\/latest\//);
				// Every pinned version appears in the download URL (git uses the
				// full windows tag, python the +build suffix, uv/gh the semver).
				expect(artefact.url, `${name} ${platform}`).toContain(tool.version);
				expect(artefact.sha256, `${name} ${platform}`).toMatch(/^[a-f0-9]{64}$/);
				expect(["zip", "tar.gz"]).toContain(artefact.format);
			}
		});
	});

	it("marks the Python runtime as Python 3.12", () => {
		expect(manifest.tools.python.version.startsWith("3.12.")).toBe(true);
	});

	it("gives uv both licence halves", () => {
		const uv = manifest.tools.uv;
		expect(uv.license.spdx).toBe("MIT OR Apache-2.0");
		expect(uv.license.additionalFiles ?? []).toHaveLength(1);
	});
});
