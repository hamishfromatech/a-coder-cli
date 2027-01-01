// The Scheduled jobs plugin's server facet: cron jobs live as `acoder.cron.job` things, runs and revisions live in
// the platform cron state file, and run-now executes a durable session worker just like the scheduler.

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { basename, join } from "node:path";
import {
	AppInfo,
	defineFacet,
	getSessionAdmin,
	type JsonValue,
	SessionConversation,
	type ThingRow,
	Things,
	type WorkspaceRow,
} from "@earendil-works/a-coder-platform/v1";
import {
	buildScheduledPrompt,
	type CronRevisionConfig,
	type CronRun,
	CronStateStore,
	CRON_JOB_KIND,
	describeSchedule,
	Http,
	type HttpRoute,
	type HttpResponse,
	nextRunAt,
	parseCronJob,
	parseCronSchedule,
} from "@earendil-works/a-coder-platform/v1/server";

type CronJob = {
	readonly id: string;
	readonly name: string;
	readonly prompt: string;
	readonly schedule: NonNullable<ReturnType<typeof parseCronSchedule>>;
	readonly enabled: boolean;
	readonly cwd: string;
	readonly createdAt: number;
	readonly lastRunAt?: number;
	readonly nextRunAt?: number;
	readonly lastStatus?: string;
	readonly lastError?: string;
	readonly sessionFile?: string;
	readonly lastGitHead?: string;
	readonly lastTriage?: unknown;
	readonly concurrencyPolicy?: string;
	readonly catchUpPolicy?: string;
	readonly variables?: readonly { readonly name: string; readonly value: string }[];
	readonly isolated?: boolean;
	readonly env?: unknown;
	readonly revision?: number;
	/** The session this job is a trigger on: runs go there, not to a session of their own. */
	readonly sessionId?: string;
};

function route(
	handler: (request: Parameters<HttpRoute>[0], ctx: Parameters<HttpRoute>[1]) => Promise<HttpResponse>,
): HttpRoute {
	return async (request, ctx) => {
		try {
			return await handler(request, ctx);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			const status = message === "denied" ? 403 : message.includes("not found") ? 404 : 400;
			return { kind: "error", status, message };
		}
	};
}

function bodyObject(value: unknown): Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		throw new Error("expected a JSON object");
	}
	return value as Record<string, unknown>;
}

function optionalString(body: Record<string, unknown>, key: string): string | undefined {
	const value = body[key];
	if (value === undefined) return undefined;
	if (typeof value !== "string") throw new Error(`${key} must be a string`);
	return value;
}

function rawOf(row: ThingRow): Record<string, unknown> {
	try {
		const parsed: unknown = JSON.parse(row.data);
		if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
			return parsed as Record<string, unknown>;
		}
	} catch {
		// handled by parseCronJob
	}
	return {};
}

function jobFromRow(row: ThingRow): CronJob {
	const raw = rawOf(row);
	const parsed = parseCronJob(row.data);
	const schedule = parsed?.schedule ?? parseCronSchedule(raw.schedule) ?? { kind: "every" as const, minutes: 60 };
	const variables = Array.isArray(raw.variables)
		? raw.variables.filter(
				(entry): entry is { readonly name: string; readonly value: string } =>
					entry !== null &&
					typeof entry === "object" &&
					typeof (entry as { name?: unknown }).name === "string" &&
					typeof (entry as { value?: unknown }).value === "string",
			)
		: undefined;
	return {
		id: row.id,
		name: row.name,
		prompt: typeof raw.prompt === "string" ? raw.prompt : "",
		schedule,
		enabled: raw.enabled !== false,
		cwd: typeof raw.cwd === "string" ? raw.cwd : "",
		createdAt: row.createdAt,
		...(typeof raw.lastRunAt === "number" ? { lastRunAt: raw.lastRunAt } : {}),
		...(typeof raw.nextRunAt === "number" ? { nextRunAt: raw.nextRunAt } : {}),
		...(typeof raw.lastStatus === "string" ? { lastStatus: raw.lastStatus } : {}),
		...(typeof raw.lastError === "string" ? { lastError: raw.lastError } : {}),
		...(typeof raw.lastSessionFile === "string" ? { sessionFile: raw.lastSessionFile } : {}),
		...(typeof raw.lastGitHead === "string" ? { lastGitHead: raw.lastGitHead } : {}),
		...(raw.lastTriage === undefined ? {} : { lastTriage: raw.lastTriage }),
		...(typeof raw.concurrencyPolicy === "string" ? { concurrencyPolicy: raw.concurrencyPolicy } : {}),
		...(typeof raw.catchUpPolicy === "string" ? { catchUpPolicy: raw.catchUpPolicy } : {}),
		...(variables === undefined ? {} : { variables }),
		...(typeof raw.isolated === "boolean" ? { isolated: raw.isolated } : {}),
		...(raw.env === undefined ? {} : { env: raw.env }),
		...(typeof raw.revision === "number" ? { revision: raw.revision } : { revision: 1 }),
		...(typeof raw.sessionId === "string" && raw.sessionId.trim() !== "" ? { sessionId: raw.sessionId.trim() } : {}),
	};
}

function revisionConfig(job: CronJob): CronRevisionConfig {
	return {
		name: job.name,
		prompt: job.prompt,
		schedule: job.schedule,
		enabled: job.enabled,
		...(job.concurrencyPolicy === undefined ? {} : { concurrencyPolicy: job.concurrencyPolicy }),
		...(job.catchUpPolicy === undefined ? {} : { catchUpPolicy: job.catchUpPolicy }),
		...(job.variables === undefined ? {} : { variables: job.variables }),
		...(job.isolated === undefined ? {} : { isolated: job.isolated }),
		...(job.env === undefined ? {} : { env: job.env }),
	};
}

async function listJobs(things: {
	listWorkspaces(
		query: { includeArchived: boolean },
		ctx: Parameters<HttpRoute>[1],
	): Promise<WorkspaceRow[]>;
	listThings(
		query: { workspace: string; includeHidden: boolean },
		ctx: Parameters<HttpRoute>[1],
	): Promise<ThingRow[]>;
}, ctx: Parameters<HttpRoute>[1]): Promise<CronJob[]> {
	const jobs: CronJob[] = [];
	for (const workspace of await things.listWorkspaces({ includeArchived: true }, ctx)) {
		const rows = await things.listThings({ workspace: workspace.id, includeHidden: true }, ctx).catch(() => []);
		for (const row of rows) {
			if (row.kind === CRON_JOB_KIND) jobs.push(jobFromRow(row));
		}
	}
	return jobs.sort((a, b) => (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity) || a.createdAt - b.createdAt);
}

async function ensureWorkspace(
	things: {
		listWorkspaces(
			query: { includeArchived: boolean },
			ctx: Parameters<HttpRoute>[1],
		): Promise<WorkspaceRow[]>;
		createWorkspace(
			input: { kind: string; name: string; private: boolean; cwd: string },
			ctx: Parameters<HttpRoute>[1],
		): Promise<string>;
	},
	cwd: string,
	ctx: Parameters<HttpRoute>[1],
): Promise<string> {
	for (const workspace of await things.listWorkspaces({ includeArchived: true }, ctx)) {
		if (workspace.kind === "acoder.coding.project" && (workspace.cwd ?? "") === cwd) return workspace.id;
	}
	return await things.createWorkspace(
		{ kind: "acoder.coding.project", name: cwd === "" ? "Office" : basename(cwd) || cwd, private: false, cwd },
		ctx,
	);
}

function validateJobInput(body: Record<string, unknown>, current?: CronJob): {
	readonly name: string;
	readonly prompt: string;
	readonly schedule: NonNullable<ReturnType<typeof parseCronSchedule>>;
	readonly enabled: boolean;
	readonly cwd: string;
	readonly concurrencyPolicy: string;
	readonly catchUpPolicy: string;
	readonly variables: readonly { readonly name: string; readonly value: string }[];
	readonly isolated: boolean;
	readonly env?: unknown;
	readonly sessionId?: string;
} {
	const name = (optionalString(body, "name") ?? current?.name ?? "").trim();
	const prompt = (optionalString(body, "prompt") ?? current?.prompt ?? "").trim();
	if (name === "") throw new Error("Cron job needs a name");
	if (prompt === "") throw new Error("Cron job needs a prompt");
	const scheduleRaw = body.schedule ?? current?.schedule;
	const schedule = parseCronSchedule(scheduleRaw);
	if (schedule === undefined) throw new Error("Invalid cron schedule");
	const variablesRaw = body.variables ?? current?.variables ?? [];
	if (!Array.isArray(variablesRaw)) throw new Error("variables must be an array");
	const variables: { name: string; value: string }[] = [];
	for (const entry of variablesRaw) {
		if (
			entry === null ||
			typeof entry !== "object" ||
			typeof (entry as { name?: unknown }).name !== "string" ||
			typeof (entry as { value?: unknown }).value !== "string"
		) {
			throw new Error("Each variable needs a name and a string value");
		}
		variables.push({
			name: (entry as { name: string }).name.trim(),
			value: (entry as { value: string }).value,
		});
	}
	const concurrencyRaw = body.concurrencyPolicy ?? current?.concurrencyPolicy ?? "coalesce_if_active";
	if (
		concurrencyRaw !== "skip_if_active" &&
		concurrencyRaw !== "coalesce_if_active" &&
		concurrencyRaw !== "always_enqueue"
	) {
		throw new Error("Unknown concurrency policy");
	}
	const catchUpRaw = body.catchUpPolicy ?? current?.catchUpPolicy ?? "run_once";
	if (catchUpRaw !== "run_once" && catchUpRaw !== "skip_missed") throw new Error("Unknown catch-up policy");
	const cwd = (optionalString(body, "cwd") ?? current?.cwd ?? "").trim();
	const sessionRaw = optionalString(body, "sessionId") ?? current?.sessionId;
	const sessionId = sessionRaw === undefined ? undefined : sessionRaw.trim();
	return {
		name,
		prompt,
		schedule,
		enabled: body.enabled === undefined ? (current?.enabled ?? true) : body.enabled === true,
		cwd,
		concurrencyPolicy: concurrencyRaw,
		catchUpPolicy: catchUpRaw,
		variables,
		isolated: body.isolated === undefined ? (current?.isolated ?? true) : body.isolated === true,
		...(body.env !== undefined
			? { env: body.env }
			: current?.env !== undefined
				? { env: current.env }
				: {}),
		...(sessionId === undefined || sessionId === "" ? {} : { sessionId }),
	};
}

function interpolate(prompt: string, job: CronJob, extra: Record<string, string> = {}): string {
	const values = new Map(job.variables?.map((entry) => [entry.name, entry.value]) ?? []);
	for (const [key, value] of Object.entries(extra)) values.set(key, value);
	return prompt.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g, (match, name: string) =>
		values.has(name) ? values.get(name)! : match,
	);
}

function sessionFilePath(dataDir: string, sessionId: string): string {
	return join(dataDir, "sessions", `${encodeURIComponent(sessionId).replace(/%/g, "_")}.jsonl`);
}

function openWithShell(path: string): void {
	if (process.platform === "darwin") spawn("open", [path], { detached: true, stdio: "ignore" }).unref();
	else if (process.platform === "win32") spawn("cmd", ["/c", "start", "", path], { detached: true, stdio: "ignore" }).unref();
	else spawn("xdg-open", [path], { detached: true, stdio: "ignore" }).unref();
}

export default defineFacet((_host, self) => {
	self.contribute(Http, {
		routes: {
			"POST /api/cron/open-path": route(async (request) => {
				const body = (await request.json()) as { readonly path?: unknown };
				if (typeof body?.path !== "string" || body.path.trim() === "") throw new Error("path is required");
				openWithShell(body.path);
				return { kind: "json", value: { ok: true } };
			}),
			"GET /api/cron/jobs": route(async (_request, ctx) => {
				const things = await ctx.get(Things, {});
				const jobs = await listJobs(things, ctx);
				things.release();
				return { kind: "json", value: { jobs } as unknown as JsonValue };
			}),
			"POST /api/cron/jobs": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const inputBody = body.job !== undefined ? bodyObject(body.job) : body;
				const input = validateJobInput(inputBody);
				const things = await ctx.get(Things, {});
				try {
					const workspace = await ensureWorkspace(things, input.cwd, ctx);
					const now = Date.now();
					const next = input.enabled ? nextRunAt(input.schedule, now) : undefined;
					const raw = {
						name: input.name,
						prompt: input.prompt,
						schedule: input.schedule,
						enabled: input.enabled,
						cwd: input.cwd,
						createdAt: now,
						concurrencyPolicy: input.concurrencyPolicy,
						catchUpPolicy: input.catchUpPolicy,
						variables: input.variables,
						isolated: input.isolated,
						...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
						...(input.env === undefined ? {} : { env: input.env }),
						...(next === undefined ? {} : { nextRunAt: next }),
						revision: 1,
					};
					const id = await things.createThing(
						{ workspace, kind: CRON_JOB_KIND, name: input.name, data: JSON.stringify(raw) },
						ctx,
					);
					const row: ThingRow = {
						id,
						workspace,
						kind: CRON_JOB_KIND,
						name: input.name,
						data: JSON.stringify(raw),
						createdBy: "",
						createdAt: now,
					};
					const job = jobFromRow(row);
					const info = await ctx.get(AppInfo, {});
					await new CronStateStore(info.dataDir.value).addRevision(id, revisionConfig(job), "create", 1);
					return { kind: "json", value: { job } as unknown as JsonValue };
				} finally {
					things.release();
				}
			}),
			"PATCH /api/cron/jobs/:id": route(async (request, ctx) => {
				const id = request.params.id ?? "";
				const body = bodyObject(await request.json());
				const things = await ctx.get(Things, {});
				try {
					const found = await things.thing(id, ctx);
					if (!found.found || found.row === undefined || found.row.kind !== CRON_JOB_KIND) {
						throw new Error("cron job not found");
					}
					const current = jobFromRow(found.row);
					const input = validateJobInput(body, current);
					const now = Date.now();
					const next = input.enabled ? nextRunAt(input.schedule, now) : undefined;
					const raw: Record<string, unknown> = {
						...rawOf(found.row),
						name: input.name,
						prompt: input.prompt,
						schedule: input.schedule,
						enabled: input.enabled,
						cwd: input.cwd,
						concurrencyPolicy: input.concurrencyPolicy,
						catchUpPolicy: input.catchUpPolicy,
						variables: input.variables,
						isolated: input.isolated,
						revision: (current.revision ?? 1) + 1,
						...(input.env === undefined ? {} : { env: input.env }),
						...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
					};
					if (input.env === undefined) delete raw.env;
					if (input.sessionId === undefined) delete raw.sessionId;
					if (next === undefined) delete raw.nextRunAt;
					else raw.nextRunAt = next;
					await things.updateThing({ id, name: input.name, data: JSON.stringify(raw) }, ctx);
					const updated = jobFromRow({ ...found.row, name: input.name, data: JSON.stringify(raw) });
					const info = await ctx.get(AppInfo, {});
					await new CronStateStore(info.dataDir.value).addRevision(
						id,
						revisionConfig(updated),
						"update",
						updated.revision ?? 1,
					);
					return { kind: "json", value: { job: updated } as unknown as JsonValue };
				} finally {
					things.release();
				}
			}),
			"DELETE /api/cron/jobs/:id": route(async (request, ctx) => {
				const id = request.params.id ?? "";
				const things = await ctx.get(Things, {});
				try {
					const found = await things.thing(id, ctx);
					if (!found.found || found.row === undefined || found.row.kind !== CRON_JOB_KIND) {
						throw new Error("cron job not found");
					}
					await things.deleteThing({ id }, ctx);
					return { kind: "json", value: { ok: true } };
				} finally {
					things.release();
				}
			}),
			"GET /api/cron/runs": route(async (request, ctx) => {
				const jobId = (request.query.get("jobId") ?? "").trim() || undefined;
				const rawLimit = request.query.get("limit");
				const limit = rawLimit === null ? 200 : Number.parseInt(rawLimit, 10);
				const info = await ctx.get(AppInfo, {});
				const runs = await new CronStateStore(info.dataDir.value).listRuns(
					jobId,
					Number.isFinite(limit) && limit > 0 ? limit : 200,
				);
				return { kind: "json", value: { runs } as unknown as JsonValue };
			}),
			"GET /api/cron/jobs/:id/revisions": route(async (request, ctx) => {
				const id = request.params.id ?? "";
				const info = await ctx.get(AppInfo, {});
				const revisions = await new CronStateStore(info.dataDir.value).listRevisions(id);
				return { kind: "json", value: { revisions } as unknown as JsonValue };
			}),
			"POST /api/cron/jobs/:id/restore": route(async (request, ctx) => {
				const id = request.params.id ?? "";
				const body = bodyObject(await request.json());
				const revisionId = optionalString(body, "revisionId");
				if (revisionId === undefined || revisionId === "") throw new Error("revisionId is required");
				const info = await ctx.get(AppInfo, {});
				const state = new CronStateStore(info.dataDir.value);
				const revision = (await state.listRevisions(id)).find((entry) => entry.id === revisionId);
				if (revision === undefined) throw new Error("cron revision not found");
				const things = await ctx.get(Things, {});
				try {
					const found = await things.thing(id, ctx);
					if (!found.found || found.row === undefined || found.row.kind !== CRON_JOB_KIND) {
						throw new Error("cron job not found");
					}
					const current = jobFromRow(found.row);
					const now = Date.now();
					const schedule = parseCronSchedule(revision.config.schedule);
					if (schedule === undefined) throw new Error("revision has no valid schedule");
					const next = revision.config.enabled ? nextRunAt(schedule, now) : undefined;
					const raw: Record<string, unknown> = {
						...rawOf(found.row),
						name: revision.config.name,
						prompt: revision.config.prompt,
						schedule,
						enabled: revision.config.enabled,
						concurrencyPolicy: revision.config.concurrencyPolicy ?? current.concurrencyPolicy,
						catchUpPolicy: revision.config.catchUpPolicy ?? current.catchUpPolicy,
						variables: revision.config.variables ?? [],
						isolated: revision.config.isolated ?? true,
						revision: (current.revision ?? 1) + 1,
					};
					if (revision.config.env === undefined) delete raw.env;
					else raw.env = revision.config.env;
					if (next === undefined) delete raw.nextRunAt;
					else raw.nextRunAt = next;
					await things.updateThing({ id, name: revision.config.name, data: JSON.stringify(raw) }, ctx);
					const updated = jobFromRow({ ...found.row, name: revision.config.name, data: JSON.stringify(raw) });
					await state.addRevision(id, revisionConfig(updated), "restore", updated.revision ?? 1);
					return { kind: "json", value: { job: updated } as unknown as JsonValue };
				} finally {
					things.release();
				}
			}),
			"POST /api/cron/jobs/:id/run": route(async (request, ctx) => {
				const id = request.params.id ?? "";
				const body = bodyObject(await request.json().catch(() => ({})));
				const variablesRaw = body.variables;
				const extraVariables: Record<string, string> = {};
				if (variablesRaw !== undefined) {
					if (variablesRaw === null || typeof variablesRaw !== "object" || Array.isArray(variablesRaw)) {
						throw new Error("variables must be an object");
					}
					for (const [key, value] of Object.entries(variablesRaw as Record<string, unknown>)) {
						if (typeof value === "string") extraVariables[key] = value;
					}
				}
				const things = await ctx.get(Things, {});
				const info = await ctx.get(AppInfo, {});
				let row: ThingRow;
				let workspace: WorkspaceRow | undefined;
				try {
					const found = await things.thing(id, ctx);
					if (!found.found || found.row === undefined || found.row.kind !== CRON_JOB_KIND) {
						throw new Error("cron job not found");
					}
					row = found.row;
					workspace = (await things.listWorkspaces({ includeArchived: true }, ctx)).find(
						(entry) => entry.id === row.workspace,
					);
					const job = jobFromRow(row);
					// A job that belongs to a session is its trigger: the run goes there, as the scheduler sends it.
					const sessionId = job.sessionId ?? `cron-${row.id}-${randomUUID().slice(0, 8)}`;
					const runId = `run_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`;
					const sessionFile = sessionFilePath(info.dataDir.value, sessionId);
					const startedAt = Date.now();
					const run: CronRun = {
						id: runId,
						jobId: row.id,
						jobName: row.name,
						trigger: "manual",
						delivery: "background",
						startedAt,
						status: "running",
						sessionFile,
						...(Object.keys(extraVariables).length > 0 ? { variables: extraVariables } : {}),
						execution: "durable",
					};
					const state = new CronStateStore(info.dataDir.value);
					await state.upsertRun(run);
					const raw = { ...rawOf(row), lastRunAt: startedAt, lastStatus: "running", lastSessionFile: sessionFile };
					await things.updateThing({ id: row.id, data: JSON.stringify(raw) }, ctx);
					const conversationPrompt = buildScheduledPrompt(
						row.name,
						job.schedule,
						interpolate(job.prompt, job, extraVariables),
					);
					const cwd = job.cwd || workspace?.cwd || process.cwd();
					{
						let status: "ok" | "error" = "error";
						let errorMessage: string | undefined;
						let reply = "";
						let modelLabel: string | undefined;
						try {
							const admin = getSessionAdmin();
							if (admin === undefined) throw new Error("session admin is not available");
							if (job.sessionId === undefined) admin.prepareSession(sessionId, { cwd, durable: true });
							const conversation = await ctx.get(SessionConversation, { id: sessionId });
							try {
								// A bound session takes it behind a turn it is in; a session of its own runs a
								// turn, whose reply the run records.
								const result =
									job.sessionId === undefined
										? await conversation.turn({ prompt: conversationPrompt }, ctx)
										: (await conversation.deliver({ prompt: conversationPrompt, mode: "followUp" }, ctx)).delivered
											? { reply: "" }
											: await conversation.turn({ prompt: conversationPrompt }, ctx);
								reply = result.reply;
								status = "ok";
								const sessionInfo = await conversation.info({}, ctx).catch(() => undefined);
								modelLabel = sessionInfo?.model;
							} finally {
								conversation.release();
							}
						} catch (error) {
							errorMessage = error instanceof Error ? error.message : String(error);
						}
						const finishedAt = Date.now();
						const summary = reply.replace(/\s+/g, " ").trim().slice(0, 4000);
						await state
							.upsertRun({
								...run,
								finishedAt,
								status,
								...(errorMessage === undefined ? {} : { error: errorMessage }),
								...(summary === "" ? {} : { summary }),
								...(modelLabel === undefined ? {} : { model: modelLabel, modelSource: "cron" }),
							})
							.catch(() => undefined);
						try {
							const latestThings = await ctx.get(Things, {});
							try {
								const current = await latestThings.thing(row.id, ctx);
								if (current.found && current.row !== undefined) {
									const next: Record<string, unknown> = {
										...rawOf(current.row),
										lastRunAt: startedAt,
										lastStatus: status,
										lastSessionFile: sessionFile,
										...(modelLabel === undefined ? {} : { lastModel: modelLabel }),
									};
									if (status === "ok") {
										delete next.lastError;
										next.lastSummary = summary;
									} else {
										next.lastError = (errorMessage ?? "run failed").slice(0, 2000);
									}
									await latestThings.updateThing({ id: row.id, data: JSON.stringify(next) }, ctx);
								}
							} finally {
								latestThings.release();
							}
						} catch {
							// finishing best effort
						}
					}

					return { kind: "json", value: { runId } };
				} finally {
					things.release();
				}
			}),
		},
	});
});
