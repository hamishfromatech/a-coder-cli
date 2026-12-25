import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	type PlatformServer,
	platformFetch,
	requestServer,
	startPlatform,
	type WebFacetManifest,
} from "../src/index.ts";

const platforms: PlatformServer[] = [];
const dirsToRemove: string[] = [];

afterEach(async () => {
	for (const platform of platforms.splice(0)) await platform.close();
	for (const dir of dirsToRemove.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function tempDirs(): Promise<{ readonly base: string; readonly dataDir: string; readonly configDir: string }> {
	const base = await mkdtemp(join(tmpdir(), "acoder-web-facets-test-"));
	dirsToRemove.push(base);
	return { base, dataDir: join(base, "data"), configDir: join(base, "config") };
}

async function manifestOf(platform: PlatformServer): Promise<WebFacetManifest> {
	const response = await platformFetch(platform, "/api/web/facets");
	expect(response.status).toBe(200);
	return (await response.json()) as WebFacetManifest;
}

describe("plugin web facets", () => {
	it("publishes the built-in hello web facet with its script and stylesheet metadata", async () => {
		const dirs = await tempDirs();
		const platform = await startPlatform({
			dataDir: dirs.dataDir,
			configDir: dirs.configDir,
			port: 0,
			reach: false,
		});
		platforms.push(platform);

		// Anonymous requests are refused; the owner-authenticated fetch reads the manifest.
		expect((await fetch(new URL("/api/web/facets", platform.info.url))).status).not.toBe(200);
		const manifest = await manifestOf(platform);
		expect(typeof manifest.version).toBe("string");
		const hello = manifest.plugins.find((plugin) => plugin.name === "hello");
		expect(hello).toBeDefined();
		expect(hello?.digest).toMatch(/^[a-f0-9]{64}$/);

		const scriptResponse = await platformFetch(
			platform,
			`/api/web/facets/hello/${encodeURIComponent(hello?.digest ?? "")}`,
		);
		expect(scriptResponse.status).toBe(200);
		const script = (await scriptResponse.json()) as { readonly source: string; readonly digest: string };
		expect(script.digest).toBe(hello?.digest);
		expect(script.source).toContain("(function (require, module, exports) {");
		expect(script.source).toContain("@earendil-works/a-coder-platform/v1/web");
		expect(script.source).toContain("react/jsx-runtime");
		expect(script.source).toContain("Hello from the hello plugin");
		expect(script.source).toContain("preferenceSection");
		expect((await platformFetch(platform, "/api/web/facets/hello/not-a-digest")).status).toBe(404);

		// Migrated fork features publish their own web facets and reach the desktop host bridge externally.
		for (const migrated of [
			"review",
			"files",
			"browser",
			"terminal",
			"office",
			"learn",
			"cron",
			"voice",
			"ide",
			"workflows",
		]) {
			const facetName = migrated === "files" ? "ide" : migrated;
			const entry = manifest.plugins.find((plugin) => plugin.name === facetName);
			expect(entry).toBeDefined();
			const response = await platformFetch(
				platform,
				`/api/web/facets/${facetName}/${encodeURIComponent(entry?.digest ?? "")}`,
			);
			expect(response.status).toBe(200);
			const migratedScript = (await response.json()) as { readonly source: string };
			expect(migratedScript.source).toContain("@a-coder/desktop-host");
			expect(migratedScript.source).toContain(migrated === "terminal" ? "preferenceSection" : "rightSidebarPanel");
		}
	}, 120_000);

	it("publishes a linked plugin's web facet on apply and updates or removes it live", async () => {
		const dirs = await tempDirs();
		const folder = join(dirs.base, "linked-web");
		await mkdir(folder, { recursive: true });
		await writeFile(
			join(folder, "package.json"),
			JSON.stringify({ name: "@acoder/linked-web", version: "0.0.1", private: true, type: "module" }),
		);
		const webFile = join(folder, "web.tsx");
		const sourceOf = (text: string) =>
			[
				'import { defineFacet, preferenceSection } from "@earendil-works/a-coder-platform/v1/web";',
				'import { useState } from "react";',
				"",
				"function LinkedPage() {",
				"\tconst [value] = useState(0);",
				`\treturn <div data-value={value}>${text}</div>;`,
				"}",
				"",
				"export default defineFacet((_host, self) => {",
				'\tpreferenceSection(self, { name: "linked-web", title: "Linked", component: LinkedPage });',
				"});",
				"",
			].join("\n");
		await writeFile(webFile, sourceOf("Linked page v1"));

		const platform = await startPlatform({
			dataDir: dirs.dataDir,
			configDir: dirs.configDir,
			port: 0,
			reach: false,
		});
		platforms.push(platform);
		expect((await manifestOf(platform)).plugins.some((plugin) => plugin.name === "linked-web")).toBe(false);

		const linked = await requestServer(dirs.dataDir, { command: "plugin link", folder });
		expect(linked.ok).toBe(true);
		let manifest = await manifestOf(platform);
		const plugin = manifest.plugins.find((entry) => entry.name === "linked-web");
		expect(plugin).toBeDefined();
		let script = (await (
			await platformFetch(platform, `/api/web/facets/linked-web/${encodeURIComponent(plugin?.digest ?? "")}`)
		).json()) as { readonly source: string };
		expect(script.source).toContain("Linked page v1");
		expect(script.source).toContain("react/jsx-runtime");
		const linkedApply = linked.lastApply as { readonly steps?: readonly { readonly name?: string }[] } | undefined;
		expect(linkedApply?.steps?.map((step) => step.name)).toContain("web");

		// Editing the plugin's web facet and applying changes the published digest and source.
		await writeFile(webFile, sourceOf("Linked page v2"));
		const applied = await requestServer(dirs.dataDir, { command: "apply" });
		expect(applied.ok).toBe(true);
		expect(applied.restartNeeded).toEqual([]);
		manifest = await manifestOf(platform);
		const updated = manifest.plugins.find((entry) => entry.name === "linked-web");
		expect(updated).toBeDefined();
		expect(updated?.digest).not.toBe(plugin?.digest);
		script = (await (
			await platformFetch(platform, `/api/web/facets/linked-web/${encodeURIComponent(updated?.digest ?? "")}`)
		).json()) as { readonly source: string };
		expect(script.source).toContain("Linked page v2");
		expect(script.source).not.toContain("Linked page v1");

		// Unlinking the plugin removes its published web facet.
		const unlinked = await requestServer(dirs.dataDir, { command: "plugin unlink", name: "linked-web" });
		expect(unlinked.ok).toBe(true);
		manifest = await manifestOf(platform);
		expect(manifest.plugins.some((entry) => entry.name === "linked-web")).toBe(false);
	}, 120_000);
});
