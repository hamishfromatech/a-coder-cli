/**
 * Execution environments for project runs.
 *
 * `daemon` and `ssh` run the coding tools through the pi-env daemon from
 * `@earendil-works/pi-env`: locally over a pipe, or on another machine over
 * SSH (the daemon is deployed and verified on first use). They implement the
 * durable `ExecutionEnv` the harness expects, so the durable worker and its
 * storage stay local. Shared with durable cron runs through `core/durable/env.ts`.
 */

import { createDurableExecutionEnv, durableKnownHostsFile, type ExecutionEnvHandle } from "../durable/env.ts";
import type { ProjectRecord } from "./types.ts";

export type ProjectExecutionEnvHandle = ExecutionEnvHandle;

/** Default known-hosts file for project SSH targets (strict host-key checking). */
export function projectKnownHostsFile(): string {
	return durableKnownHostsFile();
}

/**
 * Build the remote execution environment for a project whose `env.kind` is
 * `daemon` or `ssh`; undefined for local/worktree projects (the service uses
 * `NodeExecutionEnv` for those).
 */
export function createProjectExecutionEnv(record: ProjectRecord): ProjectExecutionEnvHandle | undefined {
	const env = record.env;
	if (!env || env.kind === "local" || env.kind === "worktree") return undefined;
	if (env.kind === "ssh" && !env.ssh) {
		throw new Error(`Project "${record.id}" uses the ssh environment without an SSH host.`);
	}
	return createDurableExecutionEnv(env.kind === "daemon" ? { kind: "daemon" } : { kind: "ssh", ssh: env.ssh! }, {
		id: record.id,
		cwd: record.cwd,
	});
}
