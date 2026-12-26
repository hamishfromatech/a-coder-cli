import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type PlatformServer, platformFetch, startPlatform } from "../src/index.ts";

const platforms: PlatformServer[] = [];
const dirsToRemove: string[] = [];

afterEach(async () => {
	for (const platform of platforms.splice(0)) await platform.close();
	for (const dir of dirsToRemove.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function start(): Promise<PlatformServer> {
	const base = await mkdtemp(join(tmpdir(), "acoder-signin-test-"));
	dirsToRemove.push(base);
	const platform = await startPlatform({
		dataDir: join(base, "data"),
		configDir: join(base, "config"),
		port: 0,
		reach: false,
	});
	platforms.push(platform);
	return platform;
}

async function jsonFetch<T>(
	platform: PlatformServer,
	path: string,
	method: string,
	body?: unknown,
): Promise<{ status: number; body: T }> {
	const response = await platformFetch(platform, path, {
		method,
		...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
	});
	const text = await response.text();
	let parsed: unknown = null;
	if (text !== "") {
		try {
			parsed = JSON.parse(text);
		} catch {
			parsed = text;
		}
	}
	return { status: response.status, body: parsed as T };
}

async function publicFetch<T>(
	platform: PlatformServer,
	path: string,
	body: unknown,
): Promise<{ status: number; body: T }> {
	const response = await fetch(new URL(path, platform.info.url), {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
	const text = await response.text();
	let parsed: unknown = text;
	try {
		parsed = JSON.parse(text);
	} catch {
		// plain text error answer
	}
	return { status: response.status, body: parsed as T };
}

describe("sign-in people and invites", () => {
	it("manages people, groups and role grants", async () => {
		const platform = await start();
		expect((await jsonFetch<{ people: unknown[] }>(platform, "/api/people", "GET")).body.people).toEqual([]);

		const alice = await jsonFetch<{ person: { id: string; name: string } }>(platform, "/api/people", "POST", {
			name: "Alice",
		});
		expect(alice.status).toBe(200);
		const personId = alice.body.person.id;
		const renamed = await jsonFetch<{ person: { name: string } }>(platform, `/api/people/${personId}`, "PATCH", {
			name: "Alice A.",
		});
		expect(renamed.body.person.name).toBe("Alice A.");

		const group = await jsonFetch<{ group: { id: string; name: string } }>(platform, "/api/groups", "POST", {
			name: "Reviewers",
		});
		const groupId = group.body.group.id;
		expect((await jsonFetch(platform, `/api/groups/${groupId}/members`, "POST", { person: personId })).status).toBe(
			200,
		);
		const groups = await jsonFetch<{ groups: { id: string; members: string[] }[] }>(platform, "/api/groups", "GET");
		expect(groups.body.groups).toEqual([
			expect.objectContaining({ id: groupId, name: "Reviewers", members: [personId] }),
		]);
		const people = await jsonFetch<{ people: { id: string; groups: string[] }[] }>(platform, "/api/people", "GET");
		expect(people.body.people[0]?.groups).toEqual([groupId]);

		const workspace = await jsonFetch<{ id: string }>(platform, "/api/things/workspaces", "POST", {
			kind: "acoder.coding.project",
			name: "Shared",
			private: false,
		});
		const workspaceId = workspace.body.id;
		expect(
			(
				await jsonFetch(platform, `/api/people/${personId}/roles`, "POST", {
					workspace: workspaceId,
					role: "viewer",
				})
			).status,
		).toBe(200);
		const roles = await jsonFetch<{ party: string; role: string }[]>(
			platform,
			`/api/people/${personId}/roles?workspace=${encodeURIComponent(workspaceId)}`,
			"GET",
		);
		expect(roles.body).toEqual([expect.objectContaining({ party: `person:${personId}`, role: "viewer" })]);

		expect((await jsonFetch(platform, `/api/groups/${groupId}/members/${personId}`, "DELETE")).status).toBe(200);
		expect((await jsonFetch(platform, `/api/people/${personId}`, "DELETE")).status).toBe(200);
		expect((await jsonFetch<{ people: unknown[] }>(platform, "/api/people", "GET")).body.people).toEqual([]);
	}, 120_000);

	it("creates hashed invite links, pairs devices without cookies and verifies/revokes tokens", async () => {
		const platform = await start();
		const created = await jsonFetch<{
			invite: { id: string; token: string; url: string; qrText: string; kind: string };
		}>(platform, "/api/invites", "POST", { kind: "invite", name: "Guest", maxUses: 1 });
		expect(created.status).toBe(200);
		const invite = created.body.invite;
		expect(invite.url).toBe(
			`acoder://pair?invite=${encodeURIComponent(invite.id)}&token=${encodeURIComponent(invite.token)}`,
		);
		expect(invite.qrText).toBe(invite.url);

		const listed = await jsonFetch<{ invites: Record<string, unknown>[] }>(platform, "/api/invites", "GET");
		expect(JSON.stringify(listed.body)).not.toContain("tokenHash");
		expect(JSON.stringify(listed.body)).not.toContain(invite.token);
		expect(listed.body.invites[0]).toMatchObject({ id: invite.id, name: "Guest", kind: "invite", uses: 0 });

		// Claiming the invite needs no owner sign-in (the invite token is the credential).
		const paired = await publicFetch<{ token: string; tokenId: string; person: { id: string; name: string } }>(
			platform,
			"/api/pair",
			{ invite: invite.id, token: invite.token, name: "Bob" },
		);
		expect(paired.status).toBe(200);
		expect(paired.body.person.name).toBe("Bob");
		expect(paired.body.token).not.toBe(invite.token);

		const reused = await publicFetch<{ error?: unknown }>(platform, "/api/pair", {
			invite: invite.id,
			token: invite.token,
			name: "Eve",
		});
		expect(reused.status).toBe(403);

		const tokens = await jsonFetch<{ tokens: { id: string; tokenHash?: string }[] }>(
			platform,
			"/api/signin/tokens",
			"GET",
		);
		expect(JSON.stringify(tokens.body)).not.toContain("tokenHash");
		expect(tokens.body.tokens.some((token) => token.id === paired.body.tokenId)).toBe(true);

		const verified = await publicFetch<{ ok: boolean; person?: { name: string }; sessionToken?: string }>(
			platform,
			"/api/signin/verify",
			{ token: paired.body.token },
		);
		expect(verified.status).toBe(200);
		expect(verified.body).toMatchObject({ ok: true, person: { name: "Bob" } });
		expect(typeof verified.body.sessionToken).toBe("string");
		const authed = await fetch(new URL("/api/sessions", platform.info.url), {
			headers: { authorization: `Bearer ${verified.body.sessionToken ?? ""}` },
		});
		expect(authed.status).toBe(200);
		expect(
			(await publicFetch<{ ok: boolean }>(platform, "/api/signin/verify", { token: "wrong-token" })).status,
		).toBe(401);

		expect((await jsonFetch(platform, `/api/signin/tokens/${paired.body.tokenId}`, "DELETE")).status).toBe(200);
		expect(
			(await publicFetch<{ ok: boolean }>(platform, "/api/signin/verify", { token: paired.body.token })).status,
		).toBe(401);

		const second = await jsonFetch<{ invite: { id: string; token: string } }>(platform, "/api/invites", "POST", {
			kind: "device",
			name: "Laptop",
		});
		await jsonFetch(platform, `/api/invites/${second.body.invite.id}/revoke`, "POST", {});
		const revoked = await publicFetch<{ error?: unknown }>(platform, "/api/pair", {
			invite: second.body.invite.id,
			token: second.body.invite.token,
		});
		expect(revoked.status).toBe(403);
	}, 120_000);
});
