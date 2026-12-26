import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { type PlatformServer, platformFetch, startPlatform } from "../src/index.ts";

const platforms: PlatformServer[] = [];
const dirsToRemove: string[] = [];

afterEach(async () => {
	for (const platform of platforms.splice(0)) await platform.close();
	for (const dir of dirsToRemove.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function start(): Promise<{ readonly platform: PlatformServer; readonly workspace: string }> {
	const base = await mkdtemp(join(tmpdir(), "acoder-control-test-"));
	dirsToRemove.push(base);
	const platform = await startPlatform({
		dataDir: join(base, "data"),
		configDir: join(base, "config"),
		port: 0,
		reach: false,
	});
	platforms.push(platform);
	const created = await platformFetch(platform, "/api/things/workspaces", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ kind: "acoder.coding.project", name: "Control", private: false }),
	});
	expect(created.status).toBe(200);
	const body = (await created.json()) as { readonly id: string };
	return { platform, workspace: body.id };
}

async function jsonFetch<T>(platform: PlatformServer, path: string, method: string, body?: unknown): Promise<T> {
	const response = await platformFetch(platform, path, {
		method,
		...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
	});
	const text = await response.text();
	if (response.status >= 400) throw new Error(`${response.status}: ${text}`);
	return (text === "" ? null : JSON.parse(text)) as T;
}

describe("control plugin", () => {
	it("lists/checks plugins, serves its docs and tool catalogue, and runs widget/canvas/document tools", async () => {
		const { platform, workspace } = await start();

		const plugins = await jsonFetch<{
			ok: boolean;
			plugins: { loaded: string[] };
		}>(platform, "/api/control/plugins", "GET");
		expect(plugins.ok).toBe(true);
		expect(plugins.plugins.loaded).toEqual(expect.arrayContaining(["control", "hello", "widgets", "documents"]));

		const updates = await jsonFetch<{ ok: boolean; updates: unknown[] }>(
			platform,
			"/api/control/plugins/updates",
			"GET",
		);
		expect(updates.ok).toBe(true);
		expect(Array.isArray(updates.updates)).toBe(true);

		const checked = await jsonFetch<{ ok: boolean; facets: string[] }>(
			platform,
			"/api/control/plugins/check",
			"POST",
			{ folder: fileURLToPath(new URL("../plugins/hello", import.meta.url)) },
		);
		expect(checked.ok).toBe(true);
		expect(checked.facets).toEqual(expect.arrayContaining(["server", "worker", "web"]));
		const missing = await jsonFetch<{ ok: boolean; error: string }>(platform, "/api/control/plugins/check", "POST", {
			folder: join(tmpdir(), "definitely-not-a-plugin-folder"),
		});
		expect(missing.ok).toBe(false);

		const reach = await jsonFetch<{ ok: boolean; error?: string }>(platform, "/api/control/reach", "GET");
		expect(reach.ok).toBe(false);
		expect(reach.error).toContain("reach is disabled");
		const docs = await jsonFetch<{ markdown: string }>(platform, "/api/control/docs", "GET");
		expect(docs.markdown).toContain("widget.create");
		expect(docs.markdown).toContain("Approvals");
		const recipes = await jsonFetch<{ markdown: string }>(platform, "/api/control/docs/recipes", "GET");
		expect(recipes.markdown).toContain("plugin rollback");
		const catalogue = await jsonFetch<{ tools: { tool: string }[] }>(platform, "/api/control/tools/list", "GET");
		expect(catalogue.tools.map((entry) => entry.tool)).toEqual(
			expect.arrayContaining(["widget.create", "canvas.create", "document.create"]),
		);

		const widget = await jsonFetch<{ widget: { id: string }; version: number }>(
			platform,
			"/api/control/tools/widget.create",
			"POST",
			{ workspace, name: "Agent widget", html: "<!doctype html><p>agent v1</p>" },
		);
		const widgetId = widget.widget.id;
		const written = await jsonFetch<{ version: number }>(platform, "/api/control/tools/widget.write", "POST", {
			widget: widgetId,
			edits: [{ old: "agent v1", new: "agent v2" }],
		});
		expect(written.version).toBe(2);
		const readWidget = await jsonFetch<{ html: string; version: number }>(
			platform,
			`/api/control/tools/widget.read?widget=${encodeURIComponent(widgetId)}`,
			"GET",
		);
		expect(readWidget.version).toBe(2);
		expect(readWidget.html).toContain("agent v2");
		const widgetState = await jsonFetch<{ revision: number; state: { x: number } }>(
			platform,
			"/api/control/tools/widget.state",
			"POST",
			{ widget: widgetId, ops: [["s", ["x"], 7]] },
		);
		expect(widgetState).toEqual({ revision: 1, state: { x: 7 } });

		const canvas = await jsonFetch<{ canvas: { id: string } }>(platform, "/api/control/tools/canvas.create", "POST", {
			workspace,
			name: "Agent canvas",
		});
		const canvasId = canvas.canvas.id;
		const updatedCanvas = await jsonFetch<{ revision: number; state: { elements: unknown[] } }>(
			platform,
			"/api/control/tools/canvas.update",
			"POST",
			{
				canvas: canvasId,
				ops: [["s", ["elements"], [{ id: "n1", type: "note", x: 1, y: 2, text: "Agent note" }]]],
			},
		);
		expect(updatedCanvas.state.elements).toHaveLength(1);
		const readCanvas = await jsonFetch<{ revision: number; state: { elements: { text: string }[] } }>(
			platform,
			`/api/control/tools/canvas.read?canvas=${encodeURIComponent(canvasId)}`,
			"GET",
		);
		expect(readCanvas.revision).toBe(updatedCanvas.revision);
		expect(readCanvas.state.elements[0]?.text).toBe("Agent note");

		const document = await jsonFetch<{ document: { id: string } }>(
			platform,
			"/api/control/tools/document.create",
			"POST",
			{ workspace, name: "Agent doc", text: "# Hello" },
		);
		const documentId = document.document.id;
		const updatedDocument = await jsonFetch<{ revision: number; text: string }>(
			platform,
			"/api/control/tools/document.update",
			"POST",
			{ document: documentId, edits: [{ old: "# Hello", new: "# Updated" }] },
		);
		expect(updatedDocument.revision).toBe(2);
		const readDocument = await jsonFetch<{ text: string; revision: number }>(
			platform,
			`/api/control/tools/document.read?document=${encodeURIComponent(documentId)}`,
			"GET",
		);
		expect(readDocument.text).toBe("# Updated");
		const comment = await jsonFetch<{ comment: { body: string; anchor: string } }>(
			platform,
			"/api/control/tools/document.comment",
			"POST",
			{ document: documentId, body: "Agent comment", anchor: "Updated" },
		);
		expect(comment.comment).toMatchObject({ body: "Agent comment", anchor: "Updated" });
	}, 120_000);

	it("gates tool switches and plugin operations behind approvals that can be approved or denied", async () => {
		const { platform, workspace } = await start();

		const pendingSwitches = await jsonFetch<{ approvalRequired: boolean; approval: { id: string; type: string } }>(
			platform,
			"/api/control/tool-switches",
			"POST",
			{ workspace, switches: { tasks: false } },
		);
		expect(pendingSwitches.approvalRequired).toBe(true);
		expect(pendingSwitches.approval.type).toBe("tool.switches");
		const actions = await jsonFetch<{ actions: { id: string }[] }>(platform, "/api/control/actions", "GET");
		expect(actions.actions.map((action) => action.id)).toContain(pendingSwitches.approval.id);
		const before = (
			await jsonFetch<{ id: string; toolSwitches?: string }[]>(platform, "/api/things/workspaces", "GET")
		).find((row) => row.id === workspace);
		expect(before?.toolSwitches ?? "{}").toBe("{}");

		const approved = await jsonFetch<{ ok: boolean; result: { toolSwitchesUpdated: boolean } }>(
			platform,
			`/api/control/actions/${pendingSwitches.approval.id}/approve`,
			"POST",
			{},
		);
		expect(approved.ok).toBe(true);
		expect(approved.result.toolSwitchesUpdated).toBe(true);
		const after = (
			await jsonFetch<{ id: string; toolSwitches?: string }[]>(platform, "/api/things/workspaces", "GET")
		).find((row) => row.id === workspace);
		expect(after?.toolSwitches).toContain('"tasks":false');

		const pendingToggle = await jsonFetch<{ approvalRequired: boolean; approval: { id: string } }>(
			platform,
			"/api/control/plugins/toggle",
			"POST",
			{ name: "hello", enabled: false },
		);
		expect(pendingToggle.approvalRequired).toBe(true);
		const toggled = await jsonFetch<{ ok: boolean; result: { ok: boolean } }>(
			platform,
			`/api/control/actions/${pendingToggle.approval.id}/approve`,
			"POST",
			{},
		);
		expect(toggled.ok).toBe(true);
		expect(toggled.result.ok).toBe(true);
		const plugins = await jsonFetch<{ plugins: { loaded: string[] } }>(platform, "/api/control/plugins", "GET");
		expect(plugins.plugins.loaded).not.toContain("hello");

		const deniedRequest = await jsonFetch<{ approvalRequired: boolean; approval: { id: string } }>(
			platform,
			"/api/control/plugins/toggle",
			"POST",
			{ name: "hello", enabled: true },
		);
		const denied = await jsonFetch<{ ok: boolean; approval: { status: string } }>(
			platform,
			`/api/control/actions/${deniedRequest.approval.id}/deny`,
			"POST",
			{},
		);
		expect(denied.approval.status).toBe("denied");
		const stillOff = await jsonFetch<{ plugins: { loaded: string[] } }>(platform, "/api/control/plugins", "GET");
		expect(stillOff.plugins.loaded).not.toContain("hello");

		const direct = await jsonFetch<{ ok: boolean; result: { ok: boolean } }>(
			platform,
			"/api/control/plugins/toggle",
			"POST",
			{ name: "hello", enabled: true, approved: true },
		);
		expect(direct.ok).toBe(true);
		expect(direct.result.ok).toBe(true);
		const backOn = await jsonFetch<{ plugins: { loaded: string[] } }>(platform, "/api/control/plugins", "GET");
		expect(backOn.plugins.loaded).toContain("hello");
	}, 120_000);
});
