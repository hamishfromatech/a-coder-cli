// The A-Coder things model: workspaces (projects, sessions) as places, the things inside them, roles/grants and
// ticks, per-thing show/hide switches, and Admin elevations (direct grants or collab-request approvals) on top of
// the role rows. A kind declares its ticks (verbs) and the lowest rung that gives each; a grant is a role row at a
// workspace or thing for a party (`person:<id>`, `agent:<session>`). A session's agent is an Editor of its own
// session and is capped at Participant above it; an elevation is not capped. The owner and the server have every
// tick. Lookups deny missing and hidden targets alike (no existence oracle). Workspaces and things also carry an
// append-only activity log of records, and an admin-managed kind policy can deny a kind against new workspaces
// and things of it and lock the kind's fields to device-policy values every write must preserve.

import {
	arr,
	bool,
	int,
	local,
	map,
	method,
	obj,
	oneOf,
	opt,
	type Schema,
	str,
	union,
	unknown,
} from "@earendil-works/chord";

export const RUNGS = ["viewer", "participant", "editor", "admin"] as const;
export const Rung = oneOf(...RUNGS);
export type Rung = (typeof RUNGS)[number];
export const Role = oneOf("none", ...RUNGS);
export type Role = "none" | Rung;

const RANK: Readonly<Record<Role, number>> = { none: 0, viewer: 1, participant: 2, editor: 3, admin: 4 };
const BY_RANK: readonly Role[] = ["none", "viewer", "participant", "editor", "admin"];

export type TickFor = "people" | "agents" | "all";
export type TickDef = { readonly id: string; readonly label: string; readonly atLeast: Rung; readonly for: TickFor };

export type ThingKindDef = {
	/** Workspaces are places; other kinds are things inside a workspace. */
	readonly workspace: boolean;
	/** A workspace with no children. */
	readonly leaf?: boolean;
	/** The kind of a session workspace: it has a session agent party. */
	readonly agent?: boolean;
	readonly title: string;
	readonly ticks: readonly TickDef[];
};

const read: TickDef = { id: "read", label: "View", atLeast: "viewer", for: "all" };

/** The core kinds. Keep these small; fork features add their kinds as plugins later. */
export const THING_KINDS: Readonly<Record<string, ThingKindDef>> = {
	"acoder.coding.project": {
		workspace: true,
		title: "Project",
		ticks: [
			read,
			{ id: "make", label: "Create sessions and things", atLeast: "editor", for: "people" },
			{ id: "create", label: "Create things", atLeast: "editor", for: "all" },
			{ id: "configure", label: "Configure", atLeast: "editor", for: "all" },
			{ id: "archive", label: "Archive", atLeast: "admin", for: "people" },
		],
	},
	"acoder.sessions.session": {
		workspace: true,
		leaf: true,
		agent: true,
		title: "Session",
		ticks: [
			read,
			{ id: "make", label: "Create things", atLeast: "editor", for: "people" },
			{ id: "create", label: "Create things", atLeast: "editor", for: "all" },
			{ id: "send", label: "Send a message", atLeast: "participant", for: "people" },
			{ id: "stop", label: "Stop the turn", atLeast: "participant", for: "people" },
			{ id: "configure", label: "Configure", atLeast: "editor", for: "all" },
			{ id: "archive", label: "Archive", atLeast: "participant", for: "people" },
			{ id: "spawn", label: "Spawn a subagent", atLeast: "editor", for: "agents" },
		],
	},
	"acoder.coding.review-comment": {
		workspace: false,
		title: "Review comment",
		ticks: [
			read,
			{ id: "edit", label: "Edit", atLeast: "editor", for: "all" },
			{ id: "resolve", label: "Resolve", atLeast: "participant", for: "all" },
		],
	},
	"acoder.cron.job": {
		workspace: false,
		title: "Cron job",
		ticks: [
			read,
			{ id: "run", label: "Run now", atLeast: "participant", for: "all" },
			{ id: "edit", label: "Edit", atLeast: "editor", for: "all" },
		],
	},
	"acoder.collab.request": {
		workspace: false,
		title: "Request",
		ticks: [
			read,
			{ id: "edit", label: "Edit", atLeast: "editor", for: "all" },
			{ id: "respond", label: "Respond", atLeast: "participant", for: "all" },
		],
	},
	"acoder.office.coworker": {
		workspace: false,
		title: "Coworker",
		ticks: [
			read,
			{ id: "run", label: "Run", atLeast: "participant", for: "all" },
			{ id: "edit", label: "Edit", atLeast: "editor", for: "all" },
		],
	},
	"acoder.office.huddle": {
		workspace: false,
		title: "Huddle",
		ticks: [
			read,
			{ id: "send", label: "Send a message", atLeast: "participant", for: "all" },
			{ id: "edit", label: "Edit", atLeast: "editor", for: "all" },
		],
	},
	"acoder.office.errand": {
		workspace: false,
		title: "Errand",
		ticks: [
			read,
			{ id: "run", label: "Run", atLeast: "participant", for: "all" },
			{ id: "edit", label: "Edit", atLeast: "editor", for: "all" },
		],
	},
	"acoder.sessions.agent": {
		workspace: false,
		title: "Session agent",
		ticks: [
			read,
			{ id: "configure", label: "Configure", atLeast: "editor", for: "all" },
			{ id: "spawn", label: "Spawn a subagent", atLeast: "editor", for: "agents" },
		],
	},
	"acoder.workflow.run": {
		workspace: false,
		title: "Workflow run",
		ticks: [
			read,
			{ id: "run", label: "Run", atLeast: "participant", for: "all" },
			{ id: "stop", label: "Stop", atLeast: "participant", for: "all" },
			{ id: "edit", label: "Edit", atLeast: "editor", for: "all" },
		],
	},
	"acoder.config.provider": {
		workspace: false,
		title: "Model provider",
		ticks: [read, { id: "configure", label: "Configure", atLeast: "admin", for: "people" }],
	},
	"acoder.config.mcp-server": {
		workspace: false,
		title: "MCP server",
		ticks: [
			read,
			{ id: "run", label: "Run", atLeast: "participant", for: "all" },
			{ id: "configure", label: "Configure", atLeast: "editor", for: "all" },
		],
	},
	"acoder.config.instructions": {
		workspace: false,
		title: "Instructions",
		ticks: [read, { id: "edit", label: "Edit", atLeast: "editor", for: "all" }],
	},
	"acoder.config.skills": {
		workspace: false,
		title: "Skills",
		ticks: [read, { id: "edit", label: "Edit", atLeast: "editor", for: "all" }],
	},
	"acoder.config.prompts": {
		workspace: false,
		title: "Prompt templates",
		ticks: [read, { id: "edit", label: "Edit", atLeast: "editor", for: "all" }],
	},
	"acoder.config.machine": {
		workspace: false,
		title: "Machine",
		ticks: [read, { id: "configure", label: "Configure", atLeast: "admin", for: "people" }],
	},
	"acoder.content.markdown": {
		workspace: false,
		title: "Markdown document",
		ticks: [
			read,
			{ id: "edit", label: "Edit", atLeast: "editor", for: "all" },
			{ id: "comment", label: "Comment", atLeast: "participant", for: "all" },
		],
	},
	"acoder.content.canvas": {
		workspace: false,
		title: "Canvas board",
		ticks: [read, { id: "edit", label: "Edit", atLeast: "editor", for: "all" }],
	},
	"acoder.content.widget": {
		workspace: false,
		title: "HTML widget",
		ticks: [
			read,
			{ id: "run", label: "Run", atLeast: "participant", for: "all" },
			{ id: "edit", label: "Edit", atLeast: "editor", for: "all" },
		],
	},
	"acoder.content.file": {
		workspace: false,
		title: "File",
		ticks: [read, { id: "edit", label: "Edit", atLeast: "editor", for: "all" }],
	},
};

export const WorkspaceRow = obj({
	id: str(),
	kind: str(),
	name: str(),
	/** Empty string for the root (Pi/the server); otherwise the parent workspace id. */
	parent: str(),
	path: str(),
	private: bool(),
	createdAt: int(),
	/** Working directory for coding workspaces; empty when none is set. */
	cwd: str(),
	/** Whether the workspace is archived (hidden from default listings). */
	archived: bool(),
	/** JSON object of per-family tool switches (e.g. {"tasks":false}); "{}" when unset. */
	toolSwitches: str(),
});
export type WorkspaceRow = {
	id: string;
	kind: string;
	name: string;
	parent: string;
	path: string;
	private: boolean;
	createdAt: number;
	cwd: string;
	archived: boolean;
	toolSwitches: string;
};

/** A workspace and its children, as `tree` returns them (a node carries only what a listing needs). */
export type WorkspaceNode = {
	id: string;
	kind: string;
	name: string;
	path: string;
	parent: string;
	children: WorkspaceNode[];
};
/** Chord schemas cannot be recursive, so `children` is declared loosely and the type carries the nesting. */
export const WorkspaceNode = obj({
	id: str(),
	kind: str(),
	name: str(),
	path: str(),
	parent: str(),
	children: arr(unknown()),
}) as unknown as Schema<WorkspaceNode>;

export const ThingRow = obj({
	id: str(),
	workspace: str(),
	kind: str(),
	name: str(),
	/** Kind-specific JSON, as a string for now. */
	data: str(),
	createdBy: str(),
	createdAt: int(),
});
export type ThingRow = {
	id: string;
	workspace: string;
	kind: string;
	name: string;
	data: string;
	createdBy: string;
	createdAt: number;
};

export const RoleRow = obj({ at: str(), party: str(), role: Role });
export type RoleRow = { at: string; party: string; role: Role };

/**
 * An Admin grant at a workspace on top of the role rows: it never modifies them and counts in the Admin pass only.
 * Valid while `until` is `NO_TIME` (0, until taken back) or a timestamp in the future; a second grant replaces the
 * first (the row is keyed by (at, party)).
 */
export const ElevationRow = obj({
	/** The workspace the elevation grants Admin at. */
	at: str(),
	/** The elevated party (`person:<id>`, `agent:<session>`, ...). */
	party: str(),
	/** When the elevation ends; 0 means until taken back. */
	until: int(),
	grantedAt: int(),
	/** The party that granted it. */
	by: str(),
	/** The elevation request thing id it came from; empty for a direct grant. */
	request: str(),
});
export type ElevationRow = { at: string; party: string; until: number; grantedAt: number; by: string; request: string };

/** A party's bookmark of a workspace or thing (the marks table's row). */
export const MarkRow = obj({ at: str(), party: str(), createdAt: int() });
export type MarkRow = { at: string; party: string; createdAt: number };

/**
 * One line of a workspace's or thing's activity log: who did what, when. Records are append-only, so a row is
 * never rewritten; `detail` is kind-specific JSON, empty when there is none.
 */
export const RecordRow = obj({
	id: str(),
	/** The workspace or thing the record is about. */
	at: str(),
	/** The party that appended it (`person:<id>`, `agent:<session>`, `owner` or `server`). */
	party: str(),
	action: str(),
	detail: str(),
	createdAt: int(),
});
export type RecordRow = {
	id: string;
	at: string;
	party: string;
	action: string;
	detail: string;
	createdAt: number;
};

/**
 * One row of the admin-managed kind policy: `kind` is denied (no new workspaces or things of it) or, after an
 * un-deny, explicitly allowed again, and `locked` maps the kind's writable fields (`name`, `data`) to the exact
 * JSON values device policy holds them at — a write that sets any other value is refused, and a locked kind's
 * things cannot be hidden. A kind with no row is allowed and unlocked.
 */
export const KindPolicyRow = obj({ kind: str(), denied: bool(), locked: map(unknown()) });
export type KindPolicyRow = { kind: string; denied: boolean; locked: Readonly<Record<string, unknown>> };

/** Whether the deny-policy rows deny `kind`: a row with `denied` true does, and a missing row allows it. */
export function kindDenied(rows: readonly KindPolicyRow[], kind: string): boolean {
	return rows.some((row) => row.kind === kind && row.denied);
}

/** The device-policy lock on `kind`'s fields: the policy row's `locked` map, or undefined when the kind has no row. */
export function lockedFieldsOf(
	rows: readonly KindPolicyRow[],
	kind: string,
): Readonly<Record<string, unknown>> | undefined {
	return rows.find((row) => row.kind === kind)?.locked;
}

/** Deep equality of two JSON values: objects and arrays compare structurally (key order does not matter) and
 * primitives compare by identity. The comparison a device-policy lock makes. */
export function sameJson(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
		return a.every((value, index) => sameJson(value, b[index]));
	}
	const left = a as Record<string, unknown>;
	const right = b as Record<string, unknown>;
	const keys = Object.keys(left);
	return (
		keys.length === Object.keys(right).length &&
		keys.every((key) => Object.hasOwn(right, key) && sameJson(left[key], right[key]))
	);
}

/**
 * A device-policy lock's refusal of writing `field` from `from` to `to` on a kind whose `locked` map names that
 * field: the write passes when it changes nothing or when it sets exactly the locked value; any other value is
 * refused (mirrors Roam's `lockRefusal`, which gates every write of a locked field).
 */
export function lockRefusal(
	kind: string,
	locked: Readonly<Record<string, unknown>>,
	field: string,
	from: unknown,
	to: unknown,
): string | undefined {
	if (sameJson(from, to)) return undefined;
	if (!Object.hasOwn(locked, field)) return undefined;
	if (sameJson(to, locked[field])) return undefined;
	return `policy-locked: ${kind}'s ${field} is locked by device policy`;
}

/** The ids `party` marked, most recently marked first; the marks table keeps every party's rows in one place. */
export function markedAt(rows: readonly MarkRow[], party: string): string[] {
	return rows
		.filter((row) => row.party === party)
		.sort((a, b) => b.createdAt - a.createdAt)
		.map((row) => row.at);
}

/** What a collab request's `data` JSON holds, besides whatever else its maker put there. */
export const REQUEST_STATUSES = ["open", "accepted", "declined"] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];
export const RequestStatus = oneOf(...REQUEST_STATUSES);

/**
 * Parses a collab request's `data` JSON as an elevation request (`{ type: "elevation", party, why? }`); anything
 * else — other request types, unreadable data, a missing or blank party — is `undefined`.
 */
export function elevationRequestOf(data: string): { readonly party: string; readonly why: string } | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(data.trim() === "" ? "{}" : data);
	} catch {
		return undefined;
	}
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
	const value = parsed as { readonly type?: unknown; readonly party?: unknown; readonly why?: unknown };
	if (value.type !== "elevation") return undefined;
	if (typeof value.party !== "string" || value.party.trim() === "") return undefined;
	return { party: value.party.trim(), why: typeof value.why === "string" ? value.why : "" };
}

/** Who is asking. Mirrors PlatformPrincipal; kept here so kinds and pure helpers do not import the server. */
export type ThingsCaller =
	| { readonly kind: "server" }
	| { readonly kind: "owner" }
	| { readonly kind: "worker"; readonly session: string }
	| { readonly kind: "user"; readonly id: string; readonly name?: string };

export function partyOf(caller: ThingsCaller | undefined): string | undefined {
	if (caller === undefined) return undefined;
	switch (caller.kind) {
		case "owner":
			return "owner";
		case "server":
			return "server";
		case "user":
			return `person:${caller.id}`;
		case "worker":
			return `agent:${caller.session}`;
	}
}

export function isAdminCaller(caller: ThingsCaller | undefined): boolean {
	return caller?.kind === "owner" || caller?.kind === "server";
}

export function roleRank(role: Role): number {
	return RANK[role];
}

export function minRole(a: Role, b: Role): Role {
	return RANK[a] <= RANK[b] ? a : b;
}

function roleFromRank(rank: number): Role {
	return BY_RANK[Math.max(0, Math.min(BY_RANK.length - 1, rank))] ?? "none";
}

export type AccessData = {
	readonly workspaces: ReadonlyMap<string, WorkspaceRow>;
	readonly things: ReadonlyMap<string, Pick<ThingRow, "id" | "workspace">>;
	readonly roles: readonly RoleRow[];
	readonly elevations: readonly ElevationRow[];
};

const NO_TIME = 0;

/** Builds a workspace row (pure, for tests and importers). */
export function workspaceRow(input: {
	readonly id: string;
	readonly kind: string;
	readonly name: string;
	readonly parent?: WorkspaceRow | undefined;
	readonly private?: boolean;
	readonly createdAt?: number;
	readonly cwd?: string;
	readonly archived?: boolean;
	readonly toolSwitches?: string;
}): WorkspaceRow {
	const parent = input.parent;
	return {
		id: input.id,
		kind: input.kind,
		name: input.name,
		parent: parent?.id ?? "",
		path: parent === undefined ? `/${input.id}` : `${parent.path}/${input.id}`,
		private: input.private === true,
		createdAt: input.createdAt ?? NO_TIME,
		cwd: input.cwd ?? "",
		archived: input.archived === true,
		toolSwitches: input.toolSwitches ?? "{}",
	};
}

/** The role `caller` has at a workspace or thing. Missing targets and no grant both return `none`. */
export function roleAt(caller: ThingsCaller | undefined, at: string, data: AccessData, now: number = Date.now()): Role {
	if (isAdminCaller(caller)) return "admin";
	const party = partyOf(caller);
	if (party === undefined || caller === undefined) return "none";
	let workspace = data.workspaces.get(at);
	if (workspace === undefined) {
		const thing = data.things.get(at);
		workspace = thing === undefined ? undefined : data.workspaces.get(thing.workspace);
	}
	if (workspace === undefined) return "none";
	// The Admin pass: a valid elevation at any place on the walk grants Admin, even above a private place (mirrors
	// Roam's adminOnWalk), and the agent cap does not apply to elevations.
	let above: WorkspaceRow | undefined = workspace;
	while (above !== undefined) {
		const elevated = data.elevations.some(
			(row) => row.at === above!.id && row.party === party && (row.until === NO_TIME || row.until > now),
		);
		if (elevated) return "admin";
		above = above.parent === "" ? undefined : data.workspaces.get(above.parent);
	}
	const isAgent = caller.kind === "worker";
	const ownSession = isAgent ? caller.session : undefined;
	const capAboveSession = (rank: number, atWorkspace: string): number =>
		isAgent && atWorkspace !== ownSession ? Math.min(rank, RANK.participant) : rank;
	let best = 0;
	let current: WorkspaceRow | undefined = workspace;
	while (current !== undefined) {
		const grant = data.roles.find((row) => row.at === current!.id && row.party === party);
		if (grant !== undefined && grant.role !== "none") {
			best = Math.max(best, capAboveSession(RANK[grant.role], current.id));
		}
		if (isAgent && current.id === ownSession && THING_KINDS[current.kind]?.agent === true) {
			best = Math.max(best, RANK.editor);
		}
		// Private stops rows from above the place itself; an Admin grant on the private place still counts.
		if (current.private) break;
		current = current.parent === "" ? undefined : data.workspaces.get(current.parent);
	}
	return roleFromRank(best);
}

/** The ticks a kind gives at `rung`, for `caller`'s party kind. */
export function ticksForKind(kindName: string, rung: Role, caller: ThingsCaller | undefined): readonly string[] {
	const kind = THING_KINDS[kindName];
	if (kind === undefined || rung === "none") return [];
	const isAgent = caller?.kind === "worker";
	const ticks: string[] = [];
	for (const tick of kind.ticks) {
		if (RANK[rung] < RANK[tick.atLeast]) continue;
		if (tick.for === "people" && isAgent) continue;
		if (tick.for === "agents" && !isAgent) continue;
		ticks.push(tick.id);
	}
	return ticks;
}

/** The ticks `caller` has at a workspace (kind determined by the row) or thing, or throws `denied`. */
export function ticksAt(caller: ThingsCaller | undefined, at: string, data: AccessData): readonly string[] {
	if (!isAdminCaller(caller)) {
		const role = roleAt(caller, at, data);
		if (role === "none") throw new Error("denied");
	}
	const workspace = data.workspaces.get(at);
	if (workspace !== undefined) {
		const rung = roleAt(caller, at, data);
		return ticksForKind(workspace.kind, rung, caller);
	}
	const thing = data.things.get(at);
	if (thing === undefined) {
		if (isAdminCaller(caller)) throw new Error("not found");
		throw new Error("denied");
	}
	const full = thing as ThingRow;
	const rung = roleAt(caller, at, data);
	return ticksForKind(full.kind, rung, caller);
}

export const Things = local("acoder.things", {
	version: 13,
	params: {},
	members: {
		createWorkspace: method(
			obj({ kind: str(), name: str(), parent: opt(str()), private: bool(), cwd: opt(str()) }),
			str(),
		),
		createThing: method(obj({ workspace: str(), kind: str(), name: str(), data: str() }), str()),
		listWorkspaces: method(
			obj({ parent: opt(str()), includeArchived: opt(bool()), q: opt(str()) }),
			arr(WorkspaceRow),
		),
		tree: method(obj({ includeArchived: opt(bool()) }), arr(WorkspaceNode)),
		setArchived: method(obj({ id: str(), archived: bool() }), bool()),
		moveWorkspace: method(obj({ id: str(), parent: opt(str()) }), bool()),
		/** Renames a workspace; needs `configure` at it, and the kind's name lock (if any) must still hold. */
		renameWorkspace: method(obj({ id: str(), name: str() }), bool()),
		/** Replaces a workspace's per-family tool switches (an object of booleans); needs `configure` at it. */
		setWorkspaceToolSwitches: method(obj({ id: str(), toolSwitches: map(bool()) }), bool()),
		deleteWorkspace: method(obj({ id: str() }), bool()),
		/** A workspace id, or `{ workspace, q, includeHidden }` to search that workspace's things by name. */
		listThings: method(
			union([str(), obj({ workspace: str(), q: opt(str()), includeHidden: opt(bool()) })]),
			arr(ThingRow),
		),
		workspace: method(str(), obj({ found: bool(), row: opt(WorkspaceRow) })),
		thing: method(str(), obj({ found: bool(), row: opt(ThingRow) })),
		updateThing: method(obj({ id: str(), name: opt(str()), data: opt(str()) }), bool()),
		deleteThing: method(obj({ id: str() }), bool()),
		/** Moves a thing to another place: needs `edit` at its workspace and `create` at the destination. */
		moveThing: method(obj({ id: str(), workspace: str() }), bool()),
		/** Sets a thing's show/hide switch; `shown` undefined deletes the row, putting the thing back to the default. */
		setSwitch: method(obj({ id: str(), shown: opt(bool()) }), bool()),
		/** A thing's resolved switch state: true when absent (shown) or set to shown. */
		switchOf: method(str(), obj({ shown: bool() })),
		/** Rewrites a thing's `data.status` (a collab request's open/accepted/declined), keeping its other fields. */
		setRequestStatus: method(obj({ id: str(), status: RequestStatus }), bool()),
		/** Admin-only: grants Admin at a workspace on top of the role rows; `until` 0 (the default) means until taken back. */
		elevate: method(obj({ at: str(), party: str(), until: opt(int()), request: opt(str()) }), bool()),
		/** Admin-only: takes an elevation back (deletes the row; the role rows are untouched). */
		takeBackElevation: method(obj({ at: str(), party: str() }), bool()),
		/** The elevation rows at a workspace: an admin sees all of them, another party sees only its own. */
		elevations: method(obj({ at: str() }), arr(ElevationRow)),
		/** Answers an elevation request thing: declining needs `respond` at it, accepting needs Admin at its workspace. */
		respondToElevationRequest: method(obj({ id: str(), accepted: bool(), until: opt(int()) }), RequestStatus),
		/** Bookmarks a workspace or thing for the caller's party. */
		mark: method(obj({ at: str() }), bool()),
		unmark: method(obj({ at: str() }), bool()),
		/** The caller's marked ids, most recently marked first. */
		marked: method(undefined, arr(str())),
		/** Appends a line to the target's activity log as the caller's party; returns the new record's id. */
		addRecord: method(obj({ at: str(), action: str(), detail: opt(str()) }), str()),
		/** A target's records, oldest first. */
		records: method(obj({ at: str() }), arr(RecordRow)),
		setRole: method(obj({ at: str(), party: str(), role: Role })),
		removeRole: method(obj({ at: str(), party: str() })),
		roleOf: method(obj({ at: str(), party: str() }), Role),
		roles: method(str(), arr(RoleRow)),
		ticks: method(str(), arr(str())),
		can: method(obj({ at: str(), tick: str() }), bool()),
		/**
		 * Admin-only: replaces a kind's policy row — its deny flag and its device-policy field locks. Omitted
		 * fields reset the row (`denied` false, `locked` {}).
		 */
		setKindPolicy: method(obj({ kind: str(), denied: opt(bool()), locked: opt(map(unknown())) }), bool()),
		/** Every deny-policy row, sorted by kind; a kind with no row is allowed. */
		kindPolicy: method(undefined, arr(KindPolicyRow)),
	},
});
