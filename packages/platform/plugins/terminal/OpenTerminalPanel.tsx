import { Check, Container, Copy, ExternalLink, Loader2, RefreshCw, Server, Shield, SquareTerminal } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { type OpenTerminalDockerStatus, type OpenTerminalStatus } from "@a-coder/plugin-ui";
import { Button } from "@a-coder/plugin-ui";
import { confirm } from "@a-coder/plugin-ui";
import { Input, Select } from "@a-coder/plugin-ui";
import { openExternalLink } from "@a-coder/plugin-ui";
import { Switch } from "@a-coder/plugin-ui";
import { toast } from "@a-coder/plugin-ui";
import {
	getOpenTerminal,
	openTerminalDockerAction,
	openTerminalDockerLogs,
	openTerminalDockerSetup,
	openTerminalDockerStatus,
	openTerminalInstallDocker,
	setOpenTerminal,
	testOpenTerminal,
} from "./api.ts";

const IMAGES = [
	{
		value: "ghcr.io/open-webui/open-terminal:latest",
		label: "Full — terminal, files, browser, desktop (~4 GB)",
	},
	{
		value: "ghcr.io/open-webui/open-terminal:slim",
		label: "Slim — terminal and files only (~430 MB)",
	},
	{
		value: "ghcr.io/open-webui/open-terminal:alpine",
		label: "Alpine — smallest, terminal and files",
	},
];

const DOCKER_DOCS = "https://docs.docker.com/engine/install/";
const OPEN_TERMINAL_DOCS = "https://docs.openwebui.com/features/open-terminal/";

function randomKey(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(24));
	return btoa(String.fromCharCode(...bytes))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}

function errorText(error: unknown): string {
	if (error instanceof Error) return error.message;
	if (typeof error === "string") return error;
	return JSON.stringify(error);
}

function StatusDot({ tone }: { tone: "ok" | "warn" | "off" }) {
	const color = tone === "ok" ? "bg-pi-success" : tone === "warn" ? "bg-pi-warning" : "bg-pi-text-faint";
	return <span aria-hidden className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${color}`} />;
}

function FeatureChip({ enabled, children }: { enabled: boolean; children: React.ReactNode }) {
	return (
		<span
			className={`rounded-pi-sm border px-2 py-0.5 font-mono text-3xs uppercase tracking-[0.12em] ${
				enabled ? "border-pi-accent/40 bg-pi-accent-soft text-pi-accent" : "border-pi-border text-pi-text-faint line-through"
			}`}
		>
			{children}
		</span>
	);
}

/**
 * Open Terminal panel.
 *
 * Two audiences, one surface: users who already run an Open Terminal server
 * (OpenWebUI setups) connect with a URL and key; users who do not can let the
 * app run the official image locally. The engine owns the connection and its
 * 0600 key file; Docker lifecycle is a Rust command because the webview has no
 * shell.
 */
export function OpenTerminalPanel() {
	const [status, setStatus] = useState<OpenTerminalStatus | null>(null);
	const [docker, setDocker] = useState<OpenTerminalDockerStatus | null>(null);
	const [url, setUrl] = useState("");
	const [apiKey, setApiKey] = useState("");
	const [workspace, setWorkspace] = useState("");
	const [keySaved, setKeySaved] = useState(false);
	const [busy, setBusy] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [image, setImage] = useState(IMAGES[0]?.value ?? "");
	const [logs, setLogs] = useState<string | null>(null);
	const [created, setCreated] = useState<{ url: string; key: string } | null>(null);
	const [waitingForDocker, setWaitingForDocker] = useState(false);
	const [waitingForServer, setWaitingForServer] = useState<{ url: string; key: string; port: number } | null>(null);
	const pollTimer = useRef<number | undefined>(undefined);
	const startedServerAt = useRef(0);

	const refresh = useCallback(async () => {
		const [engineStatus, dockerStatus] = await Promise.all([
			getOpenTerminal().catch((e) => {
				setError(errorText(e));
				return null;
			}),
			openTerminalDockerStatus().catch(() => null),
		]);
		if (engineStatus) {
			setStatus(engineStatus);
			setUrl((current) => current || engineStatus.url || "");
			setWorkspace((current) => current || engineStatus.workspace || "");
			setKeySaved(engineStatus.hasApiKey);
		}
		if (dockerStatus) setDocker(dockerStatus);
	}, []);

	useEffect(() => {
		void refresh();
		return () => {
			if (pollTimer.current) window.clearTimeout(pollTimer.current);
		};
	}, [refresh]);

	// Poll while an install or a container start is in flight. Polling stops as
	// soon as Docker answers and the server passes /health.
	useEffect(() => {
		if (!waitingForDocker && !waitingForServer) return;
		const tick = async () => {
			if (waitingForDocker) {
				const next = await openTerminalDockerStatus().catch(() => null);
				if (next) setDocker(next);
				if (next?.daemonRunning) {
					setWaitingForDocker(false);
					toast.success("Docker is ready");
					return;
				}
			}
			if (waitingForServer) {
				const { url: target, key, port } = waitingForServer;
				const probe = await testOpenTerminal(target, key).catch(() => null);
				const container = await openTerminalDockerStatus().catch(() => null);
				if (container) setDocker(container);
				if (probe?.connected) {
					// The server is up: save the connection and turn the tools on.
					const saved = await setOpenTerminal({ enabled: true, url: target, apiKey: key });
					setStatus(saved);
					setCreated({ url: target, key });
					setKeySaved(true);
					setApiKey("");
					setWaitingForServer(null);
					toast.success(`Open Terminal is running on port ${port}`);
					return;
				}
				// After 90 seconds without a container, the pull may still be running;
				// after five minutes, stop and show the logs hint.
				if (Date.now() - startedServerAt.current > 5 * 60_000) {
					setWaitingForServer(null);
					toast.error("Open Terminal did not start", "Check the container logs; the image may still be downloading.");
					return;
				}
			}
			pollTimer.current = window.setTimeout(() => void tick(), 2_500);
		};
		pollTimer.current = window.setTimeout(() => void tick(), 2_500);
		return () => {
			if (pollTimer.current) window.clearTimeout(pollTimer.current);
		};
	}, [waitingForDocker, waitingForServer]);

	async function saveConnection(enable: boolean) {
		setBusy("save");
		setError(null);
		try {
			const next = await setOpenTerminal({
				...(url.trim() ? { url: url.trim() } : {}),
				...(workspace.trim() ? { workspace: workspace.trim() } : {}),
				...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
				enabled: enable,
			});
			setStatus(next);
			setKeySaved(next.hasApiKey);
			setApiKey("");
			if (next.connected) toast.success("Open Terminal connected");
			else if (next.error) toast.error("Saved, but the server did not answer", next.error);
			return next;
		} catch (e) {
			setError(errorText(e));
			return null;
		} finally {
			setBusy(null);
		}
	}

	async function testConnection() {
		setBusy("test");
		setError(null);
		try {
			const probe = await testOpenTerminal(url.trim(), apiKey.trim() || undefined);
			// A test is not a save. Keep the saved configuration (configured/enabled/key)
			// and only adopt what the probe learned about connectivity and features, so a
			// failed test cannot make the UI claim the sandbox is on.
			setStatus((current) => ({
				...(current ?? probe),
				configured: current?.configured ?? Boolean(url.trim()),
				enabled: current?.enabled ?? false,
				url: current?.url ?? url.trim(),
				hasApiKey: current?.hasApiKey ?? probe.hasApiKey,
				connected: probe.connected,
				...(probe.features ? { features: probe.features } : {}),
				...(probe.error ? { error: probe.error } : { error: undefined }),
			}));
			if (probe.connected) toast.success("Server answered");
			else setError(probe.error ?? "The server did not answer.");
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(null);
		}
	}

	async function installDocker() {
		const confirmed = await confirm({
			title: "Install Docker?",
			message:
				"A-Coder can start the installer for you (Homebrew on macOS, winget on Windows). Docker Desktop is a large download and may ask for your password.",
			detail: "Linux: install Docker Engine from the official docs, then come back here.",
			confirmLabel: "Install Docker",
			secondaryAction: { label: "Open Docker docs", onSelect: () => openExternalLink(DOCKER_DOCS, { forceDefault: true }) },
		});
		if (!confirmed) return;
		setBusy("docker-install");
		try {
			const message = await openTerminalInstallDocker();
			toast.info("Docker install started", message);
			setWaitingForDocker(true);
		} catch (e) {
			// The Rust command returns the official URL in the error for platforms it
			// cannot automate; offer it rather than a dead end.
			setError(errorText(e));
			await confirm({
				title: "Install Docker manually",
				message: errorText(e),
				confirmLabel: "Open Docker docs",
				onConfirm: () => openExternalLink(DOCKER_DOCS, { forceDefault: true }),
			});
		} finally {
			setBusy(null);
		}
	}

	async function setupContainer() {
		const key = randomKey();
		const confirmed = await confirm({
			title: "Create the sandbox?",
			message: `A container named "a-coder-open-terminal" will run ${image}. The image is downloaded on first use.`,
			detail:
				"The sandbox gets its own files under the a-coder-open-terminal volume. Your local project is not mounted into it.",
			confirmLabel: "Create sandbox",
		});
		if (!confirmed) return;
		setBusy("docker-setup");
		setError(null);
		try {
			const result = await openTerminalDockerSetup({ image, apiKey: key });
			const target = `http://127.0.0.1:${result.port}`;
			startedServerAt.current = Date.now();
			setCreated({ url: target, key });
			setWaitingForServer({ url: target, key, port: result.port });
			setUrl(target);
			toast.info("Starting Open Terminal", "The image may take a few minutes to download.");
			await refresh();
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(null);
		}
	}

	async function containerAction(action: "start" | "stop" | "remove") {
		if (action === "remove") {
			const confirmed = await confirm({
				title: "Remove the sandbox container?",
				message: "The container and its anonymous state are removed. The named volume keeps the sandbox files.",
				confirmLabel: "Remove container",
				danger: true,
			});
			if (!confirmed) return;
		}
		setBusy(`container-${action}`);
		try {
			await openTerminalDockerAction(action);
			await refresh();
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(null);
		}
	}

	async function loadLogs() {
		setBusy("logs");
		try {
			setLogs(await openTerminalDockerLogs(undefined, 40));
		} catch (e) {
			setError(errorText(e));
		} finally {
			setBusy(null);
		}
	}

	async function copy(text: string) {
		try {
			await navigator.clipboard.writeText(text);
			toast.success("Copied");
		} catch {
			toast.error("Could not copy");
		}
	}

	const container = docker?.container;
	const connected = status?.connected === true;
	const enabled = status?.enabled === true;
	const containerUrl = container?.port ? `http://127.0.0.1:${container.port}` : undefined;
	const manualCommand = `docker run -d --name open-terminal --restart unless-stopped \\
  -p 127.0.0.1:8000:8000 -v open-terminal:/home/user \\
  -e OPEN_TERMINAL_API_KEY=your-secret-key \\
  ghcr.io/open-webui/open-terminal:latest`;

	return (
		<div className="space-y-8">
			<header className="flex items-start justify-between gap-6 border-b border-pi-border pb-5">
				<div className="min-w-0">
					<div className="mb-1 flex items-center gap-2">
						<SquareTerminal className="h-4 w-4 text-pi-accent" />
						<h2 className="font-serif text-2xl leading-none tracking-tight">Open Terminal</h2>
						<span className="ml-1 flex items-center gap-1.5 font-mono text-3xs uppercase tracking-[0.14em] text-pi-text-faint">
							<StatusDot tone={connected && enabled ? "ok" : connected ? "warn" : "off"} />
							{connected && enabled ? "connected · tools on" : connected ? "connected · tools off" : "not connected"}
						</span>
					</div>
					<p className="max-w-xl text-xs leading-relaxed text-pi-text-muted">
						A self-hosted sandbox with its own terminal, files, browser and desktop. The agent reaches it
						through the <code className="font-mono text-pi-text">sandbox_*</code> tools; the local project
						stays on this machine.
					</p>
				</div>
				<Button size="sm" variant="ghost" icon={RefreshCw} onClick={() => void refresh()} loading={busy === "refresh"}>
					Refresh
				</Button>
			</header>

			{(waitingForDocker || waitingForServer) && (
				<div className="flex items-center gap-2 rounded-pi-lg border border-pi-accent/30 bg-pi-accent-soft px-4 py-3 text-xs text-pi-text">
					<Loader2 className="h-3.5 w-3.5 animate-spin text-pi-accent" />
					{waitingForDocker
						? "Waiting for Docker to start. Approve any system prompt, then leave this page open."
						: `Waiting for Open Terminal on ${waitingForServer?.url}… the image may still be downloading.`}
				</div>
			)}

			{error && (
				<div className="rounded-pi-lg border border-pi-error/30 bg-pi-error-soft px-4 py-3 text-xs text-pi-error">
					{error}
				</div>
			)}

			{/* Connect to a running server ------------------------------------------------ */}
			<section className="rounded-pi-lg border border-pi-border bg-pi-surface/50">
				<div className="border-b border-pi-border px-5 py-4">
					<h3 className="flex items-center gap-2 text-sm font-semibold text-pi-text">
						<Server className="h-3.5 w-3.5 text-pi-text-muted" /> Connect a server
					</h3>
					<p className="mt-1 text-2xs leading-relaxed text-pi-text-muted">
						Already running Open Terminal for Open WebUI? Point A-Coder at the same URL and API key.
					</p>
				</div>
				<div className="grid gap-4 px-5 py-4 md:grid-cols-[minmax(0,1fr)_minmax(0,200px)]">
					<label className="block">
						<span className="mb-1 block text-2xs font-medium text-pi-text-muted">Server URL</span>
						<Input
							mono
							value={url}
							onChange={(e) => setUrl(e.target.value)}
							placeholder="http://127.0.0.1:8000"
							spellCheck={false}
						/>
					</label>
					<label className="block">
						<span className="mb-1 block text-2xs font-medium text-pi-text-muted">Sandbox directory</span>
						<Input
							mono
							value={workspace}
							onChange={(e) => setWorkspace(e.target.value)}
							placeholder="/home/user (optional)"
							spellCheck={false}
						/>
					</label>
					<label className="block md:col-span-2">
						<span className="mb-1 block text-2xs font-medium text-pi-text-muted">
							API key
							{keySaved && !apiKey && <span className="ml-2 text-pi-text-faint">(saved — leave blank to keep)</span>}
						</span>
						<Input
							mono
							type="password"
							autoComplete="off"
							value={apiKey}
							onChange={(e) => setApiKey(e.target.value)}
							placeholder={keySaved ? "••••••••••••" : "the OPEN_TERMINAL_API_KEY value"}
						/>
					</label>
				</div>
				<div className="flex flex-wrap items-center gap-2 border-t border-pi-border px-5 py-3">
					<Button
						size="sm"
						variant="secondary"
						onClick={() => void testConnection()}
						loading={busy === "test"}
						disabled={!url.trim()}
					>
						Test connection
					</Button>
					<Button
						size="sm"
						variant="primary"
						onClick={() => void saveConnection(true)}
						loading={busy === "save"}
						disabled={!url.trim()}
					>
						Save and use
					</Button>
					{status?.configured && (
						<button
							type="button"
							onClick={async () => {
								const confirmed = await confirm({
									title: "Disconnect Open Terminal?",
									message: "The sandbox tools are removed from the agent and the saved key is deleted.",
									confirmLabel: "Disconnect",
									danger: true,
									onConfirm: async () => {
										await setOpenTerminal({ enabled: false, apiKey: null });
									},
								});
								if (confirmed) {
									setApiKey("");
									setKeySaved(false);
									await refresh();
								}
							}}
							className="text-2xs text-pi-text-muted underline-offset-2 transition-hover hover:text-pi-text hover:underline"
						>
							Disconnect
						</button>
					)}
					<button
						type="button"
						onClick={() => openExternalLink(OPEN_TERMINAL_DOCS, { forceDefault: true })}
						className="ml-auto inline-flex items-center gap-1 text-2xs text-pi-text-muted transition-hover hover:text-pi-text"
					>
						Setup guide <ExternalLink className="h-3 w-3" />
					</button>
				</div>

				{status?.features && (
					<div className="flex flex-wrap items-center gap-1.5 border-t border-pi-border px-5 py-3">
						<span className="mr-1 font-mono text-3xs uppercase tracking-[0.14em] text-pi-text-faint">Server</span>
						<FeatureChip enabled={status.features.terminal}>terminal</FeatureChip>
						<FeatureChip enabled={status.features.git}>git</FeatureChip>
						<FeatureChip enabled={status.features.browser}>browser</FeatureChip>
						<FeatureChip enabled={status.features.desktop}>desktop</FeatureChip>
						<FeatureChip enabled={status.features.notebooks}>notebooks</FeatureChip>
						<FeatureChip enabled={status.features.agents}>agents</FeatureChip>
					</div>
				)}

				{status?.configured && (
					<div className="flex items-center justify-between gap-4 border-t border-pi-border px-5 py-3">
						<div className="min-w-0">
							<div className="text-xs font-medium text-pi-text">Use in chat</div>
							<p className="mt-0.5 text-2xs leading-relaxed text-pi-text-muted">
								Adds sandbox_command, files, browser and desktop tools to the agent. Off keeps it as a
								connection you can switch on later.
							</p>
						</div>
						<Switch
							checked={enabled}
							onChange={() => void saveConnection(!enabled)}
							ariaLabel="Use Open Terminal in chat"
						/>
					</div>
				)}
			</section>

			{/* Local Docker --------------------------------------------------------------- */}
			<section className="rounded-pi-lg border border-pi-border bg-pi-surface/50">
				<div className="flex items-start justify-between gap-4 border-b border-pi-border px-5 py-4">
					<div>
						<h3 className="flex items-center gap-2 text-sm font-semibold text-pi-text">
							<Container className="h-3.5 w-3.5 text-pi-text-muted" /> Run it on this machine
						</h3>
						<p className="mt-1 text-2xs leading-relaxed text-pi-text-muted">
							The official image in a container. Sandbox files live in the{" "}
							<code className="font-mono text-pi-text">a-coder-open-terminal</code> volume; the local project
							is not mounted.
						</p>
					</div>
					<StatusDot tone={docker?.daemonRunning ? "ok" : docker?.dockerInstalled ? "warn" : "off"} />
				</div>

				<div className="px-5 py-4">
					{!docker?.dockerInstalled ? (
						<div className="flex flex-wrap items-center gap-3">
							<p className="text-xs text-pi-text-muted">
								Docker is not installed. Install it to run the sandbox locally, or connect to a server above.
							</p>
							<Button size="sm" variant="primary" onClick={() => void installDocker()} loading={busy === "docker-install"}>
								Install Docker…
							</Button>
						</div>
					) : !docker.daemonRunning ? (
						<div className="space-y-2">
							<p className="text-xs text-pi-text-muted">
								Docker is installed but the daemon is not answering. Start Docker Desktop, then refresh.
							</p>
							<div className="flex gap-2">
								<Button size="sm" variant="secondary" icon={RefreshCw} onClick={() => void refresh()}>
									Check again
								</Button>
								<Button size="sm" variant="ghost" onClick={() => openExternalLink(DOCKER_DOCS, { forceDefault: true })}>
									Docker docs
								</Button>
							</div>
						</div>
					) : container ? (
						<div className="space-y-3">
							<div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs">
								<span className="flex items-center gap-1.5">
									<StatusDot tone={container.running ? "ok" : "warn"} />
									{container.name} · {container.status}
								</span>
								<span className="text-pi-text-muted">{container.image}</span>
								{container.port && (
									<span className="font-mono text-2xs text-pi-text-muted">127.0.0.1:{container.port}</span>
								)}
							</div>
							<div className="flex flex-wrap gap-2">
								{container.running && containerUrl && (
									<Button
										size="sm"
										variant="primary"
										onClick={async () => {
											setUrl(containerUrl);
											const next = await saveConnection(true);
											if (!next?.connected) {
												toast.info("Container is running", "Paste its API key to connect, or use the key shown when you created it.");
											}
										}}
									>
										Use this sandbox
									</Button>
								)}
								<Button
									size="sm"
									variant="secondary"
									onClick={() => void containerAction(container.running ? "stop" : "start")}
									loading={busy === `container-${container.running ? "stop" : "start"}`}
								>
									{container.running ? "Stop" : "Start"}
								</Button>
								<Button size="sm" variant="ghost" onClick={() => void loadLogs()} loading={busy === "logs"}>
									Logs
								</Button>
								<Button
									size="sm"
									variant="ghost"
									onClick={() => void containerAction("remove")}
									loading={busy === "container-remove"}
									className="text-pi-error"
								>
									Remove
								</Button>
							</div>
							{logs && (
								<pre className="max-h-48 overflow-auto rounded-pi-md bg-pi-bg/70 p-3 font-mono text-2xs leading-relaxed text-pi-text-muted shadow-ring">
									{logs.trim() || "(no output)"}
								</pre>
							)}
						</div>
					) : (
						<div className="space-y-3">
							<label className="block max-w-md">
								<span className="mb-1 block text-2xs font-medium text-pi-text-muted">Image</span>
								<Select value={image} onChange={(e) => setImage(e.target.value)}>
									{IMAGES.map((option) => (
										<option key={option.value} value={option.value}>
											{option.label}
										</option>
									))}
								</Select>
							</label>
							<div className="flex flex-wrap items-center gap-2">
								<Button
									size="sm"
									variant="primary"
									onClick={() => void setupContainer()}
									loading={busy === "docker-setup"}
									disabled={Boolean(waitingForServer)}
								>
									Create sandbox
								</Button>
								<span className="text-2xs text-pi-text-muted">
									A free local port is chosen and a random API key is generated and saved.
								</span>
							</div>
						</div>
					)}
				</div>

				{created && (
					<div className="border-t border-pi-border px-5 py-4">
						<div className="mb-2 font-mono text-3xs uppercase tracking-[0.14em] text-pi-text-faint">
							Connection details
						</div>
						<div className="space-y-2">
							{[
								{ label: "URL", value: created.url },
								{ label: "API key", value: created.key },
							].map((item) => (
								<div key={item.label} className="flex items-center gap-2">
									<span className="w-16 shrink-0 text-2xs text-pi-text-muted">{item.label}</span>
									<code className="min-w-0 flex-1 truncate rounded-pi-sm bg-pi-bg/60 px-2 py-1 font-mono text-2xs text-pi-text shadow-ring">
										{item.value}
									</code>
									<button
										type="button"
										onClick={() => void copy(item.value)}
										aria-label={`Copy ${item.label}`}
										className="flex h-6 w-6 items-center justify-center rounded text-pi-text-muted transition-hover hover:bg-pi-surface-overlay hover:text-pi-text"
									>
										<Copy className="h-3 w-3" />
									</button>
								</div>
							))}
						</div>
						<p className="mt-2 text-2xs leading-relaxed text-pi-text-muted">
							Keep the key: it is also what Open WebUI needs for this terminal, and the saved copy on this
							machine is the only one the app keeps.
						</p>
					</div>
				)}
			</section>

			{/* Manual / security ---------------------------------------------------------- */}
			<section className="grid gap-4 md:grid-cols-2">
				<div className="rounded-pi-lg border border-pi-border bg-pi-surface/40 p-5">
					<h3 className="text-sm font-semibold text-pi-text">Or run the command yourself</h3>
					<p className="mt-1 text-2xs leading-relaxed text-pi-text-muted">
						Works with the Open WebUI connection you already have. Replace the key and bind the port to
						localhost so the API is not public.
					</p>
					<div className="relative mt-3">
						<pre className="overflow-auto rounded-pi-md bg-pi-bg/70 p-3 pr-9 font-mono text-2xs leading-relaxed text-pi-text-muted shadow-ring">
							{manualCommand}
						</pre>
						<button
							type="button"
							onClick={() => void copy(manualCommand)}
							aria-label="Copy docker command"
							className="absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded text-pi-text-muted transition-hover hover:bg-pi-surface-overlay hover:text-pi-text"
						>
							<Copy className="h-3 w-3" />
						</button>
					</div>
				</div>
				<div className="rounded-pi-lg border border-pi-border bg-pi-surface/40 p-5">
					<h3 className="flex items-center gap-2 text-sm font-semibold text-pi-text">
						<Shield className="h-3.5 w-3.5 text-pi-text-muted" /> What this grants
					</h3>
					<ul className="mt-2 space-y-2 text-2xs leading-relaxed text-pi-text-muted">
						<li>
							The API key can run commands and read or write files <em>inside the sandbox</em>. Treat it like
							a shell password and keep the server on localhost or behind TLS.
						</li>
						<li>
							A-Coder stores the key in <code className="font-mono text-pi-text">~/.a-coder/cli/agent/open-terminal.json</code>{" "}
							with owner-only permissions. It is never written to settings.json.
						</li>
						<li>
							Sandbox paths are not local paths. The agent chooses these tools explicitly, so the project in
							the IDE and the files in the sandbox stay separate.
						</li>
						<li>
							Approvals still apply: <code className="font-mono text-pi-text">sandbox_command</code>,{" "}
							<code className="font-mono text-pi-text">sandbox_write</code> and{" "}
							<code className="font-mono text-pi-text">sandbox_edit</code> are treated as mutating tools.
						</li>
					</ul>
					{created && (
						<div className="mt-3 flex items-center gap-1.5 text-2xs text-pi-success">
							<Check className="h-3 w-3" /> Connection saved to this machine.
						</div>
					)}
				</div>
			</section>
		</div>
	);
}
