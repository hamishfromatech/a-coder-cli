/**
 * Remote execution environments for durable runs (scheduled cron runs and
 * durable projects): the local pi-env daemon over a pipe, or the pi-env daemon
 * on another machine started over SSH. The durable worker and its storage stay
 * local; tools execute in the chosen environment.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { Connection, localDaemon, RemoteExecutionEnv, sshConnection } from "@earendil-works/pi-env";
import { getAgentDir } from "../../config.ts";

/** SSH target for `DurableEnvSpec.kind === "ssh"`. */
export interface DurableSshEnv {
	readonly host: string;
	readonly user?: string;
	readonly port?: number;
	/** Directory on the remote machine (defaults to the run's cwd path). */
	readonly remoteCwd?: string;
	/** Application known-hosts file for strict host-key checking (defaults under the agent dir). */
	readonly knownHostsFile?: string;
	/** ssh config alias for the host key (defaults to `pi-env-<id>`). */
	readonly hostKeyAlias?: string;
}

/** Where a durable run's tools execute. */
export type DurableEnvSpec =
	| { readonly kind: "local" }
	| { readonly kind: "daemon"; readonly cwd?: string }
	| { readonly kind: "ssh"; readonly ssh: DurableSshEnv };

export interface ExecutionEnvHandle {
	readonly env: ExecutionEnv;
	close(): Promise<void>;
}

/** Default known-hosts file for SSH durable targets (strict host-key checking). */
export function durableKnownHostsFile(): string {
	return join(getAgentDir(), "pi-env", "known_hosts");
}

/**
 * Build the remote execution environment for a daemon/ssh spec; undefined for
 * local runs (callers use `NodeExecutionEnv`). The daemon connection is created
 * eagerly here; `close()` cleans up the environment and closes the connection.
 */
export function createDurableExecutionEnv(
	spec: DurableEnvSpec | undefined,
	options: { readonly id: string; readonly cwd: string },
): ExecutionEnvHandle | undefined {
	if (!spec || spec.kind === "local") return undefined;
	if (spec.kind === "daemon") {
		const binary = localDaemon();
		if (!existsSync(binary)) {
			throw new Error(
				`The pi-env daemon binary was not found at ${binary}. Build it with "npm run build:daemon" in packages/env.`,
			);
		}
		const connection = new Connection({ command: [binary] });
		const remote = new RemoteExecutionEnv({
			connection,
			id: `pi-env:${options.id}`,
			cwd: spec.cwd ?? options.cwd,
		});
		return {
			env: remote,
			close: async () => {
				await remote.cleanup(BACKGROUND_CONTEXT).catch(() => {});
				connection.close();
			},
		};
	}
	if (!spec.ssh?.host) {
		throw new Error(`SSH environment for "${options.id}" has no host.`);
	}
	const { connection } = sshConnection({
		host: spec.ssh.host,
		...(spec.ssh.user ? { user: spec.ssh.user } : {}),
		...(spec.ssh.port !== undefined ? { port: spec.ssh.port } : {}),
		knownHostsFile: spec.ssh.knownHostsFile ?? durableKnownHostsFile(),
		hostKeyAlias: spec.ssh.hostKeyAlias ?? `pi-env-${options.id}`,
	});
	const remote = new RemoteExecutionEnv({
		connection,
		id: `pi-env:${options.id}`,
		cwd: spec.ssh.remoteCwd ?? options.cwd,
	});
	return {
		env: remote,
		close: async () => {
			await remote.cleanup(BACKGROUND_CONTEXT).catch(() => {});
			connection.close();
		},
	};
}
