// IDE actions that combine platform file routes with the plugin's open-tab state.

import {toast} from "@a-coder/desktop-host";
import { useIdeStore } from "./store.ts";
import { readTextFile } from "./api.ts";

/** Open a workspace-relative file in the editor: resolve, read through the platform route, and open the tab. */
export async function openWorkspaceFile(root: string, path: string): Promise<void> {
	const isAbsolute = path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path);
	const absolute = isAbsolute ? path : `${root.replace(/\/+$/, "")}/${path}`;
	try {
		const content = await readTextFile(absolute);
		useIdeStore.getState().openFile(absolute, content);
	} catch (error) {
		toast.warning("Could not open", error instanceof Error ? error.message : String(error));
	}
}
