import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runPlatformCli } from "../src/cli.ts";
import { type PlatformServer, platformFetch, startPlatform } from "../src/index.ts";

const platforms: PlatformServer[] = [];
const dirsToRemove: string[] = [];

afterEach(async () => {
	for (const platform of platforms.splice(0)) await platform.close();
	for (const dir of dirsToRemove.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function start(): Promise<{
	readonly platform: PlatformServer;
	readonly workspace: string;
	readonly dataDir: string;
}> {
	const base = await mkdtemp(join(tmpdir(), "acoder-widgets-test-"));
	dirsToRemove.push(base);
	const dataDir = join(base, "data");
	const platform = await startPlatform({
		dataDir,
		configDir: join(base, "config"),
		port: 0,
		reach: false,
	});
	platforms.push(platform);
	const created = await platformFetch(platform, "/api/things/workspaces", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ kind: "acoder.coding.project", name: "Widgets", private: false }),
	});
	expect(created.status).toBe(200);
	const body = (await created.json()) as { readonly id: string };
	return { platform, workspace: body.id, dataDir };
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

describe("HTML widgets API", () => {
	it("stores widget things with versions, exact edits, frame CSP and deletion", async () => {
		const { platform, workspace } = await start();
		const created = await jsonFetch<{
			widget: { id: string; name: string; currentVersion: number };
			version: number;
		}>(platform, "/api/widgets", "POST", {
			workspace,
			name: "Counter",
			html: '<!doctype html><button id="b">Count</button>',
		});
		expect(created.status).toBe(200);
		expect(created.body.version).toBe(1);
		expect(created.body.widget.name).toBe("Counter");
		const id = created.body.widget.id;

		const listed = await jsonFetch<{ id: string; name: string; currentVersion: number }[]>(
			platform,
			`/api/widgets?workspace=${encodeURIComponent(workspace)}`,
			"GET",
		);
		expect(listed.status).toBe(200);
		expect(listed.body).toEqual([expect.objectContaining({ id, name: "Counter", currentVersion: 1 })]);

		const first = await jsonFetch<{ version: number; html: string; versions: { version: number }[] }>(
			platform,
			`/api/widgets/${id}`,
			"GET",
		);
		expect(first.status).toBe(200);
		expect(first.body.html).toContain("Count");
		expect(first.body.versions.map((version) => version.version)).toEqual([1]);

		const second = await jsonFetch<{ widget: { currentVersion: number }; version: number }>(
			platform,
			`/api/widgets/${id}`,
			"PUT",
			{
				html: '<!doctype html><button id="b">Counter v2</button>',
			},
		);
		expect(second.status).toBe(200);
		expect(second.body.version).toBe(2);
		expect(second.body.widget.currentVersion).toBe(2);

		const edited = await jsonFetch<{ version: number }>(platform, `/api/widgets/${id}`, "PUT", {
			edits: [{ old: "Counter v2", new: "Counter v3" }],
		});
		expect(edited.status).toBe(200);
		expect(edited.body.version).toBe(3);
		const v3 = await jsonFetch<{ html: string; version: number }>(platform, `/api/widgets/${id}/versions/3`, "GET");
		expect(v3.body.html).toContain("Counter v3");
		const v1 = await jsonFetch<{ html: string; version: number }>(platform, `/api/widgets/${id}/versions/1`, "GET");
		expect(v1.body.html).toContain("Count</button>");

		const refused = await jsonFetch<{ error?: string }>(platform, `/api/widgets/${id}`, "PUT", {
			edits: [{ old: "missing", new: "x" }],
		});
		expect(refused.status).toBe(400);
		const versions = await jsonFetch<{ version: number }[]>(platform, `/api/widgets/${id}/versions`, "GET");
		expect(versions.body.map((version) => version.version)).toEqual([1, 2, 3]);

		const frame = await jsonFetch<{ html: string; csp: string; version: number }>(
			platform,
			`/api/widgets/${id}/frame?version=2`,
			"GET",
		);
		expect(frame.status).toBe(200);
		expect(frame.body.version).toBe(2);
		expect(frame.body.html).toContain("Counter v2");
		expect(frame.body.html).toContain("Content-Security-Policy");
		expect(frame.body.html).toContain("acoder.widget");
		expect(frame.body.html).toContain('globalThis, "pi"');
		expect(frame.body.html).toContain("state: stateApi");
		expect(frame.body.csp).toContain("default-src 'none'");
		expect(frame.body.csp).toContain("sandbox allow-scripts allow-modals");

		const raw = await platformFetch(platform, `/x/widgets/${id}/1`);
		expect(raw.status).toBe(200);
		expect(raw.headers.get("content-security-policy")).toContain("default-src 'none'");
		expect(raw.headers.get("content-security-policy")).toContain("sandbox allow-scripts allow-modals");
		expect(raw.headers.get("content-security-policy")).toContain("frame-ancestors 'self'");
		expect(await raw.text()).toContain("acoder.widget");

		const deleted = await jsonFetch<{ deleted: boolean }>(platform, `/api/widgets/${id}`, "DELETE");
		expect(deleted.status).toBe(200);
		expect(deleted.body.deleted).toBe(true);
		expect((await jsonFetch(platform, `/api/widgets/${id}`, "GET")).status).toBe(404);
		expect(
			(await jsonFetch<unknown[]>(platform, `/api/widgets?workspace=${encodeURIComponent(workspace)}`, "GET")).body,
		).toEqual([]);
	}, 120_000);

	it("applies Chord-style state ops, reports newest-version errors and clears them on a new version", async () => {
		const { platform, workspace } = await start();
		const created = await jsonFetch<{ widget: { id: string } }>(platform, "/api/widgets", "POST", {
			workspace,
			name: "Board",
			html: "<!doctype html><p>Board</p>",
		});
		const id = created.body.widget.id;

		const initial = await jsonFetch<{ revision: number; state: Record<string, unknown> }>(
			platform,
			`/api/widgets/${id}/state`,
			"GET",
		);
		expect(initial.body).toEqual({ revision: 0, state: {} });

		const changed = await jsonFetch<{ revision: number; state: Record<string, unknown> }>(
			platform,
			`/api/widgets/${id}/state`,
			"POST",
			{
				ops: [
					["s", ["clicks"], 1],
					["s", ["nested", "done"], true],
				],
			},
		);
		expect(changed.status).toBe(200);
		expect(changed.body).toEqual({ revision: 1, state: { clicks: 1, nested: { done: true } } });

		const deletedOp = await jsonFetch<{ revision: number; state: Record<string, unknown> }>(
			platform,
			`/api/widgets/${id}/state`,
			"POST",
			{
				ops: [
					["d", ["nested", "done"]],
					["s", ["clicks"], 2],
				],
			},
		);
		expect(deletedOp.body).toEqual({ revision: 2, state: { clicks: 2, nested: {} } });

		const badOp = await jsonFetch<{ error?: string }>(platform, `/api/widgets/${id}/state`, "POST", {
			ops: [["d", ["nested", "missing"]]],
		});
		expect(badOp.status).toBe(400);
		const unchanged = await jsonFetch<{ revision: number; state: Record<string, unknown> }>(
			platform,
			`/api/widgets/${id}/state`,
			"GET",
		);
		expect(unchanged.body).toEqual({ revision: 2, state: { clicks: 2, nested: {} } });

		const reported = await jsonFetch<{ version: number; errors: { kind: string; text: string }[] }>(
			platform,
			`/api/widgets/${id}/errors`,
			"POST",
			{ version: 1, kind: "console", text: "boom" },
		);
		expect(reported.body.errors).toEqual([expect.objectContaining({ kind: "console", text: "boom" })]);
		await jsonFetch(platform, `/api/widgets/${id}/errors`, "POST", { version: 1, kind: "console", text: "boom" });
		const deduped = await jsonFetch<{ version: number; errors: { text: string }[] }>(
			platform,
			`/api/widgets/${id}/errors`,
			"GET",
		);
		expect(deduped.body.version).toBe(1);
		expect(deduped.body.errors).toHaveLength(1);

		const updated = await jsonFetch<{ version: number }>(platform, `/api/widgets/${id}`, "PUT", {
			html: "<!doctype html><p>Board v2</p>",
		});
		expect(updated.body.version).toBe(2);
		const cleared = await jsonFetch<{ version: number; errors: unknown[] }>(
			platform,
			`/api/widgets/${id}/errors`,
			"GET",
		);
		expect(cleared.body).toEqual({ version: 0, errors: [] });
	}, 120_000);
	it("manages widgets through the platform CLI", async () => {
		const { workspace, dataDir } = await start();
		const output: string[] = [];
		const write = process.stdout.write.bind(process.stdout);
		process.stdout.write = ((chunk: string | Uint8Array): boolean => {
			output.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
			return true;
		}) as typeof process.stdout.write;
		try {
			expect(
				await runPlatformCli([
					"widgets",
					"create",
					"--data-dir",
					dataDir,
					"--workspace",
					workspace,
					"--name",
					"CliWidget",
					"--html",
					"<!doctype html><p>cli v1</p>",
					"--json",
				]),
			).toBe(0);
			const created = JSON.parse(output.join("")) as { widget: { id: string }; version: number };
			expect(created.version).toBe(1);
			const id = created.widget.id;

			output.length = 0;
			expect(
				await runPlatformCli([
					"widgets",
					"update",
					id,
					"--data-dir",
					dataDir,
					"--edits",
					'[{"old":"cli v1","new":"cli v2"}]',
					"--json",
				]),
			).toBe(0);
			expect((JSON.parse(output.join("")) as { version: number }).version).toBe(2);

			output.length = 0;
			expect(
				await runPlatformCli([
					"widgets",
					"change-state",
					id,
					"--data-dir",
					dataDir,
					"--ops",
					'[["s",["clicks"],3]]',
					"--json",
				]),
			).toBe(0);
			expect(JSON.parse(output.join(""))).toEqual({ revision: 1, state: { clicks: 3 } });

			output.length = 0;
			expect(
				await runPlatformCli(["widgets", "list", "--data-dir", dataDir, "--workspace", workspace, "--json"]),
			).toBe(0);
			expect(JSON.parse(output.join(""))).toEqual([
				expect.objectContaining({ id, name: "CliWidget", currentVersion: 2 }),
			]);

			output.length = 0;
			expect(await runPlatformCli(["widgets", "get", id, "--data-dir", dataDir, "--json"])).toBe(0);
			expect((JSON.parse(output.join("")) as { html: string }).html).toContain("cli v2");

			output.length = 0;
			expect(await runPlatformCli(["widgets", "delete", id, "--data-dir", dataDir, "--json"])).toBe(0);
			expect(JSON.parse(output.join(""))).toEqual({ deleted: true });
		} finally {
			process.stdout.write = write;
		}
	}, 120_000);
});
