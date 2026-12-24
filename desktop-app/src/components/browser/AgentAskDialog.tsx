// Permission gate for an agent tool parked on a host the user has not yet
// approved. Rendered as a docked strip above the browser page — never a modal.

import { ShieldAlert } from "lucide-react";
import { Button } from "../ui/Button";
import { triggerHaptic } from "../../lib/haptics";
import { useBrowserStore } from "../../stores/browser-store";

export function AgentAskDialog() {
	const ask = useBrowserStore((state) => state.agentAsks[0] ?? null);
	const decide = useBrowserStore((state) => state.decideAgentAsk);

	if (!ask) return null;
	return (
		<div
			role="region"
			aria-label="Agent site permission"
			className="shrink-0 border-b border-pi-border bg-pi-surface-raised/90 px-3.5 py-2.5"
		>
			<div className="flex items-start gap-2.5">
				<ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pi-warning" aria-hidden />
				<div className="min-w-0 flex-1">
					<div className="font-mono text-4xs uppercase tracking-[0.16em] text-pi-text-faint">
						Agent permission
					</div>
					<div className="mt-1 text-xs text-pi-text">
						Let the agent drive{" "}
						<span className="font-medium">{ask.host}</span>?
					</div>
					<p className="mt-1 text-2xs leading-relaxed text-pi-text-muted">
						The agent&apos;s tool{" "}
						<code className="rounded bg-pi-bg px-1 py-0.5 font-mono text-3xs">{ask.op}</code>{" "}
						wants to act on a page here.
					</p>
					<p className="mt-1.5 truncate rounded-pi-sm bg-pi-bg px-2 py-1 font-mono text-3xs text-pi-text-muted">
						{ask.url}
					</p>
					<div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
						{!ask.sensitive && (
							<label className="flex cursor-pointer select-none items-center gap-1.5 text-2xs text-pi-text-muted">
								<input
									type="checkbox"
									id="agent-ask-remember"
									defaultChecked
									className="h-3 w-3 accent-pi-accent"
								/>
								Remember for this site
							</label>
						)}
						<div className="ml-auto flex items-center gap-1.5">
							<Button
								variant="ghost"
								size="xs"
								onClick={() => void decide(ask.id, false, false)}
							>
								Deny
							</Button>
							<Button
								variant="primary"
								size="xs"
								onClick={() => {
									const box = document.querySelector<HTMLInputElement>("#agent-ask-remember");
									const remember = !ask.sensitive && Boolean(box?.checked);
									triggerHaptic("submit");
									void decide(ask.id, true, remember);
								}}
							>
								Allow
							</Button>
						</div>
					</div>
				</div>
			</div>
		</div>
	);
}
