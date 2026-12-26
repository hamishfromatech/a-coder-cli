import { readFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { platformFetch } from "../src/index.ts";
import { type PlatformHarness, startPlatformHarness } from "./harness.ts";

const harnesses: PlatformHarness[] = [];

afterEach(async () => {
	for (const harness of harnesses.splice(0)) await harness.close();
});

function hostHealth(port: number, host: string): Promise<{ status: number; body: string }> {
	return new Promise((resolve, reject) => {
		const request = httpRequest({ host: "127.0.0.1", port, path: "/health", headers: { host } }, (response) => {
			let body = "";
			response.setEncoding("utf8");
			response.on("data", (chunk: string) => {
				body += chunk;
			});
			response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
		});
		request.on("error", reject);
		request.end();
	});
}

describe("platform security suite", () => {
	it("isolates session workers and keeps vault secrets out of worker files, env and logs", async () => {
		const harness = await startPlatformHarness({ session: { faux: true } });
		harnesses.push(harness);
		await harness.json("/api/secrets/worker-test", "PUT", { value: "worker-secret-value" });

		const first = await harness.json<{ reply: string; sessionFile: string }>("/api/sessions/sec-a/turn", "POST", {
			prompt: "alpha-only",
		});
		const second = await harness.json<{ reply: string; sessionFile: string }>("/api/sessions/sec-b/turn", "POST", {
			prompt: "beta-only",
		});
		expect(first.status).toBe(200);
		expect(second.status).toBe(200);
		expect(first.body.sessionFile).not.toBe(second.body.sessionFile);
		const aTranscript = await harness.json<{ role: string; text: string }[]>("/api/sessions/sec-a/transcript");
		const bTranscript = await harness.json<{ role: string; text: string }[]>("/api/sessions/sec-b/transcript");
		expect(JSON.stringify(aTranscript.body)).toContain("alpha-only");
		expect(JSON.stringify(aTranscript.body)).not.toContain("beta-only");
		expect(JSON.stringify(bTranscript.body)).toContain("beta-only");
		expect(JSON.stringify(bTranscript.body)).not.toContain("alpha-only");

		const aFile = await readFile(first.body.sessionFile, "utf8");
		const bFile = await readFile(second.body.sessionFile, "utf8");
		for (const text of [aFile, bFile, JSON.stringify(process.env)]) {
			expect(text).not.toContain("worker-secret-value");
		}
		const logs = await harness.json<{ lines: string[] }>("/api/observability/logs?lines=200");
		expect(logs.body.lines.join("\n")).not.toContain("worker-secret-value");
	}, 120_000);

	it("applies the same owner-admission denial to every owner route while public routes stay narrow", async () => {
		const harness = await startPlatformHarness();
		harnesses.push(harness);
		const base = harness.platform.info.url;
		const ownerRoutes = [
			"/api/sessions",
			"/api/things/workspaces",
			"/api/widgets",
			"/api/documents",
			"/api/canvases",
			"/api/control/plugins",
			"/api/secrets",
			"/api/backup/list",
			"/api/observability/status",
			"/api/people",
			"/api/invites",
			"/api/signin/tokens",
			"/api/web/facets",
			"/hello/s1",
		];
		for (const path of ownerRoutes) {
			const response = await fetch(new URL(path, base));
			expect(response.status, path).toBe(401);
		}
		expect((await fetch(new URL("/health", base))).status).toBe(200);
		expect((await fetch(new URL("/api/pair", base), { method: "POST", body: "{}" })).status).not.toBe(401);
		expect(
			(
				await fetch(new URL("/api/signin/verify", base), {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ token: "nope" }),
				})
			).status,
		).toBe(401);
	}, 120_000);

	it("serves widget frames with an opaque sandbox CSP and no escape directives", async () => {
		const harness = await startPlatformHarness();
		harnesses.push(harness);
		const created = await harness.json<{ widget: { id: string } }>("/api/widgets", "POST", {
			workspace: harness.workspace,
			name: "Escape test",
			html: "<!doctype html><script>try { top.location = 'https://evil.example' } catch (e) {}</script><form action='https://evil.example'><input></form>",
		});
		const id = created.body.widget.id;
		const frame = await harness.json<{ html: string; csp: string }>(`/api/widgets/${id}/frame`);
		expect(frame.status).toBe(200);
		expect(frame.body.csp).toContain("default-src 'none'");
		expect(frame.body.csp).toContain("script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' https:");
		expect(frame.body.csp).toContain("frame-src 'none'");
		expect(frame.body.csp).toContain("object-src 'none'");
		expect(frame.body.csp).toContain("base-uri 'none'");
		expect(frame.body.csp).toContain("form-action 'none'");
		expect(frame.body.csp).toContain("sandbox allow-scripts allow-modals");
		for (const forbidden of ["allow-same-origin", "allow-top-navigation", "allow-forms", "allow-popups"]) {
			expect(frame.body.csp).not.toContain(forbidden);
		}
		expect(frame.body.html).toContain('http-equiv="Content-Security-Policy"');
		expect(frame.body.html).toContain("acoder.widget");

		const raw = await platformFetch(harness.platform, `/x/widgets/${id}/1`);
		expect(raw.status).toBe(200);
		const header = raw.headers.get("content-security-policy") ?? "";
		expect(header).toContain("default-src 'none'");
		expect(header).toContain("sandbox allow-scripts allow-modals");
		expect(header).not.toContain("allow-same-origin");
	}, 120_000);

	it("enforces device-policy field locks on the admin API", async () => {
		const harness = await startPlatformHarness();
		harnesses.push(harness);
		await harness.json("/api/things/kinds/policy", "POST", {
			kind: "acoder.coding.review-comment",
			locked: { name: "Canonical" },
		});
		const wrong = await harness.json<{ message?: string }>(
			`/api/things/workspaces/${encodeURIComponent(harness.workspace)}/things`,
			"POST",
			{ kind: "acoder.coding.review-comment", name: "Other", data: "{}" },
		);
		expect(wrong.status).toBe(403);
		const right = await harness.json<{ id: string }>(
			`/api/things/workspaces/${encodeURIComponent(harness.workspace)}/things`,
			"POST",
			{ kind: "acoder.coding.review-comment", name: "Canonical", data: "{}" },
		);
		expect(right.status).toBe(200);
		const rename = await harness.json(`/api/things/things/${encodeURIComponent(right.body.id)}`, "PATCH", {
			name: "Renamed",
		});
		expect(rename.status).toBe(403);
	}, 120_000);

	it("rejects unlisted public hosts and scopes invite tokens to one device pairing", async () => {
		const harness = await startPlatformHarness();
		harnesses.push(harness);
		const rejected = await hostHealth(harness.platform.info.port, "evil.example.com");
		expect(rejected.status).toBeGreaterThanOrEqual(400);
		expect(rejected.body).not.toContain('"ok":true');

		const invite = await harness.json<{ invite: { id: string; token: string } }>("/api/invites", "POST", {
			kind: "invite",
			name: "Device",
			maxUses: 1,
		});
		const id = invite.body.invite.id;
		const inviteToken = invite.body.invite.token;
		// An invite token cannot be used as a device token.
		const wrongScope = await harness.publicJson<{ ok: boolean }>("/api/signin/verify", { token: inviteToken });
		expect(wrongScope.status).toBe(401);
		const paired = await harness.publicJson<{ token: string }>("/api/pair", {
			invite: id,
			token: inviteToken,
			name: "Phone",
		});
		expect(paired.status).toBe(200);
		const verified = await harness.publicJson<{ ok: boolean }>("/api/signin/verify", { token: paired.body.token });
		expect(verified.body.ok).toBe(true);
		const secondPair = await harness.publicJson("/api/pair", { invite: id, token: inviteToken });
		expect(secondPair.status).toBe(403);
	}, 120_000);
});
