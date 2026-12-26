import { useCallback, useEffect, useState } from "react";
import QRCode from "qrcode";
import { Copy, Globe, Loader2, RefreshCw, ShieldAlert } from "lucide-react";
import {
	platformHealth,
	platformReachOff,
	platformReachOn,
	platformReachStatus,
	type PlatformReachStatus,
} from "../../lib/platform-server.ts";

export type ReachClient = {
	status(): Promise<readonly PlatformReachStatus[]>;
	on(input: {
		readonly provider: "tailscale" | "cloudflare";
		readonly mode?: "serve" | "funnel";
		readonly token?: string;
		readonly hostname?: string;
		readonly quick?: boolean;
	}): Promise<PlatformReachStatus>;
	off(provider: "tailscale" | "cloudflare"): Promise<PlatformReachStatus>;
	health(): Promise<boolean>;
};

export const defaultReachClient: ReachClient = {
	status: platformReachStatus,
	on: platformReachOn,
	off: platformReachOff,
	health: platformHealth,
};

function ReachLink({ url, label }: { readonly url: string; readonly label: string }) {
	const [qr, setQr] = useState<string | null>(null);
	useEffect(() => {
		let alive = true;
		void QRCode.toDataURL(url, { width: 160, margin: 1 })
			.then((dataUrl) => {
				if (alive) setQr(dataUrl);
			})
			.catch(() => {
				if (alive) setQr(null);
			});
		return () => {
			alive = false;
		};
	}, [url]);
	return (
		<div className="flex items-start gap-3 rounded border border-pi-border bg-pi-surface-raised/40 p-2" data-reach-link={label}>
			{qr !== null && <img src={qr} alt={`QR code for ${label}`} className="h-[120px] w-[120px] rounded bg-white p-1" />}
			<div className="min-w-0 flex-1 space-y-1">
				<div className="font-mono text-4xs uppercase tracking-wide text-pi-text-faint">{label}</div>
				<div className="break-all font-mono text-2xs text-pi-text">{url}</div>
				<button
					type="button"
					onClick={() => void navigator.clipboard.writeText(url).catch(() => undefined)}
					className="inline-flex h-7 items-center gap-1.5 rounded-md bg-pi-surface-raised px-2.5 text-2xs font-medium text-pi-text-secondary shadow-ring transition-hover hover:bg-pi-surface-overlay hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none"
				>
					<Copy className="h-3 w-3" /> Copy link
				</button>
			</div>
		</div>
	);
}

/** Roam/Share sheet content: Local, Tailscale and Cloudflare providers with links, QR, toggles and warnings. */
export function ReachSharePanel({ client = defaultReachClient }: { client?: ReachClient }) {
	const [statuses, setStatuses] = useState<readonly PlatformReachStatus[]>([]);
	const [healthy, setHealthy] = useState<boolean | null>(null);
	const [loading, setLoading] = useState(false);
	const [busy, setBusy] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [confirm, setConfirm] = useState<{
		readonly provider: "tailscale" | "cloudflare";
		readonly mode?: "serve" | "funnel";
		readonly quick?: boolean;
		readonly token?: string;
		readonly hostname?: string;
	} | null>(null);
	const [token, setToken] = useState("");
	const [hostname, setHostname] = useState("");

	const refresh = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const [list, health] = await Promise.all([client.status(), client.health().catch(() => false)]);
			setStatuses(list);
			setHealthy(health);
		} catch (loadError) {
			setError(loadError instanceof Error ? loadError.message : String(loadError));
		} finally {
			setLoading(false);
		}
	}, [client]);

	useEffect(() => {
		void refresh();
	}, [refresh]);

	const run = async (label: string, action: () => Promise<unknown>): Promise<void> => {
		setBusy(label);
		setError(null);
		try {
			await action();
			await refresh();
		} catch (actionError) {
			setError(actionError instanceof Error ? actionError.message : String(actionError));
		} finally {
			setBusy(null);
		}
	};

	const enable = (provider: "tailscale" | "cloudflare", options: {
		readonly mode?: "serve" | "funnel";
		readonly quick?: boolean;
		readonly token?: string;
		readonly hostname?: string;
	}) => {
		setConfirm(null);
		void run(`on:${provider}`, () =>
			client.on({
				provider,
				...(options.mode === undefined ? {} : { mode: options.mode }),
				...(options.quick === true ? { quick: true } : {}),
				...(options.token === undefined || options.token === "" ? {} : { token: options.token }),
				...(options.hostname === undefined || options.hostname === "" ? {} : { hostname: options.hostname }),
			}),
		);
	};

	const publicActive = statuses.some(
		(status) =>
			status.active &&
			(status.id === "cloudflare" || (status.id === "tailscale" && /funnel/i.test(`${status.detail ?? ""} ${status.baseUrl ?? ""}`))),
	);
	const byId = new Map(statuses.map((status) => [status.id, status]));

	return (
		<div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-reach-panel>
			<div className="flex shrink-0 items-center gap-2 border-b border-pi-border bg-pi-surface px-3 py-2">
				<Globe className="h-3.5 w-3.5 text-pi-text-muted" />
				<span className="flex-1 text-xs font-semibold text-pi-text">Roam & Share</span>
				{healthy !== null && (
					<span className={`text-3xs ${healthy ? "text-pi-success" : "text-pi-error"}`} data-reach-health>
						{healthy ? "Healthy" : "Unreachable"}
					</span>
				)}
				<button
					type="button"
					onClick={() => void refresh()}
					className="inline-flex h-7 items-center gap-1.5 rounded-md bg-pi-surface-raised px-2.5 text-2xs font-medium text-pi-text-secondary shadow-ring transition-hover hover:bg-pi-surface-overlay hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none"
				>
					{loading ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />} Refresh
				</button>
			</div>
			{error !== null && (
				<div className="shrink-0 border-b border-pi-border px-3 py-1.5 text-2xs text-pi-error">{error}</div>
			)}
			{publicActive && (
				<div className="shrink-0 border-b border-pi-warning/40 bg-pi-warning/10 px-3 py-2 text-2xs text-pi-warning" data-public-warning>
					Public exposure: this server is reachable from the internet. Anyone with the link and owner or device sign-in can
					reach it; disable the provider when finished.
				</div>
			)}
			<div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
				{(["local", "tailscale", "cloudflare"] as const).map((id) => {
					const status = byId.get(id);
					if (status === undefined) return null;
					const isExternal = id !== "local";
					return (
						<section key={id} className="rounded border border-pi-border p-2.5" data-reach-provider={id}>
							<div className="mb-1.5 flex items-center gap-2">
								<span className="text-xs font-medium text-pi-text">{status.title}</span>
								<span
									className={`rounded px-1 py-0.5 text-3xs ${
										status.active
											? "bg-pi-success/15 text-pi-success"
											: status.available
												? "bg-pi-surface-raised text-pi-text-muted"
												: "bg-pi-warning/15 text-pi-warning"
									}`}
								>
									{status.active ? "Active" : status.available ? "Available" : "Unavailable"}
								</span>
								{isExternal && status.active && (
									<button
										type="button"
										onClick={() => void run(`off:${id}`, () => client.off(id))}
										disabled={busy !== null}
										className="ml-auto rounded border border-pi-border px-1.5 py-0.5 text-3xs text-pi-text-muted hover:text-pi-error disabled:opacity-50"
									>
										Disable
									</button>
								)}
							</div>
							{status.hint !== undefined && status.hint !== "" && (
								<p className="mb-1.5 text-2xs leading-relaxed text-pi-text-faint">{status.hint}</p>
							)}
							{status.detail !== undefined && status.detail !== "" && (
								<p className="mb-1.5 text-2xs leading-relaxed text-pi-text-muted">{status.detail}</p>
							)}
							{status.baseUrl !== undefined && status.baseUrl !== "" && status.active && (
								<div className="space-y-1.5">
									<ReachLink url={status.baseUrl} label={`${status.title} link`} />
									{status.joinUrl !== undefined && status.joinUrl !== "" && status.joinUrl !== status.baseUrl && (
										<ReachLink url={status.joinUrl} label={`${status.title} join link`} />
									)}
								</div>
							)}
							{id === "local" && (
								<p className="text-2xs text-pi-text-faint">
									Loopback only. Enable Tailscale or Cloudflare to reach this server from another device.
								</p>
							)}
							{id === "tailscale" && status.available && !status.active && (
								<div className="flex flex-wrap gap-1.5">
									<button
										type="button"
										onClick={() => enable("tailscale", { mode: "serve" })}
										disabled={busy !== null}
										className="rounded border border-pi-border px-2 py-1 text-3xs text-pi-text-muted hover:text-pi-text disabled:opacity-50"
									>
										Enable tailnet
									</button>
									<button
										type="button"
										onClick={() => enable("tailscale", { mode: "funnel" })}
										disabled={busy !== null}
										className="flex items-center gap-1 rounded border border-pi-warning/50 px-2 py-1 text-3xs text-pi-warning hover:bg-pi-warning/10 disabled:opacity-50"
									>
										<ShieldAlert className="h-3 w-3" /> Expose publicly (funnel)
									</button>
								</div>
							)}
							{id === "tailscale" && !status.available && (
								<p className="text-2xs text-pi-text-faint">
									Install Tailscale and run <code className="font-mono">tailscale up</code>, then refresh.
								</p>
							)}
							{id === "cloudflare" && status.available && !status.active && (
								<div className="space-y-2">
									<div className="flex flex-wrap gap-1.5">
										<button
											type="button"
											onClick={() =>
												setConfirm({ provider: "cloudflare", quick: true })
											}
											disabled={busy !== null}
											className="flex items-center gap-1 rounded border border-pi-warning/50 px-2 py-1 text-3xs text-pi-warning hover:bg-pi-warning/10 disabled:opacity-50"
										>
											<ShieldAlert className="h-3 w-3" /> Quick tunnel (public)
										</button>
									</div>
									<div className="space-y-1 border-t border-pi-border pt-2">
										<input
											aria-label="Cloudflare tunnel token"
											type="password"
											placeholder="Named tunnel token (from the secrets vault)"
											value={token}
											onChange={(event) => setToken(event.target.value)}
											className="w-full rounded border border-pi-border bg-pi-surface px-1.5 py-1 font-mono text-2xs text-pi-text"
										/>
										<input
											aria-label="Cloudflare tunnel hostname"
											placeholder="coder.example.com"
											value={hostname}
											onChange={(event) => setHostname(event.target.value)}
											className="w-full rounded border border-pi-border bg-pi-surface px-1.5 py-1 font-mono text-2xs text-pi-text"
										/>
										<button
											type="button"
											onClick={() =>
												setConfirm({
													provider: "cloudflare",
													token,
													hostname,
												})
											}
											disabled={busy !== null || token.trim() === "" || hostname.trim() === ""}
											className="flex items-center gap-1 rounded border border-pi-warning/50 px-2 py-1 text-3xs text-pi-warning hover:bg-pi-warning/10 disabled:opacity-50"
										>
											<ShieldAlert className="h-3 w-3" /> Start named tunnel (public)
										</button>
									</div>
								</div>
							)}
							{id === "cloudflare" && !status.available && (
								<p className="text-2xs text-pi-text-faint">
									Install cloudflared and sign in with <code className="font-mono">cloudflared tunnel login</code>, then refresh.
								</p>
							)}
						</section>
					);
				})}
				{statuses.length === 0 && !loading && error === null && (
					<div className="text-2xs text-pi-text-faint">No reach providers reported.</div>
				)}
				{confirm !== null && (
					<div className="rounded border border-pi-warning/60 bg-pi-warning/10 p-2.5" data-reach-confirm>
						<div className="mb-1 flex items-center gap-1.5 text-2xs font-medium text-pi-warning">
							<ShieldAlert className="h-3.5 w-3.5" /> Expose this server publicly?
						</div>
						<p className="mb-2 text-2xs leading-relaxed text-pi-text-muted">
							This creates a public internet address for the A-Coder platform server. Keep owner/device sign-in enabled and
							disable the tunnel when finished.
						</p>
						<div className="flex gap-1.5">
							<button
								type="button"
								onClick={() => {
									const options = confirm;
									setConfirm(null);
									enable(options.provider, options);
								}}
								className="rounded bg-pi-warning px-2 py-1 text-3xs font-medium text-pi-bg"
							>
								Expose publicly
							</button>
							<button
								type="button"
								onClick={() => setConfirm(null)}
								className="rounded border border-pi-border px-2 py-1 text-3xs text-pi-text-muted"
							>
								Cancel
							</button>
						</div>
					</div>
				)}
			</div>
		</div>
	);
}
