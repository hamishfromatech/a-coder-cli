import * as rpc from "./rpc";
import { useSessionStore } from "../stores/session-store";

/**
 * Start a new session, carrying the current model across as a hint. Without it
 * the engine re-resolves the default model on every new session, which can
 * block on a dynamic-provider catalog refresh before the session exists.
 */
export function startNewSession(cwd?: string): Promise<unknown> {
	const model = useSessionStore.getState().model;
	return rpc.sendCommand({
		type: "new_session",
		...(cwd ? { cwd } : {}),
		...(model ? { provider: model.provider, modelId: model.id } : {}),
	});
}
