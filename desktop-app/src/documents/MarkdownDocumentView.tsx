import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { defaultDocumentClient, sendDocumentComment, type DocumentClient } from "./client.ts";
import type {
	PlatformDocumentComment,
	PlatformDocumentDetail,
	PlatformPresencePerson,
} from "../lib/platform-server.ts";

export type MarkdownDocumentViewProps = {
	readonly documentId: string;
	readonly client?: DocumentClient;
	readonly onSendComment?: (
		document: { readonly id: string; readonly name: string },
		comment: PlatformDocumentComment,
	) => Promise<void> | void;
	readonly className?: string;
};

function cursorOf(text: string, offset: number): { line: number; column: number } {
	const before = text.slice(0, Math.max(0, Math.min(offset, text.length)));
	const lines = before.split("\n");
	return { line: lines.length, column: (lines[lines.length - 1] ?? "").length + 1 };
}

function presenceLabel(cursor: unknown): string {
	if (cursor !== null && typeof cursor === "object") {
		const record = cursor as { readonly line?: unknown; readonly column?: unknown };
		if (typeof record.line === "number" && typeof record.column === "number") {
			return `L${record.line}:${record.column}`;
		}
	}
	return "";
}

/** Collaborative markdown editor with comments, presence cursors and sending a comment to the session agent. */
export function MarkdownDocumentView({
	documentId,
	client = defaultDocumentClient,
	onSendComment,
	className,
}: MarkdownDocumentViewProps) {
	const [detail, setDetail] = useState<PlatformDocumentDetail | null>(null);
	const [text, setText] = useState("");
	const [revision, setRevision] = useState(0);
	const [dirty, setDirty] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	const [commentBody, setCommentBody] = useState("");
	const [commentAnchor, setCommentAnchor] = useState("");
	const [selectedComment, setSelectedComment] = useState<string | null>(null);
	const [people, setPeople] = useState<readonly PlatformPresencePerson[]>([]);
	const [sendingCommentId, setSendingCommentId] = useState<string | null>(null);
	const textareaRef = useRef<HTMLTextAreaElement | null>(null);
	const clientId = useMemo(() => `doc-${Math.random().toString(36).slice(2, 10)}`, []);
	const dirtyRef = useRef(false);
	const revisionRef = useRef(0);
	const cursorRef = useRef<{ cursor: { line: number; column: number; offset: number }; selection: [number, number] | null }>({
		cursor: { line: 1, column: 1, offset: 0 },
		selection: null,
	});
	dirtyRef.current = dirty;
	revisionRef.current = revision;

	const applyLoaded = useCallback((loaded: PlatformDocumentDetail) => {
		setDetail(loaded);
		setText(loaded.text);
		setRevision(loaded.revision);
		setDirty(false);
		dirtyRef.current = false;
		revisionRef.current = loaded.revision;
	}, []);

	const load = useCallback(async () => {
		setError(null);
		try {
			applyLoaded(await client.get(documentId));
		} catch (loadError) {
			setError(loadError instanceof Error ? loadError.message : String(loadError));
		}
	}, [applyLoaded, client, documentId]);

	useEffect(() => {
		setDetail(null);
		setText("");
		setRevision(0);
		setDirty(false);
		setSelectedComment(null);
		void load();
	}, [load]);

	// Follow remote revisions while the local editor has no unsaved text.
	useEffect(() => {
		const timer = setInterval(() => {
			if (dirtyRef.current) return;
			void client
				.get(documentId)
				.then((latest) => {
					if (!dirtyRef.current && latest.revision !== revisionRef.current) applyLoaded(latest);
				})
				.catch(() => undefined);
		}, 1500);
		return () => clearInterval(timer);
	}, [applyLoaded, client, documentId]);

	// Presence: heartbeat this viewer's cursor and follow other open viewers.
	useEffect(() => {
		let alive = true;
		const touch = () => {
			void client
				.touchPresence(documentId, {
					client: clientId,
					name: "You",
					cursor: cursorRef.current.cursor,
					...(cursorRef.current.selection === null ? {} : { selection: cursorRef.current.selection }),
				})
				.then((presence) => {
					if (alive) setPeople(presence.people);
				})
				.catch(() => undefined);
		};
		touch();
		const heartbeat = setInterval(touch, 4000);
		const follow = setInterval(() => {
			void client
				.presence(documentId)
				.then((presence) => {
					if (alive) setPeople(presence.people);
				})
				.catch(() => undefined);
		}, 1000);
		return () => {
			alive = false;
			clearInterval(heartbeat);
			clearInterval(follow);
			void client.leavePresence(documentId, clientId).catch(() => undefined);
		};
	}, [client, clientId, documentId]);

	const save = async () => {
		if (detail === null) return;
		setSaving(true);
		setError(null);
		try {
			const saved = await client.update(documentId, { text, baseRevision: revision });
			applyLoaded({ ...detail, document: saved.document, revision: saved.revision, text: saved.text });
		} catch (saveError) {
			const message = saveError instanceof Error ? saveError.message : String(saveError);
			if (message.includes("conflict")) {
				setError("The document changed elsewhere; reloaded the latest version.");
				await load();
			} else setError(message);
		} finally {
			setSaving(false);
		}
	};

	const addComment = async () => {
		const body = commentBody.trim();
		if (body === "" || detail === null) return;
		setError(null);
		try {
			const created = await client.addComment(documentId, {
				body,
				anchor: commentAnchor.trim(),
				author: "You",
			});
			setDetail({ ...detail, comments: [...detail.comments, created.comment] });
			setCommentBody("");
			setCommentAnchor("");
		} catch (commentError) {
			setError(commentError instanceof Error ? commentError.message : String(commentError));
		}
	};

	const toggleCommentResolved = async (comment: PlatformDocumentComment) => {
		if (detail === null) return;
		try {
			await client.updateComment(documentId, comment.id, { resolved: !comment.resolved });
			setDetail({
				...detail,
				comments: detail.comments.map((item) =>
					item.id === comment.id ? { ...item, resolved: !item.resolved } : item,
				),
			});
		} catch (commentError) {
			setError(commentError instanceof Error ? commentError.message : String(commentError));
		}
	};

	const removeComment = async (comment: PlatformDocumentComment) => {
		if (detail === null) return;
		try {
			await client.deleteComment(documentId, comment.id);
			setDetail({ ...detail, comments: detail.comments.filter((item) => item.id !== comment.id) });
		} catch (commentError) {
			setError(commentError instanceof Error ? commentError.message : String(commentError));
		}
	};

	const sendComment = async (comment: PlatformDocumentComment) => {
		if (detail === null) return;
		setSendingCommentId(comment.id);
		setError(null);
		try {
			if (onSendComment !== undefined) await onSendComment(detail.document, comment);
			else await sendDocumentComment(detail.document, comment);
		} catch (sendError) {
			setError(sendError instanceof Error ? sendError.message : String(sendError));
		} finally {
			setSendingCommentId(null);
		}
	};

	const updateCursor = () => {
		const textarea = textareaRef.current;
		if (textarea === null) return;
		const offset = textarea.selectionStart ?? 0;
		const end = textarea.selectionEnd ?? offset;
		const selection = end > offset ? text.slice(offset, end).slice(0, 500) : null;
		cursorRef.current = {
			cursor: { ...cursorOf(text, offset), offset },
			selection: end > offset ? [offset, end] : null,
		};
		if (selection !== null) setCommentAnchor(selection);
	};

	if (detail === null) {
		return (
			<div className={className} data-document-id={documentId}>
				<div className="p-3 text-xs text-pi-text-muted">{error ?? "Loading document…"}</div>
			</div>
		);
	}

	return (
		<div className={`flex min-h-0 flex-1 flex-col overflow-hidden ${className ?? ""}`} data-document-id={documentId}>
			<div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-pi-border px-3 py-1.5">
				<span className="min-w-0 flex-1 truncate text-xs font-medium text-pi-text">{detail.document.name}</span>
				<span className="font-mono text-3xs text-pi-text-faint" data-document-revision>
					r{revision}
				</span>
				{dirty && <span className="text-3xs text-pi-warning">unsaved</span>}
				<button
					type="button"
					onClick={() => void save()}
					disabled={saving || !dirty}
					className="rounded border border-pi-border px-1.5 py-0.5 text-3xs text-pi-text-muted hover:text-pi-text disabled:opacity-50"
				>
					{saving ? "Saving…" : "Save"}
				</button>
			</div>
			{people.length > 0 && (
				<div className="flex shrink-0 flex-wrap gap-1 border-b border-pi-border px-3 py-1" data-document-presence>
					{people.map((person) => (
						<span
							key={person.client}
							className={`rounded px-1 py-0.5 font-mono text-3xs ${
								person.client === clientId
									? "bg-pi-accent-soft text-pi-accent"
									: "bg-pi-surface-raised text-pi-text-muted"
							}`}
						>
							{person.name || person.client}
							{person.client === clientId ? " (you)" : ""}
							{presenceLabel(person.cursor) === "" ? "" : ` · ${presenceLabel(person.cursor)}`}
						</span>
					))}
				</div>
			)}
			{error !== null && (
				<div className="shrink-0 border-b border-pi-border px-3 py-1.5 text-2xs text-pi-error">{error}</div>
			)}
			<div className="flex min-h-0 flex-1">
				<textarea
					ref={textareaRef}
					aria-label="Markdown document"
					value={text}
					onChange={(event) => {
						setText(event.target.value);
						setDirty(true);
					}}
					onSelect={updateCursor}
					onKeyUp={updateCursor}
					onClick={updateCursor}
					className="min-h-0 flex-1 resize-none bg-transparent p-3 font-mono text-xs leading-relaxed text-pi-text focus:outline-none"
				/>
				<div className="flex w-56 shrink-0 flex-col border-l border-pi-border" data-document-comments>
					<div className="shrink-0 border-b border-pi-border px-2 py-1.5 text-3xs font-medium uppercase tracking-wide text-pi-text-faint">
						Comments ({detail.comments.length})
					</div>
					<div className="min-h-0 flex-1 overflow-y-auto p-2">
						{detail.comments.length === 0 ? (
							<div className="text-2xs text-pi-text-faint">Select text and add a comment.</div>
						) : (
							<div className="space-y-2">
								{detail.comments.map((comment) => (
									<div
										key={comment.id}
										data-comment-id={comment.id}
										className={`rounded border p-2 ${
											selectedComment === comment.id
												? "border-pi-accent"
												: "border-pi-border"
										} ${comment.resolved ? "opacity-60" : ""}`}
										onClick={() => setSelectedComment(comment.id)}
									>
										<div className="mb-1 flex items-center gap-1 text-3xs text-pi-text-faint">
											<span className="font-medium text-pi-text-muted">{comment.author}</span>
											{comment.resolved && <span>· resolved</span>}
										</div>
										{comment.anchor !== "" && (
											<div className="mb-1 truncate rounded bg-pi-surface-raised px-1 py-0.5 font-mono text-3xs text-pi-text-faint">
												{comment.anchor}
											</div>
										)}
										<div className="whitespace-pre-wrap text-2xs text-pi-text">{comment.body}</div>
										<div className="mt-1.5 flex flex-wrap gap-1">
											<button
												type="button"
												onClick={() => void sendComment(comment)}
												disabled={sendingCommentId === comment.id}
												className="rounded border border-pi-border px-1 py-0.5 text-3xs text-pi-accent hover:border-pi-accent disabled:opacity-50"
											>
												{sendingCommentId === comment.id ? "Sending…" : "Send to agent"}
											</button>
											<button
												type="button"
												onClick={() => void toggleCommentResolved(comment)}
												className="rounded border border-pi-border px-1 py-0.5 text-3xs text-pi-text-muted hover:text-pi-text"
											>
												{comment.resolved ? "Reopen" : "Resolve"}
											</button>
											<button
												type="button"
												onClick={() => void removeComment(comment)}
												className="rounded border border-pi-border px-1 py-0.5 text-3xs text-pi-text-faint hover:text-pi-error"
											>
												Delete
											</button>
										</div>
									</div>
								))}
							</div>
						)}
					</div>
					<div className="shrink-0 space-y-1.5 border-t border-pi-border p-2">
						{commentAnchor !== "" && (
							<div className="truncate rounded bg-pi-surface-raised px-1 py-0.5 font-mono text-3xs text-pi-text-faint">
								{commentAnchor}
							</div>
						)}
						<textarea
							aria-label="New comment"
							value={commentBody}
							onChange={(event) => setCommentBody(event.target.value)}
							rows={3}
							placeholder="Add a comment…"
							className="w-full resize-none rounded border border-pi-border bg-pi-surface p-1.5 text-2xs text-pi-text"
						/>
						<button
							type="button"
							onClick={() => void addComment()}
							disabled={commentBody.trim() === ""}
							className="w-full rounded bg-pi-accent px-2 py-1 text-xs text-pi-accent-foreground disabled:opacity-50"
						>
							Add comment
						</button>
					</div>
				</div>
			</div>
		</div>
	);
}
