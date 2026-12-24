import { useEffect, useState } from "react";
import { GitBranch, Loader2 } from "lucide-react";
import { useSessionStore } from "../stores/session-store";
import { gitStatus } from "../lib/rpc";
import { PlatformCompactAction } from "./PlatformCompactAction";

/** Line above the composer.
 *
 *  It used to be a project picker, which duplicated the sidebar's workspace
 *  switcher one line above the text you are typing into. It now carries the
 *  agent's own state instead: the spinner and the word for what it is doing
 *  while a turn runs, plus the git branch the session is writing to. */
export function ComposerBreadcrumb() {
	const cwd = useSessionStore((s) => s.cwd);
	const isStreaming = useSessionStore((s) => s.isStreaming);
	const abortRequested = useSessionStore((s) => s.abortRequested);
	const streamingVerb = useSessionStore((s) => s.streamingVerb);
	const [branch, setBranch] = useState<string | null>(null);

	useEffect(() => {
		let cancelled = false;
		const dir = cwd || "";
		if (!dir) {
			setBranch(null);
			return;
		}
		gitStatus(dir)
			.then((s) => {
				if (!cancelled) setBranch(s.branch?.name ?? null);
			})
			.catch(() => {
				if (!cancelled) setBranch(null);
			});
		return () => {
			cancelled = true;
		};
	}, [cwd]);

	const working = isStreaming || abortRequested;

	return (
		<div className="flex h-6 items-center gap-2 px-2 pb-1.5 font-mono text-3xs uppercase tracking-[0.14em] text-pi-text-faint">
			{working && (
				<span className="flex min-w-0 items-center gap-1.5 text-pi-text-muted">
					<Loader2 className="h-3 w-3 shrink-0 animate-spin text-pi-accent" />
					<span className="truncate">
						{abortRequested ? "stopping" : streamingVerb.toLowerCase()}
					</span>
				</span>
			)}
			<span className="ml-auto flex min-w-0 items-center gap-2.5">
				<PlatformCompactAction />
				{branch && (
					<span className="flex min-w-0 items-center gap-1.5" title={`Git branch: ${branch}`}>
						<GitBranch className="h-3 w-3 shrink-0" />
						<span className="truncate normal-case tracking-normal">{branch}</span>
					</span>
				)}
			</span>
		</div>
	);
}
