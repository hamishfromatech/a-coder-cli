import { useEffect } from "react";
import { Bug, Compass, GitBranch, History } from "lucide-react";
import { useSessionStore } from "../stores/session-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import { triggerHaptic } from "../lib/haptics";
import "./EmptyState.css";

/** How long the hero's exit fade runs before the transcript takes over. */
export const EMPTY_HERO_EXIT_MS = 220;

const STARTERS: Array<{ label: string; icon: typeof Compass; prompt: string }> = [
	{
		label: "Explain this codebase",
		icon: Compass,
		prompt: "Explain the architecture of this codebase and point me to the most important files.",
	},
	{
		label: "Review uncommitted changes",
		icon: GitBranch,
		prompt: "Review my uncommitted changes and flag anything risky.",
	},
	{
		label: "Find and fix failing tests",
		icon: Bug,
		prompt: "Run the test suite and fix any failing tests.",
	},
	{
		label: "Summarize recent commits",
		icon: History,
		prompt: "Summarize what changed in the last few commits.",
	},
];

function projectLabel(path: string | null | undefined): string {
	if (!path) return "";
	return path.split(/[/\\]/).filter(Boolean).pop() ?? path;
}

/**
 * Empty-chat hero: a quiet, typography-led start surface that rhymes with
 * Home — eyebrow, serif line, one sentence of guidance, and a few starter
 * prompts that drop a draft into the composer.
 */
export function EmptyChat({
	compact = false,
	dissolving = false,
	onDissolved,
}: {
	compact?: boolean;
	dissolving?: boolean;
	onDissolved?: () => void;
}) {
	const cwd = useSessionStore((s) => s.cwd);
	const workspace = useWorkspaceStore((s) => s.current);
	const project = projectLabel(cwd || workspace);

	useEffect(() => {
		if (!dissolving) return;
		const id = window.setTimeout(() => onDissolved?.(), EMPTY_HERO_EXIT_MS);
		return () => window.clearTimeout(id);
	}, [dissolving, onDissolved]);

	const startWith = (prompt: string) => {
		triggerHaptic("selection");
		window.dispatchEvent(new CustomEvent("a-coder:set-editor-text", { detail: { text: prompt } }));
	};

	return (
		<div
			className={`chat-surface flex flex-1 flex-col items-center justify-center text-center ${
				dissolving ? "empty-hero-dissolving" : ""
			}`}
			data-empty-hero=""
		>
			<div className={`empty-hero chat-column flex flex-col items-center ${compact ? "empty-hero--compact" : ""}`}>
				<div className="flex items-center gap-2.5 font-sans text-3xs font-semibold uppercase tracking-[0.14em] text-pi-text-faint">
					<span className="h-px w-6 bg-pi-border-strong" aria-hidden />
					<span>
						New session{project ? ` · ${project}` : ""}
					</span>
					<span className="h-px w-6 bg-pi-border-strong" aria-hidden />
				</div>

				<h2 className="m-0 mt-4 font-serif text-[32px] font-semibold leading-tight tracking-[-0.025em] text-pi-text">
					What are we working on?
				</h2>
				<p className="m-0 mt-2 max-w-sm text-[13px] leading-relaxed text-pi-text-muted">
					Describe the task, paste an error, or drop a file. I&rsquo;ll inspect the repo and take the
					next concrete step.
				</p>

				{!compact && (
					<div className="mt-6 flex max-w-lg flex-wrap items-center justify-center gap-1.5">
						{STARTERS.map(({ label, icon: Icon, prompt }) => (
							<button
								key={label}
								type="button"
								onClick={() => startWith(prompt)}
								title={prompt}
								className="flex h-8 items-center gap-1.5 rounded-pi-lg border border-pi-border px-2.5 text-xs text-pi-text-secondary transition-hover hover:border-pi-border-strong hover:bg-pi-surface-raised hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none"
							>
								<Icon className="h-3.5 w-3.5 text-pi-text-faint" aria-hidden />
								{label}
							</button>
						))}
					</div>
				)}
			</div>
		</div>
	);
}
