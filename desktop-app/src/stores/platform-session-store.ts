import { create } from "zustand";

/**
 * Which platform session the chat is bound to, as reactive state.
 *
 * `lib/platform-chat` owns the value (it persists the override and derives the
 * id used for worker calls); this store only mirrors it so the session UI —
 * sidebar highlight, titlebar tab — re-renders when a platform session is
 * opened from anywhere (session list, platform server panel, project switcher).
 * `activeId === null` means "derive the id from the engine session", i.e. no
 * explicit override.
 */
export interface PlatformSessionState {
	activeId: string | null;
	setActiveId: (activeId: string | null) => void;
}

export const usePlatformSessionStore = create<PlatformSessionState>((set) => ({
	activeId: null,
	setActiveId: (activeId) => set({ activeId }),
}));
