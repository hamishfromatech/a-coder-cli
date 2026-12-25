// Platform route client for the Office plugin: roster, huddles, room messages, errands, search and the speech
// proxy that huddle calls use. Every call goes through `platformRequest`, so the desktop shell, the PWA page host
// and tests share one client instead of the legacy desktop RPC bridge.

import { platformRequest } from "@earendil-works/a-coder-platform/v1/web";
import type {
	OfficeAttachment,
	OfficeCoworker,
	OfficeCoworkerDetails,
	OfficeCoworkerInput,
	OfficeErrand,
	OfficeErrandInput,
	OfficeHuddleInput,
	OfficeHuddlePayload,
	OfficeMessage,
	OfficeSearchHit,
	OfficeSnapshot,
} from "./types.ts";

/** Voice endpoint settings the client passes through to the server-side speech proxy. */
export interface OfficeVoiceSettings {
	readonly sttBaseUrl: string;
	readonly sttApiKey: string;
	readonly sttModel: string;
	readonly ttsBaseUrl: string;
	readonly ttsApiKey: string;
	readonly ttsModel: string;
	readonly ttsVoice: string;
}

async function officeJson<T>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<T> {
	const response = await platformRequest<T>(method, path, body);
	if (response.status < 200 || response.status >= 300) {
		const raw = response.body;
		// Failed routes answer the reason as plain text; JSON error bodies carry it in `message`/`error`.
		let reason: unknown;
		if (typeof raw === "string") reason = raw;
		else if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
			const record = raw as { readonly message?: unknown; readonly error?: unknown };
			reason = record.message ?? record.error;
		}
		const text = typeof reason === "string" ? reason.trim() : "";
		throw new Error(text !== "" ? text : `Office request failed (${response.status})`);
	}
	return response.body;
}

export async function officeSnapshot(): Promise<OfficeSnapshot> {
	return (await officeJson<{ readonly snapshot: OfficeSnapshot }>("GET", "/api/office/snapshot")).snapshot;
}

export async function officeCoworkerDetails(coworkerId: string): Promise<OfficeCoworkerDetails> {
	return (
		await officeJson<{ readonly details: OfficeCoworkerDetails }>(
			"GET",
			`/api/office/coworkers/${encodeURIComponent(coworkerId)}/details`,
		)
	).details;
}

export async function officeSaveCoworker(coworker: OfficeCoworkerInput): Promise<{ readonly coworker: OfficeCoworker }> {
	return await officeJson<{ readonly coworker: OfficeCoworker }>("POST", "/api/office/coworkers", { coworker });
}

export async function officeDeleteCoworker(id: string): Promise<{ readonly ok: boolean }> {
	return await officeJson<{ readonly ok: boolean }>("DELETE", `/api/office/coworkers/${encodeURIComponent(id)}`);
}

export async function officeSaveHuddle(huddle: OfficeHuddleInput): Promise<{ readonly huddleId: string }> {
	return await officeJson<{ readonly huddleId: string }>("POST", "/api/office/huddles", { huddle });
}

export async function officeDeleteHuddle(id: string): Promise<{ readonly ok: boolean }> {
	return await officeJson<{ readonly ok: boolean }>("DELETE", `/api/office/huddles/${encodeURIComponent(id)}`);
}

export async function officeGetHuddle(huddleId: string): Promise<OfficeHuddlePayload | null> {
	return (
		await officeJson<{ readonly payload: OfficeHuddlePayload | null }>(
			"GET",
			`/api/office/huddles/${encodeURIComponent(huddleId)}`,
		)
	).payload;
}

export async function officeSend(
	huddleId: string,
	text: string,
	attachments?: OfficeAttachment[],
): Promise<{ readonly message: OfficeMessage; readonly payload: OfficeHuddlePayload }> {
	return await officeJson<{ readonly message: OfficeMessage; readonly payload: OfficeHuddlePayload }>(
		"POST",
		`/api/office/huddles/${encodeURIComponent(huddleId)}/messages`,
		{ text, ...(attachments === undefined || attachments.length === 0 ? {} : { images: attachments }) },
	);
}

export async function officeStop(huddleId: string): Promise<{ readonly payload: OfficeHuddlePayload }> {
	return await officeJson<{ readonly payload: OfficeHuddlePayload }>(
		"POST",
		`/api/office/huddles/${encodeURIComponent(huddleId)}/stop`,
	);
}

export async function officeDeleteMessage(
	huddleId: string,
	messageId: string,
): Promise<{ readonly removed: boolean; readonly payload: OfficeHuddlePayload }> {
	return await officeJson<{ readonly removed: boolean; readonly payload: OfficeHuddlePayload }>(
		"DELETE",
		`/api/office/huddles/${encodeURIComponent(huddleId)}/messages/${encodeURIComponent(messageId)}`,
	);
}

export async function officeRespond(requestId: string, choice: string | null): Promise<{ readonly handled: boolean }> {
	return await officeJson<{ readonly handled: boolean }>("POST", "/api/office/respond", { requestId, choice });
}

export async function officeSearch(query: string, limit?: number): Promise<OfficeSearchHit[]> {
	const params = new URLSearchParams({ q: query });
	if (limit !== undefined) params.set("limit", String(limit));
	return (await officeJson<{ readonly hits: OfficeSearchHit[] }>("GET", `/api/office/search?${params.toString()}`)).hits;
}

export async function officeSaveErrand(errand: OfficeErrandInput): Promise<{ readonly errand: OfficeErrand }> {
	return await officeJson<{ readonly errand: OfficeErrand }>("POST", "/api/office/errands", { errand });
}

export async function officeDeleteErrand(id: string): Promise<{ readonly ok: boolean }> {
	return await officeJson<{ readonly ok: boolean }>("DELETE", `/api/office/errands/${encodeURIComponent(id)}`);
}

export async function officeRunErrand(id: string): Promise<{ readonly ok: boolean }> {
	return await officeJson<{ readonly ok: boolean }>("POST", `/api/office/errands/${encodeURIComponent(id)}/run`);
}

/** Speech-to-text through the server proxy (bypasses webview CORS like the desktop's native helper did). */
export interface OfficeCallSettings {
	readonly voiceSttBaseUrl: string;
	readonly voiceTtsBaseUrl: string;
	readonly voiceCallSilenceMs: number;
	readonly voiceCallMaxUtteranceMs: number;
	readonly voiceBargeIn: boolean;
	readonly voiceMicSensitivity: number;
	readonly voiceSpeechMode: "concise" | "verbatim";
	readonly voiceMaxSpokenChars: number;
	readonly voiceCallCues: boolean;
}

/** Voice call tuning + endpoint availability from the Voice plugin's public settings route. */
export async function officeCallSettings(): Promise<OfficeCallSettings> {
	const response = await officeJson<{ readonly settings: OfficeCallSettings }>("GET", "/api/voice/settings");
	return response.settings;
}

export async function officeTranscribe(
	audio: string,
	mimeType: string,
	settings?: OfficeVoiceSettings,
): Promise<string> {
	return (
		await officeJson<{ readonly text: string }>("POST", "/api/office/voice/transcribe", {
			audio,
			mimeType,
			...(settings === undefined ? {} : { settings }),
		})
	).text;
}

/** Text-to-speech through the server proxy; returns base64 mp3 audio. */
export async function officeSynthesize(text: string, voiceOverride?: string): Promise<string> {
	return (
		await officeJson<{ readonly audio: string }>("POST", "/api/office/voice/synthesize", {
			text,
			...(voiceOverride === undefined || voiceOverride.trim() === "" ? {} : { ttsVoice: voiceOverride }),
		})
	).audio;
}

export interface OfficeModelOption {
	readonly provider: string;
	readonly id: string;
	readonly name?: string;
}

export async function officeModels(): Promise<OfficeModelOption[]> {
	return (await officeJson<{ readonly models: OfficeModelOption[] }>("GET", "/api/office/models")).models;
}
