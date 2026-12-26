// Fork feature migration catalogue: the desktop fork features to move into built-in/optional plugins in value order,
// plus owner-controlled optional feature switches persisted at `<dataDir>/features.json`. The coding app itself stays
// a built-in plugin.

import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AppInfo, defineFacet, type JsonValue } from "@earendil-works/a-coder-platform/v1";
import { Http, type HttpRoute, type HttpResponse } from "@earendil-works/a-coder-platform/v1/server";

const MIGRATED = new Set<string>(["review", "files", "browser", "terminal", "office", "learn", "cron", "voice", "ide", "workflows"]);

const CATALOG = [
	{ id: "review", title: "Review & VCS", order: 10, target: "plugin" },
	{ id: "files", title: "Files", order: 20, target: "plugin" },
	{ id: "browser", title: "Browser", order: 30, target: "plugin" },
	{ id: "terminal", title: "Terminal", order: 40, target: "plugin" },
	{ id: "office", title: "Office", order: 50, target: "plugin" },
	{ id: "learn", title: "Learn", order: 60, target: "plugin" },
	{ id: "cron", title: "Scheduled jobs", order: 70, target: "plugin" },
	{ id: "voice", title: "Voice", order: 80, target: "plugin" },
	{ id: "ide", title: "IDE workspace", order: 90, target: "plugin" },
	{ id: "workflows", title: "Workflows & playbooks", order: 100, target: "plugin" },
] as const;

type FeatureState = { readonly enabled: Record<string, boolean> };

function bodyObject(value: unknown): Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("expected a JSON object");
	return value as Record<string, unknown>;
}
function statusError(message: string, status: number): Error {
	return Object.assign(new Error(message), { status });
}
async function readState(dataDir: string): Promise<FeatureState> {
	try {
		const parsed: unknown = JSON.parse(await readFile(join(dataDir, "features.json"), "utf8"));
		if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
			const enabled = (parsed as { readonly enabled?: unknown }).enabled;
			if (enabled !== null && typeof enabled === "object" && !Array.isArray(enabled)) {
				return { enabled: enabled as Record<string, boolean> };
			}
		}
	} catch {
		// defaults: every feature enabled
	}
	return { enabled: {} };
}
async function writeState(dataDir: string, state: FeatureState): Promise<void> {
	const path = join(dataDir, "features.json");
	const temp = `${path}.${process.pid}.tmp`;
	await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
	await rename(temp, path);
}
function route(handler: (request: Parameters<HttpRoute>[0], ctx: Parameters<HttpRoute>[1]) => Promise<HttpResponse>): HttpRoute {
	return async (request, ctx) => {
		try {
			return await handler(request, ctx);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			const explicit =
				typeof (error as { readonly status?: unknown } | null)?.status === "number"
					? (error as { readonly status: number }).status
					: undefined;
			return { kind: "error", status: explicit ?? 400, message };
		}
	};
}

export default defineFacet((_host, self) => {
	const dataDirOf = async (ctx: Parameters<HttpRoute>[1]): Promise<string> => (await ctx.get(AppInfo, {})).dataDir.value;
	self.contribute(Http, {
		routes: {
			"GET /api/features": route(async (_request, ctx) => {
				const state = await readState(await dataDirOf(ctx));
				const features = CATALOG.map((feature) => ({
					...feature,
					enabled: state.enabled[feature.id] ?? true,
					status: MIGRATED.has(feature.id) ? "plugin" : "desktop-builtin",
					migrated: MIGRATED.has(feature.id),
				}));
				return { kind: "json", value: { features } as unknown as JsonValue };
			}),
			"PUT /api/features/:id": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				if (typeof body.enabled !== "boolean") throw new Error("enabled must be a boolean");
				const id = request.params.id ?? "";
				const feature = CATALOG.find((entry) => entry.id === id);
				if (feature === undefined) throw statusError("not found", 404);
				const dataDir = await dataDirOf(ctx);
				const state = await readState(dataDir);
				await writeState(dataDir, { enabled: { ...state.enabled, [id]: body.enabled } });
				const updated = {
					...feature,
					enabled: body.enabled,
					status: MIGRATED.has(feature.id) ? "plugin" : "desktop-builtin",
					migrated: MIGRATED.has(feature.id),
				};
				return { kind: "json", value: { feature: updated } as unknown as JsonValue };
			}),
		},
	});
});
