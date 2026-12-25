import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { compareVersions, type PlatformServer, requestServer, startPlatform } from "../src/index.ts";

const execFileAsync = promisify(execFile);
const platforms: PlatformServer[] = [];
const servers: Server[] = [];

afterEach(async () => {
	for (const platform of platforms.splice(0)) await platform.close();
	for (const server of servers.splice(0)) await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function git(cwd: string, ...args: readonly string[]): Promise<void> {
	await execFileAsync(
		"git",
		["-c", "user.email=test@example.com", "-c", "user.name=Test", "-c", "commit.gpgsign=false", ...args],
		{ cwd },
	);
}

async function makeRepo(base: string, version: string): Promise<string> {
	const repo = join(base, "update-fixture");
	await mkdir(repo, { recursive: true });
	await writeFile(
		join(repo, "package.json"),
		JSON.stringify({ name: "update-fixture", version: "0.0.1", private: true, type: "module" }),
	);
	await writeFile(
		join(repo, "server.ts"),
		[
			'import { defineFacet } from "@earendil-works/a-coder-platform/v1";',
			'import { Http } from "@earendil-works/a-coder-platform/v1/server";',
			"",
			"export default defineFacet((_host, self) => {",
			"\tself.contribute(Http, { routes: {",
			`\t\t"GET /update-fixture": { public: true, handler: async () => ({ kind: "json", value: { version: "${version}" } }) },`,
			"\t} });",
			"});",
			"",
		].join("\n"),
	);
	await git(repo, "init", "-q", "-b", "main");
	await git(repo, "add", "-A");
	await git(repo, "commit", "-qm", version);
	return repo;
}

async function bump(repo: string, version: string): Promise<void> {
	const file = join(repo, "server.ts");
	const source = await readFile(file, "utf8");
	await writeFile(file, source.replace(/version: "[^"]+"/, `version: "${version}"`));
	await git(repo, "add", "-A");
	await git(repo, "commit", "-qm", version);
}

describe("plugin update checks", () => {
	it("compares semantic versions including prereleases", () => {
		expect(compareVersions("1.2.3", "1.2.3")).toBe(0);
		expect(compareVersions("1.2.4", "1.2.3")).toBeGreaterThan(0);
		expect(compareVersions("2.0.0", "10.0.0")).toBeLessThan(0);
		expect(compareVersions("1.0.0", "1.0.0-rc.1")).toBeGreaterThan(0);
		expect(compareVersions("1.0.0-rc.2", "1.0.0-rc.1")).toBeGreaterThan(0);
	});

	it("reports git plugin updates without touching the installed copy", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-updates-git-"));
		const dataDir = join(base, "data");
		const configDir = join(base, "config");
		const repo = await makeRepo(base, "v1");
		const platform = await startPlatform({ dataDir, configDir, port: 0, reach: false });
		platforms.push(platform);
		const installed = await requestServer(dataDir, {
			command: "plugin install",
			source: { kind: "git", git: repo, ref: "main" },
		});
		expect(installed.ok).toBe(true);

		const first = await requestServer(dataDir, { command: "plugin updates" });
		expect(first.ok).toBe(true);
		const firstUpdates = first.updates as {
			readonly name: string;
			readonly status: string;
			readonly current: string;
		}[];
		expect(firstUpdates).toHaveLength(1);
		expect(firstUpdates[0]).toMatchObject({ name: "update-fixture", status: "current" });
		const installedHead = firstUpdates[0]!.current;

		await bump(repo, "v2");
		const second = await requestServer(dataDir, { command: "plugin updates" });
		const secondUpdates = second.updates as {
			readonly name: string;
			readonly status: string;
			readonly current: string;
			readonly latest: string;
			readonly updateAvailable: boolean;
		}[];
		expect(secondUpdates[0]).toMatchObject({
			name: "update-fixture",
			status: "available",
			updateAvailable: true,
			current: installedHead,
		});
		expect(secondUpdates[0]!.latest).not.toBe(installedHead);
		// The check is read-only: the installed plugin still serves v1 until an update is applied.
		const response = await fetch(new URL("/update-fixture", platform.info.url));
		expect(await response.json()).toEqual({ version: "v1" });

		const one = await requestServer(dataDir, { command: "plugin updates", name: "update-fixture" });
		expect((one.updates as unknown[]).length).toBe(1);
		const missing = await requestServer(dataDir, { command: "plugin updates", name: "no-such-plugin" });
		expect(missing.ok).toBe(false);
		await rm(base, { recursive: true, force: true });
	}, 120_000);

	it("reports npm updates from the configured registry and failures per plugin", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-updates-npm-"));
		const dataDir = join(base, "data");
		const configDir = join(base, "config");
		const pluginDir = join(dataDir, "plugins", "fixture-updates");
		await mkdir(pluginDir, { recursive: true });
		await mkdir(configDir, { recursive: true });
		await writeFile(
			join(pluginDir, "package.json"),
			JSON.stringify({ name: "fixture-updates", version: "1.0.0", private: true, type: "module" }),
		);
		await writeFile(
			join(pluginDir, "server.ts"),
			[
				'import { defineFacet } from "@earendil-works/a-coder-platform/v1";',
				'import { Http } from "@earendil-works/a-coder-platform/v1/server";',
				"",
				'export default defineFacet((_host, self) => { self.contribute(Http, { routes: { "GET /fixture-updates": { public: true, handler: async () => ({ kind: "json", value: { ok: true } }) } } }); });',
				"",
			].join("\n"),
		);
		await writeFile(
			join(configDir, "plugin-lock.json"),
			JSON.stringify({
				version: 1,
				plugins: {
					"fixture-updates": {
						source: { kind: "npm", npm: "fixture-updates", version: "latest" },
						plugins: ["fixture-updates"],
						installedAt: new Date().toISOString(),
					},
				},
			}),
		);
		let fail = false;
		const registry = createServer((request, response) => {
			if (fail) {
				response.writeHead(503).end("down");
				return;
			}
			if (request.url === "/fixture-updates") {
				response.writeHead(200, { "content-type": "application/json" });
				response.end(
					JSON.stringify({
						"dist-tags": { latest: "2.0.0" },
						versions: { "1.0.0": {}, "1.5.0": {}, "2.0.0": {} },
					}),
				);
				return;
			}
			response.writeHead(404).end("missing");
		});
		servers.push(registry);
		await new Promise<void>((resolve) => registry.listen(0, "127.0.0.1", () => resolve()));
		const address = registry.address();
		if (address === null || typeof address === "string") throw new Error("no registry port");
		const platform = await startPlatform({
			dataDir,
			configDir,
			port: 0,
			reach: false,
			updateCheck: { registry: `http://127.0.0.1:${address.port}` },
		});
		platforms.push(platform);

		const result = await requestServer(dataDir, { command: "plugin updates" });
		expect(result.ok).toBe(true);
		const updates = result.updates as {
			readonly name: string;
			readonly status: string;
			readonly current: string;
			readonly latest: string;
			readonly updateAvailable: boolean;
		}[];
		expect(updates).toEqual([
			expect.objectContaining({
				name: "fixture-updates",
				status: "available",
				current: "1.0.0",
				latest: "2.0.0",
				updateAvailable: true,
			}),
		]);

		fail = true;
		const failed = await requestServer(dataDir, { command: "plugin updates" });
		expect(failed.ok).toBe(true);
		const failedUpdates = failed.updates as { readonly status: string; readonly error: string }[];
		expect(failedUpdates[0]).toMatchObject({ status: "failed" });
		expect(failedUpdates[0]!.error).toMatch(/503/);
		await rm(base, { recursive: true, force: true });
	}, 120_000);
});
