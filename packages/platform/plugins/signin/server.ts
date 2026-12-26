// People, groups, invite/device links and pairing. Tokens are random 32-byte values stored only as SHA-256 hashes
// (no cookies): invite links are claimed through `POST /api/pair`, which issues a device token, and
// `POST /api/signin/verify` checks a token's hash. People are granted roles through the Things contract as party
// `person:<id>`. State is kept in `<dataDir>/people.json`.

import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AppInfo, Things, defineFacet, type JsonValue } from "@earendil-works/a-coder-platform/v1";
import { Http, type HttpRoute, type HttpResponse, SignIns } from "@earendil-works/a-coder-platform/v1/server";

type PersonRecord = { id: string; name: string; kind: "person" | "agent"; disabled: boolean; createdAt: number };
type GroupRecord = { id: string; name: string; createdAt: number };
type MemberRecord = { group: string; person: string };
type InviteRecord = {
	id: string;
	kind: "owner" | "device" | "invite";
	name: string;
	role?: string;
	tokenHash: string;
	createdAt: number;
	expiresAt: number;
	usedAt: number | null;
	maxUses: number;
	uses: number;
	revokedAt: number | null;
	person?: string;
};
type TokenRecord = {
	id: string;
	person?: string;
	name: string;
	kind: "device" | "user";
	tokenHash: string;
	invite?: string;
	createdAt: number;
	lastUsedAt: number | null;
	revokedAt: number | null;
};
type StoreState = {
	people: PersonRecord[];
	groups: GroupRecord[];
	members: MemberRecord[];
	invites: InviteRecord[];
	tokens: TokenRecord[];
};

function hashToken(token: string): string {
	return createHash("sha256").update(token).digest("hex");
}

function sameHash(left: string, right: string): boolean {
	const a = Buffer.from(left, "hex");
	const b = Buffer.from(right, "hex");
	return a.length === b.length && timingSafeEqual(a, b);
}

function emptyState(): StoreState {
	return { people: [], groups: [], members: [], invites: [], tokens: [] };
}

async function readStore(dataDir: string): Promise<StoreState> {
	try {
		const parsed: unknown = JSON.parse(await readFile(join(dataDir, "people.json"), "utf8"));
		if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return emptyState();
		const record = parsed as Record<string, unknown>;
		const list = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);
		return {
			people: list<PersonRecord>(record.people),
			groups: list<GroupRecord>(record.groups),
			members: list<MemberRecord>(record.members),
			invites: list<InviteRecord>(record.invites),
			tokens: list<TokenRecord>(record.tokens),
		};
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyState();
		return emptyState();
	}
}

async function writeStore(dataDir: string, state: StoreState): Promise<void> {
	const path = join(dataDir, "people.json");
	const temp = `${path}.${process.pid}.tmp`;
	await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
	await rename(temp, path);
}

function bodyObject(value: unknown): Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("expected a JSON object");
	return value as Record<string, unknown>;
}

function optionalString(body: Record<string, unknown>, key: string): string | undefined {
	return typeof body[key] === "string" ? (body[key] as string) : undefined;
}

function requiredName(value: unknown, label: string, max = 120): string {
	if (typeof value !== "string") throw new Error(`${label} must be a string`);
	const trimmed = value.trim();
	if (trimmed === "") throw new Error(`${label} must not be empty`);
	if (trimmed.length > max) throw new Error(`${label} is too long`);
	return trimmed;
}

function inviteView(invite: InviteRecord): Record<string, unknown> {
	const { tokenHash: _hash, ...rest } = invite;
	void _hash;
	return { ...rest };
}

function publicInvite(invite: InviteRecord, token: string): Record<string, unknown> {
	return {
		...inviteView(invite),
		token,
		url: `acoder://pair?invite=${encodeURIComponent(invite.id)}&token=${encodeURIComponent(token)}`,
		qrText: `acoder://pair?invite=${encodeURIComponent(invite.id)}&token=${encodeURIComponent(token)}`,
	};
}

function statusError(message: string, status: number): Error {
	return Object.assign(new Error(message), { status });
}

function route(
	handler: (request: Parameters<HttpRoute>[0], ctx: Parameters<HttpRoute>[1]) => Promise<HttpResponse>,
): HttpRoute {
	return async (request, ctx) => {
		try {
			return await handler(request, ctx);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			const explicit =
				typeof (error as { readonly status?: unknown } | null)?.status === "number"
					? (error as { readonly status: number }).status
					: undefined;
			const status = explicit ?? (message === "denied" ? 403 : message === "not found" ? 404 : 400);
			return { kind: "error", status, message };
		}
	};
}

function publicRoute(
	handler: (request: Parameters<HttpRoute>[0], ctx: Parameters<HttpRoute>[1]) => Promise<HttpResponse>,
): { readonly public: true; readonly handler: HttpRoute } {
	return {
		public: true,
		handler: async (request, ctx) => {
			try {
				return await handler(request, ctx);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				const explicit =
					typeof (error as { readonly status?: unknown } | null)?.status === "number"
						? (error as { readonly status: number }).status
						: undefined;
				return { kind: "error", status: explicit ?? 400, message };
			}
		},
	};
}

export default defineFacet((_host, self) => {
	let queue: Promise<unknown> = Promise.resolve();
	const mutate = async <T>(dataDir: string, change: (state: StoreState) => T | Promise<T>): Promise<T> => {
		const run = queue.then(async () => {
			const state = await readStore(dataDir);
			const result = await change(state);
			await writeStore(dataDir, state);
			return result;
		});
		queue = run.then(
			() => undefined,
			() => undefined,
		);
		return await run;
	};
	const dataDirOf = async (ctx: Parameters<HttpRoute>[1]): Promise<string> => (await ctx.get(AppInfo, {})).dataDir.value;

	self.contribute(Http, {
		routes: {
			"GET /api/people": route(async (_request, ctx) => {
				const state = await readStore(await dataDirOf(ctx));
				const people = state.people.map((person) => ({
					...person,
					groups: state.members.filter((member) => member.person === person.id).map((member) => member.group),
				}));
				return { kind: "json", value: { people } as unknown as JsonValue };
			}),
			"POST /api/people": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const name = requiredName(body.name, "name");
				const kind = body.kind === "agent" ? "agent" : "person";
				const dataDir = await dataDirOf(ctx);
				const person = await mutate(dataDir, (state) => {
					const created: PersonRecord = { id: randomUUID(), name, kind, disabled: false, createdAt: Date.now() };
					state.people.push(created);
					return created;
				});
				return { kind: "json", value: { person } };
			}),
			"PATCH /api/people/:id": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const id = request.params.id ?? "";
				const dataDir = await dataDirOf(ctx);
				const person = await mutate(dataDir, (state) => {
					const found = state.people.find((entry) => entry.id === id);
					if (found === undefined) throw statusError("not found", 404);
					if (body.name !== undefined) found.name = requiredName(body.name, "name");
					if (body.disabled !== undefined) {
						if (typeof body.disabled !== "boolean") throw new Error("disabled must be a boolean");
						found.disabled = body.disabled;
					}
					return { ...found };
				});
				return { kind: "json", value: { person } };
			}),
			"DELETE /api/people/:id": route(async (request, ctx) => {
				const id = request.params.id ?? "";
				const dataDir = await dataDirOf(ctx);
				await mutate(dataDir, (state) => {
					if (!state.people.some((entry) => entry.id === id)) throw statusError("not found", 404);
					state.people = state.people.filter((entry) => entry.id !== id);
					state.members = state.members.filter((entry) => entry.person !== id);
					for (const token of state.tokens) {
						if (token.person === id) token.revokedAt = Date.now();
					}
				});
				return { kind: "json", value: { deleted: true } };
			}),
			"GET /api/groups": route(async (_request, ctx) => {
				const state = await readStore(await dataDirOf(ctx));
				const groups = state.groups.map((group) => ({
					...group,
					members: state.members.filter((member) => member.group === group.id).map((member) => member.person),
				}));
				return { kind: "json", value: { groups } as unknown as JsonValue };
			}),
			"POST /api/groups": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const name = requiredName(body.name, "name");
				const dataDir = await dataDirOf(ctx);
				const group = await mutate(dataDir, (state) => {
					const created: GroupRecord = { id: randomUUID(), name, createdAt: Date.now() };
					state.groups.push(created);
					return created;
				});
				return { kind: "json", value: { group } };
			}),
			"PATCH /api/groups/:id": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const id = request.params.id ?? "";
				const dataDir = await dataDirOf(ctx);
				const group = await mutate(dataDir, (state) => {
					const found = state.groups.find((entry) => entry.id === id);
					if (found === undefined) throw statusError("not found", 404);
					if (body.name !== undefined) found.name = requiredName(body.name, "name");
					return { ...found };
				});
				return { kind: "json", value: { group } };
			}),
			"DELETE /api/groups/:id": route(async (request, ctx) => {
				const id = request.params.id ?? "";
				const dataDir = await dataDirOf(ctx);
				await mutate(dataDir, (state) => {
					if (!state.groups.some((entry) => entry.id === id)) throw statusError("not found", 404);
					state.groups = state.groups.filter((entry) => entry.id !== id);
					state.members = state.members.filter((entry) => entry.group !== id);
				});
				return { kind: "json", value: { deleted: true } };
			}),
			"POST /api/groups/:id/members": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const groupId = request.params.id ?? "";
				const personId = typeof body.person === "string" ? body.person : "";
				const dataDir = await dataDirOf(ctx);
				await mutate(dataDir, (state) => {
					if (!state.groups.some((entry) => entry.id === groupId)) throw statusError("not found", 404);
					if (!state.people.some((entry) => entry.id === personId)) throw statusError("not found", 404);
					if (!state.members.some((entry) => entry.group === groupId && entry.person === personId)) {
						state.members.push({ group: groupId, person: personId });
					}
				});
				return { kind: "json", value: { added: true } };
			}),
			"DELETE /api/groups/:id/members/:person": route(async (request, ctx) => {
				const groupId = request.params.id ?? "";
				const personId = request.params.person ?? "";
				const dataDir = await dataDirOf(ctx);
				await mutate(dataDir, (state) => {
					state.members = state.members.filter((entry) => !(entry.group === groupId && entry.person === personId));
				});
				return { kind: "json", value: { removed: true } };
			}),
			"GET /api/invites": route(async (_request, ctx) => {
				const state = await readStore(await dataDirOf(ctx));
				const invites = state.invites.map((invite) => inviteView(invite));
				return { kind: "json", value: { invites } as unknown as JsonValue };
			}),
			"POST /api/invites": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const kind = body.kind === "owner" || body.kind === "device" ? body.kind : "invite";
				const name = typeof body.name === "string" && body.name.trim() !== "" ? body.name.trim().slice(0, 120) : kind;
				const rawExpires = typeof body.expiresInMs === "number" ? body.expiresInMs : 24 * 60 * 60 * 1000;
				if (!Number.isFinite(rawExpires) || rawExpires < 60_000 || rawExpires > 30 * 24 * 60 * 60 * 1000) {
					throw new Error("expiresInMs must be between 1 minute and 30 days");
				}
				const maxUses = typeof body.maxUses === "number" && Number.isInteger(body.maxUses) && body.maxUses >= 1 ? body.maxUses : 1;
				const role = typeof body.role === "string" && body.role.trim() !== "" ? body.role.trim().slice(0, 40) : undefined;
				const token = randomBytes(24).toString("base64url");
				const now = Date.now();
				const invite: InviteRecord = {
					id: randomUUID(),
					kind,
					name,
					...(role === undefined ? {} : { role }),
					tokenHash: hashToken(token),
					createdAt: now,
					expiresAt: now + rawExpires,
					usedAt: null,
					maxUses,
					uses: 0,
					revokedAt: null,
				};
				const dataDir = await dataDirOf(ctx);
				await mutate(dataDir, (state) => {
					state.invites.push(invite);
				});
				return { kind: "json", value: { invite: publicInvite(invite, token) } as unknown as JsonValue };
			}),
			"POST /api/invites/:id/revoke": route(async (request, ctx) => {
				const id = request.params.id ?? "";
				const dataDir = await dataDirOf(ctx);
				const invite = await mutate(dataDir, (state) => {
					const found = state.invites.find((entry) => entry.id === id);
					if (found === undefined) throw statusError("not found", 404);
					found.revokedAt = Date.now();
					return inviteView(found);
				});
				return { kind: "json", value: { invite } as unknown as JsonValue };
			}),
			"GET /api/signin/tokens": route(async (_request, ctx) => {
				const state = await readStore(await dataDirOf(ctx));
				const tokens = state.tokens.map(({ tokenHash: _hash, ...rest }) => {
					void _hash;
					return rest;
				});
				return { kind: "json", value: { tokens } as unknown as JsonValue };
			}),
			"DELETE /api/signin/tokens/:id": route(async (request, ctx) => {
				const id = request.params.id ?? "";
				const dataDir = await dataDirOf(ctx);
				await mutate(dataDir, (state) => {
					const found = state.tokens.find((entry) => entry.id === id);
					if (found === undefined) throw statusError("not found", 404);
					found.revokedAt = Date.now();
				});
				return { kind: "json", value: { revoked: true } };
			}),
			"POST /api/pair": publicRoute(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const inviteId = typeof body.invite === "string" ? body.invite : "";
				const token = typeof body.token === "string" ? body.token : "";
				if (inviteId === "" || token === "") throw new Error("invite and token are required");
				const name = typeof body.name === "string" && body.name.trim() !== "" ? body.name.trim().slice(0, 120) : undefined;
				const dataDir = await dataDirOf(ctx);
				const result = await mutate(dataDir, (state) => {
					const invite = state.invites.find((entry) => entry.id === inviteId);
					if (invite === undefined) throw statusError("not found", 404);
					const now = Date.now();
					if (invite.revokedAt !== null) throw statusError("invite was revoked", 403);
					if (invite.expiresAt <= now) throw statusError("invite has expired", 403);
					if (invite.uses >= invite.maxUses) throw statusError("invite has been used", 403);
					if (!sameHash(invite.tokenHash, hashToken(token))) throw statusError("invalid invite token", 403);
					let personId = invite.person;
					if (invite.kind === "invite" && personId === undefined) {
						const created: PersonRecord = {
							id: randomUUID(),
							name: name ?? invite.name,
							kind: "person",
							disabled: false,
							createdAt: now,
						};
						state.people.push(created);
						personId = created.id;
					}
					const deviceToken = randomBytes(24).toString("base64url");
					const tokenRecord: TokenRecord = {
						id: randomUUID(),
						...(personId === undefined ? {} : { person: personId }),
						name: name ?? invite.name,
						kind: "device",
						tokenHash: hashToken(deviceToken),
						invite: invite.id,
						createdAt: now,
						lastUsedAt: null,
						revokedAt: null,
					};
					state.tokens.push(tokenRecord);
					invite.uses += 1;
					invite.usedAt = now;
					if (personId !== undefined) invite.person = personId;
					const hash = tokenRecord.tokenHash;
					return {
						token: deviceToken,
						tokenId: tokenRecord.id,
						...(personId === undefined
							? {}
							: { person: state.people.find((entry) => entry.id === personId) }),
						tokenHash: hash,
					};
				});
				return { kind: "json", value: result as unknown as JsonValue };
			}),
			"POST /api/signin/verify": publicRoute(async (request, ctx) => {
				const body = bodyObject(await request.json());
				if (typeof body.token !== "string" || body.token === "") throw new Error("token is required");
				const hash = hashToken(body.token);
				const dataDir = await dataDirOf(ctx);
				const result = await mutate(dataDir, (state) => {
					const token = state.tokens.find((entry) => sameHash(entry.tokenHash, hash));
					if (token === undefined || token.revokedAt !== null) return { ok: false as const };
					token.lastUsedAt = Date.now();
					const person = token.person === undefined ? undefined : state.people.find((entry) => entry.id === token.person);
					if (person?.disabled === true) return { ok: false as const };
					return {
						ok: true as const,
						token: { id: token.id, kind: token.kind, name: token.name, ...(token.person === undefined ? {} : { person: token.person }) },
						...(person === undefined ? {} : { person: { id: person.id, name: person.name, kind: person.kind } }),
					};
				});
				if (!result.ok) return { kind: "json", status: 401, value: { ok: false } };
				const signIns = await ctx.get(SignIns, {});
				const issued = await signIns.issue(
					{ principal: { kind: "owner" }, label: `pwa: ${result.token.name}`, kind: "device" },
					ctx,
				);
				return { kind: "json", value: { ...result, sessionToken: issued.token } as unknown as JsonValue };
			}),
			"GET /api/people/:id/roles": route(async (request, ctx) => {
				const id = request.params.id ?? "";
				const workspace = (request.query.get("workspace") ?? "").trim();
				if (workspace === "") throw new Error("workspace query parameter required");
				const dataDir = await dataDirOf(ctx);
				const state = await readStore(dataDir);
				if (!state.people.some((entry) => entry.id === id)) throw statusError("not found", 404);
				const things = await ctx.get(Things, {});
				const rows = await things.roles(workspace, ctx);
				return { kind: "json", value: rows.filter((row) => row.party === `person:${id}`) };
			}),
			"POST /api/people/:id/roles": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const id = request.params.id ?? "";
				const workspace = typeof body.workspace === "string" ? body.workspace : "";
				const role = typeof body.role === "string" ? body.role : "";
				if (workspace === "" || role === "") throw new Error("workspace and role are required");
				const dataDir = await dataDirOf(ctx);
				const state = await readStore(dataDir);
				if (!state.people.some((entry) => entry.id === id)) throw statusError("not found", 404);
				const things = await ctx.get(Things, {});
				await things.setRole(
					{ at: workspace, party: `person:${id}`, role: role as Parameters<typeof things.setRole>[0]["role"] },
					ctx,
				);
				return { kind: "json", value: { ok: true } };
			}),
		},
	});
});
