// The platform cron scheduler: due `acoder.cron.job` things run as one-shot durable session workers, with the
// next run persisted on the thing so missed runs survive a server restart and paused/disabled jobs stay parked.

import { randomUUID } from "node:crypto";
import type { Reference } from "@earendil-works/chord";
import type { App } from "@earendil-works/chord/app";
import type { Context } from "@earendil-works/chord/context";
import { getSessionAdmin, SessionConversation, type ThingRow, Things, type WorkspaceRow } from "./api/v1.ts";
import { type CronRun, CronStateStore } from "./cron-state.ts";
import type { PlatformPrincipal } from "./principals.ts";

export const CRON_JOB_KIND = "acoder.cron.job";

const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_INTERVAL_MINUTES = 5;
const DAY_NAMES_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export type CronSchedule =
	| { readonly kind: "every"; readonly minutes: number }
	| { readonly kind: "daily"; readonly time: string }
	| { readonly kind: "weekly"; readonly days: readonly number[]; readonly time: string }
	| { readonly kind: "once"; readonly at: number }
	| { readonly kind: "event"; readonly trigger: string; readonly cooldownMinutes?: number };

export type CronModel = { readonly provider: string; readonly id: string };

export type ParsedCronJob = {
	readonly raw: Record<string, unknown>;
	readonly prompt: string;
	readonly schedule: CronSchedule;
	readonly enabled: boolean;
	readonly cwd?: string;
	readonly model?: CronModel;
	readonly nextRunAt?: number;
	readonly lastRunAt?: number;
	/**
	 * The session this job runs in, when it belongs to one: the schedule is a trigger on that session, and the run
	 * goes to it (queued behind a turn it is in) rather than to a session of its own each fire.
	 */
	readonly sessionId?: string;
};

function isValidTime(time: unknown): time is string {
	return typeof time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(time);
}

function parseTime(value: unknown): number {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string") {
		const parsed = Date.parse(value);
		if (Number.isFinite(parsed)) return parsed;
	}
	return NaN;
}

function parseModel(value: unknown): CronModel | undefined {
	if (typeof value === "string") {
		const trimmed = value.trim();
		const slash = trimmed.indexOf("/");
		if (slash <= 0 || slash === trimmed.length - 1) return undefined;
		return { provider: trimmed.slice(0, slash), id: trimmed.slice(slash + 1) };
	}
	if (value !== null && typeof value === "object" && !Array.isArray(value)) {
		const record = value as Record<string, unknown>;
		if (
			typeof record.provider === "string" &&
			typeof record.id === "string" &&
			record.provider !== "" &&
			record.id !== ""
		) {
			return { provider: record.provider, id: record.id };
		}
	}
	return undefined;
}

/** Parses a stored schedule; tolerates the pre-cron `interval` spelling used by older jobs. */
export function parseCronSchedule(value: unknown): CronSchedule | undefined {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
	const record = value as Record<string, unknown>;
	const kind = record.kind;
	if (kind === "every" || kind === "interval") {
		const minutes = typeof record.minutes === "number" ? record.minutes : Number(record.minutes);
		if (!Number.isFinite(minutes) || minutes <= 0) return undefined;
		return { kind: "every", minutes };
	}
	if (kind === "daily") {
		if (!isValidTime(record.time)) return undefined;
		return { kind: "daily", time: record.time };
	}
	if (kind === "weekly") {
		const days = record.days;
		if (
			!isValidTime(record.time) ||
			!Array.isArray(days) ||
			days.length === 0 ||
			!days.every((day) => typeof day === "number" && Number.isInteger(day) && day >= 0 && day <= 6)
		) {
			return undefined;
		}
		return { kind: "weekly", days: days as number[], time: record.time };
	}
	if (kind === "once") {
		const at = parseTime(record.at);
		if (!Number.isFinite(at)) return undefined;
		return { kind: "once", at };
	}
	if (kind === "event") {
		if (typeof record.trigger !== "string" || record.trigger === "") return undefined;
		const cooldown = typeof record.cooldownMinutes === "number" ? record.cooldownMinutes : undefined;
		return {
			kind: "event",
			trigger: record.trigger,
			...(cooldown === undefined ? {} : { cooldownMinutes: cooldown }),
		};
	}
	return undefined;
}

/** First fire strictly after `from`, matching the legacy cron/errand schedule math. Event schedules have none. */
export function nextRunAt(schedule: CronSchedule, from: number): number | undefined {
	if (schedule.kind === "event") return undefined;
	if (schedule.kind === "once") return schedule.at > from ? schedule.at : undefined;
	if (schedule.kind === "every") {
		const minutes = Math.max(MIN_INTERVAL_MINUTES, Math.floor(schedule.minutes));
		return from + minutes * 60_000;
	}
	if (schedule.kind === "weekly") {
		const [hourStr, minuteStr] = schedule.time.split(":");
		const hour = Number.parseInt(hourStr!, 10);
		const minute = Number.parseInt(minuteStr!, 10);
		const start = new Date(from);
		let best: number | undefined;
		for (const day of new Set(schedule.days)) {
			for (let offset = 0; offset <= 7; offset++) {
				const candidate = new Date(start);
				candidate.setDate(start.getDate() + offset);
				candidate.setHours(hour, minute, 0, 0);
				if (candidate.getDay() !== day || candidate.getTime() <= from) continue;
				if (best === undefined || candidate.getTime() < best) best = candidate.getTime();
				break;
			}
		}
		return best;
	}
	const [hourStr, minuteStr] = schedule.time.split(":");
	const fire = new Date(from);
	fire.setHours(Number.parseInt(hourStr!, 10), Number.parseInt(minuteStr!, 10), 0, 0);
	if (fire.getTime() <= from) fire.setTime(fire.getTime() + DAY_MS);
	return fire.getTime();
}

export function describeSchedule(schedule: CronSchedule): string {
	if (schedule.kind === "event") {
		if (schedule.trigger === "turn_end") return "on turn end";
		if (schedule.trigger === "git_commit") return "on commit";
		return `on ${schedule.trigger.replace(/_/g, " ")}`;
	}
	if (schedule.kind === "once") return new Date(schedule.at).toLocaleString();
	if (schedule.kind === "every") {
		const minutes = Math.max(MIN_INTERVAL_MINUTES, Math.floor(schedule.minutes));
		if (minutes % (60 * 24) === 0) return `every ${minutes / (60 * 24)}d`;
		if (minutes % 60 === 0) return `every ${minutes / 60}h`;
		return `every ${minutes}m`;
	}
	if (schedule.kind === "weekly") {
		const unique = [...new Set(schedule.days)].sort();
		const label =
			unique.length === 7
				? "every day"
				: unique.length === 5 && unique.every((day) => day >= 1 && day <= 5)
					? "weekdays"
					: unique.length === 2 && unique.includes(0) && unique.includes(6)
						? "weekends"
						: unique.map((day) => DAY_NAMES_SHORT[day]).join(", ");
		return `weekly on ${label} at ${schedule.time}`;
	}
	return `daily at ${schedule.time}`;
}

/** Parses an `acoder.cron.job` thing's JSON data; returns undefined for unreadable or incomplete job data. */
export function parseCronJob(data: string): ParsedCronJob | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(data);
	} catch {
		return undefined;
	}
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
	const raw = parsed as Record<string, unknown>;
	const prompt = typeof raw.prompt === "string" ? raw.prompt : "";
	if (prompt.trim() === "") return undefined;
	const schedule = parseCronSchedule(raw.schedule);
	if (schedule === undefined) return undefined;
	const cwd = typeof raw.cwd === "string" && raw.cwd.trim() !== "" ? raw.cwd : undefined;
	const model = parseModel(raw.model);
	const nextRun = typeof raw.nextRunAt === "number" && Number.isFinite(raw.nextRunAt) ? raw.nextRunAt : undefined;
	const lastRun = typeof raw.lastRunAt === "number" && Number.isFinite(raw.lastRunAt) ? raw.lastRunAt : undefined;
	const sessionId =
		typeof raw.sessionId === "string" && raw.sessionId.trim() !== "" ? raw.sessionId.trim() : undefined;
	return {
		raw,
		prompt,
		schedule,
		enabled: raw.enabled !== false,
		...(cwd === undefined ? {} : { cwd }),
		...(model === undefined ? {} : { model }),
		...(nextRun === undefined ? {} : { nextRunAt: nextRun }),
		...(lastRun === undefined ? {} : { lastRunAt: lastRun }),
		...(sessionId === undefined ? {} : { sessionId }),
	};
}

export function buildScheduledPrompt(name: string, schedule: CronSchedule, prompt: string): string {
	return (
		`[Scheduled task: ${name}] This work was scheduled by the user (${describeSchedule(schedule)}). ` +
		"Execute the task below now in the current project context. Do not ask the user to confirm or to restate the " +
		`schedule; make reasonable assumptions and carry it through. Report what you did and found plainly.\n\n${prompt}`
	);
}

export function oneLine(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

export type CronSchedulerOptions = {
	readonly app: App<PlatformPrincipal>;
	readonly context: Context;
	readonly tickMs?: number;
	readonly dataDir?: string;
	readonly sessionFile?: (sessionId: string) => string;
	readonly onError?: (message: string) => void;
};

/** Periodically scans cron job things and fire due ones as durable session turns. */
export class CronScheduler {
	readonly #app: App<PlatformPrincipal>;
	readonly #context: Context;
	readonly #tickMs: number;
	readonly #onError: (message: string) => void;
	readonly #state: CronStateStore | undefined;
	readonly #sessionFile: ((sessionId: string) => string) | undefined;
	readonly #running = new Set<string>();
	readonly #inflight = new Set<Promise<void>>();
	#timer: NodeJS.Timeout | undefined;
	#ticking = false;
	#stopped = false;

	constructor(options: CronSchedulerOptions) {
		this.#app = options.app;
		this.#context = options.context;
		this.#tickMs = Math.max(1, options.tickMs ?? 1000);
		this.#state = options.dataDir === undefined ? undefined : new CronStateStore(options.dataDir);
		this.#sessionFile = options.sessionFile;
		this.#onError = options.onError ?? ((message) => console.error(`a-coder platform: ${message}`));
	}

	start(): void {
		if (this.#stopped || this.#timer !== undefined) return;
		void this.tick();
		this.#timer = setInterval(() => {
			void this.tick();
		}, this.#tickMs);
		this.#timer.unref?.();
	}

	async stop(): Promise<void> {
		this.#stopped = true;
		if (this.#timer !== undefined) {
			clearInterval(this.#timer);
			this.#timer = undefined;
		}
		await Promise.allSettled([...this.#inflight]);
	}

	private report(error: unknown): void {
		this.#onError(error instanceof Error ? error.message : String(error));
	}

	async tick(now = Date.now()): Promise<void> {
		if (this.#stopped || this.#ticking) return;
		this.#ticking = true;
		try {
			const things = await this.#app.host.get(Things, {}, this.#context);
			try {
				const workspaces = await things.listWorkspaces({ includeArchived: true }, this.#context);
				for (const workspace of workspaces) {
					let rows: ThingRow[];
					try {
						rows = await things.listThings({ workspace: workspace.id, includeHidden: true }, this.#context);
					} catch (error) {
						this.report(
							`cron: listing things in workspace ${workspace.id} failed: ${error instanceof Error ? error.message : String(error)}`,
						);
						continue;
					}
					for (const row of rows) {
						if (row.kind !== CRON_JOB_KIND) continue;
						try {
							await this.#consider(things, workspace, row, now);
						} catch (error) {
							this.report(
								`cron: job ${row.id} scan failed: ${error instanceof Error ? error.message : String(error)}`,
							);
						}
					}
				}
			} finally {
				things.release();
			}
		} catch (error) {
			this.report(`cron: tick failed: ${error instanceof Error ? error.message : String(error)}`);
		} finally {
			this.#ticking = false;
		}
	}

	async #consider(
		things: Reference<typeof Things>,
		workspace: WorkspaceRow,
		row: ThingRow,
		now: number,
	): Promise<void> {
		if (this.#stopped || this.#running.has(row.id)) return;
		const job = parseCronJob(row.data);
		if (job === undefined || !job.enabled || job.schedule.kind === "event") return;

		let due: boolean;
		const storedNext = job.nextRunAt;
		if (storedNext === undefined) {
			if (job.schedule.kind === "once") {
				due = job.schedule.at <= now && job.lastRunAt === undefined;
			} else {
				const next = nextRunAt(job.schedule, now);
				if (next === undefined) return;
				await things.updateThing(
					{ id: row.id, data: JSON.stringify({ ...job.raw, nextRunAt: next }) },
					this.#context,
				);
				return;
			}
		} else {
			due = storedNext <= now;
		}
		if (!due) return;

		// A job that belongs to a session is its trigger: the run goes to that session, not to a new one.
		const sessionId = job.sessionId ?? `cron-${row.id}-${randomUUID().slice(0, 8)}`;
		const sessionFile = this.#sessionFile?.(sessionId);
		const runId = `run_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`;
		const advanced: Record<string, unknown> = {
			...job.raw,
			enabled: job.schedule.kind === "once" ? false : job.enabled,
			lastRunAt: now,
			lastStatus: "running",
			lastSessionId: sessionId,
			...(sessionFile === undefined ? {} : { lastSessionFile: sessionFile }),
		};
		if (job.schedule.kind === "once") {
			delete advanced.nextRunAt;
		} else {
			advanced.nextRunAt = nextRunAt(job.schedule, now);
		}
		delete advanced.lastError;
		await things.updateThing({ id: row.id, data: JSON.stringify(advanced) }, this.#context);
		await things.addRecord(
			{
				at: row.id,
				action: "cron.run.started",
				detail: `Scheduled run started (${describeSchedule(job.schedule)}) · session ${sessionId}`,
			},
			this.#context,
		);

		const run: CronRun = {
			id: runId,
			jobId: row.id,
			jobName: row.name,
			trigger: "schedule",
			delivery: "background",
			startedAt: now,
			status: "running",
			...(sessionFile === undefined ? {} : { sessionFile }),
			execution: "durable",
		};
		await this.#state
			?.upsertRun(run)
			.catch((error) =>
				this.report(
					`cron: recording run ${runId} failed: ${error instanceof Error ? error.message : String(error)}`,
				),
			);
		const cwd = job.cwd ?? (workspace.cwd.trim() === "" ? process.cwd() : workspace.cwd);
		const task = this.#run(workspace, row, job, sessionId, cwd, now, run)
			.catch((error) =>
				this.report(`cron: job ${row.id} run failed: ${error instanceof Error ? error.message : String(error)}`),
			)
			.finally(() => {
				this.#running.delete(row.id);
				this.#inflight.delete(task);
			});
		this.#running.add(row.id);
		this.#inflight.add(task);
	}

	async #run(
		workspace: WorkspaceRow,
		row: ThingRow,
		job: ParsedCronJob,
		sessionId: string,
		cwd: string,
		startedAt: number,
		run: CronRun,
	): Promise<void> {
		let status: "ok" | "error" = "error";
		let errorMessage: string | undefined;
		let reply = "";
		let modelLabel: string | undefined;
		const admin = getSessionAdmin();
		try {
			if (admin === undefined) throw new Error("session admin is not available");
			if (job.sessionId === undefined) {
				admin.prepareSession(sessionId, {
					cwd,
					durable: true,
					...(job.model === undefined ? {} : { model: job.model }),
				});
			}
			const conversation = await this.#app.host.get(SessionConversation, { id: sessionId }, this.#context);
			try {
				const prompt = buildScheduledPrompt(row.name, job.schedule, job.prompt);
				// A job that belongs to a session goes behind whatever turn that session is in (a parked one takes it
				// as its next turn); a job with a session of its own runs a turn, whose reply the run records.
				const result =
					job.sessionId === undefined
						? await conversation.turn({ prompt }, this.#context)
						: (await conversation.deliver({ prompt, mode: "followUp" }, this.#context)).delivered
							? { reply: "" }
							: await conversation.turn({ prompt }, this.#context);
				reply = result.reply;
				status = "ok";
				const info = await conversation.info({}, this.#context).catch(() => undefined);
				modelLabel = info?.model ?? (job.model === undefined ? undefined : `${job.model.provider}/${job.model.id}`);
			} finally {
				conversation.release();
			}
		} catch (error) {
			errorMessage = error instanceof Error ? error.message : String(error);
			modelLabel = job.model === undefined ? undefined : `${job.model.provider}/${job.model.id}`;
		}

		const finishedAt = Date.now();
		const elapsed = Math.max(0, finishedAt - startedAt);
		const summary = oneLine(reply);
		await this.#state
			?.upsertRun({
				...run,
				finishedAt,
				status,
				...(errorMessage === undefined ? {} : { error: errorMessage }),
				...(summary === "" ? {} : { summary }),
				...(modelLabel === undefined ? {} : { model: modelLabel, modelSource: "cron" as const }),
			})
			.catch((error) =>
				this.report(
					`cron: recording run ${run.id} finish failed: ${error instanceof Error ? error.message : String(error)}`,
				),
			);
		try {
			const things = await this.#app.host.get(Things, {}, this.#context);
			try {
				const current = await things.thing(row.id, this.#context);
				const raw =
					current.found && current.row !== undefined
						? (JSON.parse(current.row.data) as Record<string, unknown>)
						: { ...job.raw };
				const next: Record<string, unknown> = {
					...raw,
					lastRunAt: raw.lastRunAt ?? startedAt,
					lastStatus: status,
					lastSessionId: sessionId,
					...(modelLabel === undefined ? {} : { lastModel: modelLabel }),
				};
				if (status === "ok") {
					delete next.lastError;
					next.lastSummary = summary.slice(0, 4000);
				} else {
					next.lastError = (errorMessage ?? "run failed").slice(0, 2000);
				}
				await things.updateThing({ id: row.id, data: JSON.stringify(next) }, this.#context);
				const detailParts = [
					status,
					modelLabel === undefined ? "default model" : `model ${modelLabel}`,
					`${elapsed}ms`,
					`session ${sessionId}`,
				];
				if (status === "ok") {
					if (summary !== "") detailParts.push(summary.slice(0, 500));
				} else {
					detailParts.push((errorMessage ?? "run failed").slice(0, 500));
				}
				await things.addRecord(
					{
						at: row.id,
						action: "cron.run",
						detail: detailParts.join(" · "),
					},
					this.#context,
				);
			} finally {
				things.release();
			}
		} catch (error) {
			this.report(
				`cron: job ${row.id} (${workspace.name}) finished ${status} but recording failed: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}
}
