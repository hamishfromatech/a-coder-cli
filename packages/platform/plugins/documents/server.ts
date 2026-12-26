// Collaborative markdown documents (`acoder.content.markdown`) and canvas boards (`acoder.content.canvas`): metadata
// is Things rows, text/canvas JSON/comments live in Chord store tables, and open viewers report cursors to a short-lived
// presence map. Routes: /api/documents and /api/canvases (owner authenticated). Comments are ordinary HTTP records; the
// desktop view sends one to the session agent through the active chat pipeline.

import { randomUUID } from "node:crypto";
import {
	Things,
	arr,
	bool,
	defineFacet,
	defineTable,
	int,
	local,
	method,
	obj,
	opt,
	query,
	str,
	type Ctx,
	type JsonValue,
	type ThingRow,
} from "@earendil-works/a-coder-platform/v1";
import { Http, type HttpRoute, type HttpResponse } from "@earendil-works/a-coder-platform/v1/server";

const DOCUMENT_KIND = "acoder.content.markdown";
const CANVAS_KIND = "acoder.content.canvas";
const TEXT_MAX = 1024 * 1024;
const CANVAS_MAX = 1024 * 1024;
const PRESENCE_TTL_MS = 15_000;

const DocumentRows = defineTable("acoder.content.documents", {
	version: 1,
	columns: { id: str(), text: str(), revision: int(), updatedAt: int() },
	key: ["id"],
});

const DocumentComments = defineTable("acoder.content.comments", {
	version: 1,
	columns: {
		id: str(),
		doc: str(),
		author: str(),
		body: str(),
		anchor: str(),
		resolved: bool(),
		createdAt: int(),
	},
	key: ["id"],
});

const CanvasRows = defineTable("acoder.content.canvases", {
	version: 1,
	columns: { id: str(), state: str(), revision: int(), updatedAt: int() },
	key: ["id"],
});

type DocumentRow = { readonly id: string; readonly text: string; readonly revision: number; readonly updatedAt: number };
type CommentRow = {
	readonly id: string;
	readonly doc: string;
	readonly author: string;
	readonly body: string;
	readonly anchor: string;
	readonly resolved: boolean;
	readonly createdAt: number;
};
type CanvasRow = { readonly id: string; readonly state: string; readonly revision: number; readonly updatedAt: number };

const DocumentRowSchema = obj({ id: str(), text: str(), revision: int(), updatedAt: int() });
const CommentSchema = obj({
	id: str(),
	doc: str(),
	author: str(),
	body: str(),
	anchor: str(),
	resolved: bool(),
	createdAt: int(),
});
const CanvasRowSchema = obj({ id: str(), state: str(), revision: int(), updatedAt: int() });

const ContentStore = local("acoder.content.store", {
	version: 1,
	params: {},
	members: {
		getDocument: method(str(), obj({ found: bool(), row: opt(DocumentRowSchema) })),
		putDocument: method(obj({ id: str(), text: str(), revision: int(), updatedAt: int() }), bool()),
		deleteDocumentData: method(str(), bool()),
		comments: method(str(), arr(CommentSchema)),
		addComment: method(
			obj({
				id: str(),
				doc: str(),
				author: str(),
				body: str(),
				anchor: str(),
				createdAt: int(),
			}),
			bool(),
		),
		updateComment: method(obj({ id: str(), body: opt(str()), resolved: opt(bool()) }), bool()),
		deleteComment: method(str(), bool()),
		getCanvas: method(str(), obj({ found: bool(), row: opt(CanvasRowSchema) })),
		putCanvas: method(obj({ id: str(), state: str(), revision: int(), updatedAt: int() }), bool()),
		deleteCanvasData: method(str(), bool()),
	},
});

type PresenceEntry = {
	readonly client: string;
	readonly name: string;
	readonly cursor: JsonValue;
	readonly selection: JsonValue;
	readonly updatedAt: number;
};

function bodyObject(value: unknown): Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("expected a JSON object");
	return value as Record<string, unknown>;
}

function bodyString(body: Record<string, unknown>, key: string): string {
	const value = body[key];
	if (typeof value !== "string") throw new Error(`${key} must be a string`);
	return value;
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
			const status =
				explicit ??
				(message === "denied" ? 403 : message === "not found" ? 404 : message.includes("conflict") ? 409 : 400);
			return { kind: "error", status, message };
		}
	};
}

function parseData(text: string): { readonly currentRevision?: number; readonly updatedAt?: number } {
	try {
		const parsed: unknown = JSON.parse(text);
		if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
		const record = parsed as { readonly currentRevision?: unknown; readonly updatedAt?: unknown };
		return {
			...(typeof record.currentRevision === "number" && Number.isInteger(record.currentRevision) && record.currentRevision >= 0
				? { currentRevision: record.currentRevision }
				: {}),
			...(typeof record.updatedAt === "number" ? { updatedAt: record.updatedAt } : {}),
		};
	} catch {
		return {};
	}
}

function checkText(text: string, label: string, max: number): string {
	if (Buffer.byteLength(text, "utf8") > max) throw new Error(`${label} is too large`);
	return text;
}

function checkName(name: string): string {
	const trimmed = name.trim();
	if (trimmed === "") throw new Error("name must not be empty");
	if (trimmed.length > 200) throw new Error("name is too long");
	return trimmed;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function jsonClone<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

function applyEdits(text: string, rawEdits: unknown, max: number): string {
	if (!Array.isArray(rawEdits) || rawEdits.length < 1 || rawEdits.length > 100) {
		throw new Error("edits must be an array of 1 to 100 replacements");
	}
	let next = text;
	for (const rawEdit of rawEdits) {
		if (rawEdit === null || typeof rawEdit !== "object" || Array.isArray(rawEdit)) {
			throw new Error("each edit must be an object with old and new strings");
		}
		const edit = rawEdit as { readonly old?: unknown; readonly new?: unknown };
		if (typeof edit.old !== "string" || edit.old === "" || typeof edit.new !== "string") {
			throw new Error("each edit must be an object with old and new strings");
		}
		const first = next.indexOf(edit.old);
		if (first < 0) throw new Error("a replacement's text isn't in the document");
		if (next.indexOf(edit.old, first + edit.old.length) >= 0) {
			throw new Error("a replacement's text is in the document more than once");
		}
		next = next.slice(0, first) + edit.new + next.slice(first + edit.old.length);
	}
	return checkText(next, "document", max);
}

function applyCanvasOps(state: Record<string, unknown>, rawOps: readonly unknown[]): Record<string, unknown> {
	let next = jsonClone(state);
	for (const raw of rawOps) {
		let op: string;
		let path: unknown;
		let value: unknown;
		if (Array.isArray(raw)) {
			op = String(raw[0] ?? "");
			path = raw[1];
			value = raw[2];
		} else if (isPlainObject(raw)) {
			op = String(raw.op ?? "");
			path = raw.path;
			value = raw.value;
		} else throw new Error("canvas op must be an array or an object");
		if (!Array.isArray(path) || path.some((key) => typeof key !== "string" && typeof key !== "number")) {
			throw new Error("canvas op path must be an array of strings or numbers");
		}
		const keys = path as (string | number)[];
		const normalized = op === "s" ? "set" : op === "d" ? "delete" : op;
		if (normalized === "set") {
			if (keys.length === 0) {
				if (!isPlainObject(value)) throw new Error("canvas state must be a JSON object");
				next = jsonClone(value);
				continue;
			}
			let current: Record<string | number, unknown> = next;
			for (let index = 0; index < keys.length - 1; index += 1) {
				const key = keys[index]!;
				const found = current[key];
				if (found === null || typeof found !== "object") {
					const container: Record<string | number, unknown> | unknown[] = typeof keys[index + 1] === "number" ? [] : {};
					current[key] = container;
					current = container as Record<string | number, unknown>;
				} else current = found as Record<string | number, unknown>;
			}
			current[keys[keys.length - 1]!] = jsonClone(value);
		} else if (normalized === "delete") {
			if (keys.length === 0) throw new Error("cannot delete the canvas state root");
			let current: Record<string | number, unknown> | undefined = next;
			for (let index = 0; index < keys.length - 1; index += 1) {
				const found = current[keys[index]!];
				if (found === null || typeof found !== "object") {
					current = undefined;
					break;
				}
				current = found as Record<string | number, unknown>;
			}
			if (current !== undefined) {
				const key = keys[keys.length - 1]!;
				if (!(key in current)) throw new Error("canvas op path leads to nothing");
				delete current[key];
			}
		} else throw new Error(`unsupported canvas op: ${op}`);
	}
	if (!isPlainObject(next)) throw new Error("canvas state must be a JSON object");
	if (JSON.stringify(next).length > CANVAS_MAX) throw new Error("canvas is too large");
	return next;
}

/** Canvas elements are stable-id records the board draws; an upsert merges fields over the existing element. */
type CanvasElementRecord = Record<string, unknown> & { readonly id: string };

function normalizeCanvasElement(
	raw: unknown,
	existing: CanvasElementRecord | undefined,
): CanvasElementRecord {
	if (!isPlainObject(raw)) throw new Error("each canvas element must be a JSON object");
	const source: Record<string, unknown> = existing ?? {};
	const id = typeof raw.id === "string" ? raw.id.trim() : typeof source.id === "string" ? source.id : "";
	if (id === "") throw new Error("each canvas element needs a non-empty id");
	const merged: Record<string, unknown> = { ...source, ...raw, id };
	const type =
		merged.type === "card" ||
		merged.type === "rect" ||
		merged.type === "ellipse" ||
		merged.type === "line" ||
		merged.type === "arrow" ||
		merged.type === "stroke" ||
		merged.type === "text"
			? merged.type
			: "note";
	merged.type = type;
	merged.x = typeof merged.x === "number" && Number.isFinite(merged.x) ? merged.x : 0;
	merged.y = typeof merged.y === "number" && Number.isFinite(merged.y) ? merged.y : 0;
	merged.width =
		typeof merged.width === "number" && Number.isFinite(merged.width) && merged.width > 0
			? merged.width
			: type === "note"
				? 170
				: type === "text"
					? 180
					: type === "stroke" || type === "line" || type === "arrow"
						? 120
						: 150;
	merged.height =
		typeof merged.height === "number" && Number.isFinite(merged.height) && merged.height > 0
			? merged.height
			: type === "note"
				? 96
				: type === "text"
					? 40
					: type === "stroke" || type === "line" || type === "arrow"
						? 4
						: 84;
	merged.text =
		typeof merged.text === "string" ? merged.text : type === "note" ? "New note" : type === "card" ? "New card" : "";
	if (merged.strokeWidth !== undefined && (typeof merged.strokeWidth !== "number" || !(merged.strokeWidth > 0))) {
		delete merged.strokeWidth;
	}
	if (typeof merged.color !== "string") delete merged.color;
	if (typeof merged.fill !== "string") delete merged.fill;
	for (const key of ["fillOpacity", "opacity"] as const) {
		const value = merged[key];
		if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1)) {
			delete merged[key];
		}
	}
	if (typeof merged.textColor !== "string") delete merged.textColor;
	if (typeof merged.fontSize !== "number" || !Number.isFinite(merged.fontSize) || merged.fontSize <= 0) {
		delete merged.fontSize;
	}
	if (typeof merged.radius !== "number" || !Number.isFinite(merged.radius) || merged.radius < 0) {
		delete merged.radius;
	}
	if (typeof merged.dashed !== "boolean") delete merged.dashed;
	return merged as CanvasElementRecord;
}

/**
 * Apply element-level canvas changes against the latest server state: upsert by stable id (merging
 * with an existing element) and remove by id. Unrelated elements stay untouched, so two editors on
 * the same board do not overwrite each other's work.
 */
function applyCanvasElementOps(
	state: Record<string, unknown>,
	rawElementOps: unknown,
): Record<string, unknown> {
	if (!isPlainObject(rawElementOps)) throw new Error("elementOps must be a JSON object");
	const upsert = rawElementOps.upsert;
	const remove = rawElementOps.remove;
	if (upsert !== undefined && (!Array.isArray(upsert) || upsert.length > 256)) {
		throw new Error("elementOps.upsert must be an array of at most 256 elements");
	}
	if (remove !== undefined && (!Array.isArray(remove) || remove.length > 256 || remove.some((id) => typeof id !== "string"))) {
		throw new Error("elementOps.remove must be an array of at most 256 element ids");
	}
	if ((upsert === undefined || upsert.length === 0) && (remove === undefined || remove.length === 0)) {
		throw new Error("elementOps needs at least one upsert or remove entry");
	}
	const next = jsonClone(state);
	const current = Array.isArray(next.elements) ? (next.elements as unknown[]) : [];
	const elements: unknown[] = current.map((entry) => (isPlainObject(entry) ? jsonClone(entry) : entry));
	const indexById = new Map<string, number>();
	for (let index = 0; index < elements.length; index++) {
		const entry = elements[index];
		if (isPlainObject(entry) && typeof entry.id === "string") indexById.set(entry.id, index);
	}
	for (const raw of (upsert ?? []) as readonly unknown[]) {
		if (!isPlainObject(raw) || typeof raw.id !== "string" || raw.id.trim() === "") {
			throw new Error("each upserted canvas element needs a non-empty id");
		}
		const id = raw.id.trim();
		const existingIndex = indexById.get(id);
		const existing =
			existingIndex !== undefined && isPlainObject(elements[existingIndex])
				? (elements[existingIndex] as CanvasElementRecord)
				: undefined;
		const normalized = normalizeCanvasElement(raw, existing);
		if (existingIndex !== undefined) elements[existingIndex] = normalized;
		else {
			indexById.set(id, elements.length);
			elements.push(normalized);
		}
	}
	const removed = new Set((remove ?? []) as readonly string[]);
	if (removed.size > 0) next.elements = elements.filter((entry) => !(isPlainObject(entry) && typeof entry.id === "string" && removed.has(entry.id)));
	else next.elements = elements;
	if (!isPlainObject(next)) throw new Error("canvas state must be a JSON object");
	if (JSON.stringify(next).length > CANVAS_MAX) throw new Error("canvas is too large");
	return next;
}

type ThingSummary = {
	readonly id: string;
	readonly workspace: string;
	readonly name: string;
	readonly revision: number;
	readonly createdAt: number;
	readonly updatedAt: number;
};

function thingSummary(row: ThingRow, revision: number, updatedAt?: number): ThingSummary {
	return {
		id: row.id,
		workspace: row.workspace,
		name: row.name,
		revision,
		createdAt: row.createdAt,
		updatedAt: updatedAt ?? row.createdAt,
	};
}

export default defineFacet((host, self) => {
	const presence = new Map<string, Map<string, PresenceEntry>>();

	const prunePresence = (key: string): PresenceEntry[] => {
		const entries = presence.get(key);
		if (entries === undefined) return [];
		const now = Date.now();
		for (const [client, entry] of entries) {
			if (now - entry.updatedAt > PRESENCE_TTL_MS) entries.delete(client);
		}
		const active = [...entries.values()].sort((a, b) => a.updatedAt - b.updatedAt || a.client.localeCompare(b.client));
		if (entries.size === 0) presence.delete(key);
		return active;
	};

	const touchPresence = (
		key: string,
		input: { readonly client: string; readonly name?: string; readonly cursor: unknown; readonly selection: unknown },
	): PresenceEntry[] => {
		let entries = presence.get(key);
		if (entries === undefined) {
			entries = new Map();
			presence.set(key, entries);
		}
		entries.set(input.client, {
			client: input.client,
			name: input.name ?? "",
			cursor: (input.cursor ?? null) as JsonValue,
			selection: (input.selection ?? null) as JsonValue,
			updatedAt: Date.now(),
		});
		return prunePresence(key);
	};

	host.serve(ContentStore, (_params, storeSelf) => {
		const documents = storeSelf.table(DocumentRows);
		const commentsTable = storeSelf.table(DocumentComments);
		const canvases = storeSelf.table(CanvasRows);

		const loadComments = async (doc: string, ctx: Ctx): Promise<CommentRow[]> => {
			const rows: CommentRow[] = [];
			for await (const row of commentsTable.rows(query(DocumentComments), ctx)) {
				const entry = row as CommentRow;
				if (entry.doc === doc) rows.push(entry);
			}
			return rows.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
		};

		return {
			getDocument: async (id, ctx) => {
				for await (const row of documents.rows(query(DocumentRows), ctx)) {
					const entry = row as DocumentRow;
					if (entry.id === id) return { found: true, row: { ...entry } };
				}
				return { found: false };
			},
			putDocument: async ({ id, text, revision, updatedAt }, ctx) => {
				await storeSelf.tx(async (tx) => tx.put(documents, { id, text, revision, updatedAt } satisfies DocumentRow), ctx);
				return true;
			},
			deleteDocumentData: async (id, ctx) => {
				const rows = await loadComments(id, ctx);
				await storeSelf.tx(async (tx) => {
					tx.delete(documents, { id });
					for (const row of rows) tx.delete(commentsTable, { id: row.id });
				}, ctx);
				return true;
			},
			comments: async (doc, ctx) => (await loadComments(doc, ctx)).map((row) => ({ ...row })),
			addComment: async ({ id, doc, author, body, anchor, createdAt }, ctx) => {
				await storeSelf.tx(
					async (tx) =>
						tx.put(commentsTable, { id, doc, author, body, anchor, resolved: false, createdAt } satisfies CommentRow),
					ctx,
				);
				return true;
			},
			updateComment: async ({ id, body, resolved }, ctx) => {
				let current: CommentRow | undefined;
				for await (const row of commentsTable.rows(query(DocumentComments), ctx)) {
					const entry = row as CommentRow;
					if (entry.id === id) {
						current = entry;
						break;
					}
				}
				if (current === undefined) return false;
				const next: CommentRow = {
					...current,
					...(body === undefined ? {} : { body: checkText(body, "comment", 16_384) }),
					...(resolved === undefined ? {} : { resolved }),
				};
				await storeSelf.tx(async (tx) => tx.put(commentsTable, next), ctx);
				return true;
			},
			deleteComment: async (id, ctx) => {
				await storeSelf.tx(async (tx) => tx.delete(commentsTable, { id }), ctx);
				return true;
			},
			getCanvas: async (id, ctx) => {
				for await (const row of canvases.rows(query(CanvasRows), ctx)) {
					const entry = row as CanvasRow;
					if (entry.id === id) return { found: true, row: { ...entry } };
				}
				return { found: false };
			},
			putCanvas: async ({ id, state, revision, updatedAt }, ctx) => {
				await storeSelf.tx(async (tx) => tx.put(canvases, { id, state, revision, updatedAt } satisfies CanvasRow), ctx);
				return true;
			},
			deleteCanvasData: async (id, ctx) => {
				await storeSelf.tx(async (tx) => tx.delete(canvases, { id }), ctx);
				return true;
			},
		};
	});

	self.contribute(Http, {
		routes: {
			"GET /api/documents": route(async (request, ctx) => {
				const things = await ctx.get(Things, {});
				const workspace = (request.query.get("workspace") ?? "").trim();
				const rows: ThingRow[] = [];
				if (workspace !== "") {
					rows.push(...(await things.listThings({ workspace }, ctx)));
				} else {
					const tree = await things.tree({}, ctx);
					const ids: string[] = [];
					const walk = (nodes: readonly (typeof tree)[number][]): void => {
						for (const node of nodes) {
							ids.push(node.id);
							if (node.children.length > 0) walk(node.children);
						}
					};
					walk(tree);
					const seen = new Set<string>();
					for (const id of ids) {
						for (const row of await things.listThings(id, ctx)) {
							if (!seen.has(row.id)) {
								seen.add(row.id);
								rows.push(row);
							}
						}
					}
				}
				const store = await ctx.get(ContentStore, {});
				const documents: ThingSummary[] = [];
				for (const row of rows) {
					if (row.kind !== DOCUMENT_KIND) continue;
					const data = parseData(row.data);
					const stored = await store.getDocument(row.id, ctx);
					const revision = data.currentRevision ?? (stored.found && stored.row !== undefined ? stored.row.revision : 0);
					documents.push(thingSummary(row, revision, data.updatedAt ?? (stored.found ? stored.row?.updatedAt : undefined)));
				}
				documents.sort((a, b) => a.name.localeCompare(b.name));
				return { kind: "json", value: documents as JsonValue };
			}),
			"POST /api/documents": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const workspace = bodyString(body, "workspace");
				const name = checkName(bodyString(body, "name"));
				const text = checkText(typeof body.text === "string" ? body.text : "", "document", TEXT_MAX);
				const things = await ctx.get(Things, {});
				const foundWorkspace = await things.workspace(workspace, ctx);
				if (!foundWorkspace.found) throw statusError("not found", 404);
				const now = Date.now();
				const id = await things.createThing(
					{ workspace, kind: DOCUMENT_KIND, name, data: JSON.stringify({ currentRevision: 1, updatedAt: now }) },
					ctx,
				);
				const store = await ctx.get(ContentStore, {});
				await store.putDocument({ id, text, revision: 1, updatedAt: now }, ctx);
				return {
					kind: "json",
					value: {
						document: { id, workspace, name, revision: 1, createdAt: now, updatedAt: now },
						revision: 1,
						text,
					},
				};
			}),
			"GET /api/documents/:id": route(async (request, ctx) => {
				const things = await ctx.get(Things, {});
				const found = await things.thing(request.params.id ?? "", ctx);
				if (!found.found || found.row === undefined || found.row.kind !== DOCUMENT_KIND) throw statusError("not found", 404);
				const store = await ctx.get(ContentStore, {});
				const stored = await store.getDocument(found.row.id, ctx);
				const data = parseData(found.row.data);
				const text = stored.found && stored.row !== undefined ? stored.row.text : "";
				const revision = stored.found && stored.row !== undefined ? stored.row.revision : (data.currentRevision ?? 0);
				const updatedAt = stored.found && stored.row !== undefined ? stored.row.updatedAt : (data.updatedAt ?? found.row.createdAt);
				const comments = await store.comments(found.row.id, ctx);
				return {
					kind: "json",
					value: {
						document: thingSummary(found.row, revision, updatedAt),
						text,
						revision,
						comments,
					},
				};
			}),
			"PUT /api/documents/:id": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const things = await ctx.get(Things, {});
				const found = await things.thing(request.params.id ?? "", ctx);
				if (!found.found || found.row === undefined || found.row.kind !== DOCUMENT_KIND) throw statusError("not found", 404);
				const store = await ctx.get(ContentStore, {});
				const stored = await store.getDocument(found.row.id, ctx);
				const current = stored.found && stored.row !== undefined ? stored.row : { id: found.row.id, text: "", revision: 0, updatedAt: found.row.createdAt };
				if (typeof body.baseRevision === "number" && body.baseRevision !== current.revision) {
					throw statusError("document revision conflict", 409);
				}
				let text = current.text;
				if (body.text !== undefined) text = checkText(bodyString(body, "text"), "document", TEXT_MAX);
				else if (body.edits !== undefined) text = applyEdits(text, body.edits, TEXT_MAX);
				let name = found.row.name;
				if (body.name !== undefined) name = checkName(bodyString(body, "name"));
				const now = Date.now();
				const revision = current.revision + 1;
				await store.putDocument({ id: found.row.id, text, revision, updatedAt: now }, ctx);
				const data = JSON.stringify({ currentRevision: revision, updatedAt: now });
				await things.updateThing({ id: found.row.id, name, data }, ctx);
				return {
					kind: "json",
					value: {
						document: thingSummary({ ...found.row, name, data }, revision, now),
						revision,
						text,
					},
				};
			}),
			"DELETE /api/documents/:id": route(async (request, ctx) => {
				const things = await ctx.get(Things, {});
				const found = await things.thing(request.params.id ?? "", ctx);
				if (!found.found || found.row === undefined || found.row.kind !== DOCUMENT_KIND) throw statusError("not found", 404);
				const store = await ctx.get(ContentStore, {});
				await store.deleteDocumentData(found.row.id, ctx);
				await things.deleteThing({ id: found.row.id }, ctx);
				return { kind: "json", value: { deleted: true } };
			}),
			"GET /api/documents/:id/comments": route(async (request, ctx) => {
				const things = await ctx.get(Things, {});
				const found = await things.thing(request.params.id ?? "", ctx);
				if (!found.found || found.row === undefined || found.row.kind !== DOCUMENT_KIND) throw statusError("not found", 404);
				const store = await ctx.get(ContentStore, {});
				return { kind: "json", value: await store.comments(found.row.id, ctx) };
			}),
			"POST /api/documents/:id/comments": route(async (request, ctx) => {
				const things = await ctx.get(Things, {});
				const found = await things.thing(request.params.id ?? "", ctx);
				if (!found.found || found.row === undefined || found.row.kind !== DOCUMENT_KIND) throw statusError("not found", 404);
				const body = bodyObject(await request.json());
				const commentBody = checkText(bodyString(body, "body").trim(), "comment", 16_384);
				if (commentBody === "") throw new Error("comment body must not be empty");
				const author = typeof body.author === "string" && body.author.trim() !== "" ? body.author.trim().slice(0, 120) : "owner";
				const anchor = typeof body.anchor === "string" ? body.anchor.slice(0, 4096) : "";
				const id = randomUUID();
				const createdAt = Date.now();
				const store = await ctx.get(ContentStore, {});
				await store.addComment({ id, doc: found.row.id, author, body: commentBody, anchor, createdAt }, ctx);
				return {
					kind: "json",
					value: { comment: { id, doc: found.row.id, author, body: commentBody, anchor, resolved: false, createdAt } },
				};
			}),
			"PATCH /api/documents/:id/comments/:commentId": route(async (request, ctx) => {
				const things = await ctx.get(Things, {});
				const found = await things.thing(request.params.id ?? "", ctx);
				if (!found.found || found.row === undefined || found.row.kind !== DOCUMENT_KIND) throw statusError("not found", 404);
				const body = bodyObject(await request.json());
				if (body.body !== undefined && typeof body.body !== "string") throw new Error("body must be a string");
				if (body.resolved !== undefined && typeof body.resolved !== "boolean") throw new Error("resolved must be a boolean");
				const store = await ctx.get(ContentStore, {});
				const updated = await store.updateComment(
					{
						id: request.params.commentId ?? "",
						...(typeof body.body === "string" ? { body: body.body.trim() } : {}),
						...(typeof body.resolved === "boolean" ? { resolved: body.resolved } : {}),
					},
					ctx,
				);
				if (!updated) throw statusError("not found", 404);
				return { kind: "json", value: { updated: true } };
			}),
			"DELETE /api/documents/:id/comments/:commentId": route(async (request, ctx) => {
				const things = await ctx.get(Things, {});
				const found = await things.thing(request.params.id ?? "", ctx);
				if (!found.found || found.row === undefined || found.row.kind !== DOCUMENT_KIND) throw statusError("not found", 404);
				const store = await ctx.get(ContentStore, {});
				await store.deleteComment(request.params.commentId ?? "", ctx);
				return { kind: "json", value: { deleted: true } };
			}),
			"GET /api/documents/:id/presence": route(async (request, ctx) => {
				const things = await ctx.get(Things, {});
				const found = await things.thing(request.params.id ?? "", ctx);
				if (!found.found || found.row === undefined || found.row.kind !== DOCUMENT_KIND) throw statusError("not found", 404);
				return { kind: "json", value: { people: prunePresence(`doc:${found.row.id}`) } };
			}),
			"POST /api/documents/:id/presence": route(async (request, ctx) => {
				const things = await ctx.get(Things, {});
				const found = await things.thing(request.params.id ?? "", ctx);
				if (!found.found || found.row === undefined || found.row.kind !== DOCUMENT_KIND) throw statusError("not found", 404);
				const body = bodyObject(await request.json());
				const client = bodyString(body, "client");
				if (client.length > 120) throw new Error("client is too long");
				const people = touchPresence(`doc:${found.row.id}`, {
					client,
					...(typeof body.name === "string" ? { name: body.name.slice(0, 120) } : {}),
					cursor: body.cursor,
					selection: body.selection,
				});
				return { kind: "json", value: { people } };
			}),
			"DELETE /api/documents/:id/presence/:client": route(async (request, ctx) => {
				const key = `doc:${request.params.id ?? ""}`;
				presence.get(key)?.delete(request.params.client ?? "");
				return { kind: "json", value: { people: prunePresence(key) } };
			}),
			"GET /api/canvases": route(async (request, ctx) => {
				const things = await ctx.get(Things, {});
				const workspace = (request.query.get("workspace") ?? "").trim();
				const rows: ThingRow[] = [];
				if (workspace !== "") rows.push(...(await things.listThings({ workspace }, ctx)));
				else {
					const tree = await things.tree({}, ctx);
					const ids: string[] = [];
					const walk = (nodes: readonly (typeof tree)[number][]): void => {
						for (const node of nodes) {
							ids.push(node.id);
							if (node.children.length > 0) walk(node.children);
						}
					};
					walk(tree);
					const seen = new Set<string>();
					for (const id of ids) {
						for (const row of await things.listThings(id, ctx)) {
							if (!seen.has(row.id)) {
								seen.add(row.id);
								rows.push(row);
							}
						}
					}
				}
				const store = await ctx.get(ContentStore, {});
				const canvases: ThingSummary[] = [];
				for (const row of rows) {
					if (row.kind !== CANVAS_KIND) continue;
					const data = parseData(row.data);
					const stored = await store.getCanvas(row.id, ctx);
					const revision = data.currentRevision ?? (stored.found && stored.row !== undefined ? stored.row.revision : 0);
					canvases.push(thingSummary(row, revision, data.updatedAt ?? (stored.found ? stored.row?.updatedAt : undefined)));
				}
				canvases.sort((a, b) => a.name.localeCompare(b.name));
				return { kind: "json", value: canvases as JsonValue };
			}),
			"POST /api/canvases": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const workspace = bodyString(body, "workspace");
				const name = checkName(bodyString(body, "name"));
				const rawState = body.state === undefined ? { elements: [] } : body.state;
				if (!isPlainObject(rawState)) throw new Error("canvas state must be a JSON object");
				const state = checkText(JSON.stringify(rawState), "canvas", CANVAS_MAX);
				const things = await ctx.get(Things, {});
				const foundWorkspace = await things.workspace(workspace, ctx);
				if (!foundWorkspace.found) throw statusError("not found", 404);
				const now = Date.now();
				const id = await things.createThing(
					{ workspace, kind: CANVAS_KIND, name, data: JSON.stringify({ currentRevision: 1, updatedAt: now }) },
					ctx,
				);
				const store = await ctx.get(ContentStore, {});
				await store.putCanvas({ id, state, revision: 1, updatedAt: now }, ctx);
				return {
					kind: "json",
					value: {
						canvas: { id, workspace, name, revision: 1, createdAt: now, updatedAt: now },
						revision: 1,
						state: rawState as JsonValue,
					},
				};
			}),
			"GET /api/canvases/:id": route(async (request, ctx) => {
				const things = await ctx.get(Things, {});
				const found = await things.thing(request.params.id ?? "", ctx);
				if (!found.found || found.row === undefined || found.row.kind !== CANVAS_KIND) throw statusError("not found", 404);
				const store = await ctx.get(ContentStore, {});
				const stored = await store.getCanvas(found.row.id, ctx);
				const data = parseData(found.row.data);
				const revision = stored.found && stored.row !== undefined ? stored.row.revision : (data.currentRevision ?? 0);
				const raw = stored.found && stored.row !== undefined ? stored.row.state : "{}";
				let state: unknown = {};
				try {
					state = JSON.parse(raw);
				} catch {
					state = {};
				}
				const updatedAt = stored.found && stored.row !== undefined ? stored.row.updatedAt : (data.updatedAt ?? found.row.createdAt);
				return {
					kind: "json",
					value: { canvas: thingSummary(found.row, revision, updatedAt), revision, state: state as JsonValue },
				};
			}),
			"PUT /api/canvases/:id": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const things = await ctx.get(Things, {});
				const found = await things.thing(request.params.id ?? "", ctx);
				if (!found.found || found.row === undefined || found.row.kind !== CANVAS_KIND) throw statusError("not found", 404);
				const store = await ctx.get(ContentStore, {});
				const stored = await store.getCanvas(found.row.id, ctx);
				let currentState: Record<string, unknown> = {};
				let currentRevision = 0;
				if (stored.found && stored.row !== undefined) {
					currentRevision = stored.row.revision;
					try {
						const parsed: unknown = JSON.parse(stored.row.state);
						if (isPlainObject(parsed)) currentState = parsed;
					} catch {
						currentState = {};
					}
				}
				if (typeof body.baseRevision === "number" && body.baseRevision !== currentRevision) {
					throw statusError("canvas revision conflict", 409);
				}
				let nextState: Record<string, unknown>;
				if (body.state !== undefined) {
					if (!isPlainObject(body.state)) throw new Error("canvas state must be a JSON object");
					nextState = jsonClone(body.state);
				} else if (body.ops !== undefined) {
					if (!Array.isArray(body.ops) || body.ops.length === 0 || body.ops.length > 512) {
						throw new Error("ops must be an array of 1 to 512 operations");
					}
					nextState = applyCanvasOps(currentState, body.ops as readonly unknown[]);
				} else if (body.elementOps !== undefined) {
					nextState = applyCanvasElementOps(currentState, body.elementOps);
				} else {
					nextState = currentState;
				}
				const state = checkText(JSON.stringify(nextState), "canvas", CANVAS_MAX);
				let name = found.row.name;
				if (body.name !== undefined) name = checkName(bodyString(body, "name"));
				const now = Date.now();
				const revision = currentRevision + 1;
				await store.putCanvas({ id: found.row.id, state, revision, updatedAt: now }, ctx);
				const data = JSON.stringify({ currentRevision: revision, updatedAt: now });
				await things.updateThing({ id: found.row.id, name, data }, ctx);
				return {
					kind: "json",
					value: { canvas: thingSummary({ ...found.row, name, data }, revision, now), revision, state: nextState as JsonValue },
				};
			}),
			"DELETE /api/canvases/:id": route(async (request, ctx) => {
				const things = await ctx.get(Things, {});
				const found = await things.thing(request.params.id ?? "", ctx);
				if (!found.found || found.row === undefined || found.row.kind !== CANVAS_KIND) throw statusError("not found", 404);
				const store = await ctx.get(ContentStore, {});
				await store.deleteCanvasData(found.row.id, ctx);
				await things.deleteThing({ id: found.row.id }, ctx);
				return { kind: "json", value: { deleted: true } };
			}),
			"GET /api/canvases/:id/presence": route(async (request, ctx) => {
				const things = await ctx.get(Things, {});
				const found = await things.thing(request.params.id ?? "", ctx);
				if (!found.found || found.row === undefined || found.row.kind !== CANVAS_KIND) throw statusError("not found", 404);
				return { kind: "json", value: { people: prunePresence(`canvas:${found.row.id}`) } };
			}),
			"POST /api/canvases/:id/presence": route(async (request, ctx) => {
				const things = await ctx.get(Things, {});
				const found = await things.thing(request.params.id ?? "", ctx);
				if (!found.found || found.row === undefined || found.row.kind !== CANVAS_KIND) throw statusError("not found", 404);
				const body = bodyObject(await request.json());
				const client = bodyString(body, "client");
				if (client.length > 120) throw new Error("client is too long");
				const people = touchPresence(`canvas:${found.row.id}`, {
					client,
					...(typeof body.name === "string" ? { name: body.name.slice(0, 120) } : {}),
					cursor: body.cursor,
					selection: body.selection,
				});
				return { kind: "json", value: { people } };
			}),
			"DELETE /api/canvases/:id/presence/:client": route(async (request, ctx) => {
				const key = `canvas:${request.params.id ?? ""}`;
				presence.get(key)?.delete(request.params.client ?? "");
				return { kind: "json", value: { people: prunePresence(key) } };
			}),
		},
	});
});

export { DOCUMENT_KIND, CANVAS_KIND };
