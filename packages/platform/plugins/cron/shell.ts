// Shell integration for the Scheduled jobs panel: open log files through the plugin server and ask the desktop
// shell to open a run's session file through the shared window event.

import { platformRequest } from "@earendil-works/a-coder-platform/v1/web";

export async function openCronPath(path: string): Promise<void> {
	const response = await platformRequest("POST", "/api/cron/open-path", { path });
	if (response.status < 200 || response.status >= 300) {
		throw new Error(typeof response.body === "string" ? response.body : `Failed to open path (${response.status})`);
	}
}

export function openCronSessionFile(path: string): Promise<boolean> {
	window.dispatchEvent(new CustomEvent("a-coder:open-session", { detail: { path } }));
	return Promise.resolve(true);
}
