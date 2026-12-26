// The Reach manager: owns the providers, starts/stops one at a time, and reports the host names the HTTP
// admission guard must allow. When the active host set changes it notifies its subscriber (the platform server
// updates the writable Http contribution in the reach plugin).

import { CloudflareReach } from "./cloudflare.ts";
import { LocalReach } from "./local.ts";
import { nodeReachRuntime } from "./runtime.ts";
import { TailscaleReach } from "./tailscale.ts";
import type { ReachId, ReachProvider, ReachRuntime, ReachStartOptions, ReachStatus } from "./types.ts";

export type ReachManagerOptions = {
	readonly localUrl: string;
	readonly port: number;
	readonly providers?: readonly ReachProvider[];
	readonly runtime?: ReachRuntime;
};

export class ReachManager {
	readonly localUrl: string;
	readonly port: number;
	readonly #providers = new Map<ReachId, ReachProvider>();
	readonly #listeners = new Set<() => void>();
	readonly #unsubscribe: (() => void)[] = [];

	constructor(options: ReachManagerOptions) {
		this.localUrl = options.localUrl;
		this.port = options.port;
		const runtime = options.runtime ?? nodeReachRuntime();
		const providers: readonly ReachProvider[] = options.providers ?? [
			new LocalReach(options.localUrl),
			new TailscaleReach(runtime),
			new CloudflareReach(runtime),
		];
		for (const provider of providers) {
			this.#providers.set(provider.id, provider);
			const subscribe = provider.subscribe;
			if (subscribe !== undefined) {
				this.#unsubscribe.push(subscribe.call(provider, () => this.#notify()));
			}
		}
	}

	provider(id: ReachId): ReachProvider | undefined {
		return this.#providers.get(id);
	}

	onChange(listener: () => void): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	#notify(): void {
		for (const listener of this.#listeners) listener();
	}

	async statuses(): Promise<ReachStatus[]> {
		const statuses: ReachStatus[] = [];
		for (const provider of this.#providers.values()) {
			try {
				statuses.push(await provider.status());
			} catch (error) {
				statuses.push({
					id: provider.id,
					title: provider.title,
					available: false,
					active: false,
					allowedHosts: [],
					detail: error instanceof Error ? error.message : String(error),
				});
			}
		}
		return statuses;
	}

	async status(id: ReachId): Promise<ReachStatus> {
		const provider = this.#providers.get(id);
		if (provider === undefined) throw new Error(`unknown reach provider: ${id}`);
		return provider.status();
	}

	async enable(id: ReachId, options: Partial<ReachStartOptions> = {}): Promise<ReachStatus> {
		const provider = this.#providers.get(id);
		if (provider === undefined) throw new Error(`unknown reach provider: ${id}`);
		const status = await provider.start({ localUrl: this.localUrl, port: this.port, ...options });
		this.#notify();
		return status;
	}

	async disable(id: ReachId): Promise<ReachStatus> {
		const provider = this.#providers.get(id);
		if (provider === undefined) throw new Error(`unknown reach provider: ${id}`);
		if (id === "local") throw new Error("local reach is always active");
		const status = await provider.stop();
		this.#notify();
		return status;
	}

	/** The host names the HTTP admission guard must allow for the active providers. */
	async allowedHosts(): Promise<string[]> {
		const hosts = new Set<string>();
		for (const status of await this.statuses()) {
			if (!status.active) continue;
			for (const host of status.allowedHosts) hosts.add(host);
		}
		return [...hosts].sort();
	}

	async close(): Promise<void> {
		for (const unsubscribe of this.#unsubscribe.splice(0)) unsubscribe();
		for (const provider of this.#providers.values()) {
			if (provider.id === "local") continue;
			try {
				await provider.stop();
			} catch {
				// best effort on shutdown
			}
		}
	}
}
