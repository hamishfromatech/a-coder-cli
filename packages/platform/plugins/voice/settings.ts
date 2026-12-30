// Voice settings shared by the Voice plugin's server facet and its panel: the OpenAI-compatible STT/TTS provider
// endpoints the server calls on the plugin's behalf, plus the call-loop tuning the panel applies. Provider API keys
// stay on the server: the panel only ever sees whether the endpoints are configured.

export type VoiceSpeechMode = "concise" | "verbatim";
export type VoiceTtsProvider = "local" | "custom";
export type VoiceSttProvider = "local" | "custom";
/**
 * The OpenAI Realtime API voice mode. `off` runs the STT→LLM→TTS pipeline; `speech-to-speech` lets the realtime
 * endpoint hold the conversation (it hears and speaks, tool calls routed to the agent); `agent` uses the API only for
 * streaming transcription + turn detection, the agent (its own LLM) reasons and runs tools, and TTS speaks the reply.
 */
export type VoiceRealtimeMode = "off" | "speech-to-speech" | "agent";
/** Where the realtime endpoint lives: OpenAI's Realtime API, or a self-hosted OpenAI-compatible server. */
export type VoiceRealtimeProvider = "openai" | "custom";

export interface VoiceSettings {
	/** `local` runs pi-voice's transcribe-cpp models on this device; `custom` calls an OpenAI-compatible endpoint. */
	readonly voiceSttProvider: VoiceSttProvider;
	readonly voiceSttLocalModel: string;
	readonly voiceSttBaseUrl: string;
	readonly voiceSttApiKey: string;
	readonly voiceSttModel: string;
	/** `local` runs ptts/Phonon on this device; `custom` calls an OpenAI-compatible endpoint. */
	readonly voiceTtsProvider: VoiceTtsProvider;
	readonly voiceTtsBaseUrl: string;
	readonly voiceTtsApiKey: string;
	readonly voiceTtsModel: string;
	readonly voiceTtsVoice: string;
	readonly voiceCallSilenceMs: number;
	readonly voiceCallMaxUtteranceMs: number;
	readonly voiceBargeIn: boolean;
	readonly voiceMicSensitivity: number;
	readonly voiceSpeechMode: VoiceSpeechMode;
	readonly voiceMaxSpokenChars: number;
	readonly voiceCallCues: boolean;
	/** Realtime Computer Use: let live voice calls drive the desktop hands-free — call addendum plus approval policy (auto-approve computer reads, ask aloud otherwise). Distinct from the chat-based `computer` tool (the `computerUse` CLI setting). */
	readonly voiceRealtimeComputerUse: boolean;
	/** The OpenAI Realtime API voice mode. Distinct from Realtime Computer Use above: this is the realtime transport, that is a call behaviour. */
	readonly voiceRealtimeMode: VoiceRealtimeMode;
	/** `openai` connects to OpenAI's Realtime API; `custom` to a self-hosted OpenAI-compatible endpoint at `voiceRealtimeBaseUrl`. */
	readonly voiceRealtimeProvider: VoiceRealtimeProvider;
	readonly voiceRealtimeBaseUrl: string;
	readonly voiceRealtimeModel: string;
	readonly voiceRealtimeVoice: string;
	readonly voiceRealtimeApiKey: string;
}

/** Settings as the panel sees them: provider keys stay on the server. */
export type PublicVoiceSettings = Omit<VoiceSettings, "voiceSttApiKey" | "voiceTtsApiKey" | "voiceRealtimeApiKey">;

/** `GET`/`PUT /api/voice/settings` answer: the public settings plus whether each provider is configured. */
export interface VoiceSettingsResponse {
	readonly settings: PublicVoiceSettings;
	readonly sttConfigured: boolean;
	readonly ttsConfigured: boolean;
	readonly realtimeConfigured: boolean;
}

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
	voiceSttProvider: "custom",
	voiceSttLocalModel: "parakeet-unified-en-0.6b",
	voiceSttBaseUrl: "",
	voiceSttApiKey: "",
	voiceSttModel: "whisper-1",
	voiceTtsProvider: "custom",
	voiceTtsBaseUrl: "",
	voiceTtsApiKey: "",
	voiceTtsModel: "gpt-4o-mini-tts",
	voiceTtsVoice: "alloy",
	voiceCallSilenceMs: 1200,
	voiceCallMaxUtteranceMs: 15000,
	voiceBargeIn: false,
	voiceMicSensitivity: 0.5,
	voiceSpeechMode: "concise",
	voiceMaxSpokenChars: 1200,
	voiceCallCues: true,
	voiceRealtimeComputerUse: false,
	voiceRealtimeMode: "off",
	voiceRealtimeProvider: "openai",
	voiceRealtimeBaseUrl: "",
	voiceRealtimeModel: "gpt-realtime",
	voiceRealtimeVoice: "alloy",
	voiceRealtimeApiKey: "",
};

const STRING_KEYS = [
	"voiceSttLocalModel",
	"voiceSttBaseUrl",
	"voiceSttModel",
	"voiceTtsBaseUrl",
	"voiceTtsModel",
	"voiceTtsVoice",
	"voiceRealtimeBaseUrl",
	"voiceRealtimeModel",
	"voiceRealtimeVoice",
] as const;

const SECRET_KEYS = ["voiceSttApiKey", "voiceTtsApiKey", "voiceRealtimeApiKey"] as const;

const NUMBER_KEYS = {
	voiceCallSilenceMs: { min: 200, max: 60_000 },
	voiceCallMaxUtteranceMs: { min: 1_000, max: 600_000 },
	voiceMicSensitivity: { min: 0, max: 1 },
	voiceMaxSpokenChars: { min: 0, max: 20_000 },
} as const;

const BOOLEAN_KEYS = ["voiceBargeIn", "voiceCallCues", "voiceRealtimeComputerUse"] as const;

const MAX_STRING_LENGTH = 4096;

/**
 * Normalize a user-supplied provider base URL to end with `/v1` (no trailing slash). Accepts `https://api.openai.com`,
 * `https://api.openai.com/v1` or a full `/v1/audio/speech` URL.
 */
export function normalizeVoiceBaseUrl(raw: string): string {
	let url = raw.trim().replace(/\/+$/, "");
	if (!url) return "";
	url = url.replace(/\/audio\/(speech|transcriptions)$/i, "");
	if (!/\/v1$/i.test(url)) url = `${url}/v1`;
	return url;
}

export function publicVoiceSettings(settings: VoiceSettings): PublicVoiceSettings {
	return {
		voiceSttProvider: settings.voiceSttProvider,
		voiceSttLocalModel: settings.voiceSttLocalModel,
		voiceSttBaseUrl: settings.voiceSttBaseUrl,
		voiceSttModel: settings.voiceSttModel,
		voiceTtsProvider: settings.voiceTtsProvider,
		voiceTtsBaseUrl: settings.voiceTtsBaseUrl,
		voiceTtsModel: settings.voiceTtsModel,
		voiceTtsVoice: settings.voiceTtsVoice,
		voiceCallSilenceMs: settings.voiceCallSilenceMs,
		voiceCallMaxUtteranceMs: settings.voiceCallMaxUtteranceMs,
		voiceBargeIn: settings.voiceBargeIn,
		voiceMicSensitivity: settings.voiceMicSensitivity,
		voiceSpeechMode: settings.voiceSpeechMode,
		voiceMaxSpokenChars: settings.voiceMaxSpokenChars,
		voiceCallCues: settings.voiceCallCues,
		voiceRealtimeComputerUse: settings.voiceRealtimeComputerUse,
		voiceRealtimeMode: settings.voiceRealtimeMode,
		voiceRealtimeProvider: settings.voiceRealtimeProvider,
		voiceRealtimeBaseUrl: settings.voiceRealtimeBaseUrl,
		voiceRealtimeModel: settings.voiceRealtimeModel,
		voiceRealtimeVoice: settings.voiceRealtimeVoice,
	};
}

export function voiceSettingsResponse(settings: VoiceSettings): VoiceSettingsResponse {
	return {
		settings: publicVoiceSettings(settings),
		sttConfigured: settings.voiceSttProvider === "local" || settings.voiceSttBaseUrl.trim() !== "",
		ttsConfigured: settings.voiceTtsProvider === "local" || settings.voiceTtsBaseUrl.trim() !== "",
		realtimeConfigured:
			settings.voiceRealtimeProvider === "openai" ||
			(settings.voiceRealtimeProvider === "custom" && settings.voiceRealtimeBaseUrl.trim() !== ""),
	};
}

function patchString(body: Record<string, unknown>, key: string, current: string): string {
	const value = body[key];
	if (value === undefined) return current;
	if (typeof value !== "string") throw new Error(`${key} must be a string`);
	if (value.length > MAX_STRING_LENGTH) throw new Error(`${key} is too long`);
	return value;
}

function patchSecret(body: Record<string, unknown>, key: string, current: string): string {
	const value = body[key];
	if (value === undefined) return current;
	if (value === null) return "";
	if (typeof value !== "string") throw new Error(`${key} must be a string or null`);
	if (value.length > MAX_STRING_LENGTH) throw new Error(`${key} is too long`);
	return value.trim();
}

/**
 * Applies a partial settings body to `current`. Unknown keys are rejected so a misspelled field cannot be stored
 * silently; API keys accept `null` to clear.
 */
export function applyVoiceSettingsPatch(body: Record<string, unknown>, current: VoiceSettings): VoiceSettings {
	const known = new Set<string>([
		...STRING_KEYS,
		...SECRET_KEYS,
		...BOOLEAN_KEYS,
		...Object.keys(NUMBER_KEYS),
		"voiceSpeechMode",
		"voiceTtsProvider",
		"voiceSttProvider",
		"voiceRealtimeMode",
		"voiceRealtimeProvider",
	]);
	for (const key of Object.keys(body)) {
		if (!known.has(key)) throw new Error(`unknown voice setting: ${key}`);
	}
	const next: Record<string, unknown> = { ...current };
	for (const key of STRING_KEYS) next[key] = patchString(body, key, current[key]);
	for (const key of SECRET_KEYS) next[key] = patchSecret(body, key, current[key]);
	for (const key of BOOLEAN_KEYS) {
		const value = body[key];
		if (value === undefined) continue;
		if (typeof value !== "boolean") throw new Error(`${key} must be a boolean`);
		next[key] = value;
	}
	for (const [key, range] of Object.entries(NUMBER_KEYS)) {
		const value = body[key];
		if (value === undefined) continue;
		if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${key} must be a number`);
		if (value < range.min || value > range.max) {
			throw new Error(`${key} must be between ${range.min} and ${range.max}`);
		}
		next[key] = value;
	}
	const mode = body.voiceSpeechMode;
	if (mode !== undefined) {
		if (mode !== "concise" && mode !== "verbatim") throw new Error('voiceSpeechMode must be "concise" or "verbatim"');
		next.voiceSpeechMode = mode;
	}
	const provider = body.voiceTtsProvider;
	if (provider !== undefined) {
		if (provider !== "local" && provider !== "custom") {
			throw new Error('voiceTtsProvider must be "local" or "custom"');
		}
		next.voiceTtsProvider = provider;
	}
	const sttProvider = body.voiceSttProvider;
	if (sttProvider !== undefined) {
		if (sttProvider !== "local" && sttProvider !== "custom") {
			throw new Error('voiceSttProvider must be "local" or "custom"');
		}
		next.voiceSttProvider = sttProvider;
	}
	const realtimeMode = body.voiceRealtimeMode;
	if (realtimeMode !== undefined) {
		if (realtimeMode !== "off" && realtimeMode !== "speech-to-speech" && realtimeMode !== "agent") {
			throw new Error('voiceRealtimeMode must be "off", "speech-to-speech" or "agent"');
		}
		next.voiceRealtimeMode = realtimeMode;
	}
	const realtimeProvider = body.voiceRealtimeProvider;
	if (realtimeProvider !== undefined) {
		if (realtimeProvider !== "openai" && realtimeProvider !== "custom") {
			throw new Error('voiceRealtimeProvider must be "openai" or "custom"');
		}
		next.voiceRealtimeProvider = realtimeProvider;
	}
	return next as unknown as VoiceSettings;
}
