// The Terminal plugin's web facet: the Open Terminal settings section (remote server connection, local Docker
// sandbox and the chat tool switch). UI moved here from Capabilities in the desktop shell; engine RPC and Docker
// lifecycle stay host services.

import { defineFacet, preferenceSection } from "@earendil-works/a-coder-platform/v1/web";
import { SquareTerminal } from "lucide-react";
import { OpenTerminalPanel } from "./OpenTerminalPanel.tsx";

export default defineFacet((_host, self) => {
	preferenceSection(self, {
		name: "open-terminal",
		title: "Open Terminal",
		icon: SquareTerminal,
		order: 60,
		component: OpenTerminalPanel,
	});
});
