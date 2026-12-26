import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type PlatformServer, platformFetch, requestServer, startPlatform } from "../src/index.ts";

const platforms: PlatformServer[] = [];

afterEach(async () => {
	for (const platform of platforms.splice(0)) {
		await platform.close();
	}
});

async function tempDataDir(): Promise<string> {
	return mkdtemp(join(tmpdir(), "acoder-platform-test-"));
}

describe("platform server", () => {
	it("serves the hello plugin through server → worker, with owner auth and persisted worker state", async () => {
		const dataDir = await tempDataDir();
		const platform = await startPlatform({ dataDir, configDir: join(dataDir, "config"), port: 0, reach: false });
		platforms.push(platform);

		const health = await fetch(new URL("/health", platform.info.url));
		expect(health.status).toBe(200);
		expect(await health.json()).toEqual({ ok: true, service: "a-coder-platform" });

		const anonymous = await fetch(new URL("/hello/s1", platform.info.url));
		expect(anonymous.status).toBe(401);

		const initial = await platformFetch(platform, "/hello/s1");
		expect(initial.status).toBe(200);
		expect(await initial.json()).toEqual({ count: 0, last: "" });

		const greeted = await platformFetch(platform, "/hello/s1", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ name: "Ada" }),
		});
		expect(await greeted.json()).toEqual({ message: "Hello, Ada!", count: 1, last: "Hello, Ada!" });

		const second = await platformFetch(platform, "/hello/s1");
		expect(await second.json()).toEqual({ count: 1, last: "Hello, Ada!" });

		const token = (await readFile(platform.app.ownerTokenFile, "utf8")).trim();
		expect(token.length).toBeGreaterThan(20);

		await platform.close();
		const cleanup = await platformFetch(platform, "/health").catch(() => undefined);
		expect(cleanup).toBeUndefined();
		await rm(dataDir, { recursive: true, force: true });
	}, 120_000);

	it("removes server.json on close", async () => {
		const dataDir = await tempDataDir();
		const platform = await startPlatform({ dataDir, configDir: join(dataDir, "config"), port: 0, reach: false });
		const infoPath = join(dataDir, "server.json");
		const info = JSON.parse(await readFile(infoPath, "utf8")) as { pid: number; url: string };
		expect(info.pid).toBe(process.pid);
		expect(info.url).toBe(platform.info.url);
		await platform.close();
		await expect(readFile(infoPath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
		await rm(dataDir, { recursive: true, force: true });
	}, 120_000);

	it("answers status and apply over the local control socket and stops on request", async () => {
		const dataDir = await tempDataDir();
		const platform = await startPlatform({ dataDir, configDir: join(dataDir, "config"), port: 0, reach: false });
		platforms.push(platform);

		const status = await requestServer(dataDir, { command: "status" });
		expect(status.ok).toBe(true);
		expect((status.plugins as { readonly loaded: readonly string[] }).loaded).toContain("hello");
		expect(status.info).toMatchObject({ url: platform.info.url, dataDir });

		const applied = await requestServer(dataDir, { command: "apply" });
		expect(applied.ok).toBe(true);
		expect(Array.isArray(applied.steps)).toBe(true);
		expect(applied.restartNeeded).toEqual([]);

		const stopped = await requestServer(dataDir, { command: "stop" });
		expect(stopped).toEqual({ ok: true, stopping: true });
		await platform.closed;
		await rm(dataDir, { recursive: true, force: true });
	}, 120_000);
});
