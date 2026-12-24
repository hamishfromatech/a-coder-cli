import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	type AccessData,
	type ElevationRow,
	lockedFieldsOf,
	lockRefusal,
	type RoleRow,
	roleAt,
	sameJson,
	type ThingsCaller,
	ticksAt,
	ticksForKind,
	workspaceRow,
} from "../src/api/v1/things.ts";
import { type PlatformServer, platformFetch, startPlatform } from "../src/index.ts";

const platforms: PlatformServer[] = [];

afterEach(async () => {
	for (const platform of platforms.splice(0)) await platform.close();
});

describe("things permission matrix", () => {
	const root = workspaceRow({ id: "root", kind: "acoder.coding.project", name: "Root" });
	const priv = workspaceRow({ id: "priv", kind: "acoder.coding.project", name: "Priv", parent: root, private: true });
	const deep = workspaceRow({ id: "deep", kind: "acoder.coding.project", name: "Deep", parent: priv });
	const roles: RoleRow[] = [
		{ at: "root", party: "person:alice", role: "editor" },
		{ at: "priv", party: "person:bob", role: "viewer" },
	];
	const data: AccessData = {
		workspaces: new Map([
			[root.id, root],
			[priv.id, priv],
			[deep.id, deep],
		]),
		things: new Map(),
		roles,
		elevations: [],
	};
	const alice: ThingsCaller = { kind: "user", id: "alice" };
	const bob: ThingsCaller = { kind: "user", id: "bob" };

	it("stops the role walk at a private place but counts the private place's own rows", () => {
		// Alice is an Editor at the root; the private place above `deep` stops her walk, so she has nothing below it.
		expect(roleAt(alice, "root", data)).toBe("editor");
		expect(roleAt(alice, "priv", data)).toBe("none");
		expect(roleAt(alice, "deep", data)).toBe("none");
		// Bob's row at the private place itself counts for everything below it.
		expect(roleAt(bob, "priv", data)).toBe("viewer");
		expect(roleAt(bob, "deep", data)).toBe("viewer");
	});

	it("grants Admin across a private place by elevation and drops it once the deadline passes", () => {
		const elevations: ElevationRow[] = [
			{ at: "priv", party: "person:alice", until: 0, grantedAt: 100, by: "server", request: "" },
		];
		const elevated: AccessData = { ...data, elevations };
		// `until` 0 means until taken back, and the Admin pass crosses the private place.
		expect(roleAt(alice, "priv", elevated)).toBe("admin");
		expect(roleAt(alice, "deep", elevated)).toBe("admin");
		const expiring: AccessData = {
			...data,
			elevations: [{ at: "priv", party: "person:alice", until: 1000, grantedAt: 100, by: "server", request: "" }],
		};
		expect(roleAt(alice, "deep", expiring, 500)).toBe("admin");
		expect(roleAt(alice, "deep", expiring, 2000)).toBe("none");
	});

	it("denies a missing target and an ungranted place alike, with no existence oracle", () => {
		const stranger: ThingsCaller = { kind: "user", id: "mallory" };
		expect(roleAt(stranger, "missing", data)).toBe("none");
		expect(roleAt(stranger, "priv", data)).toBe("none");
		expect(roleAt(stranger, "missing", data)).toBe(roleAt(stranger, "priv", data));
		expect(() => ticksAt(stranger, "missing", data)).toThrow("denied");
		expect(() => ticksAt(stranger, "priv", data)).toThrow("denied");
	});

	it("filters people-only and agent-only ticks by the caller's party kind", () => {
		const agent: ThingsCaller = { kind: "worker", session: "s1" };
		const person: ThingsCaller = { kind: "user", id: "alice" };
		expect([...ticksForKind("acoder.sessions.session", "editor", agent)].sort()).toEqual([
			"configure",
			"create",
			"read",
			"spawn",
		]);
		expect([...ticksForKind("acoder.sessions.session", "editor", person)].sort()).toEqual([
			"archive",
			"configure",
			"create",
			"make",
			"read",
			"send",
			"stop",
		]);
		expect([...ticksForKind("acoder.coding.project", "editor", agent)].sort()).toEqual([
			"configure",
			"create",
			"read",
		]);
		expect([...ticksForKind("acoder.coding.project", "editor", person)].sort()).toEqual([
			"configure",
			"create",
			"make",
			"read",
		]);
	});
});

describe("device-policy lock semantics", () => {
	it("compares JSON values structurally", () => {
		expect(sameJson({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })).toBe(true);
		expect(sameJson({ a: 1 }, { a: 2 })).toBe(false);
		expect(sameJson({ a: 1 }, { a: 1, b: 2 })).toBe(false);
		expect(sameJson([1, 2], [2, 1])).toBe(false);
		expect(sameJson("x", "x")).toBe(true);
		expect(sameJson(null, null)).toBe(true);
		expect(sameJson(null, {})).toBe(false);
		expect(sameJson({ a: undefined }, {})).toBe(false);
	});

	it("refuses any write of a locked field that is not the locked value", () => {
		const locked = { name: "Canonical", data: { status: "open" } };
		// An unlocked field takes any write, and a write that changes nothing passes even on a locked field.
		expect(lockRefusal("k", locked, "workspace", "a", "b")).toBeUndefined();
		expect(lockRefusal("k", locked, "name", "Canonical", "Canonical")).toBeUndefined();
		// Setting exactly the locked value passes (data compares as parsed JSON; key order does not matter).
		expect(lockRefusal("k", locked, "data", { status: "closed" }, { status: "open" })).toBeUndefined();
		expect(lockRefusal("k", locked, "data", { status: "open" }, { status: "open" })).toBeUndefined();
		// Any other value is refused, naming the kind and the field.
		expect(lockRefusal("k", locked, "name", "Old", "Other")).toBe(
			"policy-locked: k's name is locked by device policy",
		);
		expect(lockRefusal("k", locked, "data", { status: "open" }, { status: "open", extra: 1 })).toBe(
			"policy-locked: k's data is locked by device policy",
		);
		// Creation (no prior value) is held to the same rule.
		expect(lockRefusal("k", locked, "name", undefined, "Canonical")).toBeUndefined();
		expect(lockRefusal("k", locked, "name", undefined, "Other")).toBe(
			"policy-locked: k's name is locked by device policy",
		);
	});

	it("finds a kind's locked fields and leaves kinds without a row unlocked", () => {
		const rows = [
			{ kind: "a", denied: false, locked: { name: "X" } },
			{ kind: "b", denied: true, locked: {} },
		];
		expect(lockedFieldsOf(rows, "a")).toEqual({ name: "X" });
		expect(lockedFieldsOf(rows, "b")).toEqual({});
		expect(lockedFieldsOf(rows, "c")).toBeUndefined();
	});
});

describe("policy locks HTTP API", () => {
	it("locks a kind's fields to device-policy values, binding every write including the admin's", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-things-locks-test-"));
		const dataDir = join(base, "data");
		const configDir = join(base, "config");
		let platform = await startPlatform({ dataDir, configDir, port: 0, reach: false });
		platforms.push(platform);

		const call = async (method: string, path: string, body?: unknown): Promise<Response> =>
			platformFetch(platform, path, {
				method,
				headers: { "content-type": "application/json" },
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
			});
		const setPolicy = async (body: unknown): Promise<number> =>
			(await call("POST", "/api/things/kinds/policy", body)).status;
		type PolicyRow = { readonly kind: string; readonly denied: boolean; readonly locked: Record<string, unknown> };
		const policy = async (): Promise<PolicyRow[]> => {
			const response = await call("GET", "/api/things/kinds/policy");
			expect(response.status).toBe(200);
			return (await response.json()) as PolicyRow[];
		};

		const createdProject = await call("POST", "/api/things/workspaces", {
			kind: "acoder.coding.project",
			name: "Locks",
		});
		expect(createdProject.status).toBe(200);
		const project = (await createdProject.json()) as { readonly id: string };
		const createComment = (name: string, data = "{}") =>
			call("POST", `/api/things/workspaces/${project.id}/things`, {
				kind: "acoder.coding.review-comment",
				name,
				data,
			});

		// The owner (an admin caller) locks the kind's name and data to device-policy values.
		const lock = { name: "Canonical", data: { status: "open" } };
		expect(await setPolicy({ kind: "acoder.coding.review-comment", locked: lock })).toBe(200);
		expect(await policy()).toEqual([{ kind: "acoder.coding.review-comment", denied: false, locked: lock }]);

		// Creation must set exactly the locked values...
		const wrongName = await createComment("Not canonical");
		expect(wrongName.status).toBe(403);
		expect(await wrongName.text()).toBe(
			"policy-locked: acoder.coding.review-comment's name is locked by device policy",
		);
		const wrongData = await createComment("Canonical", '{"status":"closed"}');
		expect(wrongData.status).toBe(403);
		expect(await wrongData.text()).toBe(
			"policy-locked: acoder.coding.review-comment's data is locked by device policy",
		);
		// ...and the thing made with them is.
		const made = await createComment("Canonical", '{"status":"open"}');
		expect(made.status).toBe(200);
		const thing = (await made.json()) as { readonly id: string };

		// Every write of a locked field is checked, including the admin's: the rename is refused, the no-op passes...
		expect((await call("PATCH", `/api/things/things/${thing.id}`, { name: "Something else" })).status).toBe(403);
		expect((await call("PATCH", `/api/things/things/${thing.id}`, { name: "Canonical" })).status).toBe(200);
		// ...and so is the status change the data lock does not allow.
		const statusChange = await call("POST", `/api/things/things/${thing.id}/request-status`, { status: "accepted" });
		expect(statusChange.status).toBe(403);
		expect(await statusChange.text()).toBe(
			"policy-locked: acoder.coding.review-comment's data is locked by device policy",
		);

		// A locked kind's things cannot be hidden, but showing and resetting still work.
		const hide = await call("PUT", `/api/things/things/${thing.id}/switch`, { shown: false });
		expect(hide.status).toBe(403);
		expect(await hide.text()).toContain("cannot be hidden");
		expect((await call("PUT", `/api/things/things/${thing.id}/switch`, { shown: true })).status).toBe(200);
		expect((await call("DELETE", `/api/things/things/${thing.id}/switch`)).status).toBe(200);

		// The deny flag and the lock are independent: a denied kind refuses creation outright, first.
		expect(
			await setPolicy({ kind: "acoder.coding.review-comment", denied: true, locked: { name: "Canonical" } }),
		).toBe(200);
		const deniedCreate = await createComment("Canonical");
		expect(deniedCreate.status).toBe(403);
		expect(await deniedCreate.text()).toBe("kind denied: acoder.coding.review-comment");

		// A policy write replaces the whole row: sending only `denied` resets the lock (documented behaviour)...
		expect(await setPolicy({ kind: "acoder.coding.review-comment", denied: false })).toBe(200);
		expect(await policy()).toEqual([{ kind: "acoder.coding.review-comment", denied: false, locked: {} }]);
		// ...and with the lock gone, the edit it refused passes.
		expect((await call("PATCH", `/api/things/things/${thing.id}`, { name: "Something else" })).status).toBe(200);

		// Bad bodies are 400s: `locked` must be an object, and one of denied/locked must be given.
		expect(await setPolicy({ kind: "acoder.coding.review-comment", locked: "no" })).toBe(400);
		expect(await setPolicy({ kind: "acoder.coding.review-comment", locked: [1] })).toBe(400);
		expect(await setPolicy({ kind: "acoder.coding.review-comment" })).toBe(400);

		// The locks live in the server's Chord store: a restart sees the same rows and keeps enforcing them.
		expect(await setPolicy({ kind: "acoder.coding.review-comment", locked: { name: "Canonical" } })).toBe(200);
		await platform.close();
		platform = await startPlatform({ dataDir, configDir, port: 0, reach: false });
		platforms.push(platform);
		expect(await policy()).toEqual([
			{ kind: "acoder.coding.review-comment", denied: false, locked: { name: "Canonical" } },
		]);
		expect((await call("PATCH", `/api/things/things/${thing.id}`, { name: "Other" })).status).toBe(403);

		await platform.close();
		await rm(base, { recursive: true, force: true });
	}, 120_000);
});
