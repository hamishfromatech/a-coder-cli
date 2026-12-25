// The Voice plugin's call state store: the panel, its tab indicator and the call controller share this state, so the
// plugin owns its call UI without the desktop host bridge's voice store.

import { create } from "zustand";

export type VoiceCallPhase = "connecting" | "listening" | "transcribing" | "speaking";

export interface VoiceCallState {
	active: boolean;
	phase: VoiceCallPhase;
	/** Smoothed mic level 0..1 for the orb. */
	level: number;
	/** Last finished transcription (panel ticker). */
	transcript: string;
	/** Call log: user turns + agent replies, newest last. Capped; runtime only. */
	transcriptLog: string[];
	/** True while an agent run is in flight (thinking chip). */
	agentBusy: boolean;
	/** Name of the most recent tool call, for the activity chip. */
	toolLabel: string;
	/** Index/total within the reply currently being spoken (1-based index on screen). */
	spokenIndex: number;
	spokenTotal: number;
	error: string;
	muted: boolean;
	/** Picked microphone (device id); null = system default. Persisted, so calls and composer dictation both honor it. */
	micDeviceId: string | null;
}

/** Where the picked microphone persists for calls and composer dictation. */
export const MIC_DEVICE_STORAGE_KEY = "a-coder.voice.micDeviceId";

export function readStoredMicDeviceId(): string | null {
	try {
		return localStorage.getItem(MIC_DEVICE_STORAGE_KEY);
	} catch {
		return null;
	}
}

export const useVoiceCallStore = create<VoiceCallState>()(() => ({
	active: false,
	phase: "listening",
	level: 0,
	transcript: "",
	transcriptLog: [],
	agentBusy: false,
	toolLabel: "",
	spokenIndex: 0,
	spokenTotal: 0,
	error: "",
	muted: false,
	micDeviceId: readStoredMicDeviceId(),
}));

/** The call controller is the only writer past start/stop; the panel reads through the hook. */
export function patchCall(patch: Partial<VoiceCallState>): void {
	useVoiceCallStore.setState(patch);
}

/** Pick the call (and dictation) microphone; persists for future calls. */
export function setMicDeviceId(id: string | null): void {
	try {
		if (id) localStorage.setItem(MIC_DEVICE_STORAGE_KEY, id);
		else localStorage.removeItem(MIC_DEVICE_STORAGE_KEY);
	} catch {
		// Storage disabled: session-only pick.
	}
	useVoiceCallStore.setState({ micDeviceId: id });
}

const MAX_LOG = 40;

export function pushCallLog(line: string): void {
	const trimmed = line.trim();
	if (!trimmed) return;
	const log = useVoiceCallStore.getState().transcriptLog;
	patchCall({ transcriptLog: [...log, trimmed].slice(-MAX_LOG) });
}
