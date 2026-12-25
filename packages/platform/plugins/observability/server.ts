// Server diagnostics: process/app status, the last apply record, platform log tails, diagnostics bundle export, and an
// explicitly opt-in local telemetry buffer (`telemetry.json`, events under `<dataDir>/telemetry/`). Nothing is sent
// anywhere; the buffer exists only when the owner enables telemetry.

import { appendFile, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AppInfo, defineFacet, type JsonValue } from "@earendil-works/a-coder-platform/v1";
import { Http, type HttpRoute, type HttpResponse } from "@earendil-works/a-coder-platform/v1/server";

type TelemetryConfig = { readonly enabled: boolean; readonly updatedAt: number };

function bodyObject(value: unknown): Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("expected a JSON object");
	return value as Record<string, unknown>;
}

function route(
	handler: (request: Parameters<HttpRoute>[0], ctx: Parameters<HttpRoute>[1]) => Promise<HttpResponse>,
): HttpRoute {
	return async (request, ctx) => {
		try {
			return await handler(request, ctx);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return { kind: "error", status: 400, message };
		}
	};
}

async function readTelemetryConfig(dataDir: string): Promise<TelemetryConfig> {
	try {
		const parsed: unknown = JSON.parse(await readFile(join(dataDir, "telemetry.json"), "utf8"));
		if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
			const record = parsed as { readonly enabled?: unknown; readonly updatedAt?: unknown };
			return {
				enabled: record.enabled === true,
				updatedAt: typeof record.updatedAt === "number" ? record.updatedAt : 0,
			};
		}
	} catch {
		// opt-in default: disabled
	}
	return { enabled: false, updatedAt: 0 };
}

async function readLastApply(dataDir: string): Promise<unknown> {
	try {
		return JSON.parse(await readFile(join(dataDir, "server", "last-apply.json"), "utf8"));
	} catch {
		return null;
	}
}

async function readLogTail(dataDir: string, maxLines: number): Promise<{ lines: string[]; files: { name: string; size: number; updatedAt: number }[] }> {
	const dir = join(dataDir, "logs");
	let names: string[] = [];
	try {
		names = (await readdir(dir)).filter((name) => name.endsWith(".log")).sort();
	} catch {
		return { lines: [], files: [] };
	}
	const files: { name: string; size: number; updatedAt: number }[] = [];
	const all: string[] = [];
	for (const name of names) {
		const path = join(dir, name);
		try {
			const info = await stat(path);
			files.push({ name, size: info.size, updatedAt: info.mtimeMs });
			const text = await readFile(path, "utf8");
			const lines = text.split("\n").filter((line) => line !== "");
			for (const line of lines) all.push(line);
		} catch {
			// log went away
		}
	}
	return { lines: all.slice(-maxLines), files };
}

async function readTelemetryLines(dataDir: string, maxLines: number): Promise<string[]> {
	try {
		const text = await readFile(join(dataDir, "telemetry", "events.jsonl"), "utf8");
		return text.split("\n").filter((line) => line !== "").slice(-maxLines);
	} catch {
		return [];
	}
}

function linesParam(value: string | null, fallback = 200): number {
	if (value === null || !/^\d+$/.test(value)) return fallback;
	return Math.min(2000, Math.max(1, Number(value)));
}

export default defineFacet((_host, self) => {
	const buildStatus = async (ctx: Parameters<HttpRoute>[1]): Promise<Record<string, unknown>> => {
		const info = await ctx.get(AppInfo, {});
		const telemetry = await readTelemetryConfig(info.dataDir.value);
		const logs = await readLogTail(info.dataDir.value, 1);
		return {
			app: { name: info.name.value, version: info.version.value },
			process: {
				pid: process.pid,
				node: process.version,
				platform: process.platform,
				arch: process.arch,
				uptimeSec: Math.round(process.uptime()),
				memory: { rss: process.memoryUsage().rss, heapUsed: process.memoryUsage().heapUsed },
			},
			dataDir: info.dataDir.value,
			lastApply: await readLastApply(info.dataDir.value),
			telemetry: { enabled: telemetry.enabled, updatedAt: telemetry.updatedAt },
			logs: { files: logs.files.length },
		};
	};

	const buildDiagnostics = async (ctx: Parameters<HttpRoute>[1]): Promise<Record<string, unknown>> => {
		const info = await ctx.get(AppInfo, {});
		const logs = await readLogTail(info.dataDir.value, 300);
		const telemetry = await readTelemetryConfig(info.dataDir.value);
		const generatedAt = Date.now();
		return {
			generatedAt,
			status: await buildStatus(ctx),
			logs: logs.lines,
			logFiles: logs.files,
			lastApply: await readLastApply(info.dataDir.value),
			telemetry: {
				enabled: telemetry.enabled,
				recentEvents: await readTelemetryLines(info.dataDir.value, 100),
			},
		};
	};

	self.contribute(Http, {
		routes: {
			"GET /api/observability/status": route(async (_request, ctx) => ({
				kind: "json",
				value: (await buildStatus(ctx)) as unknown as JsonValue,
			})),
			"GET /api/observability/applies": route(async (_request, ctx) => {
				const info = await ctx.get(AppInfo, {});
				const logs = await readLogTail(info.dataDir.value, 1000);
				const applyLines = logs.lines.filter((line) => line.includes("apply"));
				return {
					kind: "json",
					value: { lastApply: await readLastApply(info.dataDir.value), applyLines } as unknown as JsonValue,
				};
			}),
			"GET /api/observability/logs": route(async (request, ctx) => {
				const info = await ctx.get(AppInfo, {});
				const lines = linesParam(request.query.get("lines"));
				const tail = await readLogTail(info.dataDir.value, lines);
				return { kind: "json", value: { lines: tail.lines, files: tail.files } };
			}),
			"GET /api/observability/diagnostics": route(async (_request, ctx) => ({
				kind: "json",
				value: (await buildDiagnostics(ctx)) as unknown as JsonValue,
			})),
			"POST /api/observability/diagnostics/export": route(async (_request, ctx) => {
				const info = await ctx.get(AppInfo, {});
				const bundle = await buildDiagnostics(ctx);
				const generatedAt = typeof bundle.generatedAt === "number" ? bundle.generatedAt : Date.now();
				const dir = join(info.dataDir.value, "diagnostics");
				await mkdir(dir, { recursive: true, mode: 0o700 });
				const file = join(dir, `diagnostics-${new Date(generatedAt).toISOString().replace(/[:.]/g, "-")}.json`);
				const text = `${JSON.stringify(bundle, null, 2)}\n`;
				await writeFile(file, text, { mode: 0o600 });
				return {
					kind: "json",
					value: { file, bytes: Buffer.byteLength(text, "utf8"), generatedAt },
				};
			}),
			"GET /api/observability/telemetry": route(async (_request, ctx) => {
				const info = await ctx.get(AppInfo, {});
				const config = await readTelemetryConfig(info.dataDir.value);
				return { kind: "json", value: { enabled: config.enabled, updatedAt: config.updatedAt } };
			}),
			"PUT /api/observability/telemetry": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				if (typeof body.enabled !== "boolean") throw new Error("enabled must be a boolean");
				const info = await ctx.get(AppInfo, {});
				const config: TelemetryConfig = { enabled: body.enabled, updatedAt: Date.now() };
				await writeFile(join(info.dataDir.value, "telemetry.json"), `${JSON.stringify(config, null, 2)}\n`, {
					mode: 0o600,
				});
				return { kind: "json", value: config };
			}),
			"POST /api/observability/telemetry/events": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				if (typeof body.event !== "string" || body.event.trim() === "" || body.event.length > 120) {
					throw new Error("event must be 1-120 characters");
				}
				const properties = body.properties === undefined ? {} : body.properties;
				if (properties === null || typeof properties !== "object" || Array.isArray(properties)) {
					throw new Error("properties must be a JSON object");
				}
				const propertiesJson = JSON.stringify(properties);
				if (propertiesJson.length > 16 * 1024) throw new Error("properties are too large");
				const info = await ctx.get(AppInfo, {});
				const config = await readTelemetryConfig(info.dataDir.value);
				if (!config.enabled) {
					return { kind: "json", value: { accepted: false, reason: "telemetry disabled" } as unknown as JsonValue };
				}
				const at = Date.now();
				const dir = join(info.dataDir.value, "telemetry");
				await mkdir(dir, { recursive: true, mode: 0o700 });
				await appendFile(
					join(dir, "events.jsonl"),
					`${JSON.stringify({ at, event: body.event.trim(), properties })}\n`,
					{ mode: 0o600 },
				);
				return { kind: "json", value: { accepted: true, event: body.event.trim(), at } as unknown as JsonValue };
			}),
			"GET /api/observability/telemetry/events": route(async (request, ctx) => {
				const info = await ctx.get(AppInfo, {});
				const config = await readTelemetryConfig(info.dataDir.value);
				const lines = await readTelemetryLines(info.dataDir.value, linesParam(request.query.get("lines"), 100));
				const events: unknown[] = [];
				for (const line of lines) {
					try {
						events.push(JSON.parse(line));
					} catch {
						// ignore corrupt line
					}
				}
				return { kind: "json", value: { enabled: config.enabled, events } as unknown as JsonValue };
			}),
		},
	});
});
