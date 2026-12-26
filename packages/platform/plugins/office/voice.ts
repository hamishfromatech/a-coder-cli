/**
 * Huddle-call audio helpers: microphone capture, level metering, speech chunking and base64 audio conversion.
 * The STT/TTS network calls go through this plugin's server speech proxy (`api.officeTranscribe` /
 * `api.officeSynthesize`), so no native voice IPC or webview CORS workaround is needed.
 */

/** Max chars per TTS sentence chunk before a hard word wrap. */
const MAX_SENTENCE_CHARS = 280;

/** The picked microphone persists across calls (the Settings voice picker writes it). */
export const MIC_DEVICE_STORAGE_KEY = "a-coder.voice.micDeviceId";

export function clampLevel(value: number): number {
	return Math.max(0, Math.min(1, value));
}

export function micThreshold(noiseFloor: number, sensitivity: number): number {
	const spread = 0.09 - 0.055 * clampLevel(sensitivity);
	return Math.max(0.012, Math.min(0.2, noiseFloor + spread));
}

export function normalizeMicLevel(rms: number, noiseFloor: number, threshold: number): number {
	const span = Math.max(0.03, threshold * 2.4);
	return Math.min(1, Math.sqrt(Math.max(0, rms - noiseFloor) / span));
}

/** TTS playback level: boost quiet speech, clamp loud passages. */
export function normalizeOutputLevel(rms: number): number {
	return Math.min(1, Math.sqrt(Math.max(0, rms) / 0.12));
}

/** Convert a Blob to a base64 string (without the data: URL prefix). */
export function blobToBase64(blob: Blob): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			const dataUrl = reader.result as string;
			const index = dataUrl.indexOf(",");
			resolve(index >= 0 ? dataUrl.slice(index + 1) : dataUrl);
		};
		reader.onerror = () => reject(reader.error ?? new Error("Failed to read audio"));
		reader.readAsDataURL(blob);
	});
}

/** Decode a base64 string into a Blob. */
export function base64ToBlob(base64: string, mime: string): Blob {
	const bin = atob(base64);
	const bytes = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
	return new Blob([bytes], { type: mime });
}

/** Audio track constraints honoring the picked mic; non-`exact` deviceId, so a vanished device degrades. */
export function micAudioConstraints(): MediaTrackConstraints | boolean {
	try {
		const id = localStorage.getItem(MIC_DEVICE_STORAGE_KEY);
		return id ? { deviceId: id } : true;
	} catch {
		return true;
	}
}

/** Split a reply into TTS-sized sentences: sentence-enders first, then word-boundary hard wraps. */
export function splitForSpeech(text: string): string[] {
	const trimmed = text.trim();
	if (!trimmed) return [];
	const rough = trimmed.split(/(?<=[.!?。！？])\s+/);
	const out: string[] = [];
	for (const piece of rough) {
		const p = piece.trim();
		if (!p) continue;
		if (p.length <= MAX_SENTENCE_CHARS) {
			out.push(p);
			continue;
		}
		let rest = p;
		while (rest.length > MAX_SENTENCE_CHARS) {
			let cut = rest.lastIndexOf(" ", MAX_SENTENCE_CHARS);
			if (cut <= 0) cut = MAX_SENTENCE_CHARS;
			out.push(rest.slice(0, cut).trim());
			rest = rest.slice(cut).trim();
		}
		if (rest) out.push(rest);
	}
	return out;
}

export interface MicRecorder {
	start: () => Promise<void>;
	stop: () => Promise<Blob>;
	cancel: () => void;
}

/** A MediaRecorder over the shared call stream (the analyser keeps the stream open). */
export function createMicRecorderFromStream(stream: MediaStream | null): MicRecorder {
	if (!stream) throw new Error("Microphone stream unavailable");
	const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
		? "audio/webm;codecs=opus"
		: MediaRecorder.isTypeSupported("audio/webm")
			? "audio/webm"
			: "";
	const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
	const chunks: BlobPart[] = [];
	let stopped = false;
	recorder.ondataavailable = (event) => {
		if (event.data.size > 0) chunks.push(event.data);
	};
	return {
		start: async () => {
			recorder.start();
		},
		stop: () =>
			new Promise<Blob>((resolve) => {
				if (stopped) {
					resolve(new Blob(chunks, { type: mimeType || "audio/webm" }));
					return;
				}
				stopped = true;
				recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType || "audio/webm" }));
				recorder.stop();
			}),
		cancel: () => {
			stopped = true;
			try {
				recorder.stop();
			} catch {
				// already stopped
			}
		},
	};
}

let outputContext: AudioContext | null = null;
let outputAnalyser: AnalyserNode | null = null;

function ensureOutputAnalyser(): AnalyserNode | null {
	try {
		if (!outputContext) {
			outputContext = new AudioContext();
			outputAnalyser = outputContext.createAnalyser();
			outputAnalyser.fftSize = 512;
			outputAnalyser.connect(outputContext.destination);
		}
		if (outputContext.state === "suspended") void outputContext.resume();
		return outputAnalyser;
	} catch {
		return null;
	}
}

/** Meter an <audio> element's playback amplitude (0..1 RMS) and call `onLevel` until it ends. */
export function startAudioMeter(audio: HTMLAudioElement, onLevel: (level: number) => void): () => void {
	const analyser = ensureOutputAnalyser();
	if (!analyser) return () => {};
	let source: MediaElementAudioSourceNode | null = null;
	try {
		source = outputContext!.createMediaElementSource(audio);
		source.connect(analyser);
	} catch {
		// Already routed (or unsupported): fall back to silence, never throw.
		return () => {};
	}
	const buffer = new Float32Array(analyser.fftSize);
	let raf = 0;
	let stopped = false;
	const tick = () => {
		if (stopped) return;
		analyser.getFloatTimeDomainData(buffer);
		let sum = 0;
		for (let i = 0; i < buffer.length; i += 1) sum += buffer[i]! * buffer[i]!;
		onLevel(normalizeOutputLevel(Math.sqrt(sum / buffer.length)));
		raf = requestAnimationFrame(tick);
	};
	raf = requestAnimationFrame(tick);
	const stop = () => {
		if (stopped) return;
		stopped = true;
		cancelAnimationFrame(raf);
		try {
			source?.disconnect();
		} catch {
			/* already disconnected */
		}
		onLevel(0);
	};
	audio.addEventListener("ended", stop);
	audio.addEventListener("error", stop);
	audio.addEventListener("pause", stop);
	return stop;
}
