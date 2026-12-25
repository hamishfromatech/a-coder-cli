import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type PlatformServer, platformFetch, startPlatform } from "../src/index.ts";

const platforms: PlatformServer[] = [];
const dirsToRemove: string[] = [];

afterEach(async () => {
	for (const platform of platforms.splice(0)) await platform.close();
	for (const dir of dirsToRemove.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function start(): Promise<{ readonly platform: PlatformServer; readonly dataDir: string }> {
	const base = await mkdtemp(join(tmpdir(), "acoder-maintenance-test-"));
	dirsToRemove.push(base);
	const dataDir = join(base, "data");
	const platform = await startPlatform({
		dataDir,
		configDir: join(base, "config"),
		port: 0,
		reach: false,
	});
	platforms.push(platform);
	return { platform, dataDir };
}

async function jsonFetch<T>(
	platform: PlatformServer,
	path: string,
	method: string,
	body?: unknown,
): Promise<{ status: number; body: T }> {
	const response = await platformFetch(platform, path, {
		method,
		...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
	});
	const text = await response.text();
	let parsed: unknown = null;
	if (text !== "") {
		try {
			parsed = JSON.parse(text);
		} catch {
			parsed = text;
		}
	}
	return { status: response.status, body: parsed as T };
}

describe("backup/restore and secrets vault", () => {
	it("creates a snapshot, restores user files and deletes the snapshot", async () => {
		const { platform, dataDir } = await start();
		await writeFile(join(dataDir, "marker.txt"), "before");
		await writeFile(join(dataDir, "people.json"), JSON.stringify({ people: [{ id: "p1", name: "Ada" }] }));

		const created = await jsonFetch<{ backup: { id: string; entries: string[]; files: number } }>(
			platform,
			"/api/backup/create",
			"POST",
			{},
		);
		expect(created.status).toBe(200);
		expect(created.body.backup.entries).toContain("marker.txt");
		expect(created.body.backup.entries).toContain("people.json");
		expect(created.body.backup.entries).not.toContain("server.json");
		expect(created.body.backup.files).toBeGreaterThan(0);

		const listed = await jsonFetch<{ backups: { id: string }[] }>(platform, "/api/backup/list", "GET");
		expect(listed.body.backups.map((backup) => backup.id)).toEqual([created.body.backup.id]);

		await writeFile(join(dataDir, "marker.txt"), "after");
		await writeFile(join(dataDir, "people.json"), "{}");
		const restored = await jsonFetch<{ restored: string; files: number }>(platform, "/api/backup/restore", "POST", {
			id: created.body.backup.id,
		});
		expect(restored.status).toBe(200);
		expect(restored.body.restored).toBe(created.body.backup.id);
		expect(await readFile(join(dataDir, "marker.txt"), "utf8")).toBe("before");
		expect(JSON.parse(await readFile(join(dataDir, "people.json"), "utf8"))).toEqual({
			people: [{ id: "p1", name: "Ada" }],
		});

		await jsonFetch(platform, `/api/backup/${created.body.backup.id}`, "DELETE");
		expect((await jsonFetch<{ backups: unknown[] }>(platform, "/api/backup/list", "GET")).body.backups).toEqual([]);
		expect((await jsonFetch(platform, "/api/backup/restore", "POST", { id: "missing" })).status).toBe(404);
	}, 120_000);

	it("encrypts secrets at rest, lists them without values and supports reveal/delete", async () => {
		const { platform, dataDir } = await start();
		const put = await jsonFetch<{ name: string; updatedAt: number }>(
			platform,
			"/api/secrets/cloudflare-token",
			"PUT",
			{
				value: "super-secret-token",
			},
		);
		expect(put.status).toBe(200);
		expect(put.body.name).toBe("cloudflare-token");

		const listed = await jsonFetch<{ secrets: { name: string; updatedAt: number }[] }>(
			platform,
			"/api/secrets",
			"GET",
		);
		expect(listed.body.secrets).toEqual([expect.objectContaining({ name: "cloudflare-token" })]);
		expect(JSON.stringify(listed.body)).not.toContain("super-secret-token");

		const rawVault = await readFile(join(dataDir, "secrets.json"), "utf8");
		expect(rawVault).not.toContain("super-secret-token");
		expect(JSON.parse(rawVault)).toMatchObject({
			version: 1,
			secrets: { "cloudflare-token": { iv: expect.any(String) } },
		});

		const revealed = await jsonFetch<{ name: string; value: string }>(
			platform,
			"/api/secrets/cloudflare-token",
			"GET",
		);
		expect(revealed.status).toBe(200);
		expect(revealed.body).toMatchObject({ name: "cloudflare-token", value: "super-secret-token" });

		await jsonFetch(platform, "/api/secrets/cloudflare-token", "PUT", { value: "rotated-token" });
		expect((await jsonFetch<{ value: string }>(platform, "/api/secrets/cloudflare-token", "GET")).body.value).toBe(
			"rotated-token",
		);

		expect((await jsonFetch(platform, "/api/secrets/cloudflare-token", "DELETE")).status).toBe(200);
		expect((await jsonFetch(platform, "/api/secrets/cloudflare-token", "GET")).status).toBe(404);
	}, 120_000);
});
