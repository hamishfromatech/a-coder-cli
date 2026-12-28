/**
 * Voice call mode for the Voice plugin: a hands-free, voice-operated loop
 * wrapped around the platform session for the panel's project folder —
 * mic → STT → spoken turn → agent run → TTS reply → mic again, until the user
 * ends the call. One button to enter, one to leave.
 *
 * Turn-taking without a manual stop press is a plain RMS gate on the mic
 * stream (Web Audio AnalyserNode): an utterance is confirmed after a short
 * burst above the open threshold and ends after `voiceCallSilenceMs` of quiet
 * below it (or a hard utterance cap). No ML VAD — STT/TTS live on the user's
 * local OpenAI-compatible servers and are called by this plugin's server facet;
 * everything else is signal math.
 *
 * The call talks to the platform: speech goes through the plugin's own routes,
 * the reply arrives from the session worker's event feed, and the phone-call
 * system-prompt addendum is set on the session for the length of the call. A
 * shared screen's newest changed frame rides along as an image attachment on
 * the utterance.
 *
 * Interruption model (half-duplex by default): while the reply is speaking,
 * the recorder turn is parked; Space/Escape/card buttons stop playback and
 * reopen the mic immediately. With `voiceBargeIn` on, the mic meter stays
 * armed while speaking and a sustained loud burst auto-barges. Audio captured
 * during TTS is always discarded (speaker echo would poison the next
 * transcription), so after a barge the user speaks fresh.
 */

import { screenShare, useScreenShareStore } from "./screen-share.ts";
import { playCallCue } from "./cues.ts";
import {
	getVoiceSettings,
	type VoiceAttachment,
	voiceApprovals,
	voiceFollowUp,
	voicePrompt,
	voiceRespondApproval,
	voiceSession,
	voiceSessionEvents,
	voiceSetAddendum,
} from "./api.ts";
import {
	describeApprovalRequest,
	parseApprovalAnswer,
	voiceApprovalPolicy,
	type VoiceApprovalRow,
} from "./approval-policy.ts";
import {
	DEFAULT_VOICE_SETTINGS,
	type PublicVoiceSettings,
	publicVoiceSettings,
	type VoiceSettingsResponse,
} from "./settings.ts";
import { speechify } from "./speech-text.ts";
import { patchCall, pushCallLog, useVoiceCallStore } from "./store.ts";
import { micAudioConstraints, splitForSpeech, startAudioMeter, synthesize, transcribe } from "./voice.ts";
import { micThreshold, normalizeMicLevel } from "./voice-level.ts";

// ---------------------------------------------------------------------------
// The phone-call style system prompt: set on the session while a call is live,
// cleared when it ends.
// ---------------------------------------------------------------------------

export const VOICE_CALL_ADDENDUM = [
	"You are on a live voice call. The user is speaking; their turns arrive as transcribed speech.",
	"Respond conversationally, like a natural phone call:",
	"- Short, spoken-first answers — 1 to 3 sentences unless asked for more; lead with the answer.",
	"- No markdown, lists, code fences, headings, or emoji; write anything you would say out loud.",
	"- Numbers, paths and identifiers: say them in words a listener can follow, then follow up in text if asked.",
	"- You may still perform coding work; describe what you did in words and keep long output in the text session, not in your spoken reply.",
	"- If the request is ambiguous, ask one short clarifying question instead of guessing.",
].join("\n");

/** Extra guidance for a call when Realtime Computer Use is on. */
export const VOICE_CALL_REALTIME_COMPUTER_ADDENDUM = [
	"Realtime Computer Use is enabled for this call: you may use the computer tool (capture, and action='task' for multi-step goals) to operate the desktop while the user talks to you.",
	"- Capture the screen first and plan from what is actually there; keep the work in small steps.",
	"- Say briefly what you are about to do before a step that changes something, and read the result back after.",
	"- Risky actions (sending, deleting, paying, signing in, credentials) still need confirmation — ask the user out loud and wait for their answer.",
].join("\n");

/** The full call addendum: phone-call style, plus Realtime Computer Use guidance when enabled. */
export function voiceCallAddendum(realtimeComputerUse: boolean): string {
	return realtimeComputerUse
		? `${VOICE_CALL_ADDENDUM}\n\n${VOICE_CALL_REALTIME_COMPUTER_ADDENDUM}`
		: VOICE_CALL_ADDENDUM;
}

// ---------------------------------------------------------------------------
// Tuning constants (deliberately not settings — they are signal constants).
// ---------------------------------------------------------------------------

/** RMS level the mic must hold before an utterance is considered begun. */
const OPEN_THRESHOLD = 0.05;
/** Sustained loud time before a barge fires (ms) — rejects clicks/thuds. */
const BARGE_HOLD_MS = 300;
/** Speech must be confirmed this long before endpointing is active (ms). */
const SPEECH_CONFIRM_MS = 250;
/** Quiet/dead-air grace after a barge or TTS before the mic reopens (ms). */
const BARGE_SETTLE_MS = 600;
/** Cue bank variants the call plays when it connects and hangs up (see the shell's `completion-sound.ts`). */
const CUE_CALL_CONNECTED = 7;
const CUE_CALL_HANGUP = 5;
/** Meter + endpoint state-machine poll interval (ms). */
const METER_INTERVAL_MS = 50;
/** Session event feed poll interval while a call is live (ms). */
const EVENT_INTERVAL_MS = 150;
/** Level smoothing factor for the store value (EMA). */
const LEVEL_SMOOTHING = 0.3;

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

// ---------------------------------------------------------------------------
// Session event decoding: the worker forwards AgentSession events as JSON rows.
// ---------------------------------------------------------------------------

/** Text of an assistant message's content (plain string or text parts). */
export function assistantText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const part of content) {
		if (part === null || typeof part !== "object") continue;
		const record = part as Record<string, unknown>;
		if (record.type === "text" && typeof record.text === "string") parts.push(record.text);
	}
	return parts.join("\n").trim();
}

/** The last assistant reply among an `agent_end` event's messages. */
export function lastAssistantReply(messages: unknown): string {
	if (!Array.isArray(messages)) return "";
	for (let i = messages.length - 1; i >= 0; i -= 1) {
		const message = messages[i];
		if (message === null || typeof message !== "object") continue;
		const record = message as Record<string, unknown>;
		if (record.role !== "assistant") continue;
		return assistantText(record.content);
	}
	return "";
}

/** First tool-call block in an assistant message, for the activity chip. */
function firstToolCallName(message: unknown): string | undefined {
	if (message === null || typeof message !== "object") return undefined;
	const content = (message as Record<string, unknown>).content;
	if (!Array.isArray(content)) return undefined;
	for (const part of content) {
		if (part === null || typeof part !== "object") continue;
		const record = part as Record<string, unknown>;
		if (record.type === "toolCall" && typeof record.name === "string" && record.name !== "") return record.name;
	}
	return undefined;
}

// ---------------------------------------------------------------------------
// Speech queue: fetch sentence N+1 while playing N, ordered playback.
// ---------------------------------------------------------------------------

class SpeechQueue {
	private readonly sentences: string[];
	private readonly onIndex: (index: number) => void;
	private stopped = false;
	private skippingCurrent = false;
	private current: HTMLAudioElement | null = null;

	constructor(sentences: string[], onIndex: (index: number) => void) {
		this.sentences = sentences;
		this.onIndex = onIndex;
	}

	/** Abort the whole queue. */
	stop(): void {
		if (this.stopped) return;
		this.stopped = true;
		if (this.current) {
			this.current.pause();
			this.current = null;
		}
	}

	/** Stop only the sentence currently playing; the queue keeps going. */
	skipCurrent(): void {
		if (this.stopped) return;
		this.skippingCurrent = true;
		if (this.current) {
			this.current.pause();
			this.current = null;
		}
	}

	/** Play every sentence in order; resolves "done" or "stopped". */
	async run(): Promise<"done" | "stopped"> {
		let prefetch: Promise<Blob> | null = null;
		try {
			for (let i = 0; i < this.sentences.length; i += 1) {
				if (this.stopped) return "stopped";
				this.onIndex(i);
				if (!prefetch) prefetch = this.synthesizeSentence(i);
				const blobPromise = prefetch;
				// Start the next fetch while this sentence's audio resolves below.
				prefetch = i + 1 < this.sentences.length ? this.synthesizeSentence(i + 1) : null;
				const blob = await blobPromise;
				if (this.stopped) return "stopped";
				const finished = await this.playBlob(blob);
				if (this.stopped) return "stopped";
				if (!finished && !this.skippingCurrent) return "done"; // playback error
				this.skippingCurrent = false;
			}
			return "done";
		} catch (e) {
			if (!this.stopped) {
				// TTS failed mid-answer: degrade to text-only for this turn.
				console.warn("[voice-call] TTS failed", e);
			}
			return "done";
		}
	}

	private synthesizeSentence(i: number): Promise<Blob> {
		return synthesize(this.sentences[i]);
	}

	/** Await playback end. Resolves false when stopped/skipped/errored. */
	private playBlob(blob: Blob): Promise<boolean> {
		return new Promise((resolve) => {
			if (this.stopped || this.skippingCurrent) {
				resolve(false);
				return;
			}
			const url = URL.createObjectURL(blob);
			const audio = new Audio(url);
			this.current = audio;
			// Drive the orb with the reply you can actually hear.
			const stopMeter = startAudioMeter(audio, (level) => {
				if (useVoiceCallStore.getState().phase === "speaking") patchCall({ level });
			});
			const finish = (played: boolean) => {
				stopMeter();
				URL.revokeObjectURL(url);
				if (this.current === audio) this.current = null;
				resolve(played);
			};
			audio.addEventListener("ended", () => finish(true));
			audio.addEventListener("error", () => finish(false));
			void audio.play().catch(() => finish(false));
		});
	}
}

/** A MediaRecorder over the shared call stream (analyser keeps it). */
function createMicRecorderFromStream(stream: MediaStream | null): {
	start: () => Promise<void>;
	stop: () => Promise<Blob>;
	cancel: () => void;
} {
	if (!stream) throw new Error("Microphone stream unavailable");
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
				recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType || "audio/webm" }));
				recorder.stop();
			}),
		cancel: () => {
			stopped = true;
			try {
				recorder.stop();
			} catch {
				// already stopped
			}
		},
	};
}

// ---------------------------------------------------------------------------
// The controller.
// ---------------------------------------------------------------------------

class VoiceCallController {
	private settings: PublicVoiceSettings = publicVoiceSettings(DEFAULT_VOICE_SETTINGS);
	private cwd: string | undefined;
	/** The chat session the panel was showing when the call started; the call binds to it when given. */
	private requestedSessionId: string | undefined;
	private sessionId: string | undefined;
	private eventsCursor = 0;
	private eventTimer: number | null = null;
	private eventInFlight = false;
	private keyHandler: ((event: KeyboardEvent) => void) | null = null;
	private stream: MediaStream | null = null;
	private recorder: { start: () => Promise<void>; stop: () => Promise<Blob>; cancel: () => void } | null = null;
	private ctx: AudioContext | null = null;
	private analyser: AnalyserNode | null = null;
	private noiseFloor = 0.004;
	private calibrationSamples: number[] = [];
	private calibratingUntil = 0;
	private meterTimer: number | null = null;
	/** True while speech is confirmed in the current listening turn. */
	private utteranceActive = false;
	/** Last meter tick that was loud, 0 before a confirmed utterance. */
	private lastLoudAt = 0;
	private utteranceStartAt = 0;
	/** Drop the captured turn (echo from TTS / barge / mute boundary). */
	private discardTurn = false;
	/** Meters stay inert until this instant (post-barge/post-TTS settle). */
	private bargeSettleUntil = 0;
	/** Speech playback while a reply is voiced. */
	private speechQueue: SpeechQueue | null = null;
	/** How long the mic has been loud during an armed barge attempt. */
	private bargeLoudSince = 0;
	/** Whether the text-only-model screen-share warning was already logged this call. */
	private warnedNoVision = false;
	/** Pending tool approval the call is asking the user about aloud. */
	private pendingApproval: { readonly id: string } | null = null;
	/** Approval rows already auto-answered or asked this call. */
	private handledApprovals = new Set<string>();

	/** Whether a call is live. */
	get active(): boolean {
		return useVoiceCallStore.getState().active;
	}

	// ---- lifecycle ----------------------------------------------------------

	async start(cwd?: string | null, sessionId?: string | null): Promise<void> {
		if (this.active) return;
		let response: VoiceSettingsResponse;
		try {
			response = await getVoiceSettings();
		} catch (e) {
			patchCall({ error: errorMessage(e) });
			return;
		}
		this.settings = response.settings;
		if (!response.sttConfigured || !response.ttsConfigured) {
			patchCall({
				error: "Speech not configured — set your STT endpoint and choose Local or a custom TTS endpoint under Settings → Voice, then start a call.",
			});
			return;
		}
		this.cwd = cwd ?? undefined;
		this.requestedSessionId = sessionId ?? undefined;
		this.warnedNoVision = false;
		this.handledApprovals.clear();
		this.pendingApproval = null;
		patchCall({
			active: true,
			phase: "connecting",
			level: 0,
			transcript: "",
			agentBusy: false,
			toolLabel: "",
			spokenIndex: 0,
			spokenTotal: 0,
			error: "",
			muted: false,
			realtime: this.settings.voiceRealtimeComputerUse,
			realtimeReply: "",
			realtimeDone: false,
		});
		try {
			await this.openMic();
			const sessionId = await this.ensureSession();
			// Phone-call conversation style while the call is live (+ computer-use guidance when enabled).
			await voiceSetAddendum(sessionId, voiceCallAddendum(this.settings.voiceRealtimeComputerUse)).catch(() => undefined);
			this.startEventWatch();
			this.installKeyHandlers();
			if (this.settings.voiceCallCues) playCallCue("connected");
			// Realtime Computer Use lives in the floating HUD: open it for the call.
			if (this.settings.voiceRealtimeComputerUse && typeof window !== "undefined") {
				window.dispatchEvent(new CustomEvent("a-coder:realtime-hud"));
			}
			await this.enterListening();
		} catch (e) {
			this.teardownMic();
			this.stopEventWatch();
			this.removeKeyHandlers();
			await screenShare.stop();
			patchCall({
				active: false,
				phase: "listening",
				level: 0,
				agentBusy: false,
				toolLabel: "",
				spokenIndex: 0,
				spokenTotal: 0,
				error: errorMessage(e),
			});
		}
	}

	async stop(): Promise<void> {
		if (!this.active) return;
		this.abortSpeech();
		this.teardownMic();
		this.stopEventWatch();
		this.removeKeyHandlers();
		await screenShare.stop();
		const sessionId = this.sessionId;
		this.sessionId = undefined;
		if (sessionId !== undefined) {
			// The transient addendum only belongs to this call.
			await voiceSetAddendum(sessionId, "").catch(() => undefined);
		}
		if (this.settings.voiceCallCues) playCallCue("hangup");
		patchCall({
			active: false,
			phase: "listening",
			level: 0,
			agentBusy: false,
			toolLabel: "",
			spokenIndex: 0,
			spokenTotal: 0,
			muted: false,
			realtime: false,
			realtimeReply: "",
			realtimeDone: false,
		});
	}

	/** Escape ends the call, Space barges an in-progress reply (same as the desktop shell's call keys). */
	private installKeyHandlers(): void {
		if (this.keyHandler !== null || typeof window === "undefined") return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.preventDefault();
				e.stopPropagation();
				void this.stop();
				return;
			}
			if (e.code === "Space") {
				if (useVoiceCallStore.getState().phase !== "speaking") return; // typing/listening untouched
				const target = e.target as HTMLElement | null;
				if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
					return;
				}
				e.preventDefault();
				e.stopPropagation();
				this.interrupt();
			}
		};
		this.keyHandler = onKey;
		window.addEventListener("keydown", onKey, true);
	}

	private removeKeyHandlers(): void {
		if (this.keyHandler === null || typeof window === "undefined") return;
		window.removeEventListener("keydown", this.keyHandler, true);
		this.keyHandler = null;
	}

	// ---- platform session ----------------------------------------------------

	/** The platform session this call wraps: the session the user is in, else the newest one for the panel's folder
	 *  (created on first use). */
	private async ensureSession(): Promise<string> {
		if (this.sessionId !== undefined) return this.sessionId;
		const session = await voiceSession(this.cwd ?? "", this.requestedSessionId);
		this.sessionId = session.sessionId;
		this.eventsCursor = 0;
		return session.sessionId;
	}

	private startEventWatch(): void {
		if (this.eventTimer !== null || typeof window === "undefined") return;
		this.eventTimer = window.setInterval(() => void this.pollEvents(), EVENT_INTERVAL_MS);
	}

	private stopEventWatch(): void {
		if (this.eventTimer !== null) {
			window.clearInterval(this.eventTimer);
			this.eventTimer = null;
		}
		this.eventInFlight = false;
	}

	/** Reads new session events and drives the call UI: agent busy, tool chip and the spoken reply. */
	private async pollEvents(): Promise<void> {
		if (!this.active || this.eventInFlight) return;
		const sessionId = this.sessionId;
		if (sessionId === undefined) return;
		this.eventInFlight = true;
		try {
			const rows = await voiceSessionEvents(sessionId, this.eventsCursor);
			for (const row of rows) {
				this.eventsCursor = Math.max(this.eventsCursor, row.seq);
				this.onSessionEvent(row.event);
			}
			await this.pollApprovals(sessionId);
		} catch {
			// A worker that is still starting, or a transient request failure: the next tick retries.
		} finally {
			this.eventInFlight = false;
		}
	}

	private onSessionEvent(raw: string): void {
		let event: unknown;
		try {
			event = JSON.parse(raw);
		} catch {
			return;
		}
		if (event === null || typeof event !== "object" || Array.isArray(event)) return;
		const record = event as Record<string, unknown>;
		const type = typeof record.type === "string" ? record.type : "";
		if (type === "agent_start") {
			patchCall({ agentBusy: true, toolLabel: "" });
			return;
		}
		if (type === "tool_execution_start") {
			const name = typeof record.toolName === "string" ? record.toolName : "";
			if (name !== "") patchCall({ toolLabel: name });
			return;
		}
		if (type === "message_end") {
			const message = record.message;
			if (message !== null && typeof message === "object" && !Array.isArray(message)) {
				if ((message as Record<string, unknown>).role !== "assistant") return;
				const tool = firstToolCallName(message);
				if (tool !== undefined) patchCall({ toolLabel: tool });
			}
			return;
		}
		if (type === "agent_end") {
			this.notifyAgentEnd(lastAssistantReply(record.messages));
		}
	}

	// ---- call-time tool approvals (Realtime Computer Use) ----------------------

	/**
	 * Handles pending tool approvals for the call when Realtime Computer Use is on:
	 * read-only computer actions are auto-approved, everything else is asked aloud.
	 * Other tools' approvals stay with the desktop prompt.
	 */
	private async pollApprovals(sessionId: string): Promise<void> {
		if (!this.settings.voiceRealtimeComputerUse || this.pendingApproval !== null) return;
		let rows: VoiceApprovalRow[];
		try {
			rows = await voiceApprovals(sessionId);
		} catch {
			return; // a worker that is still starting, or a transient failure
		}
		for (const row of rows) {
			if (this.handledApprovals.has(row.id)) continue;
			const policy = voiceApprovalPolicy(row);
			if (policy === "ignore") continue;
			this.handledApprovals.add(row.id);
			if (policy === "auto") {
				pushCallLog("Auto-approved a read-only computer action.");
				await voiceRespondApproval(sessionId, row.id, true).catch(() => undefined);
				continue;
			}
			this.askApprovalAloud(row);
			break;
		}
	}

	/** Speaks an approval question and waits for a spoken yes/no. */
	private askApprovalAloud(row: VoiceApprovalRow): void {
		this.pendingApproval = { id: row.id };
		const question = describeApprovalRequest(row);
		pushCallLog(question);
		this.abortSpeech();
		this.speakText(question);
	}

	/** A spoken answer to the pending approval: respond and go back to listening. */
	private async handleApprovalAnswer(text: string): Promise<void> {
		const pending = this.pendingApproval;
		if (pending === null) return;
		pushCallLog(`You: ${text}`);
		const answer = parseApprovalAnswer(text);
		if (answer === undefined) {
			this.speakText("Please say yes to allow, or no to cancel.");
			return;
		}
		this.pendingApproval = null;
		const sessionId = this.sessionId;
		if (sessionId !== undefined) {
			await voiceRespondApproval(sessionId, pending.id, answer === "allow").catch(() => undefined);
		}
		pushCallLog(answer === "allow" ? "Approval: allowed" : "Approval: denied");
		await this.parkAfterEcho();
		await this.enterListening();
	}

	/** Turns Realtime Computer Use on/off (the panel toggle) and re-applies the call addendum. */
	async setComputerUse(enabled: boolean): Promise<void> {
		if (this.settings.voiceRealtimeComputerUse === enabled) return;
		this.settings = { ...this.settings, voiceRealtimeComputerUse: enabled };
		if (!enabled) this.pendingApproval = null;
		patchCall({ realtime: enabled, ...(enabled ? {} : { realtimeReply: "" }) });
		if (!this.active) return;
		const sessionId = this.sessionId;
		if (sessionId !== undefined) {
			await voiceSetAddendum(sessionId, voiceCallAddendum(enabled)).catch(() => undefined);
		}
		if (enabled && typeof window !== "undefined") {
			window.dispatchEvent(new CustomEvent("a-coder:realtime-hud"));
		}
	}

	/** Speak a short line and reopen the mic when done. */
	private speakText(text: string): void {
		const sentences = splitForSpeech(text);
		if (!sentences.length) {
			void this.speakDone();
			return;
		}
		const queue = new SpeechQueue(sentences, (index) => patchCall({ spokenIndex: index }));
		this.speechQueue = queue;
		patchCall({ phase: "speaking", spokenTotal: sentences.length, spokenIndex: 0 });
		void queue.run().then(() => {
			if (this.speechQueue === queue) this.speechQueue = null;
			void this.speakDone();
		});
	}

	/**
	 * The shared screen's newest changed frame, for attachment to a spoken turn. Null when nothing is shared, the
	 * model on the shell's session is text-only, or no new frame exists yet.
	 */
	private async screenAttachments(): Promise<VoiceAttachment[] | undefined> {
		if (!useScreenShareStore.getState().active) return undefined;
		const canSeeImages = true;
		if (!canSeeImages) {
			if (!this.warnedNoVision) {
				this.warnedNoVision = true;
				pushCallLog("This model can't see the screen — switch to a vision-capable model to attach frames.");
			}
			return undefined;
		}
		const frame = await screenShare.captureForTurn();
		if (frame === null) return undefined;
		return [{ mimeType: frame.mimeType, data: frame.data }];
	}

	/** Sends the transcribed utterance to the session: a new voice turn, or a follow-up while the agent is busy. */
	private async sendUtterance(text: string): Promise<void> {
		const sessionId = await this.ensureSession();
		const busy = useVoiceCallStore.getState().agentBusy;
		pushCallLog(`You: ${text}`);
		patchCall({ agentBusy: true, toolLabel: "", realtimeReply: "", realtimeDone: false });
		const failed = (e: unknown) => {
			if (this.active) patchCall({ agentBusy: false, error: errorMessage(e) });
		};
		// A shared screen's newest frame rides along as an image attachment on the spoken turn.
		const attachments = await this.screenAttachments();
		// A mid-run utterance stacks as a follow-up on the session's queue; when no turn is running (the queue
		// emptied between ticks) the same words start the next turn.
		if (busy && (await voiceFollowUp(sessionId, text, attachments).catch(() => false))) return;
		void voicePrompt(sessionId, text, attachments).catch(failed);
	}

	// ---- mic ---------------------------------------------------------------
	// One getUserMedia stream lives for the whole call; each turn gets a fresh
	// MediaRecorder so chunks stay aligned with turn state, and the analyser
	// taps the same track so level metering keeps flowing while parked.

	private async openMic(): Promise<void> {
		if (this.stream) return;
		this.stream = await navigator.mediaDevices.getUserMedia({ audio: micAudioConstraints() });
		try {
			this.ctx = new AudioContext();
			// The call starts from a button click — a gesture — so resuming here
			// satisfies WKWebView's autoplay policy.
			if (this.ctx.state === "suspended") await this.ctx.resume().catch(() => undefined);
			const source = this.ctx.createMediaStreamSource(this.stream);
			const analyser = this.ctx.createAnalyser();
			analyser.fftSize = 512;
			source.connect(analyser); // deliberately not to destination: no feedback
			this.analyser = analyser;
			this.calibrationSamples = [];
			this.calibratingUntil = Date.now() + 600;
		} catch (e) {
			// Meter unavailable; the manual stop path (end buttons) still works.
			console.warn("[voice-call] analyser unavailable", e);
			this.ctx = null;
			this.analyser = null;
		}
	}

	private teardownMic(): void {
		if (this.meterTimer !== null) {
			clearInterval(this.meterTimer);
			this.meterTimer = null;
		}
		this.analyser = null;
		if (this.ctx) {
			void this.ctx.close().catch(() => undefined);
			this.ctx = null;
		}
		if (this.recorder) {
			this.recorder.cancel();
			this.recorder = null;
		}
		if (this.stream) {
			this.stream.getTracks().forEach((track) => {
				track.stop();
			});
			this.stream = null;
		}
	}

	/** Start a fresh listening turn: recorder + endpoint timers. */
	private async enterListening(): Promise<void> {
		if (!this.active) return;
		if (this.speechQueue) {
			// A reply is being voiced; this turn stays parked until it finishes
			// (speakDone re-enters). Never open the mic over the TTS output.
			patchCall({ phase: "speaking" });
			return;
		}
		this.maybeStartMeter();
		if (useVoiceCallStore.getState().muted) {
			this.utteranceActive = false;
			patchCall({ phase: "listening" });
			return;
		}
		if (!this.recorder) {
			try {
				this.recorder = createMicRecorderFromStream(this.stream);
				await this.recorder.start();
			} catch (e) {
				patchCall({ error: errorMessage(e) });
				void this.stop();
				return;
			}
		}
		this.utteranceActive = false;
		this.lastLoudAt = 0;
		this.utteranceStartAt = 0;
		this.bargeLoudSince = 0;
		this.discardTurn = true; // held until the settle grace passes (see onLevel)
		patchCall({ phase: "listening" });
	}

	private maybeStartMeter(): void {
		if (this.meterTimer !== null || !this.analyser) return;
		const analyser = this.analyser;
		const buffer = new Float32Array(analyser.fftSize);

		this.meterTimer = window.setInterval(() => {
			if (!this.active) return;
			analyser.getFloatTimeDomainData(buffer);
			let sum = 0;
			for (let i = 0; i < buffer.length; i += 1) {
				sum += buffer[i] * buffer[i];
			}
			const rms = Math.sqrt(sum / buffer.length);
			const sensitivity = this.settings.voiceMicSensitivity;
			const now = Date.now();
			if (now < this.calibratingUntil) {
				this.calibrationSamples.push(rms);
				if (this.calibrationSamples.length >= 8) {
					const sorted = [...this.calibrationSamples].sort((a, b) => a - b);
					this.noiseFloor = Math.max(0.002, Math.min(0.06, sorted[Math.floor(sorted.length * 0.3)] ?? 0.004));
				}
			}
			const threshold = micThreshold(this.noiseFloor, sensitivity);
			if (now >= this.calibratingUntil && rms < threshold) {
				this.noiseFloor = this.noiseFloor * 0.97 + Math.min(rms, 0.05) * 0.03;
			}
			// While the reply is speaking the orb belongs to the playback
			// meter (real TTS amplitude, wired in playBlob); the mic keeps
			// running only to hear a barge-in.
			if (useVoiceCallStore.getState().phase !== "speaking") {
				const level = normalizeMicLevel(rms, this.noiseFloor, threshold);
				const prev = useVoiceCallStore.getState().level;
				patchCall({ level: prev + (level - prev) * LEVEL_SMOOTHING });
			}
			this.onLevel(rms, threshold);
		}, METER_INTERVAL_MS);
	}

	/** Endpoint + barge state machine — called on every meter tick. */
	private onLevel(rms: number, openThreshold: number = OPEN_THRESHOLD): void {
		const state = useVoiceCallStore.getState();
		if (!state.active) return;
		const now = Date.now();
		const silenceMs = this.settings.voiceCallSilenceMs;
		const maxUtteranceMs = this.settings.voiceCallMaxUtteranceMs;

		// ---- open-mic barge (opt-in) while the reply is speaking ----
		if (state.phase === "speaking") {
			if (!this.settings.voiceBargeIn) return;
			const bargeThreshold = Math.max(0.035, openThreshold * 1.7);
			if (rms < bargeThreshold) {
				this.bargeLoudSince = 0;
				return;
			}
			if (this.bargeLoudSince === 0) this.bargeLoudSince = now;
			if (now - this.bargeLoudSince < BARGE_HOLD_MS) return;
			this.bargeLoudSince = 0;
			this.interrupt();
			return;
		}

		// ---- phase "listening": endpoint detection ----
		if (state.phase !== "listening") return;

		if (this.discardTurn) {
			// Echo/dead-air grace: once the settle window passes, begin capturing.
			if (now >= this.bargeSettleUntil) {
				this.discardTurn = false;
			} else {
				return;
			}
		}

		if (rms >= openThreshold) {
			if (!this.utteranceActive) {
				this.utteranceActive = true;
				this.utteranceStartAt = now;
			}
			this.lastLoudAt = now;
		}
		if (!this.utteranceActive) return;

		const quietFor = now - Math.max(this.lastLoudAt, this.utteranceStartAt);
		const heldLongEnough = now - this.utteranceStartAt >= SPEECH_CONFIRM_MS;
		const hitCap = now - this.utteranceStartAt >= maxUtteranceMs;
		if (heldLongEnough && quietFor >= silenceMs) {
			void this.handleUtterance();
			return;
		}
		if (hitCap) {
			void this.handleUtterance();
		}
	}

	// ---- turn flow ----------------------------------------------------------

	/** Endpoint hit: park the mic, transcribe, send, reopen. */
	private async handleUtterance(): Promise<void> {
		const recorder = this.recorder;
		if (!recorder) return;
		// Park the turn before transcribing; the meter keeps flowing off the
		// stream's analyser (barge arming needs it while the reply speaks).
		this.recorder = null;
		const blobPromise = recorder.stop();
		patchCall({ phase: "transcribing" });

		if (this.discardTurn) {
			// Captured during TTS/barge settle: echo-broken audio; just re-listen.
			if (!this.active) return;
			await this.parkAfterEcho();
			await this.enterListening();
			return;
		}

		let text = "";
		try {
			const blob = await blobPromise;
			text = (await transcribe(blob)).trim();
		} catch (e) {
			if (this.active) {
				patchCall({ error: errorMessage(e) });
				await this.enterListening();
			}
			return;
		}

		if (!this.active) return;
		if (!text) {
			// Footsteps / breath / dead line: silently reopen.
			await this.parkAfterEcho();
			await this.enterListening();
			return;
		}

		// A pending approval (Realtime Computer Use): the next words are a yes/no answer, not a turn.
		if (this.pendingApproval !== null) {
			await this.handleApprovalAnswer(text);
			return;
		}

		patchCall({ transcript: text });
		try {
			// In a call the utterance always sends; a mid-run utterance stacks as a
			// follow-up on the session's queue. Voice turns carry the flag so the
			// worker can bind the auxiliary voice model for this turn only.
			await this.sendUtterance(text);
		} catch (e) {
			patchCall({ error: errorMessage(e), agentBusy: false });
		}
		if (!this.active) return;
		await this.parkAfterEcho();
		await this.enterListening();
	}

	private async parkAfterEcho(): Promise<void> {
		this.bargeSettleUntil = Date.now() + BARGE_SETTLE_MS;
		this.discardTurn = true;
	}

	/** User/tap/open-mic interruption while the reply is speaking. */
	interrupt(): void {
		const state = useVoiceCallStore.getState();
		if (!state.active || state.phase !== "speaking") return;
		this.abortSpeech();
		this.bargeSettleUntil = Date.now() + BARGE_SETTLE_MS;
		this.discardTurn = true;
		void this.enterListening();
	}

	private abortSpeech(): void {
		this.speechQueue?.stop();
		this.speechQueue = null;
		patchCall({ spokenIndex: 0, spokenTotal: 0 });
	}

	// ---- agent events (from the session event feed) --------------------------

	/** agent_end — the turn's reply arrives as plain text (may be empty). */
	notifyAgentEnd(text: string): void {
		if (!this.active) return;
		patchCall({ agentBusy: false, toolLabel: "" });
		// A queued follow-up's reply supersedes whatever reply is still playing.
		this.abortSpeech();
		// Speak the sanitized copy: markdown, URLs, paths and code are noise
		// aloud. The transcript keeps the raw reply.
		const spokenText = speechify(text, { mode: this.settings.voiceSpeechMode });
		const capped = capForSpeech(spokenText, this.settings.voiceMaxSpokenChars);
		pushCallLog(`Agent: ${capped}`);
		if (this.settings.voiceRealtimeComputerUse) {
			// Realtime Computer Use: the HUD shows the reply as text — no TTS narration.
			// Nothing to say (empty reply) → a brief Done, like Opensky's bar.
			patchCall({ realtimeReply: capped, realtimeDone: capped === "" });
			if (capped === "") {
				setTimeout(() => {
					if (useVoiceCallStore.getState().realtimeDone) patchCall({ realtimeDone: false });
				}, 2000);
			}
			void this.speakDone();
			return;
		}
		const muted = useVoiceCallStore.getState().muted;
		this.speakText(muted ? "" : capped);
	}

	// ---- speaking → listening -----------------------------------------------

	private async speakDone(): Promise<void> {
		if (!this.active) return;
		await this.parkAfterEcho();
		await this.enterListening();
	}

	// ---- in-call controls ----------------------------------------------------

	toggleMute(): void {
		const muted = !useVoiceCallStore.getState().muted;
		patchCall({ muted });
		if (muted) {
			// Mute: stop speaking + stop transcribing; keep the session + meter.
			this.abortSpeech();
			this.recorder = null; // drop any parked/running turn's audio
			this.discardTurn = true;
			this.bargeSettleUntil = Number.MAX_SAFE_INTEGER; // meters inert until unmute
		} else {
			this.bargeSettleUntil = Date.now() + BARGE_SETTLE_MS;
			void this.enterListening();
		}
	}

	/** Skip the currently playing sentence; the reply keeps playing. */
	skipSentence(): void {
		if (this.speechQueue) {
			this.speechQueue.skipCurrent();
		}
	}
}

/** Truncate a long reply for speaking, marking the elision with "…" */
function capForSpeech(text: string, maxChars: number): string {
	if (maxChars <= 0 || text.length <= maxChars) return text;
	const cut = text.lastIndexOf(" ", maxChars);
	return `${text.slice(0, cut > 0 ? cut : maxChars).trimEnd()} …`;
}

export const voiceCall = new VoiceCallController();
