// Learn panel local selection state: the lesson currently open in the reader. The desktop shell announces lessons
// opened by the agent through the shared `a-coder:select-lesson` window event.

import { create } from "zustand";

interface LearnUiState {
	selectedLessonPath: string | null;
	setSelectedLessonPath: (path: string | null) => void;
}

export const useLearnUiStore = create<LearnUiState>()((set) => ({
	selectedLessonPath: null,
	setSelectedLessonPath: (selectedLessonPath) => set({ selectedLessonPath }),
}));

if (typeof window !== "undefined") {
	window.addEventListener("a-coder:select-lesson", (event) => {
		const path = (event as CustomEvent<{ readonly path?: unknown }>).detail?.path;
		useLearnUiStore.getState().setSelectedLessonPath(typeof path === "string" ? path : null);
	});
}
