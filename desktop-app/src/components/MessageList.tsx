import { memo, useEffect, useMemo, useRef, useState } from "react";
import type {
	AssistantMessage,
	ToolResultMessage,
	UserMessage,
} from "@earendil-works/pi-ai";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { useSessionStore, type UiRequest } from "../stores/session-store";
import { pickLoadingVerb } from "../lib/loading-verbs";
import { loadOlderHistory } from "../lib/history";
import { useSessionViewStore } from "../stores/session-view-store";
import { useSwitchStore } from "../stores/switch-store";
import { messageKey } from "../lib/message-key";
import { formatMessageTimestamp } from "../lib/message-time";
import { inlineDataUrl, loadAttachmentDataUrl } from "../lib/attachment-cache";
import { toast } from "../stores/toast-store";
import { Loader } from "./ui/Loader";
import { AMarkBreeze } from "./AMarkBreeze";
import { A_MARK_DISSOLVE_MS } from "../lib/wing-breeze/a-mark";
import { prefersReducedMotion } from "../lib/wing-breeze/reduced-motion";
import "./EmptyState.css";
import { useSettingsStore } from "../stores/settings-store";
import {
	Check,
	Loader2,
	AlertCircle,
	Copy,
	Pencil,
	RotateCcw,
} from "lucide-react";
import * as rpc from "../lib/rpc";
import { MarkdownTextContent } from "./markdown/MarkdownText";
import { ImageLightboxGroup, ZoomableImage } from "./markdown/ZoomableImage";
import { downscaleDataUrl } from "../lib/composer-thumbnails";
import { fitImageFrame } from "../lib/image-frame";
import { knownImageSize } from "../lib/image-sizes";
import { AskUserQuestionCard } from "./tool-renderers/AskUserQuestionCard";
import { ErrorBoundary } from "./ErrorBoundary";
import { ReasoningRow } from "./ReasoningRow";
import { WorkLog } from "./WorkLog";
import { buildAssistantTimeline, type AssistantTimelineItem } from "../lib/reasoning";

/** Index tool results by toolCallId, built ONCE per `messages` change.
 *
 * Previously every tool row (and the approval lookup) subscribed to the whole
 * `messages` array and scanned it backwards on each render, so a streaming
 * flush cost O(rows x messages). One pass per messages change turns that into
 * a single O(messages) walk plus O(1) lookups. Last result for an id wins,
 * matching the old backwards scan (which returned the newest match). */
function useToolResultsById(messages: AgentMessage[]): Map<string, ToolResultMessage> {
	return useMemo(() => {
		const index = new Map<string, ToolResultMessage>();
		for (const message of messages) {
			if (message.role !== "toolResult") continue;
			const result = message as ToolResultMessage;
			if (result.toolCallId) index.set(result.toolCallId, result);
		}
		return index;
	}, [messages]);
}

/** Find the id of the tool call currently awaiting approval: the last tool call
 * in the transcript that has no result yet and whose name matches the pending
 * permission request. Returns undefined when no approval is pending or no
 * matching pending row exists (the floating fallback covers that case). */
function usePendingApprovalToolCallId(
	messages: AgentMessage[],
	toolResults: Map<string, ToolResultMessage>,
): string | undefined {
	const uiRequests = useSessionStore((s) => s.uiRequests);
	return useMemo(() => {
		const req = uiRequests.find((r) => r.kind === "permission");
		if (!req || !req.toolName) return undefined;
		for (let i = messages.length - 1; i >= 0; i--) {
			const m = messages[i];
			if (m.role !== "assistant") continue;
			const parts = Array.isArray(m.content) ? m.content : [];
			const calls = parts.filter((p: { type: string }) => p.type === "toolCall") as Array<{
				type: "toolCall";
				id?: string;
				name: string;
				arguments: Record<string, unknown>;
			}>;
			for (let j = calls.length - 1; j >= 0; j--) {
				const c = calls[j];
				if (!c.id || c.name !== req.toolName) continue;
				if (!toolResults.has(c.id)) return c.id;
			}
		}
		return undefined;
	}, [uiRequests, messages, toolResults]);
}

export function MessageList({ compact = false }: { compact?: boolean } = {}) {
	const messages = useSessionStore((s) => s.messages);
	const streamingMessage = useSessionStore((s) => s.streamingMessage);
	const isStreaming = useSessionStore((s) => s.isStreaming);
	const sessionLoading = useSessionStore((s) => s.sessionLoading);
	// The switch target's label: while the engine answers, the store still holds
	// the session we are leaving, so the pending chip must name the goal.
	const switchPending = useSwitchStore((s) => s.pending);
	const hideThinkingBlock = useSettingsStore((s) => s.cliGlobalSettings?.hideThinkingBlock ?? false);
	const toolResults = useToolResultsById(messages);
	const approvalToolCallId = usePendingApprovalToolCallId(messages, toolResults);
	const approvalRequest = useSessionStore((s) =>
		s.uiRequests.find((r) => r.kind === "permission"),
	);
	const sessionFile = useSessionStore((s) => s.sessionFile);
	const hasMoreOlder = useSessionStore((s) => s.hasMoreOlder);
	const loadingOlder = useSessionStore((s) => s.loadingOlder);
	const listRef = useRef<HTMLDivElement>(null);
	const suppressAutoScrollRef = useRef(false);
	const [autoScroll, setAutoScroll] = useState(true);
	const hasContent = messages.length > 0 || Boolean(streamingMessage);
	const historyLoadRef = useRef(false);
	const wasLoadingRef = useRef(sessionLoading);
	type HeroPhase = "visible" | "leaving" | "gone";
	const [hero, setHero] = useState<HeroPhase>(() =>
		sessionLoading || hasContent ? "gone" : "visible",
	);

	useEffect(() => {
		const el = listRef.current;
		if (!el) return;
		const onScroll = () => {
			const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
			setAutoScroll(distance < 80);
			const file = useSessionStore.getState().sessionFile;
			if (file) useSessionViewStore.getState().setScroll(file, el.scrollTop);
		};
		el.addEventListener("scroll", onScroll);
		return () => el.removeEventListener("scroll", onScroll);
	}, []);



	const lastMessage = streamingMessage ?? messages[messages.length - 1];
	useEffect(() => {
		const el = listRef.current;
		if (!el || !autoScroll || suppressAutoScrollRef.current) return;
		el.scrollTop = el.scrollHeight;
	}, [messages.length, lastMessage, isStreaming, autoScroll]);

	// Restore the previous scroll anchor for this session (and recompute whether
	// the view is pinned to the bottom) when the transcript changes identity.
	useEffect(() => {
		const el = listRef.current;
		if (!el) return;
		const saved = sessionFile ? useSessionViewStore.getState().scroll[sessionFile] : undefined;
		suppressAutoScrollRef.current = true;
		const restore = () => {
			// A session visited for the first time opens at the latest message;
			// starting at the top of a long transcript reads as broken.
			el.scrollTop = saved ?? el.scrollHeight;
			setAutoScroll(el.scrollHeight - el.scrollTop - el.clientHeight < 80);
			suppressAutoScrollRef.current = false;
		};
		if (typeof requestAnimationFrame === "function") requestAnimationFrame(restore);
		else setTimeout(restore, 0);
	}, [sessionFile]);

	useEffect(() => {
		const wasLoading = wasLoadingRef.current;
		wasLoadingRef.current = sessionLoading;

		if (sessionLoading) {
			setHero("gone");
			return;
		}
		if (wasLoading) {
			// A new or empty session returns to the hero; a loaded transcript
			// must never replay the first-message dissolve.
			historyLoadRef.current = hasContent;
			setHero(hasContent ? "gone" : "visible");
			return;
		}
		if (!hasContent) {
			if (hero === "gone") setHero("visible");
			return;
		}
		if (hero !== "visible") return;
		setHero(historyLoadRef.current || prefersReducedMotion() ? "gone" : "leaving");
	}, [sessionLoading, hasContent, hero]);

	useEffect(() => {
		if (hero !== "leaving") return;
		const id = window.setTimeout(() => setHero("gone"), A_MARK_DISSOLVE_MS + 50);
		return () => window.clearTimeout(id);
	}, [hero]);

	const handleLoadOlder = async () => {
		const el = listRef.current;
		const previousTop = el?.scrollTop ?? 0;
		const previousHeight = el?.scrollHeight ?? 0;
		suppressAutoScrollRef.current = true;
		try {
			await loadOlderHistory();
		} catch (error) {
			toast.error("Failed to load older messages", error instanceof Error ? error.message : String(error));
		} finally {
			const restore = () => {
				if (el) el.scrollTop = previousTop + (el.scrollHeight - previousHeight);
				suppressAutoScrollRef.current = false;
			};
			if (typeof requestAnimationFrame === "function") requestAnimationFrame(restore);
			else setTimeout(restore, 0);
		}
	};

	// The keyed wrapper replays one crossfade per session identity; the chat
	// surface itself stays mounted across message ticks.
	const body =
		messages.length === 0 && !streamingMessage ? (
			sessionLoading ? (
				<SessionLoadingState />
			) : hero === "gone" ? (
				<EmptyState compact={compact} />
			) : (
				<div className="flex-1" />
			)
		) : (
		<div ref={listRef} className="chat-surface flex-1 overflow-y-auto">
			<div className="chat-column mx-auto flex flex-col gap-6 py-8">
				{sessionLoading && messages.length > 0 && (
					<div className="sticky top-0 z-10 mx-auto flex items-center gap-2 rounded-full border border-pi-border bg-pi-surface-overlay/90 px-3 py-1 text-2xs text-pi-text-muted shadow-ring backdrop-blur-sm">
						<Loader2 className="h-3 w-3 animate-spin" />
						Opening{" "}
						{switchPending
							? (switchPending.name ?? "the selected session")
							: (useSessionStore.getState().sessionName ?? "session")}
						…
					</div>
				)}
				{hasMoreOlder && (
					<div className="flex justify-center">
						<button
							type="button"
							onClick={() => void handleLoadOlder()}
							disabled={loadingOlder}
							className="rounded-full border border-pi-border px-3 py-1 text-[11px] tracking-tight text-pi-text-muted hover-paint hover:border-pi-accent/40 hover:text-pi-text disabled:pointer-events-none disabled:opacity-50"
						>
							{loadingOlder ? "Loading older messages…" : "Load older messages"}
						</button>
					</div>
				)}
				{messages.map((msg, index) => (
					<div key={messageKey(msg)} className="chat-row">
						<ErrorBoundary label="message">
							<MessageItem
								message={msg}
								index={index}
								hideThinkingBlock={hideThinkingBlock}
								approvalToolCallId={approvalToolCallId}
								approvalRequest={approvalRequest}
								toolResults={toolResults}
								isStreaming={isStreaming}
								isLast={!streamingMessage && index === messages.length - 1}
							/>
						</ErrorBoundary>
					</div>
				))}
				{streamingMessage && (
					<div key={messageKey(streamingMessage)} className="chat-row">
						<ErrorBoundary label="message">
							<MessageItem
								message={streamingMessage}
								index={messages.length}
								hideThinkingBlock={hideThinkingBlock}
								approvalToolCallId={approvalToolCallId}
								approvalRequest={approvalRequest}
								toolResults={toolResults}
								isStreaming={isStreaming}
								isLast
							/>
						</ErrorBoundary>
					</div>
				)}
			</div>
		</div>
		);

	const heroVisible = hero !== "gone" && !sessionLoading;
	return (
		<div
			key={sessionFile ?? "new"}
			className="session-enter relative flex min-h-0 flex-1 flex-col"
		>
			{body}
			{heroVisible && (
				<div
					className={`absolute inset-0 z-10 ${hero === "leaving" ? "pointer-events-none" : ""}`}
				>
					<EmptyState
						compact={compact}
						dissolving={hero === "leaving"}
						onDissolved={() => setHero("gone")}
					/>
				</div>
			)}
		</div>
	);
}

function toolCallIds(message: AgentMessage): string[] {
	if (message.role !== "assistant" || !Array.isArray(message.content)) return [];
	return message.content
		.filter((part) => part.type === "toolCall")
		.map((part) => (part as { id?: string }).id)
		.filter((id): id is string => Boolean(id));
}

function sameMessageItem(
	previous: {
		message: AgentMessage;
		index: number;
		hideThinkingBlock: boolean;
		approvalToolCallId: string | undefined;
		approvalRequest: UiRequest | undefined;
		toolResults: Map<string, ToolResultMessage>;
		readOnly?: boolean;
		isStreaming?: boolean;
		isLast?: boolean;
	},
	next: typeof previous,
): boolean {
	if (
		previous.message !== next.message ||
		previous.index !== next.index ||
		previous.hideThinkingBlock !== next.hideThinkingBlock ||
		previous.approvalToolCallId !== next.approvalToolCallId ||
		previous.approvalRequest !== next.approvalRequest ||
		previous.readOnly !== next.readOnly ||
		previous.isStreaming !== next.isStreaming ||
		previous.isLast !== next.isLast
	) {
		return false;
	}
	if (previous.toolResults === next.toolResults) return true;
	return toolCallIds(previous.message).every(
		(id) => previous.toolResults.get(id) === next.toolResults.get(id),
	);
}

const MessageItem = memo(MessageItemImpl, sameMessageItem);

function SessionLoadingState() {
	const sessionFile = useSessionStore((s) => s.sessionFile);
	const sessionName = useSessionStore((s) => s.sessionName);
	// One whimsical verb per loading screen mount.
	const verb = useMemo(() => pickLoadingVerb(), []);
	const label = sessionName ?? (sessionFile ? sessionFile.split(/[/\\]/).pop() : null);

	return (
		<div className="chat-surface flex flex-1 flex-col items-center justify-center gap-5">
			<div className="chat-column flex flex-col items-center gap-5">
				<Loader
					type="lemniscate-bloom"
					className="text-pi-accent"
					label="Loading session"
					style={{ width: 72, height: 72 }}
				/>
				<div className="flex flex-col items-center gap-1">
					<p className="m-0 text-[15px] font-medium tracking-tight text-pi-text/85">
						{verb}…
					</p>
					{label ? (
						<p className="m-0 max-w-md truncate text-center text-[12px] tracking-tight text-pi-text-muted">
							Loading {label}
						</p>
					) : (
						<p className="m-0 max-w-md text-center text-[12px] tracking-tight text-pi-text-muted">
							Restoring conversation history
						</p>
					)}
				</div>
				<div className="flex w-full max-w-md flex-col gap-3" aria-hidden>
					<div className="h-3 w-2/3 animate-pulse rounded-full bg-pi-text/8" />
					<div className="ml-auto h-3 w-1/2 animate-pulse rounded-full bg-pi-text/8" />
					<div className="h-3 w-3/5 animate-pulse rounded-full bg-pi-text/8" />
				</div>
			</div>
		</div>
	);
}

function EmptyState({
	compact = false,
	dissolving = false,
	onDissolved,
}: {
	compact?: boolean;
	dissolving?: boolean;
	onDissolved?: () => void;
}) {
	return (
		<div
			className={`chat-surface flex flex-1 flex-col items-center justify-center text-center ${
				dissolving ? "a-empty-dissolving" : ""
			}`}
		>
			<div className="chat-column flex flex-col items-center">
				<div className={`a-empty-mark ${compact ? "a-empty-mark--compact" : ""}`}>
					<AMarkBreeze
						className="h-full w-full"
						dissolving={dissolving}
						onDissolveEnd={onDissolved}
					/>
				</div>
				<div className="a-empty-copy flex flex-col items-center">
					{/* The wordmark is the empty state. Drawn as text that is stretched
					    to the container's exact width, so it always spans the composer
					    rather than approximating it with a viewport-sized font. */}
					<svg
						role="img"
						aria-label="A-Coder"
						viewBox="0 0 700 104"
						className={`mb-3 w-full max-w-[430px] select-none text-pi-text/90 ${
							compact ? "max-w-[300px]" : ""
						}`}
					>
						<text
							x="350"
							y="86"
							textAnchor="middle"
							textLength="700"
							lengthAdjust="spacingAndGlyphs"
							fill="currentColor"
							fontSize="112"
							fontWeight="800"
							letterSpacing="-2"
						>
							A-CODER
						</text>
					</svg>
					<p
						className={`m-0 text-center leading-normal tracking-tight text-pi-text-muted ${
							compact ? "max-w-[300px] text-[12px]" : "max-w-md text-[13px]"
						}`}
					>
						Send a task, file, or rough idea. I&rsquo;ll inspect the repo and turn it into the
						next concrete step.
					</p>
				</div>
			</div>
		</div>
	);
}

function MessageItemImpl({
	message,
	index,
	hideThinkingBlock,
	approvalToolCallId,
	approvalRequest,
	toolResults,
	readOnly = false,
	isStreaming = false,
	isLast = false,
}: {
	message: AgentMessage;
	index: number;
	hideThinkingBlock: boolean;
	approvalToolCallId: string | undefined;
	approvalRequest: UiRequest | undefined;
	toolResults: Map<string, ToolResultMessage>;
	readOnly?: boolean;
	isStreaming?: boolean;
	isLast?: boolean;
}) {
	// One lightbox group per message, so arrow keys move between the images of
	// the message the reader opened.
	if (message.role === "user") {
		return (
			<ImageLightboxGroup>
				<UserMessageItem
					message={message as UserMessage}
					index={index}
					readOnly={readOnly}
					streaming={isStreaming}
				/>
			</ImageLightboxGroup>
		);
	}
	if (message.role === "assistant") {
		return (
			<ImageLightboxGroup>
				<AssistantMessageItem
					message={message as AssistantMessage}
					hideThinkingBlock={hideThinkingBlock}
					approvalToolCallId={approvalToolCallId}
					approvalRequest={approvalRequest}
					toolResults={toolResults}
					isStreaming={isStreaming}
					isLast={isLast}
				/>
			</ImageLightboxGroup>
		);
	}
	// Tool results render inside their matching tool-call row (RichToolCall),
	// which receives the prebuilt result index, so they have no standalone row.
	if (message.role === "toolResult") return null;
	return null;
}

function extractUserMessageText(message: UserMessage): string {
	if (typeof message.content === "string") return message.content;
	if (Array.isArray(message.content)) {
		return message.content.map((c) => (c.type === "text" ? c.text : "")).join("");
	}
	return "";
}

interface DisplayImage {
	type: "image";
	data?: string;
	mimeType?: string;
	bytes?: number;
	/** Intrinsic size when the transcript payload carried one. */
	width?: number;
	height?: number;
	attachment?: { id: string; mimeType: string; bytes: number };
}

function extractUserImages(message: UserMessage): DisplayImage[] {
	if (Array.isArray(message.content)) {
		return message.content.filter((c) => c.type === "image") as unknown as DisplayImage[];
	}
	return [];
}

function UserMessageItem({
	message,
	index,
	readOnly = false,
	streaming = false,
}: {
	message: UserMessage;
	index: number;
	readOnly?: boolean;
	streaming?: boolean;
}) {
	const text = extractUserMessageText(message);
	const images = extractUserImages(message);

	return (
		<div className="flex w-full flex-col items-end gap-1.5">
			<div className="group/msg flex w-full min-w-0 flex-col items-end">
				{/* Actions share the timestamp line so a full-width bubble never has to
				    make room for them: the row is always there, so revealing the
				    buttons on hover or focus cannot shift the bubble. */}
				<div className="flex w-full min-w-0 items-center justify-end gap-2">
					{text.length > 0 && !readOnly && (
						<UserMessageActions
							text={text}
							messageIndex={index}
							disabled={streaming}
						/>
					)}
					<MessageTimestamp timestamp={message.timestamp} align="end" className="pr-1" />
				</div>
				<div className="pi-glass w-full min-w-0 space-y-2 break-words rounded-xl border border-pi-border px-3.5 py-2.5 text-[13px] leading-relaxed text-pi-text">
					{text.length > 0 && (
						<MarkdownTextContent text={text} isRunning={false} />
					)}
					{images.length > 0 && (
						<div className="flex flex-wrap gap-2">
							{images.map((img, idx) => (
								<ImageBlock key={idx} image={img} />
							))}
						</div>
					)}
				</div>
			</div>
		</div>
	);
}

/** Resolve the session entry id for a user message so we can fork from it.
 *  Matches the message text against the backend's forkable user-message list;
 *  disambiguates duplicate text by ordinal position. */
async function resolveUserEntryId(
	messageIndex: number,
	text: string,
): Promise<string | undefined> {
	try {
		const { messages: forkMessages } = await rpc.getForkMessages();
		const matches = forkMessages.filter((m) => m.text === text);
		if (matches.length === 1) return matches[0].entryId;
		// Fall back to ordinal among user messages that carry text.
		const msgs = useSessionStore.getState().messages;
		let ordinal = 0;
		for (let i = 0; i < messageIndex; i++) {
			const m = msgs[i];
			if (m.role === "user" && extractUserMessageText(m as UserMessage).length > 0) ordinal++;
		}
		return forkMessages[ordinal]?.entryId;
	} catch {
		return undefined;
	}
}

function UserMessageActions({
	text,
	messageIndex,
	disabled,
}: {
	text: string;
	messageIndex: number;
	disabled: boolean;
}) {
	const [copied, setCopied] = useState(false);
	const [busy, setBusy] = useState(false);

	const onCopy = async (e: React.MouseEvent) => {
		e.stopPropagation();
		try {
			await navigator.clipboard.writeText(text);
			setCopied(true);
			setTimeout(() => setCopied(false), 1400);
		} catch {
			// ignore
		}
	};

	const onEdit = async (e: React.MouseEvent) => {
		e.stopPropagation();
		if (disabled || busy) return;
		setBusy(true);
		try {
			const entryId = await resolveUserEntryId(messageIndex, text);
			let loadText = text;
			if (entryId) {
				// Rewind in place: same session, same file. Editing from here must
				// not mint a session, and the abandoned branch stays in the tree.
				const res = await rpc.rewindToEntry(entryId);
				loadText = res.text || text;
			}
			window.dispatchEvent(
				new CustomEvent("a-coder:set-editor-text", { detail: { text: loadText } }),
			);
		} catch (e) {
			console.error("Failed to edit message", e);
		} finally {
			setBusy(false);
		}
	};

	const onRetry = async (e: React.MouseEvent) => {
		e.stopPropagation();
		if (disabled || busy) return;
		setBusy(true);
		try {
			const entryId = await resolveUserEntryId(messageIndex, text);
			if (!entryId) return;
			const res = await rpc.rewindToEntry(entryId);
			await rpc.prompt(res.text || text);
		} catch (e) {
			console.error("Failed to retry message", e);
		} finally {
			setBusy(false);
		}
	};

	const btn =
		"flex h-6 w-6 items-center justify-center rounded-md text-pi-text-faint hover-paint hover:bg-pi-surface-overlay hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40";

	return (
		// Hidden actions must not be hit-testable or in the tab order until the
		// message is hovered or focused (invisible removes both). Reveal is
		// instant; the 4px inward shift ties the row to the message it belongs to.
		<div className="invisible pointer-events-none flex -translate-x-1 items-center gap-0.5 rounded-md border border-transparent opacity-0 group-hover/msg:visible group-hover/msg:pointer-events-auto group-hover/msg:translate-x-0 group-hover/msg:opacity-100 group-focus-within/msg:visible group-focus-within/msg:pointer-events-auto group-focus-within/msg:translate-x-0 group-focus-within/msg:opacity-100">
			<button
				onClick={onRetry}

				aria-label="Retry from here"
				disabled={disabled || busy}
				className={btn}
			>
				<RotateCcw className="h-3.5 w-3.5" />
			</button>
			<button
				onClick={onEdit}

				aria-label="Edit message"
				disabled={disabled || busy}
				className={btn}
			>
				<Pencil className="h-3.5 w-3.5" />
			</button>
			<button
				onClick={onCopy}

				aria-label="Copy message"
				className={btn}
			>
				{copied ? <Check className="h-3.5 w-3.5 text-pi-success" /> : <Copy className="h-3.5 w-3.5" />}
			</button>
		</div>
	);
}

function MessageTimestamp({
	timestamp,
	align = "start",
	className = "",
}: {
	timestamp: number | null | undefined;
	align?: "start" | "end";
	className?: string;
}) {
	const label = formatMessageTimestamp(timestamp);
	if (!label || typeof timestamp !== "number") return null;
	const date = new Date(timestamp);
	return (
		<time
			dateTime={date.toISOString()}
			title={date.toLocaleString()}
			className={`block select-none text-3xs font-medium tracking-tight text-pi-text-muted pi-tabular ${
				align === "end" ? "text-right" : "text-left"
			} ${className}`}
		>
			{label}
		</time>
	);
}

function ImageBlock({ image }: { image: DisplayImage }) {
	const [full, setFull] = useState<string | undefined>(() =>
		image.data ? inlineDataUrl(image.mimeType ?? "image/png", image.data) : undefined,
	);
	const [preview, setPreview] = useState<string | undefined>();

	// The composer records the intrinsic size it measured at attach time; the
	// transcript looks it up so the frame is reserved before the bytes paint.
	const size =
		image.width && image.height
			? { width: image.width, height: image.height }
			: knownImageSize({
					mimeType: image.mimeType,
					data: image.data,
					bytes: image.attachment?.bytes ?? image.bytes,
				});
	const frame = fitImageFrame(size?.width, size?.height);

	useEffect(() => {
		if (full || !image.attachment) return;
		let cancelled = false;
		void loadAttachmentDataUrl(image.attachment)
			.then((url) => {
				if (!cancelled) setFull(url);
			})
			.catch(() => {
				// Leave the reserved frame; the transcript stays readable without the image.
			});
		return () => {
			cancelled = true;
		};
	}, [full, image.attachment]);

	// Inline paint uses a bounded preview; the lightbox and save action keep the
	// original resolution.
	useEffect(() => {
		if (!full || preview) return;
		let cancelled = false;
		void downscaleDataUrl(full).then((url) => {
			if (!cancelled && url) setPreview(url);
		});
		return () => {
			cancelled = true;
		};
	}, [full, preview]);

	if (!full) {
		return (
			<div
				aria-hidden
				className="relative overflow-hidden rounded-pi-sm border border-pi-border bg-pi-surface-raised"
				style={frame ? { width: frame.width, height: frame.height } : { width: 240, height: 160 }}
			>
				<span className="pi-media-progress" />
			</div>
		);
	}

	return (
		<ZoomableImage
			src={preview ?? full}
			zoomSrc={full}
			width={size?.width}
			height={size?.height}
			alt="Attached"
			frameClassName="my-0"
		/>
	);
}

function AssistantMessageItem({
	message,
	hideThinkingBlock,
	approvalToolCallId,
	approvalRequest,
	toolResults,
	isStreaming,
	isLast,
}: {
	message: AssistantMessage;
	hideThinkingBlock: boolean;
	approvalToolCallId: string | undefined;
	approvalRequest: UiRequest | undefined;
	toolResults: Map<string, ToolResultMessage>;
	isStreaming: boolean;
	isLast: boolean;
}) {
	const parts = useMemo(
		() => (Array.isArray(message.content) ? message.content : []),
		[message.content],
	);
	// One row per part, in message order, so reasoning interleaves with the
	// prose and tool calls it sits between instead of forming one card at the
	// top. `hideThinkingBlock` drops reasoning rows entirely.
	const timeline = useMemo(
		() => buildAssistantTimeline(parts, { showReasoning: !hideThinkingBlock }),
		[parts, hideThinkingBlock],
	);
	const replyText = useMemo(
		() =>
			parts
				.filter((p) => p.type === "text")
				.map((p) => (p as { type: "text"; text: string }).text)
				.join(""),
		[parts],
	);
	// Timestamp + block index, not `messageKey`: the engine stamps the message
	// when it starts but a provider may only supply `responseId` later, and a
	// toggle must survive the streaming row becoming the committed one.
	const rowKeyPrefix = `assistant:${message.timestamp}`;
	let copyPlaced = false;
	const live = isStreaming && isLast;

	// A turn with tool work folds that work into one log. Reasoning counts as
	// work; a structured question is a deliverable the reader must see, so it
	// stays outside the fold.
	const isWorkItem = (item: AssistantTimelineItem) =>
		item.kind === "reasoning" ||
		(item.kind === "tool" && item.toolCall.name !== "ask_user_question");
	const firstWorkIndex = timeline.findIndex(isWorkItem);
	const hasWork = firstWorkIndex !== -1;
	const workItems = hasWork ? timeline.filter(isWorkItem) : [];

	const renderText = (item: Extract<AssistantTimelineItem, { kind: "text" }>) => {
		// The reply copy button belongs to the reply as a whole: one control,
		// anchored to the first prose row.
		const withCopy = replyText.length > 0 && !isStreaming && !copyPlaced;
		if (withCopy) copyPlaced = true;
		return (
			<div key={item.key} className="relative min-w-0">
				{withCopy && <CopyReplyButton text={replyText} />}
				<div className="min-w-0 break-words py-0.5 text-[length:var(--conversation-text-font-size)] text-pi-text">
					<MarkdownTextContent text={item.text} isRunning={isStreaming && isLast} />
				</div>
			</div>
		);
	};

	const renderQuestion = (item: Extract<AssistantTimelineItem, { kind: "tool" }>) => (
		// Structured questions render as an interactive inline card
		// (hermes-style) instead of the generic collapsed tool row.
		<AskUserQuestionCard
			key={item.key}
			toolCall={item.toolCall}
			result={item.toolCall.id ? toolResults.get(item.toolCall.id) : undefined}
		/>
	);

	const renderPassive = (item: AssistantTimelineItem) => {
		if (item.kind === "text") return renderText(item);
		if (item.kind === "tool" && item.toolCall.name === "ask_user_question") return renderQuestion(item);
		return null;
	};

	return (
		<div className="group/msg flex min-w-0 flex-col gap-2.5">
			<div className="relative flex min-w-0 flex-1 flex-col gap-2">
				<MessageTimestamp timestamp={message.timestamp} className="px-1" />
				{hasWork ? (
					<>
						{timeline.slice(0, firstWorkIndex).map(renderPassive)}
						<WorkLog
							items={workItems}
							toolResults={toolResults}
							messageTimestamp={message.timestamp}
							live={live}
							rowKeyPrefix={rowKeyPrefix}
							approvalToolCallId={approvalToolCallId}
							approvalRequest={approvalRequest}
						/>
						{timeline.slice(firstWorkIndex).map(renderPassive)}
					</>
				) : (
					timeline.map((item) =>
						item.kind === "reasoning" ? (
							<ReasoningRow
								key={item.key}
								part={item.part}
								live={live && item.part.completedAt === undefined}
								rowKey={`${rowKeyPrefix}:${item.key}`}
							/>
						) : (
							renderPassive(item)
						),
					)
				)}
				{(message.stopReason === "error" || message.stopReason === "aborted") && message.errorMessage && (
					<AssistantErrorBlock message={message.errorMessage} aborted={message.stopReason === "aborted"} />
				)}
			</div>
		</div>
	);
}

function AssistantErrorBlock({ message, aborted }: { message: string; aborted: boolean }) {
	return (
		<div className="flex items-start gap-2 rounded-lg border border-pi-error/30 bg-pi-error-soft px-3 py-2 text-xs text-pi-error">
			<AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
			<div className="min-w-0 flex-1">
				<div className="font-medium">{aborted ? "Generation aborted" : "Model request failed"}</div>
				<p className="mt-0.5 break-words font-mono text-2xs leading-relaxed text-pi-error/80">{message}</p>
			</div>
		</div>
	);
}

function CopyReplyButton({ text }: { text: string }) {
	const [copied, setCopied] = useState(false);
	const onCopy = async (e: React.MouseEvent) => {
		e.stopPropagation();
		try {
			await navigator.clipboard.writeText(text);
			setCopied(true);
			setTimeout(() => setCopied(false), 1400);
		} catch {
			// ignore
		}
	};
	return (
		<button
			onClick={onCopy}

			aria-label="Copy reply"
			className="absolute right-0 top-0 z-10 flex items-center gap-1 rounded-md border border-pi-border bg-pi-surface px-1.5 py-0.5 text-3xs text-pi-text-muted opacity-0 invisible pointer-events-none hover-paint hover:bg-pi-surface-overlay hover:text-pi-text group-hover/msg:visible group-hover/msg:pointer-events-auto group-hover/msg:opacity-100 group-focus-within/msg:visible group-focus-within/msg:pointer-events-auto group-focus-within/msg:opacity-100 focus-visible:opacity-100 focus-visible:pointer-events-auto focus-visible:shadow-focus focus-visible:outline-none"
		>
			{copied ? <Check className="h-3 w-3 text-pi-success" /> : <Copy className="h-3 w-3" />}
			{copied && <span>Copied</span>}
		</button>
	);
}