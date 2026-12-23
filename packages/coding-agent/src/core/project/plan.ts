/** Parse a plan-mode plan (markdown) into items the durable project can track. */

import type { ProjectPlanItem } from "./types.ts";

const ITEM_PATTERN = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[([ xX])\]\s+)?(.*\S)\s*$/;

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
