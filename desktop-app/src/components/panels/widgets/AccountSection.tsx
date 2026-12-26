import { Check, ChevronDown, Copy, Eye, EyeOff, KeyRound, LayoutGrid, Loader2, LogOut, RefreshCw, Rows3, X } from "lucide-react";
import type { CloudUsageRange, CloudUsageReport, OAuthLoginEvent } from "../../../lib/rpc";
import { useCallback, useEffect, useState } from "react";
import { Card, CardBody, CardHeader } from "../../ui/Card";
import * as rpc from "../../../lib/rpc";
import { openExternalLink } from "../../../lib/external-link";
import {
	groupedProviders,
	type ProviderSpec,
} from "../../../lib/providers";

interface ProviderCredential {
	type: string;
	key?: string;
	access?: string;
	refresh?: string;
	expires?: number;
	email?: string;
	account?: string;
	[key: string]: unknown;
}

function getProviderCredentials(
	auth: Record<string, unknown>,
	providerId: string,
): ProviderCredential | undefined {
	const entry = auth[providerId];
	if (!entry || typeof entry !== "object") return undefined;
	return entry as ProviderCredential;
}

/**
 * Account section — one card per supported AI provider.
 *
 * Three auth surfaces depending on what the cli knows how to do:
 *
 *   - `oauth: true`        — fires `/login <id>` through the engine (device
 *                           code flow handled by the cli).
 *   - `complex: true`      — multi-field or ambient auth (AWS, gcloud, CF).
 *                           We link the user to the right console + env vars
 *                           rather than offering a paste input.
 *   - "regular"            — single API key, paste-back input writes to
 *                           `auth.json` via `write_auth_file`.
 */
export function AccountSection() {
	const [auth, setAuth] = useState<Record<string, unknown>>({});
	const [loadError, setLoadError] = useState<string | null>(null);
	const [view, setView] = useState<"list" | "grid">(() => {
		try {
			return localStorage.getItem("a-coder-providers-view") === "grid" ? "grid" : "list";
		} catch {
			return "list";
		}
	});
	const [saveStatus, setSaveStatus] = useState<
		{ providerId: string; kind: "success" | "error"; message: string } | null
	>(null);

	const reload = useCallback(async () => {
		try {
			const data = await rpc.readAuthFile();
			setAuth((data as Record<string, unknown>) ?? {});
			setLoadError(null);
		} catch (e) {
			setLoadError(String(e));
		}
	}, []);

	const notifyAuthChanged = useCallback(() => {
		window.dispatchEvent(new CustomEvent("a-coder:auth-changed"));
	}, []);

	useEffect(() => {
		void reload();
	}, [reload]);

	const handleSignOut = useCallback(
		async (providerId: string) => {
			try {
				const next = { ...auth };
				delete next[providerId];
				await rpc.writeAuthFile({ value: next });
				setAuth(next);
				notifyAuthChanged();
				try {
					await rpc.reloadAuth();
				} catch (reloadErr) {
					console.warn("Engine auth reload failed after sign out", reloadErr);
				}
			} catch (e) {
				setSaveStatus({
					providerId,
					kind: "error",
					message: e instanceof Error ? e.message : String(e),
				});
			}
		},
		[auth, notifyAuthChanged],
	);

	const handlePasteKey = useCallback(
		async (providerId: string, key: string) => {
			const trimmed = key.trim();
			if (!trimmed) return;
			const next = {
				...auth,
				[providerId]: { type: "api_key", key: trimmed },
			};
			try {
				await rpc.writeAuthFile({ value: next });
				setAuth(next);
				notifyAuthChanged();
				let reloadWarning = "";
				try {
					await rpc.reloadAuth();
				} catch (reloadErr) {
					// Engine refresh is a nice-to-have; the file write already
					// succeeded. Warn rather than failing the whole save.
					reloadWarning = reloadErr instanceof Error ? reloadErr.message : String(reloadErr);
					console.warn("Engine auth reload failed", reloadErr);
				}
				setSaveStatus({
					providerId,
					kind: "success",
					message: reloadWarning
						? `Saved, but the running engine didn't pick it up: ${reloadWarning}`
						: "API key saved and ready to use.",
				});
			} catch (e) {
				setSaveStatus({
					providerId,
					kind: "error",
					message: e instanceof Error ? e.message : String(e),
				});
			}
		},
		[auth, notifyAuthChanged],
	);

	// Live state machine fed by the engine's `oauth_login_status` events:
	// started -> (browser | device_code | progress)+ -> success | error.
	const [oauthFlow, setOauthFlow] = useState<OAuthLoginEvent | null>(null);

	useEffect(() => {
		const onStatus = (e: Event) => {
			const flow = (e as CustomEvent<OAuthLoginEvent>).detail;
			setOauthFlow(flow);
			if (flow.phase === "success" || flow.phase === "error") {
				if (flow.phase === "success") void reload();
				// Keep the finished state visible briefly, then clear.
				setTimeout(() => setOauthFlow(null), flow.phase === "error" ? 6000 : 4000);
			}
		};
		window.addEventListener("a-coder:oauth-status", onStatus);
		return () => window.removeEventListener("a-coder:oauth-status", onStatus);
	}, [reload]);

	const handleOAuthSignIn = useCallback(
		async (providerId: string) => {
			setOauthFlow({ type: "oauth_login_status", providerId, phase: "started" });
			try {
				await rpc.oauthLogin(providerId);
			} catch (e) {
				setOauthFlow(null);
				setSaveStatus({
					providerId,
					kind: "error",
					message: e instanceof Error ? e.message : String(e),
				});
			}
			// Safety net: re-read auth.json in case events were missed.
			setTimeout(() => void reload(), 15_000);
		},
		[reload],
	);

	const groups = groupedProviders();

	return (
		<div className="space-y-5">
			<div className="flex items-start justify-between gap-4">
				<div>
					<h2 className="text-[15px] font-semibold tracking-tight transition-smooth hover:text-pi-text-secondary">Providers</h2>
					<p className="mt-0.5 text-2xs leading-relaxed text-pi-text-muted">
						Sign in to an AI provider so the assistant can talk to it. OAuth
						opens the provider's website; API keys stay on your machine. Some
						providers also accept environment variables.
					</p>
				</div>
				<div
					role="group"
					aria-label="Providers layout"
					className="mt-0.5 flex shrink-0 items-center rounded-pi-md border border-pi-border p-0.5"
				>
					{(
						[
							["list", "List view", Rows3],
							["grid", "Grid view", LayoutGrid],
						] as const
					).map(([id, label, Icon]) => (
						<button
							key={id}
							type="button"
							aria-pressed={view === id}
							aria-label={label}
							title={label}
							onClick={() => {
								setView(id);
								try {
									localStorage.setItem("a-coder-providers-view", id);
								} catch {
									// ignore
								}
							}}
							className={`flex h-6 w-6 items-center justify-center rounded-[5px] transition-hover focus-visible:shadow-focus focus-visible:outline-none ${
								view === id
									? "bg-pi-surface-raised text-pi-text"
									: "text-pi-text-faint hover:text-pi-text"
							}`}
						>
							<Icon className="h-3.5 w-3.5" />
						</button>
					))}
				</div>
			</div>

			<HostedModelsCard />

			{getProviderCredentials(auth, "ollama-cloud") && <OllamaCloudUsageCard />}

			{loadError && (
				<div className="rounded-md bg-pi-error-soft px-3 py-2 text-2xs text-pi-error transition-smooth">
					Couldn't read auth.json: {loadError}
				</div>
			)}

			{groups.map(({ group, providers }) => (
				<section key={group} className="space-y-2">
					<header className="flex items-baseline gap-2 px-1 transition-smooth hover:text-pi-text-secondary">
						<h3 className="text-3xs font-semibold uppercase tracking-[0.08em] text-pi-text-faint">
							{group}
						</h3>
						<span className="text-3xs text-pi-text-faint">
							{providers.length} provider{providers.length === 1 ? "" : "s"}
						</span>
					</header>
					<div className={view === "grid" ? "grid grid-cols-1 gap-2 sm:grid-cols-2" : "space-y-2"}>
						{providers.map((p) => (
							<ProviderCard
								key={p.id}
								provider={p}
								credential={getProviderCredentials(auth, p.id)}
								oauthFlow={oauthFlow?.providerId === p.id ? oauthFlow : null}
								saveStatus={saveStatus?.providerId === p.id ? saveStatus : null}
								onClearSaveStatus={() => setSaveStatus(null)}
								onSignOut={() => void handleSignOut(p.id)}
								onPasteKey={(key) => void handlePasteKey(p.id, key)}
								onOAuth={() => void handleOAuthSignIn(p.id)}
							/>
						))}
					</div>
				</section>
			))}

			<div className="rounded-md bg-pi-surface-raised px-3 py-2.5 text-2xs text-pi-text-muted shadow-ring transition-smooth hover:bg-pi-surface-overlay">
				Many providers accept environment variables too (e.g.{" "}
				<code className="font-mono text-pi-text">ANTHROPIC_API_KEY</code>,
				{" "}<code className="font-mono text-pi-text">OPENAI_API_KEY</code>) —
				already-set env vars work without signing in here.
			</div>
		</div>
	);
}

function ProviderCard({
	provider,
	credential,
	oauthFlow,
	saveStatus,
	onClearSaveStatus,
	onSignOut,
	onPasteKey,
	onOAuth,
}: {
	provider: ProviderSpec;
	credential: ProviderCredential | undefined;
	oauthFlow: OAuthLoginEvent | null;
	saveStatus: { kind: "success" | "error" | "info"; message: string } | null;
	onClearSaveStatus: () => void;
	onSignOut: () => void;
	onPasteKey: (key: string) => void;
	onOAuth: () => void;
}) {
	const [expanded, setExpanded] = useState(false);
	const [apiKey, setApiKey] = useState("");
	const [showKey, setShowKey] = useState(false);

	const signedIn = Boolean(credential);
	const isOAuth = credential?.type === "oauth";
	const isApiKey = credential?.type === "api_key";

	const statusLabel = signedIn
		? isOAuth
			? `Signed in (OAuth${credential?.email ? ` · ${credential.email}` : ""})`
			: isApiKey
				? "Signed in (API key)"
				: "Signed in"
		: "Not signed in";

	return (
		<Card className="transition-smooth hover:shadow-card-hover">
			<div className="flex items-start gap-3 px-4 py-3">
				<div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-gradient-to-br from-pi-accent to-pi-accent-hover font-semibold text-xs text-white active-press transition-smooth group-hover:opacity-80">
					{provider.label
						.replace(/\(.*?\)/g, "")
						.trim()
						.slice(0, 1)
						.toUpperCase()}
				</div>
				<div className="min-w-0 flex-1">
					<div className="flex flex-wrap items-center gap-2">
						<span className="text-xs font-semibold text-pi-text transition-smooth hover:text-pi-text-secondary">
							{provider.label}
						</span>
						{signedIn ? (
							<span className="inline-flex items-center gap-1 rounded-full bg-pi-success/15 px-1.5 py-0.5 text-3xs font-semibold uppercase tracking-wider text-pi-success transition-smooth hover:bg-pi-success/20">
								<Check className="h-2.5 w-2.5" />
								Connected
							</span>
						) : (
							<span className="inline-flex items-center gap-1 rounded-full bg-pi-surface-overlay px-1.5 py-0.5 text-3xs font-semibold uppercase tracking-wider text-pi-text-muted transition-smooth hover:bg-pi-surface-raised">
								Not connected
							</span>
						)}
					</div>
					<div className="mt-0.5 text-2xs text-pi-text-muted transition-smooth">
						{provider.hint}
					</div>
					<div className="mt-0.5 truncate text-3xs font-mono text-pi-text-faint">
						{statusLabel}
					</div>
				</div>
				<div className="flex shrink-0 flex-col items-end gap-1.5">
					{signedIn ? (
						<button
							type="button"
							onClick={onSignOut}
							className={`inline-flex h-7 items-center gap-1 rounded-md bg-pi-surface-overlay px-2.5 text-2xs font-medium transition-hover active-press hover:bg-pi-error-soft hover:text-pi-error`}
						>
							<LogOut className="h-3 w-3" />
							Sign out
						</button>
					) : provider.complex ? (
						<a
							href={provider.consoleUrl}
							target="_blank"
							rel="noopener noreferrer"
							className={`inline-flex h-7 items-center gap-1 rounded-md bg-pi-surface-overlay px-2.5 text-2xs font-medium transition-hover active-press hover:bg-pi-surface-overlay hover:text-pi-text`}
						>
							Set up
						</a>
					) : (
						<div className="flex items-center gap-1.5">
							{provider.oauth && (
								<button
									type="button"
									onClick={onOAuth}
									disabled={Boolean(oauthFlow)}
									className={`inline-flex h-7 items-center gap-1 rounded-md bg-pi-accent px-2.5 text-2xs font-semibold text-pi-accent-foreground transition-hover active-press hover:bg-pi-accent-hover disabled:cursor-not-allowed disabled:opacity-60`}
								>
									{oauthFlow ? (
										<Loader2 className="h-3 w-3 animate-spin" />
									) : (
										<KeyRound className="h-3 w-3" />
									)}
									{oauthFlow ? "Signing in…" : "Sign in"}
								</button>
							)}
							<button
								type="button"
								onClick={() => setExpanded((v) => !v)}
								className={`inline-flex h-7 items-center gap-1 rounded-md bg-pi-surface-overlay px-2.5 text-2xs font-medium transition-hover active-press hover:bg-pi-surface-overlay hover:text-pi-text`}
							>
								Use API key
								<ChevronDown
									className={`h-3 w-3 transition-transform ${expanded ? "rotate-180" : ""}`}
								/>
							</button>
						</div>
					)}
				</div>
			</div>

			{!signedIn && oauthFlow && (
				<div className="space-y-2 border-t border-pi-border bg-pi-bg/50 px-4 py-3">
					<p className="flex items-center gap-2 text-2xs font-medium text-pi-text">
						{oauthFlow.phase === "success" ? (
							<Check className="h-3 w-3 text-pi-success" />
						) : oauthFlow.phase === "error" ? (
							<X className="h-3 w-3 text-pi-error" />
						) : (
							<Loader2 className="h-3 w-3 shrink-0 animate-spin text-pi-accent" />
						)}
						{oauthFlow.phase === "started" && "Starting sign-in…"}
						{oauthFlow.phase === "browser" && "Finish signing in in your browser…"}
						{oauthFlow.phase === "device_code" && "Enter the code below in your browser"}
						{oauthFlow.phase === "progress" && (oauthFlow.message || "Working…")}
						{oauthFlow.phase === "success" && "Signed in — credentials saved."}
						{oauthFlow.phase === "error" && (oauthFlow.message || "Sign-in failed.")}
					</p>
					{oauthFlow.phase === "browser" && oauthFlow.url && (
						<>
							<div className="flex items-center gap-2">
								<a
									href={oauthFlow.url}
									target="_blank"
									rel="noopener noreferrer"
									className="inline-flex h-7 items-center gap-1.5 rounded-md bg-pi-surface-overlay px-2.5 text-2xs font-medium text-pi-text transition-hover hover:bg-pi-surface-raised"
								>
									<RefreshCw className="h-3 w-3" />
									Open sign-in page ↗
								</a>
								<span className="truncate font-mono text-3xs text-pi-text-faint">
									{oauthFlow.url}
								</span>
							</div>
							<p className="text-3xs text-pi-text-faint">
								{oauthFlow.instructions ??
									"Complete the login in your browser. If the browser is on another machine, paste the final redirect URL here."}
							</p>
						</>
					)}
					{oauthFlow.phase === "device_code" && oauthFlow.userCode && (
						<div className="flex items-center gap-2">
							<code className="rounded bg-pi-surface-overlay px-2 py-0.5 font-mono text-xs font-semibold tracking-widest text-pi-text">
								{oauthFlow.userCode}
							</code>
							<button
								type="button"
								onClick={() => {
									void navigator.clipboard.writeText(oauthFlow.userCode ?? "");
								}}
								className="inline-flex h-6 items-center gap-1 rounded-md bg-pi-surface-overlay px-2 text-3xs font-medium text-pi-text-muted transition-hover hover:bg-pi-surface-raised hover:text-pi-text"
							>
								<Copy className="h-3 w-3" />
								Copy
							</button>
							{oauthFlow.verificationUri && (
								<a
									href={oauthFlow.verificationUri}
									target="_blank"
									rel="noopener noreferrer"
									className="text-3xs text-pi-accent underline-offset-2 transition-hover hover:underline"
								>
									{oauthFlow.verificationUri.replace(/^https?:\/\//, "")} ↗
								</a>
							)}
						</div>
					)}
				</div>
			)}

			{!signedIn && provider.complex && provider.envVars.length > 0 && (
				<div className="space-y-1.5 border-t border-pi-border bg-pi-bg/50 px-4 py-2.5 transition-smooth hover:bg-pi-bg/60">
					<p className="text-2xs text-pi-text-muted">
						This provider reads from environment variables. Set one of:
					</p>
					<div className="flex flex-wrap gap-1.5">
						{provider.envVars.map((v) => (
							<code
								key={v}
								className={`rounded bg-pi-surface-overlay px-1.5 py-0.5 font-mono text-3xs text-pi-text transition-smooth hover:bg-pi-surface-raised`}
							>
								{v}
							</code>
						))}
					</div>
				</div>
			)}

			{!signedIn && expanded && !provider.complex && (
				<div className="space-y-2 border-t border-pi-border bg-pi-bg/50 px-4 py-3 transition-smooth">
					<p className="text-2xs text-pi-text-muted">
						Get an API key from{" "}
						<a
							href={provider.consoleUrl}
							target="_blank"
							rel="noopener noreferrer"
							className={`transition-hover hover:underline`}
						>
							{provider.label}'s website
						</a>{" "}
						and paste it here. It stays on your machine.
						{provider.envVars.length > 0 && (
							<>
								{" "}
								Or set{" "}
								<code className="font-mono text-pi-text">
									{provider.envVars[0]}
								</code>{" "}
								in your shell.
							</>
						)}
					</p>
					<div className="flex gap-2">
						<div className="relative flex-1">
							<input
								type={showKey ? "text" : "password"}
								value={apiKey}
								onChange={(e) => setApiKey(e.target.value)}
								placeholder="Paste API key…"
								spellCheck={false}
								autoComplete="off"
								className={`w-full rounded-md bg-pi-surface-raised py-1.5 pl-3 pr-9 text-xs font-mono text-pi-text placeholder:text-pi-text-faint shadow-ring transition-smooth focus:shadow-focus focus:outline-none`}
							/>
							<button
								type="button"
								onClick={() => setShowKey((v) => !v)}
								className={`absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-pi-text-faint transition-hover active-press hover:text-pi-text`}
								title={showKey ? "Hide key" : "Show key"}
							>
								{showKey ? (
									<EyeOff className="h-3.5 w-3.5" />
								) : (
									<Eye className="h-3.5 w-3.5" />
								)}
							</button>
						</div>
						<button
							type="button"
							disabled={!apiKey.trim()}
							onClick={() => {
								onPasteKey(apiKey);
								setApiKey("");
								setExpanded(false);
							}}
							className={`inline-flex h-8 items-center gap-1 rounded-md bg-pi-accent px-3 text-xs font-semibold text-pi-accent-foreground transition-hover active-press hover:bg-pi-accent-hover disabled:cursor-not-allowed disabled:opacity-50`}
						>
							Save key
						</button>
						<button
							type="button"
							onClick={() => {
								setApiKey("");
								setExpanded(false);
							}}
							className={`inline-flex h-8 items-center rounded-md px-2 text-pi-text-muted transition-hover active-press hover:bg-pi-surface-raised`}
						>
							<X className="h-3.5 w-3.5" />
						</button>
					</div>
					{saveStatus && (
						<div
							className={`rounded-md px-3 py-2 text-2xs transition-smooth ${
								saveStatus.kind === "success"
									? "bg-pi-success/15 text-pi-success"
									: "bg-pi-error-soft text-pi-error"
							}`}
						>
							<div className="flex items-start justify-between gap-2">
								<span>{saveStatus.message}</span>
								<button
									type="button"
									onClick={onClearSaveStatus}
									className="shrink-0 rounded p-0.5 text-current/70 transition-hover active-press hover:bg-pi-surface-raised"
									aria-label="Dismiss"
								>
									<X className="h-3 w-3" />
								</button>
							</div>
						</div>
					)}
				</div>
			)}
			</Card>
	);
}

const USAGE_RANGES: CloudUsageRange[] = ["24h", "7d", "30d"];

function formatUsd(value: number | undefined): string {
	return typeof value === "number" ? `$${value.toFixed(2)}` : "—";
}

function formatCount(value: number | undefined): string {
	return typeof value === "number" ? value.toLocaleString() : "—";
}

function formatReset(value: string | undefined): string {
	if (!value) return "";
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return "";
	return date.toLocaleString(undefined, {
		month: "short",
		day: "numeric",
		hour: "2-digit",
		minute: "2-digit",
	});
}

/** Ollama Cloud account usage + remaining credits, for signed-in users. */
function OllamaCloudUsageCard() {
	const [range, setRange] = useState<CloudUsageRange>("24h");
	const [report, setReport] = useState<CloudUsageReport | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(
		async (next: CloudUsageRange) => {
			setBusy(true);
			setError(null);
			try {
				setReport(await rpc.getCloudUsage({ range: next }));
			} catch (e) {
				setError(e instanceof Error ? e.message : String(e));
			} finally {
				setBusy(false);
			}
		},
		[],
	);

	useEffect(() => {
		void load("24h");
	}, [load]);

	const totals = report?.usage.totals;
	const included = report?.balance?.included;
	const session = included?.session;
	const weekly = included?.weekly;
	const purchased = report?.balance?.purchased?.balance_usd;

	return (
		<Card>
			<CardHeader className="flex items-center gap-3">
				<div className="min-w-0 flex-1">
					<div className="flex items-center gap-2">
						<span className="text-xs font-semibold text-pi-text">Ollama Cloud usage</span>
						{busy && <Loader2 className="h-3 w-3 animate-spin text-pi-text-faint" />}
					</div>
					<p className="mt-0.5 text-2xs text-pi-text-muted">
						Account-wide requests, tokens, credits and remaining balance.
					</p>
				</div>
				<div className="flex shrink-0 items-center rounded-pi-md border border-pi-border p-0.5">
					{USAGE_RANGES.map((value) => (
						<button
							key={value}
							type="button"
							aria-pressed={range === value}
							onClick={() => {
								setRange(value);
								void load(value);
							}}
							className={`flex h-6 items-center rounded-[5px] px-2 font-mono text-3xs transition-hover focus-visible:shadow-focus focus-visible:outline-none ${
								range === value
									? "bg-pi-surface-overlay text-pi-text"
									: "text-pi-text-faint hover:text-pi-text"
							}`}
						>
							{value}
						</button>
					))}
				</div>
				<button
					type="button"
					onClick={() => void load(range)}
					disabled={busy}
					className="shrink-0 rounded p-1 text-pi-text-faint transition-hover active-press hover:bg-pi-surface-overlay hover:text-pi-text disabled:opacity-50"
					aria-label="Refresh Ollama Cloud usage"
				>
					<RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />
				</button>
			</CardHeader>
			<CardBody className="space-y-3">
				{error ? (
					<p className="rounded-md bg-pi-error-soft px-3 py-2 text-2xs text-pi-error">{error}</p>
				) : (
					<>
						<div className="grid grid-cols-3 gap-3">
							<div>
								<div className="font-mono text-3xs uppercase tracking-[0.08em] text-pi-text-faint">Requests</div>
								<div className="mt-0.5 text-sm font-semibold tabular-nums text-pi-text">
									{formatCount(totals?.request_count)}
								</div>
							</div>
							<div>
								<div className="font-mono text-3xs uppercase tracking-[0.08em] text-pi-text-faint">Tokens</div>
								<div className="mt-0.5 text-sm font-semibold tabular-nums text-pi-text">
									{formatCount(totals?.input_tokens)}
								</div>
								<div className="text-3xs text-pi-text-faint">
									{formatCount(totals?.cached_input_tokens)} cached · {formatCount(totals?.output_tokens)} out
								</div>
							</div>
							<div>
								<div className="font-mono text-3xs uppercase tracking-[0.08em] text-pi-text-faint">Cost</div>
								<div className="mt-0.5 text-sm font-semibold tabular-nums text-pi-text">
									{formatUsd(totals?.usage_usd)}
								</div>
							</div>
						</div>

						<div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-pi-border pt-2.5 text-2xs text-pi-text-muted">
							{typeof included?.balance_usd === "number" ? (
								<span>
									Included {formatUsd(included.balance_usd)}
									{typeof included.allowance_usd === "number" ? ` of ${formatUsd(included.allowance_usd)}` : ""}
									{included.period?.until ? ` · resets ${formatReset(included.period.until)}` : ""}
								</span>
							) : (
								<>
									{typeof session?.remaining_percent === "number" && (
										<span>
											Session {session.remaining_percent.toFixed(1)}% left
											{session.resets_at ? ` · ${formatReset(session.resets_at)}` : ""}
										</span>
									)}
									{typeof weekly?.remaining_percent === "number" && (
										<span>
											Weekly {weekly.remaining_percent.toFixed(1)}% left
											{weekly.resets_at ? ` · ${formatReset(weekly.resets_at)}` : ""}
										</span>
									)}
								</>
							)}
							{typeof purchased === "number" && <span>Purchased {formatUsd(purchased)}</span>}
						</div>
					</>
				)}
			</CardBody>
		</Card>
	);
}

const COMMUNITY_URL =
	"https://www.skool.com/open-source-ai-builders-club/about?ref=da946a67c5c646e991b96ea9ce7ad9e4";

/** Hosted-model announcement.
 *
 *  Sits above the provider list because it is the one thing on this page that
 *  is about us rather than about someone else's API. Asymmetric: copy on the
 *  left, a region motif on the right, one primary action. */
function HostedModelsCard() {
	return (
		<div className="relative overflow-hidden rounded-[18px] border border-pi-border bg-pi-surface">
			{/* Region motif: latitude arcs with one lit node for the AU/NZ region. */}
			<svg
				aria-hidden
				viewBox="0 0 240 160"
				className="pointer-events-none absolute -right-6 -top-4 h-[190px] w-[260px] text-pi-text-faint"
			>
				<g fill="none" stroke="currentColor" strokeOpacity="0.22">
					<ellipse cx="168" cy="30" rx="150" ry="96" />
					<ellipse cx="168" cy="30" rx="112" ry="72" />
					<ellipse cx="168" cy="30" rx="74" ry="48" />
					<ellipse cx="168" cy="30" rx="36" ry="24" />
					<path d="M18 30h300M60 6l200 48M60 54l200-48" strokeOpacity="0.12" />
				</g>
				<circle cx="120" cy="86" r="3.5" style={{ fill: "var(--pi-accent)" }} />
				<circle cx="120" cy="86" r="10" style={{ fill: "var(--pi-accent)", fillOpacity: 0.16 }} />
				<circle cx="120" cy="86" r="18" style={{ fill: "var(--pi-accent)", fillOpacity: 0.08 }} />
			</svg>

			<div className="relative flex flex-col gap-4 p-5">
				<div className="flex items-center gap-2">
					<span className="font-mono text-3xs uppercase tracking-[0.2em] text-pi-text-faint">
						Amaara Cloud · AU / Oceania
					</span>
					<span className="rounded-full border border-pi-border px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-[0.14em] text-pi-text-muted">
						Coming soon
					</span>
				</div>

				<div className="max-w-[26rem]">
					<h3 className="font-serif text-[24px] font-semibold leading-tight tracking-tight text-pi-text">
						Hosted models, on Australian soil.
					</h3>
					<p className="mt-1 font-mono text-3xs uppercase tracking-[0.16em] text-pi-text-faint">
						Amaara — eternal cloud
					</p>
					<p className="mt-2 text-2xs leading-relaxed text-pi-text-muted">
						The same agent, running on models we host in-region: your prompts and
						data stay in Australia and Oceania, and there are no provider keys to
						manage. Community members get first priority when it opens.
					</p>
				</div>

				<div className="flex flex-wrap items-center gap-x-4 gap-y-2">
					<button
						type="button"
						onClick={() => openExternalLink(COMMUNITY_URL, { forceDefault: true })}
						className="inline-flex h-8 items-center gap-2 rounded-full bg-pi-accent px-3.5 text-xs font-medium text-pi-accent-foreground hover-paint hover:bg-pi-accent-hover focus-visible:shadow-focus focus-visible:outline-none"
					>
						Join the community — $9 / month
					</button>
					<span className="font-mono text-3xs text-pi-text-faint">
						Members get first priority on hosted access
					</span>
				</div>
			</div>
		</div>
	);
}
