// Cloudflare Tunnel reach: a named tunnel (token from the caller/secrets vault, never in argv: passed as
// TUNNEL_TOKEN) is preferred; an ephemeral `trycloudflare.com` quick tunnel is the zero-config fallback.

import type { ReachChild, ReachProvider, ReachRuntime, ReachStartOptions, ReachStatus } from "./types.ts";

const INSTALL_HINT =
	"Install cloudflared: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/";
const QUICK_URL = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;
const NAMED_READY = /Registered tunnel connection|Connection [a-z0-9-]+ registered/i;
const QUICK_READY_MS = 30_000;
const NAMED_READY_MS = 20_000;

type Probe = {
	readonly available: boolean;
	readonly version?: string;
	readonly detail?: string;
	readonly hint?: string;
};

function hostnameOf(value: string): string {
	return value
		.replace(/^https?:\/\//i, "")
		.replace(/\/.*$/, "")
		.replace(/:\d+$/, "");
}

export class CloudflareReach implements ReachProvider {
	readonly id = "cloudflare" as const;
	readonly title = "Cloudflare Tunnel";
	readonly #runtime: ReachRuntime;
	readonly #listeners = new Set<() => void>();
	#active = false;
	#quick = false;
	#baseUrl: string | undefined;
	#hostname: string | undefined;
	#detail: string | undefined;
	#child: ReachChild | undefined;

	constructor(runtime: ReachRuntime) {
		this.#runtime = runtime;
	}

	subscribe(listener: () => void): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	#notify(): void {
		for (const listener of this.#listeners) listener();
	}

	async #probe(): Promise<Probe> {
		const result = await this.#runtime.run("cloudflared", ["--version"], { timeoutMs: 5_000 });
		if (result.code !== 0) {
			const missing = result.code === 127 || /ENOENT|not found|no such file/i.test(result.stderr);
			return {
				available: false,
				detail: result.stderr.trim() || "cloudflared --version failed",
				hint: missing ? INSTALL_HINT : INSTALL_HINT,
			};
		}
		return { available: true, version: result.stdout.split("\n")[0]?.trim() || result.stderr.split("\n")[0]?.trim() };
	}

	async status(): Promise<ReachStatus> {
		const probe = await this.#probe();
		if (this.#active) {
			return {
				id: this.id,
				title: this.title,
				available: probe.available,
				active: true,
				...(this.#baseUrl !== undefined ? { baseUrl: this.#baseUrl } : {}),
				allowedHosts: this.#hostname !== undefined ? [this.#hostname] : [],
				detail: this.#detail ?? (this.#quick ? "quick tunnel (ephemeral)" : "named tunnel"),
			};
		}
		return {
			id: this.id,
			title: this.title,
			available: probe.available,
			active: false,
			allowedHosts: [],
			...(probe.version !== undefined
				? { detail: probe.version }
				: probe.detail !== undefined
					? { detail: probe.detail }
					: {}),
			...(probe.hint !== undefined ? { hint: probe.hint } : {}),
		};
	}

	async start(options: ReachStartOptions): Promise<ReachStatus> {
		if (this.#active) return this.status();
		const probe = await this.#probe();
		if (!probe.available) throw new Error(probe.hint ?? probe.detail ?? "cloudflared is not available");
		const token = options.token ?? this.#runtime.env.ACODER_CLOUDFLARE_TUNNEL_TOKEN;
		const quick = options.quick === true || token === undefined || token.trim() === "";
		const child = quick
			? this.#runtime.spawn("cloudflared", ["tunnel", "--no-autoupdate", "--url", options.localUrl])
			: this.#runtime.spawn("cloudflared", ["tunnel", "--no-autoupdate", "run"], {
					env: { TUNNEL_TOKEN: token },
				});
		this.#child = child;
		const lines: string[] = [];
		const cleanups: (() => void)[] = [];
		let ready = false;
		try {
			const readyLine = await new Promise<string>((resolve, reject) => {
				const timer = setTimeout(
					() => {
						reject(
							new Error(`cloudflared did not become ready within ${quick ? QUICK_READY_MS : NAMED_READY_MS}ms`),
						);
					},
					quick ? QUICK_READY_MS : NAMED_READY_MS,
				);
				cleanups.push(() => clearTimeout(timer));
				child.onLine((line) => {
					if (lines.length < 40) lines.push(line);
					if (ready) return;
					const match = quick ? line.match(QUICK_URL) : line.match(NAMED_READY);
					if (match !== null) {
						ready = true;
						clearTimeout(timer);
						resolve(quick ? match[0] : line);
					}
				});
				child.onExit((code, signal) => {
					if (ready) return;
					clearTimeout(timer);
					reject(
						new Error(
							`cloudflared exited before it was ready (${signal ?? `code ${code ?? "?"}`}): ${lines.slice(-3).join(" | ")}`,
						),
					);
				});
			});
			this.#active = true;
			this.#quick = quick;
			if (quick) {
				this.#baseUrl = readyLine.replace(/\/$/, "");
				this.#hostname = hostnameOf(readyLine);
				this.#detail = "quick tunnel (ephemeral)";
			} else {
				this.#hostname = options.hostname === undefined ? undefined : hostnameOf(options.hostname);
				this.#baseUrl = this.#hostname === undefined ? undefined : `https://${this.#hostname}`;
				this.#detail =
					this.#hostname === undefined
						? "named tunnel (set a hostname to allow the public host)"
						: `named tunnel on ${this.#hostname}`;
			}
			child.onExit(() => {
				if (this.#child !== child) return;
				this.#child = undefined;
				this.#active = false;
				this.#notify();
			});
			this.#notify();
			return this.status();
		} catch (error) {
			this.#child = undefined;
			child.kill();
			throw error;
		} finally {
			for (const cleanup of cleanups) cleanup();
		}
	}

	async stop(): Promise<ReachStatus> {
		const child = this.#child;
		this.#child = undefined;
		this.#active = false;
		this.#baseUrl = undefined;
		this.#hostname = undefined;
		if (child !== undefined) child.kill();
		this.#notify();
		return this.status();
	}
}
