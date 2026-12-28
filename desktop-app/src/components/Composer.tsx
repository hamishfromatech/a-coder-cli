import {
	Clock3,
	CornerDownLeft,
	Loader2,
	MessageSquare,
	Mic,
	Paperclip,
	PhoneCall,
	Send,
	Square,
	UploadCloud,
	X,
	Zap,
} from "lucide-react";
import { toast } from "../stores/toast-store";
import { useSettingsStore } from "../stores/settings-store";
import {
	createMicRecorder,
	transcribe,
	type MicRecorder,
	type VoiceSettings,
} from "../lib/voice";
import {
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	useCallback,
} from "react";
import { useSessionStore } from "../stores/session-store";
import { useDraftStore } from "../stores/draft-store";
import { useVoiceCallStore, voiceCall } from "../lib/voice-call";
import * as rpc from "../lib/rpc";
import { triggerHaptic } from "../lib/haptics";
import { abortRun } from "../lib/session-abort";
import {
	platformChatEnabled,
	platformChatDeliver,
	platformChatPrompt,
	PlatformChatError,
} from "../lib/platform-chat";
import { platformUnavailable } from "../lib/platform-server";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
	attachmentBudgetError,
	attachmentFromFile,
	attachmentFromPath,
	buildAttachmentPrompt,
	FILE_ATTACHMENT_MIME,
	MAX_COMPOSER_ATTACHMENTS,
	pathKindHint,
	preparingAttachment,
	releaseAttachmentBlob,
	reviewCommentAttachment,
	type ComposerAttachment,
} from "../lib/composer-attachments";
import { evictThumbnail } from "../lib/composer-thumbnails";
import {
	BUILTIN_COMMANDS,
	filterSlashEntries,
	routeCommand,
	type CommandHelpers,
	type SlashEntry,
} from "../lib/commandRouter";
import { CommandPalette } from "./panels/CommandPalette";
import { QueuePanel } from "./QueuePanel";
import { ExtensionWidgets } from "./ExtensionWidgets";
import { ExtensionComposerSlot } from "../extensions";
import { Autocomplete } from "./Autocomplete";
import { AttachmentChip } from "./AttachmentChip";
import { ComposerBreadcrumb } from "./ComposerBreadcrumb";
import { ComposerPills } from "./ComposerPills";
import { Button } from "./ui/Button";
import { Tip } from "./ui/Tip";
import { useShallow } from "zustand/react/shallow";

export function Composer() {
	const [text, setText] = useState("");
	const [focused, setFocused] = useState(false);
	const [paletteHighlight, setPaletteHighlight] = useState(0);
	const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
	/** What Enter does while a turn is running: steer it, queue a follow-up, or send a plain prompt. */
	const [delivery, setDelivery] = useState<"send" | "steer" | "queue">(() => {
		try {
			const stored = localStorage.getItem("a-coder-composer-delivery");
			if (stored === "send" || stored === "steer" || stored === "queue") return stored;
		} catch {
			// storage unavailable — default below
		}
		return "steer";
	});
	const [attachBusy, setAttachBusy] = useState(false);
	const [dragActive, setDragActive] = useState(false);
	const [cursor, setCursor] = useState(0);
	const attachmentsRef = useRef<ComposerAttachment[]>([]);
	const composerRef = useRef<HTMLDivElement>(null);
	const fileInputRef = useRef<HTMLInputElement>(null);
	const textareaRef = useRef<HTMLTextAreaElement>(null);
	const sendHandlerRef = useRef<((overrideText?: string) => Promise<void>) | null>(null);
	const micRef = useRef<MicRecorder | null>(null);
	const [recording, setRecording] = useState(false);
	const [transcribing, setTranscribing] = useState(false);
	const callActive = useVoiceCallStore((s) => s.active);
	const { voiceEnabled, voiceAutoSubmit } = useSettingsStore();
	const {
		status,
		isStreaming,
		abortRequested,
		setIsStreaming,
		availableCommands,
		cwd,
		steering,
		followUp,
		streamingVerb,
	} = useSessionStore(
		useShallow((s) => ({
			status: s.status,
			isStreaming: s.isStreaming,
			abortRequested: s.abortRequested,
			setIsStreaming: s.setIsStreaming,
			availableCommands: s.availableCommands,
			cwd: s.cwd,
			steering: s.steering,
			followUp: s.followUp,
			streamingVerb: s.streamingVerb,
		})),
	);
	const connected = status === "connected";
	const canSend = (text.trim().length > 0 || attachments.length > 0) && connected;

	/** The platform adapter toasts its own turn/deliver failures (and restores the transcript), so
	 *  only engine errors are reported here — otherwise one failed send stacks two toasts. */
	const reportSendError = (title: string, error: unknown) => {
		if (error instanceof PlatformChatError) return;
		toast.error(title, error instanceof Error ? error.message : String(error));
	};

	const setAttachmentState = useCallback((next: ComposerAttachment[]) => {
		attachmentsRef.current = next;
		setAttachments(next);
	}, []);

	/**
	 * Attach in two beats: a chip paints immediately in the `preparing` state,
	 * then the resolved record replaces it. Image bytes never enter this state —
	 * the record carries path, size and intrinsic dimensions only.
	 */
	const loadAttachments = useCallback(
		async (loads: Array<{ placeholder: ComposerAttachment; load: () => Promise<ComposerAttachment> }>) => {
			if (loads.length === 0) return;
			setAttachBusy(true);
			const accepted: Array<{ placeholder: ComposerAttachment; load: () => Promise<ComposerAttachment> }> = [];
			const pending = [...attachmentsRef.current];
			for (const item of loads) {
				if (
					pending.some(
						(existing) =>
							(existing.path && existing.path === item.placeholder.path) ||
							(!item.placeholder.path &&
								existing.name === item.placeholder.name &&
								existing.bytes === item.placeholder.bytes &&
								existing.status !== "failed"),
					)
				) {
					continue;
				}
				const error = attachmentBudgetError(
					pending.filter((existing) => existing.status !== "failed"),
					item.placeholder,
				);
				if (error) {
					toast.warning("Attachment not added", error);
					continue;
				}
				pending.push(item.placeholder);
				accepted.push(item);
			}
			if (accepted.length > 0) setAttachmentState(pending);

			try {
				for (const item of accepted) {
					const { placeholder } = item;
					try {
						const resolved = await item.load();
						if (!attachmentsRef.current.some((existing) => existing.id === placeholder.id)) {
							// Removed while it was being prepared: drop the preview too.
							evictThumbnail(resolved.id);
							releaseAttachmentBlob(resolved.id);
							continue;
						}
						const others = attachmentsRef.current.filter(
							(existing) => existing.id !== placeholder.id && existing.status !== "failed",
						);
						const error = attachmentBudgetError(others, resolved);
						if (error) {
							toast.warning("Attachment not added", error);
							evictThumbnail(resolved.id);
							releaseAttachmentBlob(resolved.id);
							setAttachmentState(
								attachmentsRef.current.filter((existing) => existing.id !== placeholder.id),
							);
							continue;
						}
						setAttachmentState(
							attachmentsRef.current.map((existing) =>
								existing.id === placeholder.id ? resolved : existing,
							),
						);
					} catch (e) {
						// The chip stays in place in the failed state and remains removable.
						setAttachmentState(
							attachmentsRef.current.map((existing) =>
								existing.id === placeholder.id
									? {
											...existing,
											status: "failed",
											error: e instanceof Error ? e.message : String(e),
										}
									: existing,
							),
						);
					}
				}
			} finally {
				setAttachBusy(false);
			}
		},
		[setAttachmentState],
	);

	const attachPaths = useCallback(
		async (paths: string[]) => {
			await loadAttachments(
				paths.map((path) => ({
					placeholder: preparingAttachment(
						path.split(/[/\\]/).pop() || path,
						pathKindHint(path),
						0,
						path,
					),
					load: () => attachmentFromPath(path),
				})),
			);
		},
		[loadAttachments],
	);

	const attachFiles = useCallback(
		async (files: File[]) => {
			await loadAttachments(
				files.map((file) => ({
					placeholder: preparingAttachment(file.name, pathKindHint(file.name), file.size),
					load: () => attachmentFromFile(file),
				})),
			);
		},
		[loadAttachments],
	);

	const pickFiles = useCallback(async () => {
		if (!("__TAURI_INTERNALS__" in window)) {
			fileInputRef.current?.click();
			return;
		}
		try {
			const selected = await openDialog({
				multiple: true,
				directory: false,
				title: "Attach files or images",
			});
			if (!selected) return;
			await attachPaths(Array.isArray(selected) ? selected : [selected]);
		} catch (e) {
			toast.error("Could not open file picker", e instanceof Error ? e.message : String(e));
		}
	}, [attachPaths]);

	// ---- Per-session draft isolation ----
	// Switching sessions stashes the current composer text under the old
	// session and restores the target session's draft, so half-written
	// messages don't leak across sessions (hermes-style draft migration).
	const sessionFile = useSessionStore((s) => s.sessionFile);
	const saveDraft = useDraftStore((s) => s.saveDraft);
	const takeDraft = useDraftStore((s) => s.takeDraft);
	const textRef = useRef(text);
	textRef.current = text;
	const composerSessionRef = useRef<string | null | undefined>(undefined);
	useEffect(() => {
		const prevSession = composerSessionRef.current;
		composerSessionRef.current = sessionFile ?? null;
		if (prevSession === undefined || prevSession === sessionFile) return;
		if (prevSession) {
			saveDraft(prevSession, textRef.current);
		}
		const restored = sessionFile ? takeDraft(sessionFile) : undefined;
		setText(restored ?? "");
		setAttachmentState([]);
	}, [sessionFile, saveDraft, takeDraft, setAttachmentState]);

	// ---- Auto-grow textarea ----
	useLayoutEffect(() => {
		const el = textareaRef.current;
		if (!el) return;
		el.style.height = "auto";
		el.style.height = `${el.scrollHeight}px`;
	}, [text]);

	// ---- Slash-command detection ----
	const slashMatch = useMemo(() => {
		const firstLine = text.split("\n")[0] ?? "";
		const m = /^\/([^\s]*)$/.exec(firstLine);
		if (!m) return null;
		return { query: m[1], start: 0, end: firstLine.length };
	}, [text]);

	const slashEntries = useMemo<SlashEntry[]>(() => {
		const builtins: SlashEntry[] = BUILTIN_COMMANDS.map((b) => ({
			name: b.name,
			description: b.description,
			source: "builtin" as const,
		}));
		const fromCli: SlashEntry[] = availableCommands.map((c) => ({
			name: c.name,
			description: c.description,
			source:
				c.source === "skill"
					? "skill"
					: c.source === "prompt"
						? "prompt"
						: "extension",
		}));
		const seen = new Set<string>();
		const merged: SlashEntry[] = [];
		for (const entry of [...builtins, ...fromCli]) {
			if (seen.has(entry.name)) continue;
			seen.add(entry.name);
			merged.push(entry);
		}
		return merged;
	}, [availableCommands]);

	const filteredSlash = useMemo(
		() => filterSlashEntries(slashEntries, slashMatch?.query ?? ""),
		[slashEntries, slashMatch],
	);

	useEffect(() => {
		setPaletteHighlight(0);
	}, [slashMatch?.query]);

	// ---- Autocomplete suggestions ----
	const autocompleteSuggestions = useMemo(() => {
		const commands = slashEntries.map((e) => `/${e.name}`);
		const queue = [...steering, ...followUp];
		return [...commands, ...queue];
	}, [slashEntries, steering, followUp]);

	const helpers: CommandHelpers = useMemo(
		() => ({
			openModelPicker: () =>
				window.dispatchEvent(new CustomEvent("a-coder:open-model-picker")),
			openSessionPicker: () =>
				window.dispatchEvent(new CustomEvent("a-coder:open-session-picker")),
			copyLastReply: async () => {
				const result = await rpc.getLastAssistantText();
				if (result.text) {
					await navigator.clipboard.writeText(result.text).catch(() => {});
				}
			},
			copyToClipboard: async (t) => {
				await navigator.clipboard.writeText(t).catch(() => {});
			},
			getCwd: () => cwd,
		}),
		[cwd],
	);

	// ---- set_editor_text listener ----
	useEffect(() => {
		const handler = (e: Event) => {
			const detail = (e as CustomEvent).detail as { text?: string; append?: boolean } | undefined;
			if (typeof detail?.text !== "string") return;
			const value = detail.text;
			// `append` keeps a half-written message (IDE AI actions add context
			// below it instead of replacing the draft).
			setText((current) =>
				detail.append && current.trim() ? `${current.trimEnd()}\n\n${value}` : value,
			);
			requestAnimationFrame(() => {
				const next = textareaRef.current?.value ?? "";
				setCursor(next.length);
				textareaRef.current?.focus();
			});
		};
		window.addEventListener("a-coder:set-editor-text", handler);
		return () => window.removeEventListener("a-coder:set-editor-text", handler);
	}, []);

	// ---- Send / abort ----
	/**
	 * Send a prompt through platform chat when it is the active pipeline. If the
	 * platform server turns out to be unreachable (the connection store flips to
	 * disconnected), fall through to the legacy engine RPC for this send.
	 */
	const promptThroughPipeline = async (message: string, images?: Parameters<typeof rpc.prompt>[1]) => {
		if (platformChatEnabled()) {
			try {
				await platformChatPrompt(message, images);
				return;
			} catch (error) {
				if (!platformUnavailable(error)) throw error;
			}
		}
		setIsStreaming(true);
		await rpc.prompt(message, images);
	};

	const handleSend = async (overrideText?: string) => {
		const sourceText = overrideText ?? text;
		const pending = overrideText === undefined ? attachments : [];
		if ((!sourceText.trim() && pending.length === 0) || !connected) return;
		const trimmed = sourceText.trim();
		setText("");
		if (overrideText === undefined) setAttachmentState([]);

		// Slash commands typed directly (no palette selection) get the same
		// routing as picking them from the popover: built-ins like /compact,
			// /model and /settings are wired here on the desktop — engine-side
			// prompt() only handles extension/skill commands and templates, so a
			// literal prompt("/compact") would go to the LLM as prose.
		if (trimmed.startsWith("/")) {
			triggerHaptic("submit");
			const action = routeCommand(trimmed, helpers);
			try {
				switch (action.kind) {
					case "rpc":
						await action.call();
						break;
					case "edit":
						setText(action.text);
						break;
					case "open":
						action.open();
						break;
				}
			} catch (e) {
				toast.error("Command failed", e instanceof Error ? e.message : String(e));
			}
			return;
		}

		triggerHaptic("submit");
		try {
			// Image payloads are read here, at send time, and released with the
			// prompt (see buildAttachmentPrompt).
			const payload = await buildAttachmentPrompt(sourceText, pending);
			const message = payload.text || "Please review the attached file(s).";
			const images = payload.images.length > 0 ? payload.images : undefined;
			await promptThroughPipeline(message, images);
			for (const attachment of pending) {
				evictThumbnail(attachment.id);
				releaseAttachmentBlob(attachment.id);
			}
		} catch (e) {
			setIsStreaming(false);
			setText(trimmed);
			setAttachmentState(pending);
			reportSendError("Failed to send message", e);
		}
	};

	const handleAbort = async () => {
		await abortRun();
	};

	// The Home surface submits through the same path as the composer: once the
	// chat view mounts, send the drafted task immediately instead of leaving it
	// parked in the editor.
	sendHandlerRef.current = handleSend;
	useEffect(() => {
		const handler = (event: Event) => {
			const detail = (event as CustomEvent).detail as { text?: string } | undefined;
			if (typeof detail?.text !== "string" || detail.text.trim() === "") return;
			setText(detail.text);
			void sendHandlerRef.current?.(detail.text);
		};
		window.addEventListener("a-coder:submit-message", handler);
		return () => window.removeEventListener("a-coder:submit-message", handler);
	}, []);

	const handleMic = async () => {
		if (transcribing || useVoiceCallStore.getState().active) return;
		// Stop -> transcribe -> submit or fill.
		if (recording && micRef.current) {
			const mic = micRef.current;
			micRef.current = null;
			setRecording(false);
			setTranscribing(true);
			let transcribed = "";
			try {
				const blob = await mic.stop();
				const voice = useSettingsStore.getState();
				const settings: VoiceSettings = {
					voiceSttProvider: voice.voiceSttProvider,
					voiceSttLocalModel: voice.voiceSttLocalModel,
					voiceSttBaseUrl: voice.voiceSttBaseUrl,
					voiceSttApiKey: voice.voiceSttApiKey,
					voiceSttModel: voice.voiceSttModel,
					voiceTtsProvider: voice.voiceTtsProvider,
					voiceTtsBaseUrl: voice.voiceTtsBaseUrl,
					voiceTtsApiKey: voice.voiceTtsApiKey,
					voiceTtsModel: voice.voiceTtsModel,
					voiceTtsVoice: voice.voiceTtsVoice,
				};
				transcribed = (await transcribe(blob, settings)).trim();
			} catch (e) {
				setTranscribing(false);
				toast.error("Voice transcription failed", e instanceof Error ? e.message : String(e));
				return;
			}
			setTranscribing(false);
			if (!transcribed) {
				toast.warning("No speech detected");
				return;
			}
			if (voiceAutoSubmit && connected) {
				const pending = attachmentsRef.current;
				setAttachmentState([]);
				setText("");
				triggerHaptic("submit");
				try {
					const payload = await buildAttachmentPrompt(transcribed, pending);
					const message = payload.text || transcribed;
					const images = payload.images.length > 0 ? payload.images : undefined;
					await promptThroughPipeline(message, images);
					for (const attachment of pending) {
						evictThumbnail(attachment.id);
						releaseAttachmentBlob(attachment.id);
					}
				} catch (e) {
					setIsStreaming(false);
					setAttachmentState(pending);
					reportSendError("Failed to send message", e);
				}
			} else {
				setText((prev) => (prev ? `${prev} ${transcribed}` : transcribed));
				textareaRef.current?.focus();
			}
			return;
		}
		// Start recording.
		if (!connected) return;
		try {
			const mic = await createMicRecorder();
			await mic.start();
			micRef.current = mic;
			setRecording(true);
		} catch (e) {
			toast.error("Microphone unavailable", e instanceof Error ? e.message : String(e));
		}
	};

	const selectSlashEntry = async (entry: SlashEntry) => {
		const fullText = `/${entry.name}`;
		const action = routeCommand(fullText, helpers);
		setText("");
		setFocused(true);
		switch (action.kind) {
			case "rpc":
				try {
					await action.call();
				} catch (e) {
					toast.error(action.label, e instanceof Error ? e.message : String(e));
				}
				return;
			case "edit":
				setText(action.text);
				return;
			case "open":
				action.open();
				return;
		}
	};

	const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
		// Popover keyboard handling.
		if (slashMatch && filteredSlash.length > 0) {
			if (e.key === "ArrowDown") {
				e.preventDefault();
				setPaletteHighlight((h) => (h + 1) % filteredSlash.length);
				return;
			}
			if (e.key === "ArrowUp") {
				e.preventDefault();
				setPaletteHighlight((h) => (h - 1 + filteredSlash.length) % filteredSlash.length);
				return;
			}
			if (e.key === "Enter" && !e.shiftKey) {
				e.preventDefault();
				const pick = filteredSlash[paletteHighlight];
				if (pick) {
					void selectSlashEntry(pick);
				}
				return;
			}
			if (e.key === "Escape") {
				e.preventDefault();
				setText("");
				return;
			}
		}

		// Ctrl/Cmd+G opens the external editor if configured.
		if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "g") {
			e.preventDefault();
			void openExternalEditor();
			return;
		}

		// Double-escape: dispatch a-coder:double-escape for other components.
		if (e.key === "Escape" && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
			// We let the first Escape fall through to close autocomplete/palette.
			// A second rapid Escape is handled by a separate listener below.
		}

		if (e.key === "Enter" && !e.shiftKey) {
			e.preventDefault();
			if (isStreaming) {
				void sendWhileStreaming(
					delivery === "queue" ? "followUp" : delivery === "send" ? "prompt" : "steer",
				);
			} else {
				void handleSend();
			}
		}
	};

	const openExternalEditor = async () => {
		try {
			const settings = (await rpc.getState()) as { externalEditor?: string } | undefined;
			const editor = settings?.externalEditor;
			if (!editor) {
				toast.warning("No external editor configured", "Set externalEditor in settings");
				return;
			}
			if (!cwd) {
				toast.warning("No project open");
				return;
			}
			const path = `${cwd}/.a-coder/composer-draft.md`;
			// Best-effort open in editor via Tauri shell.
			await rpc.openInEditor(path);
		} catch (e) {
			toast.error("External editor failed", e instanceof Error ? e.message : String(e));
		}
	};

	// ---- Attachments: paste, native drop, explorer drop, event bridge ----
	const handlePaste = useCallback(
		(e: ClipboardEvent) => {
			const files = Array.from(e.clipboardData?.files ?? []);
			if (files.length === 0) return;
			e.preventDefault();
			void attachFiles(files);
		},
		[attachFiles],
	);

	useEffect(() => {
		const el = composerRef.current;
		if (!el) return;
		el.addEventListener("paste", handlePaste);
		return () => el.removeEventListener("paste", handlePaste);
	}, [handlePaste]);

	// Tauri intercepts drags of OS files before the webview sees a DOM drop.
	// Its event carries real paths, so the composer can read them and still
	// show the drop target while the pointer is over the window.
	useEffect(() => {
		if (!("__TAURI_INTERNALS__" in window)) return;
		let unlisten: (() => void) | undefined;
		let disposed = false;
		void getCurrentWebview()
			.onDragDropEvent((event) => {
				const payload = event.payload;
				if (payload.type === "enter" || payload.type === "over") {
					setDragActive(true);
					return;
				}
				if (payload.type === "drop") {
					setDragActive(false);
					if (payload.paths.length > 0) void attachPaths(payload.paths);
					return;
				}
				setDragActive(false);
			})
			.then((fn) => {
				if (disposed) fn();
				else unlisten = fn;
			})
			.catch(() => {});
		return () => {
			disposed = true;
			unlisten?.();
		};
	}, [attachPaths]);

	// Browser/dev fallback and drags started inside the File Explorer panel.
	useEffect(() => {
		const hasAttachments = (event: DragEvent) => {
			const types = Array.from(event.dataTransfer?.types ?? []);
			return types.includes("Files") || types.includes(FILE_ATTACHMENT_MIME);
		};
		const onDragEnter = (event: DragEvent) => {
			if (!hasAttachments(event)) return;
			event.preventDefault();
			setDragActive(true);
		};
		const onDragOver = (event: DragEvent) => {
			if (!hasAttachments(event)) return;
			event.preventDefault();
			if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
			setDragActive(true);
		};
		const onDragLeave = (event: DragEvent) => {
			if (event.relatedTarget === null) setDragActive(false);
		};
		const onDrop = (event: DragEvent) => {
			if (!hasAttachments(event)) return;
			event.preventDefault();
			setDragActive(false);
			const path = event.dataTransfer?.getData(FILE_ATTACHMENT_MIME);
			if (path) void attachPaths([path]);
			const files = Array.from(event.dataTransfer?.files ?? []);
			if (files.length > 0) void attachFiles(files);
		};
		window.addEventListener("dragenter", onDragEnter);
		window.addEventListener("dragover", onDragOver);
		window.addEventListener("dragleave", onDragLeave);
		window.addEventListener("drop", onDrop);
		return () => {
			window.removeEventListener("dragenter", onDragEnter);
			window.removeEventListener("dragover", onDragOver);
			window.removeEventListener("dragleave", onDragLeave);
			window.removeEventListener("drop", onDrop);
		};
	}, [attachPaths, attachFiles]);

	useEffect(() => {
		const handler = (event: Event) => {
			const detail = (event as CustomEvent<{ paths?: unknown }>).detail;
			if (!Array.isArray(detail?.paths)) return;
			const paths = detail.paths.filter((path): path is string => typeof path === "string");
			if (paths.length > 0) void attachPaths(paths);
		};
		window.addEventListener("a-coder:attach-files", handler);
		return () => window.removeEventListener("a-coder:attach-files", handler);
	}, [attachPaths]);

	const chipRemoveRefs = useRef(new Map<string, HTMLButtonElement | null>());

	const removeAttachment = (id: string) => {
		const list = attachmentsRef.current;
		const index = list.findIndex((attachment) => attachment.id === id);
		const remaining = list.filter((attachment) => attachment.id !== id);
		evictThumbnail(id);
		releaseAttachmentBlob(id);
		chipRemoveRefs.current.delete(id);
		setAttachmentState(remaining);
		// Focus lands on the neighbouring chip, or the composer when it was the
		// last one, so keyboard removal never drops the reader out of the row.
		const neighbour = remaining[index] ?? remaining[index - 1];
		requestAnimationFrame(() => {
			if (neighbour) chipRemoveRefs.current.get(neighbour.id)?.focus();
			else textareaRef.current?.focus();
		});
	};

	const revealAttachment = (attachment: ComposerAttachment) => {
		if (!attachment.path) return;
		void rpc
			.revealInFileManager(attachment.path)
			.catch((e) => toast.error("Could not reveal file", e instanceof Error ? e.message : String(e)));
	};

	// ---- Review comments: attach a line comment as a composer card ----
	useEffect(() => {
		const handler = (event: Event) => {
			const detail = (event as CustomEvent<{ path?: string; line?: number; body?: string }>).detail;
			if (!detail || typeof detail.path !== "string" || typeof detail.body !== "string") return;
			const line = typeof detail.line === "number" ? detail.line : 0;
			const body = detail.body.trim();
			if (!body) return;
			const existing = attachmentsRef.current;
			if (
				existing.some(
					(item) =>
						item.kind === "comment" &&
						item.comment?.path === detail.path &&
						item.comment?.line === line &&
						item.comment?.body === body,
				)
			) {
				return;
			}
			const candidate = reviewCommentAttachment({ path: detail.path, line, body });
			const error = attachmentBudgetError(
				existing.filter((item) => item.status !== "failed"),
				candidate,
			);
			if (error) {
				toast.warning("Comment not attached", error);
				return;
			}
			if (existing.length >= MAX_COMPOSER_ATTACHMENTS) {
				toast.warning("Comment not attached", `At most ${MAX_COMPOSER_ATTACHMENTS} attachments are allowed per message.`);
				return;
			}
			setAttachmentState([...existing, candidate]);
			requestAnimationFrame(() => textareaRef.current?.focus());
		};
		window.addEventListener("a-coder:attach-review-comment", handler);
		return () => window.removeEventListener("a-coder:attach-review-comment", handler);
	}, [setAttachmentState]);

	// ---- Delivery mode persistence ----
	useEffect(() => {
		try {
			localStorage.setItem("a-coder-composer-delivery", delivery);
		} catch {
			// storage unavailable — mode simply does not persist
		}
	}, [delivery]);

	// ---- Sending while a turn is running ----
	const sendWhileStreaming = async (kind: "steer" | "followUp" | "prompt") => {
		if ((!text.trim() && attachmentsRef.current.length === 0) || !connected) return;
		const pending = attachmentsRef.current;
		const outgoing = text;
		setText("");
		setAttachmentState([]);
		triggerHaptic("submit");
		try {
			const payload = await buildAttachmentPrompt(outgoing, pending);
			const message = payload.text || "Please review the attached file(s).";
			const images = payload.images.length > 0 ? payload.images : undefined;
			if (platformChatEnabled()) {
				// Platform sessions inject or queue mid-session through the deliver API; a plain prompt while
				// streaming keeps the serial-turn behaviour.
				try {
					if (kind === "steer") await platformChatDeliver(message, "steer", images);
					else if (kind === "followUp") await platformChatDeliver(message, "followUp", images);
					else await platformChatPrompt(message, images);
				} catch (error) {
					if (!platformUnavailable(error)) throw error;
					// Server unreachable: this send falls back to the legacy engine mid-run commands.
					if (kind === "steer") await rpc.steer(message, images);
					else if (kind === "followUp") await rpc.followUp(message, images);
					else await rpc.prompt(message, images);
				}
			} else if (kind === "steer") await rpc.steer(message, images);
			else if (kind === "followUp") await rpc.followUp(message, images);
			else await rpc.prompt(message, images);
			for (const attachment of pending) {
				evictThumbnail(attachment.id);
				releaseAttachmentBlob(attachment.id);
			}
		} catch (e) {
			setAttachmentState(pending);
			reportSendError(
				kind === "steer" ? "Failed to steer" : kind === "followUp" ? "Failed to queue" : "Failed to send message",
				e,
			);
		}
	};

	// ---- Double-escape ----
	useEffect(() => {
		let lastEsc = 0;
		const handler = (e: KeyboardEvent) => {
			if (e.key !== "Escape") return;
			const now = Date.now();
			if (now - lastEsc < 400) {
				window.dispatchEvent(new CustomEvent("a-coder:double-escape"));
			}
			lastEsc = now;
		};
		window.addEventListener("keydown", handler);
		return () => window.removeEventListener("keydown", handler);
	}, []);

	return (
		<div ref={composerRef} data-tour-id="tour-composer" className="chat-composer relative shrink-0 pt-3 pb-5">
			<input
				ref={fileInputRef}
				type="file"
				multiple
				className="hidden"
				onChange={(event) => {
					const files = Array.from(event.target.files ?? []);
					event.target.value = "";
					if (files.length > 0) void attachFiles(files);
				}}
			/>
			{dragActive && (
				<div className="pointer-events-none fixed inset-0 z-[var(--z-modal)] flex items-center justify-center bg-pi-bg/55 p-8 backdrop-blur-sm">
					<div className="flex max-w-sm flex-col items-center gap-3 rounded-pi-2xl border border-pi-accent/40 bg-pi-surface-overlay px-8 py-7 text-center shadow-overlay">
						<span className="flex h-12 w-12 items-center justify-center rounded-full bg-pi-accent/15 text-pi-accent">
							<UploadCloud className="h-6 w-6" />
						</span>
						<div className="text-sm font-medium text-pi-text">Drop files to attach</div>
						<div className="text-2xs leading-relaxed text-pi-text-muted">
							Images, code, text, and PDFs. Up to 8 files; text is inlined, images are sent to the model.
						</div>
					</div>
				</div>
			)}
			<ExtensionWidgets placement="aboveEditor" />
			<QueuePanel
				onSend={(t) => {
					setText(t);
					textareaRef.current?.focus();
				}}
			/>

			<div className="chat-column relative">
				<div className="pi-composer-fade pointer-events-none absolute inset-x-0 -top-5 h-9 rounded-t-[22px]" />
				<ComposerBreadcrumb />
				<div
				className={`pi-glass pi-accent-edge group relative flex items-end gap-1.5 rounded-[14px] border p-1.5 pl-2 pr-2 transition-smooth ${
					focused
						? "border-transparent shadow-focus"
						: "border-pi-border/70 shadow-card hover:shadow-card-hover"
				}`}
			>
				<div className="relative min-w-0 flex-1">
					{attachments.some((attachment) => attachment.kind === "comment") && (
						<div className="flex flex-col gap-1.5 px-1 pb-1 pt-1.5">
							{attachments
								.filter((attachment) => attachment.kind === "comment" && attachment.comment)
								.map((attachment) => {
									const comment = attachment.comment!;
									return (
										<div
											key={attachment.id}
											className="flex items-start gap-2 rounded-pi-lg border border-pi-border bg-pi-accent-soft px-2.5 py-1.5"
										>
											<MessageSquare className="mt-0.5 h-3 w-3 shrink-0 text-pi-accent" />
											<div className="min-w-0 flex-1">
												<div className="truncate font-mono text-3xs text-pi-text-secondary">
													{comment.path} <span className="text-pi-accent">:{comment.line}</span>
												</div>
												<div className="mt-0.5 whitespace-pre-wrap text-2xs leading-snug text-pi-text">
													{comment.body}
												</div>
											</div>
											<button
												type="button"
												onClick={() => removeAttachment(attachment.id)}
												className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded text-pi-text-faint transition-hover hover:text-pi-text"
												aria-label="Remove comment"
												title="Remove comment"
											>
												<X className="h-3 w-3" />
											</button>
										</div>
									);
								})}
						</div>
					)}
					<CommandPalette
						open={!!slashMatch}
						query={slashMatch?.query ?? ""}
						entries={filteredSlash}
						highlight={paletteHighlight}
						onSelect={selectSlashEntry}
						onHighlight={setPaletteHighlight}
						onClose={() => setText("")}
					/>
					<Autocomplete
						text={text}
						cursor={cursor}
						suggestions={autocompleteSuggestions}
						onAccept={(replacement, newCursor) => {
							setText(replacement);
							setCursor(newCursor);
							textareaRef.current?.focus();
						}}
						onClose={() => textareaRef.current?.focus()}
					/>
					<textarea
						ref={textareaRef}
						className="max-h-48 min-h-[38px] w-full resize-none rounded-[10px] bg-transparent px-1.5 py-2 text-[13px] leading-relaxed text-pi-text placeholder:text-pi-text-faint focus:outline-none"
						placeholder={
							isStreaming
								? "Steer the agent…"
								: connected
									? "Ask A-Coder anything — type / for commands"
									: "Engine not connected"
						}
						value={text}
						onChange={(e) => {
							setText(e.target.value);
							setCursor(e.target.selectionStart ?? 0);
						}}
						onKeyDown={handleKeyDown}
						onFocus={() => setFocused(true)}
						onBlur={() => setFocused(false)}
						disabled={!connected}
						rows={1}
					/>
				</div>

				<Tip content="Attach files or images" placement="control">
					<Button
						variant="ghost"
						size="icon"
						icon={Paperclip}
						onClick={() => void pickFiles()}
						disabled={!connected || attachBusy}
						aria-label="Attach files or images"
						className="text-pi-text-faint hover-paint disabled:pointer-events-none"
					/>
				</Tip>
				{voiceEnabled && !isStreaming && !callActive && (
					<>
						<Tip content={recording ? "Stop recording" : "Voice input"} placement="control">
							<Button
								variant={recording ? "danger" : "ghost"}
								size="icon"
								icon={transcribing ? Loader2 : recording ? Square : Mic}
								loading={transcribing}
								onClick={() => void handleMic()}
								disabled={transcribing}
								aria-label={recording ? "Stop recording" : "Voice input"}
								className={`hover-paint disabled:pointer-events-none ${recording ? "animate-pulse" : "text-pi-text-faint"}`}
							/>
						</Tip>
						{connected && (
							<Tip content="Start voice call" placement="control">
								<Button
									variant="ghost"
									size="icon"
									icon={PhoneCall}
									onClick={() => void voiceCall.start()}
									aria-label="Start voice call"
									className="text-pi-text-faint hover-paint"
								/>
							</Tip>
						)}
					</>
				)}
				<ExtensionComposerSlot slot="controls" session={sessionFile ?? undefined} text={text} />
				<div
					className="flex shrink-0 items-center gap-px rounded-pi-md border border-pi-border bg-pi-surface p-0.5"
					role="group"
					aria-label="How Enter delivers while a turn is running"
				>
					{(
						[
							{ id: "send", label: "Send", icon: Send, title: "Send — Enter sends a new prompt" },
							{ id: "steer", label: "Steer", icon: Zap, title: "Steer — Enter steers the running reply" },
							{ id: "queue", label: "Queue", icon: Clock3, title: "Queue — Enter queues a follow-up message" },
						] as const
					).map(({ id, label, icon: Icon, title }) => {
						const active = delivery === id;
						return (
							<button
								key={id}
								type="button"
								title={title}
								aria-label={label}
								aria-pressed={active}
								onClick={() => {
									triggerHaptic("selection");
									setDelivery(id);
								}}
								className={`flex h-6 w-6 items-center justify-center rounded-pi-sm hover-paint focus-visible:shadow-focus focus-visible:outline-none ${
									active
										? "bg-pi-accent-soft text-pi-accent shadow-[inset_0_0_0_1px_var(--pi-border-strong)]"
										: "text-pi-text-muted hover:bg-pi-surface-raised hover:text-pi-text"
								}`}
							>
								<Icon className="h-3 w-3" />
							</button>
						);
					})}
				</div>
				{isStreaming || abortRequested ? (
					<Tip content={abortRequested ? "Stopping" : "Stop the turn"} placement="control">
						<Button
							variant="danger"
							size="icon"
							icon={Square}
							onClick={() => void handleAbort()}
							aria-label={abortRequested ? "Stopping…" : "Abort"}
							className="hover-paint"
						/>
					</Tip>
				) : (
					<Button
						variant="primary"
						size="icon"
						icon={connected ? CornerDownLeft : Loader2}
						onClick={() => void handleSend()}
						disabled={!canSend}
						aria-label="Send message"
						className="rounded-full hover-paint disabled:pointer-events-none"
					/>
				)}
			</div>

			{/* Attachments: specimen labels, not bubbles. Comment cards ride
			    inside the composer; files stay as labels below it. */}
			{attachments.some((attachment) => attachment.kind !== "comment") && (
				<div role="list" className="flex flex-wrap gap-2 px-1 pt-2">
					{attachments
						.filter((attachment) => attachment.kind !== "comment")
						.map((attachment) => (
							<div key={attachment.id} role="listitem" className="max-w-56">
								<AttachmentChip
									attachment={attachment}
									onRemove={(item) => removeAttachment(item.id)}
									onReveal={revealAttachment}
									removeButtonRef={(node) => {
										if (node) chipRemoveRefs.current.set(attachment.id, node);
									}}
								/>
							</div>
						))}
				</div>
			)}

			{/* Composer footer: turn-scoped controls, then keyboard hints. */}
			<div className="flex items-center justify-between gap-3 px-2 pt-1.5 text-3xs text-pi-text-faint">
				<div className="flex min-w-0 items-center gap-2">
					<ComposerPills />
					<ExtensionComposerSlot slot="footer" session={sessionFile ?? undefined} text={text} />
					<div className="hidden min-w-0 items-center gap-3 md:flex">
						<span className="flex items-center gap-1">
							<kbd className="rounded-pi-sm border border-pi-border bg-pi-surface px-1 font-mono text-4xs text-pi-text-muted">
								↵
							</kbd>
							{slashMatch
							? "select command"
							: isStreaming
								? delivery === "queue"
									? "queue"
									: delivery === "send"
										? "send"
										: "steer"
								: "send"}
						</span>
						<span className="flex items-center gap-1">
							<kbd className="rounded-pi-sm border border-pi-border bg-pi-surface px-1 font-mono text-4xs text-pi-text-muted">
								⇧↵
							</kbd>
							newline
						</span>
						{slashMatch && (
							<span className="flex items-center gap-1">
								<kbd className="rounded-pi-sm border border-pi-border bg-pi-surface px-1 font-mono text-4xs text-pi-text-muted">
									esc
								</kbd>
								cancel
							</span>
						)}
					</div>
				</div>
				<span className="shrink-0 font-mono uppercase tracking-wide opacity-70">
					{isStreaming ? `● ${streamingVerb.toLowerCase()}` : connected ? null : "offline"}
				</span>
			</div>
		</div>
			<ExtensionComposerSlot slot="below" session={sessionFile ?? undefined} text={text} />
			<ExtensionWidgets placement="belowEditor" />
		</div>
	);
}