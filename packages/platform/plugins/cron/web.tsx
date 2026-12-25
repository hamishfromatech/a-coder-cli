// The Scheduled jobs plugin's web facet: the right-sidebar cron panel (list/calendar/runs, editor and run history).
// UI ownership moved here from the desktop shell; the engine cron RPC and shared cron store remain on the host bridge.

import { defineFacet, rightSidebarPanel } from "@earendil-works/a-coder-platform/v1/web";
import { AlarmClock } from "lucide-react";
import { CronPanel } from "./CronPanel.tsx";

export default defineFacet((_host, self) => {
	rightSidebarPanel(self, {
		id: "cron",
		title: "Scheduled",
		short: "Schedule",
		icon: AlarmClock,
		order: 80,
		component: CronPanel,
	});
});
