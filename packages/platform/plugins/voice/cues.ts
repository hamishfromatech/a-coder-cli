// Synthesized call cues (connected / hangup) using Web Audio; no host sound bank dependency.

export type CallCue = "connected" | "hangup";

export function playCallCue(cue: CallCue): void {
	const AudioCtor = globalThis.AudioContext;
	if (typeof AudioCtor !== "function") return;
	try {
		const context = new AudioCtor();
		const now = context.currentTime;
		const oscillator = context.createOscillator();
		const gain = context.createGain();
		oscillator.type = "sine";
		gain.gain.setValueAtTime(0.0001, now);
		gain.gain.exponentialRampToValueAtTime(0.12, now + 0.03);
		gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.26);
		if (cue === "connected") {
			oscillator.frequency.setValueAtTime(440, now);
			oscillator.frequency.exponentialRampToValueAtTime(880, now + 0.16);
		} else {
			oscillator.frequency.setValueAtTime(660, now);
			oscillator.frequency.exponentialRampToValueAtTime(260, now + 0.24);
		}
		oscillator.connect(gain);
		gain.connect(context.destination);
		oscillator.start(now);
		oscillator.stop(now + 0.28);
		oscillator.addEventListener("ended", () => void context.close().catch(() => undefined));
	} catch {
		// Audio unavailable or blocked; cues are optional.
	}
}
