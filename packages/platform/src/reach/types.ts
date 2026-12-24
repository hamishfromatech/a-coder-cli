// The Reach provider contract: one interface for ways this loopback-only server becomes reachable from another
// device. Providers contribute a base URL, a join URL (when they know one), the host names the HTTP admission
// guard must allow, and start/stop/status. Secrets are passed in by the caller (later the secrets vault) and never
// included in status.

export type ReachId = "local" | "tailscale" | "cloudflare";

export type ReachStatus = {
	readonly id: ReachId;
	readonly title: string;
	readonly available: boolean;
	readonly active: boolean;
	/** Public or tailnet base URL, without a trailing slash. */
	readonly baseUrl?: string;
	/** A link a signed-in device opens to join (provider-specific; the owner link is added by the server later). */
	readonly joinUrl?: string;
	/** Host names the HTTP admission guard must allow while active (as clients send them, no scheme or port). */
	readonly allowedHosts: readonly string[];
	readonly detail?: string;
	readonly hint?: string;
};

export type ReachStartOptions = {
	/** The loopback URL the tunnel forwards to (`http://127.0.0.1:<port>`). */
	readonly localUrl: string;
	readonly port: number;
	/** Tailscale: `serve` (tailnet only, default) or `funnel` (public, explicit opt-in). */
	readonly mode?: "serve" | "funnel";
	/** Cloudflare: named tunnel token; from the vault in the app, or `ACODER_CLOUDFLARE_TUNNEL_TOKEN`. */
	readonly token?: string;
	/** Cloudflare: the hostname routed to the named tunnel (needed for host admission and links). */
	readonly hostname?: string;
	/** Cloudflare: use an ephemeral `trycloudflare.com` quick tunnel instead of a named tunnel. */
	readonly quick?: boolean;
};

export type RunResult = {
	readonly code: number;
	readonly stdout: string;
	readonly stderr: string;
};

export type RunOptions = {
	readonly env?: Readonly<Record<string, string | undefined>>;
	readonly timeoutMs?: number;
};

export type SpawnOptions = {
	readonly env?: Readonly<Record<string, string | undefined>>;
};

export type ReachChild = {
	readonly exited: boolean;
	onLine(listener: (line: string, stream: "stdout" | "stderr") => void): void;
	onExit(listener: (code: number | null, signal: string | null) => void): void;
	kill(): void;
};

export type ReachRuntime = {
	readonly env: Readonly<Record<string, string | undefined>>;
	run(command: string, args: readonly string[], options?: RunOptions): Promise<RunResult>;
	spawn(command: string, args: readonly string[], options?: SpawnOptions): ReachChild;
};

export type ReachProvider = {
	readonly id: ReachId;
	readonly title: string;
	status(): Promise<ReachStatus>;
	start(options: ReachStartOptions): Promise<ReachStatus>;
	stop(): Promise<ReachStatus>;
	/** Called when a provider changes state on its own (a tunnel process exiting). */
	subscribe?(listener: () => void): () => void;
};
