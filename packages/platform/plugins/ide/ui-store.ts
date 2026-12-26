// IDE plugin UI state shared by the Files sidebar panel and artifact viewer. Kept local to the plugin instead of the
// desktop shell's UI store.

import { create } from "zustand";

export type ArtifactViewMode = "preview" | "raw";

interface IdeUiState {
	selectedArtifactPath: string | null;
	selectedArtifactViewMode: ArtifactViewMode;
	setSelectedArtifactPath: (path: string | null) => void;
	setSelectedArtifactViewMode: (mode: ArtifactViewMode) => void;
}

export const useIdeUiStore = create<IdeUiState>()((set) => ({
	selectedArtifactPath: null,
	selectedArtifactViewMode: "preview",
	setSelectedArtifactPath: (selectedArtifactPath) => set({ selectedArtifactPath }),
	setSelectedArtifactViewMode: (selectedArtifactViewMode) => set({ selectedArtifactViewMode }),
}));
