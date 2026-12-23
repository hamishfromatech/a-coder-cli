/** Parse a plan-mode plan (markdown) into items the durable project can track. */

import type { ProjectPlanItem } from "./types.ts";

const ITEM_PATTERN = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[([ xX])\]\s+)?(.*\S)\s*$/;

/** Same as ITEM_PATTERN, keeping the marker prefix and whether a checkbox was present. */
const ITEM_LINE_PATTERN = /^(\s*(?:[-*+]|\d+[.)])\s+)(?:\[([ xX])\]\s+)?(.*\S)\s*$/;

/** Checklist and list items in plan order; `[x]` marks an item done. */
export function parsePlanItems(plan: string | undefined): ProjectPlanItem[] {
	if (!plan) return [];
	const items: ProjectPlanItem[] = [];
	for (const line of plan.split(/\r?\n/)) {
		const match = ITEM_PATTERN.exec(line);
		if (!match) continue;
		const text = match[2]!.trim();
		if (!text) continue;
		items.push({
			index: items.length,
			text,
			done: match[1] !== undefined && match[1].toLowerCase() === "x",
		});
	}
	return items;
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
	let index = 0;
	return plan
		.split(/\r?\n/)
		.map((line) => {
			const match = ITEM_LINE_PATTERN.exec(line);
			if (!match) return line;
			const text = match[3]!.trim();
			if (!text) return line;
			const current = index++;
			const done = changes.get(current);
			if (done === undefined) return line;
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
