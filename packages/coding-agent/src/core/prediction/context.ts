/**
 * Turn a cursor position into FIM prefix/suffix, and refuse to complete where
 * that would be wrong.
 *
 * The guard exists because FIM is unguarded continuation: the model will happily
 * finish an open string literal, close an unterminated comment, or emit a stray
 * import line. Every check below costs one pass over the text before the cursor
 * and buys "we stayed silent rather than inserting garbage into your file".
 */

/** Quote characters that can leave the cursor inside a string literal. */
const STRING_DELIMITERS = new Set(['"', "'", "`"]);

export interface fimContextResult {
	ok: true;
	prefix: string;
	suffix: string;
}

export type fimContextRejection = "inside-string" | "inside-comment" | "too-small";

export function rejectFimContext(reason: fimContextRejection): { ok: false; reason: fimContextRejection } {
	return { ok: false, reason };
}

/** State of the lexer at a given offset into the text. */
interface lexState {
	inBlockComment: boolean;
	inLineComment: boolean;
	stringDelimiter?: string;
}

/**
 * Lex `text` up to `end`, ignoring lines after it. One pass, so a quote opened on
 * an earlier line (a template literal) and a block comment opened far above are
 * both detected — a per-line scan misses both.
 */
function lexUpTo(text: string, end: number): lexState {
	const state: lexState = { inBlockComment: false, inLineComment: false };
	let i = 0;
	for (; i < end && i < text.length; i++) {
		const char = text[i]!;

		if (state.inLineComment) {
			if (char === "\n") state.inLineComment = false;
			continue;
		}

		if (state.stringDelimiter) {
			const delimiter = state.stringDelimiter;
			if (char === "\\") {
				i++; // skip the escaped character
				continue;
			}
			// Double and single quoted strings cannot legally span lines, so treat a
			// newline as terminating them rather than swallowing the rest of the file.
			if (char === "\n" && delimiter !== "`") {
				state.stringDelimiter = undefined;
				continue;
			}
			if (char === delimiter) state.stringDelimiter = undefined;
			continue;
		}

		if (state.inBlockComment) {
			if (char === "*" && text[i + 1] === "/") {
				state.inBlockComment = false;
				i++;
			}
			continue;
		}

		if (char === "/" && text[i + 1] === "/") {
			state.inLineComment = true;
			i++;
			continue;
		}
		if (char === "/" && text[i + 1] === "*") {
			state.inBlockComment = true;
			i++;
			continue;
		}

		if (STRING_DELIMITERS.has(char)) state.stringDelimiter = char;
	}
	return state;
}

/**
 * Derive prefix/suffix for a completion at `cursorIndex`, or reject the position.
 *
 * The prefix is everything up to and including the cursor, capped at `prefixLimit`
 * characters on a line boundary; the suffix is the rest of the file from the cursor
 * onward, capped at `suffixLimit` so a huge file does not blow the context window.
 */
export function buildFimContext(
	text: string,
	cursorIndex: number,
	options: { prefixLimit?: number; suffixLimit?: number } = {},
): fimContextResult | ReturnType<typeof rejectFimContext> {
	const end = Math.max(0, Math.min(cursorIndex, text.length));
	if (end === 0) return rejectFimContext("too-small");

	const state = lexUpTo(text, end);
	if (state.inBlockComment || state.inLineComment) return rejectFimContext("inside-comment");
	if (state.stringDelimiter) return rejectFimContext("inside-string");

	// The prefix is everything up to the cursor, and it is the expensive half of a request:
	// an open buffer is not something to send on every keystroke. Cap it at `limit` characters,
	// but cut on a line boundary rather than mid-word — a character offset can land between the
	// two halves of a surrogate pair, and a lone surrogate is sent as U+FFFD.
	const prefixLimit = options.prefixLimit ?? DEFAULT_FIM_PREFIX_LIMIT;
	// Only trim when there is something to trim. Without this guard a short file still lost its
	// first line, because the search for a boundary starts at index 0 when nothing needs cutting.
	let prefixStart = 0;
	if (end > prefixLimit) {
		const firstBreak = text.indexOf("\n", end - prefixLimit);
		prefixStart = firstBreak === -1 ? end - prefixLimit : firstBreak + 1;
	}
	const prefix = text.slice(prefixStart, end);
	if (prefix.trim() === "") return rejectFimContext("too-small");

	const suffixLimit = options.suffixLimit ?? 2_000;
	// Take the window first, then adjust it: slicing with a relative length against absolute
	// offsets silently yields an empty string, which is the sort of bug that looks like a model
	// problem rather than an indexing one.
	const suffix = text.slice(end, end + suffixLimit);
	return { ok: true, prefix, suffix: dropHalfSurrogateTail(suffix) };
}

/** Characters kept in the prefix. Long enough for a function's worth of context; short
 *  enough that a two-megabyte buffer does not turn every keystroke into a two-megabyte POST. */
const DEFAULT_FIM_PREFIX_LIMIT = 32_000;

/** Drop one code unit when the cut left a half-pair behind, so no lone surrogate is sent. */
function dropHalfSurrogateTail(window: string): string {
	if (window.length < 2) return window;
	const last = window.charCodeAt(window.length - 1);
	// A high surrogate at the end can only be the first half of a pair whose other half lies
	// past the cut, and models render that as U+FFFD.
	if (last >= 0xd800 && last <= 0xdbff) return window.slice(0, -1);
	return window;
}
