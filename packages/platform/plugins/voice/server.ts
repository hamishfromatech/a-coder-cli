// The Voice plugin's server facet: voice settings, speech-to-text/text-to-speech provider calls and the session
// interaction the call loop needs (resolve/prepare a session, voice turns, follow-ups, the call's prompt addendum and
// the session event feed). Provider endpoints are called here so the panel never needs webview CORS access to the
// user's STT/TTS servers, and no native desktop IPC is involved.

import { randomUUID } from "node:crypto";
import { mkdir, open, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import {
	AppInfo,
	defineFacet,
	getSessionAdmin,
	type JsonValue,
	SessionConversation,
} from "@earendil-works/a-coder-platform/v1";
import { Http, type HttpResponse, type HttpRoute } from "@earendil-works/a-coder-platform/v1/server";
import { pluginFile } from "@earendil-works/chord/plugins";
import { localSttFor } from "./local-stt.ts";
import { localTts } from "./local-tts.ts";
import {
	applyVoiceSettingsPatch,
	DEFAULT_VOICE_SETTINGS,
	normalizeVoiceBaseUrl,
	type VoiceSettings,
	voiceSettingsResponse,
} from "./settings.ts";

const SETTINGS_FILE = "voice-settings.json";
const SPEECH_TIMEOUT_MS = 60_000;
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const MAX_ATTACHMENTS = 8;

type VoiceAttachment = { readonly mimeType: string; readonly data: string; readonly name?: string };

function route(
	handler: (request: Parameters<HttpRoute>[0], ctx: Parameters<HttpRoute>[1]) => Promise<HttpResponse>,
): HttpRoute {
	return async (request, ctx) => {
		try {
			return await handler(request, ctx);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			const status = message === "denied" ? 403 : message.includes("not found") ? 404 : 400;
			return { kind: "error", status, message };
		}
	};
}

function bodyObject(value: unknown): Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		throw new Error("expected a JSON object");
	}
	return value as Record<string, unknown>;
}

function requiredString(body: Record<string, unknown>, key: string): string {
	const value = body[key];
	if (typeof value !== "string" || value.trim() === "") throw new Error(`${key} must be a non-empty string`);
	return value;
}

function optionalString(body: Record<string, unknown>, key: string): string | undefined {
	const value = body[key];
	if (value === undefined || value === null) return undefined;
	if (typeof value !== "string") throw new Error(`${key} must be a string`);
	return value;
}

function bodyAttachments(body: Record<string, unknown>): VoiceAttachment[] | undefined {
	const value = body.attachments;
	if (value === undefined) return undefined;
	if (!Array.isArray(value)) throw new Error("attachments must be an array");
	if (value.length > MAX_ATTACHMENTS) throw new Error(`at most ${MAX_ATTACHMENTS} attachments per message`);
	return value.map((entry, index) => {
		if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
			throw new Error(`attachment ${index + 1} must be an object`);
		}
		const record = entry as Record<string, unknown>;
		if (typeof record.mimeType !== "string") throw new Error(`attachment ${index + 1} mimeType must be a string`);
		if (typeof record.data !== "string") throw new Error(`attachment ${index + 1} data must be a string`);
		if (record.name !== undefined && typeof record.name !== "string") {
			throw new Error(`attachment ${index + 1} name must be a string`);
		}
		return {
			mimeType: record.mimeType,
			data: record.data,
			...(record.name === undefined ? {} : { name: record.name }),
		};
	});
}

// ---------------------------------------------------------------------------
// Settings (`<dataDir>/voice-settings.json`, owner-only).
// ---------------------------------------------------------------------------

type SettingsFile = { readonly version: 1; readonly settings: VoiceSettings };

async function readSettings(dataDir: string): Promise<VoiceSettings> {
	try {
		const parsed: unknown = JSON.parse(await readFile(join(dataDir, SETTINGS_FILE), "utf8"));
		if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
			const stored = (parsed as { readonly settings?: unknown }).settings;
			if (stored !== null && typeof stored === "object" && !Array.isArray(stored)) {
				const record = stored as Record<string, unknown>;
				const merged: Record<string, unknown> = { ...DEFAULT_VOICE_SETTINGS };
				for (const [key, value] of Object.entries(record)) {
					if (key in merged && value !== undefined && value !== null) merged[key] = value;
				}
				// Older settings files predate the provider switch: keep anyone with a custom URL on custom.
				if (record.voiceTtsProvider === undefined) {
					merged.voiceTtsProvider =
						typeof record.voiceTtsBaseUrl === "string" && record.voiceTtsBaseUrl.trim() !== "" ? "custom" : "local";
				}
				// Realtime Computer Use was first stored as `voiceComputerUse`; carry it over.
				if (record.voiceRealtimeComputerUse === undefined && typeof record.voiceComputerUse === "boolean") {
					merged.voiceRealtimeComputerUse = record.voiceComputerUse;
				}
				return merged as unknown as VoiceSettings;
			}
		}
	} catch {
		// No settings stored yet.
	}
	return DEFAULT_VOICE_SETTINGS;
}

async function writeSettings(dataDir: string, settings: VoiceSettings): Promise<void> {
	await mkdir(dataDir, { recursive: true, mode: 0o700 });
	const path = join(dataDir, SETTINGS_FILE);
	const temp = `${path}.${process.pid}.tmp`;
	const file: SettingsFile = { version: 1, settings };
	await writeFile(temp, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
	await rename(temp, path);
}

// ---------------------------------------------------------------------------
// Speech providers (called server-side: no webview CORS, no native bridge).
// ---------------------------------------------------------------------------

function authorizationHeader(apiKey: string): Record<string, string> {
	return apiKey.trim() === "" ? {} : { authorization: `Bearer ${apiKey.trim()}` };
}

/** The realtime WebSocket URL for a normalized `/v1` base URL and model (OpenAI-compatible path convention). */
function realtimeWebSocketUrl(baseUrl: string, model: string): string {
	const ws = baseUrl.replace(/^http:/i, "ws:").replace(/^https:/i, "wss:");
	return `${ws}/realtime?model=${encodeURIComponent(model)}`;
}

/** The credential and URL the webview connects to the Realtime API with.
 *
 * OpenAI's API key stays on the server: this mints a short-lived ephemeral client secret (`POST /v1/realtime/client_secrets`)
 * so the key never reaches the webview. A self-hosted OpenAI-compatible endpoint is the user's own server, so its
 * configured key passes through. The webview sends the full `session.update` (tools, turn detection, instructions)
 * after connecting; the minted session carries only the model and voice.
 */
async function realtimeToken(settings: VoiceSettings): Promise<{ token: string; url: string; expiresAt?: number }> {
	const model = settings.voiceRealtimeModel.trim() || "gpt-realtime";
	if (settings.voiceRealtimeProvider === "openai") {
		const apiKey = settings.voiceRealtimeApiKey.trim();
		if (apiKey === "") throw new Error("Realtime API key is not configured.");
		const response = await fetch("https://api.openai.com/v1/realtime/client_secrets", {
			method: "POST",
			headers: { "content-type": "application/json", ...authorizationHeader(apiKey) },
			body: JSON.stringify({
				session: { type: "realtime", model, audio: { output: { voice: settings.voiceRealtimeVoice.trim() || "alloy" } } },
			}),
		});
		if (!response.ok) {
			const detail = await response.text().catch(() => "");
			throw new Error(`Realtime token request failed (${response.status}): ${detail.slice(0, 200)}`);
		}
		const data = (await response.json()) as { client_secret?: { value?: string; expires_at?: number } };
		const token = data.client_secret?.value;
		if (token === undefined || token === "") throw new Error("Realtime token request returned no client secret.");
		return {
			token,
			url: `wss://api.openai.com/v1/realtime?model=${encodeURIComponent(model)}`,
			...(data.client_secret?.expires_at === undefined ? {} : { expiresAt: data.client_secret.expires_at }),
		};
	}
	const baseUrl = normalizeVoiceBaseUrl(settings.voiceRealtimeBaseUrl);
	if (baseUrl === "") throw new Error("Realtime base URL is not configured.");
	return { token: settings.voiceRealtimeApiKey.trim(), url: realtimeWebSocketUrl(baseUrl, model) };
}

function audioFileName(mimeType: string): string {
	if (mimeType.includes("wav")) return "audio.wav";
	if (mimeType.includes("mp4") || mimeType.includes("m4a")) return "audio.m4a";
	if (mimeType.includes("mpeg")) return "audio.mp3";
	if (mimeType.includes("ogg")) return "audio.ogg";
	return "audio.webm";
}

async function transcribeAudio(
	dataDir: string,
	settings: VoiceSettings,
	audioBase64: string,
	mimeType: string,
): Promise<string> {
	if (settings.voiceSttProvider === "local") {
		return await localSttFor(join(dataDir, "voice-models")).transcribe(
			settings.voiceSttLocalModel,
			audioBase64,
			mimeType,
		);
	}
	const baseUrl = normalizeVoiceBaseUrl(settings.voiceSttBaseUrl);
	if (baseUrl === "") throw new Error("Speech-to-text base URL is not configured.");
	const bytes = Buffer.from(audioBase64, "base64");
	if (bytes.length === 0) throw new Error("audio is empty");
	if (bytes.length > MAX_AUDIO_BYTES) throw new Error("audio is too large");
	const form = new FormData();
	form.append("model", settings.voiceSttModel.trim() === "" ? "whisper-1" : settings.voiceSttModel.trim());
	form.append("file", new Blob([bytes], { type: mimeType }), audioFileName(mimeType));
	const response = await fetch(`${baseUrl}/audio/transcriptions`, {
		method: "POST",
		headers: authorizationHeader(settings.voiceSttApiKey),
		body: form,
		signal: AbortSignal.timeout(SPEECH_TIMEOUT_MS),
	});
	const text = await response.text();
	if (!response.ok) {
		throw new Error(`speech-to-text failed (${response.status}): ${text.slice(0, 200)}`);
	}
	try {
		const parsed = JSON.parse(text) as { readonly text?: unknown };
		return typeof parsed.text === "string" ? parsed.text : "";
	} catch {
		return text;
	}
}

async function synthesizeSpeech(
	settings: VoiceSettings,
	text: string,
): Promise<{ readonly audioBase64: string; readonly mimeType: string }> {
	if (settings.voiceTtsProvider === "local") {
		return await localTts.synthesize(pluginFile("ptts_server.py"), settings, text);
	}
	const baseUrl = normalizeVoiceBaseUrl(settings.voiceTtsBaseUrl);
	if (baseUrl === "") throw new Error("Text-to-speech base URL is not configured.");
	if (text.trim() === "") throw new Error("Nothing to synthesize.");
	const response = await fetch(`${baseUrl}/audio/speech`, {
		method: "POST",
		headers: { "content-type": "application/json", ...authorizationHeader(settings.voiceTtsApiKey) },
		body: JSON.stringify({
			model: settings.voiceTtsModel.trim() === "" ? "gpt-4o-mini-tts" : settings.voiceTtsModel.trim(),
			voice: settings.voiceTtsVoice.trim() === "" ? "alloy" : settings.voiceTtsVoice.trim(),
			input: text,
		}),
		signal: AbortSignal.timeout(SPEECH_TIMEOUT_MS),
	});
	if (!response.ok) {
		const detail = await response.text().catch(() => "");
		throw new Error(`text-to-speech failed (${response.status}): ${detail.slice(0, 200)}`);
	}
	const bytes = Buffer.from(await response.arrayBuffer());
	const mimeType = response.headers.get("content-type") ?? "audio/mpeg";
	return { audioBase64: bytes.toString("base64"), mimeType };
}

// ---------------------------------------------------------------------------
// Sessions: the call loop wraps the newest platform session for the panel's project folder.
// ---------------------------------------------------------------------------

/** The `cwd` recorded in a session file's header line, read without loading the whole transcript. */
async function sessionCwd(path: string): Promise<string | undefined> {
	let handle: Awaited<ReturnType<typeof open>> | undefined;
	try {
		handle = await open(path, "r");
		const buffer = Buffer.alloc(4096);
		const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
		const text = buffer.toString("utf8", 0, bytesRead);
		const firstLine = text.split("\n")[0] ?? "";
		if (firstLine.trim() === "") return undefined;
		const entry: unknown = JSON.parse(firstLine);
		if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return undefined;
		const record = entry as Record<string, unknown>;
		return record.type === "session" && typeof record.cwd === "string" ? record.cwd : undefined;
	} catch {
		return undefined;
	} finally {
		await handle?.close().catch(() => undefined);
	}
}

/** The newest session file for `cwd` (exact path match first, then same folder name), or null when none exists. */
async function latestSessionForCwd(dataDir: string, cwd: string): Promise<string | null> {
	const sessionsDir = join(dataDir, "sessions");
	const files = await readdir(sessionsDir).catch(() => []);
	let best: { readonly id: string; readonly mtime: number; readonly loose: boolean } | undefined;
	for (const file of files) {
		if (!file.endsWith(".jsonl")) continue;
		const path = join(sessionsDir, file);
		const info = await stat(path).catch(() => undefined);
		if (info === undefined) continue;
		const recorded = await sessionCwd(path);
		if (recorded === undefined) continue;
		const loose = recorded !== cwd;
		if (loose && basename(recorded) !== basename(cwd)) continue;
		if (best === undefined || (best.loose && !loose) || (best.loose === loose && info.mtimeMs > best.mtime)) {
			best = { id: file.slice(0, -".jsonl".length), mtime: info.mtimeMs, loose };
		}
	}
	return best?.id ?? null;
}

async function existingSessionForCwd(dataDir: string, cwd: string): Promise<string | null> {
	const found = await latestSessionForCwd(dataDir, cwd);
	if (found !== null) return found;
	// Sessions already prepared in this process (no transcript written yet) still count.
	const prepared = preparedSessions.get(cwd);
	return prepared ?? null;
}

/** Session ids this process prepared for a folder before their first transcript existed. */
const preparedSessions = new Map<string, string>();

async function prepareVoiceSession(dataDir: string, cwd: string): Promise<{ sessionId: string; created: boolean }> {
	const existing = await existingSessionForCwd(dataDir, cwd);
	if (existing !== null) return { sessionId: existing, created: false };
	const admin = getSessionAdmin();
	if (admin === undefined) throw new Error("session admin unavailable");
	const sessionId = `voice-${randomUUID()}`;
	admin.prepareSession(sessionId, { cwd });
	preparedSessions.set(cwd, sessionId);
	return { sessionId, created: true };
}

export default defineFacet((_host, self) => {
	self.contribute(Http, {
		routes: {
			"GET /api/voice/settings": route(async (_request, ctx) => {
				const info = await ctx.get(AppInfo, {});
				const settings = await readSettings(info.dataDir.value);
				return { kind: "json", value: { ...voiceSettingsResponse(settings) } };
			}),
			"PUT /api/voice/settings": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const info = await ctx.get(AppInfo, {});
				const current = await readSettings(info.dataDir.value);
				const next = applyVoiceSettingsPatch(body, current);
				await writeSettings(info.dataDir.value, next);
				return { kind: "json", value: { ...voiceSettingsResponse(next) } };
			}),
			"POST /api/voice/transcribe": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const audioBase64 = requiredString(body, "audioBase64");
				const mimeType = optionalString(body, "mimeType") ?? "audio/webm";
				const info = await ctx.get(AppInfo, {});
				const stored = await readSettings(info.dataDir.value);
				const overrides: Record<string, unknown> = {};
				if (body.voiceSttProvider !== undefined) overrides.voiceSttProvider = body.voiceSttProvider;
				if (body.voiceSttLocalModel !== undefined) overrides.voiceSttLocalModel = body.voiceSttLocalModel;
				const settings =
					Object.keys(overrides).length === 0 ? stored : applyVoiceSettingsPatch(overrides, stored);
				const text = await transcribeAudio(info.dataDir.value, settings, audioBase64, mimeType);
				return { kind: "json", value: { text } };
			}),
			"GET /api/voice/local/stt/models": route(async (_request, ctx) => {
				const info = await ctx.get(AppInfo, {});
				const settings = await readSettings(info.dataDir.value);
				const manager = localSttFor(join(info.dataDir.value, "voice-models"));
				return {
					kind: "json",
					value: {
						models: manager.models(),
						selected: settings.voiceSttLocalModel,
					} as unknown as JsonValue,
				};
			}),
			"GET /api/voice/local/stt/status": route(async (request, ctx) => {
				const info = await ctx.get(AppInfo, {});
				const settings = await readSettings(info.dataDir.value);
				const modelId = (request.query.get("model") ?? "").trim() || settings.voiceSttLocalModel;
				return {
					kind: "json",
					value: localSttFor(join(info.dataDir.value, "voice-models")).status(modelId) as unknown as JsonValue,
				};
			}),
			"POST /api/voice/local/stt/download": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const info = await ctx.get(AppInfo, {});
				const settings = await readSettings(info.dataDir.value);
				const modelId = optionalString(body, "model")?.trim() || settings.voiceSttLocalModel;
				return {
					kind: "json",
					value: localSttFor(join(info.dataDir.value, "voice-models")).startDownload(modelId) as unknown as JsonValue,
				};
			}),
			"POST /api/voice/synthesize": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const text = requiredString(body, "text");
				const info = await ctx.get(AppInfo, {});
				const stored = await readSettings(info.dataDir.value);
				const overrides: Record<string, unknown> = {};
				if (body.voiceTtsProvider !== undefined) overrides.voiceTtsProvider = body.voiceTtsProvider;
				if (body.voiceTtsVoice !== undefined) overrides.voiceTtsVoice = body.voiceTtsVoice;
				const settings =
					Object.keys(overrides).length === 0 ? stored : applyVoiceSettingsPatch(overrides, stored);
				const audio = await synthesizeSpeech(settings, text);
				return { kind: "json", value: { ...audio } };
			}),
			"GET /api/voice/local/voices": route(async (_request, ctx) => {
				const info = await ctx.get(AppInfo, {});
				const settings = await readSettings(info.dataDir.value);
				const voices = await localTts.voices(pluginFile("ptts_server.py"), {
					...settings,
					voiceTtsProvider: "local",
				});
				return { kind: "json", value: { voices } };
			}),
			"GET /api/voice/session": route(async (request, ctx) => {
				const cwd = (request.query.get("cwd") ?? "").trim();
				if (cwd === "") throw new Error("cwd must be a non-empty path");
				const folder = await stat(cwd).catch(() => undefined);
				if (folder === undefined || !folder.isDirectory()) throw new Error(`cwd is not a directory: ${cwd}`);
				// The session the user is chatting in wins over the folder's newest transcript (which may be an old session
				// on another model). It can be new enough to have no transcript file yet.
				const explicit = (request.query.get("sessionId") ?? "").trim();
				if (explicit !== "") return { kind: "json", value: { sessionId: explicit, created: false } };
				const info = await ctx.get(AppInfo, {});
				const session = await prepareVoiceSession(info.dataDir.value, cwd);
				return { kind: "json", value: { ...session } };
			}),
			"POST /api/voice/session/prompt": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const sessionId = requiredString(body, "sessionId");
				const message = requiredString(body, "message");
				const attachments = bodyAttachments(body);
				const conversation = await ctx.get(SessionConversation, { id: sessionId });
				if (body.followUp === true) {
					// Queued onto the running turn; `delivered` is false when nothing is running to queue onto.
					const queued = await conversation.deliver(
						{
							prompt: message,
							mode: "followUp",
							...(attachments === undefined ? {} : { attachments }),
						},
						ctx,
					);
					return { kind: "json", value: { sessionId, delivered: queued.delivered, reply: "", messages: 0 } };
				}
				const result = await conversation.turn(
					{
						prompt: message,
						voiceTurn: true,
						...(attachments === undefined ? {} : { attachments }),
					},
					ctx,
				);
				return {
					kind: "json",
					value: { sessionId, delivered: true, reply: result.reply, messages: result.messages },
				};
			}),
			"POST /api/voice/session/addendum": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const sessionId = requiredString(body, "sessionId");
				const addendum = body.addendum;
				if (typeof addendum !== "string") throw new Error("addendum must be a string");
				const conversation = await ctx.get(SessionConversation, { id: sessionId });
				const result = await conversation.setAddendum({ addendum }, ctx);
				return { kind: "json", value: { sessionId, applied: result.applied } };
			}),
			"GET /api/voice/session/events": route(async (request, ctx) => {
				const sessionId = (request.query.get("sessionId") ?? "").trim();
				if (sessionId === "") throw new Error("sessionId must be a non-empty string");
				const rawAfter = request.query.get("after");
				const after = rawAfter === null ? 0 : Number.parseInt(rawAfter, 10);
				if (!Number.isInteger(after) || after < 0) throw new Error("after must be a non-negative integer");
				const conversation = await ctx.get(SessionConversation, { id: sessionId });
				const events = await conversation.events({ after }, ctx);
				return { kind: "json", value: { events } };
			}),
			"GET /api/voice/session/approvals": route(async (request, ctx) => {
				const sessionId = (request.query.get("sessionId") ?? "").trim();
				if (sessionId === "") throw new Error("sessionId must be a non-empty string");
				const conversation = await ctx.get(SessionConversation, { id: sessionId });
				const approvals = await conversation.approvals({}, ctx);
				return { kind: "json", value: { approvals } };
			}),
			"POST /api/voice/session/approvals/respond": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const sessionId = requiredString(body, "sessionId");
				const approvalId = requiredString(body, "approvalId");
				if (typeof body.allow !== "boolean") throw new Error("allow must be a boolean");
				const conversation = await ctx.get(SessionConversation, { id: sessionId });
				const result = await conversation.respondApproval({ id: approvalId, allow: body.allow }, ctx);
				return { kind: "json", value: { resolved: result.resolved === true } };
			}),
			"POST /api/voice/realtime/token": route(async (_request, ctx) => {
				const info = await ctx.get(AppInfo, {});
				const settings = await readSettings(info.dataDir.value);
				if (settings.voiceRealtimeMode === "off") throw new Error("Realtime voice mode is off.");
				const { token, url, expiresAt } = await realtimeToken(settings);
				return {
					kind: "json",
					value: { token, url, ...(expiresAt === undefined ? {} : { expiresAt }) } as unknown as JsonValue,
				};
			}),
		},
	});
});
