/**
 * Audio framing for the Realtime API, isomorphic across the desktop webview and the CLI.
 *
 * The wire format is base64 of PCM 16-bit little-endian at 24 kHz mono (`pcm16`), the format the Realtime API
 * recommends and both surfaces can produce exactly. Microphone capture and playback hands us 16-bit PCM samples; these
 * helpers move them to and from the base64 the protocol carries and resample to 24 kHz. (G.711 μ-law/A-law are in the
 * API but not implemented here yet: a lossy codec is only worth shipping once it is verified bit-exact, and `pcm16`
 * covers desktop and CLI voice.)
 *
 * Base64 is done without a platform global where possible: node has `Buffer`, the browser has `btoa`/`atob`. Both
 * paths produce and consume standard base64 of the raw bytes.
 */

/** The sample rate the Realtime API requires for `pcm16`. */
export const REALTIME_SAMPLE_RATE = 24_000;

/** `true` when running where `Buffer` exists (node, bun), else the browser base64 path. */
function hasBuffer(): boolean {
	return (
		typeof globalThis.process !== "undefined" && globalThis.process.versions != null && typeof Buffer !== "undefined"
	);
}

/** Standard base64 of `bytes`. */
export function bytesToBase64(bytes: Uint8Array): string {
	if (hasBuffer()) return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
	let binary = "";
	for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
	return btoa(binary);
}

/** Standard base64 decoded to bytes. */
export function base64ToBytes(base64: string): Uint8Array {
	if (hasBuffer()) {
		const buffer = Buffer.from(base64, "base64");
		return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
	}
	const binary = atob(base64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

/** PCM 16-bit samples to little-endian bytes. */
export function pcm16ToBytes(samples: Int16Array): Uint8Array {
	const bytes = new Uint8Array(samples.length * 2);
	for (let i = 0; i < samples.length; i++) {
		const sample = samples[i]!;
		bytes[i * 2] = sample & 0xff;
		bytes[i * 2 + 1] = (sample >> 8) & 0xff;
	}
	return bytes;
}

/** Little-endian bytes to PCM 16-bit samples (a trailing odd byte is dropped). */
export function bytesToPcm16(bytes: Uint8Array): Int16Array {
	const count = bytes.length >> 1;
	const samples = new Int16Array(count);
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	for (let i = 0; i < count; i++) samples[i] = view.getInt16(i * 2, true);
	return samples;
}

/** PCM 16-bit samples to the base64 the protocol's `input_audio_buffer.append` carries. */
export function pcm16ToBase64(samples: Int16Array): string {
	return bytesToBase64(pcm16ToBytes(samples));
}

/** Base64 output audio to PCM 16-bit samples. */
export function base64ToPcm16(base64: string): Int16Array {
	return bytesToPcm16(base64ToBytes(base64));
}

/** Float samples in `-1..1` (Web Audio, sox f32) to PCM 16-bit. */
export function floatToPcm16(floats: Float32Array): Int16Array {
	const samples = new Int16Array(floats.length);
	for (let i = 0; i < floats.length; i++) {
		const clamped = Math.max(-1, Math.min(1, floats[i]!));
		samples[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
	}
	return samples;
}

/** PCM 16-bit to float samples in `-1..1`. */
export function pcm16ToFloat(samples: Int16Array): Float32Array {
	const floats = new Float32Array(samples.length);
	for (let i = 0; i < samples.length; i++) floats[i] = samples[i]! / 0x7fff;
	return floats;
}

/** Linear resample of PCM 16-bit mono from `fromRate` to `toRate` (the API needs 24 kHz). */
export function resamplePcm16(
	samples: Int16Array,
	fromRate: number,
	toRate: number = REALTIME_SAMPLE_RATE,
): Int16Array {
	if (fromRate === toRate || samples.length === 0) return samples;
	const ratio = fromRate / toRate;
	const length = Math.floor(samples.length / ratio);
	const out = new Int16Array(length);
	for (let i = 0; i < length; i++) {
		const position = i * ratio;
		const index = Math.floor(position);
		const fraction = position - index;
		const a = samples[index]!;
		const b = samples[Math.min(index + 1, samples.length - 1)]!;
		out[i] = Math.round(a + (b - a) * fraction);
	}
	return out;
}
