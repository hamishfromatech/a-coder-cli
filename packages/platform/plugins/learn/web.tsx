// The Learn plugin's web facet: the right-sidebar Learn panel and the tool cards for Learn-mode tools. The panel
// and cards live here (not in the desktop shell); the facet reaches the legacy desktop RPC/stores through the host
// bridge while Learn's engine data remains in the coding agent.

import { defineFacet, rightSidebarPanel, toolCard, type ToolCardProps } from "@earendil-works/a-coder-platform/v1/web";
import { GraduationCap } from "lucide-react";
import { LearnPanel } from "./LearnPanel.tsx";
import { LEARN_TOOL_NAMES, LearnToolCard } from "./LearnToolCard.tsx";
import { readLearnDetails } from "./learn-card-helpers.ts";

function LearnCardAdapter({ call }: ToolCardProps) {
	const result = call.result as { readonly details?: unknown } | undefined;
	const details = readLearnDetails(call.details) ?? readLearnDetails(result?.details);
	if (details === null) return null;
	return <LearnToolCard details={details} />;
}

export default defineFacet((_host, self) => {
	rightSidebarPanel(self, {
		id: "learn",
		title: "Learning",
		short: "Learn",
		icon: GraduationCap,
		order: 100,
		component: LearnPanel,
	});
	for (const tool of LEARN_TOOL_NAMES) {
		toolCard(self, tool, { order: 10, component: LearnCardAdapter });
	}
});
