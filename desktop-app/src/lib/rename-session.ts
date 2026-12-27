// ============================================================================
// Active-session rename routing.
//
// While platform chat is on the session JSONL is owned by the platform server's
// session worker, so renames go through `POST /api/sessions/:id/rename` with the
// worker's session id. With platform chat off the legacy engine RPC still owns
// the session file. Both paths mirror the new name into the session store so
// every surface (titlebar, tabs, HUD) repaints without a refetch.
// ============================================================================

import { useSessionStore } from "../stores/session-store";
import { usePlatformTabsStore } from "../stores/platform-tabs-store";
import { platformChatEnabled, platformSessionId } from "./platform-chat";
import { platformRenameSession } from "./platform-server";
import * as rpc from "./rpc";

/**
 * Rename the active chat session (titlebar inline rename, `/name`). Returns
 * false for a blank name or a no-op rename, so callers can skip feedback.
 * Errors are left to the caller to surface.
 */
export async function renameActiveSession(name: string): Promise<boolean> {
	const trimmed = name.trim();
	if (!trimmed) return false;
	if (trimmed === useSessionStore.getState().sessionName) return false;
	if (platformChatEnabled()) {
		const sessionId = platformSessionId();
		await platformRenameSession(sessionId, trimmed);
		usePlatformTabsStore.getState().renameTab(sessionId, trimmed);
	} else {
		await rpc.setSessionName(trimmed);
	}
	useSessionStore.getState().setSessionName(trimmed);
	return true;
}
