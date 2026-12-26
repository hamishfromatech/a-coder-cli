import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { create } from "zustand";
import {
	Check,
	FileText,
	Loader2,
	MessageSquare,
	Plus,
	RefreshCw,
	Send,
	Trash2,
} from "lucide-react";
import { toast } from "@a-coder/plugin-ui";
import { reviewGitBranchDiff, reviewGitDiff, reviewGitStatus, reviewReadTextFile, reviewTurnFiles } from "./api.ts";
import { type ReviewComment, useReviewStore } from "./comments.ts";
import {
	lineAnchor,
	loadWorkingReviewFiles,
	parseBranchDiff,
	type DiffLine,
	type ReviewDiffStyle,
	type ReviewFile,
	type ReviewScope,
} from "./review.ts";

interface Props {
	projectPath: string | null;
}

const EMPTY_TURN_FILES: ReviewFile[] = [];

/** Review — the session's change set as a navigable surface.
 *  Turn scope reads the latest turn's edit/write results straight from the
 *  transcript; Working scope reads the uncommitted git change set. */
export function ReviewPanel({ projectPath }: Props) {
	const [scope, setScope] = useState<ReviewScope>("turn");
	const [style, setStyle] = useState<ReviewDiffStyle>("unified");
	const [filter, setFilter] = useState("");
	const [activePath, setActivePath] = useState<string | null>(null);
	const [turnFiles, setTurnFiles] = useState<ReviewFile[]>([]);
	const [workingFiles, setWorkingFiles] = useState<ReviewFile[]>([]);
	const [branchFiles, setBranchFiles] = useState<ReviewFile[]>([]);
	const [branchBase, setBranchBase] = useState<string | null>(null);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [showResolved, setShowResolved] = useState(false);
	const [refreshTick, setRefreshTick] = useState(0);

	const allComments = useReviewStore((s) => s.comments);

	useEffect(() => {
		void useReviewStore
			.getState()
			.load()
			.catch(() => undefined);
	}, []);

	useEffect(() => {
		if (!projectPath) return;
		let cancelled = false;
		setLoading(true);
		setError(null);
		const work =
			scope === "turn"
				? reviewTurnFiles(projectPath).then((files) => {
						if (!cancelled) setTurnFiles(files);
					})
				: scope === "working"
					? loadWorkingReviewFiles(projectPath, {
							status: reviewGitStatus,
							diff: reviewGitDiff,
							readTextFile: reviewReadTextFile,
						}).then((files) => {
								if (!cancelled) setWorkingFiles(files);
							},
						)
					: reviewGitBranchDiff(projectPath).then((result) => {
							if (cancelled) return;
							setBranchBase(result.base);
							setBranchFiles(parseBranchDiff(result.diff));
						});
		void work
			.catch((e) => {
				if (cancelled) return;
				if (scope === "turn") setTurnFiles([]);
				else if (scope === "working") setWorkingFiles([]);
				else setBranchFiles([]);
				setError(e instanceof Error ? e.message : String(e));
			})
			.finally(() => {
				if (!cancelled) setLoading(false);
			});
		return () => {
			cancelled = true;
		};
	}, [scope, projectPath, refreshTick]);

	// Agent writes should not leave the working-tree scope stale.
	useEffect(() => {
		let timer: number | null = null;
		const handler = (): void => {
			if (timer !== null) window.clearTimeout(timer);
			timer = window.setTimeout(() => {
				timer = null;
				setRefreshTick((tick) => tick + 1);
			}, 300);
		};
		window.addEventListener("a-coder:agent-files-changed", handler);
		return () => {
			window.removeEventListener("a-coder:agent-files-changed", handler);
			if (timer !== null) window.clearTimeout(timer);
		};
	}, []);

	const files =
		scope === "turn"
			? turnFiles.length > 0
				? turnFiles
				: EMPTY_TURN_FILES
			: scope === "working"
				? workingFiles
				: branchFiles;
	const visibleFiles = useMemo(() => {
		const needle = filter.trim().toLowerCase();
		if (!needle) return files;
		return files.filter((file) => file.path.toLowerCase().includes(needle));
	}, [files, filter]);

	const activeFile =
		visibleFiles.find((file) => file.path === activePath) ?? visibleFiles[0] ?? null;

	if (!projectPath) {
		return (
			<div className="flex flex-1 items-center justify-center p-6 text-center text-2xs text-pi-text-faint">
				Open a project to review changes.
			</div>
		);
	}

	const totalAdded = files.reduce((sum, file) => sum + file.added, 0);
	const totalRemoved = files.reduce((sum, file) => sum + file.removed, 0);

	return (
		<div className="flex h-full min-h-0 w-full min-w-0 flex-col bg-pi-bg/30">
			{/* Header: title, scope, filter, diff style */}
			<div className="flex shrink-0 flex-col gap-2.5 border-b border-pi-border bg-pi-surface px-3 py-3">
				<div className="flex items-center gap-2">
					<span className="font-serif text-lg font-semibold leading-tight tracking-tight text-pi-text">
						Review
					</span>
					<span className="ml-auto font-mono text-3xs text-pi-text-muted">
						{scope === "turn"
							? "last turn"
							: scope === "working"
								? "working tree"
								: `vs ${branchBase ?? "HEAD"}`}{" "}
						· {files.length} {files.length === 1 ? "file" : "files"}
					</span>
					{(
						<button
							type="button"
							onClick={() => setRefreshTick((tick) => tick + 1)}
							className="rounded p-1 text-pi-text-muted transition-hover hover:bg-pi-surface-raised hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none"
							aria-label="Refresh changes"
							title="Refresh changes"
						>
							<RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
						</button>
					)}
				</div>
				<div className="flex items-center gap-1.5">
					<SegGroup
						options={[
							{ id: "turn", label: "Turn", title: "Files changed in the last turn" },
							{ id: "working", label: "Working", title: "Uncommitted changes in the working tree" },
							{ id: "branch", label: "Branch", title: "Branch changes since its base" },
						]}
						value={scope}
						onChange={(value) => setScope(value as ReviewScope)}
					/>
					<label className="flex h-6 min-w-0 flex-1 items-center gap-1.5 rounded-pi-md border border-pi-border bg-pi-bg px-2 text-pi-text-faint focus-within:border-pi-border-strong">
						<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden>
							<circle cx="11" cy="11" r="7" />
							<path d="m20 20-3.5-3.5" />
						</svg>
						<input
							value={filter}
							onChange={(event) => setFilter(event.target.value)}
							placeholder="Filter files"
							className="min-w-0 flex-1 bg-transparent text-2xs text-pi-text placeholder:text-pi-text-faint focus:outline-none"
							aria-label="Filter files"
						/>
					</label>
					<SegGroup
						options={[
							{ id: "unified", label: "Unified", title: "Unified diff" },
							{ id: "split", label: "Split", title: "Side-by-side diff" },
						]}
						value={style}
						onChange={(value) => setStyle(value as ReviewDiffStyle)}
					/>
				</div>
			</div>

			{error && (
				<div className="mx-3 mt-2 rounded-md bg-pi-error-soft px-2.5 py-1.5 text-2xs text-pi-error">
					{error}
				</div>
			)}

			{visibleFiles.length === 0 ? (
				<div className="flex flex-1 flex-col items-center justify-center gap-1 p-6 text-center">
					{loading ? (
						<span className="flex items-center gap-1.5 text-2xs text-pi-text-muted">
							<Loader2 className="h-3 w-3 animate-spin" /> Loading changes…
						</span>
					) : filter.trim() && files.length > 0 ? (
						<span className="text-2xs text-pi-text-faint">No files match "{filter.trim()}".</span>
					) : (
						<span className="text-2xs text-pi-text-faint">
							{scope === "turn"
								? "No edits in the last turn yet. Ask the agent to change something."
								: scope === "working"
									? "Working tree clean."
									: "No branch changes against the base ref."}
						</span>
					)}
				</div>
			) : (
				<div className="flex min-h-0 flex-1">
					{/* Change tree */}
					<div className="flex w-[150px] shrink-0 flex-col gap-px overflow-y-auto border-r border-pi-border px-2 py-2.5">
						<div className="px-1.5 pb-2 font-sans text-2xs font-semibold uppercase tracking-[0.12em] text-pi-text-faint">
							Changes
						</div>
						{visibleFiles.map((file) => {
							const selected = activeFile?.path === file.path;
							return (
								<button
									key={file.path}
									type="button"
									onClick={() => setActivePath(file.path)}
									title={file.path}
									className={`flex items-center gap-1.5 rounded-pi-md px-2 py-1.5 text-left transition-hover focus-visible:shadow-focus focus-visible:outline-none ${
										selected
											? "bg-pi-surface-raised text-pi-text shadow-[inset_0_0_0_1px_var(--pi-border)]"
											: "text-pi-text-secondary hover:bg-pi-surface-raised"
									}`}
								>
									<FileText className="h-3 w-3 shrink-0 text-pi-text-faint" />
									<span className="min-w-0 flex-1 truncate font-mono text-2xs">
										{file.path.split(/[/\\]/).pop()}
									</span>
									<span className="flex shrink-0 items-center gap-0.5 font-mono text-4xs">
										{file.added > 0 && <span className="text-pi-success">+{file.added}</span>}
										{file.removed > 0 && <span className="text-pi-error">−{file.removed}</span>}
									</span>
								</button>
							);
						})}
						{(totalAdded > 0 || totalRemoved > 0) && (
							<div className="mt-2 flex items-center gap-1 px-1.5 font-mono text-4xs text-pi-text-faint">
								<span className="text-pi-success">+{totalAdded}</span>
								<span className="text-pi-error">−{totalRemoved}</span>
							</div>
						)}
					</div>

					{/* Diff pane */}
					{activeFile && (
						<div className="flex min-h-0 min-w-0 flex-1 flex-col">
							<div className="flex shrink-0 items-center gap-1.5 border-b border-pi-border px-2.5 py-1.5 font-mono text-3xs text-pi-text-secondary">
								<FileText className="h-3 w-3 shrink-0 text-pi-text-faint" />
								<span className="min-w-0 truncate" title={activeFile.path}>
									{activeFile.path}
								</span>
								<span className="ml-auto flex shrink-0 items-center gap-1 text-4xs">
									{activeFile.added > 0 && <span className="text-pi-success">+{activeFile.added}</span>}
									{activeFile.removed > 0 && <span className="text-pi-error">−{activeFile.removed}</span>}
								</span>
							</div>
							<div className="min-h-0 flex-1 overflow-auto">
								<DiffView
									key={`${activeFile.path}:${style}:${scope}`}
									file={activeFile}
									style={style}
									projectPath={projectPath}
									showResolved={showResolved}
								/>
							</div>
						</div>
					)}
				</div>
			)}

			<ReviewFooter
				projectPath={projectPath}
				file={activeFile}
				showResolved={showResolved}
				resolvedCount={
					activeFile
						? allComments.filter(
								(comment) =>
									comment.projectPath === projectPath &&
									comment.path === activeFile.path &&
									comment.resolved,
							).length
						: 0
				}
				onToggleResolved={() => setShowResolved((value) => !value)}
			/>
		</div>
	);
}

function ReviewFooter({
	projectPath,
	file,
	showResolved,
	resolvedCount,
	onToggleResolved,
}: {
	projectPath: string;
	file: ReviewFile | null;
	showResolved: boolean;
	resolvedCount: number;
	onToggleResolved: () => void;
}) {
	const comments = useReviewStore((s) => s.comments);
	const count = file
		? comments.filter((c) => c.projectPath === projectPath && c.path === file.path && !c.resolved).length
		: 0;
	return (
		<div className="flex h-8 shrink-0 items-center gap-1.5 border-t border-pi-border px-3 font-mono text-3xs text-pi-text-muted">
			<MessageSquare className="h-3 w-3 shrink-0" />
			<span>
				{count} {count === 1 ? "comment" : "comments"} · hover a line and press + to comment
			</span>
			{resolvedCount > 0 && (
				<button
					type="button"
					onClick={onToggleResolved}
					aria-pressed={showResolved}
					className={`ml-auto shrink-0 rounded-pi-sm px-1.5 py-0.5 transition-hover focus-visible:shadow-focus focus-visible:outline-none ${
						showResolved
							? "bg-pi-surface-raised text-pi-text shadow-[inset_0_0_0_1px_var(--pi-border)]"
							: "text-pi-text-muted hover:text-pi-text"
					}`}
				>
					{showResolved ? "Hide" : "Show"} {resolvedCount} resolved
				</button>
			)}
		</div>
	);
}

function SegGroup({
	options,
	value,
	onChange,
}: {
	options: Array<{ id: string; label: string; title: string }>;
	value: string;
	onChange: (id: string) => void;
}) {
	return (
		<div className="flex shrink-0 items-center gap-px rounded-pi-md border border-pi-border bg-pi-bg p-0.5">
			{options.map((option) => (
				<button
					key={option.id}
					type="button"
					title={option.title}
					aria-pressed={value === option.id}
					onClick={() => onChange(option.id)}
					className={`rounded-pi-sm px-2 py-1 text-2xs transition-hover focus-visible:shadow-focus focus-visible:outline-none ${
						value === option.id
							? "bg-pi-surface-raised text-pi-text shadow-[inset_0_0_0_1px_var(--pi-border)]"
							: "text-pi-text-muted hover:text-pi-text-secondary"
					}`}
				>
					{option.label}
				</button>
			))}
		</div>
	);
}

function DiffView({
	file,
	style,
	projectPath,
	showResolved,
}: {
	file: ReviewFile;
	style: ReviewDiffStyle;
	projectPath: string;
	showResolved: boolean;
}) {
	const comments = useReviewStore((s) => s.comments);
	const threadsByLine = useMemo(() => {
		const map = new Map<number, ReviewComment[]>();
		for (const comment of comments) {
			if (comment.projectPath !== projectPath || comment.path !== file.path) continue;
			if (comment.resolved && !showResolved) continue;
			const list = map.get(comment.line) ?? [];
			list.push(comment);
			map.set(comment.line, list);
		}
		return map;
	}, [comments, projectPath, file.path, showResolved]);

	return (
		<div className="font-mono text-2xs leading-[1.65]">
			{file.lines.map((line, index) => {
				const anchor = lineAnchor(line);
				const threads = anchor === undefined ? [] : (threadsByLine.get(anchor) ?? []);
				return (
					<Fragment key={`${index}-${line.kind}-${anchor ?? "x"}`}>
						{style === "unified" ? (
							<UnifiedRow line={line} index={index} projectPath={projectPath} filePath={file.path} />
						) : (
							<SplitRow line={line} projectPath={projectPath} filePath={file.path} />
						)}
						{threads.map((comment) => (
							<ThreadCard key={comment.id} comment={comment} />
						))}
					</Fragment>
				);
			})}
		</div>
	);
}

const ROW_TINT: Record<DiffLine["kind"], string> = {
	add: "bg-pi-success/10",
	del: "bg-pi-error/10",
	ctx: "",
	hunk: "bg-pi-accent-soft",
};

const CODE_TINT: Record<DiffLine["kind"], string> = {
	add: "text-pi-text",
	del: "text-pi-text-secondary",
	ctx: "text-pi-text-secondary",
	hunk: "text-pi-accent",
};

/** Shared inline "new comment" state lives in a tiny module-level store so a
 *  row's + button and the inline composer agree without prop drilling. */
interface CommentDraftState {
	anchor: string | null;
	draft: string;
	begin: (anchor: string) => void;
	setDraft: (value: string) => void;
	cancel: () => void;
}

const useCommentDraft = create<CommentDraftState>((set) => ({
	anchor: null,
	draft: "",
	begin: (anchor) => set({ anchor, draft: "" }),
	setDraft: (draft) => set({ draft }),
	cancel: () => set({ anchor: null, draft: "" }),
}));

function UnifiedRow({
	line,
	index,
	projectPath,
	filePath,
}: {
	line: DiffLine;
	index: number;
	projectPath: string;
	filePath: string;
}) {
	const anchor = lineAnchor(line);
	const draft = useCommentDraft();
	const addComment = useReviewStore((s) => s.addComment);
	if (line.kind === "hunk") {
		return (
			<div className={`px-2 py-0.5 text-3xs ${ROW_TINT.hunk} ${CODE_TINT.hunk}`}>{line.text}</div>
		);
	}
	const rowKey = `${anchor ?? "x"}-${index}`;
	const adding = anchor !== undefined && draft.anchor === rowKey;
	const submit = () => {
		const body = draft.draft.trim();
		if (!body || anchor === undefined) return;
		addComment({ projectPath, path: filePath, line: anchor, body });
		draft.cancel();
		toast.success("Comment added", `${filePath}:${anchor}`);
	};
	return (
		<>
			<div className={`group relative flex min-w-0 ${ROW_TINT[line.kind]}`}>
				<span className="w-8 shrink-0 select-none pr-1 text-right text-3xs text-pi-text-faint">
					{anchor ?? ""}
				</span>
				<span
					className={`w-3 shrink-0 select-none text-center ${
						line.kind === "add"
							? "text-pi-success"
							: line.kind === "del"
								? "text-pi-error"
								: "text-pi-text-faint"
					}`}
				>
					{line.kind === "add" ? "+" : line.kind === "del" ? "−" : " "}
				</span>
				<span className={`min-w-0 flex-1 whitespace-pre pr-2 ${CODE_TINT[line.kind]}`}>
					{line.text || " "}
				</span>
				{anchor !== undefined && (
					<button
						type="button"
						onMouseDown={(event) => event.preventDefault()}
						onClick={() => draft.begin(rowKey)}
						title="Comment on this line"
						aria-label={`Comment on line ${anchor}`}
						className="absolute left-0 top-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-pi-xs bg-pi-accent text-pi-accent-foreground opacity-0 transition-hover focus-visible:opacity-100 group-hover:opacity-100"
					>
						<Plus className="h-2.5 w-2.5" />
					</button>
				)}
			</div>
			{adding && (
				<InlineComment
					path={filePath}
					line={anchor as number}
					onSubmit={submit}
					onCancel={draft.cancel}
				/>
			)}
		</>
	);
}

function SplitRow({
	line,
	projectPath,
	filePath,
}: {
	line: DiffLine;
	projectPath: string;
	filePath: string;
}) {
	const anchor = lineAnchor(line);
	const draft = useCommentDraft();
	const addComment = useReviewStore((s) => s.addComment);
	if (line.kind === "hunk") {
		return (
			<div className={`px-2 py-0.5 text-3xs ${ROW_TINT.hunk} ${CODE_TINT.hunk}`}>{line.text}</div>
		);
	}
	const rowKey = `${anchor ?? "x"}-${line.kind}`;
	const adding = anchor !== undefined && draft.anchor === rowKey;
	const left = line.kind === "add" ? null : line;
	const right = line.kind === "del" ? null : line;
	const submit = () => {
		const body = draft.draft.trim();
		if (!body || anchor === undefined) return;
		addComment({ projectPath, path: filePath, line: anchor, body });
		draft.cancel();
		toast.success("Comment added", `${filePath}:${anchor}`);
	};
	return (
		<>
			<div className="group relative grid grid-cols-2">
				<SplitCell line={left} side="old" />
				<SplitCell line={right} side="new" />
				{anchor !== undefined && (
					<button
						type="button"
						onMouseDown={(event) => event.preventDefault()}
						onClick={() => draft.begin(rowKey)}
						title="Comment on this line"
						aria-label={`Comment on line ${anchor}`}
						className="absolute left-0 top-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-pi-xs bg-pi-accent text-pi-accent-foreground opacity-0 transition-hover focus-visible:opacity-100 group-hover:opacity-100"
					>
						<Plus className="h-2.5 w-2.5" />
					</button>
				)}
			</div>
			{adding && (
				<InlineComment
					path={filePath}
					line={anchor as number}
					onSubmit={submit}
					onCancel={draft.cancel}
				/>
			)}
		</>
	);
}

function SplitCell({ line, side }: { line: DiffLine | null; side: "old" | "new" }) {
	if (!line) {
		return <div className="min-h-4 border-l border-pi-border/40 bg-pi-bg/40" />;
	}
	const tint =
		line.kind === "add" ? ROW_TINT.add : line.kind === "del" ? ROW_TINT.del : "";
	const number = side === "old" ? line.oldNo : line.newNo;
	return (
		<div className={`flex min-w-0 border-l border-pi-border/40 ${tint}`}>
			<span className="w-7 shrink-0 select-none pr-1 text-right text-3xs text-pi-text-faint">
				{number ?? ""}
			</span>
			<span
				className={`w-2.5 shrink-0 select-none ${
					line.kind === "add" && side === "new"
						? "text-pi-success"
						: line.kind === "del" && side === "old"
							? "text-pi-error"
							: "text-pi-text-faint"
				}`}
			>
				{line.kind === "add" && side === "new" ? "+" : line.kind === "del" && side === "old" ? "−" : " "}
			</span>
			<span className={`min-w-0 flex-1 overflow-hidden whitespace-pre pr-1 ${CODE_TINT[line.kind]}`}>
				{line.text || " "}
			</span>
		</div>
	);
}

function InlineComment({
	path,
	line,
	onSubmit,
	onCancel,
}: {
	path: string;
	line: number;
	onSubmit: () => void;
	onCancel: () => void;
}) {
	const draft = useCommentDraft((s) => s.draft);
	const setDraft = useCommentDraft((s) => s.setDraft);
	const ref = useRef<HTMLTextAreaElement>(null);
	useEffect(() => {
		ref.current?.focus();
	}, []);
	return (
		<div className="mx-2 my-1.5 rounded-pi-lg border border-pi-border bg-pi-surface-overlay p-2 shadow-overlay">
			<div className="mb-1 font-mono text-3xs text-pi-text-muted">
				{path}:<span className="text-pi-accent">{line}</span>
			</div>
			<textarea
				ref={ref}
				value={draft}
				onChange={(event) => setDraft(event.target.value)}
				onKeyDown={(event) => {
					if (event.key === "Enter" && !event.shiftKey) {
						event.preventDefault();
						onSubmit();
					} else if (event.key === "Escape") {
						event.preventDefault();
						onCancel();
					}
				}}
				rows={2}
				placeholder="Leave a comment…"
				className="w-full resize-none rounded-pi-md border border-pi-border bg-pi-bg px-2 py-1 text-2xs text-pi-text placeholder:text-pi-text-faint focus:border-pi-border-strong focus:outline-none"
			/>
			<div className="mt-1.5 flex items-center gap-1.5">
				<button
					type="button"
					onClick={onSubmit}
					disabled={!draft.trim()}
					className="flex h-6 items-center gap-1 rounded-pi-md bg-pi-accent px-2 text-2xs font-medium text-pi-accent-foreground transition-hover hover:bg-pi-accent-hover disabled:opacity-40"
				>
					<MessageSquare className="h-2.5 w-2.5" /> Comment
				</button>
				<button
					type="button"
					onClick={onCancel}
					className="h-6 rounded-pi-md px-2 text-2xs text-pi-text-muted transition-hover hover:bg-pi-surface-raised hover:text-pi-text"
				>
					Cancel
				</button>
				<span className="ml-auto font-mono text-4xs text-pi-text-faint">↵ add · esc cancel</span>
			</div>
		</div>
	);
}

function ThreadCard({ comment }: { comment: ReviewComment }) {
	const setResolved = useReviewStore((s) => s.setResolved);
	const updateComment = useReviewStore((s) => s.updateComment);
	const removeComment = useReviewStore((s) => s.removeComment);
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState(comment.body);

	useEffect(() => {
		setDraft(comment.body);
	}, [comment.body]);

	const attach = useCallback(() => {
		window.dispatchEvent(
			new CustomEvent("a-coder:attach-review-comment", {
				detail: { path: comment.path, line: comment.line, body: comment.body },
			}),
		);
		toast.success("Added to composer", `${comment.path}:${comment.line}`);
	}, [comment.path, comment.line, comment.body]);

	const saveEdit = () => {
		const body = draft.trim();
		if (!body) return;
		updateComment(comment.id, body);
		setEditing(false);
	};

	return (
		<div
			className={`mx-2.5 my-1.5 rounded-pi-lg border border-pi-border px-2.5 py-2 font-sans ${
				comment.resolved ? "bg-pi-surface/60 opacity-75" : "bg-pi-accent-soft"
			}`}
		>
			<div className="flex items-center gap-1.5 font-mono text-3xs text-pi-text-muted">
				<span className="text-pi-text-secondary">You</span>
				<span>· line {comment.line} · {comment.resolved ? "resolved" : "open"}</span>
			</div>
			{editing ? (
				<>
					<textarea
						autoFocus
						value={draft}
						onChange={(event) => setDraft(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Enter" && !event.shiftKey) {
								event.preventDefault();
								saveEdit();
							} else if (event.key === "Escape") {
								event.preventDefault();
								setDraft(comment.body);
								setEditing(false);
							}
						}}
						rows={2}
						className="mt-1 w-full resize-none rounded-pi-md border border-pi-border bg-pi-bg px-2 py-1 text-2xs text-pi-text focus:border-pi-border-strong focus:outline-none"
						aria-label={`Edit comment on line ${comment.line}`}
					/>
					<div className="mt-1.5 flex items-center gap-1.5">
						<button
							type="button"
							onClick={saveEdit}
							disabled={!draft.trim()}
							className="flex h-6 items-center gap-1 rounded-pi-md bg-pi-accent px-2 text-2xs font-medium text-pi-accent-foreground transition-hover hover:bg-pi-accent-hover disabled:opacity-40"
						>
							Save
						</button>
						<button
							type="button"
							onClick={() => {
								setDraft(comment.body);
								setEditing(false);
							}}
							className="h-6 rounded-pi-md px-2 text-2xs text-pi-text-muted transition-hover hover:bg-pi-surface-raised hover:text-pi-text"
						>
							Cancel
						</button>
						<span className="ml-auto font-mono text-4xs text-pi-text-faint">↵ save · esc cancel</span>
					</div>
				</>
			) : (
				<div className="mt-1 whitespace-pre-wrap text-2xs leading-relaxed text-pi-text">
					{comment.body}
				</div>
			)}
			{!editing && (
				<div className="mt-1.5 flex items-center gap-2.5 font-mono text-3xs text-pi-text-muted">
					{!comment.resolved && (
						<>
							<button
								type="button"
								onClick={attach}
								className="flex items-center gap-1 text-pi-accent transition-hover hover:text-pi-accent-hover focus-visible:outline-none"
							>
								<Send className="h-2.5 w-2.5" /> Attach to composer
							</button>
							<button
								type="button"
								onClick={() => setResolved(comment.id, true)}
								className="flex items-center gap-1 transition-hover hover:text-pi-success focus-visible:outline-none"
							>
								<Check className="h-2.5 w-2.5" /> Resolve
							</button>
						</>
					)}
					{comment.resolved && (
						<button
							type="button"
							onClick={() => setResolved(comment.id, false)}
							className="flex items-center gap-1 transition-hover hover:text-pi-accent focus-visible:outline-none"
						>
							<RefreshCw className="h-2.5 w-2.5" /> Reopen
						</button>
					)}
					<button
						type="button"
						onClick={() => setEditing(true)}
						className="transition-hover hover:text-pi-text focus-visible:outline-none"
					>
						Edit
					</button>
					<button
						type="button"
						onClick={() => removeComment(comment.id)}
						className="ml-auto flex items-center gap-1 transition-hover hover:text-pi-error focus-visible:outline-none"
						aria-label="Delete comment"
						title="Delete comment"
					>
						<Trash2 className="h-2.5 w-2.5" />
					</button>
				</div>
			)}
		</div>
	);
}
