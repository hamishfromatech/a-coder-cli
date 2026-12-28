/**
 * Local accessibility control index.
 *
 * Builds a name → element-index map from a capture's accessibility elements so
 * simple, unambiguous targeting ("click the Search button") can be resolved
 * locally — without a screenshot, a model call, or pixel coordinates. The index
 * is deliberately conservative: it only ever returns a single, exact, unique
 * match, and degrades to "ambiguous"/"none" (falling back to the planner)
 * otherwise. Native element identity is carried as the index; the driver's
 * element_token remains the identity gate when the action is dispatched.
 */

import type { PlannerElementInfo } from "./planner.ts";

/** One targetable control in the index. */
export interface ControlIndexEntry {
	readonly index: number;
	readonly role: string;
	readonly label: string;
	/** The normalized label used for matching. */
	readonly normalized: string;
}

/** Result of a name lookup: a unique match, an ambiguous set, or nothing. */
export type ControlLookup =
	| { readonly kind: "found"; readonly entry: ControlIndexEntry }
	| { readonly kind: "ambiguous"; readonly count: number; readonly entries: readonly ControlIndexEntry[] }
	| { readonly kind: "none" };

export interface ControlIndex {
	readonly entries: readonly ControlIndexEntry[];
	/** Find a control by visible label; unique exact match only. */
	lookup(label: string): ControlLookup;
}

/**
 * Normalize a label for matching: lowercase, collapse whitespace, strip a
 * leading article, and drop trailing punctuation. Mirrors the tolerant matching
 * the planner uses when a user names a control.
 */
export function normalizeControlLabel(label: string): string {
	return label
		.toLowerCase()
		.replace(/\s+/gu, " ")
		.trim()
		.replace(/^the\s+/u, "")
		.replace(/[.!?,;:]+$/u, "")
		.trim();
}

/**
 * Build the index from a capture's parsed elements. Unlabeled controls are
 * skipped (they cannot be targeted by name); every other element is indexed by
 * its normalized label and by "label + role" (so "search button" matches a
 * button labelled "Search").
 */
export function buildControlIndex(elements: Iterable<PlannerElementInfo>): ControlIndex {
	const entries: ControlIndexEntry[] = [];
	for (const element of elements) {
		const normalized = normalizeControlLabel(element.label);
		if (normalized === "") continue;
		entries.push({ index: element.index, role: element.role, label: element.label, normalized });
	}
	return {
		entries,
		lookup(label: string): ControlLookup {
			const wanted = normalizeControlLabel(label);
			if (wanted === "") return { kind: "none" };
			const matches = entries.filter(
				(entry) => entry.normalized === wanted || `${entry.normalized} ${entry.role.toLowerCase()}` === wanted,
			);
			if (matches.length === 0) return { kind: "none" };
			if (matches.length === 1) return { kind: "found", entry: matches[0] as ControlIndexEntry };
			// A list item can share its name with the control inside it; when exactly
			// one non-listitem match remains, that is the intended target.
			const nonList = matches.filter((entry) => entry.role.toLowerCase() !== "listitem");
			if (nonList.length === 1) return { kind: "found", entry: nonList[0] as ControlIndexEntry };
			return { kind: "ambiguous", count: matches.length, entries: matches };
		},
	};
}
