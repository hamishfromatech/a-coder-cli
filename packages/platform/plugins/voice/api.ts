// Platform route client for the Voice plugin: voice settings, speech provider calls and the session interaction the
// call loop drives. The panel never talks to the STT/TTS providers or a session worker directly.

import { platformRequest } from "@earendil-works/a-coder-platform/v1/web";
import type { VoiceApprovalRow } from "./approval-policy.ts";
import type { VoiceSettingsResponse } from "./settings.ts";

export interface VoiceEventRow {
	readonly seq: number;
	readonly event: string;
}

export interface VoiceAttachment {
	readonly mimeType: string;
	readonly data: string;
	readonly name?: string;
}

export interface VoiceSessionRef {
	readonly sessionId: string;
	readonly created: boolean;
}

function errorReason(body: unknown): string | undefined {
	if (body === null || typeof body !== "object" || Array.isArray(body)) return undefined;
	const record = body as { readonly message?: unknown; readonly error?: unknown };
	const reason = record.message ?? record.error;
	return typeof reason === "string" && reason !== "" ? reason : undefined;
}

async function voiceJson<T>(method: "GET" | "POST" | "PUT", path: string, body?: unknown): Promise<T> {
	const response = await platformRequest<T>(method, path, body);
	if (response.status < 200 || response.status >= 300) {
		throw new Error(errorReason(response.body) ?? `Voice request failed (${response.status})`);
	}
	return response.body;
}

export async function getVoiceSettings(): Promise<VoiceSettingsResponse> {
	return await voiceJson<VoiceSettingsResponse>("GET", "/api/voice/settings");
}

export async function putVoiceSettings(patch: Record<string, unknown>): Promise<VoiceSettingsResponse> {
	return await voiceJson<VoiceSettingsResponse>("PUT", "/api/voice/settings", patch);
}

export async function transcribeAudio(audioBase64: string, mimeType: string): Promise<string> {
	const body = await voiceJson<{ readonly text: string }>("POST", "/api/voice/transcribe", { audioBase64, mimeType });
	return body.text;
}

export async function synthesizeSpeech(
	text: string,
): Promise<{ readonly audioBase64: string; readonly mimeType: string }> {
	return await voiceJson<{ readonly audioBase64: string; readonly mimeType: string }>(
		"POST",
		"/api/voice/synthesize",
		{ text },
	);
}

/** The session a call wraps for the panel's project folder (created on demand). A given `sessionId` (the session the
 *  user is chatting in) wins over the folder's newest transcript. */
export async function voiceSession(cwd: string, sessionId?: string): Promise<VoiceSessionRef> {
	const query = cwd === "" ? "" : `?cwd=${encodeURIComponent(cwd)}`;
	const explicit = sessionId ? `${query === "" ? "?" : "&"}sessionId=${encodeURIComponent(sessionId)}` : "";
	return await voiceJson<VoiceSessionRef>("GET", `/api/voice/session${query}${explicit}`);
}

/** Sends one spoken turn (`voiceTurn`: the server binds the configured voice model for this turn only). */
export async function voicePrompt(
	sessionId: string,
	message: string,
	attachments?: readonly VoiceAttachment[],
): Promise<{ readonly reply: string }> {
	const body = await voiceJson<{ readonly reply?: string }>("POST", "/api/voice/session/prompt", {
		sessionId,
		message,
		...(attachments === undefined || attachments.length === 0 ? {} : { attachments }),
	});
	return { reply: body.reply ?? "" };
}

/**
 * Stacks a spoken follow-up onto the running turn instead of starting a new one. False when the session has no
 * running turn to queue onto (the caller then sends the utterance as a fresh turn).
 */
export async function voiceFollowUp(
	sessionId: string,
	message: string,
	attachments?: readonly VoiceAttachment[],
): Promise<boolean> {
	const body = await voiceJson<{ readonly delivered?: boolean }>("POST", "/api/voice/session/prompt", {
		sessionId,
		message,
		followUp: true,
		...(attachments === undefined || attachments.length === 0 ? {} : { attachments }),
	});
	return body.delivered === true;
}

/** Sets the call's transient system-prompt addendum (an empty string clears it). */
export async function voiceSetAddendum(sessionId: string, addendum: string): Promise<boolean> {
	const body = await voiceJson<{ readonly applied?: boolean }>("POST", "/api/voice/session/addendum", {
		sessionId,
		addendum,
	});
	return body.applied === true;
}

export async function voiceSessionEvents(sessionId: string, after: number): Promise<VoiceEventRow[]> {
	const body = await voiceJson<{ readonly events?: VoiceEventRow[] }>(
		"GET",
		`/api/voice/session/events?sessionId=${encodeURIComponent(sessionId)}&after=${after}`,
	);
	return Array.isArray(body.events) ? body.events : [];
}

/** Pending tool approvals of the call's session (Realtime Computer Use). */
export async function voiceApprovals(sessionId: string): Promise<VoiceApprovalRow[]> {
	const body = await voiceJson<{ readonly approvals?: VoiceApprovalRow[] }>(
		"GET",
		`/api/voice/session/approvals?sessionId=${encodeURIComponent(sessionId)}`,
	);
	return Array.isArray(body.approvals) ? body.approvals : [];
}

/** Answers a pending approval row (allow or deny). True when it was still pending. */
export async function voiceRespondApproval(sessionId: string, approvalId: string, allow: boolean): Promise<boolean> {
	const body = await voiceJson<{ readonly resolved?: boolean }>("POST", "/api/voice/session/approvals/respond", {
		sessionId,
		approvalId,
		allow,
	});
	return body.resolved === true;
}

/** The realtime endpoint credential: an ephemeral token (OpenAI, key stays server-side) or the configured key (self-hosted), with the socket URL. */
export interface RealtimeTokenResponse {
	readonly token: string;
	readonly url: string;
	/** Unix seconds the ephemeral token expires (OpenAI); absent for a self-hosted endpoint. */
	readonly expiresAt?: number;
}

/** Mints the realtime credential for the configured mode/provider. Throws when the mode is off or the endpoint is unconfigured. */
export async function fetchRealtimeToken(): Promise<RealtimeTokenResponse> {
	return await voiceJson<RealtimeTokenResponse>("POST", "/api/voice/realtime/token");
}
