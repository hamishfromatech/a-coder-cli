/**
 * Resume-on-boot supervision for durable projects.
 *
 * A scan resumes projects a previous process left behind:
 * - `status === "running"` with no pending request (crashed mid-run), and
 * - projects with a pending approval/question whose deadline has passed, so
 *   the parked call can resolve as expired and the run can continue.
 *
 * Parked requests without `autoApprove` return immediately (`stopWhenParked`)
 * with their keys logged; `autoApprove` answers approvals with allow and
 * questions with a "use your best judgment" reply for unattended pipelines.
 */

import type { ProjectService } from "./service.ts";

export interface ProjectDaemonScanOptions {
	readonly service: ProjectService;
	/** Supervisor rounds per resumed project. Default 1. */
	readonly maxRounds?: number;
	/** Auto-answer parked approvals/questions instead of leaving them for a person. */
	readonly autoApprove?: boolean;
	readonly now?: () => number;
	readonly log?: (line: string) => void;
}

export interface ProjectDaemonScanResult {
	/** Ids the scan attempted to resume. */
	readonly resumed: readonly string[];
}

/** Reply used for `ask_user` questions when `autoApprove` is on. */
export const DAEMON_UNATTENDED_ANSWER =
	"No user is available. Use your best judgment consistent with the project plan and continue.";

export async function scanProjectDaemon(options: ProjectDaemonScanOptions): Promise<ProjectDaemonScanResult> {
	const { service } = options;
	const now = options.now ?? Date.now;
	const log = options.log ?? (() => {});
	const auto = options.autoApprove === true;
	const resumed: string[] = [];
	for (const record of service.list()) {
		const expired = record.pending.some((pending) => pending.expiresAt !== undefined && pending.expiresAt <= now());
		const crashed = record.status === "running" && record.pending.length === 0;
		// Unattended mode also picks up requests parked for a person and answers them itself.
		const parkedForPerson = auto && record.pending.length > 0;
		if (!crashed && !expired && !parkedForPerson) continue;
		resumed.push(record.id);
		const why = crashed ? "interrupted run" : expired ? "expired pending request" : "parked request (auto)";
		try {
			log(`[daemon] resuming ${record.id} (${why})`);
			const result = await service.run(record.id, {
				maxRounds: options.maxRounds ?? 1,
				stopWhenParked: !auto,
				announcePending: auto,
				onPending: (request) => {
					if (!auto) {
						log(`[daemon] ${record.id}: pending ${request.kind} ${request.key}`);
						return;
					}
					const answer = request.kind === "approval" ? { allow: true } : { text: DAEMON_UNATTENDED_ANSWER };
					void service.resolvePending(record.id, request.key, answer).catch(() => undefined);
				},
			});
			log(
				`[daemon] ${record.id}: ${result.status}${result.finished ? " (finished)" : ""} after ${result.rounds} round(s)`,
			);
		} catch (error) {
			log(`[daemon] ${record.id}: failed: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	return { resumed };
}
