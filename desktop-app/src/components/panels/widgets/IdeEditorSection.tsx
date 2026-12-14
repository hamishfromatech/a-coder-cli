import { triggerHaptic } from "../../../lib/haptics";
import { useIdeStore } from "../../../stores/ide-store";
import { Switch } from "../../ui/Switch";

const DEFAULT_FONT_SIZE = 13;
const DEFAULT_TAB_SIZE = 2;

function Stepper({
	label,
	value,
	onChange,
	min,
	max,
	unit,
}: {
	label: string;
	value: number;
	onChange: (value: number) => void;
	min: number;
	max: number;
	unit?: string;
}) {
	return (
		<div className="flex items-center justify-between gap-3">
			<span className="text-xs text-pi-text-secondary">{label}</span>
			<div className="flex items-center gap-1">
				<button
					type="button"
					onClick={() => onChange(Math.max(min, value - 1))}
					disabled={value <= min}
					aria-label={`Decrease ${label.toLowerCase()}`}
					className="flex h-6 w-6 items-center justify-center rounded text-pi-text-muted transition-hover hover:bg-pi-surface-overlay hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none disabled:opacity-40"
				>
					−
				</button>
				<span className="w-8 text-center font-mono text-xs tabular-nums text-pi-text">
					{value}
					{unit}
				</span>
				<button
					type="button"
					onClick={() => onChange(Math.min(max, value + 1))}
					disabled={value >= max}
					aria-label={`Increase ${label.toLowerCase()}`}
					className="flex h-6 w-6 items-center justify-center rounded text-pi-text-muted transition-hover hover:bg-pi-surface-overlay hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none disabled:opacity-40"
				>
					+
				</button>
			</div>
		</div>
	);
}

function SwitchRow({
	label,
	hint,
	checked,
	onChange,
}: {
	label: string;
	hint: string;
	checked: boolean;
	onChange: (value: boolean) => void;
}) {
	return (
		<div className="flex items-start justify-between gap-4 py-2.5">
			<div className="min-w-0">
				<div className="text-xs font-medium text-pi-text">{label}</div>
				<p className="mt-0.5 text-2xs leading-relaxed text-pi-text-muted">{hint}</p>
			</div>
			<div className="pt-0.5">
				<Switch checked={checked} onChange={() => onChange(!checked)} ariaLabel={label} />
			</div>
		</div>
	);
}

/**
 * Editor preferences for the IDE workspace.
 *
 * These are per-computer UI settings stored by the desktop (localStorage via the ide
 * store), not engine settings, so they apply immediately and do not follow the
 * global/project scope switch. Inline completion settings live in their own card
 * because they *are* engine settings and do follow that scope.
 */
export function IdeEditorSection() {
	const fontSize = useIdeStore((s) => s.editorFontSize);
	const tabSize = useIdeStore((s) => s.editorTabSize);
	const minimap = useIdeStore((s) => s.editorMinimap);
	const wordWrap = useIdeStore((s) => s.editorWordWrap);
	const renderWhitespace = useIdeStore((s) => s.editorRenderWhitespace);
	const autoSave = useIdeStore((s) => s.editorAutoSave);
	const setFontSize = useIdeStore((s) => s.setEditorFontSize);
	const setTabSize = useIdeStore((s) => s.setEditorTabSize);
	const setMinimap = useIdeStore((s) => s.setEditorMinimap);
	const setWordWrap = useIdeStore((s) => s.setEditorWordWrap);
	const setRenderWhitespace = useIdeStore((s) => s.setEditorRenderWhitespace);
	const setAutoSave = useIdeStore((s) => s.setEditorAutoSave);

	const isDefault =
		fontSize === DEFAULT_FONT_SIZE &&
		tabSize === DEFAULT_TAB_SIZE &&
		minimap &&
		!wordWrap &&
		!renderWhitespace &&
		!autoSave;

	function reset() {
		triggerHaptic("selection");
		setFontSize(DEFAULT_FONT_SIZE);
		setTabSize(DEFAULT_TAB_SIZE);
		setMinimap(true);
		setWordWrap(false);
		setRenderWhitespace(false);
		setAutoSave(false);
	}

	return (
		<div className="space-y-3">
			<div className="grid gap-x-8 gap-y-2 sm:grid-cols-2">
				<Stepper label="Font size" value={fontSize} onChange={setFontSize} min={10} max={20} />
				<div className="flex items-center justify-between gap-3">
					<span className="text-xs text-pi-text-secondary">Tab size</span>
					<div className="flex items-center gap-1">
						{[2, 4, 8].map((size) => (
							<button
								key={size}
								type="button"
								onClick={() => {
									triggerHaptic("selection");
									setTabSize(size);
								}}
								aria-pressed={tabSize === size}
								className={`h-6 w-7 rounded font-mono text-2xs transition-hover focus-visible:shadow-focus focus-visible:outline-none ${
									tabSize === size
										? "bg-pi-accent-soft text-pi-accent"
										: "text-pi-text-muted hover:bg-pi-surface-overlay hover:text-pi-text"
								}`}
							>
								{size}
							</button>
						))}
					</div>
				</div>
			</div>

			<div className="divide-y divide-pi-border border-t border-pi-border">
				<SwitchRow
					label="Minimap"
					hint="Show the file overview on the right edge of the editor."
					checked={minimap}
					onChange={setMinimap}
				/>
				<SwitchRow
					label="Word wrap"
					hint="Wrap long lines instead of scrolling horizontally."
					checked={wordWrap}
					onChange={setWordWrap}
				/>
				<SwitchRow
					label="Render whitespace"
					hint="Show spaces and tabs as dots and arrows."
					checked={renderWhitespace}
					onChange={setRenderWhitespace}
				/>
				<SwitchRow
					label="Auto-save after a pause"
					hint="Write dirty tabs to disk shortly after you stop typing."
					checked={autoSave}
					onChange={setAutoSave}
				/>
			</div>

			{!isDefault && (
				<button
					type="button"
					onClick={reset}
					className="text-2xs text-pi-text-muted underline-offset-2 transition-hover hover:text-pi-text hover:underline focus-visible:shadow-focus focus-visible:outline-none"
				>
					Reset editor preferences
				</button>
			)}
		</div>
	);
}
