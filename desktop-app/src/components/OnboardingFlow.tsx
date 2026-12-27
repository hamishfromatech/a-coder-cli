/**
 * First-run welcome: a simulated chat with A-Coder Desktop before the app
 * shell opens. It asks one question at a time — where to work, then whether to
 * trust that folder — with clickable choices and A/B keyboard shortcuts. The
 * rest of setup continues in the in-app onboarding conversation.
 */

import { open } from "@tauri-apps/plugin-dialog";
import { Check, FolderOpen, Loader2, ShieldCheck, Sparkles } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { markOnboardingComplete } from "../lib/onboarding";
import * as rpc from "../lib/rpc";
import { useModalA11y } from "../hooks/useModalA11y";
import { Button } from "./ui/Button";

export interface OnboardingFlowProps {
	onComplete: (selectedPath: string | null) => void;
	/** Replay from Settings: no folder requirement, "Done" closes. */
	replay?: boolean;
}

type Step = "folder" | "trust";

interface Message {
	readonly id: number;
	readonly role: "assistant" | "user";
	readonly text: string;
}

interface Choice {
	readonly id: string;
	readonly label: string;
	readonly description?: string;
	readonly action: () => void;
}

function letterFor(index: number): string {
	return String.fromCharCode(65 + index);
}

function displayName(path: string): string {
	const parts = path.split(/[/\\]/).filter(Boolean);
	return parts.at(-1) ?? path;
}

function AssistantRow({ text, children }: { text?: string; children?: React.ReactNode }) {
	return (
		<div className="flex items-start gap-3">
			<div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-pi-accent text-[11px] font-semibold text-pi-accent-foreground shadow-ring">
				A
			</div>
			<div className="min-w-0 flex-1">
				<div className="font-mono text-4xs uppercase tracking-[0.16em] text-pi-text-faint">
					A-Coder Desktop
				</div>
				{text && <div className="mt-1 text-[13px] leading-relaxed text-pi-text">{text}</div>}
				{children}
			</div>
		</div>
	);
}

export function OnboardingFlow({ onComplete, replay = false }: OnboardingFlowProps) {
	const pageRef = useRef<HTMLDivElement>(null);
	const scrollRef = useRef<HTMLDivElement>(null);
	const nextId = useRef(2);
	const optionsRef = useRef<Choice[]>([]);
	const [step, setStep] = useState<Step>("folder");
	const [selectedPath, setSelectedPath] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [finishing, setFinishing] = useState(false);
	const [messages, setMessages] = useState<Message[]>(() => [
		{
			id: 1,
			role: "assistant",
			text: "Welcome to A-Coder Desktop. I'll get your workspace ready — first, where should I work?",
		},
	]);
	useModalA11y(pageRef, true, () => {});

	const pushMessage = useCallback((role: "assistant" | "user", text: string) => {
		const id = nextId.current++;
		setMessages((previous) => [...previous, { id, role, text }]);
	}, []);

	useEffect(() => {
		const el = scrollRef.current;
		if (el) el.scrollTop = el.scrollHeight;
	}, [messages, step, finishing]);

	const finish = useCallback(
		async (trust: boolean) => {
			if (finishing) return;
			setFinishing(true);
			setError(null);
			if (!replay && selectedPath) {
				try {
					if (trust) await rpc.setProjectTrust(selectedPath, true);
				} catch (e) {
					setError(e instanceof Error ? e.message : String(e));
					setFinishing(false);
					return;
				}
			}
			markOnboardingComplete();
			onComplete(selectedPath);
		},
		[finishing, onComplete, replay, selectedPath],
	);

	const pickFolder = useCallback(async () => {
		try {
			setError(null);
			const path = await open({ directory: true });
			if (typeof path !== "string" || path.trim() === "") return;
			setSelectedPath(path);
			pushMessage("user", path);
			pushMessage(
				"assistant",
				"Should I trust this folder? Trusting lets me read and edit files here and run commands you approve without asking again every time you switch to it.",
			);
			setStep("trust");
		} catch (e) {
			console.error("Failed to pick folder", e);
			setError("Could not open the folder picker. Please try again.");
		}
	}, [pushMessage]);

	const chooseTrust = useCallback(
		(trust: boolean) => {
			if (finishing) return;
			pushMessage("user", trust ? "Yes, trust this folder" : "No, ask me each time");
			pushMessage("assistant", trust ? "Great — I'll trust this folder." : "Understood — I'll ask before working here.");
			void finish(trust);
		},
		[finish, finishing, pushMessage],
	);

	let options: Choice[] = [];
	if (step === "folder") {
		options = [
			{
				id: "pick",
				label: selectedPath ? "Choose another folder" : "Choose a folder",
				description: "Pick a folder for this project. You can switch projects later from the sidebar.",
				action: () => void pickFolder(),
			},
		];
		if (replay) {
			options.push({
				id: "skip",
				label: "Continue without choosing",
				description: "Close onboarding; you can pick a project later.",
				action: () => void finish(false),
			});
		}
	} else {
		options = [
			{
				id: "trust",
				label: "Yes, trust this folder",
				description: "Skip the per-switch confirmation and open the folder for work.",
				action: () => chooseTrust(true),
			},
			{
				id: "ask",
				label: "No, ask me each time",
				description: "Keep the per-switch prompt so you approve the folder first.",
				action: () => chooseTrust(false),
			},
		];
	}
	optionsRef.current = options;

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || finishing) return;
			const target = event.target;
			if (target instanceof HTMLElement) {
				const tag = target.tagName;
				if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable) return;
			}
			if (event.key.length !== 1) return;
			const index = event.key.toUpperCase().charCodeAt(0) - 65;
			const list = optionsRef.current;
			if (index < 0 || index >= list.length) return;
			event.preventDefault();
			list[index]?.action();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [finishing]);

	return (
		<div
			ref={pageRef}
			aria-label="Welcome to A-Coder"
			className="flex h-full min-h-screen w-full items-center justify-center overflow-y-auto bg-pi-bg px-4 py-8 text-pi-text sm:px-6"
		>
			<div className="flex w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-pi-border bg-pi-surface shadow-overlay">
				<header className="flex shrink-0 items-center justify-between gap-4 border-b border-pi-border px-5 py-3.5">
					<div className="min-w-0">
						<div className="pi-eyebrow text-pi-text-faint">
							A-Coder Desktop · {replay ? "Replay onboarding" : "Welcome"}
						</div>
						<h1 className="mt-0.5 truncate text-[17px] font-semibold tracking-tight text-pi-text">
							Let's get you set up
						</h1>
					</div>
					<div className="flex items-center gap-1.5 text-2xs text-pi-text-faint">
						<Sparkles className="h-3.5 w-3.5 text-pi-accent" />
						{step === "folder" ? "Workspace" : "Folder access"}
					</div>
				</header>

				<div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
					<div className="flex flex-col gap-4">
						{messages.map((message) =>
							message.role === "user" ? (
								<div key={message.id} className="flex justify-end">
									<div className="max-w-[85%] break-all rounded-xl bg-pi-surface-raised px-3.5 py-2 font-mono text-2xs leading-relaxed text-pi-text shadow-ring">
										{message.text}
									</div>
								</div>
							) : (
								<AssistantRow key={message.id} text={message.text} />
							),
						)}

						{selectedPath && step === "trust" && (
							<div className="ml-10 flex items-center gap-2.5 rounded-pi-lg border border-pi-border bg-pi-surface-raised px-3 py-2 shadow-ring">
								<ShieldCheck className="h-4 w-4 shrink-0 text-pi-accent" />
								<div className="min-w-0">
									<div className="truncate text-xs font-medium text-pi-text">
										{displayName(selectedPath)}
									</div>
									<div className="truncate font-mono text-3xs text-pi-text-muted" title={selectedPath}>
										{selectedPath}
									</div>
								</div>
							</div>
						)}

						{error && (
							<div className="ml-10 rounded-pi-md bg-pi-error-soft px-3 py-2 text-2xs text-pi-error">
								{error}
							</div>
						)}

						{finishing ? (
							<AssistantRow>
								<div className="mt-1.5 flex items-center gap-2 text-xs text-pi-text-muted">
									<Loader2 className="h-3.5 w-3.5 animate-spin text-pi-accent" />
									Opening your workspace…
								</div>
							</AssistantRow>
						) : (
							<div className="ml-10 space-y-1.5">
								{options.map((option, index) => (
									<button
										key={option.id}
										type="button"
										onClick={option.action}
										className="group flex w-full cursor-pointer items-start gap-3 rounded-pi-lg border border-pi-border bg-pi-surface px-3 py-2.5 text-left transition-hover hover:border-pi-border-strong hover:bg-pi-surface-raised focus-visible:shadow-focus focus-visible:outline-none"
									>
										<kbd className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-pi-sm bg-pi-surface-raised font-mono text-3xs font-semibold text-pi-text-secondary shadow-ring group-hover:bg-pi-surface-overlay">
											{letterFor(index)}
										</kbd>
										<span className="min-w-0 flex-1">
											<span className="flex items-center gap-1.5 text-[13px] font-medium text-pi-text">
												{option.id === "pick" && <FolderOpen className="h-3.5 w-3.5" />}
												{option.id === "trust" && <Check className="h-3.5 w-3.5" />}
												{option.label}
											</span>
											{option.description && (
												<span className="mt-0.5 block text-2xs leading-relaxed text-pi-text-muted">
													{option.description}
												</span>
											)}
										</span>
									</button>
								))}
								<p className="pl-1 pt-0.5 text-2xs text-pi-text-faint">
									Click a choice or press {options.length > 1 ? "A–" : ""}
									{letterFor(options.length - 1)} on your keyboard.
								</p>
							</div>
						)}
					</div>
				</div>

				<footer className="flex shrink-0 items-center justify-between border-t border-pi-border px-5 py-3">
					<span className="font-mono text-3xs text-pi-text-faint">A-Coder Desktop</span>
					{selectedPath && step === "trust" && (
						<Button variant="ghost" size="xs" onClick={() => setStep("folder")}>
							Choose another folder
						</Button>
					)}
				</footer>
			</div>
		</div>
	);
}
