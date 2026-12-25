// Shell integration for the Running tasks panel: open log/worktree paths through the plugin server route.

import { platformRequest } from "@earendil-works/a-coder-platform/v1/web";

export async function openPlatformPath(path: string): Promise<void> {
	const response = await platformRequest("POST", "/api/workflows/open-path", { path });
	if (response.status < 200 || response.status >= 300) {
		throw new Error(typeof response.body === "string" ? response.body : `Failed to open path (${response.status})`);
	}
}
