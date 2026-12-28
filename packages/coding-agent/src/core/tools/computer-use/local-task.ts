/**
 * Deterministic local task router.
 *
 * Recognises short, explicit computer tasks that need no model: scroll, a
 * simple key/combo press, or a click on a uniquely-named accessible control.
 * Anything ambiguous, incomplete, or conversational is rejected so the caller
 * falls back to the planner. The router is pure — it never posts input; it
 * returns an action the caller validates (guard/risk) and dispatches.
 */

import type { ControlIndex } from "./control-index.ts";
import type { PlannerAction } from "./planner.ts";

/** The router's verdict: a deterministic action, or a reason to fall back. */
export interface LocalTaskDecision {
	readonly matched: boolean;
	readonly action?: PlannerAction;
	readonly expect?: string;
	readonly thought: string;
	readonly reason?: string;
}

// The greeting must be a whole word (\b) so "hit the escape key" is not
// mistaken for the greeting "hi" + "t the escape key".
const POLITE_PREFIX = /^(?:please\s+)?(?:(?:can you|could you|would you|hey|hi|ok|okay|alright|now)\b\s*)?/i;
const POLITE_SUFFIX = /\s*(?:please|thanks|thank you)?[.!\s]*$/i;

const SINGLE_KEYS: Record<string, string> = {
	enter: "return",
	return: "return",
	escape: "escape",
	esc: "escape",
	tab: "tab",
	space: "space",
	up: "up",
	down: "down",
	left: "left",
	right: "right",
	delete: "delete",
	del: "delete",
	backspace: "backspace",
	home: "home",
	end: "end",
	pageup: "pageup",
	"page up": "pageup",
	pagedown: "pagedown",
	"page down": "pagedown",
};

const MODIFIERS = new Set([
	"cmd",
	"command",
	"ctrl",
	"control",
	"alt",
	"option",
	"shift",
	"super",
	"meta",
	"win",
	"windows",
]);

function canonicalModifier(mod: string): string {
	if (mod === "command") return "cmd";
	if (mod === "control") return "ctrl";
	if (mod === "option") return "alt";
	if (mod === "meta" || mod === "win" || mod === "windows") return "super";
	return mod;
}

function cleanTask(task: string): string {
	return task.trim().toLowerCase().replace(POLITE_PREFIX, "").replace(POLITE_SUFFIX, "").trim();
}

function parseScroll(text: string): { readonly direction: string; readonly amount: number } | undefined {
	const m = /^(?:scroll|swipe)\s+(up|down|left|right)(?:\s+(a\s+bit|a\s+little|slightly))?(?:\s+(\d+))?$/.exec(text);
	if (!m) return undefined;
	const direction = m[1] as string;
	const small = m[2] !== undefined;
	const explicit = m[3] !== undefined ? Number(m[3]) : undefined;
	let amount = 3;
	if (small) amount = 1;
	if (explicit !== undefined) amount = Math.max(1, Math.min(50, Math.trunc(explicit)));
	return { direction, amount };
}

function parseKey(text: string): string | undefined {
	const m = /^(?:press|hit|push)\s+(?:the\s+)?(.+?)(?:\s+key)?$/.exec(text);
	if (!m) return undefined;
	const raw = (m[1] as string).trim();
	if (SINGLE_KEYS[raw] !== undefined) return SINGLE_KEYS[raw] as string;
	// Combo: modifiers + one key, separated by +, spaces, or "and".
	const parts = raw
		.split(/\s*\+\s*|\s+and\s+|\s+/u)
		.map((p) => p.trim().toLowerCase())
		.filter(Boolean);
	if (parts.length < 2) return undefined;
	const mods: string[] = [];
	let key: string | undefined;
	for (const part of parts) {
		if (MODIFIERS.has(part)) {
			mods.push(canonicalModifier(part));
		} else if (key === undefined) {
			key = SINGLE_KEYS[part] ?? part;
		} else {
			return undefined;
		}
	}
	if (key === undefined || mods.length === 0) return undefined;
	return [...mods, key].join("+");
}

function parseClickLabel(text: string): string | undefined {
	const m = /^(?:click|select|tap)\s+(?:the\s+)?(.+?)\s*$/.exec(text);
	if (!m) return undefined;
	const label = (m[1] as string).trim();
	return label === "" ? undefined : label;
}

/**
 * Route a task to a deterministic action when it is short, explicit, and
 * unambiguous. Returns `{ matched: false, reason }` for anything the planner
 * should handle instead.
 */
export function routeLocalTask(task: string, controlIndex: ControlIndex): LocalTaskDecision {
	const text = cleanTask(task);
	if (text === "") return { matched: false, thought: "", reason: "empty task" };

	const scroll = parseScroll(text);
	if (scroll !== undefined) {
		return {
			matched: true,
			thought: `Scroll ${scroll.direction} locally.`,
			action: { action: "scroll", direction: scroll.direction, amount: scroll.amount },
			expect: `the content scrolls ${scroll.direction}`,
		};
	}

	const key = parseKey(text);
	if (key !== undefined) {
		return { matched: true, thought: `Press ${key} locally.`, action: { action: "key", keys: key } };
	}

	const label = parseClickLabel(text);
	if (label !== undefined) {
		const lookup = controlIndex.lookup(label);
		if (lookup.kind === "found") {
			return {
				matched: true,
				thought: `Click the "${lookup.entry.label}" control.`,
				action: { action: "click", element: lookup.entry.index },
			};
		}
		if (lookup.kind === "ambiguous") {
			return {
				matched: false,
				thought: "",
				reason: `the label "${label}" matches ${lookup.count} controls; the planner must choose one`,
			};
		}
		return {
			matched: false,
			thought: "",
			reason: `no visible control is labelled "${label}"; the planner must inspect the screen`,
		};
	}

	return { matched: false, thought: "", reason: "not a simple deterministic task" };
}
