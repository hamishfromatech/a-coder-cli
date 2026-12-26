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

async function start(): Promise<{ readonly platform: PlatformServer; readonly workspace: string }> {
	const base = await mkdtemp(join(tmpdir(), "acoder-documents-test-"));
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
		body: JSON.stringify({ kind: "acoder.coding.project", name: "Docs", private: false }),
	});
	expect(created.status).toBe(200);
	const body = (await created.json()) as { readonly id: string };
	return { platform, workspace: body.id };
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

describe("collaborative markdown documents", () => {
	it("stores documents with revisions, exact edits, conflict detection, comments and presence", async () => {
		const { platform, workspace } = await start();
		const created = await jsonFetch<{
			document: { id: string; name: string; revision: number };
			revision: number;
			text: string;
		}>(platform, "/api/documents", "POST", { workspace, name: "Design notes", text: "# Notes\n\nFirst draft." });
		expect(created.status).toBe(200);
		expect(created.body.revision).toBe(1);
		const id = created.body.document.id;

		const listed = await jsonFetch<{ id: string; name: string; revision: number }[]>(
			platform,
			`/api/documents?workspace=${encodeURIComponent(workspace)}`,
			"GET",
		);
		expect(listed.body).toEqual([expect.objectContaining({ id, name: "Design notes", revision: 1 })]);

		const updated = await jsonFetch<{ revision: number; text: string }>(platform, `/api/documents/${id}`, "PUT", {
			baseRevision: 1,
			edits: [{ old: "First draft.", new: "Second draft." }],
		});
		expect(updated.status).toBe(200);
		expect(updated.body).toMatchObject({ revision: 2, text: "# Notes\n\nSecond draft." });

		const conflict = await jsonFetch<{ message?: string }>(platform, `/api/documents/${id}`, "PUT", {
			baseRevision: 1,
			text: "stale",
		});
		expect(conflict.status).toBe(409);
		expect(JSON.stringify(conflict.body)).toContain("conflict");

		const renamed = await jsonFetch<{ document: { name: string }; revision: number; text: string }>(
			platform,
			`/api/documents/${id}`,
			"PUT",
			{ baseRevision: 2, name: "Design notes v2", text: "# Notes\n\nThird draft." },
		);
		expect(renamed.body.document.name).toBe("Design notes v2");
		expect(renamed.body.revision).toBe(3);
		expect(renamed.body.text).toContain("Third draft.");

		const comment = await jsonFetch<{ comment: { id: string; body: string; resolved: boolean } }>(
			platform,
			`/api/documents/${id}/comments`,
			"POST",
			{ body: "Tighten this paragraph.", anchor: "Third draft." },
		);
		expect(comment.status).toBe(200);
		expect(comment.body.comment).toMatchObject({ body: "Tighten this paragraph.", resolved: false });
		const commentId = comment.body.comment.id;
		const comments = await jsonFetch<{ id: string; body: string }[]>(
			platform,
			`/api/documents/${id}/comments`,
			"GET",
		);
		expect(comments.body).toHaveLength(1);
		const resolved = await jsonFetch<{ updated: boolean }>(
			platform,
			`/api/documents/${id}/comments/${commentId}`,
			"PATCH",
			{ resolved: true },
		);
		expect(resolved.body.updated).toBe(true);

		const firstPresence = await jsonFetch<{ people: { client: string; name: string; cursor: unknown }[] }>(
			platform,
			`/api/documents/${id}/presence`,
			"POST",
			{ client: "client-a", name: "Ada", cursor: { line: 3, column: 5 }, selection: [10, 20] },
		);
		expect(firstPresence.body.people).toEqual([
			expect.objectContaining({ client: "client-a", name: "Ada", cursor: { line: 3, column: 5 } }),
		]);
		const secondPresence = await jsonFetch<{ people: { client: string }[] }>(
			platform,
			`/api/documents/${id}/presence`,
			"POST",
			{ client: "client-b", name: "Grace", cursor: { line: 1, column: 0 } },
		);
		expect(secondPresence.body.people.map((person) => person.client)).toEqual(["client-a", "client-b"]);
		const listedPresence = await jsonFetch<{ people: { client: string }[] }>(
			platform,
			`/api/documents/${id}/presence`,
			"GET",
		);
		expect(listedPresence.body.people).toHaveLength(2);
		const left = await jsonFetch<{ people: { client: string }[] }>(
			platform,
			`/api/documents/${id}/presence/client-a`,
			"DELETE",
		);
		expect(left.body.people.map((person) => person.client)).toEqual(["client-b"]);

		const deleted = await jsonFetch<{ deleted: boolean }>(platform, `/api/documents/${id}`, "DELETE");
		expect(deleted.body.deleted).toBe(true);
		expect((await jsonFetch(platform, `/api/documents/${id}`, "GET")).status).toBe(404);
	}, 120_000);
});

describe("canvas boards", () => {
	it("stores canvas state, applies ops, detects revision conflicts and tracks presence", async () => {
		const { platform, workspace } = await start();
		const created = await jsonFetch<{
			canvas: { id: string; name: string };
			revision: number;
			state: { elements: unknown[] };
		}>(platform, "/api/canvases", "POST", {
			workspace,
			name: "Roadmap",
			state: { elements: [{ id: "n1", type: "note", x: 10, y: 20, text: "Start" }] },
		});
		expect(created.status).toBe(200);
		const id = created.body.canvas.id;
		expect(created.body.state.elements).toHaveLength(1);

		const listed = await jsonFetch<{ id: string; name: string }[]>(
			platform,
			`/api/canvases?workspace=${encodeURIComponent(workspace)}`,
			"GET",
		);
		expect(listed.body).toEqual([expect.objectContaining({ id, name: "Roadmap" })]);

		const moved = await jsonFetch<{ revision: number; state: { elements: { x: number }[] } }>(
			platform,
			`/api/canvases/${id}`,
			"PUT",
			{ baseRevision: 1, ops: [["s", ["elements", 0, "x"], 42]] },
		);
		expect(moved.status).toBe(200);
		expect(moved.body.revision).toBe(2);
		expect(moved.body.state.elements[0]?.x).toBe(42);

		const conflict = await jsonFetch<{ message?: string }>(platform, `/api/canvases/${id}`, "PUT", {
			baseRevision: 1,
			state: { elements: [] },
		});
		expect(conflict.status).toBe(409);

		const patched = await jsonFetch<{
			revision: number;
			state: { elements: { id: string; x: number; y: number; text: string }[] };
		}>(platform, `/api/canvases/${id}`, "PUT", {
			elementOps: {
				upsert: [
					{ id: "n1", y: 65 },
					{ id: "n2", type: "card", x: 220, y: 40, text: "Agent note" },
					{
						id: "n3",
						type: "ellipse",
						x: 10,
						y: 20,
						width: 50,
						height: 30,
						color: "#60a5fa",
						fill: "#60a5fa",
						fillOpacity: 0.18,
						text: "Hero",
						textColor: "#e2e8f0",
						fontSize: 18,
						radius: 14,
						dashed: true,
						strokeWidth: 4,
					},
					{
						id: "n4",
						type: "stroke",
						x: 30,
						y: 40,
						width: 20,
						height: 20,
						points: [
							{ x: 0, y: 0 },
							{ x: 20, y: 20 },
						],
						color: "#60a5fa",
						strokeWidth: 3,
					},
				],
			},
		});
		expect(patched.status).toBe(200);
		expect(patched.body.revision).toBe(3);
		expect(patched.body.state.elements).toEqual([
			expect.objectContaining({ id: "n1", x: 42, y: 65, text: "Start" }),
			expect.objectContaining({ id: "n2", type: "card", x: 220, y: 40, text: "Agent note" }),
			expect.objectContaining({
				id: "n3",
				type: "ellipse",
				width: 50,
				height: 30,
				color: "#60a5fa",
				fill: "#60a5fa",
				fillOpacity: 0.18,
				text: "Hero",
				textColor: "#e2e8f0",
				fontSize: 18,
				radius: 14,
				dashed: true,
				strokeWidth: 4,
			}),
			expect.objectContaining({
				id: "n4",
				type: "stroke",
				points: [
					{ x: 0, y: 0 },
					{ x: 20, y: 20 },
				],
				strokeWidth: 3,
			}),
		]);
		const removedElement = await jsonFetch<{
			revision: number;
			state: {
				elements: {
					id: string;
					type?: string;
					width?: number;
					height?: number;
					fontSize?: number;
					textColor?: string;
				}[];
			};
		}>(platform, `/api/canvases/${id}`, "PUT", {
			elementOps: {
				upsert: [{ id: "n5", type: "text", x: 5, y: 6, text: "Keep me", fontSize: 22, textColor: "#fbbf24" }],
				remove: ["n2"],
			},
		});
		expect(removedElement.body.revision).toBe(4);
		expect(removedElement.body.state.elements.map((element) => element.id)).toEqual(["n1", "n3", "n4", "n5"]);
		expect(removedElement.body.state.elements.find((element) => element.id === "n5")).toMatchObject({
			type: "text",
			width: 180,
			height: 40,
			fontSize: 22,
			textColor: "#fbbf24",
		});

		const replaced = await jsonFetch<{ revision: number; state: { elements: unknown[] }; canvas: { name: string } }>(
			platform,
			`/api/canvases/${id}`,
			"PUT",
			{ baseRevision: 4, name: "Roadmap v2", state: { elements: [], viewport: { x: 5, y: 6, zoom: 1 } } },
		);
		expect(replaced.body.revision).toBe(5);
		expect(replaced.body.canvas.name).toBe("Roadmap v2");
		expect(replaced.body.state).toEqual({ elements: [], viewport: { x: 5, y: 6, zoom: 1 } });

		const presence = await jsonFetch<{ people: { client: string; selection: unknown }[] }>(
			platform,
			`/api/canvases/${id}/presence`,
			"POST",
			{ client: "canvas-a", name: "Ada", cursor: { x: 100, y: 80 }, selection: ["n1"] },
		);
		expect(presence.body.people).toEqual([
			expect.objectContaining({ client: "canvas-a", cursor: { x: 100, y: 80 }, selection: ["n1"] }),
		]);

		const deleted = await jsonFetch<{ deleted: boolean }>(platform, `/api/canvases/${id}`, "DELETE");
		expect(deleted.body.deleted).toBe(true);
		expect((await jsonFetch(platform, `/api/canvases/${id}`, "GET")).status).toBe(404);
	}, 120_000);
});
