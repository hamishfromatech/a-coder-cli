import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type PlatformServer, platformFetch, startPlatform } from "../src/index.ts";

const platforms: PlatformServer[] = [];

afterEach(async () => {
	for (const platform of platforms.splice(0)) await platform.close();
});

async function jsonFetch<T>(platform: PlatformServer, path: string, method: string, body?: unknown): Promise<T> {
	const response = await platformFetch(platform, path, {
		method,
		...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
	});
	const text = await response.text();
	if (response.status >= 400) throw new Error(`${response.status}: ${text}`);
	return (text === "" ? null : JSON.parse(text)) as T;
}

describe("cron plugin API", () => {
	it("creates, updates, versions, restores and deletes scheduled jobs through platform routes", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-cron-api-"));
		const cwd = join(base, "workspace");
		const agentDir = join(base, "agent");
		await mkdir(cwd, { recursive: true });
		await mkdir(agentDir, { recursive: true });
		const platform = await startPlatform({
			dataDir: join(base, "data"),
			configDir: join(base, "config"),
			port: 0,
			reach: false,
			cron: false,
			session: { cwd, agentDir, faux: true, durable: true },
		});
		platforms.push(platform);

		const created = await jsonFetch<{ job: { id: string; name: string; cwd: string; revision: number } }>(
			platform,
			"/api/cron/jobs",
			"POST",
			{
				job: {
					name: "Nightly",
					prompt: "check the build",
					schedule: { kind: "every", minutes: 120 },
					cwd,
					variables: [{ name: "branch", value: "main" }],
				},
			},
		);
		expect(created.job).toMatchObject({ name: "Nightly", cwd, revision: 1 });
		const id = created.job.id;

		const listed = await jsonFetch<{ jobs: { id: string; name: string; nextRunAt?: number }[] }>(
			platform,
			"/api/cron/jobs",
			"GET",
		);
		expect(listed.jobs).toEqual([expect.objectContaining({ id, name: "Nightly" })]);
		expect(typeof listed.jobs[0]!.nextRunAt).toBe("number");

		const updated = await jsonFetch<{ job: { name: string; prompt: string; enabled: boolean; revision: number } }>(
			platform,
			`/api/cron/jobs/${id}`,
			"PATCH",
			{ name: "Nightly build", prompt: "check the release build", enabled: false },
		);
		expect(updated.job).toMatchObject({
			name: "Nightly build",
			prompt: "check the release build",
			enabled: false,
			revision: 2,
		});
		const revisions = await jsonFetch<{ revisions: { id: string; revision: number; reason: string }[] }>(
			platform,
			`/api/cron/jobs/${id}/revisions`,
			"GET",
		);
		expect(revisions.revisions.map((entry) => entry.reason)).toEqual(["update", "create"]);
		const restored = await jsonFetch<{ job: { name: string; enabled: boolean; revision: number } }>(
			platform,
			`/api/cron/jobs/${id}/restore`,
			"POST",
			{ revisionId: revisions.revisions[1]!.id },
		);
		expect(restored.job).toMatchObject({ name: "Nightly", enabled: true, revision: 3 });

		// Run now executes a durable session worker and records a structured run.
		await jsonFetch<{ job: { enabled: boolean } }>(platform, `/api/cron/jobs/${id}`, "PATCH", { enabled: true });
		const run = await jsonFetch<{ runId: string }>(platform, `/api/cron/jobs/${id}/run`, "POST", {
			variables: { branch: "release" },
		});
		expect(run.runId).toMatch(/^run_/);
		let runs: { id: string; status: string; summary?: string; trigger: string; sessionFile?: string }[] = [];
		for (let attempt = 0; attempt < 100; attempt += 1) {
			runs = (
				await jsonFetch<{ runs: typeof runs }>(platform, `/api/cron/runs?jobId=${encodeURIComponent(id)}`, "GET")
			).runs;
			if (runs[0]?.status !== "running") break;
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		expect(runs[0]).toMatchObject({ id: run.runId, status: "ok", trigger: "manual" });
		expect(runs[0]!.summary).toContain("Echo:");
		expect(runs[0]!.sessionFile).toContain("cron-");
		const afterRun = await jsonFetch<{ jobs: { id: string; lastStatus?: string }[] }>(
			platform,
			"/api/cron/jobs",
			"GET",
		);
		expect(afterRun.jobs.find((job) => job.id === id)?.lastStatus).toBe("ok");

		await jsonFetch(platform, `/api/cron/jobs/${id}`, "DELETE");
		const empty = await jsonFetch<{ jobs: unknown[] }>(platform, "/api/cron/jobs", "GET");
		expect(empty.jobs).toEqual([]);
		await rm(base, { recursive: true, force: true });
	}, 180_000);
});
