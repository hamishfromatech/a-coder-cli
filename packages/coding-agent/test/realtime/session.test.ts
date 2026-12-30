import { describe, expect, it } from "vitest";
import { buildSession } from "../../src/core/realtime/session.ts";
import type { RealtimeConfig, RealtimeTool } from "../../src/core/realtime/types.ts";

const TOOLS: readonly RealtimeTool[] = [
	{ type: "function", name: "computer", description: "control the desktop", parameters: { type: "object" } },
];

function config(overrides: Partial<RealtimeConfig> = {}): RealtimeConfig {
	return {
		provider: "openai",
		baseUrl: "https://api.openai.com/v1",
		model: "gpt-realtime",
		voice: "alloy",
		credential: "test-key",
		mode: "speech-to-speech",
		...overrides,
	};
}

describe("buildSession", () => {
	it("configures speech-to-speech to answer itself, speak, and use the tools", () => {
		const session = buildSession(config({ tools: TOOLS, silenceDurationMs: 800 }));
		expect(session.model).toBe("gpt-realtime");
		expect(session.voice).toBe("alloy");
		expect(session.input_audio_format).toBe("pcm16");
		expect(session.output_audio_format).toBe("pcm16");
		expect(session.output_modalities).toEqual(["audio"]);
		expect(session.turn_detection?.type).toBe("server_vad");
		expect(session.turn_detection?.create_response).toBe(true);
		expect(session.turn_detection?.silence_duration_ms).toBe(800);
		expect(session.tools).toEqual(TOOLS);
		expect(session.input_audio_transcription).toBeUndefined();
	});

	it("configures agent mode for ears only: no response, transcription on, no tools", () => {
		const session = buildSession(config({ mode: "agent", tools: TOOLS }));
		expect(session.output_modalities).toEqual(["text"]);
		expect(session.turn_detection?.create_response).toBe(false);
		expect(session.input_audio_transcription?.model).toBeTruthy();
		expect(session.tools).toBeUndefined();
	});

	it("omits tools when speech-to-speech is given none", () => {
		const session = buildSession(config({ tools: [] }));
		expect(session.tools).toBeUndefined();
	});

	it("passes instructions through when set", () => {
		const session = buildSession(config({ instructions: "Be brief." }));
		expect(session.instructions).toBe("Be brief.");
	});
});
