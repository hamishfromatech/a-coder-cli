import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ancestorsOf, childrenOf, type FamilyLink, isWithin, subtreeOf } from "../plugins/session/family.ts";
import { type PlatformServer, platformFetch, startPlatform } from "../src/index.ts";

const nodes: FamilyLink[] = [
	{ id: "root" },
	{ id: "agent-a", parentId: "root" },
	{ id: "agent-b", parentId: "root" },
	{ id: "agent-a1", parentId: "agent-a" },
	{ id: "agent-a1x", parentId: "agent-a1" },
	{ id: "loose" },
	// A cycle: b reports to c and c reports to b. Walks must not hang.
	{ id: "cycle-b", parentId: "cycle-c" },
	{ id: "cycle-c", parentId: "cycle-b" },
];

describe("session family", () => {
	it("finds direct children in the order given", () => {
		expect(childrenOf(nodes, "root").map((node) => node.id)).toEqual(["agent-a", "agent-b"]);
		expect(childrenOf(nodes, "loose")).toEqual([]);
	});

	it("walks a subtree at any depth, root first, and stops at an unknown id", () => {
		expect(subtreeOf(nodes, "root").map((node) => node.id)).toEqual([
			"root",
			"agent-a",
			"agent-a1",
			"agent-a1x",
			"agent-b",
		]);
		expect(subtreeOf(nodes, "agent-a").map((node) => node.id)).toEqual(["agent-a", "agent-a1", "agent-a1x"]);
		expect(subtreeOf(nodes, "nope")).toEqual([]);
	});

	it("reports ancestry nearest-first and empties for an unknown session", () => {
		expect(ancestorsOf(nodes, "agent-a1x").map((node) => node.id)).toEqual([
			"root",
			"agent-a",
			"agent-a1",
			"agent-a1x",
		]);
		expect(ancestorsOf(nodes, "root").map((node) => node.id)).toEqual(["root"]);
		expect(ancestorsOf(nodes, "nope")).toEqual([]);
		// A link to a session that is not listed ends the chain rather than failing it.
		expect(ancestorsOf([{ id: "orphan", parentId: "elsewhere" }], "orphan").map((node) => node.id)).toEqual([
			"orphan",
		]);
	});

	it("answers whether one session lies within another, itself included", () => {
		expect(isWithin(nodes, "agent-a1x", "root")).toBe(true);
		expect(isWithin(nodes, "root", "root")).toBe(true);
		expect(isWithin(nodes, "agent-b", "agent-a")).toBe(false);
		expect(isWithin(nodes, "loose", "root")).toBe(false);
	});

	it("does not hang on a cycle", () => {
		expect(subtreeOf(nodes, "cycle-b").map((node) => node.id)).toEqual(["cycle-b", "cycle-c"]);
		expect(
			ancestorsOf(nodes, "cycle-b")
				.map((node) => node.id)
				.sort(),
		).toEqual(["cycle-b", "cycle-c"]);
		expect(isWithin(nodes, "cycle-b", "cycle-c")).toBe(true);
	});
});

describe("session family over a live platform", () => {
	it("lists an agent under its parent and answers a family request", async () => {
		const dirs = await mkdtemp(join(tmpdir(), "acoder-family-test-"));
		let platform: PlatformServer | undefined;
		try {
			platform = await startPlatform({
				dataDir: join(dirs, "data"),
				configDir: join(dirs, "config"),
				port: 0,
				reach: false as const,
				session: { cwd: dirs, agentDir: join(dirs, "agent"), faux: true },
			});
			const post = (path: string, body: unknown) =>
				platformFetch(platform!, path, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body),
				});

			await post("/api/sessions/root/prepare", { cwd: dirs });
			await post("/api/sessions/root/turn", { prompt: "hello" });
			const child = await post("/api/sessions/root/children", { cwd: dirs });
			expect(child.status).toBe(200);
			const childId = ((await child.json()) as { id: string }).id;
			expect(childId).toMatch(/^agent-[A-Za-z0-9]+$/);

			// A session owns agents once it has spoken: the routes read the session listing.
			await post(`/api/sessions/${childId}/turn`, { prompt: "start working" });
			const grandchild = await post(`/api/sessions/${childId}/children`, { cwd: dirs });
			const spawned = (await grandchild.json()) as { id: string; prepared: boolean; parentId: string };
			expect(spawned).toMatchObject({ prepared: true, parentId: childId });
			const grandchildId = spawned.id;
			// A session is listed once it has a transcript: it joins the family when it first speaks.
			await post(`/api/sessions/${grandchildId}/turn`, { prompt: "sub-work" });

			const listed = (await (await platformFetch(platform!, "/api/sessions")).json()) as {
				id: string;
				parentId?: string;
				role?: string;
			}[];
			const byId = new Map(listed.map((session) => [session.id, session]));
			expect(byId.get("root")?.role).toBeUndefined();
			expect(byId.get(childId)).toMatchObject({ parentId: "root", role: "agent" });
			expect(byId.get(grandchildId)).toMatchObject({ parentId: childId, role: "agent" });

			const family = (await (await platformFetch(platform!, "/api/sessions/root/family")).json()) as {
				id: string;
			}[];
			expect(family.map((session) => session.id)).toEqual(["root", childId, grandchildId]);

			// A session can message another: an idle target takes it as its next turn.
			const message = await post("/api/sessions/root/message", { text: "[agent report] helper finished: done" });
			expect(message.status).toBe(200);
			expect(((await message.json()) as { via: string }).via).toBe("turn");
			const transcript = (await (await platformFetch(platform!, "/api/sessions/root/transcript")).json()) as {
				entries?: { text?: string }[];
			}[];
			expect(JSON.stringify(transcript)).toContain("[agent report] helper finished: done");

			const missing = await platformFetch(platform!, "/api/sessions/nope/family");
			expect(missing.status).toBe(404);
			const badParent = await post("/api/sessions/nope/children", { cwd: dirs });
			expect(badParent.status).toBe(404);
		} finally {
			await platform?.close();
			await rm(dirs, { recursive: true, force: true });
		}
	});
});

describe("agent reports", () => {
	it("batches the reports waiting on a session into one wake, and clears the obligation", async () => {
		const dirs = await mkdtemp(join(tmpdir(), "acoder-report-test-"));
		let platform: PlatformServer | undefined;
		try {
			platform = await startPlatform({
				dataDir: join(dirs, "data"),
				configDir: join(dirs, "config"),
				port: 0,
				reach: false as const,
				session: { cwd: dirs, agentDir: join(dirs, "agent"), faux: true },
			});
			const post = (path: string, body: unknown) =>
				platformFetch(platform!, path, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body),
				});
			await post("/api/sessions/parent/turn", { prompt: "hello" });

			const first = await post("/api/sessions/parent/report", { from: "helper", text: "the first result" });
			expect(first.status).toBe(200);
			expect(((await first.json()) as { held: number }).held).toBe(1);
			const second = await post("/api/sessions/parent/report", { from: "other", text: "the second result" });
			expect(((await second.json()) as { held: number }).held).toBe(2);

			// The obligation and the waiting reports are visible while the batch is held.
			const held = JSON.parse(await readFile(join(dirs, "data", "sessions", "parent.json"), "utf8")) as {
				owed?: boolean;
				pendingReports?: { from: string }[];
			};
			expect(held.owed).toBe(true);
			expect(held.pendingReports?.map((report) => report.from)).toEqual(["helper", "other"]);

			// One wake carries both, and the obligation goes with it.
			await new Promise((resolve) => setTimeout(resolve, 3000));
			const transcript = await (await platformFetch(platform!, "/api/sessions/parent/transcript")).text();
			expect(transcript).toContain("[agent report] helper: the first result");
			expect(transcript).toContain("[agent report] other: the second result");
			const after = JSON.parse(await readFile(join(dirs, "data", "sessions", "parent.json"), "utf8")) as {
				owed?: boolean;
				pendingReports?: unknown[];
			};
			expect(after.owed).toBe(false);
			expect(after.pendingReports).toEqual([]);
		} finally {
			await platform?.close();
			await rm(dirs, { recursive: true, force: true });
		}
	});
});
