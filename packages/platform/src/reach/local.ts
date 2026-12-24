// The always-available loopback provider. Loopback is admitted by Chord's HTTP core without a host allowlist entry.

import type { ReachProvider, ReachStartOptions, ReachStatus } from "./types.ts";

export class LocalReach implements ReachProvider {
	readonly id = "local" as const;
	readonly title = "Local";
	readonly #localUrl: string;

	constructor(localUrl: string) {
		this.#localUrl = localUrl;
	}

	async status(): Promise<ReachStatus> {
		return {
			id: this.id,
			title: this.title,
			available: true,
			active: true,
			baseUrl: this.#localUrl,
			allowedHosts: [],
			detail: "loopback only",
		};
	}

	async start(_options: ReachStartOptions): Promise<ReachStatus> {
		return this.status();
	}

	async stop(): Promise<ReachStatus> {
		return this.status();
	}
}
