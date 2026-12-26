// Tailscale reach: `tailscale serve` publishes the loopback server over HTTPS on the owner's tailnet (private,
// NAT-friendly, no port forwarding). `funnel` is an explicit opt-in for public reach and follows the tailnet ACLs.

import type { ReachProvider, ReachRuntime, ReachStartOptions, ReachStatus } from "./types.ts";

type Probe = {
	readonly available: boolean;
	readonly dnsName?: string;
	readonly detail?: string;
	readonly hint?: string;
};

type TailscaleStatusJson = {
	readonly BackendState?: unknown;
	readonly Self?: { readonly DNSName?: unknown; readonly HostName?: unknown };
};

const INSTALL_HINT = "Install Tailscale and sign in: https://tailscale.com/download";
const LOGIN_HINT = "Tailscale is installed but not connected. Run `tailscale up` and sign in.";

export class TailscaleReach implements ReachProvider {
	readonly id = "tailscale" as const;
	readonly title = "Tailscale";
	readonly #runtime: ReachRuntime;
	#active = false;
	#mode: "serve" | "funnel" = "serve";
	#dnsName: string | undefined;
	#baseUrl: string | undefined;

	constructor(runtime: ReachRuntime) {
		this.#runtime = runtime;
	}

	async #probe(): Promise<Probe> {
		const result = await this.#runtime.run("tailscale", ["status", "--json"], { timeoutMs: 5_000 });
		if (result.code !== 0) {
			const missing = result.code === 127 || /ENOENT|not found|no such file/i.test(result.stderr);
			return {
				available: false,
				detail: result.stderr.trim() || "tailscale status failed",
				hint: missing ? INSTALL_HINT : LOGIN_HINT,
			};
		}
		let parsed: TailscaleStatusJson;
		try {
			const value: unknown = JSON.parse(result.stdout);
			if (value === null || typeof value !== "object" || Array.isArray(value)) {
				return { available: false, detail: "tailscale status returned invalid JSON", hint: LOGIN_HINT };
			}
			parsed = value as TailscaleStatusJson;
		} catch {
			return { available: false, detail: "tailscale status returned invalid JSON", hint: LOGIN_HINT };
		}
		const rawDns = parsed.Self?.DNSName;
		const dnsName = typeof rawDns === "string" ? rawDns.replace(/\.$/, "") : undefined;
		if (
			typeof parsed.BackendState !== "string" ||
			parsed.BackendState !== "Running" ||
			dnsName === undefined ||
			dnsName === ""
		) {
			return {
				available: false,
				detail: `tailscale is ${typeof parsed.BackendState === "string" ? parsed.BackendState : "not running"}`,
				hint: LOGIN_HINT,
			};
		}
		return { available: true, dnsName };
	}

	async status(): Promise<ReachStatus> {
		const probe = await this.#probe();
		const dnsName = this.#dnsName ?? probe.dnsName;
		const active = this.#active && probe.available;
		if (active && dnsName !== undefined) {
			this.#dnsName = dnsName;
			this.#baseUrl = `https://${dnsName}`;
		}
		return {
			id: this.id,
			title: this.title,
			available: probe.available,
			active,
			...(active && this.#baseUrl !== undefined ? { baseUrl: this.#baseUrl } : {}),
			allowedHosts: active && dnsName !== undefined ? [dnsName] : [],
			...(active
				? { detail: `Tailscale ${this.#mode} on ${dnsName}` }
				: probe.detail !== undefined
					? { detail: probe.detail }
					: {}),
			...(probe.hint !== undefined ? { hint: probe.hint } : {}),
		};
	}

	async start(options: ReachStartOptions): Promise<ReachStatus> {
		const probe = await this.#probe();
		if (!probe.available || probe.dnsName === undefined) {
			throw new Error(probe.hint ?? probe.detail ?? "tailscale is not available");
		}
		const mode = options.mode ?? "serve";
		const command = mode === "funnel" ? "funnel" : "serve";
		const result = await this.#runtime.run("tailscale", [command, "--bg", "--https=443", options.localUrl], {
			timeoutMs: 15_000,
		});
		if (result.code !== 0) {
			throw new Error(result.stderr.trim() || `tailscale ${command} failed (exit ${result.code})`);
		}
		this.#active = true;
		this.#mode = mode;
		this.#dnsName = probe.dnsName;
		this.#baseUrl = `https://${probe.dnsName}`;
		return this.status();
	}

	async stop(): Promise<ReachStatus> {
		if (this.#active) {
			const command = this.#mode === "funnel" ? "funnel" : "serve";
			await this.#runtime.run("tailscale", [command, "--https=443", "off"], { timeoutMs: 10_000 });
			this.#active = false;
		}
		return this.status();
	}
}
