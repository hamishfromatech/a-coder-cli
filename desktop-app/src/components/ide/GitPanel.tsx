/**
 * Source-control rail panel: branch + changed files (staged / unstaged /
 * untracked) from the Tauri gitStatus command, with per-file stage/unstage/
 * discard (hover buttons, discard is a two-step confirm). Click opens the
 * file in the editor.
 */

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { CheckCheck, FileText, GitBranch, Loader2, Minus, Plus, RotateCcw, Sparkles } from "lucide-react";

import {
	generateCommitMessage,
	gitCommit,
	gitDiscard,
	gitStage,
	gitStagedDiff,
	gitStatus,
	gitUnstage,
	type GitFileChange,
	type GitStatus,
} from "../../lib/rpc.ts";
import { openWorkspaceFile } from "../../lib/ide.ts";
import { Tip } from "../ui/Tip";
import { GitDiffDialog } from "./GitDiffDialog";
import { cn } from "../../lib/cn.ts";

const STATUS_BADGE: Record<GitFileChange["status"], { letter: string; color: string }> = {
	modified: { letter: "M", color: "text-pi-warning" },
	added: { letter: "A", color: "text-pi-success" },
	deleted: { letter: "D", color: "text-pi-error" },
	renamed: { letter: "R", color: "text-pi-accent" },
	untracked: { letter: "U", color: "text-pi-text-muted" },
};

interface GitPanelProps {
	root: string;
}

export function GitPanel({ root }: GitPanelProps): ReactNode {
	const [status, setStatus] = useState<GitStatus | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [confirmDiscard, setConfirmDiscard] = useState<string | null>(null);
	/** Draft commit text; empty means a generated message lands here directly. */
	const [commitMessage, setCommitMessage] = useState("");
	/** A generated message held back because the box already has a draft of its own. */
	const [suggestedMessage, setSuggestedMessage] = useState<string | null>(null);
	const [generating, setGenerating] = useState(false);
	const [committing, setCommitting] = useState(false);
	const [diff, setDiff] = useState<{ change: GitFileChange; staged: boolean } | null>(null);

	const refresh = useCallback(async () => {
		try {
			const next = await gitStatus(root);
			setStatus(next);
			setError(null);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		}
	}, [root]);

	useEffect(() => {
		setStatus(null);
		setError(null);
		setConfirmDiscard(null);
		void refresh();
	}, [refresh]);

	// Agent edits change the working tree; refresh like the explorer does.
	useEffect(() => {
		const handler = () => void refresh();
		window.addEventListener("a-coder:agent-files-changed", handler);
		return () => window.removeEventListener("a-coder:agent-files-changed", handler);
	}, [refresh]);

	async function act(
		kind: "stage" | "unstage" | "discard",
		paths: string | string[],
	): Promise<void> {
		const list = Array.isArray(paths) ? paths : [paths];
		if (list.length === 0) return;
		try {
			if (kind === "stage") await gitStage(root, list);
			else if (kind === "unstage") await gitUnstage(root, list);
			else await gitDiscard(root, list[0]);
			setConfirmDiscard(null);
			// Refresh after the change landed. `refresh()` clears `error`, so refreshing
			// unconditionally wiped the failure message a moment after it was set.
			await refresh();
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		}
	}

	/**
	 * Generate a message from the staged diff and commit it.
	 *
	 * Both are one-shot engine calls: no agent turn, no session state, nothing here can touch
	 * the repository except `git commit` itself, which never stages anything.
	 */
	async function generateMessage(): Promise<void> {
		if (generating) return;
		setGenerating(true);
		setError(null);
		try {
			const staged = await gitStagedDiff(root);
			if (!staged.diff.trim()) {
				setError("Stage some changes first, then generate a message.");
				return;
			}
			const { message } = await generateCommitMessage(staged.stat, staged.diff);

			// Replacing what someone typed with no undo is a bad trade for one click. An empty box
			// takes the suggestion; a draft gets an accept button instead. A truncated diff also
			// says so rather than describing a single file with full confidence.
			if (commitMessage.trim()) setSuggestedMessage(message);
			else setCommitMessage(message);
			setError(staged.truncated ? "Based on the first part of a large staged diff." : null);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setGenerating(false);
		}
	}

	async function commit(): Promise<void> {
		// Latched before the first await, so a second key or click cannot start a second commit.
		if (committing || !commitMessage.trim()) return;
		setCommitting(true);
		setError(null);
		try {
			await gitCommit(root, commitMessage);
			setCommitMessage("");
			setSuggestedMessage(null);
			await refresh(); // inside the try: a failed refresh would otherwise look like a failure
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setCommitting(false);
		}
	}

	const groups = status
		? ([
				["Staged", status.staged, "staged"],
				["Changes", status.unstaged, "unstaged"],
				["Untracked", status.untracked, "untracked"],
			] as Array<[string, GitFileChange[], "staged" | "unstaged" | "untracked"]>).filter(([, files]) => files.length > 0)
		: [];

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className="flex h-8 shrink-0 items-center gap-2 border-b border-pi-border px-3">
				<span className="text-2xs font-semibold uppercase tracking-widest text-pi-text-muted">
					Source control
				</span>
				{status?.branch && (
					<span className="ml-auto flex items-center gap-1 font-mono text-2xs text-pi-text-secondary">
						<GitBranch className="size-3" />
						{status.branch.name}
						{status.branch.ahead > 0 && <span className="text-pi-text-muted">↑{status.branch.ahead}</span>}
						{status.branch.behind > 0 && <span className="text-pi-text-muted">↓{status.branch.behind}</span>}
					</span>
				)}
				{status && status.unstaged.length + status.untracked.length > 0 && (
					<Tip content="Stage all changes" placement="toolbar">
						<button
							type="button"
							onClick={() =>
								void act("stage", [...status.unstaged, ...status.untracked].map((change) => change.path))
							}
							className="flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-pi-text-faint transition-smooth hover:bg-pi-surface-raised hover:text-pi-text"
							aria-label="Stage all changes"
						>
							<CheckCheck className="size-3" />
						</button>
					</Tip>
				)}
				{status && status.staged.length > 0 && (
					<Tip content="Unstage all changes" placement="toolbar">
						<button
							type="button"
							onClick={() => void act("unstage", status.staged.map((change) => change.path))}
							className="flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-pi-text-faint transition-smooth hover:bg-pi-surface-raised hover:text-pi-text"
							aria-label="Unstage all changes"
						>
							<Minus className="size-3" />
						</button>
					</Tip>
				)}
			</div>
			<div className="min-h-0 flex-1 overflow-auto py-1.5 pr-1" onClick={() => setConfirmDiscard(null)}>
				{error && <div className="px-3 py-2 text-xs text-pi-error">{error}</div>}
				{status && groups.length === 0 && (
					<div className="px-3 py-2 text-xs text-pi-text-faint">No changes</div>
				)}
				{groups.map(([label, files, group]) => (
					<div key={label} className="mb-2">
						<div className="px-3 py-1 text-2xs font-semibold text-pi-text-faint">
							{label} <span className="text-pi-text-muted">{files.length}</span>
						</div>
						{files.map((change) => {
							const badge = STATUS_BADGE[change.status];
							const discarding = confirmDiscard === change.path;
							return (
								<div
									key={`${change.path}:${change.staged ? "s" : "u"}`}
									className="group flex w-full items-center gap-1 rounded pr-1 pl-3 text-xs text-pi-text-secondary transition-smooth hover:bg-pi-surface-raised hover:text-pi-text"
								>
									<button
										onClick={() => setDiff({ change, staged: group === "staged" })}
										title="View diff"
										className="flex min-w-0 flex-1 cursor-pointer items-baseline gap-2 py-1 text-left"
									>
										<span className="truncate">{fileBase(change.path)}</span>
										<span className="ml-auto shrink-0 font-mono text-2xs">{dirBase(change.path)}</span>
										<span className={cn("w-3 shrink-0 text-center font-mono font-semibold", badge.color)}>
											{badge.letter}
										</span>
									</button>
									<span className="flex shrink-0 items-center gap-px opacity-0 transition-smooth group-hover:opacity-100">
										<ActionButton
											tooltip="Open file"
											onClick={() => void openWorkspaceFile(root, change.path)}
										>
											<FileText className="size-3" />
										</ActionButton>
										{(group === "unstaged" || group === "untracked") && (
											<ActionButton
												tooltip="Stage (+)"
												onClick={() => void act("stage", change.path)}
											>
												<Plus className="size-3" />
											</ActionButton>
										)}
										{group === "staged" && (
											<ActionButton
												tooltip="Unstage (−)"
												onClick={() => void act("unstage", change.path)}
											>
												<Minus className="size-3" />
											</ActionButton>
										)}
										{group === "unstaged" &&
											(discarding ? (
												<ActionButton
													tooltip="Confirm discard"
													danger
													onClick={() => void act("discard", change.path)}
												>
													<span className="text-2xs font-semibold">✓</span>
												</ActionButton>
											) : (
												<ActionButton
													tooltip="Discard changes"
													danger
													onClick={(e) => {
														e.stopPropagation();
														setConfirmDiscard(change.path);
													}}
												>
													<RotateCcw className="size-3" />
												</ActionButton>
											))}
									</span>
								</div>
							);
						})}
					</div>
				))}
			</div>

		{/* Shown only with something staged: there is nothing to commit otherwise. */}
		{status && status.staged.length > 0 && (
			<div className="shrink-0 border-t border-pi-border px-2.5 py-2">
				<div className="relative">
					<textarea
						value={commitMessage}
						onChange={(event) => setCommitMessage(event.target.value)}
						onKeyDown={(event) => {
							// Bail when a higher layer already handled this key: the approval card listens on
							// `window` in the capture phase and is always mounted, so its Cmd+Enter runs before
							// React's. Without this check one keystroke could both approve a pending tool call
							// and create a commit. `escape-layers.ts` states that contract.
							if (event.defaultPrevented) return;
							if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
								event.preventDefault();
								void commit();
							}
						}}
						rows={2}
						placeholder={`Commit message for ${status.staged.length} staged file${status.staged.length === 1 ? "" : "s"}`}
						aria-label="Commit message"
						className="w-full resize-none rounded-pi-sm border border-pi-border bg-pi-bg/60 px-2 py-1.5 pr-8 text-xs leading-relaxed text-pi-text placeholder:text-pi-text-faint focus:border-pi-accent focus:outline-none"
					/>
					<Tip content="Generate from the staged diff" placement="toolbar">
						<button
							type="button"
							onClick={() => void generateMessage()}
							disabled={generating}
							aria-label="Generate commit message"
							className="absolute right-1 top-1 flex h-5 w-5 cursor-pointer items-center justify-center rounded text-pi-text-faint transition-smooth hover:bg-pi-surface-raised hover:text-pi-accent disabled:opacity-50"
						>
							{generating ? <Loader2 className="size-3 animate-spin" /> : <Sparkles className="size-3" />}
						</button>
					</Tip>
				</div>
				{suggestedMessage !== null && commitMessage.trim() && (
					<button
						type="button"
						onClick={() => {
							setCommitMessage(suggestedMessage);
							setSuggestedMessage(null);
						}}
						className="mt-1 w-full cursor-pointer rounded-pi-sm border border-pi-accent/30 bg-pi-accent-soft px-2 py-1 text-2xs text-pi-accent transition-smooth hover:bg-pi-accent/15"
					>
						Use the generated message instead
					</button>
				)}
				<button
					type="button"
					onClick={() => void commit()}
					disabled={committing || !commitMessage.trim()}
					className="mt-1.5 flex w-full cursor-pointer items-center justify-center gap-1 rounded-pi-sm border border-pi-accent/30 bg-pi-accent px-2 py-1 text-xs font-medium text-pi-accent-foreground transition-smooth hover:bg-pi-accent/90 disabled:cursor-not-allowed disabled:opacity-60"
				>
					{committing ? <Loader2 className="size-3 animate-spin" /> : null}
					Commit {status.staged.length} file{status.staged.length === 1 ? "" : "s"}
				</button>
			</div>
		)}
		
			{diff && (
				<GitDiffDialog
					root={root}
					change={diff.change}
					staged={diff.staged}
					onClose={() => setDiff(null)}
					onChanged={() => void refresh()}
				/>
			)}
		</div>
	);
}

function ActionButton({
	tooltip,
	onClick,
	danger,
	children,
}: {
	tooltip: string;
	onClick: (event: React.MouseEvent) => void;
	danger?: boolean;
	children: ReactNode;
}): ReactNode {
	void tooltip;
	return (
		<button
			onClick={onClick}
			title={tooltip}
			aria-label={tooltip}
			className={cn(
				"flex h-5 w-5 cursor-pointer items-center justify-center rounded transition-smooth",
				danger ? "hover:bg-pi-error/10 hover:text-pi-error" : "hover:bg-pi-border/40 hover:text-pi-text",
			)}
		>
			{children}
		</button>
	);
}

function fileBase(path: string): string {
	return path.split(/[/\\]/).at(-1) ?? path;
}

function dirBase(path: string): string {
	const parts = path.split(/[/\\]/);
	return parts.length > 1 ? (parts.at(-2) ?? "") : "";
}