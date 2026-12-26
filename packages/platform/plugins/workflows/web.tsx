// The Workflows plugin's web facet: the right-sidebar Running tasks panel (sub-agents, background processes and
// workflow runs, including stop/rerun/resume actions). UI moved here from the desktop shell; session state and engine
// workflow RPC stay host services.

import { defineFacet, rightSidebarPanel } from "@earendil-works/a-coder-platform/v1/web";
import { ListTodo } from "lucide-react";
import { TasksPanel } from "./TasksPanel.tsx";

export default defineFacet((_host, self) => {
	rightSidebarPanel(self, {
		id: "tasks",
		title: "Running tasks",
		short: "Tasks",
		icon: ListTodo,
		order: 30,
		component: TasksPanel,
	});
});
