// The Office plugin's web facet: the right-sidebar Office panel (roster, huddles, errands, search and virtual floor).
// Roster, room logs, errands, search and huddle speech are served by this plugin's server facet over platform routes;
// only generic host UI primitives (buttons, markdown, toast) stay on the desktop host bridge for now.

import { defineFacet, rightSidebarPanel } from "@earendil-works/a-coder-platform/v1/web";
import { CalendarClock } from "lucide-react";
import { useHuddleCallStore } from "./huddle-call.ts";
import { OfficePanel } from "./OfficePanel.tsx";

function OfficeIndicator() {
	const active = useHuddleCallStore((s) => s.active);
	return active ? <span className="h-1 w-1 rounded-full bg-emerald-400" /> : null;
}

export default defineFacet((_host, self) => {
	rightSidebarPanel(self, {
		id: "office",
		title: "Office",
		short: "Office",
		icon: CalendarClock,
		order: 60,
		indicator: OfficeIndicator,
		component: OfficePanel,
	});
});
