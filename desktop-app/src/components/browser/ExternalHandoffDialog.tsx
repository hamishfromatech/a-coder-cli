// Handoff confirmation: a page asked the panel to open a URL it cannot host
// itself (mailto:, tel:, files, app schemes). Rendered as a docked strip above
// the page — never a modal.

import { ExternalLink } from "lucide-react";
import { Button } from "../ui/Button";
import { useBrowserStore } from "../../stores/browser-store";

export function ExternalHandoffDialog() {
	const prompt = useBrowserStore((state) => state.externalPrompt);
	const decide = useBrowserStore((state) => state.decideExternalPrompt);

	if (!prompt) return null;
	return (
		<div
			role="region"
			aria-label="External link confirmation"
			className="shrink-0 border-b border-pi-border bg-pi-surface-raised/90 px-3.5 py-2.5"
		>
			<div className="flex items-start gap-2.5">
				<ExternalLink className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pi-text-muted" aria-hidden />
				<div className="min-w-0 flex-1">
					<div className="font-mono text-4xs uppercase tracking-[0.16em] text-pi-text-faint">
						Leave the browser
					</div>
					<div className="mt-1 text-xs text-pi-text">Open outside the browser panel?</div>
					<p className="mt-1 break-all rounded-pi-sm bg-pi-bg px-2 py-1 font-mono text-3xs text-pi-text-muted">
						{prompt.url}
					</p>
					<p className="mt-1.5 text-2xs leading-relaxed text-pi-text-faint">
						This hands the link to the system handler (email, file opener, or another app).
						Only approve links you trust.
					</p>
					<div className="mt-2 flex items-center justify-end gap-1.5">
						<Button variant="ghost" size="xs" onClick={() => decide(false)}>
							Cancel
						</Button>
						<Button
							variant="primary"
							size="xs"
							icon={ExternalLink}
							onClick={() => decide(true)}
						>
							Open
						</Button>
					</div>
				</div>
			</div>
		</div>
	);
}
