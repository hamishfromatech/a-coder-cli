import { describe, expect, it, vi } from "vitest";
import { createInlineCompletionProvider, toInlineCompletions, type CompletionModel } from "../../../../packages/platform/plugins/ide/fim/inline-completion-provider.ts";

/** A model with the caret at the end of `lineText`. Pass `lines` to exercise which line
 *  the provider reads; without it every line reports `lineText`.
 *
 * `getLineContent`, `getOffsetAt` and the position's column must agree, or the prefix guard
 * measures a caret that is not where the text says it is — which is exactly how this fixture
 * would let a broken provider pass. */
function scene(lineText: string, options: { language?: string; lineNumber?: number; lines?: string[] } = {}) {
	const offset = lineText.length;
	const lineNumber = options.lineNumber ?? 1;
	const model: CompletionModel = {
		getValue: () => lineText,
		getLanguageId: () => options.language ?? "typescript",
		getLineContent: (target: number) => options.lines?.[target - 1] ?? lineText,
		getOffsetAt: () => offset,
	};
	// Columns are 1-based, so a caret after N characters sits in column N + 1.
	return { model, position: { lineNumber, column: offset + 1 } };
}

/** Debounce is covered in the controller's suite; here it is zero so a test can just await. */
function makeProvider(enabled = true, selectionIsEmpty = true) {
	const transport = vi.fn(async () => ({ text: " = 42;" }));
	const provider = createInlineCompletionProvider({
		isEnabled: () => enabled,
		transport,
		debounceMs: 0,
		selectionIsEmpty: () => selectionIsEmpty,
	});
	return { provider, transport };
}

describe("provideInlineCompletions", () => {
	it("returns nothing when completions are switched off", async () => {
		const { provider, transport } = makeProvider(false);
		const { model, position } = scene("const x");
		const result = await provider.provideInlineCompletions(model, position);
		expect(result).toBeUndefined();
		expect(transport).not.toHaveBeenCalled();
	});

	it("returns nothing for a language that is not code", async () => {
		const { provider, transport } = makeProvider();
		const { model, position } = scene('{ "name":', { language: "json" });
		const result = await provider.provideInlineCompletions(model, position);
		expect(result).toBeUndefined();
		expect(transport).not.toHaveBeenCalled();
	});

	it("returns nothing while characters are selected", async () => {
		const { provider, transport } = makeProvider(true, false); // selection is non-empty
		const { model, position } = scene("const x = 1;");
		const result = await provider.provideInlineCompletions(model, position);
		expect(result).toBeUndefined();
		expect(transport).not.toHaveBeenCalled();
	});

	it("returns ghost text when everything checks out", async () => {
		const { provider } = makeProvider();
		const { model, position } = scene("  const value");
		const result = await provider.provideInlineCompletions(model, position);
		expect(result?.items).toHaveLength(1);
		expect(result?.items[0]!.insertText).toBe(" = 42;");
		expect(provider.shownCount()).toBe(1);
	});

	it("suppresses word suggestions so they do not compete with ghost text", async () => {
		const { provider } = makeProvider();
		const { model, position } = scene("  const value");
		const result = await provider.provideInlineCompletions(model, position);
		expect(result?.suppressSuggestions).toBe(true);
	});

	it("counts nothing when the engine has no completion for the position", async () => {
		const transport = vi.fn(async () => ({ text: undefined }));
		const provider = createInlineCompletionProvider({ isEnabled: () => true, transport, debounceMs: 0 });
		const { model, position } = scene("  const");
		const result = await provider.provideInlineCompletions(model, position);
		expect(result).toBeUndefined();
		expect(provider.shownCount()).toBe(0);
	});

	it("inserts at the caret's line, not at the top of the document", async () => {
		const { provider } = makeProvider();
		// Line 30 in a real editor; the range must carry it there rather than defaulting.
		const { model, position } = scene("  const value", { lineNumber: 30 });
		const completions = await provider.provideInlineCompletions(model, position);

		expect(completions?.items[0]!.range.startLineNumber).toBe(30);
		expect(completions?.items[0]!.range.endColumn).toBe(position.column);
	});

	it("reads the prefix from the caret's own line, not the first one", async () => {
		const { provider } = makeProvider();
		// Caret is on line 2. A provider that reads line 1 for every position would see a
		// two-character prefix here and silently decline every completion after a newline.
		const { model, position } = scene("def f():", { lineNumber: 2, lines: ["import os", "    if x >"] });
		const result = await provider.provideInlineCompletions(model, position);

		expect(result).toBeDefined(); // the guard sees "    if x >" (long enough), not "import os"
	});

	it("passes the model text and caret offset through to the engine", async () => {
		type SentRequest = { text: string; cursorOffset: number; requestToken?: string };
		const sentRequests: SentRequest[] = [];
		const transport = vi.fn(async (request: SentRequest) => {
			sentRequests.push(request);
			return { text: "" };
		});
		const provider = createInlineCompletionProvider({ isEnabled: () => true, transport, debounceMs: 0 });
		const { model, position } = scene("  const value");
		await provider.provideInlineCompletions(model, position);

		const sent = sentRequests[0]!;
		expect(sent.text).toBe("  const value");
		expect(sent.cursorOffset).toBe("  const value".length);
		expect(sent.requestToken).toBeTruthy();
	});
});

describe("toInlineCompletions", () => {
	/** A position that is not line 1, column 1: a range that ignores the caret would put
	 *  every completion at the top of the document. */
	const elsewhere = { lineNumber: 42, column: 7 };

	it("collapses the insertion to the caret's own position", () => {
		const completions = toInlineCompletions("x", elsewhere);
		expect(completions?.items[0]!.range).toEqual({
			startLineNumber: 42,
			startColumn: 7,
			endLineNumber: 42,
			endColumn: 7,
		});
	});

	it("returns undefined for empty text", () => {
		expect(toInlineCompletions(undefined, elsewhere)).toBeUndefined();
		expect(toInlineCompletions("", elsewhere)).toBeUndefined();
	});
});
