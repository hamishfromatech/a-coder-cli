/**
 * The inline completions provider that turns a caret into ghost text.
 *
 * Three responsibilities, kept separate from the request machinery in
 * `prediction-controller.ts` so neither needs Monaco to be testable:
 *
 *  1. Decide whether this position is worth asking about (cheap and synchronous).
 *  2. Hand the work to the controller, which owns debouncing and staleness.
 *  3. Map a returned string into an `InlineCompletions` value Monaco can render.
 *
 * Insertion is deliberately a *collapsed* range at the caret: FIM models generate what
 * comes after the cursor, so the model has already seen the word being typed and there
 * is nothing to replace. Replacing text would need a prefix-match guarantee we do not
 * have from a server that may cut the suffix mid-token.
 *
 * The `model`/`position` parameters are intentionally untyped: Monaco's published type
 * root does not export inline completion types (see monaco-inline-types.ts), and pulling
 * in the editor module for values would make this file untestable outside a browser.
 */

import { canRequestCompletions } from "./language-gating.ts";
import type { CompletionCache } from "./completion-cache.ts";
import { createPredictionController, type PredictionController } from "./prediction-controller.ts";
import type { InlineCompletions } from "./monaco-inline-types.ts";

export interface InlineCompletionProviderOptions {
	/** Read at call time, so a settings change takes effect without re-registering. */
	isEnabled: () => boolean;
	transport: (request: { text: string; cursorOffset: number; requestToken?: string }) => Promise<{ text?: string } | null>;
	cancel?: (requestToken: string) => Promise<unknown> | void;
	/** Idle time before a request; a getter is read on every schedule so the settings
	 *  page's debounce value applies to an editor that is already open. */
	debounceMs: number | (() => number);
	/** Optional completion cache, consulted after the debounce and before any round trip. */
	cache?: CompletionCache;
	/** Model and budget for the cache key; undefined until the engine has reported them. */
	cacheScope?: () => { model: string; maxTokens: number } | undefined;
	/**
	 * Whether the current selection is empty. Monaco hands a provider only a model and a
	 * position, and neither exposes a selection — that lives on the editor — so this has to
	 * come from whoever holds the editor instance. Defaults to "empty" so an absent answer
	 * never suppresses completions.
	 */
	selectionIsEmpty?: () => boolean;
}

/**
 * Monaco's own cancellation token, imported for types only.
 *
 * A provider gets one per request; ignoring it means an abandoned completion keeps running on
 * the server after the editor has given up on it. `import type` erases at build time, so this
 * costs the test suite no browser bundle — but using Monaco's declaration rather than a local
 * copy means a renamed member fails here instead of silently never cancelling.
 */
import type { CancellationToken } from "monaco-editor";

export interface InlineCompletionProvider {
	/**
	 * Positions and names follow Monaco's callback order — model, position, context, token.
	 *
	 * `context` is typed as `unknown` rather than copied from Monaco: it carries trigger hints
	 * we do not act on, and mirroring its shape would put another invented interface between us
	 * and the build. The parameter order itself is load-bearing; swapping two of these makes the
	 * provider silently receive the wrong object.
	 */
	provideInlineCompletions(
		model: CompletionModel,
		position: CompletionPosition,
		_context?: unknown,
		token?: CancellationToken,
	): Promise<InlineCompletions | undefined>;
	/**
	 * Monaco requires this name and calls it when a shown completion is dropped. We hold no
	 * per-completion resources — the text was already inserted by then — so this is a no-op
	 * kept because the interface demands it, not an option.
	 */
	disposeInlineCompletions(): void;
	/** Our own teardown: cancels anything in flight. Called when the editor unmounts. */
	dispose(): void;
	/** Completions actually handed to the editor, not requests sent. */
	shownCount(): number;
}

/**
 * The parts of `monaco.ITextModel` this file reads, mirroring the real signatures.
 *
 * Method names must be Monaco's own. This interface was written from memory and used
 * `getLineAt(position)` — a method that exists on `AbstractText`, not on the model,
 * so every provider call threw `model.getLineAt is not a function`. Monaco caught it and
 * logged "Unexpected external error" rather than failing visibly, which made the feature
 * look merely quiet. The test fixture below now implements this same signature, so a
 * renamed method here fails in one place instead of two.
 */
export interface CompletionModel {
	getValue(): string;
	getLanguageId(): string;
	/** Text of the given line, no trailing newline. `lineNumber` is 1-based. */
	getLineContent(lineNumber: number): string;
	getOffsetAt(position: unknown): number;
}

/** The parts of `monaco.Position` this file reads. Line and column are both 1-based,
 *  matching Monaco's model coordinates — the insert range is built from them directly. */
export interface CompletionPosition {
	lineNumber: number;
	column: number;
}


export function createInlineCompletionProvider(options: InlineCompletionProviderOptions): InlineCompletionProvider {
	const controller: PredictionController = createPredictionController({
		transport: options.transport,
		debounceMs: options.debounceMs,
		cancel: options.cancel,
		...(options.cache ? { cache: options.cache } : {}),
		...(options.cacheScope ? { cacheScope: options.cacheScope } : {}),
	});

	let shown = 0;

	return {
		async provideInlineCompletions(
			model: CompletionModel,
			position: CompletionPosition,
			_context?: unknown,
			token?: CancellationToken,
		): Promise<InlineCompletions | undefined> {
			if (!options.isEnabled()) return undefined;

			// If Monaco abandons this request, abandon the fetch too instead of paying for a
			// completion nobody will ever show.
			const unregister = token?.onCancellationRequested(() => controller.cancel());

			const lineTextBeforeCaret = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
			const selectionIsEmpty = options.selectionIsEmpty?.() ?? true;
			if (!canRequestCompletions(model.getLanguageId(), selectionIsEmpty, lineTextBeforeCaret)) {
				return undefined;
			}

			try {
				const text = await controller.request(
					model.getValue(),
					model.getOffsetAt(position),
					model.getLanguageId(),
				);
				// A cancelled request produces no ghost text, and a late result must not be
				// shown either: the caret has moved on by definition.
				if (token?.isCancellationRequested === true) return undefined;
				const completions = toInlineCompletions(text, position);
				if (!completions) return undefined;
				shown += 1;
				return completions;
			} finally {
				unregister?.dispose();
			}
		},

		dispose(): void {
			controller.cancel();
		},

		disposeInlineCompletions(): void {
			// No per-completion resources are held, so there is nothing to release.
		},

		shownCount(): number {
			return shown;
		},
	};
}

/**
 * Convert sanitized completion text into something Monaco will render as ghost text.
 *
 * The range must be built from the caret's own position. A fixed range would make every
 * completion insert at line 1 regardless of where the user typed, which is file corruption,
 * not a UX bug — so this function takes the position and never has a default for it.
 */
export function toInlineCompletions(
	text: string | undefined,
	position: CompletionPosition,
): InlineCompletions | undefined {
	if (text === undefined || text.length === 0) return undefined;
	return {
		// Collapsed at the caret: pure insertion, nothing replaced.
		items: [{ insertText: text, range: collapseAt(position) }],
		// Word-based suggestions compete with ghost text at the same position, and
		// IntelliSense's own list is a worse answer to "what comes next".
		suppressSuggestions: true,
	};
}

/** A zero-width range at `position`; Monaco inserts at it rather than replacing. */
function collapseAt(position: CompletionPosition) {
	return {
		startLineNumber: position.lineNumber,
		startColumn: position.column,
		endLineNumber: position.lineNumber,
		endColumn: position.column,
	};
}