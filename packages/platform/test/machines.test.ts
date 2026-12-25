import { afterEach, describe, expect, it } from "vitest";
import { type PlatformHarness, startPlatformHarness } from "./harness.ts";

const harnesses: PlatformHarness[] = [];
afterEach(async () => {
	for (const harness of harnesses.splice(0)) await harness.close();
});

describe("machines and port forwards", () => {
	it("registers machine environments with ticks and exposes forwarded ports as loopback URLs", async () => {
		const harness = await startPlatformHarness();
		harnesses.push(harness);
		const initial = await harness.json<{ machines: { id: string; kind: string; ticks: { see: boolean } }[] }>(
			"/api/machines",
		);
		expect(initial.status).toBe(200);
		expect(initial.body.machines).toEqual([
			expect.objectContaining({ id: "local", kind: "local", ticks: { see: true, use: true, work: true } }),
		]);

		const created = await harness.json<{ machine: { id: string; name: string; kind: string; host: string } }>(
			"/api/machines",
			"POST",
			{
				name: "Build box",
				kind: "ssh",
				host: "builder.lan",
				user: "dev",
				port: 22,
			},
		);
		expect(created.status).toBe(200);
		const id = created.body.machine.id;
		const ticks = await harness.json<{ ticks: { see: boolean; use: boolean; work: boolean } }>(
			`/api/machines/${id}/ticks`,
			"PUT",
			{
				use: false,
				work: false,
			},
		);
		expect(ticks.body.ticks).toEqual({ see: true, use: false, work: false });

		const forward = await harness.json<{
			forward: { id: string; localPort: number; url: string; remotePort: number };
		}>("/api/forwards", "POST", { machine: id, remotePort: 3000 });
		expect(forward.status).toBe(200);
		expect(forward.body.forward.remotePort).toBe(3000);
		expect(forward.body.forward.url).toBe(`http://127.0.0.1:${forward.body.forward.localPort}`);
		const listed = await harness.json<{ forwards: { id: string }[] }>(
			`/api/forwards?machine=${encodeURIComponent(id)}`,
		);
		expect(listed.body.forwards.map((entry) => entry.id)).toEqual([forward.body.forward.id]);
		const toggled = await harness.json<{ forward: { enabled: boolean } }>(
			`/api/forwards/${forward.body.forward.id}/toggle`,
			"POST",
			{ enabled: false },
		);
		expect(toggled.body.forward.enabled).toBe(false);
		await harness.json(`/api/forwards/${forward.body.forward.id}`, "DELETE");
		await harness.json(`/api/machines/${id}`, "DELETE");
		expect((await harness.json<{ machines: { id: string }[] }>("/api/machines")).body.machines).toHaveLength(1);
	}, 120_000);
});
