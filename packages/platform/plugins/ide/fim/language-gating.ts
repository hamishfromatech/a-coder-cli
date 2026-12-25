/**
 * Which editors get inline completions.
 *
 * FIM is unguarded continuation: it does not know what the file it is editing is for.
 * A completion in a TypeScript function is usually a helpful second line of code; the
 * same engine asked to finish a JSON config or a README will invent plausible-looking
 * content that no one wants and no linter will catch. The allowlist below is the guard
 * rail, so widening it is a one-line change plus a thought about each language added.
 */

/** Languages where completing code is expected. Data formats and prose are not. */
export const COMPLETION_LANGUAGES: readonly string[] = [
	"typescript",
	"javascript",
	"type",
	"tsx",
	"jsx",
	"python",
	"rust",
	"go",
	"java",
	"kotlin",
	"csharp",
	"cpp",
	"c",
	"objective-c",
	"php",
	"ruby",
	"swift",
	"dart",
	"elixir",
	"haskell",
	"lua",
	"perl",
	"r",
	"scala",
	"zig",
	"solidity",
	"shell",
	"sql",
];

export function supportsInlineCompletions(languageId: string | undefined): boolean {
	if (!languageId) return false;
	return COMPLETION_LANGUAGES.includes(languageId);
}

/** Fewer than this many characters on the line before the caret is not a completion.
 *  Skipping cheaply avoids spending a round trip to be told "too-small". */
export const MIN_PREFIX_CHARS = 3;

/** Is this caret position worth a request? Cheap checks first; all synchronous. */
export function canRequestCompletions(
	languageId: string | undefined,
	selectionIsEmpty: boolean,
	lineTextBeforeCaret: string,
): boolean {
	if (!supportsInlineCompletions(languageId)) return false;
	// A selection is an explicit edit intent; ghost text over it is noise.
	if (!selectionIsEmpty) return false;
	return lineTextBeforeCaret.trimStart().length >= MIN_PREFIX_CHARS;
}
