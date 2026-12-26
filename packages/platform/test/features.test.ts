import { afterEach, describe, expect, it } from "vitest";
import { type PlatformHarness, startPlatformHarness } from "./harness.ts";

const harnesses: PlatformHarness[] = [];
afterEach(async () => {
	for (const harness of harnesses.splice(0)) await harness.close();
});

describe("fork feature catalogue", () => {
	it("lists migration targets in order and persists optional switches", async () => {
		const harness = await startPlatformHarness();
		harnesses.push(harness);
		const listed = await harness.json<{
			features: { id: string; order: number; enabled: boolean; target: string }[];
		}>("/api/features");
		expect(listed.status).toBe(200);
		expect(listed.body.features.map((feature) => feature.id)).toEqual([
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
		]);
		expect(listed.body.features.every((feature) => feature.enabled && feature.target === "plugin")).toBe(true);
		const migrated = listed.body.features.filter((feature) => (feature as { migrated?: boolean }).migrated === true);
		expect(migrated.map((feature) => feature.id)).toEqual([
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
		]);

		const toggled = await harness.json<{ feature: { id: string; enabled: boolean } }>("/api/features/voice", "PUT", {
			enabled: false,
		});
		expect(toggled.status).toBe(200);
		expect(toggled.body.feature).toMatchObject({ id: "voice", enabled: false });
		const again = await harness.json<{ features: { id: string; enabled: boolean }[] }>("/api/features");
		expect(again.body.features.find((feature) => feature.id === "voice")?.enabled).toBe(false);
		expect((await harness.json("/api/features/nope", "PUT", { enabled: false })).status).toBe(404);
	}, 120_000);
});
