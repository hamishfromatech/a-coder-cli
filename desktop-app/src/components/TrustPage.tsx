import { ShieldAlert } from "lucide-react";
import { Button } from "./ui/Button";
import { PageShell } from "./ui/PageShell";

/** Blocking trust confirmation as a main-column page (never a modal). */
export function TrustPage({
	cwd,
	onAccept,
	onDeny,
}: {
	cwd: string;
	onAccept: () => void;
	onDeny: () => void;
}) {
	return (
		<PageShell
			eyebrow="Project access"
			title="Trust this project?"
			description="Allow A-Coder to load settings, resources, and extensions for this project?"
		>
			<div className="rounded-pi-lg bg-pi-surface-raised px-3.5 py-3 font-mono text-xs text-pi-text-secondary shadow-ring">
				{cwd}
			</div>
			<div className="mt-4 flex items-start gap-2.5 text-2xs leading-relaxed text-pi-text-muted">
				<ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pi-warning" aria-hidden />
				<p>
					Trusted projects can run their own extensions and tools. Only trust folders whose
					contents you know.
				</p>
			</div>
			<div className="mt-6 flex items-center gap-2 border-t border-pi-border pt-4">
				<Button variant="ghost-danger" size="sm" onClick={onDeny}>
					Don&apos;t trust
				</Button>
				<Button variant="primary" size="sm" onClick={onAccept}>
					Trust project
				</Button>
			</div>
		</PageShell>
	);
}
