import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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

type TaskSnapshot = {
	readonly subAgents: readonly unknown[];
	readonly backgroundProcesses: readonly unknown[];
	readonly workflowRuns: readonly unknown[];
};

const EMPTY_SNAPSHOT: TaskSnapshot = { subAgents: [], backgroundProcesses: [], workflowRuns: [] };

describe("workflows plugin API", () => {
	it("serves a project's task snapshot and drives its session's task actions", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-workflows-api-"));
		const repo = join(base, "repo");
		const dataDir = join(base, "data");
		const session = "tasks-s1";
		await mkdir(repo, { recursive: true });
		await mkdir(join(dataDir, "sessions"), { recursive: true });
		// A session transcript whose `session` header names the project directory the panel sits in.
		await writeFile(
			join(dataDir, "sessions", `${session}.jsonl`),
			`${JSON.stringify({
				type: "session",
				version: 3,
				id: session,
				timestamp: new Date().toISOString(),
				cwd: repo,
			})}\n`,
		);
		await writeFile(join(dataDir, "sessions", `${session}.json`), `${JSON.stringify({ cwd: repo }, null, 2)}\n`);
		const platform = await startPlatform({
			dataDir,
			configDir: join(base, "config"),
			port: 0,
			reach: false,
			cron: false,
			session: { cwd: repo, agentDir: join(base, "agent"), faux: true, durable: true },
		});
		platforms.push(platform);

		// A project with no session yet reports nothing running and starts no worker to find that out.
		const unmatched = await jsonFetch<{ session: string | null; tasks: TaskSnapshot }>(
			platform,
			`/api/tasks?cwd=${encodeURIComponent(join(base, "no-session-here"))}`,
			"GET",
		);
		expect(unmatched.session).toBeNull();
		expect(unmatched.tasks).toEqual(EMPTY_SNAPSHOT);

		// The project resolves to the newest transcript whose working directory is that project.
		const snapshot = await jsonFetch<{ session: string; tasks: TaskSnapshot }>(
			platform,
			`/api/tasks?cwd=${encodeURIComponent(repo)}`,
			"GET",
		);
		expect(snapshot.session).toBe(session);
		expect(snapshot.tasks).toEqual(EMPTY_SNAPSHOT);

		// A session id addresses the same snapshot directly, and the session's own route agrees.
		const bySession = await jsonFetch<{ session: string; tasks: TaskSnapshot }>(
			platform,
			`/api/tasks?session=${encodeURIComponent(session)}`,
			"GET",
		);
		expect(bySession.session).toBe(session);
		expect(bySession.tasks).toEqual(EMPTY_SNAPSHOT);
		const sessionTasks = await jsonFetch<TaskSnapshot>(
			platform,
			`/api/sessions/${encodeURIComponent(session)}/tasks`,
			"GET",
		);
		expect(sessionTasks).toEqual(EMPTY_SNAPSHOT);

		// Unknown ids report what the actions did instead of inventing work: nothing to stop or drop.
		const stopped = await jsonFetch<{ stopped: boolean }>(
			platform,
			`/api/sessions/${encodeURIComponent(session)}/workflow-runs/nope/stop`,
			"POST",
		);
		expect(stopped.stopped).toBe(false);
		const removed = await jsonFetch<{ removed: boolean }>(
			platform,
			`/api/sessions/${encodeURIComponent(session)}/subagents/nope`,
			"DELETE",
		);
		expect(removed.removed).toBe(false);

		// Killing or rerunning a sub-agent the session does not know is a bad request, not a silent success.
		const killed = await platformFetch(platform, `/api/sessions/${encodeURIComponent(session)}/subagents/nope/kill`, {
			method: "POST",
		});
		expect(killed.status).toBe(400);
		expect(await killed.text()).toContain("Unknown sub-agent");
		const rerun = await platformFetch(platform, `/api/sessions/${encodeURIComponent(session)}/subagents/nope/rerun`, {
			method: "POST",
		});
		expect(rerun.status).toBe(400);
		expect(await rerun.text()).toContain("Unknown sub-agent");

		// The snapshot route needs a project or a session to resolve.
		const missing = await platformFetch(platform, "/api/tasks", { method: "GET" });
		expect(missing.status).toBe(400);

		await rm(base, { recursive: true, force: true });
	}, 120_000);
});
