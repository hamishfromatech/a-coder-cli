import type { AssistantMessage } from "@earendil-works/pi-ai";

import { type Component, Container, Markdown, type MarkdownTheme, Spacer, Text } from "@earendil-works/pi-tui";

import type { MarkdownTransformer } from "../../../core/extensions/types.ts";
import { getMarkdownTheme, theme } from "../theme/theme.ts";
import { createMarkdownTransform } from "./markdown-transform.ts";
import { formatMessageTimestamp } from "./message-time.ts";

const OSC133_ZONE_START = "\x1b]133;A\x07";
const OSC133_ZONE_END = "\x1b]133;B\x07";
const OSC133_ZONE_FINAL = "\x1b]133;C\x07";

/** Throttle window for streaming updates (~33fps). Coalesces rapid
 * updateContent calls so Markdown re-parsing doesn't run on every token. */
const STREAM_THROTTLE_MS = 30;

/**
 * Component that renders a complete assistant message
 */
export class AssistantMessageComponent extends Container {
	private contentContainer: Container;
	private hideThinkingBlock: boolean;
	private markdownTheme: MarkdownTheme;
	private hiddenThinkingLabel: string;
	private outputPad: number;
	private markdownTransformers: readonly MarkdownTransformer[];
	private lastMessage?: AssistantMessage;
	private hasToolCalls = false;
	/** Fold this message's thinking trace (easy-agent hidePastThinking: only the latest round shows). */
	private foldPastThinking = false;
	/** True while this component renders the message currently being streamed. */
	private isStreaming = false;
	/** Pending message waiting for the throttle timer to flush. */
	private pendingMessage?: AssistantMessage;
	/** Active throttle timer, or undefined if no flush is scheduled. */
	private flushTimer?: ReturnType<typeof setTimeout>;

	constructor(
		message?: AssistantMessage,
		hideThinkingBlock = false,
		markdownTheme: MarkdownTheme = getMarkdownTheme(),
		hiddenThinkingLabel = "Thinking...",
		outputPad = 1,
		markdownTransformers: readonly MarkdownTransformer[] = [],
	) {
		super();

		this.hideThinkingBlock = hideThinkingBlock;
		this.markdownTheme = markdownTheme;
		this.hiddenThinkingLabel = hiddenThinkingLabel;
		this.outputPad = outputPad;
		this.markdownTransformers = markdownTransformers;

		// Container for text/thinking content
		this.contentContainer = new Container();
		this.addChild(this.contentContainer);

		if (message) {
			this.updateContent(message);
		}
	}

	/** Cancel any pending throttled update. Call before discarding the component. */
	dispose(): void {
		if (this.flushTimer) {
			clearTimeout(this.flushTimer);
			this.flushTimer = undefined;
		}
		this.pendingMessage = undefined;
	}

	override invalidate(): void {
		super.invalidate();
		if (this.lastMessage) {
			this.applyUpdate(this.lastMessage);
		}
	}

	setHideThinkingBlock(hide: boolean): void {
		this.hideThinkingBlock = hide;
		if (this.lastMessage) {
			this.applyUpdate(this.lastMessage);
		}
	}

	/** The message this component currently renders (undefined before the first update). */
	getMessage(): AssistantMessage | undefined {
		return this.lastMessage;
	}

	isFolded(): boolean {
		return this.foldPastThinking;
	}

	setFoldPastThinking(fold: boolean): void {
		if (this.foldPastThinking === fold) return;
		this.foldPastThinking = fold;
		if (this.lastMessage) {
			this.applyUpdate(this.lastMessage);
		}
	}

	setHiddenThinkingLabel(label: string): void {
		this.hiddenThinkingLabel = label;
		if (this.lastMessage) {
			this.applyUpdate(this.lastMessage);
		}
	}

	setOutputPad(padding: number): void {
		this.outputPad = padding;
		if (this.lastMessage) {
			this.applyUpdate(this.lastMessage);
		}
	}

	override render(width: number): string[] {
		const lines = [...super.render(width)];
		if (this.hasToolCalls || lines.length === 0) {
			return lines;
		}

		lines[0] = OSC133_ZONE_START + lines[0];
		lines[lines.length - 1] = OSC133_ZONE_END + OSC133_ZONE_FINAL + lines[lines.length - 1];
		return lines;
	}

	/**
	 * Update the message content. During streaming, calls are throttled to
	 * STREAM_THROTTLE_MS so Markdown re-parsing doesn't run on every token.
	 * Use flush() to force an immediate update (e.g. on message_end).
	 */
	updateContent(message: AssistantMessage, isStreaming = this.isStreaming): void {
		this.isStreaming = isStreaming;
		this.pendingMessage = message;
		if (this.flushTimer) return;
		this.flushTimer = setTimeout(() => {
			this.flushTimer = undefined;
			if (this.pendingMessage) {
				this.applyUpdate(this.pendingMessage);
			}
		}, STREAM_THROTTLE_MS);
	}

	/** Force any pending throttled update to apply immediately. */
	flush(): void {
		if (this.flushTimer) {
			clearTimeout(this.flushTimer);
			this.flushTimer = undefined;
		}
		if (this.pendingMessage) {
			this.applyUpdate(this.pendingMessage);
			this.pendingMessage = undefined;
		}
	}

	private applyUpdate(message: AssistantMessage): void {
		this.lastMessage = message;

		// Clear content container
		this.contentContainer.clear();

		const hasToolCalls = message.content.some((c) => c.type === "toolCall");
		this.hasToolCalls = hasToolCalls;
		const hasText = message.content.some((c) => c.type === "text" && c.text.trim());
		const hasThinking = message.content.some((c) => c.type === "thinking" && c.thinking.trim());
		const showsThinking =
			hasThinking && (this.hideThinkingBlock ? this.hiddenThinkingLabel.trim().length > 0 : !this.foldPastThinking);
		const showsStopMessage =
			message.stopReason === "length" ||
			(!hasToolCalls && (message.stopReason === "aborted" || message.stopReason === "error"));
		const timestamp = formatMessageTimestamp(message.timestamp);
		const showTimestamp = Boolean(timestamp) && (hasText || showsThinking || hasToolCalls || showsStopMessage);

		// Spacers are added lazily, right before the next visible content block. This puts a blank
		// line before the first visible block and after each visible thinking run that is followed
		// by more visible content, while hidden thinking runs without a label contribute nothing.
		// The timestamp takes that leading slot when present, so it sits directly above the body.
		let needsSpacer = true;
		if (showTimestamp) {
			this.contentContainer.addChild(new Spacer(1));
			this.contentContainer.addChild(new Text(theme.fg("muted", timestamp), this.outputPad, 0));
			needsSpacer = false;
		}
		const addVisibleChild = (child: Component) => {
			if (needsSpacer) {
				this.contentContainer.addChild(new Spacer(1));
				needsSpacer = false;
			}
			this.contentContainer.addChild(child);
		};

		// Render content in order
		for (let i = 0; i < message.content.length; i++) {
			const content = message.content[i];
			if (content.type === "text" && content.text.trim()) {
				// Assistant text messages with no background - trim the text
				// Set paddingY=0 to avoid extra spacing before tool executions
				addVisibleChild(
					new Markdown(content.text.trim(), this.outputPad, 0, this.markdownTheme, undefined, {
						transform: createMarkdownTransform("assistant", this.isStreaming, this.markdownTransformers),
					}),
				);
			} else if (content.type === "thinking" && content.thinking.trim()) {
				const hasVisibleContentAfter = message.content
					.slice(i + 1)
					.some((c) => (c.type === "text" && c.text.trim()) || (c.type === "thinking" && c.thinking.trim()));

				if (this.hideThinkingBlock) {
					// A hidden run with an empty label renders nothing, including no spacing.
					if (!this.hiddenThinkingLabel.trim()) continue;
					// Show static thinking label when hidden
					this.contentContainer.addChild(
						new Text(theme.italic(theme.fg("thinkingText", this.hiddenThinkingLabel)), this.outputPad, 0),
					);
					if (hasVisibleContentAfter) {
						this.contentContainer.addChild(new Spacer(1));
					}
				} else if (this.foldPastThinking) {
				} else {
					// Thinking traces in thinkingText color, italic
					this.contentContainer.addChild(
						new Markdown(
							content.thinking.trim(),

							this.outputPad,
							0,
							this.markdownTheme,
							{
								color: (text: string) => theme.fg("thinkingText", text),
								italic: true,
							},
							{
								transform: createMarkdownTransform(
									"assistant-thinking",
									this.isStreaming,
									this.markdownTransformers,
								),
							},
						),
					);
					if (hasVisibleContentAfter) {
						this.contentContainer.addChild(new Spacer(1));
					}
				}
			}
		}

		// Check if incomplete/failed - show after partial content.
		// For aborted/error tool calls, tool execution components show the error.
		// Length stops can happen before a tool call is complete, so surface them here too.
		if (message.stopReason === "length") {
			this.contentContainer.addChild(new Spacer(1));
			this.contentContainer.addChild(
				new Text(theme.fg("error", "Response was truncated before completion."), this.outputPad, 0),
			);
		} else if (!hasToolCalls) {
			if (message.stopReason === "aborted") {
				const abortMessage =
					message.errorMessage && message.errorMessage !== "Request was aborted"
						? message.errorMessage
						: "Operation aborted";
				this.contentContainer.addChild(new Spacer(1));
				this.contentContainer.addChild(new Text(theme.fg("error", abortMessage), this.outputPad, 0));
			} else if (message.stopReason === "error") {
				const errorMsg = message.errorMessage || "Unknown error";
				this.contentContainer.addChild(new Spacer(1));
				this.contentContainer.addChild(new Text(theme.fg("error", `Error: ${errorMsg}`), this.outputPad, 0));
			}
		}
	}
}
