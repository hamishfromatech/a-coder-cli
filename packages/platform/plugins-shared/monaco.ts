// Shared Monaco helpers for plugin web facets and desktop editors: language mapping, CSS token colors, theme setup
// and web-worker lookup (the host installs the worker factory under a global symbol at startup).

import * as monaco from "monaco-editor";
import { FILE_ATTACHMENT_MIME } from "./files.ts";
import { languageForPath, tokenColor, tokenColorAlpha } from "./monaco-colors.ts";

export { FILE_ATTACHMENT_MIME, languageForPath, tokenColor, tokenColorAlpha };

const WORKER_FACTORY_KEY = Symbol.for("acoder.monaco.get-worker");
type WorkerFactory = (label: string) => Worker;

export function getMonacoWorker(label: string): Worker {
	const factory = (globalThis as { [WORKER_FACTORY_KEY]?: unknown })[WORKER_FACTORY_KEY];
	if (typeof factory === "function") return (factory as WorkerFactory)(label);
	throw new Error("Monaco worker factory is not registered in this host");
}

let registered = false;

export function ensureMonacoTheme(): string {
	if (registered) return "a-coder-dark";
	try {
		monaco.editor.defineTheme("a-coder-dark", {
			base: "vs-dark",
			inherit: true,
			rules: [],
			colors: {
				"editor.background": tokenColor("--pi-bg", "#16181d"),
				"editor.foreground": tokenColor("--pi-text", "#d6dbe4"),
				"editorLineNumber.foreground": tokenColor("--pi-text-faint", "#4b5058"),
				"editorGutter.background": tokenColor("--pi-bg", "#16181d"),
				"editor.lineHighlightBackground": tokenColorAlpha("--pi-accent", 0.1, "#4f7dd9"),
				"editorCursor.foreground": tokenColor("--pi-accent", "#4f7dd9"),
				"editorIndentGuide.background1": tokenColor("--pi-border", "#2a2e35"),
				"editor.selectionBackground": tokenColorAlpha("--pi-accent", 0.25, "#4f7dd9"),
				"diffEditor.insertedTextBackground": tokenColorAlpha("--pi-success", 0.18, "#2ea043"),
				"diffEditor.removedTextBackground": tokenColorAlpha("--pi-error", 0.18, "#f85149"),
			},
		});
		registered = true;
	} catch {
		return "vs-dark";
	}
	return "a-coder-dark";
}
