import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type PlatformServer, platformFetch, startPlatform } from "../src/index.ts";

const platforms: PlatformServer[] = [];

afterEach(async () => {
	for (const platform of platforms.splice(0)) await platform.close();
});

describe("durable session worker mode", () => {
	it("runs durable turns with legacy JSONL transcript compatibility and resumes across restarts", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-durable-test-"));
		const cwd = join(base, "workspace");
		const agentDir = join(base, "agent");
		await mkdir(cwd, { recursive: true });
		await mkdir(agentDir, { recursive: true });
		const options = {
			dataDir: join(base, "data"),
			configDir: join(base, "config"),
			port: 0,
			reach: false as const,
			session: { cwd, agentDir, faux: true, durable: true },
		};
		let platform = await startPlatform(options);
		platforms.push(platform);

		const first = await platformFetch(platform, "/api/sessions/d1/turn", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ prompt: "durable hello" }),
		});
		expect(first.status).toBe(200);
		expect(await first.json()).toMatchObject({ reply: "Echo: durable hello", messages: 2 });
		const transcript = await platformFetch(platform, "/api/sessions/d1/transcript");
		expect(await transcript.json()).toEqual([
			{ role: "user", text: "durable hello" },
			{ role: "assistant", text: "Echo: durable hello" },
		]);
		const events = (await (await platformFetch(platform, "/api/sessions/d1/events?after=0")).json()) as {
			readonly event: string;
		}[];
		const types = events.map((row) => (JSON.parse(row.event) as { readonly type?: string }).type);
		expect(types).toContain("agent_start");
		expect(types).toContain("message_end");
		expect(types).toContain("agent_end");

		const durableStore = await stat(join(options.dataDir, "sessions", "durable-stores", "d1.sqlite"));
		expect(durableStore.isFile()).toBe(true);
		const infoResponse = await platformFetch(platform, "/api/sessions/d1/info");
		expect(infoResponse.status).toBe(200);
		const info = (await infoResponse.json()) as {
			readonly model: string;
			readonly cwd: string;
			readonly entries: number;
			readonly cost: number;
		};
		expect(info.model).toBe("faux/faux-1");
		expect(info.cwd).toBe(cwd);
		expect(info.entries).toBeGreaterThanOrEqual(2);
		expect(typeof info.cost).toBe("number");
		const fileText = await readFile(join(options.dataDir, "sessions", "d1.jsonl"), "utf8");
		expect(fileText).toContain("durable hello");
		expect(fileText).toContain("Echo: durable hello");

		await platform.close();
		platform = await startPlatform(options);
		platforms.push(platform);

		const restored = await platformFetch(platform, "/api/sessions/d1/transcript");
		expect(await restored.json()).toEqual([
			{ role: "user", text: "durable hello" },
			{ role: "assistant", text: "Echo: durable hello" },
		]);
		const second = await platformFetch(platform, "/api/sessions/d1/turn", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ prompt: "durable second" }),
		});
		expect(second.status).toBe(200);
		expect(await second.json()).toMatchObject({ reply: "Echo: durable second", messages: 4 });
		const status = (await (await platformFetch(platform, "/api/sessions/d1")).json()) as {
			readonly loaded: boolean;
			readonly messages: number;
			readonly model: string;
		};
		expect(status).toMatchObject({ loaded: true, messages: 4, model: "faux/faux-1" });

		await platform.close();
		await rm(base, { recursive: true, force: true });
	}, 180_000);

	it("resumes a durable turn after the session worker is killed mid-turn", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-durable-kill-test-"));
		const cwd = join(base, "workspace");
		const agentDir = join(base, "agent");
		await mkdir(cwd, { recursive: true });
		await mkdir(agentDir, { recursive: true });
		const options = {
			dataDir: join(base, "data"),
			configDir: join(base, "config"),
			port: 0,
			reach: false as const,
			session: { cwd, agentDir, faux: true, durable: true, fauxHang: true },
		};
		let platform = await startPlatform(options);
		platforms.push(platform);
		const sessionFile = join(options.dataDir, "sessions", "k1.jsonl");

		void platformFetch(platform, "/api/sessions/k1/turn", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ prompt: "hang please" }),
		}).catch(() => {});

		await vi.waitFor(
			async () => {
				const text = await readFile(sessionFile, "utf8").catch(() => "");
				expect(text).toContain("hang please");
				const durableStore = join(options.dataDir, "sessions", "durable-stores", "k1.sqlite");
				await stat(durableStore);
			},
			{ timeout: 30_000 },
		);
		// Let the interrupted model request reach the provider before the kill.
		await new Promise((resolve) => setTimeout(resolve, 100));

		const workers = platform.app.workers.get("session");
		const state = workers?.state.value as unknown as
			| Readonly<Record<string, { readonly status?: string; readonly pid?: number }>>
			| undefined;
		const pid = Object.values(state ?? {}).find((entry) => entry.status === "running")?.pid;
		expect(pid).toBeTypeOf("number");
		process.kill(pid!, "SIGKILL");

		await platform.close();
		platform = await startPlatform(options);
		platforms.push(platform);

		const resumed = await platformFetch(platform, "/api/sessions/k1/resume", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({}),
		});
		expect(resumed.status).toBe(200);
		expect(await resumed.json()).toMatchObject({
			resumed: true,
			reply: "resumed after hang",
			messages: 2,
		});
		const transcript = await platformFetch(platform, "/api/sessions/k1/transcript");
		expect(await transcript.json()).toEqual([
			{ role: "user", text: "hang please" },
			{ role: "assistant", text: "resumed after hang" },
		]);

		await platform.close();
		await rm(base, { recursive: true, force: true });
	}, 180_000);

	it("auto-resumes interrupted durable sessions on server start", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-durable-autoresume-test-"));
		const cwd = join(base, "workspace");
		const agentDir = join(base, "agent");
		await mkdir(cwd, { recursive: true });
		await mkdir(agentDir, { recursive: true });
		const options = {
			dataDir: join(base, "data"),
			configDir: join(base, "config"),
			port: 0,
			reach: false as const,
			session: { cwd, agentDir, faux: true, durable: true, fauxHang: true },
		};
		let platform = await startPlatform(options);
		platforms.push(platform);
		const sessionFile = join(options.dataDir, "sessions", "a1.jsonl");

		void platformFetch(platform, "/api/sessions/a1/turn", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ prompt: "hang please" }),
		}).catch(() => {});

		await vi.waitFor(
			async () => {
				const text = await readFile(sessionFile, "utf8").catch(() => "");
				expect(text).toContain("hang please");
				await stat(join(options.dataDir, "sessions", "durable-stores", "a1.sqlite"));
			},
			{ timeout: 30_000 },
		);
		await new Promise((resolve) => setTimeout(resolve, 100));

		const workers = platform.app.workers.get("session");
		const state = workers?.state.value as unknown as
			| Readonly<Record<string, { readonly status?: string; readonly pid?: number }>>
			| undefined;
		const pid = Object.values(state ?? {}).find((entry) => entry.status === "running")?.pid;
		expect(pid).toBeTypeOf("number");
		process.kill(pid!, "SIGKILL");

		await platform.close();
		platform = await startPlatform({ ...options, session: { ...options.session, autoResume: true } });
		platforms.push(platform);

		await vi.waitFor(
			async () => {
				const response = await platformFetch(platform, "/api/sessions/a1/transcript");
				const rows = (await response.json()) as { readonly role: string; readonly text: string }[];
				expect(rows).toEqual([
					{ role: "user", text: "hang please" },
					{ role: "assistant", text: "resumed after hang" },
				]);
			},
			{ timeout: 60_000 },
		);

		await platform.close();
		await rm(base, { recursive: true, force: true });
	}, 180_000);

	it("delivers a follow-up prompt to the active conversation", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-durable-deliver-test-"));
		const cwd = join(base, "workspace");
		const agentDir = join(base, "agent");
		await mkdir(cwd, { recursive: true });
		await mkdir(agentDir, { recursive: true });
		const options = {
			dataDir: join(base, "data"),
			configDir: join(base, "config"),
			port: 0,
			reach: false as const,
			session: { cwd, agentDir, faux: true, durable: true },
		};
		const platform = await startPlatform(options);
		platforms.push(platform);

		const delivered = await platformFetch(platform, "/api/sessions/del1/deliver", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ prompt: "delivered hello", mode: "followUp" }),
		});
		expect(delivered.status).toBe(200);
		const body = (await delivered.json()) as { readonly delivered: boolean; readonly id?: string };
		expect(body.delivered).toBe(true);
		expect(typeof body.id).toBe("string");

		await vi.waitFor(
			async () => {
				const response = await platformFetch(platform, "/api/sessions/del1/entries?max=50");
				const page = (await response.json()) as {
					readonly items: readonly { readonly kind: string; readonly text: string }[];
				};
				expect(page.items.some((row) => row.kind === "pi.user" && row.text.includes("delivered hello"))).toBe(true);
			},
			{ timeout: 60_000 },
		);

		await platform.close();
		await rm(base, { recursive: true, force: true });
	}, 180_000);
	it("records a queued follow-up turn and its reply in the session bridge", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-durable-queued-test-"));
		const cwd = join(base, "workspace");
		const agentDir = join(base, "agent");
		await mkdir(cwd, { recursive: true });
		await mkdir(agentDir, { recursive: true });
		const options = {
			dataDir: join(base, "data"),
			configDir: join(base, "config"),
			port: 0,
			reach: false as const,
			session: { cwd, agentDir, faux: true, durable: true },
		};
		const platform = await startPlatform(options);
		platforms.push(platform);

		const delivered = await platformFetch(platform, "/api/sessions/queued1/deliver", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ prompt: "queued hello", mode: "followUp" }),
		});
		expect(delivered.status).toBe(200);

		// The bridge record for a queued turn is emitted once it settles: a terminal agent_end flagged
		// `queued`, and JSONL rows in user -> assistant order.
		await vi.waitFor(
			async () => {
				const events = await platformFetch(platform, "/api/sessions/queued1/events?after=0");
				const rows = (await events.json()) as { readonly seq: number; readonly event: string }[];
				const ends = rows
					.map((row) => JSON.parse(row.event) as { readonly type?: string; readonly queued?: boolean })
					.filter((parsed) => parsed.type === "agent_end");
				expect(ends.length).toBeGreaterThan(0);
				expect(ends[ends.length - 1]?.queued).toBe(true);
				const text = await readFile(join(options.dataDir, "sessions", "queued1.jsonl"), "utf8").catch(() => "");
				expect(text.indexOf("queued hello")).toBeGreaterThan(-1);
				expect(text.indexOf("Echo: queued hello")).toBeGreaterThan(-1);
				expect(text.indexOf("queued hello")).toBeLessThan(text.indexOf("Echo: queued hello"));
			},
			{ timeout: 60_000 },
		);

		await platform.close();
		await rm(base, { recursive: true, force: true });
	}, 180_000);
	it("runs durable turns when MCP server options are configured", async () => {
		// The worker's start-data parser is not exported, so its handling of `mcpServers` is asserted through the real
		// worker: an empty list installs nothing, and a malformed entry is dropped instead of failing the session.
		const base = await mkdtemp(join(tmpdir(), "acoder-durable-mcp-test-"));
		const cwd = join(base, "workspace");
		const agentDir = join(base, "agent");
		await mkdir(cwd, { recursive: true });
		await mkdir(agentDir, { recursive: true });
		const platform = await startPlatform({
			dataDir: join(base, "data"),
			configDir: join(base, "config"),
			port: 0,
			reach: false,
			session: {
				cwd,
				agentDir,
				faux: true,
				durable: true,
				// No subprocess MCP servers in tests: the disabled entry is a well-formed config the harness skips, and the
				// second entry is the wrong shape, which the worker's start-data parser drops.
				mcpServers: [
					{ name: "offline", transport: "stdio", commandOrUrl: "a-coder-no-such-mcp-server", disabled: true },
					{ name: "not-a-server" },
				],
			},
		});
		platforms.push(platform);

		const first = await platformFetch(platform, "/api/sessions/m1/turn", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ prompt: "mcp hello" }),
		});
		expect(first.status).toBe(200);
		expect(await first.json()).toMatchObject({ reply: "Echo: mcp hello", messages: 2 });

		await platform.close();
		await rm(base, { recursive: true, force: true });
	}, 180_000);
	it("runs durable turns when code mode is enabled", async () => {
		// Code mode is installed beside the coding tools, but the faux model never calls it, so a plain turn still answers.
		const base = await mkdtemp(join(tmpdir(), "acoder-durable-codemode-test-"));
		const cwd = join(base, "workspace");
		const agentDir = join(base, "agent");
		await mkdir(cwd, { recursive: true });
		await mkdir(agentDir, { recursive: true });
		const platform = await startPlatform({
			dataDir: join(base, "data"),
			configDir: join(base, "config"),
			port: 0,
			reach: false,
			session: { cwd, agentDir, faux: true, durable: true, codemode: true },
		});
		platforms.push(platform);

		const first = await platformFetch(platform, "/api/sessions/cm1/turn", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ prompt: "codemode hello" }),
		});
		expect(first.status).toBe(200);
		expect(await first.json()).toMatchObject({ reply: "Echo: codemode hello", messages: 2 });

		await platform.close();
		await rm(base, { recursive: true, force: true });
	}, 180_000);

	it("compacts a durable conversation through the session API", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-durable-compact-test-"));
		const cwd = join(base, "workspace");
		const agentDir = join(base, "agent");
		await mkdir(cwd, { recursive: true });
		await mkdir(agentDir, { recursive: true });
		const platform = await startPlatform({
			dataDir: join(base, "data"),
			configDir: join(base, "config"),
			port: 0,
			reach: false,
			session: {
				cwd,
				agentDir,
				faux: true,
				durable: true,
				compaction: { enabled: false, reserveTokens: 1000, keepRecentTokens: 10, backgroundTokens: 0 },
			},
		});
		platforms.push(platform);

		for (const prompt of ["u1", "u2", "u3"]) {
			const turn = await platformFetch(platform, "/api/sessions/c1/turn", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ prompt }),
			});
			expect(turn.status).toBe(200);
		}

		const compacted = await platformFetch(platform, "/api/sessions/c1/compact", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ instructions: "focus on files" }),
		});
		expect(compacted.status).toBe(200);
		expect(await compacted.json()).toMatchObject({ status: "completed" });

		const entries = (await (await platformFetch(platform, "/api/sessions/c1/entries?max=100")).json()) as {
			readonly items: readonly { readonly kind: string }[];
		};
		expect(entries.items.some((row) => row.kind === "pi.compaction")).toBe(true);

		await platform.close();
		await rm(base, { recursive: true, force: true });
	}, 180_000);

	it("cancels a hanging compaction through the session API", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-durable-cancel-compact-test-"));
		const cwd = join(base, "workspace");
		const agentDir = join(base, "agent");
		await mkdir(cwd, { recursive: true });
		await mkdir(agentDir, { recursive: true });
		const platform = await startPlatform({
			dataDir: join(base, "data"),
			configDir: join(base, "config"),
			port: 0,
			reach: false,
			session: {
				cwd,
				agentDir,
				faux: true,
				durable: true,
				fauxHang: true,
				compaction: { enabled: false, reserveTokens: 1000, keepRecentTokens: 10, backgroundTokens: 0 },
			},
		});
		platforms.push(platform);

		for (const prompt of ["u1", "u2"]) {
			const turn = await platformFetch(platform, "/api/sessions/cc1/turn", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ prompt }),
			});
			expect(turn.status).toBe(200);
		}

		// Nothing is compacting yet, so the cancel honestly reports false.
		const idleCancel = await platformFetch(platform, "/api/sessions/cc1/cancel-compaction", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({}),
		});
		expect(idleCancel.status).toBe(200);
		expect(await idleCancel.json()).toEqual({ cancelled: false });

		// The hanging summary stalls the compaction mid-flight; polling info and cancel until each lands keeps
		// the test off a fixed sleep.
		const compacting = platformFetch(platform, "/api/sessions/cc1/compact", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ instructions: "hang on" }),
		});
		await vi.waitFor(
			async () => {
				const info = (await (await platformFetch(platform, "/api/sessions/cc1/info")).json()) as {
					readonly compaction: readonly {
						readonly taskId: string;
						readonly trigger: string;
						readonly blocking: boolean;
						readonly attempt: number;
					}[];
				};
				expect(info.compaction).toHaveLength(1);
				expect(info.compaction[0]).toMatchObject({ trigger: "manual", blocking: false, attempt: 1 });
				expect(typeof info.compaction[0]?.taskId).toBe("string");
			},
			{ timeout: 15_000, interval: 100 },
		);
		await vi.waitFor(
			async () => {
				const cancelled = await platformFetch(platform, "/api/sessions/cc1/cancel-compaction", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({}),
				});
				expect(cancelled.status).toBe(200);
				expect(await cancelled.json()).toEqual({ cancelled: true });
			},
			{ timeout: 15_000, interval: 250 },
		);

		const result = (await (await compacting).json()) as { status: string };
		expect(result.status).not.toBe("completed");
		const after = (await (await platformFetch(platform, "/api/sessions/cc1/info")).json()) as {
			readonly compaction: readonly unknown[];
			readonly compactionFailure?: unknown;
		};
		expect(after.compaction).toEqual([]);
		expect(after.compactionFailure).toBeUndefined();

		const entries = (await (await platformFetch(platform, "/api/sessions/cc1/entries?max=100")).json()) as {
			readonly items: readonly { readonly kind: string }[];
		};
		expect(entries.items.some((row) => row.kind === "pi.compaction")).toBe(false);

		await platform.close();
		await rm(base, { recursive: true, force: true });
	}, 180_000);

	it("expands prompt templates in durable turns before they reach the model", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-durable-template-test-"));
		const cwd = join(base, "workspace");
		const agentDir = join(base, "agent");
		await mkdir(cwd, { recursive: true });
		const promptsDir = join(agentDir, "prompts");
		await mkdir(promptsDir, { recursive: true });
		await writeFile(
			join(promptsDir, "hello.md"),
			["---", "description: Greets someone.", "---", "", "Hello $1"].join("\n"),
			"utf8",
		);
		const platform = await startPlatform({
			dataDir: join(base, "data"),
			configDir: join(base, "config"),
			port: 0,
			reach: false,
			session: { cwd, agentDir, faux: true, durable: true },
		});
		platforms.push(platform);

		const first = await platformFetch(platform, "/api/sessions/d1/turn", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ prompt: "/hello World" }),
		});
		expect(first.status).toBe(200);
		expect(await first.json()).toMatchObject({ reply: "Echo: Hello World", messages: 2 });
		expect(await (await platformFetch(platform, "/api/sessions/d1/transcript")).json()).toEqual([
			{ role: "user", text: "Hello World" },
			{ role: "assistant", text: "Echo: Hello World" },
		]);
		const fileText = await readFile(join(base, "data", "sessions", "d1.jsonl"), "utf8");
		expect(fileText).toContain("Hello World");
		expect(fileText).not.toContain("/hello");

		// A message that matches no template is passed through unchanged.
		const unmatched = await platformFetch(platform, "/api/sessions/d1/turn", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ prompt: "/nope keep me" }),
		});
		expect(await unmatched.json()).toMatchObject({ reply: "Echo: /nope keep me", messages: 4 });

		await platform.close();
		await rm(base, { recursive: true, force: true });
	}, 120_000);

	it("pages durable entries grow-only by id and rejects malformed page queries", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-durable-page-test-"));
		const cwd = join(base, "workspace");
		const agentDir = join(base, "agent");
		await mkdir(cwd, { recursive: true });
		await mkdir(agentDir, { recursive: true });
		const platform = await startPlatform({
			dataDir: join(base, "data"),
			configDir: join(base, "config"),
			port: 0,
			reach: false as const,
			session: { cwd, agentDir, faux: true, durable: true },
		});
		platforms.push(platform);
		const turn = async (prompt: string): Promise<void> => {
			const response = await platformFetch(platform, "/api/sessions/p1/turn", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ prompt }),
			});
			expect(response.status).toBe(200);
			expect(await response.json()).toMatchObject({ reply: `Echo: ${prompt}` });
		};
		interface Row {
			readonly id: string;
			readonly kind: string;
			readonly text: string;
		}
		interface Page {
			readonly items: readonly Row[];
			readonly more: boolean;
		}
		const page = async (query: string): Promise<Page> => {
			const response = await platformFetch(platform, `/api/sessions/p1/entries${query}`);
			const text = await response.text();
			expect(response.status, `${query}: ${text}`).toBe(200);
			return JSON.parse(text) as Page;
		};
		await turn("page one");
		await turn("page two");
		const all = await page("?order=ascending&limit=100");
		expect(all.more).toBe(false);
		expect(all.items.length).toBeGreaterThanOrEqual(4);
		expect(all.items.some((row) => row.text === "page one")).toBe(true);
		expect(all.items.some((row) => row.text === "Echo: page two")).toBe(true);

		const newest = await page("?order=descending&limit=2");
		expect(newest.items).toHaveLength(2);
		expect(newest.more).toBe(true);
		expect(Number(newest.items[0]?.id)).toBeLessThan(Number(newest.items[1]?.id));
		expect(newest.items).toEqual(all.items.slice(-2));

		const older = await page(`?order=descending&limit=2&maxEntry=${Number(newest.items[0]?.id) - 1}`);
		expect(older.items).toEqual(all.items.slice(-4, -2));
		expect(older.more).toBe(all.items.length > 4);
		expect(new Set([...older.items, ...newest.items].map((row) => row.id)).size).toBe(4);

		// Appending entries never changes committed ids or text; new entries land after the seen range.
		await turn("page three");
		const grown = await page("?order=ascending&limit=100");
		expect(grown.items.slice(0, all.items.length)).toEqual(all.items);
		expect(grown.items.length).toBeGreaterThan(all.items.length);
		const added = grown.items.slice(all.items.length);
		expect(added.every((row) => Number(row.id) > Number(all.items.at(-1)?.id))).toBe(true);
		expect(added.some((row) => row.text === "page three")).toBe(true);

		for (const bad of ["?limit=0", "?limit=101", "?limit=abc", "?minEntry=0", "?maxEntry=-1", "?order=sideways"]) {
			const response = await platformFetch(platform, `/api/sessions/p1/entries${bad}`);
			expect(response.status, bad).toBe(400);
		}

		await platform.close();
		await rm(base, { recursive: true, force: true });
	}, 180_000);

	it("stores image attachments as blobs and forwards them to durable turns and steers", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-attachments-test-"));
		const cwd = join(base, "workspace");
		const agentDir = join(base, "agent");
		await mkdir(cwd, { recursive: true });
		await mkdir(agentDir, { recursive: true });
		const options = {
			dataDir: join(base, "data"),
			configDir: join(base, "config"),
			port: 0,
			reach: false as const,
			session: { cwd, agentDir, faux: true, durable: true },
		};
		const platform = await startPlatform(options);
		platforms.push(platform);

		const pngBytes = Buffer.from("fake png bytes");
		const png = { mimeType: "image/png", data: pngBytes.toString("base64"), name: "pixel.png" };
		const turn = await platformFetch(platform, "/api/sessions/att1/turn", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ prompt: "look at this", attachments: [png] }),
		});
		expect(turn.status).toBe(200);
		expect(await turn.json()).toMatchObject({ reply: "Echo: look at this", messages: 2 });

		const pngPath = join(
			options.dataDir,
			"sessions",
			"attachments",
			"att1",
			`${createHash("sha256").update(pngBytes).digest("hex")}.png`,
		);
		expect(await readFile(pngPath)).toEqual(pngBytes);

		const jsonl = await readFile(join(options.dataDir, "sessions", "att1.jsonl"), "utf8");
		const rows = jsonl
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line) as { type?: string; message?: { role?: string; content?: unknown } });
		const userRow = rows.find((row) => row.type === "message" && row.message?.role === "user");
		expect(userRow?.message?.content).toEqual([
			{ type: "text", text: "look at this" },
			{ type: "image", mimeType: "image/png", data: png.data },
		]);
		const transcript = await platformFetch(platform, "/api/sessions/att1/transcript");
		expect(await transcript.json()).toEqual([
			{ role: "user", text: "look at this" },
			{ role: "assistant", text: "Echo: look at this" },
		]);

		const webpBytes = Buffer.from("fake webp bytes");
		const deliver = await platformFetch(platform, "/api/sessions/att1/deliver", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				prompt: "steer with image",
				mode: "steer",
				attachments: [{ mimeType: "image/webp", data: webpBytes.toString("base64") }],
			}),
		});
		expect(deliver.status).toBe(200);
		expect(await deliver.json()).toMatchObject({ delivered: true });
		const webpPath = join(
			options.dataDir,
			"sessions",
			"attachments",
			"att1",
			`${createHash("sha256").update(webpBytes).digest("hex")}.webp`,
		);
		expect(await readFile(webpPath)).toEqual(webpBytes);

		for (const [attachments, expected] of [
			[[{ mimeType: "text/plain", data: png.data }], "unsupported image type"],
			[[{ mimeType: "image/png", data: "not base64!!" }], "not valid base64"],
		] as const) {
			const response = await platformFetch(platform, "/api/sessions/att1/turn", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ prompt: "bad", attachments }),
			});
			expect(response.status).toBe(400);
			expect(await response.text()).toContain(expected);
		}

		await platform.close();
		await rm(base, { recursive: true, force: true });
	}, 180_000);
});
