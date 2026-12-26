// The IDE plugin's web facet: the right-sidebar Files panel and the full-shell IDE workspace mode. The explorer tree,
// editor group, source-control/search panels, terminal and artifact viewer all live here; engine/Tauri IPC, Monaco,
// xterm and the shared IDE store remain host services during the feature migration.

import { defineFacet, modeView, rightSidebarPanel } from "@earendil-works/a-coder-platform/v1/web";
import { FileText } from "lucide-react";
import { FilesPanel } from "./FilesPanel.tsx";
import { IdeWorkspace } from "./IdeWorkspace.tsx";

export default defineFacet((_host, self) => {
	rightSidebarPanel(self, {
		id: "files",
		title: "Files",
		short: "Files",
		icon: FileText,
		order: 20,
		component: FilesPanel,
	});
	modeView(self, { id: "ide", title: "IDE workspace", component: IdeWorkspace });
});
