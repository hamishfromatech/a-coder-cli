import { describe, expect, it } from "vitest";
import {
	applyVoiceSettingsPatch,
	DEFAULT_VOICE_SETTINGS,
	normalizeVoiceBaseUrl,
	publicVoiceSettings,
	voiceSettingsResponse,
} from "../plugins/voice/settings.ts";
import { speechify } from "../plugins/voice/speech-text.ts";
import { splitForSpeech } from "../plugins/voice/voice.ts";
import { clampLevel, micThreshold, normalizeMicLevel, normalizeOutputLevel } from "../plugins/voice/voice-level.ts";

describe("voice settings", () => {
	it("normalizes provider base URLs to a single /v1 root", () => {
		expect(normalizeVoiceBaseUrl("https://api.openai.com")).toBe("https://api.openai.com/v1");
		expect(normalizeVoiceBaseUrl("https://api.openai.com/v1/")).toBe("https://api.openai.com/v1");
		expect(normalizeVoiceBaseUrl("http://127.0.0.1:8000/v1/audio/speech")).toBe("http://127.0.0.1:8000/v1");
		expect(normalizeVoiceBaseUrl("  http://localhost:9000/audio/transcriptions  ")).toBe("http://localhost:9000/v1");
		expect(normalizeVoiceBaseUrl("   ")).toBe("");
	});

	it("patches known keys, validates them and rejects unknown ones", () => {
		const next = applyVoiceSettingsPatch(
			{
				voiceSttBaseUrl: "http://127.0.0.1:8000",
				voiceSttApiKey: "  sk-stt  ",
				voiceBargeIn: true,
				voiceCallSilenceMs: 900,
				voiceSpeechMode: "verbatim",
			},
			DEFAULT_VOICE_SETTINGS,
		);
		expect(next).toMatchObject({
			voiceSttBaseUrl: "http://127.0.0.1:8000",
			voiceSttApiKey: "sk-stt",
			voiceBargeIn: true,
			voiceCallSilenceMs: 900,
			voiceSpeechMode: "verbatim",
			// Untouched keys keep their defaults.
			voiceSttProvider: "custom",
			voiceSttLocalModel: "parakeet-unified-en-0.6b",
			voiceTtsProvider: "custom",
			voiceTtsModel: "gpt-4o-mini-tts",
			voiceTtsVoice: "alloy",
		});
		// A null key clears the secret; an empty patch changes nothing.
		expect(applyVoiceSettingsPatch({ voiceSttApiKey: null }, next).voiceSttApiKey).toBe("");
		expect(applyVoiceSettingsPatch({}, next)).toEqual(next);

		expect(() => applyVoiceSettingsPatch({ voiceNope: 1 }, next)).toThrow("unknown voice setting: voiceNope");
		expect(() => applyVoiceSettingsPatch({ voiceTtsModel: 5 }, next)).toThrow("voiceTtsModel must be a string");
		expect(() => applyVoiceSettingsPatch({ voiceBargeIn: "yes" }, next)).toThrow("voiceBargeIn must be a boolean");
		expect(() => applyVoiceSettingsPatch({ voiceCallSilenceMs: Number.NaN }, next)).toThrow(
			"voiceCallSilenceMs must be a number",
		);
		expect(() => applyVoiceSettingsPatch({ voiceMicSensitivity: 2 }, next)).toThrow(
			"voiceMicSensitivity must be between 0 and 1",
		);
		expect(() => applyVoiceSettingsPatch({ voiceSpeechMode: "shout" }, next)).toThrow(
			'voiceSpeechMode must be "concise" or "verbatim"',
		);
		expect(() => applyVoiceSettingsPatch({ voiceTtsProvider: "cloud" }, next)).toThrow(
			'voiceTtsProvider must be "local" or "custom"',
		);
		expect(() => applyVoiceSettingsPatch({ voiceSttProvider: "cloud" }, next)).toThrow(
			'voiceSttProvider must be "local" or "custom"',
		);
		expect(() => applyVoiceSettingsPatch({ voiceRealtimeMode: "telepathy" }, next)).toThrow(
			'voiceRealtimeMode must be "off", "speech-to-speech" or "agent"',
		);
		expect(() => applyVoiceSettingsPatch({ voiceRealtimeProvider: "cloud" }, next)).toThrow(
			'voiceRealtimeProvider must be "openai" or "custom"',
		);
	});

	it("patches the realtime settings and reports when the endpoint is configured", () => {
		// OpenAI is configured by default; a custom provider needs a base URL.
		expect(voiceSettingsResponse(DEFAULT_VOICE_SETTINGS).realtimeConfigured).toBe(true);
		const custom = applyVoiceSettingsPatch({ voiceRealtimeProvider: "custom" }, DEFAULT_VOICE_SETTINGS);
		expect(voiceSettingsResponse(custom).realtimeConfigured).toBe(false);
		const withUrl = applyVoiceSettingsPatch({ voiceRealtimeBaseUrl: "http://localhost:9000" }, custom);
		expect(voiceSettingsResponse(withUrl).realtimeConfigured).toBe(true);
		// The mode, provider, model and voice patch through; the key is a secret the public copy hides.
		const patched = applyVoiceSettingsPatch(
			{
				voiceRealtimeMode: "agent",
				voiceRealtimeModel: "gpt-realtime-test",
				voiceRealtimeVoice: "nova",
				voiceRealtimeApiKey: "sk-x",
			},
			DEFAULT_VOICE_SETTINGS,
		);
		expect(patched.voiceRealtimeMode).toBe("agent");
		expect(patched.voiceRealtimeModel).toBe("gpt-realtime-test");
		expect(patched.voiceRealtimeVoice).toBe("nova");
		expect(patched.voiceRealtimeApiKey).toBe("sk-x");
		expect("voiceRealtimeApiKey" in publicVoiceSettings(patched)).toBe(false);
		// Clearing the key accepts null.
		expect(applyVoiceSettingsPatch({ voiceRealtimeApiKey: null }, patched).voiceRealtimeApiKey).toBe("");
	});

	it("answers with public settings only and reports which provider is configured", () => {
		expect(voiceSettingsResponse(DEFAULT_VOICE_SETTINGS)).toMatchObject({
			sttConfigured: false,
			ttsConfigured: false,
		});
		const configured = applyVoiceSettingsPatch(
			{ voiceSttBaseUrl: "http://localhost:8000", voiceTtsBaseUrl: "http://localhost:8000" },
			DEFAULT_VOICE_SETTINGS,
		);
		const answer = voiceSettingsResponse(configured);
		expect(answer).toMatchObject({ sttConfigured: true, ttsConfigured: true });
		const local = applyVoiceSettingsPatch({ voiceTtsProvider: "local" }, DEFAULT_VOICE_SETTINGS);
		expect(voiceSettingsResponse(local)).toMatchObject({ ttsConfigured: true });
		expect(publicVoiceSettings(local).voiceTtsProvider).toBe("local");
		const localStt = applyVoiceSettingsPatch({ voiceSttProvider: "local" }, DEFAULT_VOICE_SETTINGS);
		expect(voiceSettingsResponse(localStt)).toMatchObject({ sttConfigured: true });
		expect(publicVoiceSettings(localStt).voiceSttProvider).toBe("local");
		expect("voiceSttApiKey" in answer.settings).toBe(false);
		expect("voiceTtsApiKey" in answer.settings).toBe(false);
		expect("voiceRealtimeApiKey" in answer.settings).toBe(false);
		// The public copy carries every non-secret setting.
		expect(Object.keys(publicVoiceSettings(DEFAULT_VOICE_SETTINGS)).sort()).toEqual(
			Object.keys(DEFAULT_VOICE_SETTINGS)
				.filter((key) => key !== "voiceSttApiKey" && key !== "voiceTtsApiKey" && key !== "voiceRealtimeApiKey")
				.sort(),
		);
	});
});

describe("spoken reply text", () => {
	it("strips markup, paths and identifiers from the spoken copy", () => {
		const md = [
			"## Summary",
			"Fixed `src/lib/voice.ts` and the [pull request](https://example.com/pr/1).",
			"",
			"- first item",
			"- second item",
			"",
			"| a | b |",
			"| - | - |",
			"",
			"Commit 3f2a9c1d8e7b6a5f4c3d2e1b0a9f8e7d and id 123e4567-e89b-12d3-a456-426614174000.",
		].join("\n");
		const spoken = speechify(md);
		expect(spoken).toContain("Summary");
		expect(spoken).toContain("the file");
		expect(spoken).toContain("the pull request");
		expect(spoken).toContain("a hash");
		expect(spoken).toContain("an identifier");
		expect(spoken).not.toContain("https://");
		expect(spoken).not.toContain("##");
		expect(spoken).not.toContain("|");
	});

	it("speaks a marker for code blocks and falls back for code-only replies", () => {
		expect(speechify("Here is the fix:\n\n```ts\nconst a = 1;\n```\nThat should do it.")).toBe(
			"Here is the fix: With a code sample. That should do it.",
		);
		expect(speechify("```ts\nconst a = 1;\nconsole.log(a);\n```")).toBe("The reply is in the transcript.");
		expect(speechify("")).toBe("The reply is in the transcript.");
		// Verbatim mode is the identity.
		const raw = "**bold** `src/a.ts` https://example.com";
		expect(speechify(raw, { mode: "verbatim" })).toBe(raw);
	});
});

describe("speech splitting and metering", () => {
	it("splits a reply into TTS-sized sentence chunks", () => {
		expect(splitForSpeech("  ")).toEqual([]);
		expect(splitForSpeech("One. Two! Three?")).toEqual(["One.", "Two!", "Three?"]);
		const long = `${"word ".repeat(120)}.`;
		const chunks = splitForSpeech(long);
		expect(chunks.length).toBeGreaterThan(1);
		for (const chunk of chunks) {
			expect(chunk.length).toBeLessThanOrEqual(280);
			expect(chunk).not.toMatch(/^\s|\s$/);
		}
	});

	it("maps mic sensitivity and levels to the orb's 0..1 range", () => {
		expect(clampLevel(-1)).toBe(0);
		expect(clampLevel(2)).toBe(1);
		// Higher sensitivity lowers the speech threshold above the same noise floor.
		expect(micThreshold(0.01, 1)).toBeLessThan(micThreshold(0.01, 0));
		expect(micThreshold(0.01, 0.5)).toBeGreaterThanOrEqual(0.012);
		expect(normalizeMicLevel(0, 0.004, 0.05)).toBe(0);
		expect(normalizeMicLevel(0.5, 0.004, 0.05)).toBe(1);
		expect(normalizeMicLevel(0.05, 0.004, 0.05)).toBeGreaterThan(0);
		expect(normalizeMicLevel(0.05, 0.004, 0.05)).toBeLessThan(1);
		expect(normalizeOutputLevel(0)).toBe(0);
		expect(normalizeOutputLevel(0.12)).toBe(1);
		expect(normalizeOutputLevel(10)).toBe(1);
	});
});
