/**
 * Execution environments for project runs.
 *
 * `daemon` and `ssh` run the coding tools through the pi-env daemon from
 * `@earendil-works/pi-env`: locally over a pipe, or on another machine over
 * SSH (the daemon is deployed and verified on first use). They implement the
 * durable `ExecutionEnv` the harness expects, so the durable worker and its
 * storage stay local.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { Connection, localDaemon, RemoteExecutionEnv, sshConnection } from "@earendil-works/pi-env";
import { getAgentDir } from "../../config.ts";
import type { ProjectRecord, ProjectSshEnv } from "./types.ts";

export interface ProjectExecutionEnvHandle {
	readonly env: ExecutionEnv;
	close(): Promise<void>;
}

/** Default known-hosts file for project SSH targets (strict host-key checking). */
export function projectKnownHostsFile(): string {
	return join(getAgentDir(), "pi-env", "known_hosts");
}

function sshTarget(record: ProjectRecord, ssh: ProjectSshEnv) {
	return {
		host: ssh.host,
		...(ssh.user ? { user: ssh.user } : {}),
		...(ssh.port !== undefined ? { port: ssh.port } : {}),
		knownHostsFile: ssh.knownHostsFile ?? projectKnownHostsFile(),
		hostKeyAlias: ssh.hostKeyAlias ?? `pi-env-${record.id}`,
	};
}

/**
 * Build the remote execution environment for a project whose `env.kind` is
 * `daemon` or `ssh`; undefined for local/worktree projects (the service uses
 * `NodeExecutionEnv` for those).
 */
export function createProjectExecutionEnv(record: ProjectRecord): ProjectExecutionEnvHandle | undefined {
	const env = record.env;
	if (!env || env.kind === "local" || env.kind === "worktree") return undefined;
	if (env.kind === "daemon") {
		const binary = localDaemon();
		if (!existsSync(binary)) {
			throw new Error(
				`The pi-env daemon binary was not found at ${binary}. Build it with "npm run build:daemon" in packages/env.`,
			);
		}
		const connection = new Connection({ command: [binary] });
		const remote = new RemoteExecutionEnv({ connection, id: "pi-env:project-local", cwd: record.cwd });
		return {
			env: remote,
			close: async () => {
				await remote.cleanup(BACKGROUND_CONTEXT).catch(() => {});
				connection.close();
			},
		};
	}
	if (env.kind === "ssh") {
		if (!env.ssh?.host) {
			throw new Error(`Project "${record.id}" uses the ssh environment without an SSH host.`);
		}
		const { connection } = sshConnection(sshTarget(record, env.ssh));
		const remote = new RemoteExecutionEnv({
			connection,
			id: `pi-env:${record.id}`,
			cwd: env.ssh.remoteCwd ?? record.cwd,
		});
		return {
			env: remote,
			close: async () => {
				await remote.cleanup(BACKGROUND_CONTEXT).catch(() => {});
				connection.close();
			},
		};
	}
	return undefined;
}
