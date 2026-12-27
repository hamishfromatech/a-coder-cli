/**
 * Voice mode helpers: microphone recording, OpenAI-compatible speech-to-text
 * (POST {base}/audio/transcriptions) and text-to-speech (POST {base}/audio/speech),
 * plus audio playback.
 *
 * Endpoints are user-configured in Settings -> Voice, so any OpenAI-compatible
 * provider works (OpenAI, Azure, local servers, etc.). Auth is sent as
 * `Authorization: Bearer <apiKey>` only when an API key is configured, so
 * keyless local servers work too.
 */

import { invoke } from "@tauri-apps/api/core";
import { platformRequest } from "./platform-server";
import { normalizeOutputLevel } from "./voice-level";

export type VoiceTtsProvider = "local" | "custom";
export type VoiceSttProvider = "local" | "custom";

/** Whether the selected STT/TTS providers have enough configuration to start a call. */
export function voiceEndpointsReady(
	settings: Pick<VoiceSettings, "voiceSttProvider" | "voiceSttBaseUrl" | "voiceTtsProvider" | "voiceTtsBaseUrl">,
): { readonly ready: boolean; readonly missing: readonly ("stt" | "tts")[] } {
	const missing: Array<"stt" | "tts"> = [];
	if (settings.voiceSttProvider !== "local" && settings.voiceSttBaseUrl.trim() === "") missing.push("stt");
	if (settings.voiceTtsProvider !== "local" && settings.voiceTtsBaseUrl.trim() === "") missing.push("tts");
	return { ready: missing.length === 0, missing };
}

export interface VoiceSettings {
	voiceSttProvider: VoiceSttProvider;
	voiceSttLocalModel: string;
	voiceSttBaseUrl: string;
	voiceSttApiKey: string;
	voiceSttModel: string;
	voiceTtsProvider: VoiceTtsProvider;
	voiceTtsBaseUrl: string;
	voiceTtsApiKey: string;
	voiceTtsModel: string;
	voiceTtsVoice: string;
}

/**
 * Normalize a user-supplied base URL to end with `/v1` (no trailing slash).
 * Accepts `https://api.openai.com`, `https://api.openai.com/v1`, or a full
 * `/v1/audio/speech` URL — all collapse to `https://api.openai.com/v1`.
 */
export function normalizeBaseUrl(raw: string): string {
	let url = raw.trim().replace(/\/+$/, "");
	if (!url) return "";
	// Strip a trailing /audio/speech or /audio/transcriptions if the user pasted a full endpoint.
	url = url.replace(/\/audio\/(speech|transcriptions)$/i, "");
	if (!/\/v1$/i.test(url)) {
		url = `${url}/v1`;
	}
	return url;
}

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

/**
 * List the models a voice endpoint offers, via GET {base}/models through the
 * Rust `voice_fetch_json` CORS bridge. Normalizes the OpenAI shape
 * ({ data: [{ id }] }) and lenient alternatives (plain arrays, ids/name keys).
 */
export async function listVoiceModels(baseUrl: string, apiKey: string): Promise<string[]> {
	const raw = await invoke<string>("voice_fetch_json", { baseUrl, apiKey, route: "models" });
	return normalizeCatalog(raw, ["id", "name"]);
}

/**
 * List the voices a TTS endpoint offers, via GET {base}/voices through the
 * Rust `voice_fetch_json` CORS bridge. Accepts plain string arrays, { voices: [...] }
 * and { data: [{ id | name | voice }] } shapes.
 */
export async function listVoiceVoices(baseUrl: string, apiKey: string): Promise<string[]> {
	const raw = await invoke<string>("voice_fetch_json", { baseUrl, apiKey, route: "voices" });
	return normalizeCatalog(raw, ["id", "name", "voice"]);
}

/** Parse a catalog response body into a sorted list of option names. */
function normalizeCatalog(raw: string, keys: string[]): string[] {
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		return [];
	}
	if (typeof value !== "object" || value === null) return [];
	const list: unknown[] = Array.isArray(value)
		? value
		: Array.isArray((value as { data?: unknown[] }).data)
			? (value as { data: unknown[] }).data
			: Array.isArray((value as { voices?: unknown[] }).voices)
				? (value as { voices: unknown[] }).voices
				: [];
	const out = new Set<string>();
	for (const entry of list) {
		if (typeof entry === "string") {
			if (entry.trim()) out.add(entry.trim());
			continue;
		}
		if (typeof entry !== "object") continue;
		for (const key of keys) {
			const v = (entry as Record<string, unknown>)[key];
			if (typeof v === "string" && v.trim()) {
				out.add(v.trim());
				break;
			}
		}
	}
	return Array.from(out).sort((a, b) => a.localeCompare(b));
}

/**
 * Transcribe an audio blob. Routed through the Rust `voice_transcribe` command
 * so the request bypasses webview CORS (providers don't return CORS headers
 * for the tauri:// origin). Returns the transcribed text.
 */
export async function transcribe(
	audio: Blob,
	settings: VoiceSettings,
): Promise<string> {
	const audioBase64 = await blobToBase64(audio);
	if (settings.voiceSttProvider === "local") {
		const response = await platformRequest<{ readonly text?: unknown }>("POST", "/api/voice/transcribe", {
			audioBase64,
			mimeType: audio.type || "audio/webm",
			voiceSttProvider: "local",
			voiceSttLocalModel: settings.voiceSttLocalModel,
		});
		if (response.status < 200 || response.status >= 300) {
			const body = response.body as { readonly message?: unknown; readonly error?: unknown } | null;
			const message = body?.message ?? body?.error;
			throw new Error(typeof message === "string" && message !== "" ? message : `Local speech-to-text failed (${response.status}).`);
		}
		return typeof response.body?.text === "string" ? response.body.text : "";
	}
	if (!settings.voiceSttBaseUrl.trim()) throw new Error("Speech-to-text base URL is not configured.");
	return await invoke<string>("voice_transcribe", {
		audioBase64,
		mimeType: audio.type || "audio/webm",
		settings,
	});
}

/**
 * Synthesize speech. Local mode asks the platform server's on-device PTTS
 * backend; custom mode routes through the Rust `voice_synthesize` command to
 * bypass webview CORS. Returns an audio Blob ready for playback.
 */
export async function synthesize(
	text: string,
	settings: VoiceSettings,
): Promise<Blob> {
	if (!text.trim()) throw new Error("Nothing to synthesize.");
	if (settings.voiceTtsProvider === "local") {
		const response = await platformRequest<{ readonly audioBase64?: unknown; readonly mimeType?: unknown }>(
			"POST",
			"/api/voice/synthesize",
			{
				text,
				voiceTtsProvider: "local",
				voiceTtsVoice: settings.voiceTtsVoice,
			},
		);
		if (response.status < 200 || response.status >= 300) {
			const body = response.body as { readonly message?: unknown; readonly error?: unknown } | null;
			const message = body?.message ?? body?.error;
			throw new Error(typeof message === "string" && message !== "" ? message : `Local text-to-speech failed (${response.status}).`);
		}
		const audioBase64 = response.body?.audioBase64;
		if (typeof audioBase64 !== "string") throw new Error("Local text-to-speech returned no audio.");
		const mimeType = typeof response.body?.mimeType === "string" ? response.body.mimeType : "audio/wav";
		return base64ToBlob(audioBase64, mimeType);
	}
	if (!settings.voiceTtsBaseUrl.trim()) throw new Error("Text-to-speech base URL is not configured.");
	const base64 = await invoke<string>("voice_synthesize", { text, settings });
	return base64ToBlob(base64, "audio/mpeg");
}

let currentAudio: HTMLAudioElement | null = null;

/** Play an audio blob, interrupting any currently-playing voice audio. */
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
 *
 * This is what makes a voice UI honest: the orb moves with the audio you can
 * hear, not with a synthesized sine wave. One shared AudioContext keeps the
 * graph cheap; a per-element MediaElementSource is created once (WebKit allows
 * exactly one per element).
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

export function playAudioBlob(blob: Blob, onLevel?: (level: number) => void): HTMLAudioElement {
	stopAudio();
	const url = URL.createObjectURL(blob);
	const audio = new Audio(url);
	currentAudio = audio;
	if (onLevel) startAudioMeter(audio, onLevel);
	audio.addEventListener("ended", () => {
		URL.revokeObjectURL(url);
		if (currentAudio === audio) currentAudio = null;
	});
	void audio.play().catch(() => {
		// Autoplay can reject before a user gesture; ignore — caller may retry.
	});
	return audio;
}

/** Stop any currently-playing voice audio. */
export function stopAudio(): void {
	if (currentAudio) {
		currentAudio.pause();
		currentAudio.src = "";
		currentAudio = null;
	}
}

/** Whether voice audio is currently playing. */
export function isAudioPlaying(): boolean {
	return !!currentAudio && !currentAudio.paused;
}

/**
 * Microphone recorder. Call start() to begin capturing; stop() returns the
 * recorded audio Blob. Cleans up the stream on stop.
 */
export interface MicRecorder {
	start: () => Promise<void>;
	stop: () => Promise<Blob>;
	cancel: () => void;
}

// The chosen microphone persists across calls and dictation (localStorage;
// the picker on the voice-call start screen writes it).
export const MIC_DEVICE_STORAGE_KEY = "a-coder.voice.micDeviceId";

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

export async function createMicRecorder(): Promise<MicRecorder> {
	const stream = await navigator.mediaDevices.getUserMedia({ audio: micAudioConstraints() });
	// Prefer a widely-supported mime type; fall back to the default.
	const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
		? "audio/webm;codecs=opus"
		: MediaRecorder.isTypeSupported("audio/webm")
			? "audio/webm"
			: "";
	const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
	const chunks: BlobPart[] = [];
	let stopped = false;

	recorder.ondataavailable = (e) => {
		if (e.data.size > 0) chunks.push(e.data);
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
				recorder.onstop = () => {
					stream.getTracks().forEach((t) => t.stop());
					resolve(new Blob(chunks, { type: mimeType || "audio/webm" }));
				};
				recorder.stop();
			}),
		cancel: () => {
			stopped = true;
			try {
				recorder.stop();
			} catch {
				// already stopped
			}
			stream.getTracks().forEach((t) => t.stop());
		},
	};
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
