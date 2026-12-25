// HTML widgets: metadata lives in Things rows of kind `acoder.content.widget`, versions/state/errors in the server's
// Chord store tables, and each version is served into an opaque-origin sandboxed iframe with strict CSP. All routes are
// owner-authenticated under /api/widgets; the frame route /x/widgets/:id/:version serves the framed HTML with CSP.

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
import { Http, type HttpRoute, type HttpRequest, type HttpResponse } from "@earendil-works/a-coder-platform/v1/server";
import {
	WIDGET_ERRORS_MAX,
	WIDGET_ERROR_MAX,
	WIDGET_FRAME_CSP,
	WIDGET_HTML_MAX,
	WIDGET_OPS_MAX,
	WIDGET_PRESENCE_MAX,
	WIDGET_SEND_MAX,
	WIDGET_STATE_MAX,
	framedPage,
} from "./frame.ts";

const WIDGET_KIND = "acoder.content.widget";

const WidgetVersions = defineTable("acoder.widgets.versions", {
	version: 1,
	columns: {
		widget: str(),
		version: int(),
		html: str(),
		writtenAt: int(),
		writtenBy: str(),
	},
	key: ["widget", "version"],
});

const WidgetStates = defineTable("acoder.widgets.states", {
	version: 1,
	columns: {
		widget: str(),
		state: str(),
		revision: int(),
		updatedAt: int(),
	},
	key: ["widget"],
});

const WidgetErrors = defineTable("acoder.widgets.errors", {
	version: 1,
	columns: {
		widget: str(),
		version: int(),
		errors: str(),
		updatedAt: int(),
	},
	key: ["widget"],
});

type VersionRow = { readonly widget: string; readonly version: number; readonly html: string; readonly writtenAt: number; readonly writtenBy: string };
type VersionItem = { readonly version: number; readonly writtenAt: number; readonly writtenBy: string };
type VersionRead = { readonly version: number; readonly writtenAt: number; readonly html: string };
type StateRow = { readonly widget: string; readonly state: string; readonly revision: number; readonly updatedAt: number };
type ErrorRow = { readonly widget: string; readonly version: number; readonly errors: string; readonly updatedAt: number };
type ErrorItem = { readonly kind: string; readonly text: string; readonly at: number };

const VersionItemSchema = obj({ version: int(), writtenAt: int(), writtenBy: str() });
const VersionReadSchema = obj({ version: int(), writtenAt: int(), html: str() });
const StateSchema = obj({ state: str(), revision: int() });
const ErrorItemSchema = obj({ kind: str(), text: str(), at: int() });
const ErrorStoreSchema = obj({ version: int(), errors: str() });

const WidgetStore = local("acoder.widgets.store", {
	version: 1,
	params: {},
	members: {
		versions: method(str(), arr(VersionItemSchema)),
		version: method(obj({ widget: str(), version: int() }), obj({ found: bool(), row: opt(VersionReadSchema) })),
		writeVersion: method(obj({ widget: str(), html: str(), by: str() }), int()),
		widgetState: method(str(), StateSchema),
		changeWidgetState: method(obj({ widget: str(), ops: str() }), StateSchema),
		widgetErrors: method(str(), ErrorStoreSchema),
		reportErrors: method(obj({ widget: str(), version: int(), kind: str(), text: str() }), arr(ErrorItemSchema)),
		deleteData: method(str(), bool()),
	},
});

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
			const explicit = typeof (error as { readonly status?: unknown } | null)?.status === "number"
				? (error as { readonly status: number }).status
				: undefined;
			const status =
				explicit ??
				(message === "denied" ? 403 : message === "not found" ? 404 : message.includes("conflict") ? 409 : 400);
			return { kind: "error", status, message };
		}
	};
}

function parseData(text: string): { readonly currentVersion?: number; readonly updatedAt?: number } {
	try {
		const parsed: unknown = JSON.parse(text);
		if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
		const record = parsed as { readonly currentVersion?: unknown; readonly updatedAt?: unknown };
		return {
			...(typeof record.currentVersion === "number" && Number.isInteger(record.currentVersion) && record.currentVersion > 0
				? { currentVersion: record.currentVersion }
				: {}),
			...(typeof record.updatedAt === "number" ? { updatedAt: record.updatedAt } : {}),
		};
	} catch {
		return {};
	}
}

function checkHtml(html: string): string {
	if (html.trim() === "") throw new Error("the widget HTML must not be empty");
	if (Buffer.byteLength(html, "utf8") > WIDGET_HTML_MAX) throw new Error("the widget would be larger than 2 MiB");
	return html;
}

function checkName(name: string): string {
	const trimmed = name.trim();
	if (trimmed === "") throw new Error("widget name must not be empty");
	if (trimmed.length > 200) throw new Error("widget name is too long");
	return trimmed;
}

function jsonClone<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function applyStateOps(state: Record<string, unknown>, rawOps: readonly unknown[]): Record<string, unknown> {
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
		} else {
			throw new Error("state op must be an array or an object");
		}
		if (!Array.isArray(path) || path.some((key) => typeof key !== "string" && typeof key !== "number")) {
			throw new Error("state op path must be an array of strings or numbers");
		}
		const keys = path as (string | number)[];
		const normalized = op === "s" ? "set" : op === "d" ? "delete" : op;
		if (normalized === "set") {
			if (keys.length === 0) {
				if (!isPlainObject(value)) throw new Error("the widget's state must be a JSON object");
				next = jsonClone(value);
				continue;
			}
			let current: Record<string | number, unknown> = next;
			for (let index = 0; index < keys.length - 1; index += 1) {
				const key = keys[index]!;
				const currentValue = current[key];
				if (currentValue === null || typeof currentValue !== "object") {
					const container: Record<string | number, unknown> | unknown[] = typeof keys[index + 1] === "number" ? [] : {};
					current[key] = container;
					current = container as Record<string | number, unknown>;
				} else {
					current = currentValue as Record<string | number, unknown>;
				}
			}
			current[keys[keys.length - 1]!] = jsonClone(value);
		} else if (normalized === "delete") {
			if (keys.length === 0) throw new Error("cannot delete the widget's state root");
			let current: Record<string | number, unknown> | undefined = next;
			for (let index = 0; index < keys.length - 1; index += 1) {
				const key = keys[index]!;
				const found = current[key];
				if (found === null || typeof found !== "object") {
					current = undefined;
					break;
				}
				current = found as Record<string | number, unknown>;
			}
			if (current !== undefined) {
				const key = keys[keys.length - 1]!;
				if (!(key in current)) throw new Error("state op path leads to nothing");
				if (Array.isArray(current) && typeof key === "number") current.splice(key, 1);
				else delete current[key];
			}
		} else {
			throw new Error(`unsupported state op: ${op}`);
		}
	}
	if (!isPlainObject(next)) throw new Error("the widget's state must be a JSON object");
	if (JSON.stringify(next).length > WIDGET_STATE_MAX) throw new Error("the widget's state would be larger than 1 MiB");
	return next;
}

type WidgetSummary = {
	readonly id: string;
	readonly workspace: string;
	readonly name: string;
	readonly currentVersion: number;
	readonly createdAt: number;
	readonly updatedAt: number;
};

function widgetSummary(row: ThingRow, currentVersion: number, updatedAt?: number): WidgetSummary {
	return {
		id: row.id,
		workspace: row.workspace,
		name: row.name,
		currentVersion,
		createdAt: row.createdAt,
		updatedAt: updatedAt ?? row.createdAt,
	};
}

export default defineFacet((host, self) => {
	host.serve(WidgetStore, (_params, storeSelf) => {
		const versions = storeSelf.table(WidgetVersions);
		const states = storeSelf.table(WidgetStates);
		const errorsTable = storeSelf.table(WidgetErrors);

		const loadVersions = async (widget: string, ctx: Ctx): Promise<VersionRow[]> => {
			const rows: VersionRow[] = [];
			for await (const row of versions.rows(query(WidgetVersions), ctx)) {
				const entry = row as VersionRow;
				if (entry.widget === widget) rows.push(entry);
			}
			return rows.sort((a, b) => a.version - b.version);
		};

		const loadStateRow = async (widget: string, ctx: Ctx): Promise<StateRow | undefined> => {
			for await (const row of states.rows(query(WidgetStates), ctx)) {
				const entry = row as StateRow;
				if (entry.widget === widget) return entry;
			}
			return undefined;
		};

		const loadErrorRow = async (widget: string, ctx: Ctx): Promise<ErrorRow | undefined> => {
			for await (const row of errorsTable.rows(query(WidgetErrors), ctx)) {
				const entry = row as ErrorRow;
				if (entry.widget === widget) return entry;
			}
			return undefined;
		};

		return {
			versions: async (widget, ctx) => (await loadVersions(widget, ctx)).map(({ version, writtenAt, writtenBy }) => ({ version, writtenAt, writtenBy })),
			version: async ({ widget, version }, ctx) => {
				const found = (await loadVersions(widget, ctx)).find((row) => row.version === version);
				return found === undefined
					? { found: false }
					: { found: true, row: { version: found.version, writtenAt: found.writtenAt, html: found.html } };
			},
			writeVersion: async ({ widget, html, by }, ctx) => {
				const checked = checkHtml(html);
				const existing = await loadVersions(widget, ctx);
				const next = existing.length === 0 ? 1 : existing[existing.length - 1]!.version + 1;
				const writtenAt = Date.now();
				await storeSelf.tx(async (tx) => {
					tx.put(versions, { widget, version: next, html: checked, writtenAt, writtenBy: by } satisfies VersionRow);
					tx.delete(errorsTable, { widget });
				}, ctx);
				return next;
			},
			widgetState: async (widget, ctx) => {
				const row = await loadStateRow(widget, ctx);
				return { state: row?.state ?? "{}", revision: row?.revision ?? 0 };
			},
			changeWidgetState: async ({ widget, ops }, ctx) => {
				let parsedOps: unknown;
				try {
					parsedOps = JSON.parse(ops);
				} catch {
					throw new Error("ops must be JSON");
				}
				if (!Array.isArray(parsedOps) || parsedOps.length === 0 || parsedOps.length > WIDGET_OPS_MAX) {
					throw new Error(`state ops must be an array of 1 to ${WIDGET_OPS_MAX} operations`);
				}
				const current = await loadStateRow(widget, ctx);
				let currentState: Record<string, unknown> = {};
				try {
					const parsed: unknown = JSON.parse(current?.state ?? "{}");
					if (isPlainObject(parsed)) currentState = parsed;
				} catch {
					currentState = {};
				}
				const next = applyStateOps(currentState, parsedOps as readonly unknown[]);
				const revision = (current?.revision ?? 0) + 1;
				const state = JSON.stringify(next);
				await storeSelf.tx(
					async (tx) =>
						tx.put(states, { widget, state, revision, updatedAt: Date.now() } satisfies StateRow),
					ctx,
				);
				return { state, revision };
			},
			widgetErrors: async (widget, ctx) => {
				const row = await loadErrorRow(widget, ctx);
				return { version: row?.version ?? 0, errors: row?.errors ?? "[]" };
			},
			reportErrors: async ({ widget, version, kind, text }, ctx) => {
				const row = await loadErrorRow(widget, ctx);
				let items: ErrorItem[] = [];
				if (row !== undefined && row.version === version) {
					try {
						const parsed: unknown = JSON.parse(row.errors);
						if (Array.isArray(parsed)) items = parsed as ErrorItem[];
					} catch {
						items = [];
					}
				}
				const kindValue = kind === "console" || kind === "blocked" ? kind : "uncaught";
				const clipped = text.slice(0, WIDGET_ERROR_MAX);
				if (clipped !== "" && !items.some((item) => item.text === clipped) && items.length < WIDGET_ERRORS_MAX) {
					items.push({ kind: kindValue, text: clipped, at: Date.now() });
				}
				const at = Date.now();
				await storeSelf.tx(
					async (tx) =>
						tx.put(errorsTable, { widget, version, errors: JSON.stringify(items), updatedAt: at } satisfies ErrorRow),
					ctx,
				);
				return items;
			},
			deleteData: async (widget, ctx) => {
				const widgetVersions = await loadVersions(widget, ctx);
				await storeSelf.tx(async (tx) => {
					for (const row of widgetVersions) tx.delete(versions, { widget: row.widget, version: row.version });
					tx.delete(states, { widget });
					tx.delete(errorsTable, { widget });
				}, ctx);
				return true;
			},
		};
	});

	self.contribute(Http, {
		routes: {
			"GET /api/widgets": route(async (request, ctx) => {
				const things = await ctx.get(Things, {});
				const workspace = (request.query.get("workspace") ?? "").trim();
				const rows: ThingRow[] = [];
				if (workspace !== "") {
					rows.push(...(await things.listThings({ workspace }, ctx)));
				} else {
					const tree = await things.tree({}, ctx);
					const ids: string[] = [];
					const walk = (nodes: readonly typeof tree[number][]): void => {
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
				const store = await ctx.get(WidgetStore, {});
				const widgets: WidgetSummary[] = [];
				for (const row of rows) {
					if (row.kind !== WIDGET_KIND) continue;
					const data = parseData(row.data);
					const list = await store.versions(row.id, ctx);
					const currentVersion = data.currentVersion ?? list[list.length - 1]?.version ?? 0;
					const updatedAt = data.updatedAt ?? list[list.length - 1]?.writtenAt ?? row.createdAt;
					widgets.push(widgetSummary(row, currentVersion, updatedAt));
				}
				widgets.sort((a, b) => String(a.name).localeCompare(String(b.name)));
				return { kind: "json", value: widgets as JsonValue };
			}),
			"POST /api/widgets": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const workspace = bodyString(body, "workspace");
				const name = checkName(bodyString(body, "name"));
				const html = checkHtml(bodyString(body, "html"));
				const things = await ctx.get(Things, {});
				const foundWorkspace = await things.workspace(workspace, ctx);
				if (!foundWorkspace.found) throw statusError("not found", 404);
				const now = Date.now();
				const id = await things.createThing(
					{
						workspace,
						kind: WIDGET_KIND,
						name,
						data: JSON.stringify({ currentVersion: 1, updatedAt: now }),
					},
					ctx,
				);
				const store = await ctx.get(WidgetStore, {});
				try {
					await store.writeVersion({ widget: id, html, by: "owner" }, ctx);
				} catch (error) {
					await things.deleteThing({ id }, ctx).catch(() => undefined);
					throw error;
				}
				const widget = { id, workspace, name, currentVersion: 1, createdAt: now, updatedAt: now };
				return { kind: "json", value: { widget, version: 1 } };
			}),
			"GET /api/widgets/:id": route(async (request, ctx) => {
				const things = await ctx.get(Things, {});
				const found = await things.thing(request.params.id ?? "", ctx);
				if (!found.found || found.row === undefined || found.row.kind !== WIDGET_KIND) throw statusError("not found", 404);
				const store = await ctx.get(WidgetStore, {});
				const data = parseData(found.row.data);
				const versions = await store.versions(found.row.id, ctx);
				const currentVersion = data.currentVersion ?? versions[versions.length - 1]?.version ?? 0;
				const requested = request.query.get("version");
				let versionNumber = currentVersion;
				if (requested !== null) {
					if (!/^\d+$/.test(requested) || Number(requested) < 1) throw new Error("version must be a positive integer");
					versionNumber = Number(requested);
				}
				const version = await store.version({ widget: found.row.id, version: versionNumber }, ctx);
				if (!version.found || version.row === undefined) throw statusError("not found", 404);
				const updatedAt = data.updatedAt ?? versions[versions.length - 1]?.writtenAt ?? found.row.createdAt;
				return {
					kind: "json",
					value: {
						widget: widgetSummary(found.row, currentVersion, updatedAt),
						version: version.row.version,
						writtenAt: version.row.writtenAt,
						html: version.row.html,
						versions,
					},
				};
			}),
			"PUT /api/widgets/:id": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const things = await ctx.get(Things, {});
				const found = await things.thing(request.params.id ?? "", ctx);
				if (!found.found || found.row === undefined || found.row.kind !== WIDGET_KIND) throw statusError("not found", 404);
				const store = await ctx.get(WidgetStore, {});
				const data = parseData(found.row.data);
				const versions = await store.versions(found.row.id, ctx);
				let currentVersion = data.currentVersion ?? versions[versions.length - 1]?.version ?? 0;
				let name = found.row.name;
				if (body.name !== undefined) name = checkName(bodyString(body, "name"));
				let writeHtml: string | undefined;
				if (body.html !== undefined) {
					writeHtml = checkHtml(bodyString(body, "html"));
				} else if (body.edits !== undefined) {
					if (!Array.isArray(body.edits) || body.edits.length < 1 || body.edits.length > 100) {
						throw new Error("edits must be an array of 1 to 100 replacements");
					}
					const newest = await store.version({ widget: found.row.id, version: currentVersion }, ctx);
					if (!newest.found || newest.row === undefined) throw statusError("not found", 404);
					let text = newest.row.html;
					for (const rawEdit of body.edits) {
						if (rawEdit === null || typeof rawEdit !== "object" || Array.isArray(rawEdit)) {
							throw new Error("each edit must be an object with old and new strings");
						}
						const edit = rawEdit as { readonly old?: unknown; readonly new?: unknown };
						if (typeof edit.old !== "string" || edit.old === "" || typeof edit.new !== "string") {
							throw new Error("each edit must be an object with old and new strings");
						}
						const first = text.indexOf(edit.old);
						if (first < 0) throw new Error("a replacement's text isn't in the widget");
						if (text.indexOf(edit.old, first + edit.old.length) >= 0) {
							throw new Error("a replacement's text is in the widget more than once");
						}
						text = text.slice(0, first) + edit.new + text.slice(first + edit.old.length);
					}
					if (text.trim() === "") throw new Error("the changes would leave the widget empty");
					writeHtml = checkHtml(text);
				}
				const now = Date.now();
				let versionNumber = currentVersion;
				if (writeHtml !== undefined) {
					versionNumber = await store.writeVersion({ widget: found.row.id, html: writeHtml, by: "owner" }, ctx);
				}
				const nextData = JSON.stringify({ currentVersion: versionNumber, updatedAt: now });
				await things.updateThing({ id: found.row.id, name, data: nextData }, ctx);
				const updatedRow: ThingRow = { ...found.row, name, data: nextData };
				return {
					kind: "json",
					value: {
						widget: widgetSummary(updatedRow, versionNumber, now),
						version: versionNumber,
					},
				};
			}),
			"DELETE /api/widgets/:id": route(async (request, ctx) => {
				const things = await ctx.get(Things, {});
				const found = await things.thing(request.params.id ?? "", ctx);
				if (!found.found || found.row === undefined || found.row.kind !== WIDGET_KIND) throw statusError("not found", 404);
				const store = await ctx.get(WidgetStore, {});
				await store.deleteData(found.row.id, ctx);
				await things.deleteThing({ id: found.row.id }, ctx);
				return { kind: "json", value: { deleted: true } };
			}),
			"GET /api/widgets/:id/versions": route(async (request, ctx) => {
				const things = await ctx.get(Things, {});
				const found = await things.thing(request.params.id ?? "", ctx);
				if (!found.found || found.row === undefined || found.row.kind !== WIDGET_KIND) throw statusError("not found", 404);
				const store = await ctx.get(WidgetStore, {});
				const versions = await store.versions(found.row.id, ctx);
				return { kind: "json", value: versions.map(({ version, writtenAt, writtenBy }) => ({ version, writtenAt, writtenBy })) };
			}),
			"GET /api/widgets/:id/versions/:version": route(async (request, ctx) => {
				const things = await ctx.get(Things, {});
				const found = await things.thing(request.params.id ?? "", ctx);
				if (!found.found || found.row === undefined || found.row.kind !== WIDGET_KIND) throw statusError("not found", 404);
				const rawVersion = request.params.version ?? "";
				if (!/^\d+$/.test(rawVersion)) throw new Error("version must be a positive integer");
				const store = await ctx.get(WidgetStore, {});
				const version = await store.version({ widget: found.row.id, version: Number(rawVersion) }, ctx);
				if (!version.found || version.row === undefined) throw statusError("not found", 404);
				return {
					kind: "json",
					value: { version: version.row.version, writtenAt: version.row.writtenAt, html: version.row.html },
				};
			}),
			"GET /api/widgets/:id/state": route(async (request, ctx) => {
				const things = await ctx.get(Things, {});
				const found = await things.thing(request.params.id ?? "", ctx);
				if (!found.found || found.row === undefined || found.row.kind !== WIDGET_KIND) throw statusError("not found", 404);
				const store = await ctx.get(WidgetStore, {});
				const result = await store.widgetState(found.row.id, ctx);
				return { kind: "json", value: { revision: result.revision, state: JSON.parse(result.state) as JsonValue } };
			}),
			"POST /api/widgets/:id/state": route(async (request, ctx) => {
				const things = await ctx.get(Things, {});
				const found = await things.thing(request.params.id ?? "", ctx);
				if (!found.found || found.row === undefined || found.row.kind !== WIDGET_KIND) throw statusError("not found", 404);
				const body = bodyObject(await request.json());
				if (!Array.isArray(body.ops) || body.ops.length === 0 || body.ops.length > WIDGET_OPS_MAX) {
					throw new Error(`state ops must be an array of 1 to ${WIDGET_OPS_MAX} operations`);
				}
				const store = await ctx.get(WidgetStore, {});
				const result = await store.changeWidgetState({ widget: found.row.id, ops: JSON.stringify(body.ops) }, ctx);
				return { kind: "json", value: { revision: result.revision, state: JSON.parse(result.state) as JsonValue } };
			}),
			"GET /api/widgets/:id/errors": route(async (request, ctx) => {
				const things = await ctx.get(Things, {});
				const found = await things.thing(request.params.id ?? "", ctx);
				if (!found.found || found.row === undefined || found.row.kind !== WIDGET_KIND) throw statusError("not found", 404);
				const store = await ctx.get(WidgetStore, {});
				const result = await store.widgetErrors(found.row.id, ctx);
				return { kind: "json", value: { version: result.version, errors: JSON.parse(result.errors) as JsonValue } };
			}),
			"POST /api/widgets/:id/errors": route(async (request, ctx) => {
				const things = await ctx.get(Things, {});
				const found = await things.thing(request.params.id ?? "", ctx);
				if (!found.found || found.row === undefined || found.row.kind !== WIDGET_KIND) throw statusError("not found", 404);
				const body = bodyObject(await request.json());
				const text = typeof body.text === "string" ? body.text.trim() : "";
				if (text === "") throw new Error("error text must not be empty");
				const data = parseData(found.row.data);
				const store = await ctx.get(WidgetStore, {});
				const currentVersion = data.currentVersion ?? (await store.versions(found.row.id, ctx)).at(-1)?.version ?? 0;
				const version = typeof body.version === "number" && Number.isInteger(body.version) ? body.version : currentVersion;
				const kind = typeof body.kind === "string" ? body.kind : "uncaught";
				const errors = await store.reportErrors({ widget: found.row.id, version, kind, text }, ctx);
				return { kind: "json", value: { version, errors } };
			}),
			"GET /api/widgets/:id/frame": route(async (request, ctx) => {
				const things = await ctx.get(Things, {});
				const found = await things.thing(request.params.id ?? "", ctx);
				if (!found.found || found.row === undefined || found.row.kind !== WIDGET_KIND) throw statusError("not found", 404);
				const store = await ctx.get(WidgetStore, {});
				const data = parseData(found.row.data);
				const currentVersion = data.currentVersion ?? (await store.versions(found.row.id, ctx)).at(-1)?.version ?? 0;
				const rawVersion = request.query.get("version");
				let versionNumber = currentVersion;
				if (rawVersion !== null) {
					if (!/^\d+$/.test(rawVersion) || Number(rawVersion) < 1) throw new Error("version must be a positive integer");
					versionNumber = Number(rawVersion);
				}
				const version = await store.version({ widget: found.row.id, version: versionNumber }, ctx);
				if (!version.found || version.row === undefined) throw statusError("not found", 404);
				return {
					kind: "json",
					value: {
						widget: widgetSummary(found.row, currentVersion, data.updatedAt),
						version: version.row.version,
						writtenAt: version.row.writtenAt,
						html: framedPage(version.row.html),
						csp: WIDGET_FRAME_CSP,
					},
				};
			}),
			"GET /x/widgets/:id/:version": route(async (request: HttpRequest, ctx) => {
				const things = await ctx.get(Things, {});
				const found = await things.thing(request.params.id ?? "", ctx);
				if (!found.found || found.row === undefined || found.row.kind !== WIDGET_KIND) throw statusError("not found", 404);
				const rawVersion = request.params.version ?? "";
				if (!/^\d+$/.test(rawVersion)) throw new Error("version must be a positive integer");
				const store = await ctx.get(WidgetStore, {});
				const version = await store.version({ widget: found.row.id, version: Number(rawVersion) }, ctx);
				if (!version.found || version.row === undefined) throw statusError("not found", 404);
				return {
					kind: "html",
					body: framedPage(version.row.html),
					headers: {
						"Content-Security-Policy": `${WIDGET_FRAME_CSP}; frame-ancestors 'self'`,
						"X-Content-Type-Options": "nosniff",
						"Referrer-Policy": "no-referrer",
					},
				};
			}),
		},
	});
});

export { WIDGET_KIND, WIDGET_SEND_MAX, WIDGET_PRESENCE_MAX, WIDGET_HTML_MAX };
