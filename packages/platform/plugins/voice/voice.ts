/**
 * Voice plugin audio helpers: OpenAI-compatible speech-to-text and text-to-speech
 * through the plugin's own platform routes (the server calls the user's provider
 * endpoints, so the webview needs neither provider CORS nor native IPC), plus the
 * <audio> playback meter and the reply-to-sentences splitter.
 */

import { synthesizeSpeech, transcribeAudio } from "./api.ts";
import { MIC_DEVICE_STORAGE_KEY } from "./store.ts";
import { normalizeOutputLevel } from "./voice-level.ts";

/** Convert a Blob to a base64 string (without the data: URL prefix). */
function blobToBase64(blob: Blob): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			const dataUrl = reader.result as string;
			const idx = dataUrl.indexOf(",");
			resolve(idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl);
		};
		reader.onerror = () => reject(reader.error ?? new Error("Failed to read audio"));
		reader.readAsDataURL(blob);
	});
}

/** Decode a base64 string into a Blob. */
function base64ToBlob(base64: string, mime: string): Blob {
	const bin = atob(base64);
	const bytes = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
	return new Blob([bytes], { type: mime });
}

/** Transcribe a recorded turn through the STT provider the server holds settings for. */
export async function transcribe(audio: Blob): Promise<string> {
	const audioBase64 = await blobToBase64(audio);
	return await transcribeAudio(audioBase64, audio.type || "audio/webm");
}

/** Synthesize one sentence chunk into an audio Blob ready for playback. */
export async function synthesize(text: string): Promise<Blob> {
	if (!text.trim()) throw new Error("Nothing to synthesize.");
	const { audioBase64, mimeType } = await synthesizeSpeech(text);
	return base64ToBlob(audioBase64, mimeType);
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

/**
 * Meter an <audio> element's real playback amplitude (0..1 RMS) and call
 * `onLevel` every animation frame until it ends. Returns a stop function.
 */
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
		for (let i = 0; i < buffer.length; i += 1) sum += buffer[i] * buffer[i];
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

/** Audio track constraints honoring the picked mic; non-`exact` deviceId, so
 *  a vanished device degrades to the default instead of failing the call. */
export function micAudioConstraints(): MediaTrackConstraints | boolean {
	try {
		const id = localStorage.getItem(MIC_DEVICE_STORAGE_KEY);
		return id ? { deviceId: id } : true;
	} catch {
		return true;
	}
}

/** Max chars per TTS sentence chunk before a hard word wrap. */
const MAX_SENTENCE_CHARS = 280;

/**
 * Split a reply into TTS-sized sentences: sentence-enders first, then hard
 * wraps over MAX_SENTENCE_CHARS on a word boundary. Empty chunks are dropped.
 */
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
		// Hard-wrap oversized chunks on word boundaries.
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
