/**
 * One cumulative diffusion chunk, expressed as progress for an append-only
 * stream.
 *
 * Inception Labs' diffusion models (`diffusing: true`) stream their
 * intermediate denoising steps: every chunk carries the full text so far and
 * may rewrite earlier words. The assistant-message protocol is delta-based, so
 * a step is either the suffix it appended or a rewrite that replaces the block
 * text.
 */
export interface CumulativeContentUpdate {
	/** Appended suffix when the text only grew; empty string on a rewrite. */
	delta: string;
	/** True when the new text is not an extension of the previous text. */
	replace: boolean;
	/** False when the chunk left the text unchanged. */
	changed: boolean;
}

/** Compare two cumulative texts and describe the stream-visible change. */
export function resolveCumulativeContent(previous: string, next: string): CumulativeContentUpdate {
	if (next === previous) return { delta: "", replace: false, changed: false };
	if (next.startsWith(previous)) {
		return { delta: next.slice(previous.length), replace: false, changed: true };
	}
	return { delta: "", replace: true, changed: true };
}
