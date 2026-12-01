/**
 * Per-session view state: scroll anchor and expanded tool rows. Keyed by
 * session file so switching tabs restores what the user was looking at.
 */

import { create } from "zustand";

interface SessionViewState {
	scroll: Record<string, number>;
	expanded: Record<string, string[]>;
	/** Explicit reasoning-disclosure toggles for this session, keyed by the
	 *  message row key plus the block's content index. Held here (rather than in
	 *  the row) so a toggle survives the streaming row becoming a committed one
	 *  and the row virtualising out of view. */
	reasoningExpanded: Record<string, Record<string, boolean>>;
	setScroll: (sessionFile: string, scrollTop: number) => void;
	setToolExpanded: (sessionFile: string, toolCallId: string, expanded: boolean) => void;
	setReasoningExpanded: (sessionFile: string, rowKey: string, expanded: boolean) => void;
}

export const useSessionViewStore = create<SessionViewState>((set) => ({
	scroll: {},
	expanded: {},
	reasoningExpanded: {},
	setScroll: (sessionFile, scrollTop) =>
		set((state) =>
			state.scroll[sessionFile] === scrollTop
				? state
				: { scroll: { ...state.scroll, [sessionFile]: scrollTop } },
		),
	setToolExpanded: (sessionFile, toolCallId, expanded) =>
		set((state) => {
			const current = state.expanded[sessionFile] ?? [];
			const has = current.includes(toolCallId);
			if (expanded === has) return state;
			const next = expanded ? [...current, toolCallId] : current.filter((id) => id !== toolCallId);
			return { expanded: { ...state.expanded, [sessionFile]: next } };
		}),
	setReasoningExpanded: (sessionFile, rowKey, expanded) =>
		set((state) => {
			const current = state.reasoningExpanded[sessionFile] ?? {};
			if (current[rowKey] === expanded) return state;
			return {
				reasoningExpanded: {
					...state.reasoningExpanded,
					[sessionFile]: { ...current, [rowKey]: expanded },
				},
			};
		}),
}));
