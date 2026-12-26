// The things plugin's server facet: workspaces, things, roles, ticks, marks, the kind policy (denials and
// device-policy field locks), the activity log, per-thing show/hide switches and Admin elevations. Rows live in
// the server's Chord store (eight tables);
// access is computed from role rows by walking workspace parents, with the session agent as Editor of its own
// session and capped at Participant above it; an elevation row on the walk grants Admin instead. HTTP routes under
// /api/things expose the same object; records are append-only lines saying who did what, when.

import { randomUUID } from "node:crypto";
import {
	Things,
	THING_KINDS,
	REQUEST_STATUSES,
	bool,
	defineFacet,
	defineTable,
	evolveTable,
	elevationRequestOf,
	int,
	isAdminCaller,
	kindDenied,
	lockedFieldsOf,
	lockRefusal,
	markedAt,
	partyOf,
	query,
	roleAt,
	str,
	ticksAt,
	ticksForKind,
	type Ctx,
	type ElevationRow,
	type KindPolicyRow,
	type MarkRow,
	type RecordRow,
	type RequestStatus,
	type RoleRow,
	type ThingRow,
	type ThingsCaller,
	type WorkspaceNode,
	type WorkspaceRow,
} from "@earendil-works/a-coder-platform/v1";
import { Http, type HttpRoute, type HttpResponse } from "@earendil-works/a-coder-platform/v1/server";
import { type JsonValue } from "@earendil-works/chord/json";

const WorkspacesV1 = defineTable("acoder.things.workspaces", {
	version: 1,
	columns: {
		id: str(),
		kind: str(),
		name: str(),
		parent: str(),
		path: str(),
		private: bool(),
		createdAt: int(),
	},
	key: ["id"],
});

// v2: coding workspaces carry a working directory (`cwd`). v3: workspaces can be archived.
// v4: workspaces carry per-family tool switches as a JSON object string.
const Workspaces = evolveTable(
	evolveTable(evolveTable(WorkspacesV1, (t) => t.add("cwd", str({ default: "" }))), (t) =>
		t.add("archived", bool({ default: false })),
	),
	(t) => t.add("toolSwitches", str({ default: "{}" })),
);

const ThingRows = defineTable("acoder.things.things", {
	version: 1,
	columns: {
		id: str(),
		workspace: str(),
		kind: str(),
		name: str(),
		data: str(),
		createdBy: str(),
		createdAt: int(),
	},
	key: ["id"],
});

const RoleRows = defineTable("acoder.things.roles", {
	version: 1,
	columns: { at: str(), party: str(), role: str() },
	key: ["at", "party"],
});

/** One row per (workspace or thing, party): a party's bookmarks, kept apart from anyone else's. */
const Marks = defineTable("acoder.things.marks", {
	version: 1,
	columns: { at: str(), party: str(), createdAt: int() },
	key: ["at", "party"],
});

/**
 * One row per thing: a hand-set show/hide switch. `shown` false hides the thing from default listings; an absent
 * row means the default (shown). `by` is the party that last set it.
 */
const SwitchRows = defineTable("acoder.things.switches", {
	version: 1,
	columns: { at: str(), shown: bool(), by: str(), createdAt: int() },
	key: ["at"],
});

/**
 * Admin grants at a workspace on top of the role rows, keyed by (at, party): a second grant replaces the first.
 * `until` 0 means until taken back; anything else is a timestamp the grant has expired past.
 */
const Elevations = defineTable("acoder.things.elevations", {
	version: 1,
	columns: { at: str(), party: str(), until: int(), grantedAt: int(), by: str(), request: str() },
	key: ["at", "party"],
});

/**
 * The activity log: append-only rows about a workspace or thing, one per (id), carrying who did what and when.
 * `detail` is kind-specific JSON, empty when there is none.
 */
const RecordRows = defineTable("acoder.things.records", {
	version: 1,
	columns: { id: str(), at: str(), party: str(), action: str(), detail: str(), createdAt: int() },
	key: ["id"],
});

/**
 * The admin-managed kind policy: one row per kind, `denied` true while new workspaces and things of it are
 * refused (an un-deny upserts the row back to false) and `locked` a JSON object of the kind's field → value
 * pairs device policy holds fixed (an un-lock upserts the row back to `{}`). A kind with no row is allowed and
 * unlocked.
 */
const KindPoliciesV1 = defineTable("acoder.things.kind-policy", {
	version: 1,
	columns: { kind: str(), denied: bool() },
	key: ["kind"],
});

// v2: a kind's row can lock its fields to device-policy values. The `locked` column holds JSON text (the
// records table's idiom) and "{}" — the default for rows written before the migration — means no lock.
const KindPolicies = evolveTable(KindPoliciesV1, (t) => t.add("locked", str({ default: "{}" })));

function denied(): never {
	throw new Error("denied");
}

/** Whether `name` contains `q` (case-insensitive); an absent or blank query matches everything. */
function nameMatches(name: string, q: string | undefined): boolean {
	if (q === undefined) return true;
	const needle = q.trim().toLowerCase();
	if (needle === "") return true;
	return name.toLowerCase().includes(needle);
}

function callerOf(ctx: Ctx): ThingsCaller | undefined {
	const principal = ctx.principal;
	if (principal === null || typeof principal !== "object") return undefined;
	const kind = (principal as { readonly kind?: unknown }).kind;
	if (kind === "server" || kind === "owner") return { kind };
	if (kind === "worker") {
		const session = (principal as { readonly session?: unknown }).session;
		return typeof session === "string" ? { kind: "worker", session } : undefined;
	}
	if (kind === "user") {
		const id = (principal as { readonly id?: unknown }).id;
		const name = (principal as { readonly name?: unknown }).name;
		return typeof id === "string" ? { kind: "user", id, ...(typeof name === "string" ? { name } : {}) } : undefined;
	}
	return undefined;
}

function bodyObject(value: unknown): Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("expected a JSON object");
	return value as Record<string, unknown>;
}

function bodyString(body: Record<string, unknown>, key: string): string {
	const value = body[key];
	if (typeof value !== "string") throw new Error(`${key} must be a string`);
	return value;
}

/** A request body's `toolSwitches`: an object of booleans; non-boolean values are refused outright. */
function bodyToolSwitches(body: Record<string, unknown>): Record<string, boolean> {
	const value = body.toolSwitches;
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		throw new Error("toolSwitches must be a JSON object");
	}
	const parsed: Record<string, boolean> = {};
	for (const [name, switchValue] of Object.entries(value as Record<string, unknown>)) {
		if (typeof switchValue !== "boolean") throw new Error(`toolSwitches.${name} must be a boolean`);
		parsed[name] = switchValue;
	}
	return parsed;
}

/** A collab request's `data` JSON, with `status` replaced; other fields and unreadable data are kept as they are. */
function withRequestStatus(data: string, status: string): string {
	let parsed: Record<string, unknown> = {};
	try {
		const value: unknown = JSON.parse(data.trim() === "" ? "{}" : data);
		if (value !== null && typeof value === "object" && !Array.isArray(value)) parsed = value as Record<string, unknown>;
	} catch {
		// Unreadable data becomes a bare status instead of failing the status change.
	}
	return JSON.stringify({ ...parsed, status });
}

/**
 * A policy row's `locked` JSON text as a field → value map: empty text means no lock, and anything unreadable
 * fails closed with a visible error instead of silently unlocking the kind.
 */
function parseLocked(row: { readonly kind: string; readonly locked: string }): Record<string, unknown> {
	if (row.locked === "") return {};
	let parsed: unknown;
	try {
		parsed = JSON.parse(row.locked);
	} catch {
		throw new Error(`the kind policy for ${row.kind} is corrupt`);
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new Error(`the kind policy for ${row.kind} is corrupt`);
	}
	return parsed as Record<string, unknown>;
}

/** A thing's `data` text as the value a lock compares: parsed JSON when it parses, the raw text otherwise. */
function dataValue(data: string): unknown {
	try {
		return JSON.parse(data);
	} catch {
		return data;
	}
}

function route(
	handler: (request: Parameters<HttpRoute>[0], ctx: Parameters<HttpRoute>[1]) => Promise<HttpResponse>,
): HttpRoute {
	return async (request, ctx) => {
		try {
			return await handler(request, ctx);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			// A deny-policy or device-policy-lock refusal is a denial too, not a bad request.
			const status =
				message === "denied" || message.startsWith("kind denied:") || message.startsWith("policy-locked:")
					? 403
					: message === "not found"
						? 404
						: 400;
			return { kind: "error", status, message };
		}
	};
}

export default defineFacet((host, self) => {
	host.serve(Things, (_params, self) => {
		const workspaces = self.table(Workspaces);
		const things = self.table(ThingRows);
		const roles = self.table(RoleRows);
		const marks = self.table(Marks);
		const switchRows = self.table(SwitchRows);
		const elevations = self.table(Elevations);
		const recordRows = self.table(RecordRows);
		const kindPolicies = self.table(KindPolicies);

		const loadAccess = async (ctx: Ctx) => {
			const workspaceRows: WorkspaceRow[] = [];
			for await (const row of workspaces.rows(query(Workspaces), ctx)) workspaceRows.push(row as WorkspaceRow);
			const thingRows: ThingRow[] = [];
			for await (const row of things.rows(query(ThingRows), ctx)) thingRows.push(row as ThingRow);
			const roleRows: RoleRow[] = [];
			for await (const row of roles.rows(query(RoleRows), ctx)) roleRows.push(row as RoleRow);
			const elevationRows: ElevationRow[] = [];
			for await (const row of elevations.rows(query(Elevations), ctx)) elevationRows.push(row as ElevationRow);
			return {
				workspaceRows,
				thingRows,
				roleRows,
				elevationRows,
				data: {
					workspaces: new Map(workspaceRows.map((row) => [row.id, row])),
					things: new Map(thingRows.map((row) => [row.id, row])),
					roles: roleRows,
					elevations: elevationRows,
				},
			};
		};

		/** The caller's mark rows (the table holds every party's, so a listing scopes to one). */
		const loadMarks = async (ctx: Ctx): Promise<MarkRow[]> => {
			const rows: MarkRow[] = [];
			for await (const row of marks.rows(query(Marks), ctx)) rows.push(row as MarkRow);
			return rows;
		};

		/** Every record row (the table holds every target's, so a listing scopes to one). */
		const loadRecords = async (ctx: Ctx): Promise<RecordRow[]> => {
			const rows: RecordRow[] = [];
			for await (const row of recordRows.rows(query(RecordRows), ctx)) rows.push(row as RecordRow);
			return rows;
		};

		/** Every policy row (the table holds every kind's, so a listing sorts them); `locked` parses from JSON text. */
		const loadKindPolicy = async (ctx: Ctx): Promise<KindPolicyRow[]> => {
			const rows: KindPolicyRow[] = [];
			for await (const row of kindPolicies.rows(query(KindPolicies), ctx)) {
				const value = row as { kind: string; denied: boolean; locked: string };
				rows.push({ kind: value.kind, denied: value.denied, locked: parseLocked(value) });
			}
			return rows;
		};

		/** Every switch row (the table holds every thing's, so a listing scopes by id). */
		const loadSwitches = async (ctx: Ctx): Promise<{ readonly at: string; readonly shown: boolean }[]> => {
			const rows: { at: string; shown: boolean }[] = [];
			for await (const row of switchRows.rows(query(SwitchRows), ctx)) {
				const value = row as { at: string; shown: boolean };
				rows.push({ at: value.at, shown: value.shown });
			}
			return rows;
		};

		/**
		 * Refuses a kind the admin policy denies and returns the kind's locked fields (empty when unlocked): no new
		 * workspace or thing of a denied kind, whatever the caller's ticks.
		 */
		const requireKindAllowed = async (ctx: Ctx, kind: string): Promise<Readonly<Record<string, unknown>>> => {
			const rows = await loadKindPolicy(ctx);
			if (kindDenied(rows, kind)) throw new Error(`kind denied: ${kind}`);
			return lockedFieldsOf(rows, kind) ?? {};
		};

		/** The party marks belong to: the caller's, and never another's. */
		const markParty = (ctx: Ctx): string => {
			const caller = callerOf(ctx);
			const party = caller === undefined ? undefined : partyOf(caller);
			if (party === undefined) return denied();
			return party;
		};

		const requireTicks = async (
			ctx: Ctx,
			at: string,
			tick: string,
		): Promise<{ readonly workspace?: WorkspaceRow; readonly thing?: ThingRow }> => {
			const caller = callerOf(ctx);
			const access = await loadAccess(ctx);
			const workspaceRow = access.data.workspaces.get(at);
			const thingRow = access.data.things.get(at);
			if (workspaceRow === undefined && thingRow === undefined) {
				if (isAdminCaller(caller)) throw new Error("not found");
				return denied();
			}
			const kind = workspaceRow?.kind ?? thingRow!.kind;
			const role = roleAt(caller, at, access.data);
			const ticks = ticksForKind(kind, role, caller);
			if (!ticks.includes(tick)) return denied();
			return {
				...(workspaceRow === undefined ? {} : { workspace: workspaceRow }),
				...(thingRow === undefined ? {} : { thing: thingRow }),
			};
		};

		return {
			createWorkspace: async ({ kind, name, parent, private: isPrivate, cwd }, ctx) => {
				const caller = callerOf(ctx);
				const definition = THING_KINDS[kind];
				if (definition === undefined || !definition.workspace) throw new Error(`unknown workspace kind: ${kind}`);
				await requireKindAllowed(ctx, kind);
				const trimmed = name.trim();
				if (trimmed === "") throw new Error("name must not be empty");
				const parentId = parent ?? "";
				let parentRow: WorkspaceRow | undefined;
				if (parentId === "") {
					if (!isAdminCaller(caller)) return denied();
				} else {
					const access = await loadAccess(ctx);
					parentRow = access.data.workspaces.get(parentId);
					if (parentRow === undefined) return denied();
					if (THING_KINDS[parentRow.kind]?.leaf === true) throw new Error("a leaf workspace cannot have children");
					const role = roleAt(caller, parentId, access.data);
					if (!ticksForKind(parentRow.kind, role, caller).includes("make")) return denied();
				}
				const id = randomUUID();
				const row = {
					id,
					kind,
					name: trimmed,
					parent: parentId,
					path: parentRow === undefined ? `/${id}` : `${parentRow.path}/${id}`,
					private: isPrivate,
					createdAt: Date.now(),
					cwd: cwd ?? "",
					archived: false,
					toolSwitches: "{}",
				};
				await self.tx(async (tx) => tx.put(workspaces, row), ctx);
				return id;
			},

			createThing: async ({ workspace: workspaceId, kind, name, data }, ctx) => {
				const caller = callerOf(ctx);
				const definition = THING_KINDS[kind];
				if (definition === undefined || definition.workspace) throw new Error(`unknown thing kind: ${kind}`);
				const locked = await requireKindAllowed(ctx, kind);
				const trimmed = name.trim();
				if (trimmed === "") throw new Error("name must not be empty");
				await requireTicks(ctx, workspaceId, "create");
				const refusal =
					lockRefusal(kind, locked, "name", undefined, trimmed) ??
					lockRefusal(kind, locked, "data", undefined, dataValue(data));
				if (refusal !== undefined) throw new Error(refusal);
				const row = {
					id: randomUUID(),
					workspace: workspaceId,
					kind,
					name: trimmed,
					data,
					createdBy: caller === undefined ? "unknown" : (partyOf(caller) ?? "unknown"),
					createdAt: Date.now(),
				};
				await self.tx(async (tx) => tx.put(things, row), ctx);
				return row.id;
			},

			listWorkspaces: async ({ parent, includeArchived, q }, ctx) => {
				const caller = callerOf(ctx);
				const access = await loadAccess(ctx);
				const rows = access.workspaceRows.filter((row) => {
					if (parent !== undefined && row.parent !== parent) return false;
					if (includeArchived !== true && row.archived) return false;
					if (!nameMatches(row.name, q)) return false;
					return isAdminCaller(caller) || roleAt(caller, row.id, access.data) !== "none";
				});
				return rows.sort((a, b) => b.createdAt - a.createdAt);
			},

			tree: async ({ includeArchived }, ctx) => {
				const caller = callerOf(ctx);
				const access = await loadAccess(ctx);
				const visible = access.workspaceRows
					.filter((row) => includeArchived === true || !row.archived)
					.filter((row) => isAdminCaller(caller) || roleAt(caller, row.id, access.data) !== "none")
					.sort((a, b) => b.createdAt - a.createdAt);
				const nodes = new Map<string, WorkspaceNode>();
				for (const row of visible) {
					nodes.set(row.id, {
						id: row.id,
						kind: row.kind,
						name: row.name,
						path: row.path,
						parent: row.parent,
						children: [],
					});
				}
				const roots: WorkspaceNode[] = [];
				for (const row of visible) {
					const node = nodes.get(row.id)!;
					const parent = row.parent === "" ? undefined : nodes.get(row.parent);
					if (parent === undefined) roots.push(node);
					else parent.children.push(node);
				}
				return roots;
			},

			deleteWorkspace: async ({ id }, ctx) => {
				const { workspace } = await requireTicks(ctx, id, "archive");
				if (workspace === undefined) throw new Error("not found");
				const access = await loadAccess(ctx);
				const prefix = `${workspace.path}/`;
				const doomed = access.workspaceRows.filter((row) => row.id === id || row.path.startsWith(prefix));
				const doomedWorkspaceIds = new Set(doomed.map((row) => row.id));
				const doomedThings = access.thingRows.filter((row) => doomedWorkspaceIds.has(row.workspace));
				const doomedThingIds = new Set(doomedThings.map((row) => row.id));
				const markRows = await loadMarks(ctx);
				const switchLog = await loadSwitches(ctx);
				const recordLog = await loadRecords(ctx);
				await self.tx(async (tx) => {
					for (const role of access.roleRows) {
						if (doomedWorkspaceIds.has(role.at) || doomedThingIds.has(role.at)) {
							await tx.delete(roles, { at: role.at, party: role.party });
						}
					}
					for (const mark of markRows) {
						if (doomedWorkspaceIds.has(mark.at) || doomedThingIds.has(mark.at)) {
							await tx.delete(marks, { at: mark.at, party: mark.party });
						}
					}
					for (const switchRow of switchLog) {
						if (doomedThingIds.has(switchRow.at)) await tx.delete(switchRows, { at: switchRow.at });
					}
					for (const elevation of access.elevationRows) {
						if (doomedWorkspaceIds.has(elevation.at)) {
							await tx.delete(elevations, { at: elevation.at, party: elevation.party });
						}
					}
					for (const record of recordLog) {
						if (doomedWorkspaceIds.has(record.at) || doomedThingIds.has(record.at)) {
							await tx.delete(recordRows, { id: record.id });
						}
					}
					for (const thing of doomedThings) await tx.delete(things, { id: thing.id });
					for (const row of doomed) await tx.delete(workspaces, { id: row.id });
				}, ctx);
				return true;
			},

			moveWorkspace: async ({ id, parent }, ctx) => {
				const caller = callerOf(ctx);
				const { workspace } = await requireTicks(ctx, id, "configure");
				if (workspace === undefined) throw new Error("not found");
				const access = await loadAccess(ctx);
				const targetId = parent ?? "";
				let targetRow: WorkspaceRow | undefined;
				if (targetId === "") {
					if (!isAdminCaller(caller)) return false;
				} else {
					if (targetId === id) throw new Error("cannot move a workspace under itself");
					targetRow = access.data.workspaces.get(targetId);
					if (targetRow === undefined) return false;
					if (THING_KINDS[targetRow.kind]?.leaf === true) throw new Error("a leaf workspace cannot have children");
					const role = roleAt(caller, targetId, access.data);
					if (!ticksForKind(targetRow.kind, role, caller).includes("make")) return false;
				}
				const oldPath = workspace.path;
				const newPath = targetRow === undefined ? `/${id}` : `${targetRow.path}/${id}`;
				await self.tx(async (tx) => {
					tx.put(workspaces, { ...workspace, parent: targetId, path: newPath });
					// Re-path every descendant under the old location.
					for (const row of access.workspaceRows) {
						if (row.id === id) continue;
						if (!row.path.startsWith(`${oldPath}/`)) continue;
						tx.put(workspaces, { ...row, path: `${newPath}${row.path.slice(oldPath.length)}` });
					}
				}, ctx);
				return true;
			},

			renameWorkspace: async ({ id, name }, ctx) => {
				const { workspace } = await requireTicks(ctx, id, "configure");
				if (workspace === undefined) throw new Error("not found");
				const locked = await requireKindAllowed(ctx, workspace.kind);
				const trimmed = name.trim();
				if (trimmed === "") throw new Error("name must not be empty");
				const refusal = lockRefusal(workspace.kind, locked, "name", workspace.name, trimmed);
				if (refusal !== undefined) throw new Error(refusal);
				await self.tx(async (tx) => tx.put(workspaces, { ...workspace, name: trimmed }), ctx);
				return true;
			},

			setWorkspaceToolSwitches: async ({ id, toolSwitches }, ctx) => {
				const { workspace } = await requireTicks(ctx, id, "configure");
				if (workspace === undefined) throw new Error("not found");
				await requireKindAllowed(ctx, workspace.kind);
				const stored = JSON.stringify(toolSwitches);
				await self.tx(async (tx) => tx.put(workspaces, { ...workspace, toolSwitches: stored }), ctx);
				return true;
			},

			setArchived: async ({ id, archived }, ctx) => {
				const { workspace } = await requireTicks(ctx, id, "archive");
				if (workspace === undefined) throw new Error("not found");
				await self.tx(async (tx) => tx.put(workspaces, { ...workspace, archived }), ctx);
				return true;
			},

			listThings: async (input, ctx) => {
				const workspaceId = typeof input === "string" ? input : input.workspace;
				const q = typeof input === "string" ? undefined : input.q;
				const includeHidden = typeof input === "string" ? false : input.includeHidden === true;
				await requireTicks(ctx, workspaceId, "read");
				const caller = callerOf(ctx);
				const access = await loadAccess(ctx);
				const hidden = new Set((await loadSwitches(ctx)).filter((row) => !row.shown).map((row) => row.at));
				return access.thingRows
					.filter((row) => row.workspace === workspaceId)
					.filter((row) => includeHidden || !hidden.has(row.id))
					.filter((row) => nameMatches(row.name, q))
					.filter((row) => {
						if (isAdminCaller(caller)) return true;
						const role = roleAt(caller, row.id, access.data);
						return ticksForKind(row.kind, role, caller).includes("read");
					})
					.sort((a, b) => b.createdAt - a.createdAt);
			},

			workspace: async (id, ctx) => {
				const caller = callerOf(ctx);
				const access = await loadAccess(ctx);
				const row = access.data.workspaces.get(id);
				if (row === undefined) {
					if (isAdminCaller(caller)) return { found: false };
					return denied();
				}
				if (!isAdminCaller(caller) && roleAt(caller, id, access.data) === "none") return denied();
				return { found: true, row };
			},

			updateThing: async ({ id, name, data }, ctx) => {
				const { thing } = await requireTicks(ctx, id, "edit");
				if (thing === undefined) throw new Error("not found");
				const nextName = name !== undefined && name.trim() !== "" ? name.trim() : thing.name;
				const nextData = data ?? thing.data;
				const locked = lockedFieldsOf(await loadKindPolicy(ctx), thing.kind) ?? {};
				const refusal =
					lockRefusal(thing.kind, locked, "name", thing.name, nextName) ??
					lockRefusal(thing.kind, locked, "data", dataValue(thing.data), dataValue(nextData));
				if (refusal !== undefined) throw new Error(refusal);
				await self.tx(async (tx) => tx.put(things, { ...thing, name: nextName, data: nextData }), ctx);
				return true;
			},

			deleteThing: async ({ id }, ctx) => {
				const { thing } = await requireTicks(ctx, id, "edit");
				if (thing === undefined) throw new Error("not found");
				await self.tx(async (tx) => {
					tx.delete(things, { id });
					tx.delete(switchRows, { at: id });
				}, ctx);
				return true;
			},

			/** Moves a thing to another place: `edit` at its workspace, `create` at a live destination. */
			moveThing: async ({ id, workspace: destinationId }, ctx) => {
				const { thing } = await requireTicks(ctx, id, "edit");
				if (thing === undefined) throw new Error("not found");
				if (thing.workspace === destinationId) throw new Error("the thing is already in that workspace");
				const access = await loadAccess(ctx);
				const destination = access.data.workspaces.get(destinationId);
				if (destination === undefined || destination.archived) throw new Error("not found");
				await requireTicks(ctx, destinationId, "create");
				await self.tx(async (tx) => tx.put(things, { ...thing, workspace: destinationId }), ctx);
				return true;
			},

			/** Sets or resets a thing's switch: `shown` undefined deletes the row (shown again), a boolean upserts it. */
			setSwitch: async ({ id, shown }, ctx) => {
				const { thing } = await requireTicks(ctx, id, "edit");
				if (thing === undefined) throw new Error("not found");
				const party = partyOf(callerOf(ctx));
				if (party === undefined) return denied();
				if (shown === false) {
					const locked = lockedFieldsOf(await loadKindPolicy(ctx), thing.kind);
					if (locked !== undefined && Object.keys(locked).length > 0) {
						throw new Error(
							`policy-locked: a thing of ${thing.kind} is locked by device policy and cannot be hidden`,
						);
					}
				}
				if (shown === undefined) {
					await self.tx(async (tx) => tx.delete(switchRows, { at: id }), ctx);
					return true;
				}
				await self.tx(async (tx) => tx.put(switchRows, { at: id, shown, by: party, createdAt: Date.now() }), ctx);
				return shown;
			},

			/** A thing's resolved switch state; needs `read` at it. */
			switchOf: async (id, ctx) => {
				await requireTicks(ctx, id, "read");
				const row = (await loadSwitches(ctx)).find((entry) => entry.at === id);
				return { shown: row === undefined ? true : row.shown };
			},

			setRequestStatus: async ({ id, status }, ctx) => {
				if (!(REQUEST_STATUSES as readonly string[]).includes(status)) {
					throw new Error(`status must be one of ${REQUEST_STATUSES.join(", ")}`);
				}
				const { thing } = await requireTicks(ctx, id, "edit");
				if (thing === undefined) throw new Error("not found");
				const nextData = withRequestStatus(thing.data, status);
				const locked = lockedFieldsOf(await loadKindPolicy(ctx), thing.kind) ?? {};
				const refusal = lockRefusal(thing.kind, locked, "data", dataValue(thing.data), dataValue(nextData));
				if (refusal !== undefined) throw new Error(refusal);
				await self.tx(async (tx) => tx.put(things, { ...thing, data: nextData }), ctx);
				return true;
			},

			/** Admin-only: grants Admin at a workspace on top of the role rows; `until` 0 (default) means until taken back. */
			elevate: async ({ at, party, until, request }, ctx) => {
				const caller = callerOf(ctx);
				const access = await loadAccess(ctx);
				if (!access.data.workspaces.has(at)) {
					if (isAdminCaller(caller)) throw new Error("not found");
					return denied();
				}
				if (!isAdminCaller(caller) && roleAt(caller, at, access.data) !== "admin") return denied();
				const trimmed = party.trim();
				if (trimmed === "") throw new Error("party must not be empty");
				const end = until ?? 0;
				if (end !== 0 && end <= Date.now()) throw new Error("an elevation ends in the future");
				const row: ElevationRow = {
					at,
					party: trimmed,
					until: end,
					grantedAt: Date.now(),
					by: partyOf(caller) ?? "server",
					request: request ?? "",
				};
				await self.tx(async (tx) => tx.put(elevations, row), ctx);
				return true;
			},

			/** Admin-only: takes an elevation back; the role rows are untouched. */
			takeBackElevation: async ({ at, party }, ctx) => {
				const caller = callerOf(ctx);
				const access = await loadAccess(ctx);
				if (!access.data.workspaces.has(at)) {
					if (isAdminCaller(caller)) throw new Error("not found");
					return denied();
				}
				if (!isAdminCaller(caller) && roleAt(caller, at, access.data) !== "admin") return denied();
				await self.tx(async (tx) => tx.delete(elevations, { at, party }), ctx);
				return true;
			},

			/** The elevation rows at a workspace: an admin sees all, another party sees only its own. */
			elevations: async ({ at }, ctx) => {
				const caller = callerOf(ctx);
				const access = await loadAccess(ctx);
				if (!access.data.workspaces.has(at)) {
					if (isAdminCaller(caller)) throw new Error("not found");
					return denied();
				}
				const party = partyOf(caller);
				const rows = access.elevationRows.filter(
					(row) => row.at === at && (isAdminCaller(caller) || (party !== undefined && row.party === party)),
				);
				return rows.sort((a, b) => a.party.localeCompare(b.party));
			},

			/**
			 * Answers an elevation request thing (`data` `{ type: "elevation", party, why? }`): declining needs
			 * `respond` at the thing, accepting needs Admin at its workspace and writes the elevation row.
			 */
			respondToElevationRequest: async ({ id, accepted, until }, ctx) => {
				const caller = callerOf(ctx);
				const access = await loadAccess(ctx);
				const row = access.data.things.get(id) as ThingRow | undefined;
				if (row === undefined) {
					if (isAdminCaller(caller)) throw new Error("not found");
					return denied();
				}
				if (row.kind !== "acoder.collab.request") throw new Error("not an elevation request");
				const request = elevationRequestOf(row.data);
				if (request === undefined) throw new Error("not an elevation request");
				if (!accepted) {
					await requireTicks(ctx, id, "respond");
					await self.tx(async (tx) => tx.put(things, { ...row, data: withRequestStatus(row.data, "declined") }), ctx);
					return "declined";
				}
				const workspace = access.data.workspaces.get(row.workspace);
				if (workspace === undefined) throw new Error("not found");
				if (!isAdminCaller(caller) && roleAt(caller, row.workspace, access.data) !== "admin") return denied();
				const end = until ?? 0;
				if (end !== 0 && end <= Date.now()) throw new Error("an elevation ends in the future");
				const by = partyOf(caller) ?? "server";
				await self.tx(async (tx) => {
					tx.put(elevations, {
						at: row.workspace,
						party: request.party,
						until: end,
						grantedAt: Date.now(),
						by,
						request: id,
					});
					tx.put(things, { ...row, data: withRequestStatus(row.data, "accepted") });
				}, ctx);
				return "accepted";
			},

			mark: async ({ at }, ctx) => {
				await requireTicks(ctx, at, "read");
				const party = markParty(ctx);
				await self.tx(async (tx) => tx.put(marks, { at, party, createdAt: Date.now() }), ctx);
				return true;
			},

			unmark: async ({ at }, ctx) => {
				const party = markParty(ctx);
				await self.tx(async (tx) => tx.delete(marks, { at, party }), ctx);
				return true;
			},

			marked: async (ctx) => {
				const party = markParty(ctx);
				return markedAt(await loadMarks(ctx), party);
			},

			/** Appends a line to the target's log as the caller's party. Needs `edit` at the target. */
			addRecord: async ({ at, action, detail }, ctx) => {
				await requireTicks(ctx, at, "edit");
				const trimmed = action.trim();
				if (trimmed === "") throw new Error("action must not be empty");
				const party = partyOf(callerOf(ctx));
				if (party === undefined) return denied();
				const id = randomUUID();
				const row = { id, at, party, action: trimmed, detail: detail ?? "", createdAt: Date.now() };
				await self.tx(async (tx) => tx.put(recordRows, row), ctx);
				return id;
			},

			/** The target's log, oldest first. Needs `read` at the target. */
			records: async ({ at }, ctx) => {
				await requireTicks(ctx, at, "read");
				const rows = await loadRecords(ctx);
				return rows.filter((row) => row.at === at).sort((a, b) => a.createdAt - b.createdAt);
			},

			thing: async (id, ctx) => {
				const caller = callerOf(ctx);
				const access = await loadAccess(ctx);
				const row = access.data.things.get(id) as ThingRow | undefined;
				if (row === undefined) {
					if (isAdminCaller(caller)) return { found: false };
					return denied();
				}
				if (!isAdminCaller(caller)) {
					const role = roleAt(caller, id, access.data);
					if (!ticksForKind(row.kind, role, caller).includes("read")) return denied();
				}
				return { found: true, row };
			},

			setRole: async ({ at, party, role }, ctx) => {
				const caller = callerOf(ctx);
				const access = await loadAccess(ctx);
				const exists = access.data.workspaces.has(at) || access.data.things.has(at);
				if (!exists) {
					if (isAdminCaller(caller)) throw new Error("not found");
					return denied();
				}
				if (!isAdminCaller(caller) && roleAt(caller, at, access.data) !== "admin") return denied();
				if (party.trim() === "") throw new Error("party must not be empty");
				if (role === "none") {
					await self.tx(async (tx) => tx.delete(roles, { at, party }), ctx);
					return null;
				}
				await self.tx(async (tx) => tx.put(roles, { at, party, role }), ctx);
				return null;
			},

			removeRole: async ({ at, party }, ctx) => {
				const caller = callerOf(ctx);
				const access = await loadAccess(ctx);
				const exists = access.data.workspaces.has(at) || access.data.things.has(at);
				if (!exists) {
					if (isAdminCaller(caller)) throw new Error("not found");
					return denied();
				}
				if (!isAdminCaller(caller) && roleAt(caller, at, access.data) !== "admin") return denied();
				await self.tx(async (tx) => tx.delete(roles, { at, party }), ctx);
				return null;
			},

			roleOf: async ({ at, party }, ctx) => {
				const caller = callerOf(ctx);
				const access = await loadAccess(ctx);
				if (!isAdminCaller(caller) && roleAt(caller, at, access.data) === "none") return denied();
				const row = access.roleRows.find((entry) => entry.at === at && entry.party === party);
				return row?.role ?? "none";
			},

			roles: async (at, ctx) => {
				const caller = callerOf(ctx);
				const access = await loadAccess(ctx);
				if (!access.data.workspaces.has(at)) {
					if (isAdminCaller(caller)) throw new Error("not found");
					return denied();
				}
				if (!isAdminCaller(caller) && roleAt(caller, at, access.data) === "none") return denied();
				return access.roleRows.filter((row) => row.at === at).sort((a, b) => a.party.localeCompare(b.party));
			},

			ticks: async (at, ctx) => [...ticksAt(callerOf(ctx), at, await loadAccess(ctx).then((access) => access.data))],

			can: async ({ at, tick }, ctx) => {
				const caller = callerOf(ctx);
				const data = await loadAccess(ctx).then((access) => access.data);
				return ticksAt(caller, at, data).includes(tick);
			},

			/**
			 * Admin-only: replaces a kind's policy row — its deny flag and its device-policy field locks; omitted
			 * fields reset the row. A non-admin is denied.
			 */
			setKindPolicy: async ({ kind, denied: isDenied, locked }, ctx) => {
				if (!isAdminCaller(callerOf(ctx))) return denied();
				const name = kind.trim();
				if (name === "") throw new Error("kind must not be empty");
				await self.tx(
					async (tx) =>
						tx.put(kindPolicies, { kind: name, denied: isDenied ?? false, locked: JSON.stringify(locked ?? {}) }),
					ctx,
				);
				return true;
			},

			/** Every deny-policy row, sorted by kind; anyone may read the policy, admin or not. */
			kindPolicy: async (ctx) =>
				(await loadKindPolicy(ctx)).sort((a, b) => a.kind.localeCompare(b.kind)).map((row) => ({ ...row })),
		};
	});

	self.contribute(Http, {
		routes: {
			"GET /api/things/kinds": async () => ({
				kind: "json",
				value: Object.entries(THING_KINDS).map(([name, kind]) => ({
					name,
					title: kind.title,
					workspace: kind.workspace,
					leaf: kind.leaf === true,
					agent: kind.agent === true,
					ticks: kind.ticks.map((tick) => ({ ...tick })),
				})),
			}),
			"POST /api/things/kinds/policy": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const kind = bodyString(body, "kind").trim();
				if (kind === "") throw new Error("kind must not be empty");
				if (body.denied !== undefined && typeof body.denied !== "boolean") {
					throw new Error("denied must be a boolean");
				}
				if (
					body.locked !== undefined &&
					(typeof body.locked !== "object" || body.locked === null || Array.isArray(body.locked))
				) {
					throw new Error("locked must be an object");
				}
				if (body.denied === undefined && body.locked === undefined) {
					throw new Error("denied or locked must be given");
				}
				const thingsObject = await ctx.get(Things, {});
				await thingsObject.setKindPolicy(
					{
						kind,
						...(body.denied === undefined ? {} : { denied: body.denied }),
						...(body.locked === undefined ? {} : { locked: body.locked as Record<string, unknown> }),
					},
					ctx,
				);
				return {
					kind: "json",
					value: { kind, denied: body.denied ?? false, locked: (body.locked ?? {}) as Record<string, JsonValue> },
				};
			}),
			"GET /api/things/kinds/policy": route(async (_request, ctx) => {
				const thingsObject = await ctx.get(Things, {});
				const rows = await thingsObject.kindPolicy(ctx);
				return {
					kind: "json",
					value: rows.map((row) => ({ ...row, locked: row.locked as Record<string, JsonValue> })),
				};
			}),
			"GET /api/things/workspaces": route(async (request, ctx) => {
				const thingsObject = await ctx.get(Things, {});
				const parent = request.query.get("parent");
				const includeArchived = request.query.get("includeArchived") === "1";
				const q = request.query.get("q");
				const rows = await thingsObject.listWorkspaces(
					{
						...(parent === null ? {} : { parent }),
						...(includeArchived ? { includeArchived: true } : {}),
						...(q === null ? {} : { q }),
					},
					ctx,
				);
				return { kind: "json", value: rows.map((row) => ({ ...row })) };
			}),
			"GET /api/things/tree": route(async (request, ctx) => {
				const thingsObject = await ctx.get(Things, {});
				const includeArchived = request.query.get("includeArchived") === "1";
				const nodes = await thingsObject.tree(includeArchived ? { includeArchived: true } : {}, ctx);
				return { kind: "json", value: nodes };
			}),
			"POST /api/things/workspaces": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const kinds = await ctx.get(Things, {});
				const id = await kinds.createWorkspace(
					{
						kind: bodyString(body, "kind"),
						name: bodyString(body, "name"),
						...(typeof body.parent === "string" ? { parent: body.parent } : {}),
						private: body.private === true,
						...(typeof body.cwd === "string" ? { cwd: body.cwd } : {}),
					},
					ctx,
				);
				return { kind: "json", value: { id } };
			}),
			"POST /api/things/workspaces/:id/archive": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				if (typeof body.archived !== "boolean") throw new Error("archived must be a boolean");
				const thingsObject = await ctx.get(Things, {});
				await thingsObject.setArchived({ id: request.params.id ?? "", archived: body.archived }, ctx);
				return { kind: "json", value: { archived: body.archived } };
			}),
			"POST /api/things/workspaces/:id/move": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const parent = typeof body.parent === "string" ? body.parent : undefined;
				const thingsObject = await ctx.get(Things, {});
				await thingsObject.moveWorkspace({ id: request.params.id ?? "", ...(parent === undefined ? {} : { parent }) }, ctx);
				return { kind: "json", value: { moved: true } };
			}),
			"PATCH /api/things/workspaces/:id": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const thingsObject = await ctx.get(Things, {});
				const id = request.params.id ?? "";
				const hasName = body.name !== undefined;
				const hasSwitches = body.toolSwitches !== undefined;
				if (!hasName && !hasSwitches) throw new Error("name or toolSwitches required");
				let renamed = false;
				let toolSwitchesUpdated = false;
				if (hasName) {
					await thingsObject.renameWorkspace({ id, name: bodyString(body, "name") }, ctx);
					renamed = true;
				}
				if (hasSwitches) {
					await thingsObject.setWorkspaceToolSwitches({ id, toolSwitches: bodyToolSwitches(body) }, ctx);
					toolSwitchesUpdated = true;
				}
				return { kind: "json", value: { renamed, toolSwitchesUpdated } };
			}),
			"DELETE /api/things/workspaces/:id": route(async (request, ctx) => {
				const thingsObject = await ctx.get(Things, {});
				await thingsObject.deleteWorkspace({ id: request.params.id ?? "" }, ctx);
				return { kind: "json", value: { deleted: true } };
			}),
			"GET /api/things/workspaces/:id": route(async (request, ctx) => {
				const thingsObject = await ctx.get(Things, {});
				const found = await thingsObject.workspace(request.params.id ?? "", ctx);
				return found.found
					? { kind: "json", value: { found: true, row: { ...found.row! } } }
					: { kind: "error", status: 404, message: "not found" };
			}),
			"GET /api/things/workspaces/:id/things": route(async (request, ctx) => {
				const thingsObject = await ctx.get(Things, {});
				const q = request.query.get("q");
				const includeHidden = request.query.get("includeHidden") === "1";
				const rows = await thingsObject.listThings(
					{
						workspace: request.params.id ?? "",
						...(q === null ? {} : { q }),
						...(includeHidden ? { includeHidden: true } : {}),
					},
					ctx,
				);
				return { kind: "json", value: rows.map((row) => ({ ...row })) };
			}),
			"POST /api/things/workspaces/:id/things": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const thingsObject = await ctx.get(Things, {});
				const id = await thingsObject.createThing(
					{
						workspace: request.params.id ?? "",
						kind: bodyString(body, "kind"),
						name: bodyString(body, "name"),
						data: typeof body.data === "string" ? body.data : "{}",
					},
					ctx,
				);
				return { kind: "json", value: { id } };
			}),
			"PATCH /api/things/things/:id": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const thingsObject = await ctx.get(Things, {});
				await thingsObject.updateThing(
					{
						id: request.params.id ?? "",
						...(typeof body.name === "string" ? { name: body.name } : {}),
						...(typeof body.data === "string" ? { data: body.data } : {}),
					},
					ctx,
				);
				return { kind: "json", value: { updated: true } };
			}),
			"DELETE /api/things/things/:id": route(async (request, ctx) => {
				const thingsObject = await ctx.get(Things, {});
				await thingsObject.deleteThing({ id: request.params.id ?? "" }, ctx);
				return { kind: "json", value: { deleted: true } };
			}),
			"POST /api/things/things/:id/request-status": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const status = bodyString(body, "status");
				if (!(REQUEST_STATUSES as readonly string[]).includes(status)) {
					throw new Error(`status must be one of ${REQUEST_STATUSES.join(", ")}`);
				}
				const thingsObject = await ctx.get(Things, {});
				await thingsObject.setRequestStatus(
					{ id: request.params.id ?? "", status: status as RequestStatus },
					ctx,
				);
				return { kind: "json", value: { status } };
			}),
			"POST /api/things/things/:id/move": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const thingsObject = await ctx.get(Things, {});
				await thingsObject.moveThing({ id: request.params.id ?? "", workspace: bodyString(body, "workspace") }, ctx);
				return { kind: "json", value: { moved: true } };
			}),
			"GET /api/things/things/:id/switch": route(async (request, ctx) => {
				const thingsObject = await ctx.get(Things, {});
				const state = await thingsObject.switchOf(request.params.id ?? "", ctx);
				return { kind: "json", value: { shown: state.shown } };
			}),
			"PUT /api/things/things/:id/switch": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				if (typeof body.shown !== "boolean") throw new Error("shown must be a boolean");
				const thingsObject = await ctx.get(Things, {});
				const shown = await thingsObject.setSwitch({ id: request.params.id ?? "", shown: body.shown }, ctx);
				return { kind: "json", value: { shown } };
			}),
			"DELETE /api/things/things/:id/switch": route(async (request, ctx) => {
				const thingsObject = await ctx.get(Things, {});
				await thingsObject.setSwitch({ id: request.params.id ?? "" }, ctx);
				return { kind: "json", value: { shown: true } };
			}),
			"POST /api/things/things/:id/respond": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				if (typeof body.accepted !== "boolean") throw new Error("accepted must be a boolean");
				const thingsObject = await ctx.get(Things, {});
				const status = await thingsObject.respondToElevationRequest(
					{
						id: request.params.id ?? "",
						accepted: body.accepted,
						...(typeof body.until === "number" ? { until: body.until } : {}),
					},
					ctx,
				);
				return { kind: "json", value: { status } };
			}),
			"POST /api/things/:id/mark": route(async (request, ctx) => {
				const thingsObject = await ctx.get(Things, {});
				await thingsObject.mark({ at: request.params.id ?? "" }, ctx);
				return { kind: "json", value: { marked: true } };
			}),
			"DELETE /api/things/:id/mark": route(async (request, ctx) => {
				const thingsObject = await ctx.get(Things, {});
				await thingsObject.unmark({ at: request.params.id ?? "" }, ctx);
				return { kind: "json", value: { marked: false } };
			}),
			"GET /api/things/marked": route(async (_request, ctx) => {
				const thingsObject = await ctx.get(Things, {});
				return { kind: "json", value: [...(await thingsObject.marked(ctx))] };
			}),
			"POST /api/things/:id/records": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const thingsObject = await ctx.get(Things, {});
				const id = await thingsObject.addRecord(
					{
						at: request.params.id ?? "",
						action: bodyString(body, "action"),
						...(typeof body.detail === "string" ? { detail: body.detail } : {}),
					},
					ctx,
				);
				return { kind: "json", value: { id } };
			}),
			"GET /api/things/:id/records": route(async (request, ctx) => {
				const thingsObject = await ctx.get(Things, {});
				const rows = await thingsObject.records({ at: request.params.id ?? "" }, ctx);
				return { kind: "json", value: rows.map((row) => ({ ...row })) };
			}),
			"GET /api/things/things/:id": route(async (request, ctx) => {
				const thingsObject = await ctx.get(Things, {});
				const found = await thingsObject.thing(request.params.id ?? "", ctx);
				return found.found
					? { kind: "json", value: { found: true, row: { ...found.row! } } }
					: { kind: "error", status: 404, message: "not found" };
			}),
			"GET /api/things/workspaces/:id/roles": route(async (request, ctx) => {
				const thingsObject = await ctx.get(Things, {});
				const rows = await thingsObject.roles(request.params.id ?? "", ctx);
				return { kind: "json", value: rows.map((row) => ({ ...row })) };
			}),
			"POST /api/things/workspaces/:id/roles": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const thingsObject = await ctx.get(Things, {});
				await thingsObject.setRole(
					{
						at: request.params.id ?? "",
						party: bodyString(body, "party"),
						role: bodyString(body, "role") as "none" | "viewer" | "participant" | "editor" | "admin",
					},
					ctx,
				);
				return { kind: "json", value: { ok: true } };
			}),
			"GET /api/things/workspaces/:id/elevations": route(async (request, ctx) => {
				const thingsObject = await ctx.get(Things, {});
				const rows = await thingsObject.elevations({ at: request.params.id ?? "" }, ctx);
				return { kind: "json", value: rows.map((row) => ({ ...row })) };
			}),
			"POST /api/things/workspaces/:id/elevations": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const thingsObject = await ctx.get(Things, {});
				await thingsObject.elevate(
					{
						at: request.params.id ?? "",
						party: bodyString(body, "party"),
						...(typeof body.until === "number" ? { until: body.until } : {}),
					},
					ctx,
				);
				return { kind: "json", value: { ok: true } };
			}),
			"POST /api/things/workspaces/:id/elevations/take-back": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const thingsObject = await ctx.get(Things, {});
				await thingsObject.takeBackElevation({ at: request.params.id ?? "", party: bodyString(body, "party") }, ctx);
				return { kind: "json", value: { ok: true } };
			}),
			"GET /api/things/workspaces/:id/ticks": route(async (request, ctx) => {
				const thingsObject = await ctx.get(Things, {});
				const ticks = await thingsObject.ticks(request.params.id ?? "", ctx);
				return { kind: "json", value: [...ticks] };
			}),
		},
	});
});
