import { afterEach, describe, expect, it } from "vitest";
import { type PlatformHarness, startPlatformHarness } from "./harness.ts";

const harnesses: PlatformHarness[] = [];

afterEach(async () => {
	for (const harness of harnesses.splice(0)) await harness.close();
});

describe("platform test harness and topology", () => {
	it("starts every built-in plugin and reaches the core surface in one topology", async () => {
		const harness = await startPlatformHarness();
		harnesses.push(harness);
		expect(Date.now() - harness.startedAt).toBeLessThan(120_000);

		const health = await fetch(new URL("/health", harness.platform.info.url));
		expect(health.status).toBe(200);
		expect(await health.json()).toEqual({ ok: true, service: "a-coder-platform" });

		const plugins = await harness.json<{ plugins: { loaded: string[] } }>("/api/control/plugins");
		expect(plugins.status).toBe(200);
		expect(plugins.body.plugins.loaded).toEqual(
			expect.arrayContaining([
				"control",
				"documents",
				"hello",
				"maintenance",
				"observability",
				"reach",
				"session",
				"signin",
				"things",
				"web",
				"widgets",
			]),
		);

		const status = await harness.json<{ app: { name: string }; dataDir: string }>("/api/observability/status");
		expect(status.status).toBe(200);
		expect(status.body.app.name).toBe("a-coder");
		const facets = await harness.json<{ plugins: { name: string }[] }>("/api/web/facets");
		expect(facets.body.plugins.map((plugin) => plugin.name)).toContain("hello");
		const widgets = await harness.json<unknown[]>(`/api/widgets?workspace=${encodeURIComponent(harness.workspace)}`);
		expect(widgets.status).toBe(200);
		expect(widgets.body).toEqual([]);
	}, 120_000);

	it("keeps a small operation bench within a generous latency budget", async () => {
		const harness = await startPlatformHarness({}, "Bench");
		harnesses.push(harness);
		const start = Date.now();
		const reads = await Promise.all(
			Array.from({ length: 10 }, () => harness.json<{ app: { name: string } }>("/api/observability/status")),
		);
		for (const read of reads) {
			expect(read.status).toBe(200);
			expect(read.body.app.name).toBe("a-coder");
		}
		const elapsed = Date.now() - start;
		expect(elapsed).toBeLessThan(10_000);

		const created = await harness.json<{ widget: { id: string }; version: number }>("/api/widgets", "POST", {
			workspace: harness.workspace,
			name: "Bench widget",
			html: "<!doctype html><p>bench</p>",
		});
		expect(created.status).toBe(200);
		expect(created.body.version).toBe(1);
	}, 120_000);
});
