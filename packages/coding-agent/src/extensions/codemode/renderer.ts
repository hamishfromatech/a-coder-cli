/**
 * Presentation for the codemode tool.
 *
 * The call shows the script; the result lists the nested tool calls with their status as they
 * run and the cost of its model calls, followed by the script output without the "Script completed"
 * header, and the time the script has been running (`Elapsed`) or took (`Took`), like bash rows.
 * Nested calls are not separate tool rows because they never reach the model as tool calls.
 */

import { type Component, Container, Spacer, Text } from "@earendil-works/pi-tui";
import type { ToolDefinition } from "../../core/extensions/types.ts";
import { getTextOutput, replaceTabs, str } from "../../core/tools/render-utils.ts";
import { truncateToVisualLines } from "../../modes/interactive/components/visual-truncate.ts";
import { CodeHighlighter, type Theme } from "../../modes/interactive/theme/theme.ts";
import type { CodemodeNestedCall, CodemodeToolDetails } from "./tool.ts";

const CODE_PREVIEW_LINES = 10;
const CALL_PREVIEW_COUNT = 8;
const OUTPUT_PREVIEW_LINES = 5;
const COLLAPSED_ARGS_CHARS = 80;
const SCRIPT_HEADER = /^Script (completed|failed)\nWall time [\d.]+ seconds\nOutput:\n$/;
const HEADER_ONLY = /^Script (completed|failed)\nWall time [\d.]+ seconds\nOutput:\n$/;

/** Renderer state of a codemode row. */
interface CodemodeRenderState {
	// Progress, timer ticks and expanding redraw the call, so the row keeps the script's highlighting.
	scriptHighlighter?: CodeHighlighter;
	startedAt?: number;
	interval?: ReturnType<typeof setInterval>;
}

function expandHint(
	theme: Theme,
	hidden: number,
	noun: string,
	hint: (keybinding: "app.tools.expand", description: string) => string,
): string {
	return `${theme.fg("muted", `... (${hidden} more ${noun},`)} ${hint("app.tools.expand", "to expand")}${theme.fg("muted", ")")}`;
}

function formatDuration(ms: number | undefined): string {
	if (ms === undefined) return "";
	return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

/** Cents for larger amounts, two significant digits for the fractions of a cent classifier calls cost. */
function formatCost(cost: number): string {
	return `$${cost >= 0.01 ? cost.toFixed(2) : cost.toPrecision(2)}`;
}

function statusIcon(call: CodemodeNestedCall, theme: Theme): string {
	switch (call.status) {
		case "running":
			return theme.fg("warning", "…");
		case "ok":
			return theme.fg("success", "✓");
		case "error":
			return theme.fg("error", "✗");
		case "cancelled":
			return theme.fg("muted", "⊘");
	}
}

function formatCall(call: CodemodeNestedCall, theme: Theme, expanded: boolean): string {
	const args =
		!expanded && call.args.length > COLLAPSED_ARGS_CHARS
			? `${call.args.slice(0, COLLAPSED_ARGS_CHARS - 3)}...`
			: call.args;
	const duration = formatDuration(call.durationMs);
	let line = `${statusIcon(call, theme)} ${theme.fg("toolTitle", call.name)}`;
	if (args) line += ` ${theme.fg("muted", args)}`;
	if (duration) line += ` ${theme.fg("dim", duration)}`;
	if (call.cost) line += ` ${theme.fg("dim", formatCost(call.cost))}`;
	if (expanded && call.error) line += `\n    ${theme.fg("error", call.error.split("\n").join("\n    "))}`;
	return line;
}

/** A visual-line preview of `text` that redraws when the width changes. */
function createLinePreview(styled: string, maxVisualLines: number, hint: (hidden: number) => string): Component {
	let cachedWidth: number | undefined;
	let cachedLines: string[] | undefined;
	return {
		render: (width: number) => {
			if (cachedLines === undefined || cachedWidth !== width) {
				const preview = truncateToVisualLines(styled, maxVisualLines, width);
				cachedLines = [...preview.visualLines];
				cachedWidth = width;
				if (preview.skippedCount && preview.skippedCount > 0) {
					cachedLines = [...preview.visualLines, hint(preview.skippedCount)];
				}
			}
			return cachedLines ?? [];
		},
		invalidate: () => {
			cachedWidth = undefined;
			cachedLines = undefined;
		},
	};
}

function timerText(state: CodemodeRenderState, durationMs: number | undefined, isPartial: boolean): string {
	if (!isPartial) {
		return durationMs === undefined ? "" : `Took ${(durationMs / 1000).toFixed(1)}s`;
	}
	if (state.startedAt === undefined) return "";
	return `Elapsed ${((Date.now() - state.startedAt) / 1000).toFixed(1)}s`;
}

export const codemodeRenderers: Pick<
	ToolDefinition<any, CodemodeToolDetails | undefined>,
	"renderCall" | "renderResult"
> = {
	renderCall(args, theme, context) {
		const state = context.state as CodemodeRenderState;
		// The code includes the `// @options:` line, so options show as part of the script.
		const code = str((args as { code?: unknown } | undefined)?.code);
		const title = theme.fg("toolTitle", theme.bold("codemode"));
		const component = (context.lastComponent as Container | undefined) ?? new Container();
		component.clear();
		if (code === null) {
			component.addChild(new Text(`${title} ${theme.fg("error", "[invalid arg]")}`, 0, 0));
			return component;
		}
		component.addChild(new Text(title, 0, 0));
		if (code) {
			state.scriptHighlighter ??= new CodeHighlighter();
			const highlighted = state.scriptHighlighter
				.highlight(replaceTabs(code.replace(/\r/g, "").trimEnd()), "javascript")
				.join("\n");
			component.addChild(
				context.expanded
					? new Text(highlighted, 0, 0)
					: createLinePreview(highlighted, CODE_PREVIEW_LINES, (hidden) =>
							expandHint(theme, hidden, "lines", context.keyHint),
						),
			);
		}
		return component;
	},
	renderResult(result, options, theme, context) {
		const state = context.state as CodemodeRenderState;
		if (state.startedAt === undefined) state.startedAt = Date.now();
		if (options.isPartial && !state.interval) {
			state.interval = setInterval(() => context.invalidate(), 1000);
		}
		if (!options.isPartial && state.interval) {
			clearInterval(state.interval);
			state.interval = undefined;
		}
		const component = (context.lastComponent as Container | undefined) ?? new Container();
		component.clear();
		const calls = result.details?.calls ?? [];
		if (calls.length > 0) {
			const shown = options.expanded ? calls : calls.slice(-CALL_PREVIEW_COUNT);
			const lines = shown.map((call) => formatCall(call, theme, options.expanded));
			if (shown.length < calls.length) {
				lines.unshift(
					`${theme.fg("muted", `... (${calls.length - shown.length} earlier calls,`)} ${context.keyHint("app.tools.expand", "to expand")}${theme.fg("muted", ")")}`,
				);
			}
			// Collapsed rows hide earlier calls, so the total covers every call.
			const priced = calls.filter((call) => call.cost);
			if (priced.length > 1) {
				const total = priced.reduce((sum, call) => sum + (call.cost ?? 0), 0);
				lines.push(theme.fg("muted", `Model calls: ${formatCost(total)}`));
			}
			component.addChild(new Spacer(1));
			component.addChild(new Text(lines.join("\n"), 0, 0));
		}

		// Drop the "Script completed\nWall time ...\nOutput:\n" header. Rejected input (invalid options)
		// has no header.
		const [first, ...rest] = result.content;
		const hasHeader = first?.type === "text" && (SCRIPT_HEADER.test(first.text) || HEADER_ONLY.test(first.text));
		const output = options.isPartial
			? ""
			: getTextOutput({ ...result, content: hasHeader ? rest : result.content }, context.showImages).trim();
		if (output) {
			const color = context.isError ? "error" : "toolOutput";
			const styled = replaceTabs(output)
				.split("\n")
				.map((line) => theme.fg(color, line))
				.join("\n");
			component.addChild(new Spacer(1));
			if (options.expanded) {
				component.addChild(new Text(styled, 0, 0));
			} else {
				// Limit wrapped lines, not logical ones: script output is often one long JSON line.
				component.addChild(
					createLinePreview(styled, OUTPUT_PREVIEW_LINES, (hidden) =>
						expandHint(theme, hidden, "lines", context.keyHint),
					),
				);
				// The collapsed preview hides the truncation notice at the end, so name the file here.
				const fullOutputPath = result.details?.fullOutputPath;
				if (fullOutputPath) component.addChild(new Text(theme.fg("muted", `Full output: ${fullOutputPath}`), 0, 0));
			}
		}
		const elapsed = timerText(state, context.durationMs, options.isPartial);
		if (elapsed) {
			component.addChild(new Spacer(1));
			component.addChild(new Text(theme.fg("muted", elapsed), 0, 0));
		}
		return component;
	},
};
