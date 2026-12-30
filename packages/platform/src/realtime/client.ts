/**
 * The realtime client: runs one OpenAI Realtime session over a {@link RealtimeTransport} and drives the mode state
 * machine on top of it.
 *
 * It owns the protocol, not the audio. The caller feeds microphone PCM (as base64, via {@link RealtimeClient.sendAudio})
 * and receives, through the {@link RealtimeClientEvents}:
 * - output audio deltas (`speech-to-speech`), to play;
 * - the user's transcript at each turn boundary (`agent` mode), to send to the agent;
 * - the assistant's transcript, for display;
 * - {@link RealtimeToolCall}s the model made (`speech-to-speech`), which the caller runs through the agent's tools and
 *   answers with {@link RealtimeClient.submitToolResult}.
 *
 * It never touches a microphone, a speaker or a credential: those live in the surface (webview Web Audio, CLI
 * sox/arecord) and the auth layer. {@link RealtimeClient.interrupt} is barge-in: it cancels the in-progress response and
 * clears the input buffer.
 */

import { base64ToPcm16, pcm16ToBase64 } from "./audio.ts";
import { buildSession } from "./session.ts";
import type { RealtimeTransport } from "./transport.ts";
import type { RealtimeClientEvent, RealtimeConfig, RealtimeServerEvent, RealtimeToolCall } from "./types.ts";

/** What the client tells its caller. */
export interface RealtimeClientEvents {
	/** Output audio for `speech-to-speech`, as PCM 16-bit samples to play. */
	onAudio?(samples: Int16Array): void;
	/** The user's finished utterance, as text (`agent` mode input transcription). */
	onUserTranscript?(transcript: string): void;
	/** The assistant's speech transcript, incrementally and finally. */
	onAssistantTranscript?(transcript: string, final: boolean): void;
	/** The model made a tool call; run it through the agent and answer with {@link RealtimeClient.submitToolResult}. */
	onToolCall?(call: RealtimeToolCall): void;
	/** Server VAD: the user started or stopped speaking. */
	onSpeechStarted?(): void;
	onSpeechStopped?(): void;
	/** A server error, or a transport failure. */
	onError?(error: { code?: string; message: string }): void;
	/** The session is open and ready for audio. */
	onReady?(): void;
	/** The socket closed. */
	onClosed?(info: { code?: number; reason?: string }): void;
}

/** The client's live state. */
export type RealtimeClientState = "idle" | "connecting" | "ready" | "closed";

/** Options for {@link RealtimeClient}. */
export interface RealtimeClientOptions {
	readonly transport: RealtimeTransport;
	readonly config: RealtimeConfig;
	readonly events?: RealtimeClientEvents;
}

/** A realtime session in flight. */
export class RealtimeClient {
	#transport: RealtimeTransport;
	#config: RealtimeConfig;
	#events: RealtimeClientEvents;
	#state: RealtimeClientState = "idle";
	/** Function calls being accumulated, by call id, until `response.function_call_arguments.done`. */
	#pendingCalls = new Map<string, { name: string; arguments: string }>();

	constructor(options: RealtimeClientOptions) {
		this.#transport = options.transport;
		this.#config = options.config;
		this.#events = options.events ?? {};
	}

	get state(): RealtimeClientState {
		return this.#state;
	}

	get mode(): RealtimeConfig["mode"] {
		return this.#config.mode;
	}

	/** Open the session: attach handlers, send `session.update`, and mark ready on `session.created`/`updated`. */
	start(): void {
		if (this.#state !== "idle") return;
		this.#state = "connecting";
		this.#transport.onMessage((data) => this.#onMessage(data));
		this.#transport.onClose((info) => {
			this.#state = "closed";
			this.#events.onClosed?.(info);
		});
		this.#transport.onError((error) => {
			this.#events.onError?.({ message: error instanceof Error ? error.message : String(error) });
		});
		this.#send({ type: "session.update", session: buildSession(this.#config) });
	}

	/** Feed microphone audio (already PCM 16-bit at the session rate) to the server's input buffer. */
	sendAudio(samples: Int16Array): void {
		if (this.#state !== "ready" && this.#state !== "connecting") return;
		this.#send({ type: "input_audio_buffer.append", audio: pcm16ToBase64(samples) });
	}

	/** Answer a tool call the model made: hand back its output and ask for the next response. */
	submitToolResult(callId: string, output: string): void {
		this.#send({
			type: "conversation.item.create",
			item: { type: "function_call_output", call_id: callId, output },
		});
		this.#send({ type: "response.create", response: { tool_choice: "none" } });
	}

	/** Barge-in: cancel the in-progress response and drop any buffered input. */
	interrupt(): void {
		this.#send({ type: "response.cancel" });
		this.#send({ type: "input_audio_buffer.clear" });
		this.#pendingCalls.clear();
	}

	/** Close the session and detach the transport. */
	close(): void {
		if (this.#state === "closed") return;
		this.#transport.onMessage(null);
		this.#transport.onClose(null);
		this.#transport.onError(null);
		this.#transport.close();
		this.#state = "closed";
	}

	#send(event: RealtimeClientEvent): void {
		this.#transport.send(JSON.stringify(event));
	}

	#onMessage(data: string): void {
		let event: RealtimeServerEvent;
		try {
			event = JSON.parse(data) as RealtimeServerEvent;
		} catch {
			return;
		}
		switch (event.type) {
			case "session.created":
			case "session.updated":
				this.#state = "ready";
				this.#events.onReady?.();
				break;
			case "input_audio_buffer.speech_started":
				this.#events.onSpeechStarted?.();
				break;
			case "input_audio_buffer.speech_stopped":
				this.#events.onSpeechStopped?.();
				break;
			case "conversation.item.input_audio_transcription.completed":
				if (event.transcript) this.#events.onUserTranscript?.(event.transcript);
				break;
			case "response.output_audio.delta":
				if (event.delta) this.#events.onAudio?.(base64ToPcm16(event.delta));
				break;
			case "response.output_audio_transcript.delta":
				if (event.delta) this.#events.onAssistantTranscript?.(event.delta, false);
				break;
			case "response.output_audio_transcript.done":
				this.#events.onAssistantTranscript?.(event.transcript ?? "", true);
				break;
			case "response.output_item.added":
				if (event.item?.type === "function_call" && event.item.call_id) {
					this.#pendingCalls.set(event.item.call_id, { name: event.item.name ?? "", arguments: "" });
				}
				break;
			case "response.function_call_arguments.delta":
				if (event.call_id) {
					const pending = this.#pendingCalls.get(event.call_id);
					if (pending)
						this.#pendingCalls.set(event.call_id, {
							...pending,
							arguments: pending.arguments + (event.delta ?? ""),
						});
				}
				break;
			case "response.function_call_arguments.done":
				if (event.call_id) {
					const pending = this.#pendingCalls.get(event.call_id);
					const completed = event.arguments ?? pending?.arguments ?? "";
					this.#pendingCalls.delete(event.call_id);
					this.#events.onToolCall?.({
						callId: event.call_id,
						name: pending?.name ?? "",
						arguments: completed,
					});
				}
				break;
			case "error":
				this.#events.onError?.({
					code: event.error?.code ?? event.error?.type,
					message: event.error?.message ?? "realtime error",
				});
				break;
			default:
				break;
		}
	}
}
