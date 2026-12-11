import "./ConnectingOverlay.css";

import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useMemo, useRef, useState } from "react";
import aMarkUrl from "../assets/a-mark.png";
import { useBrandInk } from "../lib/wing-breeze/brand-ink";
import type { MountedWingBreeze } from "../lib/wing-breeze/dom";
import aBursts from "../lib/wing-breeze/a-mark-bursts.json";
import type { DeepPartial, WingBreezeSettings } from "../lib/wing-breeze/engine";
import { WingBreeze } from "../lib/wing-breeze/wing-breeze";
import type { DependencyReport, ToolStatus } from "../stores/deps-store";
import { missingRequired, useDepsStore } from "../stores/deps-store";
import { useSessionStore } from "../stores/session-store";
import { triggerHaptic } from "../lib/haptics";
import { Button } from "./ui/Button";
import { ErrorState } from "./ui/ErrorState";

// Startup loading screen: the A-Coder mark, drawn as a dissolving dot field
// that breathes and flaps. The engine is ported from Hermes Agent's wing-breeze
// (MIT, Nous Research); the preset and source art are ours.

const A_PRESET = aBursts as DeepPartial<WingBreezeSettings>;
const A_REST_DISSOLVE = A_PRESET.dissolve?.strengthPct ?? 0;
const A_SETTINGS: DeepPartial<WingBreezeSettings> = {
	...A_PRESET,
	background: null,
	wing: { ...A_PRESET.wing, widthPct: 40, dotSize: 1, offsetXPct: 0, offsetYPct: -1 },
};

// Exit choreography (ms): the A dissolves while the copy fades, then the screen.
const DISSOLVE_OUT_MS = 1100;
const DISSOLVE_DONE_MS = DISSOLVE_OUT_MS + 50;
const OVERLAY_OUT_MS = 450;
const PREVIEW_CONNECT_MS = 2600;
const PREVIEW_REPLAY_MS = 1100;

type Phase = "live" | "art-out" | "overlay-out" | "gone";
type Preview = "loop" | "still";

function prefersReducedMotion(): boolean {
	return (
		typeof window !== "undefined" &&
		Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches)
	);
}

function cn(...parts: Array<string | false | null | undefined>): string {
	return parts.filter(Boolean).join(" ");
}

// Dev affordance: `?connecting=1` loops the exit; `?connecting=still` holds
// the mark for inspection.
function forcedPreview(): Preview | null {
	if (!import.meta.env.DEV || typeof window === "undefined") return null;
	try {
		const value = new URLSearchParams(window.location.search).get("connecting");
		if (value === "1") return "loop";
		if (value === "still") return "still";
	} catch {
		/* no URLSearchParams */
	}
	return null;
}

export function ConnectingOverlay({ pickerOpen = false }: { pickerOpen?: boolean }) {
	const status = useSessionStore((s) => s.status);
	const error = useSessionStore((s) => s.error);
	const reduce = prefersReducedMotion();
	const [preview] = useState(forcedPreview);
	const [phase, setPhase] = useState<Phase>("live");
	const wingApi = useRef<MountedWingBreeze | null>(null);
	const headlineRef = useRef<HTMLHeadingElement | null>(null);
	const ink = useBrandInk(headlineRef);
	const settings = useMemo(() => ({ ...A_SETTINGS, ink }), [ink]);
	// Once cold boot has completed once, never resurrect the overlay.
	const coldBootDoneRef = useRef(false);

	if (status === "connected" && !error) {
		coldBootDoneRef.current = true;
	}

	// The full-screen overlay is for initial boot only. After a healthy boot,
	// a reconnect must not cover the chat.
	const connecting = !coldBootDoneRef.current && status !== "connected" && !error;

	// Latch once shown, so the frame where status flips to connected doesn't
	// unmount us before the exit starts.
	const shownRef = useRef(false);
	if (preview || connecting) shownRef.current = true;

	useEffect(() => {
		if (phase !== "live" || preview === "still") return;
		if (preview) {
			const id = window.setTimeout(() => setPhase("art-out"), PREVIEW_CONNECT_MS);
			return () => window.clearTimeout(id);
		}
		if (status === "connected" && shownRef.current) {
			triggerHaptic("streamDone");
			setPhase(reduce ? "gone" : "art-out");
		}
	}, [phase, preview, status, reduce]);

	// The A sheds its last dots while the copy fades; the clock, not the canvas,
	// advances the phase so a blocked canvas / background tab still exits.
	useEffect(() => {
		if (phase !== "art-out") return;
		const api = wingApi.current;
		let raf = 0;
		if (api) {
			const startedAt = performance.now();
			const step = (now: number) => {
				const k = Math.min(1, (now - startedAt) / DISSOLVE_OUT_MS);
				const eased = k * k * (3 - 2 * k);
				api.update({ dissolve: { strengthPct: A_REST_DISSOLVE + (100 - A_REST_DISSOLVE) * eased } });
				if (k < 1) raf = requestAnimationFrame(step);
			};
			raf = requestAnimationFrame(step);
		}
		const id = window.setTimeout(() => setPhase("overlay-out"), DISSOLVE_DONE_MS);
		return () => {
			cancelAnimationFrame(raf);
			window.clearTimeout(id);
		};
	}, [phase]);

	useEffect(() => {
		if (phase === "overlay-out") {
			const id = window.setTimeout(() => setPhase("gone"), OVERLAY_OUT_MS);
			return () => window.clearTimeout(id);
		}
		if (phase === "gone" && preview === "loop") {
			const id = window.setTimeout(() => {
				wingApi.current?.update({ dissolve: { strengthPct: A_REST_DISSOLVE } });
				setPhase("live");
			}, PREVIEW_REPLAY_MS);
			return () => window.clearTimeout(id);
		}
	}, [phase, preview]);

	if (error && !pickerOpen) {
		return <BootFailureCard message={error} />;
	}
	if (error && pickerOpen) {
		return null;
	}
	if (phase === "gone" && !preview) {
		return null;
	}
	if (!preview && !connecting && !shownRef.current) {
		return null;
	}

	const leaving = phase !== "live";
	const overlayHidden = phase === "overlay-out" || phase === "gone";

	return (
		<div
			className={cn(
				"fixed inset-0 z-boot grid place-items-center bg-pi-bg transition-opacity duration-[450ms] ease-out",
				overlayHidden ? "pointer-events-none opacity-0" : "opacity-100",
			)}
		>
			<div className="a-connecting-stack">
				<div className="a-connecting-mark">
					<WingBreeze
						className="a-connecting-canvas"
						onReady={(api) => {
							wingApi.current = api;
						}}
						settings={settings}
						src={aMarkUrl}
					/>
				</div>
				<div
					className={cn(
						"a-connecting-copy transition duration-300 ease-out",
						leaving ? "translate-y-1 opacity-0" : "translate-y-0 opacity-100",
					)}
					role="status"
				>
					<h1 className="a-connecting-headline" ref={headlineRef}>
						Starting A-Coder
					</h1>
					<p className="a-connecting-subtitle">
						{status === "connected" ? "Opening your workspace" : "Waking your local engine"}
					</p>
				</div>
			</div>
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