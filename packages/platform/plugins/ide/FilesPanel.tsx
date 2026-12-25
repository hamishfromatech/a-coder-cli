// The Files right-sidebar panel: shows the artifact viewer for the selected workspace file, or the file explorer when
// nothing is selected yet. Both live in the IDE plugin because the explorer tree is shared with the IDE workspace.

import { useUiStore } from "@a-coder/desktop-host";
import { ArtifactViewer } from "./ArtifactViewer.tsx";
import { FileExplorer } from "./FileExplorer.tsx";

export function FilesPanel({ projectPath }: { projectPath: string | null }) {
	const selectedArtifactPath = useUiStore((s) => s.selectedArtifactPath);
	return selectedArtifactPath ? (
		<ArtifactViewer projectPath={projectPath} path={selectedArtifactPath} />
	) : (
		<FileExplorer projectPath={projectPath} />
	);
}
