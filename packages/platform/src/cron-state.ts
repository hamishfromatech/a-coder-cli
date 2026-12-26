// Structured cron run history and revision snapshots for the platform scheduler and cron plugin. State lives in
// `<dataDir>/cron/state.json`; every mutation is serialized per path and written atomically.

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export type CronRunStatus = "running" | "ok" | "error" | "timeout";

export type CronRun = {
	readonly id: string;
	readonly jobId: string;
	readonly jobName: string;
	readonly trigger: "schedule" | "manual" | "event";
	readonly delivery: "session" | "background";
	readonly startedAt: number;
	readonly finishedAt?: number;
	readonly status: CronRunStatus;
	readonly error?: string;
	readonly sessionFile?: string;
	readonly summary?: string;
	readonly variables?: Record<string, string>;
	readonly model?: string;
	readonly modelSource?: "cron" | "subagent" | "default" | "session";
	readonly execution?: "session" | "subagent" | "durable";
};

export type CronRevisionConfig = {
	readonly name: string;
	readonly prompt: string;
	readonly schedule: unknown;
	readonly enabled: boolean;
	readonly concurrencyPolicy?: string;
	readonly catchUpPolicy?: string;
	readonly variables?: readonly { readonly name: string; readonly value: string }[];
	readonly isolated?: boolean;
	readonly env?: unknown;
};

export type CronRevision = {
	readonly id: string;
	readonly jobId: string;
	readonly revision: number;
	readonly createdAt: number;
	readonly reason: "create" | "update" | "restore";
	readonly config: CronRevisionConfig;
};

type CronState = {
	readonly version: 1;
	readonly runs: CronRun[];
	readonly revisions: Record<string, CronRevision[]>;
};

const EMPTY_STATE: CronState = { version: 1, runs: [], revisions: {} };
const MAX_RUNS = 500;
const MAX_REVISIONS = 50;
const queues = new Map<string, Promise<void>>();

function normalizeState(raw: unknown): CronState {
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return EMPTY_STATE;
	const record = raw as Record<string, unknown>;
	const runs = Array.isArray(record.runs)
		? record.runs.filter((run): run is CronRun => run !== null && typeof run === "object" && !Array.isArray(run))
		: [];
	const revisions: Record<string, CronRevision[]> = {};
	if (record.revisions !== null && typeof record.revisions === "object" && !Array.isArray(record.revisions)) {
		for (const [jobId, list] of Object.entries(record.revisions as Record<string, unknown>)) {
			if (!Array.isArray(list)) continue;
			const entries = list.filter(
				(entry): entry is CronRevision => entry !== null && typeof entry === "object" && !Array.isArray(entry),
			);
			if (entries.length > 0) revisions[jobId] = entries;
		}
	}
	return { version: 1, runs, revisions };
}

/** File-backed run history and revisions shared by the scheduler and cron plugin routes. */
export class CronStateStore {
	readonly #path: string;

	constructor(dataDir: string) {
		this.#path = join(dataDir, "cron", "state.json");
	}

	async #read(): Promise<CronState> {
		try {
			return normalizeState(JSON.parse(await readFile(this.#path, "utf8")));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return EMPTY_STATE;
			if (error instanceof SyntaxError) return EMPTY_STATE;
			throw error;
		}
	}

	async #mutate(
		change: (state: { version: 1; runs: CronRun[]; revisions: Record<string, CronRevision[]> }) => void,
	): Promise<void> {
		const save = async (): Promise<void> => {
			const state = await this.#read();
			const next = {
				version: 1 as const,
				runs: [...state.runs],
				revisions: Object.fromEntries(Object.entries(state.revisions).map(([key, list]) => [key, [...list]])),
			};
			change(next);
			await mkdir(dirname(this.#path), { recursive: true, mode: 0o700 });
			const temp = `${this.#path}.${process.pid}.tmp`;
			await writeFile(temp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
			await rename(temp, this.#path);
		};
		const previous = queues.get(this.#path) ?? Promise.resolve();
		const run = previous.then(save, save);
		const queued = run.then(
			() => undefined,
			() => undefined,
		);
		queues.set(this.#path, queued);
		try {
			await run;
		} finally {
			if (queues.get(this.#path) === queued) queues.delete(this.#path);
		}
	}

	async listRuns(jobId?: string, limit = 200): Promise<CronRun[]> {
		const state = await this.#read();
		const runs = jobId === undefined ? state.runs : state.runs.filter((run) => run.jobId === jobId);
		return [...runs].sort((a, b) => b.startedAt - a.startedAt).slice(0, Math.max(1, Math.min(limit, MAX_RUNS)));
	}

	async upsertRun(run: CronRun): Promise<void> {
		await this.#mutate((state) => {
			const index = state.runs.findIndex((entry) => entry.id === run.id);
			if (index >= 0) state.runs[index] = run;
			else state.runs.push(run);
			if (state.runs.length > MAX_RUNS) {
				state.runs.splice(0, state.runs.length - MAX_RUNS);
			}
		});
	}

	async listRevisions(jobId: string): Promise<CronRevision[]> {
		const state = await this.#read();
		return [...(state.revisions[jobId] ?? [])].sort((a, b) => b.revision - a.revision);
	}

	async addRevision(
		jobId: string,
		config: CronRevisionConfig,
		reason: CronRevision["reason"],
		revision: number,
	): Promise<CronRevision> {
		const entry: CronRevision = {
			id: `rev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
			jobId,
			revision,
			createdAt: Date.now(),
			reason,
			config,
		};
		await this.#mutate((state) => {
			const list = state.revisions[jobId] ?? [];
			list.push(entry);
			if (list.length > MAX_REVISIONS) list.splice(0, list.length - MAX_REVISIONS);
			state.revisions[jobId] = list;
		});
		return entry;
	}
}
