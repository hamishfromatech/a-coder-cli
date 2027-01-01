import { mkdir, mkdtemp, readdir, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type PlatformServer, platformFetch, startPlatform } from "../src/index.ts";

const platforms: PlatformServer[] = [];

afterEach(async () => {
	for (const platform of platforms.splice(0)) await platform.close();
});

type RecordRow = { readonly id: string; readonly at: string; readonly action: string; readonly detail: string };
type ThingRow = {
	readonly id: string;
	readonly workspace: string;
	readonly kind: string;
	readonly name: string;
	readonly data: string;
};

async function jsonOf<T>(response: Response): Promise<T> {
	const text = await response.text();
	if (!response.ok) throw new Error(`HTTP ${response.status}: ${text}`);
	return JSON.parse(text) as T;
}

async function createWorkspace(platform: PlatformServer, cwd: string): Promise<string> {
	const response = await platformFetch(platform, "/api/things/workspaces", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ kind: "acoder.coding.project", name: "Cron Project", cwd }),
	});
	const created = await jsonOf<{ id: string }>(response);
	return created.id;
}

async function createCronJob(
	platform: PlatformServer,
	workspaceId: string,
	name: string,
	data: unknown,
): Promise<string> {
	const response = await platformFetch(platform, `/api/things/workspaces/${encodeURIComponent(workspaceId)}/things`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			kind: "acoder.cron.job",
			name,
			data: typeof data === "string" ? data : JSON.stringify(data),
		}),
	});
	const created = await jsonOf<{ id: string }>(response);
	return created.id;
}

async function recordsOf(platform: PlatformServer, id: string): Promise<RecordRow[]> {
	return jsonOf<RecordRow[]>(await platformFetch(platform, `/api/things/${encodeURIComponent(id)}/records`));
}

async function thingOf(platform: PlatformServer, id: string): Promise<ThingRow> {
	const found = await jsonOf<{ found: boolean; row?: ThingRow }>(
		await platformFetch(platform, `/api/things/things/${encodeURIComponent(id)}`),
	);
	if (!found.found || found.row === undefined) throw new Error(`thing ${id} not found`);
	return found.row;
}

async function waitFor<T>(probe: () => Promise<T | undefined>, timeoutMs = 8000): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	let last: unknown;
	while (Date.now() < deadline) {
		try {
			const value = await probe();
			if (value !== undefined) return value;
		} catch (error) {
			last = error;
		}
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
	throw new Error(`timed out waiting for condition${last === undefined ? "" : `: ${String(last)}`}`);
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("cron scheduler", () => {
	it("fires due cron job things as durable sessions, records history and respects paused jobs", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-cron-test-"));
		const cwd = join(base, "workspace");
		const agentDir = join(base, "agent");
		await mkdir(cwd, { recursive: true });
		await mkdir(agentDir, { recursive: true });
		const platform = await startPlatform({
			dataDir: join(base, "data"),
			configDir: join(base, "config"),
			port: 0,
			reach: false,
			cron: { tickMs: 20 },
			session: { cwd, agentDir, faux: true },
		});
		platforms.push(platform);

		const workspaceId = await createWorkspace(platform, cwd);
		const jobId = await createCronJob(platform, workspaceId, "Nightly report", {
			prompt: "say the scheduled thing",
			schedule: { kind: "every", minutes: 30 },
			enabled: true,
			nextRunAt: Date.now() - 1000,
			model: "faux/faux-2",
		});
		const pausedId = await createCronJob(platform, workspaceId, "Paused job", {
			prompt: "must never run",
			schedule: { kind: "every", minutes: 30 },
			enabled: false,
			nextRunAt: Date.now() - 1000,
		});
		const eventId = await createCronJob(platform, workspaceId, "Event job", {
			prompt: "event driven",
			schedule: { kind: "event", trigger: "turn_end" },
			enabled: true,
		});
		const malformedId = await createCronJob(platform, workspaceId, "Malformed job", "{not json");

		const finished = await waitFor(async () => {
			const records = await recordsOf(platform, jobId);
			return records.some((row) => row.action === "cron.run") ? records : undefined;
		});
		expect(finished.map((row) => row.action)).toEqual(["cron.run.started", "cron.run"]);
		const started = finished[0]!;
		const done = finished[1]!;
		expect(started.detail).toContain("every 30m");
		const sessionMatch = /session (cron-[^ ]+)/.exec(started.detail);
		expect(sessionMatch).not.toBeNull();
		const sessionId = sessionMatch![1]!;
		expect(done.detail.startsWith(`ok · model faux/faux-2 · `)).toBe(true);
		expect(done.detail).toContain(`session ${sessionId}`);
		expect(done.detail).toContain("Echo:");
		expect(done.detail).toContain("say the scheduled thing");

		const job = JSON.parse((await thingOf(platform, jobId)).data) as Record<string, unknown>;
		expect(job.lastStatus).toBe("ok");
		expect(job.lastModel).toBe("faux/faux-2");
		expect(job.lastSessionId).toBe(sessionId);
		expect(job.lastError).toBeUndefined();
		expect(typeof job.lastRunAt).toBe("number");
		expect(job.nextRunAt as number).toBeGreaterThan(Date.now() + 25 * 60_000);
		expect(String(job.lastSummary)).toContain("Echo:");

		const sessionFile = join(base, "data", "sessions", `${sessionId}.jsonl`);
		const fileText = await readFile(sessionFile, "utf8");
		expect(fileText).toContain("say the scheduled thing");
		expect(fileText).toContain("Echo:");
		const durableStore = await stat(join(base, "data", "sessions", "durable-stores", `${sessionId}.sqlite`));
		expect(durableStore.isFile()).toBe(true);
		const info = await jsonOf<{ model: string; cwd: string }>(
			await platformFetch(platform, `/api/sessions/${encodeURIComponent(sessionId)}/info`),
		);
		expect(info.model).toBe("faux/faux-2");
		expect(info.cwd).toBe(cwd);

		// Paused, event-driven and malformed jobs never fire and never spawn sessions.
		await delay(120);
		expect(await recordsOf(platform, pausedId)).toEqual([]);
		expect(await recordsOf(platform, eventId)).toEqual([]);
		expect(await recordsOf(platform, malformedId)).toEqual([]);
		const sessionFiles = (await readdir(join(base, "data", "sessions"))).filter((name) => name.endsWith(".jsonl"));
		expect(sessionFiles).toEqual([`${sessionId}.jsonl`]);
	});

	it("disables one-shot jobs after a run and fires jobs whose run time passed while the server was down", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-cron-restart-test-"));
		const cwd = join(base, "workspace");
		const agentDir = join(base, "agent");
		await mkdir(cwd, { recursive: true });
		await mkdir(agentDir, { recursive: true });
		const options = {
			dataDir: join(base, "data"),
			configDir: join(base, "config"),
			port: 0,
			reach: false as const,
			cron: { tickMs: 20 },
			session: { cwd, agentDir, faux: true },
		};
		let platform = await startPlatform(options);
		platforms.push(platform);
		const workspaceId = await createWorkspace(platform, cwd);

		const onceId = await createCronJob(platform, workspaceId, "One shot", {
			prompt: "one shot task",
			schedule: { kind: "once", at: Date.now() - 50 },
			enabled: true,
		});
		await waitFor(async () => {
			const records = await recordsOf(platform, onceId);
			return records.some((row) => row.action === "cron.run") ? records : undefined;
		});
		const onceData = JSON.parse((await thingOf(platform, onceId)).data) as Record<string, unknown>;
		expect(onceData.enabled).toBe(false);
		expect(onceData.nextRunAt).toBeUndefined();
		expect(onceData.lastStatus).toBe("ok");
		await delay(100);
		expect((await recordsOf(platform, onceId)).length).toBe(2);

		const restartId = await createCronJob(platform, workspaceId, "After restart", {
			prompt: "survive the restart",
			schedule: { kind: "every", minutes: 5 },
			enabled: true,
			nextRunAt: Date.now() + 400,
		});
		await delay(120);
		expect(await recordsOf(platform, restartId)).toEqual([]);
		await platform.close();
		platforms.pop();

		await delay(400);
		platform = await startPlatform(options);
		platforms.push(platform);
		const restarted = await waitFor(async () => {
			const records = await recordsOf(platform, restartId);
			return records.some((row) => row.action === "cron.run") ? records : undefined;
		});
		expect(restarted[0]!.action).toBe("cron.run.started");
		expect(restarted[1]!.detail.startsWith("ok · ")).toBe(true);
		const restartData = JSON.parse((await thingOf(platform, restartId)).data) as Record<string, unknown>;
		expect(restartData.lastStatus).toBe("ok");
		expect(restartData.nextRunAt as number).toBeGreaterThan(Date.now());
	});
});

describe("session-bound triggers", () => {
	it("runs a job that belongs to a session in that session, not in a session of its own", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-cron-bound-"));
		const cwd = join(base, "workspace");
		const agentDir = join(base, "agent");
		await mkdir(cwd, { recursive: true });
		await mkdir(agentDir, { recursive: true });
		const platform = await startPlatform({
			dataDir: join(base, "data"),
			configDir: join(base, "config"),
			port: 0,
			reach: false,
			cron: { tickMs: 20 },
			session: { cwd, agentDir, faux: true },
		});
		platforms.push(platform);

		const workspaceId = await createWorkspace(platform, cwd);
		// The session the schedule belongs to.
		const turn = await platformFetch(platform, "/api/sessions/bound-session/turn", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ prompt: "hello" }),
		});
		expect(turn.status).toBe(200);

		const jobId = await createCronJob(platform, workspaceId, "Bound trigger", {
			prompt: "the scheduled thing",
			schedule: { kind: "every", minutes: 30 },
			enabled: true,
			nextRunAt: Date.now() - 1000,
			sessionId: "bound-session",
		});

		const records = await waitFor(async () => {
			const rows = await recordsOf(platform, jobId);
			return rows.some((row) => row.action === "cron.run") ? rows : undefined;
		});
		const [started, done] = records as [RecordRow, RecordRow];
		expect(started.detail).toContain("session bound-session");
		expect(started.detail).not.toContain("session cron-");
		expect(done.action).toBe("cron.run");
		// The job keeps its binding, so a later fire goes to the same session.
		const job = await thingOf(platform, jobId);
		expect((JSON.parse(job.data) as { sessionId?: string }).sessionId).toBe("bound-session");
	});
});
