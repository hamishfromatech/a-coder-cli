/**
 * Reasoning (chain-of-thought) presentation rules.
 *
 * Capture lives in the engine (`ThinkingContent.startedAt/completedAt`); this
 * module only decides what the transcript says about a block and which blocks
 * are worth a row. Kept free of React so the rules are unit-testable.
 */

export const THINKING_LABEL = "Thinking";
export const THOUGHT_LABEL = "Thought";
export const THOUGHT_BRIEFLY_LABEL = "Thought briefly";
export const REDACTED_REASONING_LABEL = "Reasoning hidden by provider";

export interface ReasoningPart {
	type: "thinking";
	thinking: string;
	redacted?: boolean;
	startedAt?: number;
	completedAt?: number;
}

export interface AssistantToolCallPart {
	type: "toolCall";
	id?: string;
	name: string;
	arguments: Record<string, unknown>;
}

export type AssistantTimelineItem =
	| { kind: "text"; key: string; text: string }
	| { kind: "reasoning"; key: string; part: ReasoningPart }
	| { kind: "tool"; key: string; toolCall: AssistantToolCallPart };

/** The text a row may show. A redacted block's placeholder is provider
 *  bookkeeping, not reasoning the user can read, so it never becomes a body. */
export function reasoningText(part: ReasoningPart): string {
	if (part.redacted === true) return "";
	return part.thinking ?? "";
}

/**
 * A reasoning block with no visible text is noise: providers stream empty
 * thinking headers, and encrypted-only reasoning carries none at all. A
 * redacted block is the exception — it earns one quiet row saying so.
 */
export function shouldRenderReasoning(part: ReasoningPart): boolean {
	if (part.redacted === true) return true;
	return reasoningText(part).trim().length > 0;
}

export function reasoningDurationMs(part: ReasoningPart): number | undefined {
	const { startedAt, completedAt } = part;
	if (typeof startedAt !== "number" || typeof completedAt !== "number") return undefined;
	const duration = completedAt - startedAt;
	if (!Number.isFinite(duration) || duration < 0) return undefined;
	return duration;
}

/**
 * Label rules:
 * - live: "Thinking", or "Thinking for 12s" once timing exists — the row
 *   counts up, so a long pass reads as work in progress
 * - completed with timing: "Thought for 12s" / "1m 8s", or "Thought briefly"
 *   under half a second (durations are rounded to whole seconds)
 * - completed without timing (older sessions, aborted streams): "Thought"
 * - redacted: one quiet row that names the cause
 */
/** "12s" / "1m 8s" / "2m" — the duration a reasoning row reports. */
export function formatReasoningDuration(durationMs: number): string {
	const totalSeconds = Math.max(0, Math.round(durationMs / 1000));
	if (totalSeconds < 60) return `${totalSeconds}s`;
	const minutes = Math.floor(totalSeconds / 60);
	const seconds = totalSeconds % 60;
	return seconds === 0 ? `${minutes}m` : `${minutes}m ${seconds}s`;
}

export function reasoningLabel(part: ReasoningPart, live: boolean): string {
	if (part.redacted === true) return REDACTED_REASONING_LABEL;
	const duration = reasoningDurationMs(part);
	if (live) {
		// While the block is still open the row counts up, so a long reasoning
		// pass reads as work in progress rather than a static "Thinking".
		if (duration !== undefined) return `Thinking for ${formatReasoningDuration(duration)}`;
		return THINKING_LABEL;
	}
	if (duration === undefined) return THOUGHT_LABEL;
	if (duration < 500) return THOUGHT_BRIEFLY_LABEL;
	return `Thought for ${formatReasoningDuration(duration)}`;
}

/**
 * Flatten a message's content into rows in source order. Consecutive text
 * parts stay one prose row (providers split text arbitrarily); every thinking
 * block and tool call gets its own row, so reasoning interleaves with the work
 * it explains instead of being gathered at the top of the message.
 */
export function buildAssistantTimeline(
	content: readonly unknown[],
	options: { showReasoning: boolean },
): AssistantTimelineItem[] {
	const items: AssistantTimelineItem[] = [];
	let textRun: { index: number; text: string } | null = null;

	const flushText = () => {
		if (!textRun) return;
		const { index, text } = textRun;
		textRun = null;
		if (text.trim().length > 0) items.push({ kind: "text", key: `text:${index}`, text });
	};

	content.forEach((raw, index) => {
		const part = raw as { type?: string } | null;
		if (part?.type === "text") {
			const text = (part as { text?: string }).text ?? "";
			if (textRun) textRun.text += text;
			else textRun = { index, text };
			return;
		}
		flushText();
		if (part?.type === "thinking") {
			const reasoning = part as ReasoningPart;
			if (!options.showReasoning || !shouldRenderReasoning(reasoning)) return;
			items.push({ kind: "reasoning", key: `thinking:${index}`, part: reasoning });
			return;
		}
		if (part?.type === "toolCall") {
			items.push({ kind: "tool", key: `tool:${index}`, toolCall: part as AssistantToolCallPart });
		}
	});
	flushText();

	return items;
}
