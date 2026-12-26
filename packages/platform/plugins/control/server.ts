// The self-extension control plugin: plugin list/check/install/apply/toggle and tool switches (approval-gated by
// default), widget/canvas/document tools backed by the content routes, and its own docs served from the plugin folder.

import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AppInfo, defineFacet, type JsonValue } from "@earendil-works/a-coder-platform/v1";
import { Http, type HttpRoute, type HttpResponse } from "@earendil-works/a-coder-platform/v1/server";
import { pluginFile } from "@earendil-works/chord/plugins";

type ControlRequest = { readonly command: string; readonly [key: string]: unknown };
type ControlResponse = { readonly ok: boolean; readonly error?: string; readonly [key: string]: unknown };

type Approval = {
	readonly id: string;
	readonly type: string;
	readonly payload: JsonValue;
	readonly summary: string;
	readonly createdAt: number;
	status: "pending" | "approved" | "denied";
};

function controlSocketPath(dataDir: string): string {
	const hash = createHash("sha256").update(resolve(dataDir)).digest("hex").slice(0, 16);
	return process.platform === "win32"
		? `\\\\.\\pipe\\a-coder-control-${hash}`
		: join(tmpdir(), `a-coder-control-${hash}.sock`);
}

async function controlRequest(dataDir: string, request: ControlRequest, timeoutMs = 120_000): Promise<ControlResponse> {
	let socketPath: string | undefined;
	try {
		const info = JSON.parse(await readFile(join(dataDir, "server.json"), "utf8")) as { readonly socketPath?: unknown };
		if (typeof info.socketPath === "string" && info.socketPath !== "") socketPath = info.socketPath;
	} catch {
		// fall back to the computed path
	}
	return await new Promise((resolvePromise, reject) => {
		const socket = createConnection(socketPath ?? controlSocketPath(dataDir));
		let buffer = "";
		let settled = false;
		const finish = (error: Error | undefined, response?: ControlResponse): void => {
			if (settled) return;
			settled = true;
			socket.destroy();
			if (error !== undefined) reject(error);
			else resolvePromise(response!);
		};
		const timer = setTimeout(() => finish(new Error(`control request timed out after ${timeoutMs}ms`)), timeoutMs);
		timer.unref();
		socket.setEncoding("utf8");
		socket.on("error", (error) => {
			clearTimeout(timer);
			finish(error);
		});
		socket.on("connect", () => socket.write(`${JSON.stringify(request)}\n`));
		socket.on("data", (chunk: string) => {
			buffer += chunk;
			const newline = buffer.indexOf("\n");
			if (newline < 0) return;
			clearTimeout(timer);
			try {
				finish(undefined, JSON.parse(buffer.slice(0, newline)) as ControlResponse);
			} catch (error) {
				finish(error instanceof Error ? error : new Error(String(error)));
			}
		});
		socket.on("close", () => {
			clearTimeout(timer);
			if (!settled) finish(new Error("control socket closed before answering"));
		});
	});
}

async function serverFetch(dataDir: string, method: string, path: string, body?: unknown): Promise<unknown> {
	const info = JSON.parse(await readFile(join(dataDir, "server.json"), "utf8")) as {
		readonly url: string;
		readonly ownerTokenFile: string;
	};
	const token = (await readFile(info.ownerTokenFile, "utf8")).trim();
	const headers: Record<string, string> = { authorization: `Bearer ${token}` };
	if (body !== undefined) headers["content-type"] = "application/json";
	const response = await fetch(new URL(path, info.url), {
		method,
		headers,
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	const text = await response.text();
	let parsed: unknown = text;
	try {
		parsed = text === "" ? null : JSON.parse(text);
	} catch {
		// plain text
	}
	if (!response.ok) {
		const message =
			parsed !== null && typeof parsed === "object"
				? JSON.stringify(parsed)
				: typeof parsed === "string" && parsed !== ""
					? parsed
					: response.statusText;
		throw Object.assign(new Error(`${response.status}: ${message}`), { status: response.status });
	}
	return parsed;
}

function bodyObject(value: unknown): Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("expected a JSON object");
	return value as Record<string, unknown>;
}

function optionalString(body: Record<string, unknown>, key: string): string | undefined {
	return typeof body[key] === "string" ? (body[key] as string) : undefined;
}

function requiredString(body: Record<string, unknown>, key: string): string {
	const value = optionalString(body, key);
	if (value === undefined || value === "") throw new Error(`${key} must be a non-empty string`);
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
			const status = explicit ?? (message === "denied" ? 403 : message === "not found" ? 404 : 400);
			return { kind: "error", status, message };
		}
	};
}

const TOOL_CATALOG = [
	{ tool: "widget.create", method: "POST", route: "/api/control/tools/widget.create", body: "{ workspace, name, html }" },
	{ tool: "widget.write", method: "POST", route: "/api/control/tools/widget.write", body: "{ widget, html? | edits? }" },
	{ tool: "widget.read", method: "GET", route: "/api/control/tools/widget.read?widget=&version=" },
	{ tool: "widget.state", method: "POST", route: "/api/control/tools/widget.state", body: "{ widget, ops }" },
	{ tool: "canvas.create", method: "POST", route: "/api/control/tools/canvas.create", body: "{ workspace, name, state? }" },
	{ tool: "canvas.update", method: "POST", route: "/api/control/tools/canvas.update", body: "{ canvas, name?, state? | ops? }" },
	{ tool: "canvas.read", method: "GET", route: "/api/control/tools/canvas.read?canvas=" },
	{ tool: "document.create", method: "POST", route: "/api/control/tools/document.create", body: "{ workspace, name, text? }" },
	{ tool: "document.update", method: "POST", route: "/api/control/tools/document.update", body: "{ document, name?, text? | edits? }" },
	{ tool: "document.read", method: "GET", route: "/api/control/tools/document.read?document=" },
	{ tool: "document.comment", method: "POST", route: "/api/control/tools/document.comment", body: "{ document, body, anchor?, author? }" },
] as const;

export default defineFacet((_host, self) => {
	const approvals = new Map<string, Approval>();

	const createApproval = (type: string, payload: Record<string, unknown>, summary: string): Approval => {
		const approval: Approval = {
			id: randomUUID(),
			type,
			payload: payload as unknown as JsonValue,
			summary,
			createdAt: Date.now(),
			status: "pending",
		};
		approvals.set(approval.id, approval);
		return approval;
	};

	const executeAction = async (
		action: { readonly type: string; readonly payload: Record<string, unknown> },
		ctx: Parameters<HttpRoute>[1],
	): Promise<unknown> => {
		const info = await ctx.get(AppInfo, {});
		const dataDir = info.dataDir.value;
		const payload = action.payload;
		if (action.type === "plugin.apply") return await controlRequest(dataDir, { command: "apply" });
		if (action.type === "plugin.install") {
			const source = payload.source;
			if (source === null || typeof source !== "object" || Array.isArray(source)) {
				throw new Error("plugin.install needs source");
			}
			return await controlRequest(dataDir, { command: "plugin install", source });
		}
		if (action.type === "plugin.update") {
			return await controlRequest(dataDir, {
				command: "plugin update",
				name: payload.name,
				...(payload.source === undefined ? {} : { source: payload.source }),
			});
		}
		if (action.type === "plugin.rollback") {
			return await controlRequest(dataDir, { command: "plugin rollback", name: payload.name });
		}
		if (action.type === "plugin.toggle") {
			return await controlRequest(dataDir, {
				command: payload.enabled === false ? "plugin off" : "plugin on",
				name: payload.name,
			});
		}
		if (action.type === "plugin.link") {
			return await controlRequest(dataDir, {
				command: "plugin link",
				folder: payload.folder,
				...(payload.name === undefined ? {} : { name: payload.name }),
			});
		}
		if (action.type === "plugin.unlink") {
			return await controlRequest(dataDir, { command: "plugin unlink", name: payload.name });
		}
		if (action.type === "plugin.remove") {
			return await controlRequest(dataDir, { command: "plugin remove", name: payload.name });
		}
		if (action.type === "tool.switches") {
			const workspace = requiredString(payload, "workspace");
			return await serverFetch(
				dataDir,
				"PATCH",
				`/api/things/workspaces/${encodeURIComponent(workspace)}`,
				{ toolSwitches: payload.switches },
			);
		}
		throw new Error(`unknown control action: ${action.type}`);
	};

	const submit = async (
		body: Record<string, unknown>,
		type: string,
		payload: Record<string, unknown>,
		summary: string,
		ctx: Parameters<HttpRoute>[1],
	): Promise<HttpResponse> => {
		if (body.approved === true) {
			const result = await executeAction({ type, payload }, ctx);
			return { kind: "json", value: { ok: true, approved: true, result: result as JsonValue } };
		}
		const approval = createApproval(type, payload, summary);
		return { kind: "json", value: { approvalRequired: true, approval: approval as unknown as JsonValue } };
	};

	self.contribute(Http, {
		routes: {
			"GET /api/control/plugins": route(async (_request, ctx) => {
				const info = await ctx.get(AppInfo, {});
				return { kind: "json", value: (await controlRequest(info.dataDir.value, { command: "plugin list" })) as JsonValue };
			}),
			"GET /api/control/plugins/updates": route(async (request, ctx) => {
				const info = await ctx.get(AppInfo, {});
				const name = (request.query.get("name") ?? "").trim();
				return {
					kind: "json",
					value: (await controlRequest(info.dataDir.value, {
						command: "plugin updates",
						...(name === "" ? {} : { name }),
					})) as JsonValue,
				};
			}),
			"POST /api/control/plugins/check": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const folder = requiredString(body, "folder");
				const info = await ctx.get(AppInfo, {});
				return {
					kind: "json",
					value: (await controlRequest(info.dataDir.value, { command: "plugin check", folder })) as JsonValue,
				};
			}),
			"POST /api/control/plugins/install": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const source =
					body.source !== undefined && body.source !== null && typeof body.source === "object"
						? body.source
						: body.git !== undefined
							? { kind: "git", git: body.git, ref: body.ref }
							: body.npm !== undefined
								? { kind: "npm", npm: body.npm, version: body.version }
								: undefined;
				if (source === undefined) throw new Error("install needs source or git/npm");
				return await submit(body, "plugin.install", { source }, `Install plugin from ${JSON.stringify(source)}`, ctx);
			}),
			"POST /api/control/plugins/update": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const name = requiredString(body, "name");
				return await submit(
					body,
					"plugin.update",
					{ name, ...(body.source === undefined ? {} : { source: body.source }) },
					`Update plugin ${name}`,
					ctx,
				);
			}),
			"POST /api/control/plugins/rollback": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const name = requiredString(body, "name");
				return await submit(body, "plugin.rollback", { name }, `Roll back plugin ${name}`, ctx);
			}),
			"POST /api/control/plugins/apply": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				return await submit(body, "plugin.apply", {}, "Apply plugin changes", ctx);
			}),
			"POST /api/control/plugins/toggle": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const name = requiredString(body, "name");
				const enabled = body.enabled !== false;
				return await submit(
					body,
					"plugin.toggle",
					{ name, enabled },
					`${enabled ? "Enable" : "Disable"} plugin ${name}`,
					ctx,
				);
			}),
			"POST /api/control/plugins/link": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const folder = requiredString(body, "folder");
				const name = optionalString(body, "name");
				return await submit(
					body,
					"plugin.link",
					{ folder, ...(name === undefined ? {} : { name }) },
					`Link plugin folder ${folder}`,
					ctx,
				);
			}),
			"POST /api/control/plugins/unlink": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const name = requiredString(body, "name");
				return await submit(body, "plugin.unlink", { name }, `Unlink plugin ${name}`, ctx);
			}),
			"POST /api/control/plugins/remove": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const name = requiredString(body, "name");
				return await submit(body, "plugin.remove", { name }, `Remove plugin ${name}`, ctx);
			}),
			"GET /api/extensions": route(async (_request, ctx) => {
				const info = await ctx.get(AppInfo, {});
				return { kind: "json", value: (await controlRequest(info.dataDir.value, { command: "extension list" })) as JsonValue };
			}),
			"GET /api/extensions/marketplace": route(async (_request, ctx) => {
				const info = await ctx.get(AppInfo, {});
				return {
					kind: "json",
					value: (await controlRequest(info.dataDir.value, { command: "extension marketplace" })) as JsonValue,
				};
			}),
			"POST /api/extensions/marketplace": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const url = requiredString(body, "url");
				const info = await ctx.get(AppInfo, {});
				return {
					kind: "json",
					value: (await controlRequest(info.dataDir.value, {
						command: "extension marketplace add",
						url,
						...(optionalString(body, "name") === undefined ? {} : { name: optionalString(body, "name") }),
					})) as JsonValue,
				};
			}),
			"DELETE /api/extensions/marketplace/:id": route(async (request, ctx) => {
				const info = await ctx.get(AppInfo, {});
				return {
					kind: "json",
					value: (await controlRequest(info.dataDir.value, {
						command: "extension marketplace remove",
						id: request.params.id ?? "",
					})) as JsonValue,
				};
			}),
			"POST /api/extensions/install": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const info = await ctx.get(AppInfo, {});
				const payload: Record<string, unknown> = { command: "extension install" };
				if (body.source !== undefined) payload.source = body.source;
				if (typeof body.marketplaceId === "string") payload.marketplaceId = body.marketplaceId;
				if (typeof body.name === "string") payload.name = body.name;
				return { kind: "json", value: (await controlRequest(info.dataDir.value, payload as ControlRequest)) as JsonValue };
			}),
			"POST /api/extensions/toggle": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const info = await ctx.get(AppInfo, {});
				return {
					kind: "json",
					value: (await controlRequest(info.dataDir.value, {
						command: "extension toggle",
						name: requiredString(body, "name"),
						enabled: body.enabled !== false,
					})) as JsonValue,
				};
			}),
			"POST /api/extensions/remove": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const info = await ctx.get(AppInfo, {});
				return {
					kind: "json",
					value: (await controlRequest(info.dataDir.value, {
						command: "extension remove",
						name: requiredString(body, "name"),
					})) as JsonValue,
				};
			}),
			"POST /api/extensions/update": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const info = await ctx.get(AppInfo, {});
				return {
					kind: "json",
					value: (await controlRequest(info.dataDir.value, {
						command: "extension update",
						name: requiredString(body, "name"),
						...(body.source === undefined ? {} : { source: body.source }),
					})) as JsonValue,
				};
			}),
			"POST /api/extensions/rollback": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const info = await ctx.get(AppInfo, {});
				return {
					kind: "json",
					value: (await controlRequest(info.dataDir.value, {
						command: "extension rollback",
						name: requiredString(body, "name"),
					})) as JsonValue,
				};
			}),
			"GET /api/control/actions": route(async () => ({
				kind: "json",
				value: {
					actions: [...approvals.values()].filter((action) => action.status === "pending"),
				},
			})),
			"POST /api/control/actions/:id/approve": route(async (request, ctx) => {
				const approval = approvals.get(request.params.id ?? "");
				if (approval === undefined) throw statusError("not found", 404);
				if (approval.status !== "pending") throw new Error(`approval is already ${approval.status}`);
				approval.status = "approved";
				const result = await executeAction(
					{ type: approval.type, payload: approval.payload as unknown as Record<string, unknown> },
					ctx,
				);
				return {
					kind: "json",
					value: { ok: true, approval: approval as unknown as JsonValue, result: result as JsonValue },
				};
			}),
			"POST /api/control/actions/:id/deny": route(async (request) => {
				const approval = approvals.get(request.params.id ?? "");
				if (approval === undefined) throw statusError("not found", 404);
				if (approval.status !== "pending") throw new Error(`approval is already ${approval.status}`);
				approval.status = "denied";
				return { kind: "json", value: { ok: true, approval: approval as unknown as JsonValue } };
			}),
			"POST /api/control/tool-switches": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const workspace = requiredString(body, "workspace");
				if (body.switches === null || typeof body.switches !== "object" || Array.isArray(body.switches)) {
					throw new Error("switches must be an object of booleans");
				}
				return await submit(
					body,
					"tool.switches",
					{ workspace, switches: body.switches },
					`Change tool switches for workspace ${workspace}`,
					ctx,
				);
			}),
			"GET /api/control/reach": route(async (_request, ctx) => {
				const info = await ctx.get(AppInfo, {});
				return { kind: "json", value: (await controlRequest(info.dataDir.value, { command: "reach status" })) as JsonValue };
			}),
			"POST /api/control/reach/on": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const provider = requiredString(body, "provider");
				if (provider !== "tailscale" && provider !== "cloudflare") throw new Error("provider must be tailscale or cloudflare");
				const info = await ctx.get(AppInfo, {});
				const requestBody: Record<string, unknown> = { command: "reach on", provider };
				if (body.mode === "serve" || body.mode === "funnel") requestBody.mode = body.mode;
				if (typeof body.token === "string" && body.token !== "") requestBody.token = body.token;
				if (typeof body.hostname === "string" && body.hostname !== "") requestBody.hostname = body.hostname;
				if (body.quick === true) requestBody.quick = true;
				return { kind: "json", value: (await controlRequest(info.dataDir.value, requestBody as ControlRequest)) as JsonValue };
			}),
			"POST /api/control/reach/off": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const provider = requiredString(body, "provider");
				if (provider !== "tailscale" && provider !== "cloudflare") throw new Error("provider must be tailscale or cloudflare");
				const info = await ctx.get(AppInfo, {});
				return {
					kind: "json",
					value: (await controlRequest(info.dataDir.value, { command: "reach off", provider })) as JsonValue,
				};
			}),
			"GET /api/control/tools/list": route(async () => ({
				kind: "json",
				value: { tools: TOOL_CATALOG, approvals: ["approve", "deny"] } as unknown as JsonValue,
			})),
			"GET /api/control/docs": route(async () => {
				const markdown = await readFile(pluginFile("README.md"), "utf8");
				return { kind: "json", value: { markdown } };
			}),
			"GET /api/control/docs/recipes": route(async () => {
				const markdown = await readFile(pluginFile("recipes.md"), "utf8");
				return { kind: "json", value: { markdown } };
			}),
			"POST /api/control/tools/widget.create": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const info = await ctx.get(AppInfo, {});
				const result = await serverFetch(info.dataDir.value, "POST", "/api/widgets", {
					workspace: requiredString(body, "workspace"),
					name: requiredString(body, "name"),
					html: requiredString(body, "html"),
				});
				return { kind: "json", value: result as JsonValue };
			}),
			"POST /api/control/tools/widget.write": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const widget = requiredString(body, "widget");
				const info = await ctx.get(AppInfo, {});
				const result = await serverFetch(info.dataDir.value, "PUT", `/api/widgets/${encodeURIComponent(widget)}`, {
					...(body.html === undefined ? {} : { html: body.html }),
					...(body.edits === undefined ? {} : { edits: body.edits }),
					...(body.name === undefined ? {} : { name: body.name }),
				});
				return { kind: "json", value: result as JsonValue };
			}),
			"GET /api/control/tools/widget.read": route(async (request, ctx) => {
				const widget = request.query.get("widget");
				if (widget === null || widget === "") throw new Error("widget query parameter required");
				const version = request.query.get("version");
				const info = await ctx.get(AppInfo, {});
				const suffix = version === null || version === "" ? "" : `?version=${encodeURIComponent(version)}`;
				const result = await serverFetch(
					info.dataDir.value,
					"GET",
					`/api/widgets/${encodeURIComponent(widget)}${suffix}`,
				);
				return { kind: "json", value: result as JsonValue };
			}),
			"POST /api/control/tools/widget.state": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const widget = requiredString(body, "widget");
				const info = await ctx.get(AppInfo, {});
				const result = await serverFetch(
					info.dataDir.value,
					"POST",
					`/api/widgets/${encodeURIComponent(widget)}/state`,
					{ ops: body.ops },
				);
				return { kind: "json", value: result as JsonValue };
			}),
			"POST /api/control/tools/canvas.create": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const info = await ctx.get(AppInfo, {});
				const result = await serverFetch(info.dataDir.value, "POST", "/api/canvases", {
					workspace: requiredString(body, "workspace"),
					name: requiredString(body, "name"),
					...(body.state === undefined ? {} : { state: body.state }),
				});
				return { kind: "json", value: result as JsonValue };
			}),
			"POST /api/control/tools/canvas.update": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const canvas = requiredString(body, "canvas");
				const info = await ctx.get(AppInfo, {});
				const result = await serverFetch(
					info.dataDir.value,
					"PUT",
					`/api/canvases/${encodeURIComponent(canvas)}`,
					{
						...(body.name === undefined ? {} : { name: body.name }),
						...(body.state === undefined ? {} : { state: body.state }),
						...(body.ops === undefined ? {} : { ops: body.ops }),
						...(body.baseRevision === undefined ? {} : { baseRevision: body.baseRevision }),
					},
				);
				return { kind: "json", value: result as JsonValue };
			}),
			"GET /api/control/tools/canvas.read": route(async (request, ctx) => {
				const canvas = request.query.get("canvas");
				if (canvas === null || canvas === "") throw new Error("canvas query parameter required");
				const info = await ctx.get(AppInfo, {});
				const result = await serverFetch(
					info.dataDir.value,
					"GET",
					`/api/canvases/${encodeURIComponent(canvas)}`,
				);
				return { kind: "json", value: result as JsonValue };
			}),
			"POST /api/control/tools/document.create": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const info = await ctx.get(AppInfo, {});
				const result = await serverFetch(info.dataDir.value, "POST", "/api/documents", {
					workspace: requiredString(body, "workspace"),
					name: requiredString(body, "name"),
					...(body.text === undefined ? {} : { text: body.text }),
				});
				return { kind: "json", value: result as JsonValue };
			}),
			"POST /api/control/tools/document.update": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const documentId = requiredString(body, "document");
				const info = await ctx.get(AppInfo, {});
				const result = await serverFetch(
					info.dataDir.value,
					"PUT",
					`/api/documents/${encodeURIComponent(documentId)}`,
					{
						...(body.name === undefined ? {} : { name: body.name }),
						...(body.text === undefined ? {} : { text: body.text }),
						...(body.edits === undefined ? {} : { edits: body.edits }),
						...(body.baseRevision === undefined ? {} : { baseRevision: body.baseRevision }),
					},
				);
				return { kind: "json", value: result as JsonValue };
			}),
			"GET /api/control/tools/document.read": route(async (request, ctx) => {
				const documentId = request.query.get("document");
				if (documentId === null || documentId === "") throw new Error("document query parameter required");
				const info = await ctx.get(AppInfo, {});
				const result = await serverFetch(
					info.dataDir.value,
					"GET",
					`/api/documents/${encodeURIComponent(documentId)}`,
				);
				return { kind: "json", value: result as JsonValue };
			}),
			"POST /api/control/tools/document.comment": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const documentId = requiredString(body, "document");
				const info = await ctx.get(AppInfo, {});
				const result = await serverFetch(
					info.dataDir.value,
					"POST",
					`/api/documents/${encodeURIComponent(documentId)}/comments`,
					{
						body: requiredString(body, "body"),
						...(body.anchor === undefined ? {} : { anchor: body.anchor }),
						...(body.author === undefined ? {} : { author: body.author }),
					},
				);
				return { kind: "json", value: result as JsonValue };
			}),
		},
	});
});
