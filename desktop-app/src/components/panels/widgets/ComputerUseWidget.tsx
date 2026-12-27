import { useEffect, useState } from "react";
import { Eye, MousePointerClick, ShieldCheck } from "lucide-react";
import { Button } from "../../ui/Button";
import { Switch } from "../../ui/Switch";

/**
 * Computer use (experimental) settings widget.
 *
 * A friendly animated explainer showing how desktop control works — the agent
 * looks at labeled screenshots, asks before acting, and acts without stealing
 * your cursor or keyboard — followed by the enable switch. Turning it on from
 * a fresh state requires an explicit confirm (parity with the CLI's
 * disclaimer). Persists the CLI's `computerUse` settings.json key; the engine
 * picks it up when a session rebuilds its tool runtime.
 */

const EXPLAINER_STEPS = [
	{
		icon: Eye,
		title: "It plans",
		body: "For multi-step screen work the planner loop takes a fresh screenshot, chooses one action, and has a fast decision model check risk, waits and completion.",
	},
	{
		icon: ShieldCheck,
		title: "It asks",
		body: "Passwords, sends, deletes, payments, sign-ins and closing or quitting always ask first; screenshot reads stay free.",
	},
	{
		icon: MousePointerClick,
		title: "It acts",
		body: "Input goes to one target window without stealing your cursor. Use dry_run or guide mode to preview without acting.",
	},
];

export function ComputerUseWidget({
	value,
	onChange,
}: {
	value: unknown;
	onChange: (v: unknown) => void;
}) {
	const enabled = value === true;
	const [confirming, setConfirming] = useState(false);

	// Leaving the enabled state (or remounting after a settings write) clears
	// any pending confirmation.
	useEffect(() => {
		if (enabled) {
			setConfirming(false);
		}
	}, [enabled]);

	return (
		<div className="cu-explainer space-y-3" data-slot="computer-use-widget">
			<div className="grid gap-4 rounded-lg border border-pi-border bg-pi-surface p-4 sm:grid-cols-[minmax(0,240px)_1fr] sm:items-center">
				{/* Animated preview: a mock window gets labeled targets, a cursor
				    glides to one and clicks, and an approval chip taps in. */}
				<div
					className="relative h-28 overflow-hidden rounded-md border border-pi-border bg-pi-bg p-2.5"
					aria-hidden="true"
				>
					<div className="cu-scan pointer-events-none absolute inset-0" />
					<div className="flex items-center gap-1.5 pb-2">
						<span className="h-1.5 w-1.5 rounded-full bg-pi-border-strong" />
						<span className="h-1.5 w-1.5 rounded-full bg-pi-border-strong" />
						<span className="h-1.5 w-1.5 rounded-full bg-pi-border-strong" />
						<span className="ms-1 truncate font-mono text-[10px] text-pi-text-faint">frontmost window</span>
					</div>
					<div className="space-y-1.5">
						<div className="flex h-6 items-center gap-1.5 rounded border border-pi-border bg-pi-surface px-1.5">
							<span className="cu-badge cu-badge-1 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-pi-accent text-[9px] font-semibold text-pi-accent-foreground">
								1
							</span>
							<span className="h-1.5 w-24 rounded bg-pi-surface-overlay" />
						</div>
						<div className="flex h-6 items-center gap-1.5 rounded border border-pi-border bg-pi-surface px-1.5">
							<span className="cu-badge cu-badge-2 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-pi-accent text-[9px] font-semibold text-pi-accent-foreground">
								2
							</span>
							<span className="h-1.5 w-16 rounded bg-pi-surface-overlay" />
						</div>
					</div>
					{/* Approval chip */}
					<div className="cu-allow absolute bottom-2 right-2 rounded-md border border-pi-accent/40 bg-pi-accent-soft px-2 py-1 text-[10px] font-medium text-pi-accent">
						Allow click?
					</div>
					{/* Cursor + click ripple */}
					<div className="cu-cursor pointer-events-none absolute left-0 top-0 h-2 w-2 rounded-full bg-pi-text shadow-ring" />
					<div className="cu-ripple pointer-events-none absolute left-[54px] top-[58px] h-4 w-4 rounded-full border-2 border-pi-accent" />
				</div>

				{/* The three steps light up in sync with the animation phases. */}
				<ol className="space-y-2">
					{EXPLAINER_STEPS.map((step, index) => (
						<li key={step.title} className={`cu-step cu-step-${index + 1} flex items-start gap-2.5`}>
							<span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-pi-surface-raised text-pi-text-muted shadow-ring">
								<step.icon className="h-3 w-3" />
							</span>
							<span className="text-2xs leading-relaxed text-pi-text-muted">
								<span className="font-medium text-pi-text">{step.title}</span> — {step.body}
							</span>
						</li>
					))}
				</ol>
			</div>

			<div className="flex items-center justify-between gap-3 border-t border-pi-border pt-2.5">
				<div className="min-w-0">
					<label className="text-xs font-medium text-pi-text" htmlFor="computer-use-switch">
						Enable computer use
					</label>
					<p className="mt-0.5 text-2xs leading-relaxed text-pi-text-muted">
						{enabled
							? "On — new sessions can drive the desktop. Applies after a session restart."
							: "Off — the agent cannot see or control the desktop."}
					</p>
				</div>
				<Switch
					id="computer-use-switch"
					checked={enabled}
					onChange={() => {
						if (enabled) {
							onChange(false);
						} else {
							setConfirming(true);
						}
					}}
					ariaLabel="Enable computer use"
				/>
			</div>

			{confirming && !enabled && (
				<div className="flex items-center justify-between gap-3 rounded-lg border border-pi-accent/30 bg-pi-accent-soft/40 px-3 py-2">
					<p className="text-2xs leading-relaxed text-pi-text">
						Enable for new sessions? The agent will follow your permission mode for every action.
					</p>
					<div className="flex shrink-0 gap-2">
						<Button variant="ghost" size="sm" onClick={() => setConfirming(false)}>
							Cancel
						</Button>
						<Button
							variant="primary"
							size="sm"
							onClick={() => {
								setConfirming(false);
								onChange(true);
							}}
						>
							Enable
						</Button>
					</div>
				</div>
			)}

			<style>{`
				.cu-explainer .cu-badge { opacity: 0.88; }
				.cu-badge-1 { animation: cu-badge-pop 7s ease-in-out infinite; }
				.cu-badge-2 { animation: cu-badge-pop 7s ease-in-out 0.35s infinite; }
				.cu-cursor { opacity: 0; animation: cu-cursor-move 7s ease-in-out infinite; }
				.cu-ripple { opacity: 0; animation: cu-ripple 7s ease-in-out infinite; }
				.cu-allow { opacity: 0; animation: cu-allow-tap 7s ease-in-out infinite; }
				.cu-scan { opacity: 0; animation: cu-scan 7s ease-in-out infinite; background: linear-gradient(180deg, transparent, var(--pi-accent-soft, rgba(99, 161, 255, 0.12)), transparent); }
				.cu-step { opacity: 0.45; }
				.cu-step-1 { animation: cu-step-light-1 7s ease-in-out infinite; }
				.cu-step-2 { animation: cu-step-light-2 7s ease-in-out infinite; }
				.cu-step-3 { animation: cu-step-light-3 7s ease-in-out infinite; }
				@keyframes cu-badge-pop {
					0%, 6% { opacity: 0.65; transform: scale(0.92); }
					14%, 88% { opacity: 1; transform: scale(1); }
					96%, 100% { opacity: 0.82; transform: scale(0.96); }
				}
				@keyframes cu-cursor-move {
					0%, 22% { opacity: 0; transform: translate(0, 0); }
					30% { opacity: 1; }
					46%, 62% { opacity: 1; transform: translate(56px, 58px); }
					72%, 100% { opacity: 0; transform: translate(56px, 58px); }
				}
				@keyframes cu-ripple {
					44%, 52% { opacity: 0.9; transform: scale(0.4); }
					64% { opacity: 0; transform: scale(1.7); }
					100% { opacity: 0; }
				}
				@keyframes cu-allow-tap {
					0%, 58% { opacity: 0; transform: translateY(4px); }
					66%, 86% { opacity: 1; transform: translateY(0); }
					94%, 100% { opacity: 0; }
				}
				@keyframes cu-scan {
					0%, 4% { opacity: 0; transform: translateY(-100%); }
					12% { opacity: 1; }
					22% { opacity: 0; transform: translateY(100%); }
					100% { opacity: 0; }
				}
				@keyframes cu-step-light-1 {
					0%, 8% { opacity: 0.45; }
					16%, 80% { opacity: 1; }
					92%, 100% { opacity: 0.45; }
				}
				@keyframes cu-step-light-2 {
					0%, 28% { opacity: 0.45; }
					40%, 80% { opacity: 1; }
					92%, 100% { opacity: 0.45; }
				}
				@keyframes cu-step-light-3 {
					0%, 52% { opacity: 0.45; }
					64%, 84% { opacity: 1; }
					96%, 100% { opacity: 0.45; }
				}
				@media (prefers-reduced-motion: reduce) {
					.cu-explainer .cu-badge,
					.cu-explainer .cu-cursor,
					.cu-explainer .cu-allow { opacity: 1; animation: none; }
					.cu-explainer .cu-ripple,
					.cu-explainer .cu-scan { opacity: 0; animation: none; }
					.cu-explainer .cu-step { opacity: 1; animation: none; }
				}
			`}</style>
		</div>
	);
}