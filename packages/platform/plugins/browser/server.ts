// Browser plugin server facet: read the CLI browser preferences (link target) for web/PWA page hosts that cannot
// call the desktop settings command.

import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { defineFacet, type JsonValue } from "@earendil-works/a-coder-platform/v1";
import { Http, type HttpResponse, type HttpRoute } from "@earendil-works/a-coder-platform/v1/server";

function agentDir(): string {
	const env = process.env.A_CODER_CLI_CODING_AGENT_DIR;
	if (env !== undefined && env.trim() !== "") return env;
	return join(homedir(), ".a-coder", "cli", "agent");
}

function route(
	handler: (request: Parameters<HttpRoute>[0], ctx: Parameters<HttpRoute>[1]) => Promise<HttpResponse>,
): HttpRoute {
	return async (request, ctx) => {
		try {
			return await handler(request, ctx);
		} catch (error) {
			return { kind: "error", status: 400, message: error instanceof Error ? error.message : String(error) };
		}
	};
}

export default defineFacet((_host, self) => {
	self.contribute(Http, {
		routes: {
			"GET /api/browser/settings": route(async () => {
				let browser: Record<string, unknown> = {};
				try {
					const parsed: unknown = JSON.parse(await readFile(join(agentDir(), "settings.json"), "utf8"));
					if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
						const value = (parsed as { readonly browser?: unknown }).browser;
						if (value !== null && typeof value === "object" && !Array.isArray(value)) {
							browser = value as Record<string, unknown>;
						}
					}
				} catch {
					// Missing or malformed settings keep defaults.
				}
				return { kind: "json", value: { browser } as unknown as JsonValue };
			}),
		},
	});
});
