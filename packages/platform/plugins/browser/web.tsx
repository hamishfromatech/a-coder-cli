// The Browser plugin's web facet: the right-sidebar embedded browser panel (tabs, navigation, find, downloads, agent
// permission gate). UI moved here from the desktop shell; the native browser views and browser store stay host
// services (they are bound in the main app and also used by external-link handling).

import { defineFacet, rightSidebarPanel } from "@earendil-works/a-coder-platform/v1/web";
import { Globe } from "lucide-react";
import { BrowserPanel } from "./BrowserPanel.tsx";

export default defineFacet((_host, self) => {
	rightSidebarPanel(self, {
		id: "browser",
		title: "Browser",
		short: "Web",
		icon: Globe,
		order: 50,
		component: BrowserPanel,
	});
});
