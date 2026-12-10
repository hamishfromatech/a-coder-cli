/**
 * The small slice of Monaco's inline completions contract this app depends on.
 *
 * Why local instead of imported: `monaco-editor` 0.57 ships a type root that re-exports
 * a curated list (`editor`, `languages`, `Position`, `Range`, …) and that list does not
 * include `InlineCompletions` or `InlineCompletionsProvider`. Neither is reachable as
 * `monaco.InlineCompletions`, `monaco.editor.InlineCompletions`, or by a deep import —
 * all three were checked against the installed package. So the registration site casts
 * once, and the shapes we actually rely on live here.
 *
 * The fields below mirror Monaco's documented behaviour; if they ever change meaning,
 * this file is where that has to be noticed.
 */

/** A position in a model: 1-based line and column. */
export interface IRange {
	readonly startLineNumber: number;
	readonly startColumn: number;
	readonly endLineNumber: number;
	readonly endColumn: number;
}

export interface InlineCompletionItem {
	/** Text to insert. A collapsed range means pure insertion at the caret. */
	insertText: string;
	range: IRange;
}

export interface InlineCompletions {
	items: readonly InlineCompletionItem[];
	/** Hide word-based suggestions while this ghost text is showing. */
	suppressSuggestions?: boolean;
}
