import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type PlatformServer, platformFetch, startPlatform } from "../src/index.ts";

const platforms: PlatformServer[] = [];

afterEach(async () => {
	for (const platform of platforms.splice(0)) await platform.close();
});

async function tempBase(): Promise<{
	readonly base: string;
	readonly dataDir: string;
	readonly configDir: string;
	readonly cwd: string;
	readonly agentDir: string;
}> {
	const base = await mkdtemp(join(tmpdir(), "acoder-session-test-"));
	const cwd = join(base, "workspace");
	const agentDir = join(base, "agent");
	const { mkdir } = await import("node:fs/promises");
	await mkdir(cwd, { recursive: true });
	await mkdir(agentDir, { recursive: true });
	return { base, dataDir: join(base, "data"), configDir: join(base, "config"), cwd, agentDir };
}

describe("session worker", () => {
	it("rewinds a platform session to a chosen user message without touching another session", async () => {
		const dirs = await tempBase();
		const platform = await startPlatform({
			dataDir: dirs.dataDir,
			configDir: dirs.configDir,
			port: 0,
			reach: false as const,
			session: { cwd: dirs.cwd, agentDir: dirs.agentDir, faux: true },
		});
		platforms.push(platform);

		const turn = (id: string, prompt: string) =>
			platformFetch(platform, `/api/sessions/${id}/turn`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ prompt }),
			});

		for (const [id, prompt] of [
			["first", "first prompt"],
			["second", "hi"],
		] as const) {
			const response = await turn(id, prompt);
			expect(response.status).toBe(200);
		}
		await turn("first", "second prompt in first session");
		await turn("second", "second prompt in second session");

		// Rewind the second session back to its first user message; the first session must stay untouched.
		const rewind = await platformFetch(platform, "/api/sessions/second/rewind", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ ordinal: 0 }),
		});
		expect(rewind.status).toBe(200);
		expect(await rewind.json()).toMatchObject({ text: "hi", messages: 0 });

		const secondBefore = await (await platformFetch(platform, "/api/sessions/second/transcript")).json();
		expect(secondBefore).toEqual([]);
		const firstAfter = await (await platformFetch(platform, "/api/sessions/first/transcript")).json();
		expect(firstAfter).toEqual([
			{ role: "user", text: "first prompt" },
			{ role: "assistant", text: "Echo: first prompt" },
			{ role: "user", text: "second prompt in first session" },
			{ role: "assistant", text: "Echo: second prompt in first session" },
		]);

		const retried = await turn("second", "hi retried");
		expect(retried.status).toBe(200);
		expect(await retried.json()).toMatchObject({ reply: "Echo: hi retried", messages: 2 });
		const secondAfter = await (await platformFetch(platform, "/api/sessions/second/transcript")).json();
		expect(secondAfter).toEqual([
			{ role: "user", text: "hi retried" },
			{ role: "assistant", text: "Echo: hi retried" },
		]);
	});

	it("runs an AgentSession turn in a worker, keeps the JSONL transcript, and resumes after a server restart", async () => {
		const dirs = await tempBase();
		const options = {
			dataDir: dirs.dataDir,
			configDir: dirs.configDir,
			port: 0,
			reach: false as const,
			session: { cwd: dirs.cwd, agentDir: dirs.agentDir, faux: true },
		};
		let platform = await startPlatform(options);
		platforms.push(platform);

		const first = await platformFetch(platform, "/api/sessions/s1/turn", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ prompt: "hello worker" }),
		});
		expect(first.status).toBe(200);
		const firstBody = (await first.json()) as {
			readonly reply: string;
			readonly messages: number;
			readonly sessionFile: string;
		};
		expect(firstBody.reply).toBe("Echo: hello worker");
		expect(firstBody.messages).toBe(2);
		expect(firstBody.sessionFile).toContain(join(dirs.dataDir, "sessions"));

		const fileText = await readFile(firstBody.sessionFile, "utf8");
		expect(fileText).toContain("hello worker");
		expect(fileText).toContain("Echo: hello worker");
		expect(fileText.trim().split("\n").length).toBeGreaterThanOrEqual(2);

		const transcript = await platformFetch(platform, "/api/sessions/s1/transcript");
		expect(transcript.status).toBe(200);
		const rows = (await transcript.json()) as { readonly role: string; readonly text: string }[];
		expect(rows).toEqual([
			{ role: "user", text: "hello worker" },
			{ role: "assistant", text: "Echo: hello worker" },
		]);

		const eventsResponse = await platformFetch(platform, "/api/sessions/s1/events?after=0");
		expect(eventsResponse.status).toBe(200);
		const eventRows = (await eventsResponse.json()) as { readonly seq: number; readonly event: string }[];
		expect(eventRows.length).toBeGreaterThan(0);
		const eventTypes = eventRows.map((row) => (JSON.parse(row.event) as { readonly type?: string }).type);
		expect(eventTypes).toContain("agent_start");
		expect(eventTypes).toContain("message_end");
		expect(eventTypes).toContain("agent_end");
		const lastSeq = eventRows[eventRows.length - 1]!.seq;
		const afterLast = await platformFetch(platform, `/api/sessions/s1/events?after=${lastSeq}`);
		expect(await afterLast.json()).toEqual([]);

		const listedSessions = await platformFetch(platform, "/api/sessions");
		expect(listedSessions.status).toBe(200);
		const summaries = (await listedSessions.json()) as {
			readonly id: string;
			readonly name: string;
			readonly cwd: string;
			readonly messageCount: number;
			readonly sessionFile: string;
		}[];
		expect(summaries).toHaveLength(1);
		expect(summaries[0]).toMatchObject({
			id: "s1",
			name: "hello worker",
			cwd: dirs.cwd,
		});
		expect(summaries[0]!.sessionFile.endsWith("/s1.jsonl")).toBe(true);
		expect(summaries[0]!.messageCount).toBeGreaterThanOrEqual(2);

		const renamed = await platformFetch(platform, "/api/sessions/s1/rename", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ name: "Renamed worker session" }),
		});
		expect(renamed.status).toBe(200);
		expect(await renamed.json()).toEqual({ renamed: true, id: "s1", name: "Renamed worker session" });
		const renamedList = (await (await platformFetch(platform, "/api/sessions")).json()) as {
			readonly id: string;
			readonly name: string;
		}[];
		expect(renamedList.find((row) => row.id === "s1")?.name).toBe("Renamed worker session");

		// A second session can be deleted independently.
		const secondTurn = await platformFetch(platform, "/api/sessions/s2/turn", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ prompt: "temporary" }),
		});
		expect(secondTurn.status).toBe(200);
		const deleted = await platformFetch(platform, "/api/sessions/s2", { method: "DELETE" });
		expect(deleted.status).toBe(200);
		expect(await deleted.json()).toEqual({ deleted: true, id: "s2" });
		const afterDelete = (await (await platformFetch(platform, "/api/sessions")).json()) as { readonly id: string }[];
		expect(afterDelete.map((row) => row.id)).toEqual(["s1"]);
		expect((await platformFetch(platform, "/api/sessions/s2", { method: "DELETE" })).status).toBe(404);
		const workerEntries = await readdir(join(dirs.dataDir, "workers", "session")).catch(() => []);
		expect(workerEntries.some((entry) => entry.includes("s2"))).toBe(false);

		const subdir = join(dirs.cwd, "second-workspace");
		await mkdir(subdir, { recursive: true });
		const prepared = await platformFetch(platform, "/api/sessions/prep1/prepare", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ cwd: subdir }),
		});
		expect(prepared.status).toBe(200);
		expect(await prepared.json()).toMatchObject({ prepared: true, id: "prep1" });
		const prepTurn = await platformFetch(platform, "/api/sessions/prep1/turn", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ prompt: "in subdir" }),
		});
		expect(prepTurn.status).toBe(200);
		const prepStatus = (await (await platformFetch(platform, "/api/sessions/prep1")).json()) as {
			readonly cwd: string;
		};
		expect(prepStatus.cwd).toBe(subdir);
		await platformFetch(platform, "/api/sessions/prep1", { method: "DELETE" });

		const createdWorkspace = await platformFetch(platform, "/api/things/workspaces", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				kind: "acoder.coding.project",
				name: "Second Workspace",
				private: false,
				cwd: subdir,
			}),
		});
		expect(createdWorkspace.status).toBe(200);
		const secondWorkspace = (await createdWorkspace.json()) as { readonly id: string };
		const preparedByWorkspace = await platformFetch(platform, "/api/sessions/prep2/prepare", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ workspaceId: secondWorkspace.id }),
		});
		expect(preparedByWorkspace.status).toBe(200);
		expect(await preparedByWorkspace.json()).toMatchObject({
			prepared: true,
			id: "prep2",
			workspaceId: secondWorkspace.id,
			cwd: subdir,
		});
		await platformFetch(platform, "/api/sessions/prep2/turn", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ prompt: "workspace turn" }),
		});
		const linkedList = (await (await platformFetch(platform, "/api/sessions")).json()) as {
			readonly id: string;
			readonly workspaceId?: string;
			readonly workspaceName?: string;
		}[];
		expect(linkedList.find((row) => row.id === "prep2")).toMatchObject({
			workspaceId: secondWorkspace.id,
			workspaceName: "Second Workspace",
		});
		await platformFetch(platform, "/api/sessions/prep2", { method: "DELETE" });

		const sourceDir = join(dirs.base, "engine-sessions", "project-a");
		await mkdir(sourceDir, { recursive: true });
		await writeFile(
			join(sourceDir, "legacy-file.jsonl"),
			`${JSON.stringify({
				type: "session",
				version: 3,
				id: "imported1",
				timestamp: new Date().toISOString(),
				cwd: subdir,
			})}
`,
		);
		const importedResponse = await platformFetch(platform, "/api/import/sessions", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ from: join(dirs.base, "engine-sessions") }),
		});
		expect(importedResponse.status).toBe(200);
		const importReport = (await importedResponse.json()) as {
			readonly imported: { readonly id: string; readonly workspaceId?: string }[];
			readonly skipped: readonly string[];
		};
		expect(importReport.imported).toEqual([
			expect.objectContaining({ id: "imported1", workspaceId: secondWorkspace.id }),
		]);
		const afterImport = (await (await platformFetch(platform, "/api/sessions")).json()) as {
			readonly id: string;
			readonly workspaceId?: string;
		}[];
		expect(afterImport.find((row) => row.id === "imported1")?.workspaceId).toBe(secondWorkspace.id);
		const secondImport = (await (
			await platformFetch(platform, "/api/import/sessions", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ from: join(dirs.base, "engine-sessions") }),
			})
		).json()) as { readonly imported: readonly unknown[]; readonly skipped: readonly string[] };
		expect(secondImport.imported).toEqual([]);
		expect(secondImport.skipped).toContain("imported1");

		const approvals = await platformFetch(platform, "/api/sessions/s1/approvals");
		expect(approvals.status).toBe(200);
		expect(await approvals.json()).toEqual([]);
		const respondMissing = await platformFetch(platform, "/api/sessions/s1/approvals/nope/respond", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ allow: true }),
		});
		expect(respondMissing.status).toBe(200);
		expect(await respondMissing.json()).toEqual({ resolved: false });

		const status = await platformFetch(platform, "/api/sessions/s1");
		const statusBody = (await status.json()) as {
			readonly loaded: boolean;
			readonly messages: number;
			readonly model: string;
		};
		expect(statusBody.loaded).toBe(true);
		expect(statusBody.messages).toBe(2);
		expect(statusBody.model).toBe("faux/faux-1");

		const aborted = await platformFetch(platform, "/api/sessions/s1/abort", { method: "POST" });
		expect(aborted.status).toBe(200);
		expect(await aborted.json()).toEqual({ aborted: true });

		// Restarting the server drops the worker process; the next worker restores the legacy JSONL session file.
		await platform.close();
		platform = await startPlatform(options);
		platforms.push(platform);

		const restartedTranscript = await platformFetch(platform, "/api/sessions/s1/transcript");
		expect(restartedTranscript.status).toBe(200);
		expect(await restartedTranscript.json()).toEqual(rows);

		const second = await platformFetch(platform, "/api/sessions/s1/turn", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ prompt: "second turn" }),
		});
		expect(second.status).toBe(200);
		expect(await second.json()).toMatchObject({ reply: "Echo: second turn", messages: 4 });

		const after = await platformFetch(platform, "/api/sessions/s1/transcript");
		const allRows = (await after.json()) as { readonly role: string; readonly text: string }[];
		expect(allRows).toEqual([
			{ role: "user", text: "hello worker" },
			{ role: "assistant", text: "Echo: hello worker" },
			{ role: "user", text: "second turn" },
			{ role: "assistant", text: "Echo: second turn" },
		]);

		await platform.close();
		await rm(dirs.base, { recursive: true, force: true });
	}, 120_000);

	it("filters the session list by workspace and by name or cwd text", async () => {
		const dirs = await tempBase();
		const platform = await startPlatform({
			dataDir: dirs.dataDir,
			configDir: dirs.configDir,
			port: 0,
			reach: false as const,
			session: { cwd: dirs.cwd, agentDir: dirs.agentDir, faux: true },
		});
		platforms.push(platform);

		const alphaTurn = await platformFetch(platform, "/api/sessions/alpha/turn", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ prompt: "alpha planning" }),
		});
		expect(alphaTurn.status).toBe(200);

		const subdir = join(dirs.cwd, "beta-project");
		await mkdir(subdir, { recursive: true });
		const createdWorkspace = await platformFetch(platform, "/api/things/workspaces", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ kind: "acoder.coding.project", name: "Beta Workspace", private: false, cwd: subdir }),
		});
		expect(createdWorkspace.status).toBe(200);
		const workspace = (await createdWorkspace.json()) as { readonly id: string };
		const prepared = await platformFetch(platform, "/api/sessions/beta/prepare", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ workspaceId: workspace.id }),
		});
		expect(prepared.status).toBe(200);
		const betaTurn = await platformFetch(platform, "/api/sessions/beta/turn", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ prompt: "beta work" }),
		});
		expect(betaTurn.status).toBe(200);

		const listedIds = async (query: string): Promise<string[]> => {
			const response = await platformFetch(platform, `/api/sessions${query}`);
			expect(response.status).toBe(200);
			const rows = (await response.json()) as { readonly id: string }[];
			return rows.map((row) => row.id).sort();
		};

		// No params lists everything.
		expect(await listedIds("")).toEqual(["alpha", "beta"]);
		// q matches the session name (case-insensitive) or the cwd substring.
		expect(await listedIds("?q=ALPHA")).toEqual(["alpha"]);
		expect(await listedIds("?q=beta-project")).toEqual(["beta"]);
		// workspace matches the sidecar workspaceId; both filters compose.
		expect(await listedIds(`?workspace=${encodeURIComponent(workspace.id)}`)).toEqual(["beta"]);
		expect(await listedIds(`?workspace=${encodeURIComponent(workspace.id)}&q=beta`)).toEqual(["beta"]);
		expect(await listedIds(`?workspace=${encodeURIComponent(workspace.id)}&q=alpha`)).toEqual([]);
		expect(await listedIds("?workspace=does-not-exist")).toEqual([]);

		await platform.close();
		await rm(dirs.base, { recursive: true, force: true });
	}, 120_000);

	it("serves the live state member as a snapshot and wakes a waiting long-poll when the session changes", async () => {
		const dirs = await tempBase();
		const platform = await startPlatform({
			dataDir: dirs.dataDir,
			configDir: dirs.configDir,
			port: 0,
			reach: false as const,
			session: { cwd: dirs.cwd, agentDir: dirs.agentDir, faux: true },
		});
		platforms.push(platform);
		type LiveBody = {
			readonly seq: number;
			readonly events: { readonly seq: number; readonly event: string }[];
			readonly approvals: { readonly id: string }[];
		};

		// Before any turn the session has no runtime: an empty snapshot answers at once.
		const idleResponse = await platformFetch(platform, "/api/sessions/s1/live?after=0&wait=0");
		expect(idleResponse.status).toBe(200);
		expect(await idleResponse.json()).toEqual({ seq: 0, events: [], approvals: [] });

		// A waiting long-poll held at the idle seq wakes as the turn appends events; each wait answers the whole log,
		// so following a turn means long-polling again from the newest seq until the end event shows up.
		const waiting = platformFetch(platform, "/api/sessions/s1/live?after=0&wait=10000");
		const turnResponse = await platformFetch(platform, "/api/sessions/s1/turn", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ prompt: "live wake" }),
		});
		expect(turnResponse.status).toBe(200);
		const wokenResponse = await waiting;
		expect(wokenResponse.status).toBe(200);
		let woken = (await wokenResponse.json()) as LiveBody;
		expect(woken.seq).toBeGreaterThan(0);
		expect(woken.events.length).toBeGreaterThan(0);
		const deadline = Date.now() + 10_000;
		while (!woken.events.some((row) => (JSON.parse(row.event) as { readonly type?: string }).type === "agent_end")) {
			expect(Date.now()).toBeLessThan(deadline);
			const next = await platformFetch(platform, `/api/sessions/s1/live?after=${woken.seq}&wait=5000`);
			expect(next.status).toBe(200);
			const nextBody = (await next.json()) as LiveBody;
			expect(nextBody.seq).toBeGreaterThanOrEqual(woken.seq);
			woken = nextBody;
		}
		const eventTypes = woken.events.map((row) => (JSON.parse(row.event) as { readonly type?: string }).type);
		expect(eventTypes).toContain("agent_start");
		expect(eventTypes).toContain("agent_end");
		expect(woken.events[woken.events.length - 1]!.seq).toBe(woken.seq);
		expect(woken.approvals).toEqual([]);

		// The snapshot is the whole bounded state, not only rows after `after`.
		const repeatResponse = await platformFetch(platform, `/api/sessions/s1/live?after=${woken.seq}&wait=0`);
		expect(repeatResponse.status).toBe(200);
		const repeat = (await repeatResponse.json()) as LiveBody;
		expect(repeat.seq).toBe(woken.seq);
		expect(repeat.events).toHaveLength(woken.events.length);

		// Already at `after` with nothing new: the long-poll holds for `wait` and answers the same snapshot.
		const startedAt = Date.now();
		const heldResponse = await platformFetch(platform, `/api/sessions/s1/live?after=${woken.seq}&wait=150`);
		expect(heldResponse.status).toBe(200);
		expect(Date.now() - startedAt).toBeGreaterThanOrEqual(120);
		expect(((await heldResponse.json()) as LiveBody).seq).toBe(woken.seq);

		await platform.close();
		await rm(dirs.base, { recursive: true, force: true });
	}, 120_000);

	it("rejects malformed live query parameters", async () => {
		const dirs = await tempBase();
		const platform = await startPlatform({
			dataDir: dirs.dataDir,
			configDir: dirs.configDir,
			port: 0,
			reach: false as const,
			session: { cwd: dirs.cwd, agentDir: dirs.agentDir, faux: true },
		});
		platforms.push(platform);
		expect((await platformFetch(platform, "/api/sessions/s1/live?after=-1")).status).toBe(400);
		expect((await platformFetch(platform, "/api/sessions/s1/live?wait=-1")).status).toBe(400);
		expect((await platformFetch(platform, "/api/sessions/s1/live?wait=abc")).status).toBe(400);
		await platform.close();
		await rm(dirs.base, { recursive: true, force: true });
	}, 120_000);

	it("stores rising read marks and reports answeredAt on session listings", async () => {
		const dirs = await tempBase();
		const platform = await startPlatform({
			dataDir: dirs.dataDir,
			configDir: dirs.configDir,
			port: 0,
			reach: false as const,
			session: { cwd: dirs.cwd, agentDir: dirs.agentDir, faux: true },
		});
		platforms.push(platform);
		interface Summary {
			readonly id: string;
			readonly answeredAt: number;
			readonly readAt?: number;
		}
		interface ReadResult {
			readonly id: string;
			readonly answeredAt: number;
			readonly readAt: number | null;
			readonly unread: boolean;
		}
		const list = async (): Promise<Summary> => {
			const rows = (await (await platformFetch(platform, "/api/sessions")).json()) as Summary[];
			const row = rows.find((entry) => entry.id === "rm1");
			if (row === undefined) throw new Error("session rm1 not listed");
			return row;
		};
		const turn = async (prompt: string): Promise<void> => {
			const response = await platformFetch(platform, "/api/sessions/rm1/turn", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ prompt }),
			});
			expect(response.status).toBe(200);
		};
		const read = async (body: unknown): Promise<Response> =>
			await platformFetch(platform, "/api/sessions/rm1/read", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			});

		await turn("first answer");
		const answered = await list();
		expect(answered.answeredAt).toBeGreaterThan(0);
		// No stored read mark yet: never unread.
		expect(answered.readAt).toBeUndefined();

		const marked = (await (await read({})).json()) as ReadResult;
		expect(marked.readAt).toBe(marked.answeredAt);
		expect(marked.unread).toBe(false);
		expect((await list()).readAt).toBe(marked.readAt);

		// A later answer outruns the stored mark; listing reports both so clients can flag unread.
		await new Promise((resolve) => setTimeout(resolve, 5));
		await turn("second answer");
		const afterSecond = await list();
		expect(afterSecond.answeredAt).toBeGreaterThan(afterSecond.readAt ?? 0);
		expect(afterSecond.readAt).toBe(marked.readAt);

		// Marking at an older time never moves the mark back; an explicit newer `at` rises it.
		const older = (await (await read({ at: 1 })).json()) as ReadResult;
		expect(older.readAt).toBe(marked.readAt);
		expect(older.unread).toBe(true);
		const newer = (await (await read({ at: afterSecond.answeredAt })).json()) as ReadResult;
		expect(newer.readAt).toBe(afterSecond.answeredAt);
		expect(newer.unread).toBe(false);

		expect((await read({ at: -5 })).status).toBe(400);
		expect((await read({ at: "soon" })).status).toBe(400);
		const missing = await platformFetch(platform, "/api/sessions/nope/read", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({}),
		});
		expect(missing.status).toBe(404);

		await platform.close();
		await rm(dirs.base, { recursive: true, force: true });
	}, 120_000);
	it("indexes transcripts in SQLite for incremental search across sessions", async () => {
		const dirs = await tempBase();
		const platform = await startPlatform({
			dataDir: dirs.dataDir,
			configDir: dirs.configDir,
			port: 0,
			reach: false as const,
			session: { cwd: dirs.cwd, agentDir: dirs.agentDir, faux: true },
		});
		platforms.push(platform);
		const turn = (id: string, prompt: string) =>
			platformFetch(platform, `/api/sessions/${id}/turn`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ prompt }),
			});
		const search = (query: string) => platformFetch(platform, `/api/search?${query}`);
		interface SearchHit {
			readonly sessionId: string;
			readonly sessionName?: string;
			readonly line: number;
			readonly role: string;
			readonly text: string;
			readonly snippet: string;
		}
		interface SearchPage {
			readonly query: string;
			readonly hits: SearchHit[];
			readonly more: boolean;
		}

		expect((await turn("s1", "find nebula alpha")).status).toBe(200);
		const first = (await (await search("q=nebula")).json()) as SearchPage;
		expect(first.query).toBe("nebula");
		expect(first.hits.length).toBe(2);
		expect(first.hits.map((hit) => hit.role).sort()).toEqual(["assistant", "user"]);
		expect(first.hits.every((hit) => hit.sessionId === "s1" && hit.line > 0)).toBe(true);
		expect(first.hits.every((hit) => hit.sessionName === "find nebula alpha")).toBe(true);
		expect(first.hits.some((hit) => hit.snippet.includes("nebula"))).toBe(true);
		expect(first.more).toBe(false);

		// A later turn appends to the JSONL; the incremental sync reindexes that file only.
		expect((await turn("s1", "check quasar please")).status).toBe(200);
		const second = (await (await search("q=quasar")).json()) as SearchPage;
		expect(second.hits.length).toBe(2);
		expect(second.hits.every((hit) => hit.text.toLowerCase().includes("quasar"))).toBe(true);

		// Earlier messages stay searchable; prefixes match; results can be limited and filtered.
		expect(((await (await search("q=nebul")).json()) as SearchPage).hits.length).toBe(2);
		const limited = (await (await search("q=quasar&limit=1")).json()) as SearchPage;
		expect(limited.hits.length).toBe(1);
		expect(limited.more).toBe(true);
		const otherSession = (await (await search("q=quasar&session=other")).json()) as SearchPage;
		expect(otherSession.hits).toEqual([]);
		const noWorkspace = (await (await search("q=quasar&workspace=missing")).json()) as SearchPage;
		expect(noWorkspace.hits).toEqual([]);
		const sameSession = (await (await search("q=quasar&session=s1")).json()) as SearchPage;
		expect(sameSession.hits.length).toBe(2);

		// Empty queries return nothing; FTS operators and quotes never produce a 500.
		expect(((await (await search("q=")).json()) as SearchPage).hits).toEqual([]);
		const quoted = await search("q=%22unterminated");
		expect(quoted.status).toBe(200);
		expect(((await quoted.json()) as SearchPage).hits).toEqual([]);
		const operators = await search("q=OR%20AND%20NOT");
		expect(operators.status).toBe(200);
		expect(((await operators.json()) as SearchPage).hits).toEqual([]);
		expect((await search("q=nebula&limit=0")).status).toBe(400);
		expect((await search("q=nebula&limit=101")).status).toBe(400);
		expect((await search("q=nebula&limit=abc")).status).toBe(400);

		await platform.close();
		await rm(dirs.base, { recursive: true, force: true });
	}, 120_000);

	it("forwards image attachments to the legacy AgentSession prompt and stores blobs", async () => {
		const dirs = await tempBase();
		const options = {
			dataDir: dirs.dataDir,
			configDir: dirs.configDir,
			port: 0,
			reach: false as const,
			session: { cwd: dirs.cwd, agentDir: dirs.agentDir, faux: true },
		};
		const platform = await startPlatform(options);
		platforms.push(platform);

		const bytes = Buffer.from("legacy image bytes");
		const data = bytes.toString("base64");
		const response = await platformFetch(platform, "/api/sessions/legacy-att/turn", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ prompt: "legacy image", attachments: [{ mimeType: "image/png", data }] }),
		});
		const body = await response.text();
		expect(response.status, body).toBe(200);
		expect(JSON.parse(body)).toMatchObject({ reply: "Echo: legacy image", messages: 2 });

		const blobPath = join(
			options.dataDir,
			"sessions",
			"attachments",
			"legacy-att",
			`${createHash("sha256").update(bytes).digest("hex")}.png`,
		);
		expect(await readFile(blobPath)).toEqual(bytes);
		const fileText = await readFile(join(options.dataDir, "sessions", "legacy-att.jsonl"), "utf8");
		expect(fileText).toContain("legacy image");

		const bad = await platformFetch(platform, "/api/sessions/legacy-att/deliver", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				prompt: "bad attachment",
				mode: "steer",
				attachments: [{ mimeType: "application/pdf", data }],
			}),
		});
		expect(bad.status).toBe(400);

		await platform.close();
		await rm(dirs.base, { recursive: true, force: true });
	}, 120_000);
});
