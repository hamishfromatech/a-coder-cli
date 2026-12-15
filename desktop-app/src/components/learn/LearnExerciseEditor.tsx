/**
 * The editor inside an exercise card.
 *
 * A textarea until you click it, Monaco afterwards. The transcript is virtualised and can hold
 * several exercises; creating an editor for each on mount would pay for models, workers and
 * tokenizers nobody has looked at yet, so the instance is created on first focus and disposed on
 * unmount. Anything shorter-lived would leak an editor per scroll.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import * as monaco from "monaco-editor";

import { ensureMonacoTheme } from "../../lib/monaco-theme.ts";
import { monacoLanguageOf } from "../tool-renderers/learn-card-helpers";

interface Props {
	value: string;
	onChange: (next: string) => void;
	language: string;
	/** Screen-reader label; the editor itself has no visible label. */
	label: string;
}

/** Monaco needs a worker factory; the IDE registers one for the whole app, and this keeps the
 *  exercise editor working when it is the first Monaco surface mounted in the session. */
function ensureMonacoEnvironment(): void {
	const globalScope = globalThis as unknown as { MonacoEnvironment?: { getWorker?: unknown } };
	if (globalScope.MonacoEnvironment?.getWorker) return;
	import("../../lib/monaco-workers.ts")
		.then(({ getMonacoWorker }) => {
			globalScope.MonacoEnvironment = { getWorker: (_id: string, label: string) => getMonacoWorker(label) };
		})
		.catch(() => undefined);
}

export function LearnExerciseEditor({ value, onChange, language, label }: Props): ReactNode {
	const hostRef = useRef<HTMLDivElement>(null);
	const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
	/** Read by the change listener, which outlives any single render. */
	const onChangeRef = useRef(onChange);
	onChangeRef.current = onChange;
	const [active, setActive] = useState(false);

	useEffect(() => {
		if (!active) return;
		const host = hostRef.current;
		if (!host) return;

		ensureMonacoEnvironment();
		const theme = ensureMonacoTheme();
		let editor: monaco.editor.IStandaloneCodeEditor;
		try {
			editor = monaco.editor.create(host, {
				value,
				language: monacoLanguageOf(language),
				theme,
				automaticLayout: true,
				fontSize: 12,
				fontFamily: '"SF Mono", ui-monospace, Menlo, Monaco, "Cascadia Code", monospace',
				minimap: { enabled: false },
				lineNumbers: "on",
				glyphMargin: false,
				folding: false,
				scrollBeyondLastLine: false,
				wordWrap: "on",
				renderLineHighlight: "none",
				overviewRulerLanes: 0,
				scrollbar: { verticalScrollbarSize: 8, horizontalScrollbarSize: 8, alwaysConsumeMouseWheel: false },
				padding: { top: 8, bottom: 8 },
				ariaLabel: label,
			});
		} catch {
			// A theme or worker failure must not leave a dead card: keep the preview.
			setActive(false);
			return;
		}
		editorRef.current = editor;
		editor.focus();
		const subscription = editor.onDidChangeModelContent(() => {
			onChangeRef.current(editor.getValue());
		});
		return () => {
			subscription.dispose();
			editorRef.current = null;
			editor.dispose();
		};
		// Mounted once per activation; `value` and `language` are seeded above and only pushed
		// in below when they change for another reason (reset, new exercise).
		// biome-ignore lint/correctness/useExhaustiveDependencies: deliberate one-shot mount
	}, [active]);

	// A reset or a different exercise rewrites the buffer without remounting the editor.
	useEffect(() => {
		const editor = editorRef.current;
		if (!editor || editor.getValue() === value) return;
		editor.setValue(value);
	}, [value]);

	// Language can change when the same card is reused for another exercise.
	useEffect(() => {
		const model = editorRef.current?.getModel();
		if (model) monaco.editor.setModelLanguage(model, monacoLanguageOf(language));
	}, [language]);

	const lines = Math.min(16, Math.max(4, value.split("\n").length));

	return (
		<div className="relative w-full overflow-hidden rounded-pi-md border border-pi-border bg-pi-bg/60">
			{active ? (
				<div ref={hostRef} style={{ height: `${lines * 19 + 20}px` }} />
			) : (
				<button
					type="button"
					onClick={() => setActive(true)}
					className="block w-full cursor-text text-left"
					aria-label={`Edit ${label}`}
				>
					<pre
						className="overflow-hidden whitespace-pre-wrap px-2.5 py-2 font-mono text-xs leading-relaxed text-pi-text"
						style={{ minHeight: `${lines * 19 + 20}px` }}
					>
						{value || "Click to write your solution"}
					</pre>
					<span className="pointer-events-none absolute right-2 top-1.5 text-3xs text-pi-text-faint">
						Click to edit
					</span>
				</button>
			)}
		</div>
	);
}
