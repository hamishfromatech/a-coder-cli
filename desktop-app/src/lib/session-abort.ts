import { abort as rpcAbort } from "./rpc";
import { platformChatAbort, platformChatEnabled } from "./platform-chat";
import { triggerHaptic } from "./haptics";
import { useSessionStore } from "../stores/session-store";
import { useVoiceCallStore, voiceCall } from "./voice-call";

/** Abort the in-flight agent run — the shared path for the composer's Stop
 *  button and the global Escape-while-running shortcut. Marks the turn as
 *  user-cancelled so the end-of-turn cue doesn't fire for an abort. */
export async function abortRun(): Promise<void> {
	triggerHaptic("cancel");
	const store = useSessionStore.getState();
	// Idempotent: a second click while stopping is a no-op, but still reports
	// feedback through the existing "Stopping…" UI state.
	if (store.abortRequested) return;
	// Mark the turn as user-cancelled so agent_end doesn't play the cue.
	store.setAbortRequested(true);
	// Capture the run we are aborting; the finally below must not clobber a
	// newer run that started (via a background-process wake) during the abort.
	const abortedRunId = store.runId;
	try {
		await (platformChatEnabled() ? platformChatAbort() : rpcAbort());
	} finally {
		const current = useSessionStore.getState();
		if (current.runId === abortedRunId) {
			current.setIsStreaming(false);
		}
		// Interrupting a call must also tear down any TTS the agent was
		// speaking — the abort supersedes the spoken reply.
		if (useVoiceCallStore.getState().active) voiceCall.interrupt();
	}
}
