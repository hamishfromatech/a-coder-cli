/**
 * The OpenAI Realtime API wire protocol, as plain data.
 *
 * This module is isomorphic: it names the events, the session configuration and the audio framing with no platform
 * API, so the desktop webview (browser `WebSocket` + Web Audio) and the CLI (node `ws` + sox/arecord) share one
 * vocabulary. A {@link RealtimeTransport} carries the JSON; {@link RealtimeClient} runs the session and the mode state
 * machine on top of it.
 *
 * Two modes share the protocol:
 * - `speech-to-speech`: the endpoint is the conversation. Client streams microphone PCM in, the server streams audio
 *   and transcripts back, and a function call the model makes is surfaced as a {@link RealtimeToolCall} for the caller
 *   to run through the agent's tools and answer with {@link RealtimeClient.submitToolResult}.
 * - `agent`: the endpoint is only the ears. Input transcription and server VAD turn the microphone into a user
 *   transcript at each turn boundary; no response audio is used (the caller speaks the agent's reply through TTS).
 *
 * Reference: the Realtime client/server event reference and the realtime-conversations guide. Audio is PCM 16-bit
 * little-endian at 24 kHz mono by default (`pcm16`), base64 on the wire; G.711 μ-law (`g711_ulaw`) is the fallback.
 */

/**
 * How audio bytes are encoded on the wire, for input and output independently. Only `pcm16` is implemented: the API
 * also accepts G.711 μ-law/A-law, but a lossy codec is only worth shipping once verified bit-exact, and PCM 16-bit at
 * 24 kHz is what desktop and CLI voice produce.
 */
export type RealtimeAudioFormat = "pcm16";

/** Server voice activity detection: the server decides when a turn ends and (optionally) answers itself. */
export interface RealtimeTurnDetection {
	readonly type: "server_vad";
	/** Answer automatically when a turn ends. `false` in `agent` mode, where the caller drives the reply. */
	readonly create_response?: boolean;
	/** Cut off an in-progress response when the user starts speaking again (barge-in). */
	readonly interrupt_response?: boolean;
	/** Audio to keep before the detected speech, in milliseconds. */
	readonly prefix_padding_ms?: number;
	/** Silence length that ends a turn, in milliseconds. */
	readonly silence_duration_ms?: number;
	/** 0.0..1.0 speech probability threshold. */
	readonly threshold?: number;
}

/** Input transcription runs beside the voice model; the transcript is guidance, not what the model heard. */
export interface RealtimeInputTranscription {
	readonly model?: string;
	readonly language?: string;
}

/** A tool the model may call. `type` is always `"function"`; the arguments are a JSON object schema. */
export interface RealtimeTool {
	readonly type: "function";
	readonly name: string;
	readonly description?: string;
	readonly parameters?: unknown;
}

/** The `session.update` payload: everything that configures a session. */
export interface RealtimeSession {
	readonly model: string;
	readonly instructions?: string;
	readonly voice?: string;
	readonly output_modalities?: readonly ("text" | "audio")[];
	readonly input_audio_format?: RealtimeAudioFormat;
	readonly output_audio_format?: RealtimeAudioFormat;
	readonly turn_detection?: RealtimeTurnDetection | null;
	readonly input_audio_transcription?: RealtimeInputTranscription | null;
	readonly tools?: readonly RealtimeTool[];
	readonly tool_choice?: string;
	readonly max_response_output_tokens?: number | "inf";
}

/** A client event sent to the server. */
export type RealtimeClientEvent =
	| { readonly type: "session.update"; readonly session: RealtimeSession }
	| { readonly type: "input_audio_buffer.append"; readonly audio: string }
	| { readonly type: "input_audio_buffer.commit" }
	| { readonly type: "input_audio_buffer.clear" }
	| {
			readonly type: "response.create";
			readonly response?: {
				readonly output_modalities?: readonly ("text" | "audio")[];
				readonly tool_choice?: string;
			};
	  }
	| { readonly type: "response.cancel" }
	| {
			readonly type: "conversation.item.create";
			readonly item:
				| { readonly type: "input_text"; readonly text: string }
				| { readonly type: "function_call_output"; readonly call_id: string; readonly output: string };
	  };

/** A function call the model made, awaiting the caller's result. */
export interface RealtimeToolCall {
	readonly callId: string;
	readonly name: string;
	/** The accumulated JSON arguments (a string until `done`). */
	readonly arguments: string;
}

/** A server event, narrowed to the ones the client acts on. */
export type RealtimeServerEvent =
	| { readonly type: "session.created"; readonly session?: unknown }
	| { readonly type: "session.updated"; readonly session?: unknown }
	| { readonly type: "input_audio_buffer.speech_started" }
	| { readonly type: "input_audio_buffer.speech_stopped" }
	| { readonly type: "input_audio_buffer.committed" }
	| {
			readonly type: "conversation.item.input_audio_transcription.completed";
			readonly item_id?: string;
			readonly transcript?: string;
			readonly logprobs?: unknown;
			readonly error?: unknown;
			readonly content_index?: number;
			readonly content_type?: string;
			readonly transcript_is_final?: boolean;
			readonly observation_window?: unknown;
	  }
	| {
			readonly type: "response.output_item.added";
			readonly item?: { readonly type?: string; readonly call_id?: string; readonly name?: string };
	  }
	| { readonly type: "response.function_call_arguments.delta"; readonly call_id?: string; readonly delta?: string }
	| { readonly type: "response.function_call_arguments.done"; readonly call_id?: string; readonly arguments?: string }
	| { readonly type: "response.output_audio.delta"; readonly delta?: string }
	| { readonly type: "response.output_audio_transcript.delta"; readonly delta?: string }
	| { readonly type: "response.output_audio_transcript.done"; readonly transcript?: string }
	| { readonly type: "response.output_text.delta"; readonly delta?: string }
	| { readonly type: "response.done"; readonly response?: unknown }
	| {
			readonly type: "error";
			readonly error?: { readonly type?: string; readonly code?: string; readonly message?: string };
	  };

/** The voice mode a realtime call runs in. */
export type RealtimeMode = "speech-to-speech" | "agent";

/** Where the realtime endpoint lives. */
export type RealtimeProviderKind = "openai" | "custom";

/** Everything the client needs to open a session: the endpoint, the credential and the mode. */
export interface RealtimeConfig {
	readonly provider: RealtimeProviderKind;
	/** `https://api.openai.com/v1` for OpenAI; the self-hosted base URL otherwise. */
	readonly baseUrl: string;
	readonly model: string;
	readonly voice: string;
	/** A long-lived API key or OAuth access token; never sent to a browser (the server mints an ephemeral token). */
	readonly credential: string;
	readonly mode: RealtimeMode;
	readonly instructions?: string;
	readonly inputAudioFormat?: RealtimeAudioFormat;
	readonly outputAudioFormat?: RealtimeAudioFormat;
	/** Tools the model may call; only meaningful in `speech-to-speech` mode. */
	readonly tools?: readonly RealtimeTool[];
	/** Silence that ends a turn, in milliseconds (server VAD). */
	readonly silenceDurationMs?: number;
}
