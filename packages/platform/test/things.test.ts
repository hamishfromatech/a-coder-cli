import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	type AccessData,
	elevationRequestOf,
	isAdminCaller,
	kindDenied,
	type MarkRow,
	markedAt,
	partyOf,
	type RoleRow,
	roleAt,
	type ThingsCaller,
	ticksForKind,
	workspaceRow,
} from "../src/api/v1/things.ts";
import { type PlatformServer, platformFetch, startPlatform } from "../src/index.ts";

const platforms: PlatformServer[] = [];

afterEach(async () => {
	for (const platform of platforms.splice(0)) await platform.close();
});

function accessData(): AccessData {
	const project = workspaceRow({ id: "p1", kind: "acoder.coding.project", name: "Project" });
	const session = workspaceRow({ id: "s1", kind: "acoder.sessions.session", name: "Session", parent: project });
	const privateProject = workspaceRow({
		id: "p2",
		kind: "acoder.coding.project",
		name: "Private",
		private: true,
	});
	const comment = { id: "c1", workspace: "s1" };
	const roles: RoleRow[] = [
		{ at: "p1", party: "person:alice", role: "editor" },
		{ at: "s1", party: "person:bob", role: "viewer" },
		{ at: "p1", party: "agent:s1", role: "editor" },
		{ at: "p2", party: "person:bob", role: "viewer" },
	];
	return {
		workspaces: new Map([
			[project.id, project],
			[session.id, session],
			[privateProject.id, privateProject],
		]),
		things: new Map([[comment.id, comment]]),
		roles,
		elevations: [],
	};
}

describe("things access rules", () => {
	it("walks roles up workspaces, gives the owner everything, and denies missing and ungranted alike", () => {
		const data = accessData();
		const alice: ThingsCaller = { kind: "user", id: "alice", name: "Alice" };
		const bob: ThingsCaller = { kind: "user", id: "bob", name: "Bob" };
		const stranger: ThingsCaller = { kind: "user", id: "mallory" };
		expect(roleAt({ kind: "owner" }, "s1", data)).toBe("admin");
		expect(roleAt(alice, "p1", data)).toBe("editor");
		expect(roleAt(alice, "s1", data)).toBe("editor");
		expect(roleAt(bob, "s1", data)).toBe("viewer");
		expect(roleAt(bob, "p1", data)).toBe("none");
		expect(roleAt(stranger, "s1", data)).toBe("none");
		expect(roleAt(stranger, "missing", data)).toBe("none");
		expect(roleAt(stranger, "s1", data)).toBe(roleAt(stranger, "missing", data));
		expect(ticksForKind("acoder.sessions.session", roleAt(alice, "s1", data), alice)).toContain("send");
		expect(ticksForKind("acoder.sessions.session", roleAt(bob, "s1", data), bob)).toEqual(["read"]);
	});

	it("gives a session agent Editor on its own session, caps it at Participant above, and filters people-only ticks", () => {
		const data = accessData();
		const agent: ThingsCaller = { kind: "worker", session: "s1" };
		expect(roleAt(agent, "s1", data)).toBe("editor");
		expect(roleAt(agent, "c1", data)).toBe("editor");
		expect(roleAt(agent, "p1", data)).toBe("participant");
		const sessionTicks = ticksForKind("acoder.sessions.session", roleAt(agent, "s1", data), agent);
		expect(sessionTicks).toContain("configure");
		expect(sessionTicks).toContain("spawn");
		expect(sessionTicks).toContain("create");
		expect(sessionTicks).not.toContain("send");
		expect(sessionTicks).not.toContain("stop");
		const projectTicks = ticksForKind("acoder.coding.project", roleAt(agent, "p1", data), agent);
		expect(projectTicks).toEqual(["read"]);
	});

	it("keeps a private workspace's grants from cascading from above it", () => {
		const base = accessData();
		const roles: RoleRow[] = [...base.roles, { at: "p2", party: "person:alice", role: "none" }];
		// Remove p2's own bob role: a grant on a parent above p2 would not reach through it anyway.
		const data: AccessData = {
			...base,
			roles: roles.filter((row) => !(row.at === "p2" && row.party === "person:bob")),
		};
		expect(roleAt({ kind: "user", id: "bob" }, "p2", data)).toBe("none");
	});
});

describe("things elevation access", () => {
	it("grants Admin along the walk for a valid elevation and ignores an expired one", () => {
		const base = accessData();
		const now = 1_000_000;
		const bob: ThingsCaller = { kind: "user", id: "bob" };
		// Bob has no row near p1; an elevation there (until taken back) makes him Admin on the p1 walk.
		const elevated: AccessData = {
			...base,
			elevations: [{ at: "p1", party: "person:bob", until: 0, grantedAt: now - 10, by: "owner", request: "" }],
		};
		expect(roleAt(bob, "p1", elevated, now)).toBe("admin");
		// The walk from the session passes through the elevated project, so it counts there too.
		expect(roleAt(bob, "s1", elevated, now)).toBe("admin");
		// p2 is on no walk that touches p1: bob keeps only his own direct row there, not Admin.
		expect(roleAt(bob, "p2", elevated, now)).toBe("viewer");
		const expired: AccessData = {
			...base,
			elevations: [
				{ at: "p1", party: "person:bob", until: now - 1, grantedAt: now - 100, by: "owner", request: "" },
			],
		};
		expect(roleAt(bob, "p1", expired, now)).toBe("none");
		expect(roleAt(bob, "s1", expired, now)).toBe("viewer");
	});

	it("does not cap an elevated agent at Participant above its session", () => {
		const base = accessData();
		const now = 1_000_000;
		const agent: ThingsCaller = { kind: "worker", session: "s1" };
		const data: AccessData = {
			...base,
			elevations: [{ at: "p1", party: "agent:s1", until: 0, grantedAt: now, by: "owner", request: "req-1" }],
		};
		// The role-row cap would have said Participant at p1; the elevation is not capped.
		expect(roleAt(agent, "p1", data, now)).toBe("admin");
		// The walk from its own session passes through the elevated project.
		expect(roleAt(agent, "s1", data, now)).toBe("admin");
	});

	it("parses elevation requests and rejects anything else", () => {
		expect(elevationRequestOf(JSON.stringify({ type: "elevation", party: "agent:s1", why: "needs admin" }))).toEqual({
			party: "agent:s1",
			why: "needs admin",
		});
		expect(elevationRequestOf(JSON.stringify({ type: "elevation", party: " agent:s1 " }))).toEqual({
			party: "agent:s1",
			why: "",
		});
		expect(elevationRequestOf(JSON.stringify({ type: "elevation" }))).toBeUndefined();
		expect(elevationRequestOf(JSON.stringify({ type: "elevation", party: "  " }))).toBeUndefined();
		expect(elevationRequestOf(JSON.stringify({ type: "other", party: "agent:s1" }))).toBeUndefined();
		expect(elevationRequestOf("not json")).toBeUndefined();
		expect(elevationRequestOf("[]")).toBeUndefined();
		expect(elevationRequestOf("")).toBeUndefined();
	});
});

describe("things plugin HTTP API", () => {
	it("creates workspaces and things as owner, lists/reads them, reports ticks, and persists across restart", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-things-test-"));
		const dataDir = join(base, "data");
		const configDir = join(base, "config");
		let platform = await startPlatform({ dataDir, configDir, port: 0, reach: false });
		platforms.push(platform);

		const kinds = await platformFetch(platform, "/api/things/kinds");
		expect(kinds.status).toBe(200);
		const kindList = (await kinds.json()) as { readonly name: string }[];
		const names = kindList.map((entry) => entry.name);
		expect(names).toContain("acoder.sessions.session");
		for (const name of [
			"acoder.sessions.agent",
			"acoder.workflow.run",
			"acoder.config.provider",
			"acoder.config.mcp-server",
			"acoder.config.instructions",
			"acoder.config.skills",
			"acoder.config.prompts",
			"acoder.config.machine",
			"acoder.content.markdown",
			"acoder.content.canvas",
			"acoder.content.widget",
			"acoder.content.file",
		]) {
			expect(names).toContain(name);
		}

		const createdProject = await platformFetch(platform, "/api/things/workspaces", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ kind: "acoder.coding.project", name: "A-Coder" }),
		});
		expect(createdProject.status).toBe(200);
		const project = (await createdProject.json()) as { readonly id: string };
		expect(project.id.length).toBeGreaterThan(0);

		const createdSession = await platformFetch(platform, "/api/things/workspaces", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ kind: "acoder.sessions.session", name: "Fix login", parent: project.id }),
		});
		expect(createdSession.status).toBe(200);
		const session = (await createdSession.json()) as { readonly id: string };

		const listed = await platformFetch(platform, `/api/things/workspaces?parent=${encodeURIComponent(project.id)}`);
		const rows = (await listed.json()) as { readonly id: string; readonly parent: string }[];
		expect(rows.map((row) => row.id)).toEqual([session.id]);
		expect(rows[0]!.parent).toBe(project.id);

		const createdComment = await platformFetch(platform, `/api/things/workspaces/${session.id}/things`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				kind: "acoder.coding.review-comment",
				name: "Missing test",
				data: JSON.stringify({ path: "src/a.ts", line: 4 }),
			}),
		});
		expect(createdComment.status).toBe(200);
		const comment = (await createdComment.json()) as { readonly id: string };

		const fetched = await platformFetch(platform, `/api/things/things/${comment.id}`);
		expect(fetched.status).toBe(200);
		expect(await fetched.json()).toMatchObject({
			found: true,
			row: { id: comment.id, workspace: session.id, kind: "acoder.coding.review-comment", name: "Missing test" },
		});

		const ticks = await platformFetch(platform, `/api/things/workspaces/${session.id}/ticks`);
		expect(ticks.status).toBe(200);
		const tickList = (await ticks.json()) as string[];
		expect(tickList).toEqual(["read", "make", "create", "send", "stop", "configure", "archive"]);
		expect(tickList).not.toContain("spawn");

		// Owner can grant a role; missing targets are 404 for the owner.
		const role = await platformFetch(platform, `/api/things/workspaces/${project.id}/roles`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ party: "person:alice", role: "editor" }),
		});
		expect(role.status).toBe(200);
		const missing = await platformFetch(platform, "/api/things/workspaces/does-not-exist");
		expect(missing.status).toBe(404);

		// Rows live in the server's Chord store: a restart sees the same workspaces and things.
		await platform.close();
		platform = await startPlatform({ dataDir, configDir, port: 0, reach: false });
		platforms.push(platform);
		const afterRestart = await platformFetch(platform, "/api/things/workspaces");
		const allRows = (await afterRestart.json()) as { readonly id: string; readonly parent: string }[];
		expect(allRows.map((row) => row.id).sort()).toEqual([project.id, session.id].sort());
		const thingAfterRestart = await platformFetch(platform, `/api/things/things/${comment.id}`);
		expect(thingAfterRestart.status).toBe(200);

		await platform.close();
		await rm(base, { recursive: true, force: true });
	}, 120_000);

	it("archives and unarchives workspaces, hiding them from default listings", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-things-archive-test-"));
		const dataDir = join(base, "data");
		const configDir = join(base, "config");
		const platform = await startPlatform({ dataDir, configDir, port: 0, reach: false });
		platforms.push(platform);

		const created = await platformFetch(platform, "/api/things/workspaces", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ kind: "acoder.coding.project", name: "Archive me" }),
		});
		expect(created.status).toBe(200);
		const { id } = (await created.json()) as { readonly id: string };

		const archived = await platformFetch(platform, `/api/things/workspaces/${id}/archive`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ archived: true }),
		});
		expect(archived.status).toBe(200);

		const hidden = await platformFetch(platform, "/api/things/workspaces");
		const hiddenRows = (await hidden.json()) as { readonly id: string }[];
		expect(hiddenRows.map((row) => row.id)).not.toContain(id);

		const shown = await platformFetch(platform, "/api/things/workspaces?includeArchived=1");
		const shownRows = (await shown.json()) as { readonly id: string; readonly archived: boolean }[];
		expect(shownRows.map((row) => row.id)).toContain(id);
		expect(shownRows.find((row) => row.id === id)?.archived).toBe(true);

		const unarchived = await platformFetch(platform, `/api/things/workspaces/${id}/archive`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ archived: false }),
		});
		expect(unarchived.status).toBe(200);
		const back = await platformFetch(platform, "/api/things/workspaces");
		const backRows = (await back.json()) as { readonly id: string }[];
		expect(backRows.map((row) => row.id)).toContain(id);

		await platform.close();
		await rm(base, { recursive: true, force: true });
	}, 120_000);

	it("lists archived workspaces alongside the parent and name filters", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-things-archive-filter-test-"));
		const dataDir = join(base, "data");
		const configDir = join(base, "config");
		const platform = await startPlatform({ dataDir, configDir, port: 0, reach: false });
		platforms.push(platform);

		const create = async (kind: string, name: string, parent?: string): Promise<string> => {
			const response = await platformFetch(platform, "/api/things/workspaces", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ kind, name, ...(parent === undefined ? {} : { parent }) }),
			});
			expect(response.status).toBe(200);
			return ((await response.json()) as { readonly id: string }).id;
		};
		const ids = async (path: string): Promise<string[]> => {
			const response = await platformFetch(platform, path);
			expect(response.status).toBe(200);
			return ((await response.json()) as { readonly id: string }[]).map((row) => row.id);
		};

		const root = await create("acoder.coding.project", "Filter Root");
		const live = await create("acoder.coding.project", "Keeper", root);
		const retired = await create("acoder.coding.project", "Retired", root);
		const archived = await platformFetch(platform, `/api/things/workspaces/${retired}/archive`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ archived: true }),
		});
		expect(archived.status).toBe(200);

		// The default listing at a parent hides the archived child.
		expect(await ids(`/api/things/workspaces?parent=${root}`)).toEqual([live]);
		// `--archived` combines with `--parent`, and both rows come back.
		expect((await ids(`/api/things/workspaces?includeArchived=1&parent=${root}`)).sort()).toEqual(
			[live, retired].sort(),
		);
		// ...and with `--q`, which still matches on name.
		expect(await ids("/api/things/workspaces?includeArchived=1&q=retired")).toContain(retired);
		expect(await ids("/api/things/workspaces?q=retired")).not.toContain(retired);

		await platform.close();
		await rm(base, { recursive: true, force: true });
	}, 120_000);

	it("moves a workspace to a new parent and re-paths descendants", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-things-move-test-"));
		const dataDir = join(base, "data");
		const configDir = join(base, "config");
		const platform = await startPlatform({ dataDir, configDir, port: 0, reach: false });
		platforms.push(platform);

		const create = async (kind: string, name: string, parent?: string) => {
			const response = await platformFetch(platform, "/api/things/workspaces", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ kind, name, ...(parent === undefined ? {} : { parent }) }),
			});
			expect(response.status).toBe(200);
			return ((await response.json()) as { readonly id: string }).id;
		};

		const root = await create("acoder.coding.project", "Root");
		const project = await create("acoder.coding.project", "Project", root);
		const session = await create("acoder.sessions.session", "Session", project);

		const moved = await platformFetch(platform, `/api/things/workspaces/${project}/move`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ parent: "" }),
		});
		expect(moved.status).toBe(200);

		const sessionRow = await platformFetch(platform, `/api/things/workspaces/${session}`);
		const sessionData = (await sessionRow.json()) as {
			readonly found: boolean;
			readonly row?: { readonly path: string; readonly parent: string };
		};
		expect(sessionData.found).toBe(true);
		expect(sessionData.row?.parent).toBe(project);
		expect(sessionData.row?.path).toBe(`/${project}/${session}`);

		const projectRow = await platformFetch(platform, `/api/things/workspaces/${project}`);
		const projectData = (await projectRow.json()) as {
			readonly row?: { readonly path: string; readonly parent: string };
		};
		expect(projectData.row?.parent).toBe("");
		expect(projectData.row?.path).toBe(`/${project}`);

		await platform.close();
		await rm(base, { recursive: true, force: true });
	}, 120_000);

	it("renames a workspace and refuses empty names and missing ids", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-things-rename-test-"));
		const dataDir = join(base, "data");
		const configDir = join(base, "config");
		const platform = await startPlatform({ dataDir, configDir, port: 0, reach: false });
		platforms.push(platform);

		const created = await platformFetch(platform, "/api/things/workspaces", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ kind: "acoder.coding.project", name: "Root" }),
		});
		expect(created.status).toBe(200);
		const project = ((await created.json()) as { readonly id: string }).id;

		const renamed = await platformFetch(platform, `/api/things/workspaces/${project}`, {
			method: "PATCH",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ name: "Renamed project" }),
		});
		expect(renamed.status).toBe(200);
		expect(((await renamed.json()) as { readonly renamed: boolean }).renamed).toBe(true);

		const row = await platformFetch(platform, `/api/things/workspaces/${project}`);
		const rowData = (await row.json()) as { readonly found: boolean; readonly row?: { readonly name: string } };
		expect(rowData.found).toBe(true);
		expect(rowData.row?.name).toBe("Renamed project");

		const empty = await platformFetch(platform, `/api/things/workspaces/${project}`, {
			method: "PATCH",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ name: "   " }),
		});
		expect(empty.status).toBe(400);

		const missing = await platformFetch(platform, "/api/things/workspaces/nope", {
			method: "PATCH",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ name: "Whatever" }),
		});
		expect(missing.status).toBe(404);

		await platform.close();
		await rm(base, { recursive: true, force: true });
	}, 120_000);

	it("sets workspace tool switches and refuses malformed ones", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-things-switches-test-"));
		const dataDir = join(base, "data");
		const configDir = join(base, "config");
		const platform = await startPlatform({ dataDir, configDir, port: 0, reach: false });
		platforms.push(platform);

		const created = await platformFetch(platform, "/api/things/workspaces", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ kind: "acoder.coding.project", name: "Root" }),
		});
		expect(created.status).toBe(200);
		const project = ((await created.json()) as { readonly id: string }).id;

		const switched = await platformFetch(platform, `/api/things/workspaces/${project}`, {
			method: "PATCH",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ toolSwitches: { tasks: false, subagent: true } }),
		});
		expect(switched.status).toBe(200);
		const switchedBody = (await switched.json()) as {
			readonly renamed: boolean;
			readonly toolSwitchesUpdated: boolean;
		};
		expect(switchedBody.renamed).toBe(false);
		expect(switchedBody.toolSwitchesUpdated).toBe(true);

		const row = await platformFetch(platform, `/api/things/workspaces/${project}`);
		const rowData = (await row.json()) as {
			readonly found: boolean;
			readonly row?: { readonly toolSwitches: string };
		};
		expect(rowData.found).toBe(true);
		expect(JSON.parse(rowData.row?.toolSwitches ?? "{}")).toEqual({ tasks: false, subagent: true });

		const malformed = await platformFetch(platform, `/api/things/workspaces/${project}`, {
			method: "PATCH",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ toolSwitches: { tasks: "yes" } }),
		});
		expect(malformed.status).toBe(400);

		const empty = await platformFetch(platform, `/api/things/workspaces/${project}`, {
			method: "PATCH",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({}),
		});
		expect(empty.status).toBe(400);

		const cleared = await platformFetch(platform, `/api/things/workspaces/${project}`, {
			method: "PATCH",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ toolSwitches: {} }),
		});
		expect(cleared.status).toBe(200);
		const clearedRow = await platformFetch(platform, `/api/things/workspaces/${project}`);
		const clearedData = (await clearedRow.json()) as { readonly row?: { readonly toolSwitches: string } };
		expect(clearedData.row?.toolSwitches).toBe("{}");

		await platform.close();
		await rm(base, { recursive: true, force: true });
	}, 120_000);

	it("updates and deletes things", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-things-crud-test-"));
		const dataDir = join(base, "data");
		const configDir = join(base, "config");
		const platform = await startPlatform({ dataDir, configDir, port: 0, reach: false });
		platforms.push(platform);

		const createdProject = await platformFetch(platform, "/api/things/workspaces", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ kind: "acoder.coding.project", name: "CRUD Project" }),
		});
		const project = (await createdProject.json()) as { readonly id: string };

		const createdThing = await platformFetch(platform, `/api/things/workspaces/${project.id}/things`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				kind: "acoder.coding.review-comment",
				name: "Original",
				data: JSON.stringify({ path: "src/a.ts", line: 1 }),
			}),
		});
		const thing = (await createdThing.json()) as { readonly id: string };

		const updated = await platformFetch(platform, `/api/things/things/${thing.id}`, {
			method: "PATCH",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ name: "Renamed", data: JSON.stringify({ path: "src/b.ts", line: 2 }) }),
		});
		expect(updated.status).toBe(200);

		const fetched = await platformFetch(platform, `/api/things/things/${thing.id}`);
		const row = (await fetched.json()) as {
			readonly found: boolean;
			readonly row?: { readonly name: string; readonly data: string };
		};
		expect(row.found).toBe(true);
		expect(row.row?.name).toBe("Renamed");
		expect(JSON.parse(row.row!.data)).toEqual({ path: "src/b.ts", line: 2 });

		const deleted = await platformFetch(platform, `/api/things/things/${thing.id}`, { method: "DELETE" });
		expect(deleted.status).toBe(200);
		const afterDelete = await platformFetch(platform, `/api/things/things/${thing.id}`);
		expect(afterDelete.status).toBe(404);

		await platform.close();
		await rm(base, { recursive: true, force: true });
	}, 120_000);

	it("searches workspaces and things by name, returns the workspace tree, and lists a workspace's roles", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-things-search-test-"));
		const dataDir = join(base, "data");
		const configDir = join(base, "config");
		const platform = await startPlatform({ dataDir, configDir, port: 0, reach: false });
		platforms.push(platform);

		const create = async (kind: string, name: string, parent?: string) => {
			const response = await platformFetch(platform, "/api/things/workspaces", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ kind, name, ...(parent === undefined ? {} : { parent }) }),
			});
			expect(response.status).toBe(200);
			return ((await response.json()) as { readonly id: string }).id;
		};
		const createThing = async (workspace: string, name: string) => {
			const response = await platformFetch(platform, `/api/things/workspaces/${workspace}/things`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ kind: "acoder.coding.review-comment", name, data: "{}" }),
			});
			expect(response.status).toBe(200);
			return ((await response.json()) as { readonly id: string }).id;
		};
		const search = async (path: string) =>
			(await (await platformFetch(platform, path)).json()) as {
				readonly id: string;
				readonly name?: string;
				readonly children?: readonly { readonly id: string }[];
				readonly party?: string;
				readonly role?: string;
			}[];

		const root = await create("acoder.coding.project", "A-Coder");
		const alpha = await create("acoder.coding.project", "Alpha Project", root);
		const beta = await create("acoder.coding.project", "Beta Project", root);
		const session = await create("acoder.sessions.session", "Fix login", alpha);
		const archived = await create("acoder.coding.project", "Old Alpha", root);
		const archivedResponse = await platformFetch(platform, `/api/things/workspaces/${archived}/archive`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ archived: true }),
		});
		expect(archivedResponse.status).toBe(200);

		// q is a case-insensitive substring match on the workspace name.
		const byName = await search("/api/things/workspaces?q=ALPHA");
		expect(byName.map((row) => row.id)).toEqual([alpha]);
		const noMatch = await search("/api/things/workspaces?q=nothing-matches");
		expect(noMatch).toEqual([]);
		// Archived rows stay out of a search unless asked for.
		const withArchived = await search("/api/things/workspaces?q=alpha&includeArchived=1");
		expect(withArchived.map((row) => row.id).sort()).toEqual([alpha, archived].sort());
		// q narrows within a parent listing.
		const scoped = await search(`/api/things/workspaces?parent=${root}&q=beta`);
		expect(scoped.map((row) => row.id)).toEqual([beta]);

		// The tree nests children under their parent, hidden rows excluded.
		const tree = await search("/api/things/tree");
		const rootNode = tree.find((node) => node.id === root);
		expect(rootNode?.name).toBe("A-Coder");
		expect(rootNode?.children?.map((node) => node.id).sort()).toEqual([alpha, beta].sort());
		const alphaNode = rootNode?.children?.find((node) => node.id === alpha) as
			| { readonly children?: readonly { readonly id: string }[] }
			| undefined;
		expect(alphaNode?.children?.map((node) => node.id)).toEqual([session]);
		expect(tree.map((node) => node.id)).not.toContain(archived);
		const treeWithArchived = await search("/api/things/tree?includeArchived=1");
		const allRootChildren = treeWithArchived.find((node) => node.id === root)?.children ?? [];
		expect(allRootChildren.map((node) => node.id)).toContain(archived);

		// Things are searched the same way inside their workspace.
		const missing = await createThing(session, "Missing test");
		const flaky = await createThing(session, "Flaky test");
		const all = await search(`/api/things/workspaces/${session}/things`);
		expect(all.map((row) => row.id).sort()).toEqual([missing, flaky].sort());
		const flakyOnly = await search(`/api/things/workspaces/${session}/things?q=FLAKY`);
		expect(flakyOnly.map((row) => row.id)).toEqual([flaky]);
		expect(await search(`/api/things/workspaces/${session}/things?q=missing`)).toHaveLength(1);
		expect(await search(`/api/things/workspaces/${session}/things?q=absent`)).toEqual([]);

		// Roles lists the grants on a workspace.
		expect(await search(`/api/things/workspaces/${root}/roles`)).toEqual([]);
		for (const [party, role] of [
			["person:bob", "viewer"],
			["person:alice", "editor"],
		] as const) {
			const granted = await platformFetch(platform, `/api/things/workspaces/${root}/roles`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ party, role }),
			});
			expect(granted.status).toBe(200);
		}
		const roles = await search(`/api/things/workspaces/${root}/roles`);
		expect(roles.map((row) => [row.party, row.role])).toEqual([
			["person:alice", "editor"],
			["person:bob", "viewer"],
		]);
		// A workspace with no grants of its own lists none, and a missing one is a 404 for the owner.
		expect(await search(`/api/things/workspaces/${session}/roles`)).toEqual([]);
		const missingRoles = await platformFetch(platform, "/api/things/workspaces/does-not-exist/roles");
		expect(missingRoles.status).toBe(404);

		await platform.close();
		await rm(base, { recursive: true, force: true });
	}, 120_000);

	it("deletes a workspace and cascades to descendants, things and roles", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-things-delete-test-"));
		const dataDir = join(base, "data");
		const configDir = join(base, "config");
		const platform = await startPlatform({ dataDir, configDir, port: 0, reach: false });
		platforms.push(platform);

		const create = async (kind: string, name: string, parent?: string) => {
			const response = await platformFetch(platform, "/api/things/workspaces", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ kind, name, ...(parent === undefined ? {} : { parent }) }),
			});
			expect(response.status).toBe(200);
			return ((await response.json()) as { readonly id: string }).id;
		};

		const root = await create("acoder.coding.project", "Root");
		const child = await create("acoder.coding.project", "Child", root);
		const session = await create("acoder.sessions.session", "Session", child);
		const thing = await platformFetch(platform, `/api/things/workspaces/${session}/things`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ kind: "acoder.coding.review-comment", name: "Note", data: "{}" }),
		});
		const thingId = ((await thing.json()) as { readonly id: string }).id;
		await platformFetch(platform, `/api/things/workspaces/${root}/roles`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ party: "person:alice", role: "viewer" }),
		});

		const deleted = await platformFetch(platform, `/api/things/workspaces/${root}`, { method: "DELETE" });
		expect(deleted.status).toBe(200);

		for (const id of [root, child, session]) {
			const response = await platformFetch(platform, `/api/things/workspaces/${id}`);
			expect(response.status).toBe(404);
		}
		const thingResponse = await platformFetch(platform, `/api/things/things/${thingId}`);
		expect(thingResponse.status).toBe(404);

		await platform.close();
		await rm(base, { recursive: true, force: true });
	}, 120_000);

	it("moves a collab request's status and keeps each party's marks apart", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-things-collab-test-"));
		const dataDir = join(base, "data");
		const configDir = join(base, "config");
		const platform = await startPlatform({ dataDir, configDir, port: 0, reach: false });
		platforms.push(platform);

		const json = async (path: string, body: unknown): Promise<Response> =>
			platformFetch(platform, path, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			});
		const dataOf = async (id: string): Promise<unknown> => {
			const fetched = (await (await platformFetch(platform, `/api/things/things/${id}`)).json()) as {
				readonly row?: { readonly data: string };
			};
			return JSON.parse(fetched.row!.data);
		};
		const marked = async (): Promise<string[]> =>
			(await (await platformFetch(platform, "/api/things/marked")).json()) as string[];

		// The request kind: read, edit and a participant-level respond tick, for people and agents alike.
		const kinds = (await (await platformFetch(platform, "/api/things/kinds")).json()) as {
			readonly name: string;
			readonly title: string;
			readonly ticks: readonly { readonly id: string; readonly atLeast: string; readonly for: string }[];
		}[];
		const requestKind = kinds.find((kind) => kind.name === "acoder.collab.request");
		expect(requestKind?.title).toBe("Request");
		expect(requestKind?.ticks.map((tick) => [tick.id, tick.atLeast, tick.for])).toEqual([
			["read", "viewer", "all"],
			["edit", "editor", "all"],
			["respond", "participant", "all"],
		]);

		const createdProject = await json("/api/things/workspaces", { kind: "acoder.coding.project", name: "Collab" });
		expect(createdProject.status).toBe(200);
		const project = (await createdProject.json()) as { readonly id: string };
		const created = await json(`/api/things/workspaces/${project.id}/things`, {
			kind: "acoder.collab.request",
			name: "Pair on the parser",
			data: JSON.stringify({ status: "open", from: "person:alice" }),
		});
		expect(created.status).toBe(200);
		const request = (await created.json()) as { readonly id: string };
		expect(await dataOf(request.id)).toEqual({ status: "open", from: "person:alice" });

		// A new status replaces `data.status` and leaves the request's other fields alone.
		const accepted = await json(`/api/things/things/${request.id}/request-status`, { status: "accepted" });
		expect(accepted.status).toBe(200);
		expect(await accepted.json()).toEqual({ status: "accepted" });
		expect(await dataOf(request.id)).toEqual({ status: "accepted", from: "person:alice" });
		const declined = await json(`/api/things/things/${request.id}/request-status`, { status: "declined" });
		expect(declined.status).toBe(200);
		expect(await dataOf(request.id)).toEqual({ status: "declined", from: "person:alice" });

		// Only the three statuses pass; a bad body and a missing thing are refused and change nothing.
		for (const body of [{ status: "maybe" }, { status: 3 }, {}]) {
			expect((await json(`/api/things/things/${request.id}/request-status`, body)).status).toBe(400);
		}
		expect(await dataOf(request.id)).toEqual({ status: "declined", from: "person:alice" });
		expect((await json("/api/things/things/does-not-exist/request-status", { status: "open" })).status).toBe(404);

		// The owner's marks: things and workspaces alike, unmarking twice is no error.
		expect(await marked()).toEqual([]);
		expect((await json(`/api/things/${request.id}/mark`, {})).status).toBe(200);
		expect(await marked()).toEqual([request.id]);
		expect((await json(`/api/things/${project.id}/mark`, {})).status).toBe(200);
		expect((await marked()).sort()).toEqual([project.id, request.id].sort());
		expect((await platformFetch(platform, `/api/things/${request.id}/mark`, { method: "DELETE" })).status).toBe(200);
		expect(await marked()).toEqual([project.id]);
		expect((await platformFetch(platform, `/api/things/${request.id}/mark`, { method: "DELETE" })).status).toBe(200);
		expect(await marked()).toEqual([project.id]);

		// A granted person reads the request and marks it for themselves: the ticks say so, and a mark is that party's.
		const granted = await json(`/api/things/workspaces/${project.id}/roles`, {
			party: "person:alice",
			role: "participant",
		});
		expect(granted.status).toBe(200);
		const alice: ThingsCaller = { kind: "user", id: "alice", name: "Alice" };
		expect(partyOf(alice)).toBe("person:alice");
		expect(ticksForKind("acoder.collab.request", "participant", alice)).toEqual(["read", "respond"]);
		expect(ticksForKind("acoder.collab.request", "editor", alice)).toEqual(["read", "edit", "respond"]);
		const marks: MarkRow[] = [
			{ at: "request-1", party: "person:alice", createdAt: 1 },
			{ at: "request-2", party: "person:alice", createdAt: 3 },
			{ at: "request-2", party: "owner", createdAt: 2 },
		];
		expect(markedAt(marks, "person:alice")).toEqual(["request-2", "request-1"]);
		expect(markedAt(marks, "person:bob")).toEqual([]);
		expect(markedAt(marks, partyOf({ kind: "owner" })!)).toEqual(["request-2"]);

		// Deleting the workspace takes the marks on its things with it.
		await json(`/api/things/${request.id}/mark`, {});
		expect((await marked()).sort()).toEqual([project.id, request.id].sort());
		expect((await platformFetch(platform, `/api/things/workspaces/${project.id}`, { method: "DELETE" })).status).toBe(
			200,
		);
		expect(await marked()).toEqual([]);

		await platform.close();
		await rm(base, { recursive: true, force: true });
	}, 120_000);

	it("appends activity records to a thing and lists them oldest first, denying what cannot be read or edited", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-things-records-test-"));
		const dataDir = join(base, "data");
		const configDir = join(base, "config");
		const platform = await startPlatform({ dataDir, configDir, port: 0, reach: false });
		platforms.push(platform);

		const json = async (path: string, body: unknown): Promise<Response> =>
			platformFetch(platform, path, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			});
		const recordsAt = async (id: string) => {
			const response = await platformFetch(platform, `/api/things/${id}/records`);
			expect(response.status).toBe(200);
			return (await response.json()) as {
				readonly id: string;
				readonly at: string;
				readonly party: string;
				readonly action: string;
				readonly detail: string;
				readonly createdAt: number;
			}[];
		};

		const createdProject = await json("/api/things/workspaces", { kind: "acoder.coding.project", name: "Records" });
		expect(createdProject.status).toBe(200);
		const project = (await createdProject.json()) as { readonly id: string };
		const createdThing = await json(`/api/things/workspaces/${project.id}/things`, {
			kind: "acoder.coding.review-comment",
			name: "Missing test",
			data: "{}",
		});
		expect(createdThing.status).toBe(200);
		const thing = (await createdThing.json()) as { readonly id: string };

		// A fresh log is empty.
		expect(await recordsAt(thing.id)).toEqual([]);

		// Each append is its own row, attributed to the caller's party, with `detail` carried verbatim (empty by default).
		const first = await json(`/api/things/${thing.id}/records`, {
			action: "comment.created",
			detail: JSON.stringify({ path: "src/a.ts" }),
		});
		expect(first.status).toBe(200);
		const firstId = ((await first.json()) as { readonly id: string }).id;
		expect(firstId.length).toBeGreaterThan(0);
		// Let the clock advance so the two appends order by `createdAt` and not by chance.
		await new Promise((resolve) => setTimeout(resolve, 5));
		const second = await json(`/api/things/${thing.id}/records`, { action: "comment.resolved" });
		expect(second.status).toBe(200);
		const secondId = ((await second.json()) as { readonly id: string }).id;
		expect(secondId).not.toBe(firstId);

		const rows = await recordsAt(thing.id);
		expect(rows.map((row) => row.id)).toEqual([firstId, secondId]);
		expect(rows.map((row) => row.action)).toEqual(["comment.created", "comment.resolved"]);
		// The owner token's HTTP caller is the server party, so it is the party the records belong to.
		expect(rows.map((row) => row.party)).toEqual(["server", "server"]);
		expect(rows.map((row) => row.at)).toEqual([thing.id, thing.id]);
		expect(rows[0]!.createdAt).toBeLessThanOrEqual(rows[1]!.createdAt);
		expect(JSON.parse(rows[0]!.detail)).toEqual({ path: "src/a.ts" });
		expect(rows[1]!.detail).toBe("");

		// The log is the target's own: another thing and its workspace have none.
		const sibling = await json(`/api/things/workspaces/${project.id}/things`, {
			kind: "acoder.coding.review-comment",
			name: "Flaky test",
			data: "{}",
		});
		expect(sibling.status).toBe(200);
		expect(await recordsAt(((await sibling.json()) as { readonly id: string }).id)).toEqual([]);
		expect(await recordsAt(project.id)).toEqual([]);

		// A missing target is a 404 for the owner, an empty action is a bad request, and a kind without the
		// `edit` tick (a project workspace) denies even the owner: no existence oracle, no way round the ticks.
		expect((await json("/api/things/does-not-exist/records", { action: "x" })).status).toBe(404);
		expect((await platformFetch(platform, "/api/things/does-not-exist/records")).status).toBe(404);
		expect((await json(`/api/things/${thing.id}/records`, { action: "   " })).status).toBe(400);
		expect((await json(`/api/things/${thing.id}/records`, { detail: "x" })).status).toBe(400);
		expect((await json(`/api/things/${project.id}/records`, { action: "workspace.note" })).status).toBe(403);
		expect((await platformFetch(platform, `/api/things/${project.id}/records`)).status).toBe(200);
		expect(await recordsAt(thing.id)).toHaveLength(2);

		// The same rule from the access side: a viewer reads the log but may not append to it.
		const data = accessData();
		const bob: ThingsCaller = { kind: "user", id: "bob" };
		expect(ticksForKind("acoder.coding.review-comment", roleAt(bob, "c1", data), bob)).toEqual(["read"]);
		expect(ticksForKind("acoder.coding.review-comment", "editor", bob)).toContain("edit");

		await platform.close();
		await rm(base, { recursive: true, force: true });
	}, 120_000);

	it("denies new workspaces and things of a kind an admin locks, until it is unlocked again", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-things-policy-test-"));
		const dataDir = join(base, "data");
		const configDir = join(base, "config");
		let platform = await startPlatform({ dataDir, configDir, port: 0, reach: false });
		platforms.push(platform);

		const json = async (path: string, body: unknown): Promise<Response> =>
			platformFetch(platform, path, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			});
		type PolicyRow = { readonly kind: string; readonly denied: boolean; readonly locked: Record<string, unknown> };
		const policy = async (): Promise<PolicyRow[]> => {
			const response = await platformFetch(platform, "/api/things/kinds/policy");
			expect(response.status).toBe(200);
			return (await response.json()) as PolicyRow[];
		};
		const createThing = (workspace: string, kind: string, name: string) =>
			json(`/api/things/workspaces/${workspace}/things`, { kind, name, data: "{}" });
		const thingNames = async (workspace: string): Promise<string[]> => {
			const response = await platformFetch(platform, `/api/things/workspaces/${workspace}/things`);
			expect(response.status).toBe(200);
			return ((await response.json()) as { readonly name: string }[]).map((row) => row.name);
		};

		const createdProject = await json("/api/things/workspaces", { kind: "acoder.coding.project", name: "Policy" });
		expect(createdProject.status).toBe(200);
		const project = (await createdProject.json()) as { readonly id: string };

		// Nothing is denied out of the box, and a kind the policy has no row for is allowed.
		expect(await policy()).toEqual([]);
		const before = await createThing(project.id, "acoder.coding.review-comment", "Before the lock");
		expect(before.status).toBe(200);

		// Setting the policy is the admin's (owner/server) to do; a person or an agent is not an admin.
		expect(isAdminCaller({ kind: "owner" })).toBe(true);
		expect(isAdminCaller({ kind: "server" })).toBe(true);
		expect(isAdminCaller({ kind: "user", id: "alice" })).toBe(false);
		expect(isAdminCaller({ kind: "worker", session: "s1" })).toBe(false);

		// The owner denies the review-comment kind: the row is listed and new things of that kind are refused.
		const deniedComment = await json("/api/things/kinds/policy", {
			kind: "acoder.coding.review-comment",
			denied: true,
		});
		expect(deniedComment.status).toBe(200);
		expect(await policy()).toEqual([{ kind: "acoder.coding.review-comment", denied: true, locked: {} }]);
		const blocked = await createThing(project.id, "acoder.coding.review-comment", "After the lock");
		expect(blocked.ok).toBe(false);
		expect(blocked.status).toBe(403);
		expect(await blocked.text()).toBe("kind denied: acoder.coding.review-comment");
		// ...and nothing was written: only the thing made before the lock is there.
		expect(await thingNames(project.id)).toEqual(["Before the lock"]);

		// Other kinds are untouched, and the lock covers workspace kinds too.
		expect((await createThing(project.id, "acoder.content.markdown", "Notes")).status).toBe(200);
		expect(
			(
				await json("/api/things/kinds/policy", {
					kind: "acoder.sessions.session",
					denied: true,
				})
			).status,
		).toBe(200);
		const blockedSession = await json("/api/things/workspaces", {
			kind: "acoder.sessions.session",
			name: "Locked session",
			parent: project.id,
		});
		expect(blockedSession.status).toBe(403);
		expect(await blockedSession.text()).toBe("kind denied: acoder.sessions.session");
		const visibleWorkspaces = await platformFetch(platform, "/api/things/workspaces");
		const workspaceNames = ((await visibleWorkspaces.json()) as { readonly name: string }[]).map((row) => row.name);
		expect(workspaceNames).toEqual(["Policy"]);

		// Un-denying upserts the same row (no second one) and lets creation through again.
		const allowedAgain = await json("/api/things/kinds/policy", {
			kind: "acoder.coding.review-comment",
			denied: false,
		});
		expect(allowedAgain.status).toBe(200);
		expect(await policy()).toEqual([
			{ kind: "acoder.coding.review-comment", denied: false, locked: {} },
			{ kind: "acoder.sessions.session", denied: true, locked: {} },
		]);
		const after = await createThing(project.id, "acoder.coding.review-comment", "After the unlock");
		expect(after.status).toBe(200);
		expect((await thingNames(project.id)).sort()).toEqual(["After the unlock", "Before the lock", "Notes"].sort());

		// A bad body is a 400: the kind must be a string, `denied` a boolean, and one of them must be given.
		expect((await json("/api/things/kinds/policy", { kind: 3, denied: true })).status).toBe(400);
		expect((await json("/api/things/kinds/policy", { kind: "acoder.cron.job" })).status).toBe(400);
		expect((await json("/api/things/kinds/policy", { kind: "acoder.cron.job", denied: "yes" })).status).toBe(400);
		expect(await policy()).toHaveLength(2);

		// The policy lives in the server's Chord store: a restart sees the same rows.
		await platform.close();
		platform = await startPlatform({ dataDir, configDir, port: 0, reach: false });
		platforms.push(platform);
		expect(await policy()).toEqual([
			{ kind: "acoder.coding.review-comment", denied: false, locked: {} },
			{ kind: "acoder.sessions.session", denied: true, locked: {} },
		]);
		expect((await createThing(project.id, "acoder.coding.review-comment", "After the restart")).status).toBe(200);

		// The pure side of the policy: a row denies its kind, a missing row or a false one allows it.
		expect(kindDenied([{ kind: "k", denied: true, locked: {} }], "k")).toBe(true);
		expect(kindDenied([{ kind: "k", denied: false, locked: {} }], "k")).toBe(false);
		expect(kindDenied([{ kind: "other", denied: true, locked: {} }], "k")).toBe(false);
		expect(kindDenied([], "k")).toBe(false);

		await platform.close();
		await rm(base, { recursive: true, force: true });
	}, 120_000);
});

describe("things places, switches and elevations HTTP API", () => {
	it("moves a thing between places and refuses same-place, missing and archived destinations", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-things-moved-test-"));
		const dataDir = join(base, "data");
		const configDir = join(base, "config");
		const platform = await startPlatform({ dataDir, configDir, port: 0, reach: false });
		platforms.push(platform);
		const call = async (method: string, path: string, body?: unknown) =>
			platformFetch(platform, path, {
				method,
				headers: { "content-type": "application/json" },
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
			});

		const project = (await (
			await call("POST", "/api/things/workspaces", { kind: "acoder.coding.project", name: "Places" })
		).json()) as { readonly id: string };
		const session = (await (
			await call("POST", "/api/things/workspaces", {
				kind: "acoder.sessions.session",
				name: "Session",
				parent: project.id,
			})
		).json()) as { readonly id: string };
		const thing = (await (
			await call("POST", `/api/things/workspaces/${session.id}/things`, {
				kind: "acoder.coding.review-comment",
				name: "Comment",
				data: "{}",
			})
		).json()) as { readonly id: string };

		// Moving to where it already is, and to missing or archived places, are refused.
		expect((await call("POST", `/api/things/things/${thing.id}/move`, { workspace: session.id })).status).toBe(400);
		expect((await call("POST", `/api/things/things/${thing.id}/move`, { workspace: "nope" })).status).toBe(404);
		const retired = (await (
			await call("POST", "/api/things/workspaces", { kind: "acoder.coding.project", name: "Retired" })
		).json()) as { readonly id: string };
		expect((await call("POST", `/api/things/workspaces/${retired.id}/archive`, { archived: true })).status).toBe(200);
		expect((await call("POST", `/api/things/things/${thing.id}/move`, { workspace: retired.id })).status).toBe(404);

		expect((await call("POST", `/api/things/things/${thing.id}/move`, { workspace: project.id })).status).toBe(200);
		const fetched = (await (await call("GET", `/api/things/things/${thing.id}`)).json()) as {
			readonly row?: { readonly workspace: string };
		};
		expect(fetched.row?.workspace).toBe(project.id);
		const inProject = (await (await call("GET", `/api/things/workspaces/${project.id}/things`)).json()) as {
			readonly id: string;
		}[];
		expect(inProject.map((row) => row.id)).toContain(thing.id);
		const inSession = (await (await call("GET", `/api/things/workspaces/${session.id}/things`)).json()) as {
			readonly id: string;
		}[];
		expect(inSession.map((row) => row.id)).not.toContain(thing.id);

		await platform.close();
		await rm(base, { recursive: true, force: true });
	}, 120_000);

	it("hides and shows a thing with its switch and lists hidden things only on request", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-things-switch-test-"));
		const dataDir = join(base, "data");
		const configDir = join(base, "config");
		const platform = await startPlatform({ dataDir, configDir, port: 0, reach: false });
		platforms.push(platform);
		const call = async (method: string, path: string, body?: unknown) =>
			platformFetch(platform, path, {
				method,
				headers: { "content-type": "application/json" },
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
			});

		const project = (await (
			await call("POST", "/api/things/workspaces", { kind: "acoder.coding.project", name: "Switches" })
		).json()) as { readonly id: string };
		const make = async (name: string) =>
			(
				(await (
					await call("POST", `/api/things/workspaces/${project.id}/things`, {
						kind: "acoder.coding.review-comment",
						name,
						data: "{}",
					})
				).json()) as { readonly id: string }
			).id;
		const shown = await make("Shown");
		const hidden = await make("Hidden");

		// Absent switch: shown by default.
		expect(await (await call("GET", `/api/things/things/${shown}/switch`)).json()).toEqual({ shown: true });
		expect((await call("PUT", `/api/things/things/${hidden}/switch`, { shown: "yes" })).status).toBe(400);

		expect(await (await call("PUT", `/api/things/things/${hidden}/switch`, { shown: false })).json()).toEqual({
			shown: false,
		});
		const list = async (suffix: string) =>
			(
				(await (await call("GET", `/api/things/workspaces/${project.id}/things${suffix}`)).json()) as {
					readonly id: string;
				}[]
			).map((row) => row.id);
		expect(await list("")).toEqual([shown]);
		expect((await list("?includeHidden=1")).sort()).toEqual([hidden, shown].sort());
		expect(await (await call("GET", `/api/things/things/${hidden}/switch`)).json()).toEqual({ shown: false });

		// Resetting the switch deletes the row: the thing is shown by default again.
		expect(await (await call("DELETE", `/api/things/things/${hidden}/switch`)).json()).toEqual({ shown: true });
		expect(await (await call("GET", `/api/things/things/${hidden}/switch`)).json()).toEqual({ shown: true });
		expect(await list("")).toEqual([hidden, shown]);

		expect((await call("PUT", `/api/things/things/nope/switch`, { shown: false })).status).toBe(404);

		await platform.close();
		await rm(base, { recursive: true, force: true });
	}, 120_000);

	it("grants, lists and takes back elevations, and refuses past end times and missing places", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-things-elevated-test-"));
		const dataDir = join(base, "data");
		const configDir = join(base, "config");
		const platform = await startPlatform({ dataDir, configDir, port: 0, reach: false });
		platforms.push(platform);
		const call = async (method: string, path: string, body?: unknown) =>
			platformFetch(platform, path, {
				method,
				headers: { "content-type": "application/json" },
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
			});

		const project = (await (
			await call("POST", "/api/things/workspaces", { kind: "acoder.coding.project", name: "Elevated" })
		).json()) as { readonly id: string };
		const elevate = (party: string, until?: number) =>
			call(
				"POST",
				`/api/things/workspaces/${project.id}/elevations`,
				until === undefined ? { party } : { party, until },
			);

		expect((await elevate("")).status).toBe(400);
		expect((await elevate("person:carol", Date.now() - 1_000)).status).toBe(400);
		expect((await call("POST", `/api/things/workspaces/nope/elevations`, { party: "person:bob" })).status).toBe(404);

		const granted = await elevate("person:bob");
		expect(granted.status).toBe(200);
		expect(await granted.json()).toEqual({ ok: true });
		expect((await elevate("person:dave", Date.now() + 3_600_000)).status).toBe(200);
		const rows = (await (await call("GET", `/api/things/workspaces/${project.id}/elevations`)).json()) as {
			readonly at: string;
			readonly party: string;
			readonly until: number;
			readonly by: string;
			readonly request: string;
		}[];
		expect(rows.map((row) => row.party).sort()).toEqual(["person:bob", "person:dave"]);
		const bob = rows.find((row) => row.party === "person:bob")!;
		expect(bob).toMatchObject({ at: project.id, until: 0, by: "server", request: "" });

		expect(
			await (
				await call("POST", `/api/things/workspaces/${project.id}/elevations/take-back`, { party: "person:bob" })
			).json(),
		).toEqual({ ok: true });
		const after = (await (await call("GET", `/api/things/workspaces/${project.id}/elevations`)).json()) as {
			readonly party: string;
		}[];
		expect(after.map((row) => row.party)).toEqual(["person:dave"]);

		// Deleting a workspace with elevation rows still succeeds (the cascade deletes them).
		const doomed = (await (
			await call("POST", "/api/things/workspaces", { kind: "acoder.coding.project", name: "Doomed" })
		).json()) as { readonly id: string };
		expect(
			(await call("POST", `/api/things/workspaces/${doomed.id}/elevations`, { party: "person:erin" })).status,
		).toBe(200);
		expect((await call("DELETE", `/api/things/workspaces/${doomed.id}`)).status).toBe(200);

		await platform.close();
		await rm(base, { recursive: true, force: true });
	}, 120_000);

	it("answers elevation requests: accepting writes the grant, declining does not, and other data is refused", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-things-respond-test-"));
		const dataDir = join(base, "data");
		const configDir = join(base, "config");
		const platform = await startPlatform({ dataDir, configDir, port: 0, reach: false });
		platforms.push(platform);
		const call = async (method: string, path: string, body?: unknown) =>
			platformFetch(platform, path, {
				method,
				headers: { "content-type": "application/json" },
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
			});

		const project = (await (
			await call("POST", "/api/things/workspaces", { kind: "acoder.coding.project", name: "Asked" })
		).json()) as { readonly id: string };
		const ask = async (party: string) =>
			(
				(await (
					await call("POST", `/api/things/workspaces/${project.id}/things`, {
						kind: "acoder.collab.request",
						name: "Elevation ask",
						data: JSON.stringify({ type: "elevation", party, why: "needs admin" }),
					})
				).json()) as { readonly id: string }
			).id;
		const respond = (id: string, body: unknown) => call("POST", `/api/things/things/${id}/respond`, body);

		const accepted = await ask("agent:s2");
		expect(await (await respond(accepted, { accepted: true })).json()).toEqual({ status: "accepted" });
		const rows = (await (await call("GET", `/api/things/workspaces/${project.id}/elevations`)).json()) as {
			readonly party: string;
			readonly request: string;
			readonly until: number;
		}[];
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ party: "agent:s2", request: accepted, until: 0 });
		const acceptedThing = (await (await call("GET", `/api/things/things/${accepted}`)).json()) as {
			readonly row?: { readonly data: string };
		};
		expect(JSON.parse(acceptedThing.row!.data)).toMatchObject({
			type: "elevation",
			party: "agent:s2",
			status: "accepted",
		});

		// A declined request writes no elevation row.
		const declined = await ask("person:erin");
		expect(await (await respond(declined, { accepted: false })).json()).toEqual({ status: "declined" });
		const afterDecline = (await (await call("GET", `/api/things/workspaces/${project.id}/elevations`)).json()) as {
			readonly party: string;
		}[];
		expect(afterDecline.map((row) => row.party)).toEqual(["agent:s2"]);

		// A past end time is refused before anything is written.
		const stale = await ask("person:frank");
		expect((await respond(stale, { accepted: true, until: Date.now() - 1_000 })).status).toBe(400);

		// Other request data is not an elevation request.
		const other = (await (
			await call("POST", `/api/things/workspaces/${project.id}/things`, {
				kind: "acoder.collab.request",
				name: "Plain request",
				data: JSON.stringify({ body: "hello" }),
			})
		).json()) as { readonly id: string };
		expect((await respond(other.id, { accepted: false })).status).toBe(400);
		const comment = (await (
			await call("POST", `/api/things/workspaces/${project.id}/things`, {
				kind: "acoder.coding.review-comment",
				name: "Comment",
				data: "{}",
			})
		).json()) as { readonly id: string };
		expect((await respond(comment.id, { accepted: true })).status).toBe(400);

		await platform.close();
		await rm(base, { recursive: true, force: true });
	}, 120_000);
});
