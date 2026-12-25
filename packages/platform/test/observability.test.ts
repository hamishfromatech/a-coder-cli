import { mkdtemp, readFile, rm } from "node:fs/promises";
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
	const base = await mkdtemp(join(tmpdir(), "acoder-observability-test-"));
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

describe("observability", () => {
	it("reports status, platform logs, applies and exports a diagnostics bundle", async () => {
		const { platform, dataDir } = await start();
		const status = await jsonFetch<{
			app: { name: string; version: string };
			process: { pid: number; node: string };
			telemetry: { enabled: boolean };
		}>(platform, "/api/observability/status", "GET");
		expect(status.status).toBe(200);
		expect(status.body.app.name).toBe("a-coder");
		expect(status.body.process.pid).toBe(process.pid);
		expect(status.body.telemetry.enabled).toBe(false);

		const logs = await jsonFetch<{ lines: string[]; files: { name: string }[] }>(
			platform,
			"/api/observability/logs?lines=50",
			"GET",
		);
		expect(logs.body.files.some((file) => file.name === "platform.log")).toBe(true);
		expect(logs.body.lines.some((line) => line.includes("server started"))).toBe(true);

		const diagnostics = await jsonFetch<{
			generatedAt: number;
			status: { app: { name: string } };
			logs: string[];
			telemetry: { enabled: boolean };
		}>(platform, "/api/observability/diagnostics", "GET");
		expect(diagnostics.body.status.app.name).toBe("a-coder");
		expect(diagnostics.body.logs.some((line) => line.includes("server started"))).toBe(true);
		expect(diagnostics.body.telemetry.enabled).toBe(false);

		const exported = await jsonFetch<{ file: string; bytes: number; generatedAt: number }>(
			platform,
			"/api/observability/diagnostics/export",
			"POST",
			{},
		);
		expect(exported.status).toBe(200);
		expect(exported.body.file).toContain(join(dataDir, "diagnostics"));
		expect(exported.body.bytes).toBeGreaterThan(100);
		const written = JSON.parse(await readFile(exported.body.file, "utf8")) as {
			status: { app: { name: string } };
			logs: string[];
		};
		expect(written.status.app.name).toBe("a-coder");
		expect(written.logs.some((line) => line.includes("server started"))).toBe(true);

		const applies = await jsonFetch<{ lastApply: unknown; applyLines: string[] }>(
			platform,
			"/api/observability/applies",
			"GET",
		);
		expect(applies.body.lastApply).toBeNull();
		expect(applies.body.applyLines).toEqual([]);
	}, 120_000);

	it("keeps telemetry disabled until opted in, then records local events only", async () => {
		const { platform, dataDir } = await start();
		const blocked = await jsonFetch<{ accepted: boolean; reason: string }>(
			platform,
			"/api/observability/telemetry/events",
			"POST",
			{ event: "desktop.started", properties: { version: "1" } },
		);
		expect(blocked.status).toBe(200);
		expect(blocked.body).toEqual({ accepted: false, reason: "telemetry disabled" });

		const enabled = await jsonFetch<{ enabled: boolean }>(platform, "/api/observability/telemetry", "PUT", {
			enabled: true,
		});
		expect(enabled.body.enabled).toBe(true);
		expect(JSON.parse(await readFile(join(dataDir, "telemetry.json"), "utf8"))).toMatchObject({ enabled: true });

		const accepted = await jsonFetch<{ accepted: boolean; event: string; at: number }>(
			platform,
			"/api/observability/telemetry/events",
			"POST",
			{ event: "apply.completed", properties: { steps: 4 } },
		);
		expect(accepted.status).toBe(200);
		expect(accepted.body).toMatchObject({ accepted: true, event: "apply.completed" });
		const events = await jsonFetch<{ enabled: boolean; events: { event: string; properties: { steps: number } }[] }>(
			platform,
			"/api/observability/telemetry/events",
			"GET",
		);
		expect(events.body.enabled).toBe(true);
		expect(events.body.events).toEqual([
			expect.objectContaining({ event: "apply.completed", properties: { steps: 4 } }),
		]);
		const raw = await readFile(join(dataDir, "telemetry", "events.jsonl"), "utf8");
		expect(raw).toContain("apply.completed");

		await jsonFetch(platform, "/api/observability/telemetry", "PUT", { enabled: false });
		const offAgain = await jsonFetch<{ accepted: boolean }>(platform, "/api/observability/telemetry/events", "POST", {
			event: "ignored",
		});
		expect(offAgain.body.accepted).toBe(false);
	}, 120_000);
});
