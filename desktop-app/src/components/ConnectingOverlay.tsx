import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useRef, useState } from "react";
import { useSessionStore } from "../stores/session-store";
import { missingRequired, useDepsStore, type DependencyReport, type ToolStatus } from "../stores/deps-store";
import { triggerHaptic } from "../lib/haptics";
import { Button } from "./ui/Button";
import { ErrorState } from "./ui/ErrorState";
import { DecodeText } from "./DecodeText";

// Startup loading screen, ported from Hermes desktop's
// gateway-connecting-overlay.tsx. Full-screen "CONNECTING" scramble-decode
// text shown while the engine connects on cold boot, then an exit
// choreography (text fades down + out, hold, overlay fades) once connected.
// After a healthy boot it never resurrects — soft reconnects keep the shell.

const TEXT = "CONNECTING";

// Exit choreography (ms): text fades down + out, hold, then the overlay fades.
const TEXT_OUT_MS = 360;
const POST_TEXT_HOLD_MS = 300;
const OVERLAY_OUT_MS = 520;

type Phase = "live" | "text-out" | "overlay-out" | "gone";

function prefersReducedMotion(): boolean {
	return (
		typeof window !== "undefined" &&
		Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches)
	);
}

function cn(...parts: Array<string | false | null | undefined>): string {
	return parts.filter(Boolean).join(" ");
}

export function ConnectingOverlay({ pickerOpen = false }: { pickerOpen?: boolean }) {
	const status = useSessionStore((s) => s.status);
	const error = useSessionStore((s) => s.error);
	const reduce = prefersReducedMotion();
	const [phase, setPhase] = useState<Phase>("live");
	// Once cold boot has completed once, never resurrect the overlay.
	const coldBootDoneRef = useRef(false);

	if (status === "connected" && !error) {
		coldBootDoneRef.current = true;
	}

	// The full-screen overlay is for initial boot only. After a healthy boot,
	// a dropped socket / reconnect must NOT cover the chat — users should still
	// be able to type drafts and recover instead of staring at a modal screen.
	const connecting =
		!coldBootDoneRef.current && status !== "connected" && !error;

	// Latch once we've actually shown the overlay, so the brief frame where
	// status flips to "connected" (connecting -> false) before the exit phase
	// kicks in doesn't unmount us and cause a flash.
	const shownRef = useRef(false);
	if (connecting) {
		shownRef.current = true;
	}

	// Kick off the exit when connected. Under reduced motion, skip the
	// multi-phase exit choreography and jump straight to gone so the overlay
	// unmounts the instant the engine opens.
	useEffect(() => {
		if (phase !== "live") return;
		if (status === "connected" && shownRef.current) {
			setPhase(reduce ? "gone" : "text-out");
			triggerHaptic("streamDone");
		}
	}, [phase, status, reduce]);

	// Advance the exit choreography: text-out -> overlay-out -> gone.
	useEffect(() => {
		if (phase === "text-out") {
			const id = window.setTimeout(() => setPhase("overlay-out"), TEXT_OUT_MS + POST_TEXT_HOLD_MS);
			return () => window.clearTimeout(id);
		}
		if (phase === "overlay-out") {
			const id = window.setTimeout(() => setPhase("gone"), OVERLAY_OUT_MS);
			return () => window.clearTimeout(id);
		}
		return;
	}, [phase]);

	// Boot failed — let the error card below own the screen, unless the user
	// has opened the project picker (e.g. via "Select another workspace"), in
	// which case step aside so the picker is interactive.
	if (error && !connecting && !pickerOpen) {
		return <BootFailureCard message={error} />;
	}
	if (error && pickerOpen) {
		return null;
	}

	// Real connect: once the fade finishes, get out of the way for good.
	if (phase === "gone") {
		return null;
	}

	// Never showed (e.g. engine already up on a warm reload) — stay out.
	if (!connecting && !shownRef.current) {
		return null;
	}

	const leaving = phase !== "live";
	const overlayHidden = phase === "overlay-out";

	return (
		<div
			className={cn(
				"fixed inset-0 z-boot grid place-items-center bg-pi-bg transition-opacity duration-500 ease-out",
				overlayHidden ? "pointer-events-none opacity-0" : "opacity-100",
			)}
		>
			<DecodeText
				active={phase === "live" && connecting}
				className={cn(
					"pl-[0.4em] text-pi-accent transition duration-300 ease-out",
					leaving
						? "translate-y-2 opacity-0 saturate-0"
						: "translate-y-0 opacity-100 saturate-100",
				)}
				cursor
				prefix={4}
				text={TEXT}
			/>
		</div>
	);
}

function BootFailureCard({ message }: { message: string }) {
	const storedReport = useDepsStore((s) => s.report);
	const [report, setReport] = useState<DependencyReport | null>(storedReport);
	const [bootstrapping, setBootstrapping] = useState(false);
	const [repairing, setRepairing] = useState(false);
	const [waitingForXcode, setWaitingForXcode] = useState(false);
	const [bootstrapError, setBootstrapError] = useState<string | null>(null);
	const needsEngine = message.toLowerCase().includes("not found in path");
	const autoStartedRef = useRef(false);

	// Ask the Rust side what is actually missing. This is the authoritative
	// answer; the error string above may be a downstream symptom.
	useEffect(() => {
		if (storedReport) {
			setReport(storedReport);
			return;
		}
		void invoke<DependencyReport>("dependencies_status")
			.then(setReport)
			.catch(() => {
				/* the card still has Retry */
			});
	}, [storedReport]);

	const missing = missingRequired(report);
	const hasMissing = missing.length > 0;
	const needsXcode = missing.some((tool) => tool.fix === "xcodeCommandLineTools");
	const needsRestage = missing.some((tool) => tool.fix === "restage");

	const pickWorkspace = async () => {
		try {
			const path = await open({ directory: true });
			if (typeof path === "string" && path) {
				triggerHaptic("crisp");
				window.dispatchEvent(
					new CustomEvent("a-coder:switch-project", { detail: { path } }),
				);
			}
		} catch (e) {
			console.error("Failed to pick workspace", e);
		}
	};

	const installEngine = async () => {
		setBootstrapping(true);
		setBootstrapError(null);
		try {
			await invoke<string>("bootstrap_cli");
			triggerHaptic("crisp");
			window.location.reload();
		} catch (e) {
			console.error("CLI bootstrap failed", e);
			setBootstrapError(typeof e === "string" ? e : "Failed to install the CLI engine.");
			setBootstrapping(false);
		}
	};

	const repairTools = async () => {
		setRepairing(true);
		setBootstrapError(null);
		try {
			const next = await invoke<DependencyReport>("ensure_dependencies", { force: true });
			setReport(next);
			useDepsStore.getState().setReport(next);
			triggerHaptic("crisp");
			if (missingRequired(next).length === 0) window.location.reload();
			else setBootstrapError("The bundled tools still could not be repaired.");
		} catch (e) {
			setBootstrapError(typeof e === "string" ? e : "Could not repair the bundled tools.");
		} finally {
			setRepairing(false);
		}
	};

	// macOS: start the Command Line Tools installer, then poll until git
	// resolves. Bounded, with an explicit escape below.
	const installXcode = async () => {
		setBootstrapError(null);
		try {
			await invoke("install_xcode_command_line_tools");
			setWaitingForXcode(true);
		} catch (e) {
			setBootstrapError(typeof e === "string" ? e : "Could not open the installer.");
		}
	};

	useEffect(() => {
		if (!waitingForXcode) return;
		const started = Date.now();
		const timer = window.setInterval(() => {
			void invoke<DependencyReport>("dependencies_status").then((next) => {
				setReport(next);
				useDepsStore.getState().setReport(next);
				const git = next.tools.find((tool) => tool.id === "git");
				if (git?.available) {
					setWaitingForXcode(false);
					window.location.reload();
				} else if (Date.now() - started > 180_000) {
					setWaitingForXcode(false);
					setBootstrapError(
						"The Command Line Tools install did not finish in time. You can keep the installer running and try again later.",
					);
				}
			});
		}, 2500);
		return () => window.clearInterval(timer);
	}, [waitingForXcode]);

	// Fully automatic first-install bootstrap: when the engine is missing and
	// no bundled tool is the cause, start the install without waiting for a
	// click. The buttons below remain as the fallback.
	useEffect(() => {
		if (!needsEngine || hasMissing || autoStartedRef.current) return;
		autoStartedRef.current = true;
		void installEngine();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [needsEngine, hasMissing]);

	if (hasMissing) {
		const primary = missing[0];
		return (
			<div className="fixed inset-0 z-boot grid place-items-center bg-pi-bg p-6">
				<div className="pi-card-overlay w-full max-w-xl overflow-hidden p-6">
					<ErrorState
						title={needsXcode ? "Git needs to be installed" : `${primary.label} isn't available`}
						description={
							waitingForXcode
								? "Finish the Command Line Tools installer, then come back. This screen updates by itself."
								: "You can keep using A-Coder for chatting. Only the features below need it."
						}
					>
						<ul className="w-full space-y-2 text-left">
							{missing.map((tool) => (
								<MissingToolRow key={tool.id} tool={tool} />
							))}
						</ul>
						<div className="flex flex-wrap gap-2">
							{needsXcode ? (
								<Button
									variant="primary"
									size="sm"
									loading={waitingForXcode}
									onClick={() => void installXcode()}
								>
									{waitingForXcode ? "Waiting for Git…" : "Install Command Line Tools"}
								</Button>
							) : null}
							{needsRestage ? (
								<Button
									variant="primary"
									size="sm"
									loading={repairing}
									onClick={() => void repairTools()}
								>
									{repairing ? "Repairing…" : "Repair bundled tools"}
								</Button>
							) : null}
							<Button variant="outline" size="sm" onClick={() => window.location.reload()}>
								Retry
							</Button>
							{waitingForXcode ? (
								<Button variant="ghost" size="sm" onClick={() => setWaitingForXcode(false)}>
									I'll do it later
								</Button>
							) : null}
							<Button variant="outline" size="sm" onClick={pickWorkspace}>
								Select another workspace
							</Button>
						</div>
						{bootstrapError ? (
							<div className="w-full rounded-xl border border-pi-error/30 bg-pi-error-soft px-4 py-3 text-xs text-pi-error">
								{bootstrapError}
							</div>
						) : null}
						<details className="w-full text-left text-[11px] text-pi-muted">
							<summary className="cursor-pointer select-none">Technical details</summary>
							<pre className="mt-2 whitespace-pre-wrap break-all font-mono">{message}</pre>
						</details>
					</ErrorState>
				</div>
			</div>
		);
	}

	return (
		<div className="fixed inset-0 z-boot grid place-items-center bg-pi-bg p-6">
			<div className="pi-card-overlay w-full max-w-xl overflow-hidden p-6">
				<ErrorState
					title={needsEngine && bootstrapping ? "Installing the CLI engine" : "Engine failed to start"}
					description={
						needsEngine && bootstrapping
							? "Downloading and installing the A-Coder CLI — this only happens once. The app reloads when done."
							: "The coding agent backend could not be reached."
					}
				>
					<div className="max-h-40 w-full overflow-auto rounded-xl border border-pi-error/30 bg-pi-error-soft px-4 py-3 text-xs text-pi-error font-mono break-all">
						{message}
					</div>
					<div className="flex flex-wrap gap-2">
						<Button variant="primary" size="sm" onClick={() => window.location.reload()}>
							Retry
						</Button>
						{needsEngine ? (
							<Button
								variant="primary"
								size="sm"
								disabled={bootstrapping}
								loading={bootstrapping}
								onClick={installEngine}
							>
								{bootstrapping ? "Installing engine…" : "Install the CLI engine"}
							</Button>
						) : null}
						<Button variant="outline" size="sm" onClick={pickWorkspace}>
							Select another workspace
						</Button>
					</div>
					{bootstrapError ? (
						<div className="w-full rounded-xl border border-pi-error/30 bg-pi-error-soft px-4 py-3 text-xs text-pi-error font-mono break-all">
							{bootstrapError}
						</div>
					) : null}
				</ErrorState>
			</div>
		</div>
	);
}

function MissingToolRow({ tool }: { tool: ToolStatus }) {
	return (
		<li className="rounded-xl border border-pi-border bg-pi-surface-raised px-4 py-3">
			<p className="text-[13px] font-medium text-pi-text">{tool.label} is missing</p>
			<p className="mt-0.5 text-xs text-pi-text-secondary">
				Without it, you can't {tool.blocks.toLowerCase().replace(/\.$/, "")}.
			</p>
			{tool.fix === "manual" ? (
				<p className="mt-1 text-[11px] text-pi-muted">
					Install it from your system package manager if you need this feature.
				</p>
			) : null}
		</li>
	);
}