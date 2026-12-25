// The Office plugin's web facet: the right-sidebar Office panel (roster, huddles, errands, search and virtual floor).
// UI, floor feed mapping and office chat/search helpers moved here from the desktop shell; engine RPC, office stores
// (fed by the session event pipeline), huddle/voice calls and the virtual-office renderer stay host services.

import { defineFacet, rightSidebarPanel } from "@earendil-works/a-coder-platform/v1/web";
import { useHuddleCallStore } from "@a-coder/desktop-host";
import { CalendarClock } from "lucide-react";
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
