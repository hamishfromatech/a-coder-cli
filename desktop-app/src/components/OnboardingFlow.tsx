/**
 * First-run onboarding page: project folder pick + trust. Rendered full-screen
 * before the app shell (no modal overlay). The guided tour follows setup, so
 * this flow stays short — pick a folder, trust it, done.
 */

import { open } from "@tauri-apps/plugin-dialog";
import { FolderOpen } from "lucide-react";
import { useRef, useState } from "react";
import { markOnboardingComplete } from "../lib/onboarding";
import * as rpc from "../lib/rpc";
import { useModalA11y } from "../hooks/useModalA11y";
import { Button } from "./ui/Button";
import { Switch } from "./ui/Switch";

export interface OnboardingFlowProps {
	onComplete: (selectedPath: string | null) => void;
	/** Replay from Settings: no folder requirement, "Done" closes. */
	replay?: boolean;
}

type Step = "folder" | "trust";

export function OnboardingFlow({ onComplete, replay = false }: OnboardingFlowProps) {
	const pageRef = useRef<HTMLDivElement>(null);
	const [step, setStep] = useState<Step>("folder");
	const [selectedPath, setSelectedPath] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [trustProject, setTrustProject] = useState(true);
	const [finishing, setFinishing] = useState(false);
	useModalA11y(pageRef, true, () => {});

	const handlePickFolder = async () => {
		try {
			setError(null);
			const path = await open({ directory: true });
			if (typeof path === "string") setSelectedPath(path);
		} catch (e) {
			console.error("Failed to pick folder", e);
			setError("Could not open folder picker. Please try again.");
		}
	};

	const handleContinue = async () => {
		if (finishing) return;
		setFinishing(true);
		setError(null);
		if (!replay && selectedPath) {
			try {
				if (trustProject) await rpc.setProjectTrust(selectedPath, true);
			} catch (e) {
				setError(e instanceof Error ? e.message : String(e));
				setFinishing(false);
				return;
			}
		}
		markOnboardingComplete();
		onComplete(selectedPath);
	};

	const displayName = (path: string) => {
		const parts = path.split(/[/\\]/).filter(Boolean);
		return parts.at(-1) ?? path;
	};

	return (
		<div
			ref={pageRef}
			aria-label="Welcome to A-Coder"
			className="flex h-full min-h-screen w-full flex-col items-center justify-center overflow-y-auto bg-pi-bg px-6 py-10 text-pi-text"
		>
			<div className="w-full max-w-md">
				<div className="pi-eyebrow text-pi-text-faint">
					A-Coder · {replay ? "Replay onboarding" : `Step ${step === "folder" ? "1" : "2"} of 2`}
				</div>

				{step === "folder" ? (
					<>
						<h1 className="mt-2.5 font-serif text-[38px] font-semibold leading-[1.02] tracking-tight text-pi-text">
							{replay ? "Pick a project." : "Start a project."}
						</h1>
						<p className="mt-3.5 text-[13px] leading-relaxed text-pi-text-muted">
							{replay
								? "Pick any folder where your project files live."
								: "Choose a folder to work in. A short guided tour of the app follows setup."}
						</p>

						<Button
							variant="primary"
							size="lg"
							icon={FolderOpen}
							className="mt-8 w-full"
							onClick={() => void handlePickFolder()}
						>
							Choose a folder
						</Button>

						{selectedPath && (
							<div className="mt-4 rounded-pi-lg bg-pi-surface-raised px-3.5 py-3 shadow-ring">
								<div className="font-mono text-4xs uppercase tracking-[0.16em] text-pi-text-faint">
									Selected folder
								</div>
								<div className="mt-1 truncate text-[13px] font-medium text-pi-text">
									{displayName(selectedPath)}
								</div>
								<div
									className="truncate font-mono text-3xs text-pi-text-muted"
									title={selectedPath}
								>
									{selectedPath}
								</div>
							</div>
						)}

						{error && <p className="mt-3 text-xs text-pi-error">{error}</p>}

						<p className="mt-4 text-2xs leading-relaxed text-pi-text-faint">
							You can switch projects later from the sidebar.
						</p>
					</>
				) : (
					<>
						<h1 className="mt-2.5 font-serif text-[38px] font-semibold leading-[1.02] tracking-tight text-pi-text">
							Trust this folder?
						</h1>
						<p className="mt-3.5 text-[13px] leading-relaxed text-pi-text-muted">
							A-Coder can read and edit files here and run commands you approve. Trusting this
							folder skips the reminder every time you switch to it.
						</p>

						<div
							className="mt-6 truncate rounded-pi-lg bg-pi-surface-raised px-3.5 py-2.5 font-mono text-3xs text-pi-text-muted shadow-ring"
							title={selectedPath ?? undefined}
						>
							{selectedPath}
						</div>

						<div className="mt-4 flex items-center justify-between gap-3 border-t border-pi-border pt-3.5">
							<div className="min-w-0">
								<div className="text-xs font-medium text-pi-text">Trust this folder</div>
								<div className="mt-0.5 text-2xs text-pi-text-faint">
									Skip the per-switch confirmation
								</div>
							</div>
							<Switch
								checked={trustProject}
								onChange={() => setTrustProject((value) => !value)}
								ariaLabel="Trust this folder"
								size="sm"
							/>
						</div>

						{error && <p className="mt-3 text-xs text-pi-error">{error}</p>}
					</>
				)}

				<div className="mt-8 flex items-center justify-between gap-3 border-t border-pi-border pt-4">
					{step === "trust" && !replay ? (
						<Button variant="ghost" size="sm" onClick={() => setStep("folder")}>
							Back
						</Button>
					) : (
						<span className="font-mono text-3xs text-pi-text-faint">A-Coder Desktop</span>
					)}
					{step === "folder" ? (
						replay ? (
							<Button variant="primary" size="md" onClick={() => void handleContinue()}>
								Done
							</Button>
						) : (
							<Button
								variant="primary"
								size="md"
								onClick={() => setStep("trust")}
								disabled={!selectedPath}
							>
								Next: trust this folder
							</Button>
						)
					) : (
						<Button
							variant="primary"
							size="md"
							loading={finishing}
							onClick={() => void handleContinue()}
						>
							Get started
						</Button>
					)}
				</div>
			</div>
		</div>
	);
}
