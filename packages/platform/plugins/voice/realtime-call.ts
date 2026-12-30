// The Realtime API voice controller: a phone-call over OpenAI's (or a self-hosted) Realtime endpoint, distinct from
// the STT→LLM→TTS pipeline in call.ts. Two modes share one controller:
//
// - `speech-to-speech`: the endpoint holds the conversation. The mic streams PCM in; the endpoint streams audio back,
//   played through Web Audio; transcripts show as they arrive.
// - `agent`: the endpoint is only the ears. Its input transcription + server VAD turn speech into a user transcript at
//   each turn boundary; that transcript goes to the session's agent (a normal voice turn), and the agent's reply is
//   spoken through the TTS provider. Tools run through the agent either way.
//
// The credential never reaches this code raw: the server mints an ephemeral token (OpenAI) or passes the self-hosted
// key, and the browser socket authenticates with it as a subprotocol (see realtime-transport.ts). Audio is PCM 16-bit
// at 24 kHz; the mic is resampled from the device rate and playback runs on a 24 kHz context.

import {
	RealtimeClient,
	type RealtimeClientEvents,
	type RealtimeConfig,
	floatToPcm16,
	pcm16ToFloat,
	REALTIME_SAMPLE_RATE,
	resamplePcm16,
	type RealtimeToolCall,
} from "@earendil-works/a-coder-platform/v1/realtime";
import { fetchRealtimeToken, getVoiceSettings, voicePrompt, voiceSession, voiceSetAddendum } from "./api.ts";
import { playCallCue } from "./cues.ts";
import { createBrowserRealtimeTransport, realtimeSubprotocols } from "./realtime-transport.ts";
import { type VoiceSettingsResponse } from "./settings.ts";
import { patchCall, pushCallLog, useVoiceCallStore } from "./store.ts";
import { micAudioConstraints, synthesize } from "./voice.ts";

/** The addendum for a realtime call: keep replies phone-call short. */
const REALTIME_ADDENDUM = [
	"You are on a live voice call. Keep replies brief and natural — one or two short sentences unless asked for more.",
	"Do not use markdown, bullet points, or code blocks; they are spoken, not read.",
].join("\n");

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

class RealtimeVoiceController {
	private settings: VoiceSettingsResponse["settings"] | null = null;
	private sessionId: string | undefined;
	private client: RealtimeClient | null = null;
	/** Microphone capture. */
	private stream: MediaStream | null = null;
	private micContext: AudioContext | null = null;
	private micSource: MediaStreamAudioSourceNode | null = null;
	private micProcessor: ScriptProcessorNode | null = null;
	/** Playback (speech-to-speech streams PCM; agent mode plays TTS through an <audio> element). */
	private playContext: AudioContext | null = null;
	private nextPlayTime = 0;
	private ttsAudio: HTMLAudioElement | null = null;
	private stopped = false;
	/** The agent reply currently being spoken in agent mode. */
	private ttsBusy = false;

	get active(): boolean {
		return useVoiceCallStore.getState().active;
	}

	async start(cwd?: string | null, sessionId?: string | null): Promise<void> {
		if (this.active) return;
		this.stopped = false;
		let response: VoiceSettingsResponse;
		try {
			response = await getVoiceSettings();
		} catch (error) {
			patchCall({ error: errorMessage(error) });
			return;
		}
		this.settings = response.settings;
		const mode = this.settings.voiceRealtimeMode;
		if (mode === "off") {
			patchCall({ error: "Realtime voice mode is off." });
			return;
		}
		if (!response.realtimeConfigured) {
			patchCall({ error: "Realtime endpoint is not configured — set the mode, provider and key under Settings → Voice." });
			return;
		}
		patchCall({
			active: true,
			phase: "connecting",
			level: 0,
			transcript: "",
			agentBusy: false,
			toolLabel: "",
			error: "",
			muted: false,
			realtime: false,
			realtimeReply: "",
			realtimeDone: false,
			realtimeApi: true,
		});
		try {
			const token = await fetchRealtimeToken();
			const config = this.buildConfig(token.token, mode);
			const transport = createBrowserRealtimeTransport({ url: token.url, protocols: realtimeSubprotocols(token.token) });
			this.client = new RealtimeClient({ transport, config, events: this.events() });
			await this.openMic();
			const session = await voiceSession(cwd ?? "", sessionId ?? undefined);
			this.sessionId = session.sessionId;
			await voiceSetAddendum(session.sessionId, REALTIME_ADDENDUM).catch(() => undefined);
			this.client.start();
			if (this.settings.voiceCallCues) playCallCue("connected");
		} catch (error) {
			await this.teardown();
			patchCall({ active: false, phase: "listening", level: 0, error: errorMessage(error) });
		}
	}

	async stop(): Promise<void> {
		if (!this.active) return;
		this.stopped = true;
		const sessionId = this.sessionId;
		this.sessionId = undefined;
		if (sessionId !== undefined) await voiceSetAddendum(sessionId, "").catch(() => undefined);
		await this.teardown();
		if (this.settings?.voiceCallCues) playCallCue("hangup");
		patchCall({
			active: false,
			phase: "listening",
			level: 0,
			agentBusy: false,
			toolLabel: "",
			spokenIndex: 0,
			spokenTotal: 0,
			realtimeApi: false,
		});
	}

	private buildConfig(token: string, mode: "speech-to-speech" | "agent"): RealtimeConfig {
		const settings = this.settings;
		if (settings === null) throw new Error("Settings are not loaded.");
		return {
			provider: settings.voiceRealtimeProvider,
			baseUrl: settings.voiceRealtimeBaseUrl,
			model: settings.voiceRealtimeModel,
			voice: settings.voiceRealtimeVoice,
			credential: token,
			mode,
			instructions: REALTIME_ADDENDUM,
		};
	}

	private events(): RealtimeClientEvents {
		return {
			onReady: () => {
				patchCall({ phase: "listening" });
			},
			onAudio: (samples: Int16Array) => {
				if (this.settings?.voiceRealtimeMode === "speech-to-speech") this.playPcm(samples);
			},
			onUserTranscript: (transcript: string) => {
				patchCall({ transcript });
				pushCallLog(`You: ${transcript}`);
				if (this.settings?.voiceRealtimeMode === "agent") void this.sendUtterance(transcript);
			},
			onAssistantTranscript: (transcript: string, final: boolean) => {
				if (final && transcript.trim() !== "") pushCallLog(`A-Coder: ${transcript.trim()}`);
			},
			onToolCall: (call: RealtimeToolCall) => {
				// Speech-to-speech tool execution routes through the session's agent; wired in a follow-up. Until then,
				// answer the model so the call does not stall, and surface the intent.
				patchCall({ toolLabel: call.name });
				this.client?.submitToolResult(call.callId, JSON.stringify({ ok: false, error: "tool execution is not wired yet" }));
			},
			onSpeechStarted: () => {
				// Barge-in: stop any playback so the user is not talked over.
				this.stopPlayback();
			},
			onError: (error) => {
				patchCall({ error: error.message });
			},
			onClosed: () => {
				if (this.active && !this.stopped) void this.stop();
			},
		};
	}

	// ---- microphone --------------------------------------------------------

	private async openMic(): Promise<void> {
		this.stream = await navigator.mediaDevices.getUserMedia({ audio: micAudioConstraints() });
		const context = new AudioContext();
		if (context.state === "suspended") await context.resume();
		this.micContext = context;
		this.micSource = context.createMediaStreamSource(this.stream);
		// ScriptProcessorNode is deprecated but needs no separate worklet module to bundle inside a chord facet; it
		// hands us the mic as Float32 blocks we resample to 24 kHz PCM and stream to the endpoint.
		const processor = context.createScriptProcessor(4096, 1, 1);
		this.micProcessor = processor;
		const muted = () => useVoiceCallStore.getState().muted;
		processor.onaudioprocess = (event: AudioProcessingEvent) => {
			const input = event.inputBuffer.getChannelData(0);
			this.meterLevel(input);
			if (muted() || this.client === null) return;
			const pcm = floatToPcm16(input);
			this.client.sendAudio(resamplePcm16(pcm, context.sampleRate, REALTIME_SAMPLE_RATE));
		};
		this.micSource.connect(processor);
		// A ScriptProcessorNode only runs when connected to a destination; route it through a zero-gain sink.
		const sink = context.createGain();
		sink.gain.value = 0;
		processor.connect(sink);
		sink.connect(context.destination);
	}

	private meterLevel(input: Float32Array): void {
		let sum = 0;
		for (let i = 0; i < input.length; i++) sum += input[i]! * input[i]!;
		const rms = Math.sqrt(sum / input.length);
		const level = useVoiceCallStore.getState().level;
		// Smooth toward the new RMS so the orb does not flicker.
		patchCall({ level: level * 0.7 + Math.min(1, rms * 4) * 0.3 });
	}

	// ---- playback ----------------------------------------------------------

	private ensurePlayContext(): AudioContext {
		if (this.playContext === null) {
			// 24 kHz so streamed PCM plays without resampling; falls back to the device rate if unsupported.
			try {
				this.playContext = new AudioContext({ sampleRate: REALTIME_SAMPLE_RATE });
			} catch {
				this.playContext = new AudioContext();
			}
		}
		if (this.playContext.state === "suspended") void this.playContext.resume();
		return this.playContext;
	}

	private playPcm(samples: Int16Array): void {
		const context = this.ensurePlayContext();
		const floats = pcm16ToFloat(samples);
		const buffer = context.createBuffer(1, floats.length, context.sampleRate);
		buffer.getChannelData(0).set(floats);
		const source = context.createBufferSource();
		source.buffer = buffer;
		source.connect(context.destination);
		const now = context.currentTime;
		const startAt = Math.max(now, this.nextPlayTime);
		source.start(startAt);
		this.nextPlayTime = startAt + buffer.duration;
		patchCall({ phase: "speaking" });
	}

	private stopPlayback(): void {
		if (this.playContext !== null) {
			// Restart the schedule so queued speech-to-speech audio does not leak into the next turn.
			this.nextPlayTime = 0;
			void this.playContext.close().catch(() => undefined);
			this.playContext = null;
		}
		if (this.ttsAudio !== null) {
			this.ttsAudio.pause();
			this.ttsAudio = null;
		}
	}

	// ---- agent mode --------------------------------------------------------

	private async sendUtterance(text: string): Promise<void> {
		const sessionId = this.sessionId;
		if (sessionId === undefined || text.trim() === "" || this.ttsBusy) return;
		this.ttsBusy = true;
		patchCall({ agentBusy: true, phase: "listening" });
		try {
			const { reply } = await voicePrompt(sessionId, text);
			if (reply.trim() !== "" && !this.stopped) await this.speak(reply);
		} catch (error) {
			patchCall({ error: errorMessage(error) });
		} finally {
			this.ttsBusy = false;
			patchCall({ agentBusy: false });
		}
	}

	private async speak(text: string): Promise<void> {
		const blob = await synthesize(text);
		if (this.stopped) return;
		const url = URL.createObjectURL(blob);
		const audio = new Audio(url);
		this.ttsAudio = audio;
		patchCall({ phase: "speaking" });
		await new Promise<void>((resolve) => {
			audio.onended = () => resolve();
			audio.onerror = () => resolve();
			void audio.play().catch(() => resolve());
		});
		URL.revokeObjectURL(url);
		if (this.ttsAudio === audio) this.ttsAudio = null;
		if (!this.stopped) patchCall({ phase: "listening" });
	}

	// ---- teardown ----------------------------------------------------------

	private async teardown(): Promise<void> {
		this.client?.close();
		this.client = null;
		if (this.micProcessor !== null) {
			this.micProcessor.onaudioprocess = null;
			try {
				this.micProcessor.disconnect();
			} catch {
				/* already disconnected */
			}
			this.micProcessor = null;
		}
		try {
			this.micSource?.disconnect();
		} catch {
			/* already disconnected */
		}
		this.micSource = null;
		this.stream?.getTracks().forEach((track) => track.stop());
		this.stream = null;
		await this.micContext?.close().catch(() => undefined);
		this.micContext = null;
		this.stopPlayback();
		patchCall({ level: 0 });
	}
}

export const realtimeVoice = new RealtimeVoiceController();