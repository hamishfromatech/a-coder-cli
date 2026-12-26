import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { type PlatformServer, PluginConfigError, PluginLock, requestServer, startPlatform } from "../src/index.ts";

const execFileAsync = promisify(execFile);

const platforms: PlatformServer[] = [];

afterEach(async () => {
	for (const platform of platforms.splice(0)) await platform.close();
});

async function tempDirs(): Promise<{ readonly base: string; readonly dataDir: string; readonly configDir: string }> {
	const base = await mkdtemp(join(tmpdir(), "acoder-sources-test-"));
	return { base, dataDir: join(base, "data"), configDir: join(base, "config") };
}

async function git(cwd: string, ...args: readonly string[]): Promise<void> {
	await execFileAsync(
		"git",
		["-c", "user.email=test@example.com", "-c", "user.name=Test", "-c", "commit.gpgsign=false", ...args],
		{ cwd },
	);
}

async function writeFacet(repo: string, version: string): Promise<void> {
	await writeFile(
		join(repo, "server.ts"),
		[
			'import { defineFacet } from "@earendil-works/a-coder-platform/v1";',
			'import { Http } from "@earendil-works/a-coder-platform/v1/server";',
			"",
			"export default defineFacet((_host, self) => {",
			"\tself.contribute(Http, {",
			"\t\troutes: {",
			`\t\t\t"GET /fixture": { public: true, handler: async () => ({ kind: "json", value: { version: "${version}" } }) },`,
			"\t\t},",
			"\t});",
			"});",
			"",
		].join("\n"),
	);
}

/** A one-plugin git repository (a top-level facet is the plugin, named as the repository). */
async function makeFixtureRepo(base: string, version: string): Promise<string> {
	const repo = join(base, "fixture-src");
	await mkdir(repo, { recursive: true });
	await writeFile(
		join(repo, "package.json"),
		JSON.stringify({ name: "fixture-src", version: "0.0.1", private: true, type: "module" }),
	);
	await writeFacet(repo, version);
	await git(repo, "init", "-q", "-b", "main");
	await git(repo, "add", "-A");
	await git(repo, "commit", "-qm", version);
	return repo;
}

async function bumpFixture(repo: string, version: string): Promise<void> {
	await writeFacet(repo, version);
	await git(repo, "add", "-A");
	await git(repo, "commit", "-qm", version);
}

async function fixtureVersion(platform: PlatformServer): Promise<unknown> {
	const response = await fetch(new URL("/fixture", platform.info.url));
	expect(response.status).toBe(200);
	return response.json();
}

function lockOf(configDir: string): Promise<Record<string, unknown>> {
	return readFile(join(configDir, "plugin-lock.json"), "utf8").then((text) => JSON.parse(text));
}

describe("plugin sources: lock, update and rollback", () => {
	it("installs from git into the lock, updates from a new commit behind a backup, and rolls the previous copy back", async () => {
		const dirs = await tempDirs();
		const repo = await makeFixtureRepo(dirs.base, "v1");
		const platform = await startPlatform({
			dataDir: dirs.dataDir,
			configDir: dirs.configDir,
			port: 0,
			reach: false,
		});
		platforms.push(platform);

		const installed = await requestServer(dirs.dataDir, {
			command: "plugin install",
			source: { kind: "git", git: repo, ref: "main" },
		});
		expect(installed.ok).toBe(true);
		expect(installed.name).toBe("fixture-src");
		expect(installed.installed).toEqual(["fixture-src"]);
		expect(await fixtureVersion(platform)).toEqual({ version: "v1" });

		const lock = await lockOf(dirs.configDir);
		const entry = (lock.plugins as Record<string, Record<string, unknown>>)["fixture-src"];
		expect(entry.source).toEqual({ kind: "git", git: repo, ref: "main" });
		expect(entry.plugins).toEqual(["fixture-src"]);
		expect(typeof entry.installedAt).toBe("string");

		const list = await requestServer(dirs.dataDir, { command: "plugin list" });
		const plugins = list.plugins as {
			readonly loaded: readonly string[];
			readonly sources: Record<string, { readonly source: { readonly kind: string } }>;
			readonly drift: { readonly missing: readonly string[]; readonly untracked: readonly string[] };
		};
		expect(plugins.loaded).toContain("fixture-src");
		expect(plugins.sources["fixture-src"]?.source.kind).toBe("git");
		expect(plugins.drift).toEqual({ missing: [], untracked: [] });

		// A new commit, then an update: the v1 copy is set aside and the new one takes its place.
		await bumpFixture(repo, "v2");
		const updated = await requestServer(dirs.dataDir, { command: "plugin update", name: "fixture-src" });
		expect(updated.ok).toBe(true);
		expect(updated.installed).toEqual(["fixture-src"]);
		expect(await fixtureVersion(platform)).toEqual({ version: "v2" });

		const updatedLock = await lockOf(dirs.configDir);
		const updatedEntry = (updatedLock.plugins as Record<string, Record<string, unknown>>)["fixture-src"];
		expect(typeof updatedEntry.updatedAt).toBe("string");
		expect(updatedEntry.previous).toMatchObject({ source: { kind: "git", git: repo, ref: "main" } });

		const backups = join(dirs.dataDir, "plugin-backups", "fixture-src");
		const slots = (await readdir(backups)).filter((each) => each.endsWith(".json"));
		expect(slots).toHaveLength(1);
		const at = slots[0]!.slice(0, -".json".length);
		expect(await readFile(join(backups, at, "server.ts"), "utf8")).toContain("v1");

		// Rollback restores the set-aside copy; the newer one is set aside, never destroyed.
		const rolledBack = await requestServer(dirs.dataDir, { command: "plugin rollback", name: "fixture-src" });
		expect(rolledBack.ok).toBe(true);
		expect(await fixtureVersion(platform)).toEqual({ version: "v1" });
		expect(await readFile(join(dirs.dataDir, "plugins", "fixture-src", "server.ts"), "utf8")).toContain("v1");
		const aside = await readdir(backups);
		expect(aside.some((each) => each.endsWith("-current"))).toBe(true);

		// The lock survives a restart.
		await platform.close();
		const restarted = await startPlatform({
			dataDir: dirs.dataDir,
			configDir: dirs.configDir,
			port: 0,
			reach: false,
		});
		platforms.push(restarted);
		const afterRestart = await requestServer(dirs.dataDir, { command: "plugin list" });
		const restartedPlugins = afterRestart.plugins as {
			readonly sources: Record<string, { readonly source: { readonly kind: string } }>;
		};
		expect(restartedPlugins.sources["fixture-src"]?.source.kind).toBe("git");
		await rm(dirs.base, { recursive: true, force: true });
	}, 180_000);

	it("restores the previous copy when an update's source cannot install, leaving the lock untouched", async () => {
		const dirs = await tempDirs();
		const repo = await makeFixtureRepo(dirs.base, "v1");
		const platform = await startPlatform({
			dataDir: dirs.dataDir,
			configDir: dirs.configDir,
			port: 0,
			reach: false,
		});
		platforms.push(platform);
		const installed = await requestServer(dirs.dataDir, {
			command: "plugin install",
			source: { kind: "git", git: repo, ref: "main" },
		});
		expect(installed.ok).toBe(true);

		const failed = await requestServer(dirs.dataDir, {
			command: "plugin update",
			name: "fixture-src",
			source: { kind: "git", git: repo, ref: "no-such-ref" },
		});
		expect(failed.ok).toBe(false);
		expect(failed.error).toMatch(/previous copy was restored/);
		expect(await fixtureVersion(platform)).toEqual({ version: "v1" });

		const lock = await lockOf(dirs.configDir);
		const entry = (lock.plugins as Record<string, Record<string, unknown>>)["fixture-src"];
		expect(entry.updatedAt).toBeUndefined();
		await rm(dirs.base, { recursive: true, force: true });
	}, 180_000);

	it("refuses a source kind the policy does not allow and reports untracked directories as drift", async () => {
		const dirs = await tempDirs();
		await mkdir(dirs.configDir, { recursive: true });
		await writeFile(join(dirs.configDir, "policy.json"), JSON.stringify({ plugins: { sources: ["npm"] } }));
		const repo = await makeFixtureRepo(dirs.base, "v1");
		const platform = await startPlatform({
			dataDir: dirs.dataDir,
			configDir: dirs.configDir,
			port: 0,
			reach: false,
		});
		platforms.push(platform);

		const refused = await requestServer(dirs.dataDir, {
			command: "plugin install",
			source: { kind: "git", git: repo, ref: "main" },
		});
		expect(refused.ok).toBe(false);
		expect(refused.error).toMatch(/not allowed by policy/);

		// A real directory the lock does not know is drift; an empty lock reports nothing else.
		await mkdir(join(dirs.dataDir, "plugins", "stray"), { recursive: true });
		const list = await requestServer(dirs.dataDir, { command: "plugin list" });
		const plugins = list.plugins as {
			readonly sources: Record<string, unknown>;
			readonly drift: { readonly missing: readonly string[]; readonly untracked: readonly string[] };
		};
		expect(plugins.sources).toEqual({});
		expect(plugins.drift.untracked).toContain("stray");
		await rm(dirs.base, { recursive: true, force: true });
	}, 120_000);

	it("reports a locked install whose directory is gone as missing drift, and clears the entry on remove", async () => {
		const dirs = await tempDirs();
		const repo = await makeFixtureRepo(dirs.base, "v1");
		const platform = await startPlatform({
			dataDir: dirs.dataDir,
			configDir: dirs.configDir,
			port: 0,
			reach: false,
		});
		platforms.push(platform);
		const installed = await requestServer(dirs.dataDir, {
			command: "plugin install",
			source: { kind: "git", git: repo, ref: "main" },
		});
		expect(installed.ok).toBe(true);

		await rm(join(dirs.dataDir, "plugins", "fixture-src"), { recursive: true, force: true });
		const list = await requestServer(dirs.dataDir, { command: "plugin list" });
		const plugins = list.plugins as {
			readonly drift: { readonly missing: readonly string[]; readonly untracked: readonly string[] };
		};
		expect(plugins.drift.missing).toEqual(["fixture-src"]);

		const update = await requestServer(dirs.dataDir, { command: "plugin update", name: "fixture-src" });
		expect(update.ok).toBe(false);
		expect(update.error).toMatch(/not installed/);

		// Remove settles the drift: the directory is gone, but the stale lock entry is forgotten.
		const removed = await requestServer(dirs.dataDir, { command: "plugin remove", name: "fixture-src" });
		expect(removed.ok).toBe(false);
		const lock = await lockOf(dirs.configDir);
		expect(lock.plugins).toEqual({});
		const after = await requestServer(dirs.dataDir, { command: "plugin list" });
		const afterPlugins = after.plugins as {
			readonly drift: { readonly missing: readonly string[] };
		};
		expect(afterPlugins.drift.missing).toEqual([]);
		await rm(dirs.base, { recursive: true, force: true });
	}, 180_000);
});

describe("plugin source lock parsing", () => {
	it("fails closed on malformed locks and reads a scoped record with its previous source", async () => {
		const configDir = await mkdtemp(join(tmpdir(), "acoder-lock-test-"));
		try {
			await writeFile(
				join(configDir, "plugin-lock.json"),
				JSON.stringify({
					version: 1,
					plugins: {
						"../escape": {
							source: { kind: "git", git: "x", ref: "y" },
							plugins: [],
							installedAt: "now",
						},
					},
				}),
			);
			await expect(PluginLock.load(configDir)).rejects.toBeInstanceOf(PluginConfigError);

			await writeFile(
				join(configDir, "plugin-lock.json"),
				JSON.stringify({
					version: 1,
					plugins: {
						ok: {
							source: { kind: "npm", npm: "@scope/name", version: "1.0.0" },
							plugins: ["ok"],
							installedAt: "now",
							updatedAt: "later",
							previous: {
								source: { kind: "npm", npm: "@scope/name", version: "0.9.0" },
								plugins: ["ok"],
								at: "now",
							},
						},
					},
				}),
			);
			const lock = await PluginLock.load(configDir);
			expect(lock.names()).toEqual(["ok"]);
			expect(lock.entry("ok")?.previous?.source).toMatchObject({
				kind: "npm",
				npm: "@scope/name",
				version: "0.9.0",
			});

			await writeFile(join(configDir, "plugin-lock.json"), JSON.stringify({ version: 1, plugins: { ok: {} } }));
			await expect(PluginLock.load(configDir)).rejects.toBeInstanceOf(PluginConfigError);
		} finally {
			await rm(configDir, { recursive: true, force: true });
		}
	});
});
