import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type PlatformServer, PluginConfigError, requestServer, startPlatform } from "../src/index.ts";

const platforms: PlatformServer[] = [];

afterEach(async () => {
	for (const platform of platforms.splice(0)) await platform.close();
});

async function tempDirs(): Promise<{ readonly base: string; readonly dataDir: string; readonly configDir: string }> {
	const base = await mkdtemp(join(tmpdir(), "acoder-plugins-test-"));
	return { base, dataDir: join(base, "data"), configDir: join(base, "config") };
}

describe("plugin switches and policy", () => {
	it("switches a plugin off and on live, persists the switch, and refuses to switch off required plugins", async () => {
		const dirs = await tempDirs();
		const platform = await startPlatform({
			dataDir: dirs.dataDir,
			configDir: dirs.configDir,
			port: 0,
			reach: false,
		});
		platforms.push(platform);
		expect(await (await fetch(new URL("/health", platform.info.url))).status).toBe(200);

		const off = await requestServer(dirs.dataDir, { command: "plugin off", name: "hello" });
		expect(off.ok).toBe(true);
		const pluginsAfterOff = off.plugins as {
			readonly loaded: readonly string[];
			readonly excluded: readonly { readonly name: string; readonly reason: string }[];
			readonly switches: { readonly off: readonly string[] };
		};
		expect(pluginsAfterOff.loaded).not.toContain("hello");
		expect(pluginsAfterOff.excluded).toContainEqual({ name: "hello", reason: "switched off" });
		expect(pluginsAfterOff.switches.off).toEqual(["hello"]);
		expect((await fetch(new URL("/health", platform.info.url))).status).not.toBe(200);
		const stored = JSON.parse(await readFile(join(dirs.configDir, "plugins.json"), "utf8"));
		expect(stored).toEqual({ version: 1, off: ["hello"], on: [] });
		const record = JSON.parse(await readFile(join(dirs.dataDir, "server", "last-apply.json"), "utf8"));
		expect(record).toMatchObject({ seq: 1, trigger: "plugin off" });
		expect(record.switches.off).toEqual(["hello"]);
		expect(Array.isArray(record.steps)).toBe(true);

		const required = await requestServer(dirs.dataDir, { command: "plugin off", name: "reach" });
		expect(required.ok).toBe(false);
		expect(required.error).toMatch(/required/);

		const on = await requestServer(dirs.dataDir, { command: "plugin on", name: "hello" });
		expect(on.ok).toBe(true);
		const pluginsAfterOn = on.plugins as { readonly loaded: readonly string[] };
		expect(pluginsAfterOn.loaded).toContain("hello");
		expect((await fetch(new URL("/health", platform.info.url))).status).toBe(200);

		await platform.close();
		const restarted = await startPlatform({
			dataDir: dirs.dataDir,
			configDir: dirs.configDir,
			port: 0,
			reach: false,
		});
		platforms.push(restarted);
		const status = await requestServer(dirs.dataDir, { command: "plugin list" });
		const plugins = status.plugins as {
			readonly loaded: readonly string[];
			readonly switches: { readonly off: readonly string[]; readonly on: readonly string[] };
		};
		expect(plugins.loaded).toContain("hello");
		expect(plugins.switches.on).toEqual(["hello"]);
		expect(plugins.switches.off).toEqual([]);
		await rm(dirs.base, { recursive: true, force: true });
	}, 120_000);

	it("reads policy.json, denies plugins, lets policy-required plugins win over switches, and fails closed on typos", async () => {
		const dirs = await tempDirs();
		await mkdir(dirs.configDir, { recursive: true });
		await writeFile(
			join(dirs.configDir, "policy.json"),
			JSON.stringify({ plugins: { deny: ["hello"], required: ["reach"] } }),
		);
		const platform = await startPlatform({
			dataDir: dirs.dataDir,
			configDir: dirs.configDir,
			port: 0,
			reach: false,
		});
		platforms.push(platform);
		const status = await requestServer(dirs.dataDir, { command: "plugin list" });
		const plugins = status.plugins as {
			readonly loaded: readonly string[];
			readonly excluded: readonly { readonly name: string; readonly reason: string }[];
			readonly switches: {
				readonly policy: { readonly deny: readonly string[]; readonly required: readonly string[] };
			};
		};
		expect(plugins.loaded).not.toContain("hello");
		expect(plugins.loaded).toContain("reach");
		expect(plugins.excluded).toContainEqual({ name: "hello", reason: "denied by policy" });
		expect(plugins.switches.policy).toEqual({
			deny: ["hello"],
			required: ["reach"],
			sources: ["git", "npm"],
		});

		const enable = await requestServer(dirs.dataDir, { command: "plugin on", name: "hello" });
		expect(enable.ok).toBe(false);
		expect(enable.error).toMatch(/denied by policy/);
		await platform.close();

		const bad = await tempDirs();
		await mkdir(bad.configDir, { recursive: true });
		await writeFile(join(bad.configDir, "policy.json"), JSON.stringify({ plugins: { deni: ["hello"] } }));
		await expect(
			startPlatform({ dataDir: bad.dataDir, configDir: bad.configDir, port: 0, reach: false }),
		).rejects.toBeInstanceOf(PluginConfigError);
		await rm(dirs.base, { recursive: true, force: true });
		await rm(bad.base, { recursive: true, force: true });
	}, 120_000);

	it("lets policy.required override a switch and refuses to disable the plugin", async () => {
		const dirs = await tempDirs();
		await mkdir(dirs.configDir, { recursive: true });
		await writeFile(join(dirs.configDir, "policy.json"), JSON.stringify({ plugins: { required: ["hello"] } }));
		await writeFile(join(dirs.configDir, "plugins.json"), JSON.stringify({ version: 1, off: ["hello"], on: [] }));
		const platform = await startPlatform({
			dataDir: dirs.dataDir,
			configDir: dirs.configDir,
			port: 0,
			reach: false,
		});
		platforms.push(platform);
		const status = await requestServer(dirs.dataDir, { command: "plugin list" });
		expect((status.plugins as { readonly loaded: readonly string[] }).loaded).toContain("hello");
		const disable = await requestServer(dirs.dataDir, { command: "plugin off", name: "hello" });
		expect(disable.ok).toBe(false);
		expect(disable.error).toMatch(/required/);
		await rm(dirs.base, { recursive: true, force: true });
	}, 120_000);
});

describe("local folder plugin links", () => {
	it("links a folder into the user's plugins root, applies it live, and unlinks it", async () => {
		const dirs = await tempDirs();
		const folder = join(dirs.base, "linked");
		await mkdir(folder, { recursive: true });
		await writeFile(
			join(folder, "package.json"),
			JSON.stringify({ name: "@acoder/linked", version: "0.0.1", private: true, type: "module" }),
		);
		await writeFile(
			join(folder, "server.ts"),
			[
				'import { defineFacet } from "@earendil-works/a-coder-platform/v1";',
				'import { Http } from "@earendil-works/a-coder-platform/v1/server";',
				"",
				"export default defineFacet((_host, self) => {",
				"\tself.contribute(Http, {",
				"\t\troutes: {",
				'\t\t\t"GET /linked": { public: true, handler: async () => ({ kind: "json", value: { linked: true } }) },',
				"\t\t},",
				"\t});",
				"});",
				"",
			].join("\n"),
		);
		const platform = await startPlatform({
			dataDir: dirs.dataDir,
			configDir: dirs.configDir,
			port: 0,
			reach: false,
		});
		platforms.push(platform);
		expect((await fetch(new URL("/linked", platform.info.url))).status).not.toBe(200);

		const linked = await requestServer(dirs.dataDir, { command: "plugin link", folder });
		expect(linked.ok).toBe(true);
		expect(linked.name).toBe("linked");
		expect((linked.plugins as { readonly loaded: readonly string[] }).loaded).toContain("linked");
		const response = await fetch(new URL("/linked", platform.info.url));
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ linked: true });

		// Editing the linked plugin's server facet and applying rolls the new code out without a restart.
		const serverFile = join(folder, "server.ts");
		const source = await readFile(serverFile, "utf8");
		await writeFile(serverFile, source.replace("{ linked: true }", "{ linked: 2 }"));
		const applied = await requestServer(dirs.dataDir, { command: "apply" });
		expect(applied.ok).toBe(true);
		expect(applied.restartNeeded).toEqual([]);
		const updated = await fetch(new URL("/linked", platform.info.url));
		expect(updated.status).toBe(200);
		expect(await updated.json()).toEqual({ linked: 2 });

		const unlinked = await requestServer(dirs.dataDir, { command: "plugin unlink", name: "linked" });
		expect(unlinked.ok).toBe(true);
		expect((unlinked.plugins as { readonly loaded: readonly string[] }).loaded).not.toContain("linked");
		expect((await fetch(new URL("/linked", platform.info.url))).status).not.toBe(200);

		// A second link can be removed from the user root with `plugin remove`, unlike built-in plugins.
		const relinked = await requestServer(dirs.dataDir, { command: "plugin link", folder });
		expect(relinked.ok).toBe(true);
		const removed = await requestServer(dirs.dataDir, { command: "plugin remove", name: "linked" });
		expect(removed.ok).toBe(true);
		expect((removed.plugins as { readonly loaded: readonly string[] }).loaded).not.toContain("linked");
		expect((await requestServer(dirs.dataDir, { command: "plugin remove", name: "linked" })).ok).toBe(false);
		await rm(dirs.base, { recursive: true, force: true });
	}, 120_000);
});
