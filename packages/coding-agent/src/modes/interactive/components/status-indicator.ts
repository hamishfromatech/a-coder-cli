import { type Component, isReducedMotion, Loader, type TUI, truncateToWidth } from "@earendil-works/pi-tui";
import type { CompactionProgressPhase } from "../../../core/compaction/index.ts";
import type { WorkingIndicatorOptions } from "../../../core/extensions/index.ts";
import { formatDuration } from "../../../utils/duration.ts";
import { theme } from "../theme/theme.ts";
import { CountdownTimer } from "./countdown-timer.ts";
import { keyText } from "./keybinding-hints.ts";

const SHIMMER_STEP_MS = 100;
const SHIMMER_HALF_WIDTH = 1; // 3-char shimmer window
const REST_PADDING = 10; // ticks the shimmer rests off each side

/** Apply a right-to-left shimmer sweep across plain text. */
function applyShimmer(text: string): string {
	// Reduced motion: solid accent, no sweep.
	if (isReducedMotion()) {
		return `${theme.getFgAnsi("accent")}${text}\x1b[39m`;
	}
	const len = text.length;
	if (len === 0) return text;

	const baseColor = theme.getFgAnsi("accent");
	const shimmerColor = theme.getFgAnsi("text"); // lighter accent
	const reset = "\x1b[39m";

	const tick = Math.floor(Date.now() / SHIMMER_STEP_MS);
	const cycleLength = len + REST_PADDING * 2;
	const glimmerIndex = len + REST_PADDING - (tick % cycleLength);
	const start = glimmerIndex - SHIMMER_HALF_WIDTH;
	const endExcl = glimmerIndex + SHIMMER_HALF_WIDTH + 1;

	// Shimmer is off-screen (resting): solid base color.
	if (start >= len || endExcl <= 0) return `${baseColor}${text}${reset}`;

	const s = Math.max(0, start);
	const e = Math.min(len, endExcl);
	return `${baseColor}${text.slice(0, s)}${shimmerColor}${text.slice(s, e)}${baseColor}${text.slice(e)}${reset}`;
}

export type StatusIndicatorKind = "working" | "retry" | "compaction" | "branchSummary";

export class StatusIndicator extends Loader {
	readonly kind: StatusIndicatorKind;

	constructor(
		kind: StatusIndicatorKind,
		ui: TUI,
		spinnerColorFn: (str: string) => string,
		messageColorFn: (str: string) => string,
		message: string,
		indicator?: WorkingIndicatorOptions,
	) {
		super(ui, spinnerColorFn, messageColorFn, message, indicator);
		this.kind = kind;
	}

	/** Single-line indicator content for embedding in an editor border. */
	renderInBorder(width: number): string {
		const line = super.render(width + 2)[1] ?? "";
		return truncateToWidth(line.startsWith(" ") ? line.slice(1).trimEnd() : line.trimEnd(), width, "");
	}

	/** Spinner-only content for tight editor borders. */
	renderSpinnerInBorder(width: number): string {
		return truncateToWidth(this.getRenderedIndicator(), width, "");
	}

	dispose(): void {
		this.stop();
	}
}

export class WorkingStatusIndicator extends StatusIndicator {
	private elapsedTimer: NodeJS.Timeout | undefined;
	private startTime = Date.now();
	private baseMessage: string;
	private interruptKey: string;

	constructor(ui: TUI, message: string, indicator?: WorkingIndicatorOptions) {
		super(
			"working",
			ui,
			(spinner) => theme.fg("accent", spinner),
			(text) => applyShimmer(text),
			message,
			indicator,
		);
		this.baseMessage = message;
		this.interruptKey = keyText("app.interrupt");
		this.startElapsedTimer();
	}

	private startElapsedTimer(): void {
		this.elapsedTimer = setInterval(() => {
			this.refreshHint();
		}, 1000);
	}

	private refreshHint(): void {
		const ms = Date.now() - this.startTime;
		const prefix = ms >= 1000 ? `${formatDuration(ms)} · ` : "";
		const hint = `(${prefix}${this.interruptKey} to interrupt)`;
		super.setMessage(`${this.baseMessage}  ${hint}`);
	}

	override setMessage(message: string): void {
		this.baseMessage = message;
		this.refreshHint();
	}

	override dispose(): void {
		if (this.elapsedTimer) {
			clearInterval(this.elapsedTimer);
			this.elapsedTimer = undefined;
		}
		super.dispose();
	}
}

export class RetryStatusIndicator extends StatusIndicator {
	private countdown: CountdownTimer | undefined;

	constructor(ui: TUI, attempt: number, maxAttempts: number, delayMs: number) {
		const retryMessage = (seconds: number) =>
			`Retrying (${attempt}/${maxAttempts}) in ${seconds}s... (${keyText("app.interrupt")} to cancel)`;
		super(
			"retry",
			ui,
			(spinner) => theme.fg("warning", spinner),
			(text) => theme.fg("muted", text),
			retryMessage(Math.ceil(delayMs / 1000)),
		);
		this.countdown = new CountdownTimer(
			delayMs,
			ui,
			(seconds) => {
				this.setMessage(retryMessage(seconds));
			},
			() => {
				this.countdown = undefined;
			},
		);
	}

	override dispose(): void {
		this.countdown?.dispose();
		this.countdown = undefined;
		super.dispose();
	}
}

export type CompactionStatusReason = "manual" | "threshold" | "overflow";

const COMPACTION_BAR_WIDTH = 10;
const COMPACTION_PHASES: Record<
	CompactionProgressPhase,
	{ label: string; start: number; end: number; expectedMs: number }
> = {
	preparing: { label: "preparing", start: 0.02, end: 0.04, expectedMs: 800 },
	ledger: { label: "state", start: 0.04, end: 0.16, expectedMs: 6000 },
	summarizing: { label: "history", start: 0.18, end: 0.8, expectedMs: 30000 },
	turn: { label: "turn", start: 0.8, end: 0.88, expectedMs: 8000 },
	finalizing: { label: "checkpoint", start: 0.9, end: 0.97, expectedMs: 3000 },
};

export class CompactionStatusIndicator extends StatusIndicator {
	private readonly reason: CompactionStatusReason;
	private readonly startedAt = Date.now();
	private phase: CompactionProgressPhase = "preparing";
	private phaseStartedAt = Date.now();
	private progress = COMPACTION_PHASES.preparing.start;
	private ticker: NodeJS.Timeout | undefined;

	constructor(ui: TUI, reason: CompactionStatusReason) {
		super(
			"compaction",
			ui,
			(spinner) => theme.fg("accent", spinner),
			(text) => text,
			"",
		);
		this.reason = reason;
		this.renderMessage();
		this.ticker = setInterval(() => this.tick(), 200);
	}

	/** Move the bar to the start of a compaction phase. */
	setProgress(phase: CompactionProgressPhase): void {
		if (phase === this.phase) return;
		const config = COMPACTION_PHASES[phase];
		this.phase = phase;
		this.phaseStartedAt = Date.now();
		this.progress = Math.max(this.progress, config.start);
		this.renderMessage();
	}

	private tick(): void {
		const config = COMPACTION_PHASES[this.phase];
		const elapsed = Date.now() - this.phaseStartedAt;
		const t = Math.min(1, elapsed / config.expectedMs);
		const eased = 1 - (1 - t) ** 3;
		this.progress = Math.max(this.progress, config.start + (config.end - config.start) * eased);
		this.renderMessage();
	}

	private renderMessage(): void {
		const config = COMPACTION_PHASES[this.phase];
		const base =
			this.reason === "manual"
				? "Compacting"
				: this.reason === "overflow"
					? "Overflow compaction"
					: "Auto-compaction";
		const label = `${base} · ${config.label}`;
		const percent = Math.round(this.progress * 100);
		const filled =
			this.progress <= 0
				? 0
				: Math.max(1, Math.min(COMPACTION_BAR_WIDTH, Math.ceil(this.progress * COMPACTION_BAR_WIDTH)));
		const bar = `${theme.fg("accent", "█".repeat(filled))}${theme.fg("dim", "░".repeat(COMPACTION_BAR_WIDTH - filled))}`;
		const elapsedMs = Date.now() - this.startedAt;
		const elapsed = elapsedMs >= 1000 ? `${formatDuration(elapsedMs)} · ` : "";
		const interruptKey = keyText("app.interrupt");
		const hint = `${elapsed}${interruptKey ? `${interruptKey} ` : ""}to cancel`;
		super.setMessage(
			`${theme.fg("muted", label)}  ${bar} ${theme.fg("muted", `${percent}%`)}  ${theme.fg("dim", `(${hint})`)}`,
		);
	}

	override dispose(): void {
		if (this.ticker) {
			clearInterval(this.ticker);
			this.ticker = undefined;
		}
		super.dispose();
	}
}

export class BranchSummaryStatusIndicator extends StatusIndicator {
	constructor(ui: TUI) {
		super(
			"branchSummary",
			ui,
			(spinner) => theme.fg("accent", spinner),
			(text) => theme.fg("muted", text),
			`Summarizing branch... (${keyText("app.interrupt")} to cancel)`,
		);
	}
}

export class IdleStatus implements Component {
	invalidate(): void {
		// No cached state to invalidate.
	}

	render(width: number): string[] {
		const emptyLine = " ".repeat(width);
		return [emptyLine, emptyLine];
	}
}
