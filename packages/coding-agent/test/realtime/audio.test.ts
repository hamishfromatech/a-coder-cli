import { describe, expect, it } from "vitest";
import {
	base64ToBytes,
	base64ToPcm16,
	bytesToBase64,
	bytesToPcm16,
	floatToPcm16,
	pcm16ToBase64,
	pcm16ToBytes,
	pcm16ToFloat,
	REALTIME_SAMPLE_RATE,
	resamplePcm16,
} from "../../src/core/realtime/audio.ts";

describe("realtime audio framing", () => {
	it("round-trips PCM 16-bit samples through little-endian bytes", () => {
		const samples = Int16Array.from([0, 1, -1, 32_767, -32_768, 1_000, -1_000, 258]);
		const restored = bytesToPcm16(pcm16ToBytes(samples));
		expect(Array.from(restored)).toEqual(Array.from(samples));
	});

	it("round-trips PCM 16-bit samples through base64", () => {
		const samples = Int16Array.from([0, 256, -256, 12_345, -12_345]);
		expect(Array.from(base64ToPcm16(pcm16ToBase64(samples)))).toEqual(Array.from(samples));
	});

	it("round-trips arbitrary bytes through base64, including non-ASCII", () => {
		const bytes = Uint8Array.from([0, 1, 127, 128, 255, 0xfe, 0x80, 0x01]);
		expect(Array.from(base64ToBytes(bytesToBase64(bytes)))).toEqual(Array.from(bytes));
	});

	it("converts float samples in -1..1 to and from PCM 16-bit, clamping out-of-range", () => {
		const floats = Float32Array.from([0, 1, -1, 0.5, -0.5, 2, -2]);
		const pcm = floatToPcm16(floats);
		expect(pcm[0]).toBe(0);
		expect(pcm[1]).toBe(0x7fff);
		expect(pcm[2]).toBe(-0x8000);
		expect(pcm[5]).toBe(0x7fff); // clamped high
		expect(pcm[6]).toBe(-0x8000); // clamped low
		const back = pcm16ToFloat(pcm);
		expect(back[3]!).toBeCloseTo(0.5, 3);
		expect(back[4]!).toBeCloseTo(-0.5, 3);
	});

	it("resamples to 24 kHz, halving the length from 48 kHz", () => {
		const source = Int16Array.from({ length: 480 }, (_, i) => i);
		const resampled = resamplePcm16(source, 48_000, REALTIME_SAMPLE_RATE);
		expect(resampled.length).toBe(240);
		// Linear interpolation keeps the endpoints.
		expect(resampled[0]).toBe(0);
		expect(resampled[resampled.length - 1]!).toBeLessThanOrEqual(479);
	});

	it("leaves samples unchanged when the rate already matches", () => {
		const samples = Int16Array.from([1, 2, 3]);
		expect(resamplePcm16(samples, REALTIME_SAMPLE_RATE)).toBe(samples);
	});
});
