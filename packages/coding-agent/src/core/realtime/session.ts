/**
 * Builds the `session.update` payload for a realtime call from its {@link RealtimeConfig} and mode.
 *
 * The two modes configure the same session differently:
 * - `speech-to-speech`: the model answers each turn itself (`turn_detection.create_response: true`), speaks
 *   (`output_modalities: ["audio"]`), and may call the tools the caller supplies.
 * - `agent`: the endpoint is only the ears. Server VAD still ends the turn, but no response is generated
 *   (`create_response: false`), input transcription is on so the caller gets the user's words, and the model is asked
 *   for text only — the caller speaks the agent's reply through TTS.
 */

import type { RealtimeConfig, RealtimeSession, RealtimeTurnDetection } from "./types.ts";

/** The default input-transcription model for `agent` mode (live transcription; no VAD of its own, so VAD stays on). */
const DEFAULT_TRANSCRIPTION_MODEL = "gpt-realtime-whisper";

/** The `turn_detection` block for a mode: server VAD, answering itself only in `speech-to-speech`. */
function turnDetection(config: RealtimeConfig): RealtimeTurnDetection {
	return {
		type: "server_vad",
		create_response: config.mode === "speech-to-speech",
		interrupt_response: config.mode === "speech-to-speech",
		...(config.silenceDurationMs === undefined ? {} : { silence_duration_ms: config.silenceDurationMs }),
	};
}

/** The `session.update` payload for `config`. */
export function buildSession(config: RealtimeConfig): RealtimeSession {
	const speechToSpeech = config.mode === "speech-to-speech";
	return {
		model: config.model,
		...(config.instructions === undefined ? {} : { instructions: config.instructions }),
		voice: config.voice,
		input_audio_format: config.inputAudioFormat ?? "pcm16",
		output_audio_format: config.outputAudioFormat ?? "pcm16",
		output_modalities: speechToSpeech ? ["audio"] : ["text"],
		turn_detection: turnDetection(config),
		// Only `agent` mode reads the transcript: it is the caller's input to the agent.
		...(speechToSpeech ? {} : { input_audio_transcription: { model: DEFAULT_TRANSCRIPTION_MODEL } }),
		// Tools belong to the conversation in `speech-to-speech`; in `agent` mode the agent's own tools run the work.
		...(speechToSpeech && config.tools !== undefined && config.tools.length > 0 ? { tools: config.tools } : {}),
	};
}
