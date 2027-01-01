// Platform-backed cron store: jobs are `acoder.cron.job` things served by this plugin's server facet, and run
// history/revisions live in the platform cron state. No legacy desktop RPC or store is used.

import { platformRequest } from "@earendil-works/a-coder-platform/v1/web";
import type { CronJob, CronJobInput, CronJobRevision, CronRun } from "@a-coder/plugin-ui";
import { create } from "zustand";

async function cronJson<T>(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<T> {
	const response = await platformRequest<T>(method, path, body);
	if (response.status < 200 || response.status >= 300) {
		const raw = response.body;
		let reason: unknown;
		if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
			const record = raw as { readonly message?: unknown; readonly error?: unknown };
			reason = record.message ?? record.error;
		}
		throw new Error(typeof reason === "string" && reason !== "" ? reason : `Cron request failed (${response.status})`);
	}
	return response.body;
}

/** The sessions a schedule could belong to: this project's, newest first. */
export type SessionOption = { readonly id: string; readonly name: string; readonly updatedAt: number };

export async function sessionList(): Promise<SessionOption[]> {
	// GET /api/sessions answers with the list itself.
	const listed = await cronJson<unknown>("GET", "/api/sessions");
	const rows: readonly unknown[] = Array.isArray(listed) ? listed : [];
	return rows
		.filter((session): session is { readonly id: string; readonly name?: unknown; readonly updatedAt?: unknown } => {
			return typeof session === "object" && session !== null && typeof (session as { id?: unknown }).id === "string";
		})
		.map((session) => ({
			id: session.id,
			name: typeof session.name === "string" && session.name !== "" ? session.name : session.id,
			updatedAt: typeof session.updatedAt === "number" ? session.updatedAt : 0,
		}));
}

export async function cronList(): Promise<{ jobs: CronJob[] }> {
	return await cronJson<{ jobs: CronJob[] }>("GET", "/api/cron/jobs");
}

export async function cronCreate(job: CronJobInput): Promise<{ job: CronJob }> {
	return await cronJson<{ job: CronJob }>("POST", "/api/cron/jobs", { job });
}

export async function cronUpdate(
	jobId: string,
	patch: Partial<
		Pick<
			CronJob,
			| "name"
			| "prompt"
			| "schedule"
			| "enabled"
			| "concurrencyPolicy"
			| "catchUpPolicy"
			| "sessionId"
			| "variables"
			| "isolated"
			| "env"
		>
	>,
): Promise<{ job: CronJob }> {
	return await cronJson<{ job: CronJob }>("PATCH", `/api/cron/jobs/${encodeURIComponent(jobId)}`, patch);
}

export async function cronDelete(jobId: string): Promise<{ ok: boolean }> {
	return await cronJson<{ ok: boolean }>("DELETE", `/api/cron/jobs/${encodeURIComponent(jobId)}`);
}

export async function cronRunNow(jobId: string, variables?: Record<string, string>): Promise<{ runId: string }> {
	return await cronJson<{ runId: string }>("POST", `/api/cron/jobs/${encodeURIComponent(jobId)}/run`, {
		...(variables === undefined ? {} : { variables }),
	});
}

export async function cronRuns(jobId?: string, limit?: number): Promise<{ runs: CronRun[] }> {
	const params = new URLSearchParams();
	if (jobId !== undefined) params.set("jobId", jobId);
	if (limit !== undefined) params.set("limit", String(limit));
	const suffix = params.size > 0 ? `?${params.toString()}` : "";
	return await cronJson<{ runs: CronRun[] }>("GET", `/api/cron/runs${suffix}`);
}

export async function cronRevisions(jobId: string): Promise<{ revisions: CronJobRevision[] }> {
	return await cronJson<{ revisions: CronJobRevision[] }>(
		"GET",
		`/api/cron/jobs/${encodeURIComponent(jobId)}/revisions`,
	);
}

export async function cronRestoreRevision(jobId: string, revisionId: string): Promise<{ job: CronJob }> {
	return await cronJson<{ job: CronJob }>("POST", `/api/cron/jobs/${encodeURIComponent(jobId)}/restore`, {
		revisionId,
	});
}

interface CronState {
	jobs: CronJob[];
	error: string | null;
	loadedAt: number | null;
	runs: CronRun[];
	runsLoadedAt: number | null;
	refresh: () => Promise<void>;
	applyJobs: (jobs: CronJob[]) => void;
	applyRun: (run: CronRun) => void;
	refreshRuns: () => Promise<void>;
}

export const useCronStore = create<CronState>((set) => ({
	jobs: [],
	error: null,
	loadedAt: null,
	runs: [],
	runsLoadedAt: null,

	refresh: async () => {
		try {
			const snapshot = await cronList();
			set({ jobs: snapshot.jobs, error: null, loadedAt: Date.now() });
		} catch (error) {
			set({ error: error instanceof Error ? error.message : String(error) });
		}
	},

	applyJobs: (jobs) => set({ jobs, error: null, loadedAt: Date.now() }),

	applyRun: (run) =>
		set((state) => {
			const next = state.runs.filter((entry) => entry.id !== run.id);
			next.push(run);
			next.sort((a, b) => b.startedAt - a.startedAt);
			return { runs: next.slice(0, 200) };
		}),

	refreshRuns: async () => {
		try {
			const result = await cronRuns();
			set({ runs: result.runs, runsLoadedAt: Date.now() });
		} catch {
			// Calendar still renders upcoming fires without history.
		}
	},
}));
