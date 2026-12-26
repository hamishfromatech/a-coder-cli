import {
	Box,
	type Component,
	Container,
	getCapabilities,
	getImageDimensions,
	Image,
	imageFallback,
	Spacer,
	Text,
	type TUI,
	type TuiMouseDispatchResult,
	type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import type { ToolDefinition, ToolRenderContext } from "../../../core/extensions/types.ts";
import { createAllToolDefinitions, type ToolName } from "../../../core/tools/index.ts";
import { getTextOutput as getRenderedTextOutput } from "../../../core/tools/render-utils.ts";
import { formatPreviewResult } from "../../../core/tools/result-headline.ts";
import { getToolRendererOverride } from "../../../core/tools/tool-renderer-registry.ts";
import { formatDuration } from "../../../utils/duration.ts";
import { decodeImageForBlocks, type RawImage } from "../../../utils/image-blocks.ts";
import { convertToPng } from "../../../utils/image-convert.ts";
import { theme } from "../theme/theme.ts";
import { isBlinkVisible, subscribeBlink } from "./blink-clock.ts";
import { BlockImage } from "./block-image.ts";
import { keyHint, keyText } from "./keybinding-hints.ts";

type ToolBackground = "toolPendingBg" | "toolSuccessBg" | "toolErrorBg";

/** The card's own background, for transparent pixels in a block preview. */
function cardBackground(token: ToolBackground): readonly [number, number, number] {
	const ansi = theme.getBgAnsi(token);
	const rgb = /\x1b\[48;2;(\d+);(\d+);(\d+)m/.exec(ansi);
	return rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])] : [0, 0, 0];
}

export interface ToolExecutionOptions {
	showImages?: boolean;
	imageWidthCells?: number;
}

export class ToolExecutionComponent extends Container {
	private contentBox: Box;
	private contentText: Text;
	private selfRenderContainer: Container;
	private callRendererComponent?: Component;
	private resultRendererComponent?: Component;
	private rendererState: any = {};
	private imageComponents: Component[] = [];
	private imageSpacers: Spacer[] = [];
	private blockImageBitmaps: Map<number, RawImage> = new Map();
	private blockImagePending: Set<number> = new Set();
	private toolName: string;
	private toolCallId: string;
	private args: any;
	private expanded = false;
	private showImages: boolean;
	private imageWidthCells: number;
	private isPartial = true;
	private toolDefinition?: ToolDefinition<any, any>;
	private builtInToolDefinition?: ToolDefinition<any, any>;
	private ui: TUI;
	private cwd: string;
	private executionStarted = false;
	private executionStartedAt: number | undefined;
	private elapsedTimer: ReturnType<typeof setInterval> | undefined;
	private waitingPermission = false;
	private argsComplete = false;
	private result?: {
		content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
		isError: boolean;
		details?: any;
		durationMs?: number;
	};
	private convertedImages: Map<number, { data: string; mimeType: string }> = new Map();
	private hideComponent = false;
	private blinkUnsubscribe: (() => void) | undefined;

	constructor(
		toolName: string,
		toolCallId: string,
		args: any,
		options: ToolExecutionOptions = {},
		toolDefinition: ToolDefinition<any, any> | undefined,
		ui: TUI,
		cwd: string,
	) {
		super();
		this.toolName = toolName;
		this.toolCallId = toolCallId;
		this.args = args;
		this.toolDefinition = toolDefinition;
		this.builtInToolDefinition = createAllToolDefinitions(cwd)[toolName as ToolName];
		this.showImages = options.showImages ?? true;
		this.imageWidthCells = options.imageWidthCells ?? 60;
		this.ui = ui;
		this.cwd = cwd;

		this.addChild(new Spacer(1));

		// Always create all shell variants. contentBox is used for default renderer-based composition.
		// selfRenderContainer is used when the tool renders its own framing.
		// contentText is reserved for generic fallback rendering when no tool definition exists.
		this.contentBox = new Box(1, 1, (text: string) => theme.bg("toolPendingBg", text));
		this.contentText = new Text("", 1, 1, (text: string) => theme.bg("toolPendingBg", text));
		this.selfRenderContainer = new Container();

		if (this.hasRendererDefinition()) {
			this.addChild(this.getRenderShell() === "self" ? this.selfRenderContainer : this.contentBox);
		} else {
			this.addChild(this.contentText);
		}

		this.updateDisplay();
	}

	private getCallRenderer(): ToolDefinition<any, any>["renderCall"] | undefined {
		const override = getToolRendererOverride(this.toolName);
		if (override?.renderCall) return override.renderCall as ToolDefinition<any, any>["renderCall"];
		if (!this.builtInToolDefinition) {
			return this.toolDefinition?.renderCall;
		}
		if (!this.toolDefinition) {
			return this.builtInToolDefinition.renderCall;
		}
		return this.toolDefinition.renderCall ?? this.builtInToolDefinition.renderCall;
	}

	private getResultRenderer(): ToolDefinition<any, any>["renderResult"] | undefined {
		const override = getToolRendererOverride(this.toolName);
		if (override?.renderResult) return override.renderResult as ToolDefinition<any, any>["renderResult"];
		if (!this.builtInToolDefinition) {
			return this.toolDefinition?.renderResult;
		}
		if (!this.toolDefinition) {
			return this.builtInToolDefinition.renderResult;
		}
		return this.toolDefinition.renderResult ?? this.builtInToolDefinition.renderResult;
	}

	private hasRendererDefinition(): boolean {
		const override = getToolRendererOverride(this.toolName);
		if (override) return true;
		return this.builtInToolDefinition !== undefined || this.toolDefinition !== undefined;
	}

	private getRenderShell(): "default" | "self" {
		const override = getToolRendererOverride(this.toolName);
		if (override?.renderShell) return override.renderShell;
		if (!this.builtInToolDefinition) {
			return this.toolDefinition?.renderShell ?? "default";
		}
		if (!this.toolDefinition) {
			return this.builtInToolDefinition.renderShell ?? "default";
		}
		return this.toolDefinition.renderShell ?? this.builtInToolDefinition.renderShell ?? "default";
	}

	private getRenderContext(lastComponent: Component | undefined): ToolRenderContext {
		return {
			args: this.args,
			toolCallId: this.toolCallId,
			invalidate: () => {
				this.invalidate();
				this.ui.requestRender();
			},
			lastComponent,
			state: this.rendererState,
			cwd: this.cwd,
			ui: this.ui,
			executionStarted: this.executionStarted,
			argsComplete: this.argsComplete,
			isPartial: this.isPartial,
			expanded: this.expanded,
			showImages: this.showImages,
			isError: this.result?.isError ?? false,
			durationMs: this.result?.durationMs,
			outputPad: 1,
			keyText,
			keyHint,
		};
	}

	private createCallFallback(): Component {
		return new Text(theme.fg("toolTitle", theme.bold(this.toolName)), 0, 0);
	}

	/** One-line badge shown above the call renderer while awaiting approval. */
	private createWaitingBadge(): Component {
		return new Text(theme.fg("warning", "⏸ waiting for approval…"), 0, 0);
	}

	markWaitingPermission(): void {
		if (this.waitingPermission) return;
		this.waitingPermission = true;
		this.updateDisplay();
		this.ui.requestRender();
	}

	clearWaitingPermission(): void {
		if (!this.waitingPermission) return;
		this.waitingPermission = false;
		this.updateDisplay();
		this.ui.requestRender();
	}

	private createResultFallback(): Component | undefined {
		const output = this.getTextOutput();
		if (!output) {
			return undefined;
		}
		// Expanded shows everything; a still-running tool streams raw without
		// a settled headline.
		if (this.expanded || this.isRunning()) {
			return new Text(theme.fg("toolOutput", output), 0, 0);
		}
		// Collapsed settled MCP/extension fallback: outcome headline + small
		// preview instead of the raw output dump.
		const isError = this.isResultError();
		return new Text(formatPreviewResult(output.replace(/\r/g, "").split("\n"), isError, theme), 0, 0);
	}

	updateArgs(args: any): void {
		this.args = args;
		this.updateDisplay();
	}

	markExecutionStarted(): void {
		this.executionStarted = true;
		this.executionStartedAt = Date.now();
		// Start the shared blink clock so the status dot pulses while running.
		if (!this.blinkUnsubscribe) {
			this.blinkUnsubscribe = subscribeBlink(this.ui);
		}
		// A calm 1s tick keeps the elapsed readout moving even with reduced motion
		// (where the blink clock intentionally does not tick).
		if (!this.elapsedTimer) {
			this.elapsedTimer = setInterval(() => {
				if (this.isRunning()) this.ui.requestRender();
				else this.stopElapsedTimer();
			}, 1000);
			this.elapsedTimer.unref?.();
		}
		this.updateDisplay();
		this.ui.requestRender();
	}

	private stopElapsedTimer(): void {
		if (!this.elapsedTimer) return;
		clearInterval(this.elapsedTimer);
		this.elapsedTimer = undefined;
	}

	setArgsComplete(): void {
		this.argsComplete = true;
		this.updateDisplay();
		this.ui.requestRender();
	}

	updateResult(
		result: {
			content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
			details?: any;
			isError: boolean;
			durationMs?: number;
		},
		isPartial = false,
	): void {
		this.result = result;
		this.isPartial = isPartial;
		// Stop blinking once the tool has settled (non-partial result).
		if (!isPartial && this.blinkUnsubscribe) {
			this.blinkUnsubscribe();
			this.blinkUnsubscribe = undefined;
		}
		if (!isPartial) this.stopElapsedTimer();
		this.updateDisplay();
		this.maybeConvertImagesForKitty();
		this.maybeDecodeBlockImages();
	}

	private maybeConvertImagesForKitty(): void {
		const caps = getCapabilities();
		if (caps.images !== "kitty") return;
		if (!this.result) return;

		const imageBlocks = this.result.content.filter((c) => c.type === "image");
		for (let i = 0; i < imageBlocks.length; i++) {
			const img = imageBlocks[i];
			if (!img.data || !img.mimeType) continue;
			if (img.mimeType === "image/png") continue;
			if (this.convertedImages.has(i)) continue;

			const index = i;
			convertToPng(img.data, img.mimeType).then((converted) => {
				if (converted) {
					this.convertedImages.set(index, converted);
					this.updateDisplay();
					this.ui.requestRender();
				}
			});
		}
	}

	/** Decode images for the ANSI block fallback when the terminal has no
	 * Kitty/iTerm2 graphics protocol. Decoding happens once per image. */
	private maybeDecodeBlockImages(): void {
		if (getCapabilities().images || !this.showImages || !this.result) return;

		const imageBlocks = this.result.content.filter((c) => c.type === "image");
		for (let i = 0; i < imageBlocks.length; i++) {
			const img = imageBlocks[i];
			if (!img.data || !img.mimeType) continue;
			if (this.blockImageBitmaps.has(i) || this.blockImagePending.has(i)) continue;

			this.blockImagePending.add(i);
			void decodeImageForBlocks(img.data, img.mimeType)
				.then((bitmap) => {
					if (!bitmap || !this.showImages) return;
					this.blockImageBitmaps.set(i, bitmap);
					this.updateDisplay();
					this.ui.requestRender();
				})
				.finally(() => this.blockImagePending.delete(i));
		}
	}

	setExpanded(expanded: boolean): void {
		this.expanded = expanded;
		this.updateDisplay();
	}

	/** Per-card toggle (click / "expand most recent" key); a later global
	 * expansion flow simply overwrites it. */
	toggleExpanded(): void {
		this.expanded = !this.expanded;
		this.updateDisplay();
	}

	/**
	 * Click affordance: a left click on a collapsed card expands it; expanded
	 * cards ignore clicks so text selection stays comfortable.
	 */
	override handleMouse(event: TuiMouseEvent): TuiMouseDispatchResult | undefined {
		if (event.type !== "click" || event.button !== "left") return undefined;
		if (this.expanded) return undefined;
		this.toggleExpanded();
		return {
			handled: true,
			target: { component: this, originX: 0, originY: 0, width: event.width, height: event.height },
		};
	}

	setShowImages(show: boolean): void {
		this.showImages = show;
		this.updateDisplay();
		if (show) this.maybeDecodeBlockImages();
	}

	setImageWidthCells(width: number): void {
		this.imageWidthCells = Math.max(1, Math.floor(width));
		this.updateDisplay();
	}

	override invalidate(): void {
		super.invalidate();
		this.updateDisplay();
	}

	override render(width: number): string[] {
		if (this.hideComponent) {
			return [];
		}

		const lines: string[] = [];

		// Prepend a status dot line while running — the dot blinks via the shared clock.
		if (this.isRunning()) {
			const dotVisible = isBlinkVisible();
			const dot = dotVisible ? "●" : " ";
			const elapsedMs = this.executionStartedAt !== undefined ? Date.now() - this.executionStartedAt : 0;
			const elapsed = elapsedMs >= 1000 ? ` ${theme.fg("dim", `· ${formatDuration(elapsedMs)}`)}` : "";
			lines.push(`${theme.fg("accent", dot)} ${theme.fg("toolTitle", theme.bold(this.toolName))}${elapsed}`);
		}

		if (this.hasRendererDefinition() && this.getRenderShell() === "self") {
			const contentLines = this.selfRenderContainer.render(width);
			if (contentLines.length === 0 && this.imageComponents.length === 0) {
				return lines;
			}

			// Append in a loop: a tool that renders itself can produce hundreds of thousands of
			// wrapped lines, and spreading that many arguments exceeds V8's argument limit.
			if (contentLines.length > 0) {
				lines.push("");
				for (const line of contentLines) lines.push(line);
			}
			for (let i = 0; i < this.imageComponents.length; i++) {
				const spacer = this.imageSpacers[i];
				if (spacer) {
					for (const line of spacer.render(width)) lines.push(line);
				}
				const imageComponent = this.imageComponents[i];
				if (imageComponent) {
					for (const line of imageComponent.render(width)) lines.push(line);
				}
			}
			return lines;
		}

		const superLines = super.render(width);
		return [...lines, ...superLines];
	}

	private updateDisplay(): void {
		const verdictDecision = this.getVerdictDecision();
		const bgFn = this.isPartial
			? (text: string) => theme.bg("toolPendingBg", text)
			: this.isResultError() || verdictDecision === "escalate"
				? (text: string) => theme.bg("toolErrorBg", text)
				: verdictDecision === "verify_fresh_state"
					? (text: string) => theme.bg("toolPendingBg", text)
					: (text: string) => theme.bg("toolSuccessBg", text);

		let hasContent = false;
		this.hideComponent = false;
		if (this.hasRendererDefinition()) {
			const renderContainer = this.getRenderShell() === "self" ? this.selfRenderContainer : this.contentBox;
			if (renderContainer instanceof Box) {
				renderContainer.setBgFn(bgFn);
			}
			renderContainer.clear();

			// Waiting-approval badge: shown while the permission prompt is open
			// and the call has not started executing (easy-agent toolStatusStore
			// "waiting-permission" phase).
			if (this.waitingPermission && !this.result) {
				renderContainer.addChild(this.createWaitingBadge());
			}

			const callRenderer = this.getCallRenderer();
			if (!callRenderer) {
				renderContainer.addChild(this.createCallFallback());
				hasContent = true;
			} else {
				try {
					const component = callRenderer(this.args, theme, this.getRenderContext(this.callRendererComponent));
					this.callRendererComponent = component;
					renderContainer.addChild(component);
					hasContent = true;
				} catch {
					this.callRendererComponent = undefined;
					renderContainer.addChild(this.createCallFallback());
					hasContent = true;
				}
			}

			if (this.result) {
				const resultRenderer = this.getResultRenderer();
				if (!resultRenderer) {
					const component = this.createResultFallback();
					if (component) {
						renderContainer.addChild(component);
						hasContent = true;
					}
				} else {
					try {
						const component = resultRenderer(
							{ content: this.result.content as any, details: this.result.details },
							{ expanded: this.expanded, isPartial: this.isPartial },
							theme,
							this.getRenderContext(this.resultRendererComponent),
						);
						this.resultRendererComponent = component;
						renderContainer.addChild(component);
						hasContent = true;
					} catch {
						this.resultRendererComponent = undefined;
						const component = this.createResultFallback();
						if (component) {
							renderContainer.addChild(component);
							hasContent = true;
						}
					}
				}
			}
		} else {
			this.contentText.setCustomBgFn(bgFn);
			this.contentText.setText(this.formatToolExecution());
			hasContent = true;
		}

		for (const img of this.imageComponents) {
			this.removeChild(img);
		}
		this.imageComponents = [];
		for (const spacer of this.imageSpacers) {
			this.removeChild(spacer);
		}
		this.imageSpacers = [];

		if (this.result) {
			const imageBlocks = this.result.content.filter((c) => c.type === "image");
			const caps = getCapabilities();
			for (let i = 0; i < imageBlocks.length; i++) {
				const img = imageBlocks[i];
				if (!this.showImages || !img.data || !img.mimeType) continue;

				let imageComponent: Component | undefined;
				if (caps.images) {
					const converted = this.convertedImages.get(i);
					const imageData = converted?.data ?? img.data;
					const imageMimeType = converted?.mimeType ?? img.mimeType;
					if (caps.images === "kitty" && imageMimeType !== "image/png") continue;
					imageComponent = new Image(
						imageData,
						imageMimeType,
						{ fallbackColor: (s: string) => theme.fg("toolOutput", s) },
						{ maxWidthCells: this.imageWidthCells },
					);
				} else {
					const bitmap = this.blockImageBitmaps.get(i);
					const dimensions = img.data ? getImageDimensions(img.data, img.mimeType) : undefined;
					if (bitmap) {
						const preview = new Container();
						const background = cardBackground(
							this.isPartial ? "toolPendingBg" : this.isResultError() ? "toolErrorBg" : "toolSuccessBg",
						);
						preview.addChild(new BlockImage(bitmap, this.imageWidthCells, this.expanded ? 30 : 12, background));
						const size = dimensions ? ` · ${dimensions.widthPx}×${dimensions.heightPx}` : "";
						const hint = this.expanded
							? "block preview · expanded · /image saves"
							: "block preview · click expands · /image saves";
						preview.addChild(new Text(theme.fg("dim", `${img.mimeType}${size} · ${hint}`), 1, 0));
						imageComponent = preview;
					} else {
						imageComponent = new Text(
							theme.fg("toolOutput", imageFallback(img.mimeType, dimensions ?? undefined)),
							0,
							0,
						);
					}
				}

				if (imageComponent) {
					const spacer = new Spacer(1);
					this.addChild(spacer);
					this.imageSpacers.push(spacer);
					this.imageComponents.push(imageComponent);
					this.addChild(imageComponent);
				}
			}
		}

		if (this.hasRendererDefinition() && !hasContent && this.imageComponents.length === 0) {
			this.hideComponent = true;
		}
	}

	private isResultError(): boolean {
		if (this.result?.isError) return true;
		const details = this.result?.details as { ok?: unknown; error?: unknown } | undefined;
		return details?.ok === false || (typeof details?.error === "string" && details.error.length > 0);
	}

	private getVerdictDecision(): string | undefined {
		if (this.toolName !== "computer") return undefined;
		const details = this.result?.details as { verdict?: { decision?: unknown } } | undefined;
		const decision = details?.verdict?.decision;
		return typeof decision === "string" ? decision : undefined;
	}

	private getTextOutput(): string {
		return getRenderedTextOutput(this.result, this.showImages);
	}

	private formatToolExecution(): string {
		let text = theme.fg("toolTitle", theme.bold(this.toolName));
		const expanded = this.expanded || this.isRunning();
		if (expanded) {
			const content = JSON.stringify(this.args, null, 2);
			if (content) {
				text += `\n\n${content}`;
			}
		}
		const output = this.getTextOutput();
		if (output) {
			text += expanded
				? `\n${output}`
				: formatPreviewResult(output.replace(/\r/g, "").split("\n"), this.isResultError(), theme);
		}
		return text;
	}

	/**
	 * Clean up renderer state (e.g. store subscriptions from tool renderers).
	 * Called when this component is removed from the chat.
	 */
	dispose(): void {
		this.stopElapsedTimer();
		if (this.blinkUnsubscribe) {
			this.blinkUnsubscribe();
			this.blinkUnsubscribe = undefined;
		}
		const state = this.rendererState as { progressComponent?: { dispose?: () => void } };
		if (state?.progressComponent?.dispose) {
			state.progressComponent.dispose();
		}
	}

	/** The tool name for this execution (e.g. "bash", "read"). */
	getToolName(): string {
		return this.toolName;
	}

	/** The args passed to this tool call. */
	getArgs(): Record<string, unknown> {
		return this.args;
	}

	/** True when the tool is still executing (partial result, no final result yet). */
	isRunning(): boolean {
		return this.isPartial && this.executionStarted && !this.result?.isError;
	}

	/** True when the tool finished (success or error), false while still running. */
	isCompleted(): boolean {
		return !this.isRunning();
	}
}
