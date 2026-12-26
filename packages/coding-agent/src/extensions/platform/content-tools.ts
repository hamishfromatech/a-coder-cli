/**
 * Agent tools for the platform content surfaces: HTML widgets, collaborative
 * canvas boards and markdown documents. They call the owner-authenticated
 * loopback API the desktop panels use, so created content appears immediately
 * in the right sidebar.
 */

import { randomUUID } from "node:crypto";
import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import type { ExtensionToolContext, ToolDefinition } from "../../core/extensions/types.ts";
import type { PlatformClient } from "./client.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function jsonResult<TDetails = undefined>(value: unknown, details?: TDetails): AgentToolResult<TDetails> {
	return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }], details: details as TDetails };
}

/** Result metadata the desktop reads to bring the relevant panel forward. */
export type CanvasToolDetails = {
	readonly kind: "canvas";
	readonly canvasId: string;
	readonly canvasName?: string;
};

const editsSchema = Type.Array(
	Type.Object({
		old: Type.String({ description: "Exact text to replace; must occur once in the current content." }),
		new: Type.String({ description: "Replacement text." }),
	}),
);

const widgetSchema = Type.Object({
	action: Type.Union(
		[
			Type.Literal("list"),
			Type.Literal("read"),
			Type.Literal("create"),
			Type.Literal("update"),
			Type.Literal("state"),
			Type.Literal("delete"),
		],
		{ description: "Widget operation." },
	),
	workspace: Type.Optional(Type.String({ description: "Project workspace id; defaults to the active project." })),
	widget: Type.Optional(Type.String({ description: "Widget id (returned by create/list)." })),
	name: Type.Optional(Type.String({ description: "create/update: display name." })),
	html: Type.Optional(Type.String({ description: "create/update: complete self-contained HTML document." })),
	edits: Type.Optional(editsSchema),
	version: Type.Optional(Type.Number({ description: "read: version number (default newest)." })),
	ops: Type.Optional(
		Type.Array(Type.Unknown(), {
			description: 'state: chord-style ops, e.g. [["s", ["count"], 3]] or [["d", ["old"]]].',
		}),
	),
	state: Type.Optional(
		Type.Record(Type.String(), Type.Unknown(), {
			description: "state: replace the widget's persisted state object (when ops is omitted).",
		}),
	),
});

const canvasElementSchema = Type.Object({
	id: Type.Optional(
		Type.String({
			description: "Stable element id. Required for updates; generated automatically when adding.",
		}),
	),
	type: Type.Optional(
		Type.Union(
			[
				Type.Literal("note"),
				Type.Literal("card"),
				Type.Literal("rect"),
				Type.Literal("ellipse"),
				Type.Literal("line"),
				Type.Literal("arrow"),
				Type.Literal("stroke"),
				Type.Literal("text"),
			],
			{
				description:
					"Visual kind: note (sticky), card, rect (wireframe box/button/input), ellipse, line, arrow, stroke (freehand pen) or text (plain label). Default note.",
			},
		),
	),
	x: Type.Optional(Type.Number({ description: "World x (pixels) of the element's top-left." })),
	y: Type.Optional(Type.Number({ description: "World y (pixels) of the element's top-left." })),
	width: Type.Optional(Type.Number()),
	height: Type.Optional(Type.Number()),
	text: Type.Optional(Type.String({ description: "Text shown inside the element." })),
	color: Type.Optional(
		Type.String({
			description:
				"CSS hex color for the outline/stroke, or text color for text elements. For notes/cards without `fill`, this is their background.",
		}),
	),
	fill: Type.Optional(
		Type.String({ description: 'CSS hex fill for rect/ellipse wireframe shapes, or "none" for outline-only.' }),
	),
	fillOpacity: Type.Optional(
		Type.Number({ description: "Fill opacity 0–1 for shapes (e.g. 0.16 for a light block)." }),
	),
	textColor: Type.Optional(
		Type.String({ description: "CSS hex text color for labels inside shapes or text elements." }),
	),
	fontSize: Type.Optional(
		Type.Number({ description: "Font size for text elements/labels (default 14; titles 22–28)." }),
	),
	radius: Type.Optional(
		Type.Number({ description: "Corner radius for rect/note/card elements; set to height/2 for pill buttons." }),
	),
	dashed: Type.Optional(
		Type.Boolean({ description: "Draw the outline dashed (image placeholders, frames, guides)." }),
	),
	opacity: Type.Optional(Type.Number({ description: "Element opacity 0–1." })),
	points: Type.Optional(
		Type.Array(Type.Object({ x: Type.Number(), y: Type.Number() }), {
			description:
				"Relative points for pen strokes (freehand, smoothed when rendered) or two-point line/arrow elements; x,y is the element's top-left origin. Build strokes from 8–30 sampled points.",
		}),
	),
	strokeWidth: Type.Optional(
		Type.Number({ description: "Stroke width for pen strokes, lines, arrows and shape outlines (default 3)." }),
	),
});

const canvasSchema = Type.Object({
	action: Type.Union(
		[
			Type.Literal("list"),
			Type.Literal("read"),
			Type.Literal("create"),
			Type.Literal("update"),
			Type.Literal("add"),
			Type.Literal("remove"),
			Type.Literal("presence"),
			Type.Literal("delete"),
		],
		{ description: "Canvas operation." },
	),
	workspace: Type.Optional(Type.String({ description: "Project workspace id; defaults to the active project." })),
	canvas: Type.Optional(Type.String({ description: "Canvas id (returned by create/list)." })),
	name: Type.Optional(Type.String({ description: "create/update: canvas name." })),
	state: Type.Optional(
		Type.Record(Type.String(), Type.Unknown(), {
			description: "create: complete initial canvas state; usually { elements: [...] }.",
		}),
	),
	element: Type.Optional(canvasElementSchema),
	elements: Type.Optional(Type.Array(canvasElementSchema, { description: "Elements to add or update." })),
	elementIds: Type.Optional(Type.Array(Type.String(), { description: "remove: element ids to delete." })),
	ops: Type.Optional(Type.Array(Type.Unknown(), { description: "update: raw canvas state ops." })),
	cursor: Type.Optional(
		Type.Object({ x: Type.Number(), y: Type.Number() }, { description: "presence: agent cursor position." }),
	),
	selection: Type.Optional(Type.Unknown({ description: "presence: selected element ids or other selection." })),
	leave: Type.Optional(Type.Boolean({ description: "presence: remove the agent from the board's presence." })),
});

const documentSchema = Type.Object({
	action: Type.Union(
		[
			Type.Literal("list"),
			Type.Literal("read"),
			Type.Literal("create"),
			Type.Literal("update"),
			Type.Literal("comment"),
			Type.Literal("delete"),
		],
		{ description: "Markdown document operation." },
	),
	workspace: Type.Optional(Type.String({ description: "Project workspace id; defaults to the active project." })),
	document: Type.Optional(Type.String({ description: "Document id (returned by create/list)." })),
	name: Type.Optional(Type.String({ description: "create/update: display name." })),
	text: Type.Optional(Type.String({ description: "create/update: full markdown text." })),
	edits: Type.Optional(editsSchema),
	baseRevision: Type.Optional(Type.Number({ description: "update: optional optimistic revision check." })),
	body: Type.Optional(Type.String({ description: "comment: markdown comment body." })),
	anchor: Type.Optional(Type.String({ description: "comment: quoted anchor text." })),
	author: Type.Optional(Type.String({ description: "comment: author name (default A-Coder)." })),
});

type CanvasElementInput = {
	readonly id?: string;
	readonly type?: "note" | "card" | "rect" | "ellipse" | "line" | "arrow" | "stroke" | "text";
	readonly x?: number;
	readonly y?: number;
	readonly width?: number;
	readonly height?: number;
	readonly text?: string;
	readonly color?: string;
	readonly fill?: string;
	readonly fillOpacity?: number;
	readonly textColor?: string;
	readonly fontSize?: number;
	readonly radius?: number;
	readonly dashed?: boolean;
	readonly opacity?: number;
	readonly points?: readonly { readonly x: number; readonly y: number }[];
	readonly strokeWidth?: number;
};

type CanvasDetail = {
	readonly canvas?: { readonly id?: string; readonly name?: string; readonly workspace?: string };
	readonly revision?: number;
	readonly state?: unknown;
};

function canvasElementsOf(state: unknown): unknown[] {
	if (!isRecord(state) || !Array.isArray(state.elements)) return [];
	return state.elements;
}

function elementRecord(element: CanvasElementInput): Record<string, unknown> {
	const record: Record<string, unknown> = {};
	if (element.id !== undefined) record.id = element.id;
	if (element.type !== undefined) record.type = element.type;
	if (element.x !== undefined) record.x = element.x;
	if (element.y !== undefined) record.y = element.y;
	if (element.width !== undefined) record.width = element.width;
	if (element.height !== undefined) record.height = element.height;
	if (element.text !== undefined) record.text = element.text;
	if (element.color !== undefined) record.color = element.color;
	if (element.fill !== undefined) record.fill = element.fill;
	if (element.fillOpacity !== undefined) record.fillOpacity = element.fillOpacity;
	if (element.textColor !== undefined) record.textColor = element.textColor;
	if (element.fontSize !== undefined) record.fontSize = element.fontSize;
	if (element.radius !== undefined) record.radius = element.radius;
	if (element.dashed !== undefined) record.dashed = element.dashed;
	if (element.opacity !== undefined) record.opacity = element.opacity;
	if (element.points !== undefined) record.points = element.points.map((point) => ({ x: point.x, y: point.y }));
	if (element.strokeWidth !== undefined) record.strokeWidth = element.strokeWidth;
	return record;
}

function widgetTool(client: PlatformClient): ToolDefinition<typeof widgetSchema, undefined> {
	return {
		name: "widget",
		label: "Widget",
		description:
			"Create, inspect and update persistent HTML widgets shown in the right sidebar Widgets panel. Actions: list; read (HTML + version); create (name + complete HTML); update (replace html, exact edits, or rename); state (read or change the widget's persisted JSON state with chord-style ops); delete. Widgets run in a sandboxed iframe; use pi.state/api in widget HTML for persisted state and pi.send(...) to message the conversation.",
		promptSnippet: "widget: create/read/update/state HTML widgets in the right sidebar Widgets panel",
		promptGuidelines: [
			"Use the `widget` tool to build or update a Widgets-panel widget; do not edit desktop widget files.",
			"Give widgets clear names; when updating, prefer exact `edits` over rewriting the whole HTML unless the change is large.",
		],
		parameters: widgetSchema,
		async execute(_toolCallId, params, signal, _onUpdate, ctx: ExtensionToolContext) {
			const workspace = async (create = true): Promise<string | undefined> =>
				await client.resolveWorkspace(ctx.cwd, params.workspace, create);
			switch (params.action) {
				case "list": {
					const ws = await workspace(false);
					const suffix = ws === undefined ? "" : `?workspace=${encodeURIComponent(ws)}`;
					return jsonResult(await client.request("GET", `/api/widgets${suffix}`, undefined, signal));
				}
				case "read": {
					if (!params.widget) throw new Error("widget read requires `widget` (the id).");
					const suffix =
						params.version === undefined ? "" : `?version=${encodeURIComponent(String(params.version))}`;
					return jsonResult(
						await client.request(
							"GET",
							`/api/widgets/${encodeURIComponent(params.widget)}${suffix}`,
							undefined,
							signal,
						),
					);
				}
				case "create": {
					if (!params.name || params.name.trim() === "") throw new Error("widget create requires `name`.");
					if (!params.html || params.html.trim() === "") throw new Error("widget create requires `html`.");
					const ws = await workspace(true);
					const created = await client.request(
						"POST",
						"/api/widgets",
						{ workspace: ws, name: params.name.trim(), html: params.html },
						signal,
					);
					return jsonResult({ ...(isRecord(created) ? created : { result: created }), panel: "Widgets" });
				}
				case "update": {
					if (!params.widget) throw new Error("widget update requires `widget` (the id).");
					const body: Record<string, unknown> = {};
					if (params.name !== undefined) body.name = params.name;
					if (params.html !== undefined) body.html = params.html;
					if (params.edits !== undefined) body.edits = params.edits;
					if (Object.keys(body).length === 0) {
						throw new Error("widget update needs one of `html`, `edits` or `name`.");
					}
					return jsonResult(
						await client.request("PUT", `/api/widgets/${encodeURIComponent(params.widget)}`, body, signal),
					);
				}
				case "state": {
					if (!params.widget) throw new Error("widget state requires `widget` (the id).");
					const path = `/api/widgets/${encodeURIComponent(params.widget)}/state`;
					if (params.ops !== undefined || params.state !== undefined) {
						const ops = params.ops ?? [["s", [], params.state]];
						return jsonResult(await client.request("POST", path, { ops }, signal));
					}
					return jsonResult(await client.request("GET", path, undefined, signal));
				}
				case "delete": {
					if (!params.widget) throw new Error("widget delete requires `widget` (the id).");
					return jsonResult(
						await client.request(
							"DELETE",
							`/api/widgets/${encodeURIComponent(params.widget)}`,
							undefined,
							signal,
						),
					);
				}
			}
		},
	};
}

function canvasTool(client: PlatformClient): ToolDefinition<typeof canvasSchema, CanvasToolDetails | undefined> {
	const agentClientId = `agent-${process.pid}-${randomUUID().slice(0, 8)}`;

	const touchPresence = async (canvasId: string, state: unknown, elementIds: readonly string[]): Promise<void> => {
		let cursor: { x: number; y: number } | undefined;
		for (const element of canvasElementsOf(state)) {
			if (!isRecord(element) || typeof element.id !== "string" || !elementIds.includes(element.id)) continue;
			const x = typeof element.x === "number" ? element.x : 0;
			const y = typeof element.y === "number" ? element.y : 0;
			const width = typeof element.width === "number" && element.width > 0 ? element.width : 170;
			const height = typeof element.height === "number" && element.height > 0 ? element.height : 96;
			cursor = { x: Math.round(x + width / 2), y: Math.round(y + height / 2) };
			break;
		}
		await client
			.request("POST", `/api/canvases/${encodeURIComponent(canvasId)}/presence`, {
				client: agentClientId,
				name: "A-Coder",
				...(cursor === undefined ? {} : { cursor }),
				selection: elementIds,
			})
			.catch(() => undefined);
	};

	return {
		name: "canvas",
		label: "Canvas",
		description:
			"Create, read and collaboratively sketch on canvas boards in the right sidebar Canvas panel, like a shared whiteboard/paint app. Actions: list; read (state + revision); create (name + optional elements/state); add (append notes, cards, wireframe rects, ellipses, lines, arrows, text labels or freehand strokes in one batch, ids generated); update (upsert existing elements by id — move, resize, restyle or edit text; unrelated elements and concurrent user edits are preserved); remove (delete element ids); presence (show an A-Coder cursor/selection and see who and what the user is selecting, or leave); delete. Element types: note, card, rect (boxes, buttons, inputs, image placeholders), ellipse, line, arrow, stroke (freehand ink with relative points), text (plain labels). Use color/fill/fillOpacity/textColor/fontSize/radius/dashed/strokeWidth for quick low-fidelity UI wireframes. Use add/update/remove while the user draws: saves are element-level, the board picks up remote revisions live, and no full-state overwrite is needed.",
		promptSnippet: "canvas: collaboratively sketch UI/layout wireframes and drawings with A-Coder and the user",
		promptGuidelines: [
			"Use the `canvas` tool when the user wants to sketch, draw, or think visually about a layout or UI before building it.",
			"For layout/UI exploration, keep it rough and cheap: a handful of rects, text labels, arrows and notes placed to scale; update/move existing ids as the idea evolves instead of redrawing everything.",
			"Read the canvas first when joining an in-progress sketch, then add around the user's existing elements; never wipe or overwrite their strokes/notes. Batch related elements in one `add` call.",
			"Use colors sparingly to mark regions (e.g. blue=shell, emerald=primary action, amber=notes) and dashed rects for placeholders; ask the user what to refine rather than detailing the whole design unprompted.",
		],
		parameters: canvasSchema,
		async execute(_toolCallId, params, signal, _onUpdate, ctx: ExtensionToolContext) {
			const workspace = async (create = true): Promise<string | undefined> =>
				await client.resolveWorkspace(ctx.cwd, params.workspace, create);
			switch (params.action) {
				case "list": {
					const ws = await workspace(false);
					const suffix = ws === undefined ? "" : `?workspace=${encodeURIComponent(ws)}`;
					return jsonResult(await client.request("GET", `/api/canvases${suffix}`, undefined, signal));
				}
				case "read": {
					if (!params.canvas) throw new Error("canvas read requires `canvas` (the id).");
					return jsonResult(
						await client.request("GET", `/api/canvases/${encodeURIComponent(params.canvas)}`, undefined, signal),
					);
				}
				case "create": {
					if (!params.name || params.name.trim() === "") throw new Error("canvas create requires `name`.");
					const ws = await workspace(true);
					const state =
						params.state ??
						({ elements: (params.elements ?? []).map((element) => elementRecord(element)) } as Record<
							string,
							unknown
						>);
					const created = await client.request<CanvasDetail & Record<string, unknown>>(
						"POST",
						"/api/canvases",
						{ workspace: ws, name: params.name.trim(), state },
						signal,
					);
					const canvasId = typeof created.canvas?.id === "string" ? created.canvas.id : "";
					const canvasName = typeof created.canvas?.name === "string" ? created.canvas.name : params.name.trim();
					const details: CanvasToolDetails | undefined =
						canvasId === "" ? undefined : { kind: "canvas", canvasId, canvasName };
					return jsonResult({ ...created, panel: "Canvas" }, details);
				}
				case "add":
				case "update": {
					if (!params.canvas) throw new Error(`canvas ${params.action} requires \`canvas\` (the id).`);
					const inputs = params.elements ?? (params.element === undefined ? [] : [params.element]);
					const body: Record<string, unknown> = {};
					if (params.name !== undefined) body.name = params.name;
					if (params.ops !== undefined) body.ops = params.ops;
					const upsert: Record<string, unknown>[] = [];
					const addedIds: string[] = [];
					if (inputs.length > 0) {
						let existingCount = 0;
						if (params.action === "add") {
							const current = await client.request<CanvasDetail>(
								"GET",
								`/api/canvases/${encodeURIComponent(params.canvas)}`,
								undefined,
								signal,
							);
							existingCount = canvasElementsOf(current.state).length;
						}
						inputs.forEach((input, index) => {
							const record = elementRecord(input);
							if (params.action === "add") {
								if (typeof record.id !== "string" || record.id.trim() === "") {
									record.id = `el-${Date.now().toString(36)}-${randomUUID().slice(0, 5)}`;
								}
								const slot = existingCount + index;
								record.x ??= 40 + (slot % 5) * 36;
								record.y ??= 40 + (slot % 5) * 28;
							} else if (typeof record.id !== "string" || record.id.trim() === "") {
								throw new Error("canvas update requires an `id` on every element; use `add` for new elements.");
							}
							addedIds.push(String(record.id));
							upsert.push(record);
						});
						body.elementOps = {
							...(upsert.length > 0 ? { upsert } : {}),
						};
					}
					if (Object.keys(body).length === 0) {
						throw new Error(`canvas ${params.action} needs an element, elements, ops or name.`);
					}
					const saved = await client.request<CanvasDetail>(
						"PUT",
						`/api/canvases/${encodeURIComponent(params.canvas)}`,
						body,
						signal,
					);
					if (addedIds.length > 0) await touchPresence(params.canvas, saved.state, addedIds);
					const canvasName = typeof saved.canvas?.name === "string" ? saved.canvas.name : undefined;
					return jsonResult(saved, {
						kind: "canvas",
						canvasId: params.canvas,
						...(canvasName === undefined ? {} : { canvasName }),
					} satisfies CanvasToolDetails);
				}
				case "remove": {
					if (!params.canvas) throw new Error("canvas remove requires `canvas` (the id).");
					const ids = params.elementIds ?? (params.element?.id === undefined ? [] : [params.element.id]);
					if (ids.length === 0) throw new Error("canvas remove requires `elementIds` or an element with an id.");
					const saved = await client.request<CanvasDetail>(
						"PUT",
						`/api/canvases/${encodeURIComponent(params.canvas)}`,
						{ elementOps: { remove: ids } },
						signal,
					);
					const canvasName = typeof saved.canvas?.name === "string" ? saved.canvas.name : undefined;
					return jsonResult(saved, {
						kind: "canvas",
						canvasId: params.canvas,
						...(canvasName === undefined ? {} : { canvasName }),
					} satisfies CanvasToolDetails);
				}
				case "presence": {
					if (!params.canvas) throw new Error("canvas presence requires `canvas` (the id).");
					const path = `/api/canvases/${encodeURIComponent(params.canvas)}/presence`;
					if (params.leave === true) {
						return jsonResult(
							await client.request("DELETE", `${path}/${encodeURIComponent(agentClientId)}`, undefined, signal),
						);
					}
					if (params.cursor !== undefined || params.selection !== undefined) {
						return jsonResult(
							await client.request(
								"POST",
								path,
								{
									client: agentClientId,
									name: "A-Coder",
									...(params.cursor === undefined ? {} : { cursor: params.cursor }),
									...(params.selection === undefined ? {} : { selection: params.selection }),
								},
								signal,
							),
						);
					}
					return jsonResult(await client.request("GET", path, undefined, signal));
				}
				case "delete": {
					if (!params.canvas) throw new Error("canvas delete requires `canvas` (the id).");
					return jsonResult(
						await client.request(
							"DELETE",
							`/api/canvases/${encodeURIComponent(params.canvas)}`,
							undefined,
							signal,
						),
					);
				}
			}
		},
	};
}

function documentTool(client: PlatformClient): ToolDefinition<typeof documentSchema, undefined> {
	return {
		name: "document",
		label: "Document",
		description:
			"Create, read and edit collaborative markdown documents in the right sidebar Documents panel. Actions: list; read (text, revision, comments); create (name + markdown text); update (name, full text, or exact edits); comment (attach a comment, optional anchor quote); delete. Use exact `edits` for small changes so concurrent user edits stay intact.",
		promptSnippet: "document: create/read/edit markdown documents in the right sidebar Documents panel",
		promptGuidelines: [
			"Use the `document` tool to create or revise Documents-panel content; prefer exact `edits` over rewriting large text.",
		],
		parameters: documentSchema,
		async execute(_toolCallId, params, signal, _onUpdate, ctx: ExtensionToolContext) {
			const workspace = async (create = true): Promise<string | undefined> =>
				await client.resolveWorkspace(ctx.cwd, params.workspace, create);
			switch (params.action) {
				case "list": {
					const ws = await workspace(false);
					const suffix = ws === undefined ? "" : `?workspace=${encodeURIComponent(ws)}`;
					return jsonResult(await client.request("GET", `/api/documents${suffix}`, undefined, signal));
				}
				case "read": {
					if (!params.document) throw new Error("document read requires `document` (the id).");
					return jsonResult(
						await client.request(
							"GET",
							`/api/documents/${encodeURIComponent(params.document)}`,
							undefined,
							signal,
						),
					);
				}
				case "create": {
					if (!params.name || params.name.trim() === "") throw new Error("document create requires `name`.");
					const ws = await workspace(true);
					return jsonResult(
						await client.request(
							"POST",
							"/api/documents",
							{
								workspace: ws,
								name: params.name.trim(),
								...(params.text === undefined ? {} : { text: params.text }),
							},
							signal,
						),
					);
				}
				case "update": {
					if (!params.document) throw new Error("document update requires `document` (the id).");
					const body: Record<string, unknown> = {};
					if (params.name !== undefined) body.name = params.name;
					if (params.text !== undefined) body.text = params.text;
					if (params.edits !== undefined) body.edits = params.edits;
					if (params.baseRevision !== undefined && params.edits === undefined)
						body.baseRevision = params.baseRevision;
					if (Object.keys(body).length === 0) {
						throw new Error("document update needs one of `text`, `edits` or `name`.");
					}
					return jsonResult(
						await client.request("PUT", `/api/documents/${encodeURIComponent(params.document)}`, body, signal),
					);
				}
				case "comment": {
					if (!params.document) throw new Error("document comment requires `document` (the id).");
					if (!params.body || params.body.trim() === "") throw new Error("document comment requires `body`.");
					return jsonResult(
						await client.request(
							"POST",
							`/api/documents/${encodeURIComponent(params.document)}/comments`,
							{
								body: params.body,
								author: params.author ?? "A-Coder",
								...(params.anchor === undefined ? {} : { anchor: params.anchor }),
							},
							signal,
						),
					);
				}
				case "delete": {
					if (!params.document) throw new Error("document delete requires `document` (the id).");
					return jsonResult(
						await client.request(
							"DELETE",
							`/api/documents/${encodeURIComponent(params.document)}`,
							undefined,
							signal,
						),
					);
				}
			}
		},
	};
}

export function createContentTools(client: PlatformClient): ToolDefinition[] {
	return [widgetTool(client), canvasTool(client), documentTool(client)] as ToolDefinition[];
}
