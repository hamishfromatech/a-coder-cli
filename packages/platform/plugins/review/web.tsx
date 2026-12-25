// The Review plugin's web facet: the right-sidebar change review (turn/working/branch scopes, diff viewer and line
// comments). Git diffs, latest-turn edits and comment persistence are served by this plugin's server facet over
// platform routes.

import { defineFacet, rightSidebarPanel } from "@earendil-works/a-coder-platform/v1/web";
import { FileDiff } from "lucide-react";
import { ReviewPanel } from "./ReviewPanel.tsx";

export default defineFacet((_host, self) => {
	rightSidebarPanel(self, {
		id: "review",
		title: "Review changes",
		short: "Review",
		icon: FileDiff,
		order: 10,
		component: ReviewPanel,
	});
});
