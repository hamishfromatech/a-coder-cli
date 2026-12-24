/** Parse a plan-mode plan (markdown) into items the durable project can track. */

import type { ProjectPlanItem } from "./types.ts";

/** A plan line with a list marker, keeping the marker prefix and whether a checkbox was present. */
const ITEM_LINE_PATTERN = /^(\s*(?:[-*+]|\d+[.)])\s+)(?:\[([ xX])\]\s+)?(.*\S)\s*$/;

interface PlanLineEntry {
	readonly lineIndex: number;
	readonly match: RegExpExecArray;
	readonly text: string;
}

/**
 * The plan's task lines. A plan that uses checkboxes (`- [ ]`/`- [x]`) defines
 * its tasks with them, so plain bullets in notes/data-model sections are not
 * tasks; a plan without any checkbox falls back to listing every bullet or
 * numbered item as an open task.
 */
function selectPlanLines(plan: string): { readonly lines: string[]; readonly entries: PlanLineEntry[] } {
	const lines = plan.split(/\r?\n/);
	const entries: PlanLineEntry[] = [];
	let hasChecklist = false;
	for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
		const match = ITEM_LINE_PATTERN.exec(lines[lineIndex]!);
		if (!match) continue;
		const text = match[3]!.trim();
		if (!text) continue;
		if (match[2] !== undefined) hasChecklist = true;
		entries.push({ lineIndex, match, text });
	}
	return { lines, entries: hasChecklist ? entries.filter((entry) => entry.match[2] !== undefined) : entries };
}

/** Checklist and list items in plan order; `[x]` marks an item done. */
export function parsePlanItems(plan: string | undefined): ProjectPlanItem[] {
	if (!plan) return [];
	return selectPlanLines(plan).entries.map((entry, index) => ({
		index,
		text: entry.text,
		done: entry.match[2] !== undefined && entry.match[2].toLowerCase() === "x",
	}));
}

/** Plan text clipped for decision-model state and prompts. */
export function summarizePlanText(plan: string | undefined, max = 4000): string | undefined {
	if (!plan) return undefined;
	const trimmed = plan.trim();
	if (!trimmed) return undefined;
	return trimmed.length > max ? `${trimmed.slice(0, max)}\n[truncated]` : trimmed;
}

/**
 * Return a copy of the plan with the given items' checkboxes set to done/open.
 * `changes` maps item index (as in {@link parsePlanItems}) to the new state.
 * Lines without a checkbox gain one when marked done; other lines are kept as-is.
 */
export function rewritePlanItems(plan: string, changes: ReadonlyMap<number, boolean>): string {
	if (changes.size === 0) return plan;
	const eol = plan.includes("\r\n") ? "\r\n" : "\n";
	const { lines, entries } = selectPlanLines(plan);
	const byLine = new Map<number, { entry: PlanLineEntry; itemIndex: number }>();
	for (let itemIndex = 0; itemIndex < entries.length; itemIndex++) {
		const entry = entries[itemIndex]!;
		byLine.set(entry.lineIndex, { entry, itemIndex });
	}
	return lines
		.map((line, lineIndex) => {
			const selected = byLine.get(lineIndex);
			if (!selected) return line;
			const done = changes.get(selected.itemIndex);
			if (done === undefined) return line;
			const { match, text } = selected.entry;
			if (match[2] === undefined && !done) return line;
			return `${match[1]}${done ? "[x]" : "[ ]"} ${text}`;
		})
		.join(eol);
}

/**
 * Resolve an item query to a plan item index: a 0-based index, the exact
 * item text, or the first item containing the text (case-insensitive).
 */
export function resolvePlanItemIndex(plan: string | undefined, query: string): number | undefined {
	const items = parsePlanItems(plan);
	if (items.length === 0) return undefined;
	const trimmed = query.trim();
	if (/^\d+$/.test(trimmed)) {
		const index = Number(trimmed);
		if (index >= 0 && index < items.length) return index;
	}
	const lower = trimmed.toLowerCase();
	const exact = items.find((item) => item.text.toLowerCase() === lower);
	if (exact) return exact.index;
	return items.find((item) => item.text.toLowerCase().includes(lower))?.index;
}

/** Mark one plan item done (or reopen it), by index or text snippet. */
export function markPlanItem(
	plan: string | undefined,
	query: string,
	done = true,
): { readonly plan: string; readonly index: number; readonly text: string; readonly done: boolean } | undefined {
	const index = resolvePlanItemIndex(plan, query);
	if (index === undefined || plan === undefined) return undefined;
	const text = parsePlanItems(plan)[index]!.text;
	return { plan: rewritePlanItems(plan, new Map([[index, done]])), index, text, done };
}
