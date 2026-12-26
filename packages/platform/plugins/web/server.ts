// Serves the published plugin web facet manifest and scripts to the desktop renderer (owner authenticated, like the
// session routes). The platform server writes these files through its `web` rollout step.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { AppInfo, defineFacet, type JsonValue } from "@earendil-works/a-coder-platform/v1";
import { Http, type HttpRoute, type HttpResponse } from "@earendil-works/a-coder-platform/v1/server";

function safePart(value: string): boolean {
	return /^[A-Za-z0-9._@-]+$/.test(value) && !value.includes("..");
}

function route(
	handler: (request: Parameters<HttpRoute>[0], ctx: Parameters<HttpRoute>[1]) => Promise<HttpResponse>,
): HttpRoute {
	return async (request, ctx) => {
		try {
			return await handler(request, ctx);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			const status = message === "denied" ? 403 : message === "not found" ? 404 : 400;
			return { kind: "error", status, message };
		}
	};
}

export default defineFacet((_host, self) => {
	self.contribute(Http, {
		routes: {
			"GET /api/web/facets": route(async (_request, ctx) => {
				const info = await ctx.get(AppInfo, {});
				const path = join(info.dataDir.value, "server", "web-facets", "manifest.json");
				let parsed: unknown;
				try {
					parsed = JSON.parse(await readFile(path, "utf8"));
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code === "ENOENT") {
						return { kind: "json", value: { version: "empty", plugins: [] } };
					}
					throw error;
				}
				return { kind: "json", value: parsed as JsonValue };
			}),
			"GET /api/web/facets/:name/:digest": route(async (request, ctx) => {
				const name = request.params.name ?? "";
				const digest = request.params.digest ?? "";
				if (!safePart(name) || !/^[a-f0-9]{8,128}$/.test(digest)) throw new Error("not found");
				const info = await ctx.get(AppInfo, {});
				const dir = join(info.dataDir.value, "server", "web-facets");
				const file = join(dir, `${encodeURIComponent(name).replace(/%/g, "_")}-${digest}.js`);
				let source: string;
				try {
					source = await readFile(file, "utf8");
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error("not found");
					throw error;
				}
				return { kind: "json", value: { name, digest, source } };
			}),
		},
	});
});
