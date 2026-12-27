import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();
const platformRequestMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
	invoke: (...args: unknown[]) => invokeMock(...args),
}));

vi.mock("./platform-server", () => ({
	platformRequest: (...args: unknown[]) => platformRequestMock(...args),
}));

import { synthesize, transcribe, type VoiceSettings , voiceEndpointsReady } from "./voice";

const baseSettings: VoiceSettings = {
	voiceSttProvider: "custom",
	voiceSttLocalModel: "parakeet-unified-en-0.6b",
	voiceSttBaseUrl: "",
	voiceSttApiKey: "",
	voiceSttModel: "whisper-1",
	voiceTtsProvider: "local",
	voiceTtsBaseUrl: "",
	voiceTtsApiKey: "",
	voiceTtsModel: "gpt-4o-mini-tts",
	voiceTtsVoice: "Easton",
};

describe("voice synthesis routing", () => {
	beforeEach(() => {
		invokeMock.mockReset();
		platformRequestMock.mockReset();
	});

	it("routes local PTTS synthesis through the platform voice route", async () => {
		const wav = Buffer.from("RIFF0000WAVE").toString("base64");
		platformRequestMock.mockResolvedValue({
			status: 200,
			body: { audioBase64: wav, mimeType: "audio/wav" },
		});
		const blob = await synthesize("Hello from local", baseSettings);
		expect(platformRequestMock).toHaveBeenCalledWith("POST", "/api/voice/synthesize", {
			text: "Hello from local",
			voiceTtsProvider: "local",
			voiceTtsVoice: "Easton",
		});
		expect(invokeMock).not.toHaveBeenCalled();
		expect(blob.type).toBe("audio/wav");
		expect(blob.size).toBe("RIFF0000WAVE".length);
	});

	it("keeps custom OpenAI-compatible endpoints on the Rust CORS bridge", async () => {
		invokeMock.mockResolvedValue(Buffer.from("mp3-bytes").toString("base64"));
		const blob = await synthesize("Hello custom", {
			...baseSettings,
			voiceTtsProvider: "custom",
			voiceTtsBaseUrl: "http://127.0.0.1:9000/v1",
			voiceTtsVoice: "nova",
		});
		expect(invokeMock).toHaveBeenCalledWith("voice_synthesize", {
			text: "Hello custom",
			settings: expect.objectContaining({ voiceTtsProvider: "custom", voiceTtsVoice: "nova" }),
		});
		expect(platformRequestMock).not.toHaveBeenCalled();
		expect(blob.type).toBe("audio/mpeg");
	});

	it("routes local pi-voice transcription through the platform voice route", async () => {
		platformRequestMock.mockResolvedValue({ status: 200, body: { text: "hello local" } });
		const text = await transcribe(new Blob(["recorded"], { type: "audio/webm" }), {
			...baseSettings,
			voiceSttProvider: "local",
		});
		expect(text).toBe("hello local");
		expect(platformRequestMock).toHaveBeenCalledWith(
			"POST",
			"/api/voice/transcribe",
			expect.objectContaining({
				voiceSttProvider: "local",
				voiceSttLocalModel: "parakeet-unified-en-0.6b",
				mimeType: "audio/webm",
			}),
		);
		expect(invokeMock).not.toHaveBeenCalled();
	});

	it("surfaces a local backend error message", async () => {
		platformRequestMock.mockResolvedValue({
			status: 400,
			body: { message: "Local text-to-speech needs the ptts Python package." },
		});
		await expect(synthesize("Hello", baseSettings)).rejects.toThrow(/ptts Python package/);
	});
});

describe("voice call endpoint readiness", () => {
	it("accepts local providers without base URLs and flags missing custom endpoints", () => {
		expect(
			voiceEndpointsReady({
				voiceSttProvider: "local",
				voiceSttBaseUrl: "",
				voiceTtsProvider: "local",
				voiceTtsBaseUrl: "",
			}).ready,
		).toBe(true);
		expect(
			voiceEndpointsReady({
				voiceSttProvider: "custom",
				voiceSttBaseUrl: " ",
				voiceTtsProvider: "local",
				voiceTtsBaseUrl: "",
			}).missing,
		).toEqual(["stt"]);
		expect(
			voiceEndpointsReady({
				voiceSttProvider: "local",
				voiceSttBaseUrl: "",
				voiceTtsProvider: "custom",
				voiceTtsBaseUrl: "http://127.0.0.1:8880/v1",
			}).ready,
		).toBe(true);
	});
});
