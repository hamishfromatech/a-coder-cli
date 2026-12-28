import { mkdir, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type PlatformServer, platformFetch, startPlatform } from "../src/index.ts";

const platforms: PlatformServer[] = [];
const servers: Server[] = [];

afterEach(async () => {
	for (const platform of platforms.splice(0)) await platform.close();
	for (const server of servers.splice(0)) {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});

type SpeechProviderCall = {
	readonly path: string;
	readonly authorization: string | undefined;
	readonly body: string;
};

/** A stand-in for the user's OpenAI-compatible STT/TTS server: records calls and answers deterministically. */
async function startSpeechProvider(): Promise<{ readonly baseUrl: string; readonly calls: SpeechProviderCall[] }> {
	const calls: SpeechProviderCall[] = [];
	const read = (request: IncomingMessage): Promise<Buffer> =>
		new Promise((resolve) => {
			const chunks: Buffer[] = [];
			request.on("data", (chunk: Buffer) => chunks.push(chunk));
			request.on("end", () => resolve(Buffer.concat(chunks)));
		});
	const respond = (response: ServerResponse, status: number, contentType: string, body: string | Buffer) => {
		response.writeHead(status, { "content-type": contentType });
		response.end(body);
	};
	const server = createServer((request, response) => {
		void (async () => {
			const bytes = await read(request);
			const path = request.url ?? "";
			calls.push({ path, authorization: request.headers.authorization, body: bytes.toString("utf8") });
			if (path === "/v1/audio/transcriptions") {
				respond(response, 200, "application/json", JSON.stringify({ text: "hello from stt" }));
				return;
			}
			if (path === "/v1/audio/speech") {
				respond(response, 200, "audio/mpeg", Buffer.from("synthesized speech"));
				return;
			}
			respond(response, 404, "text/plain", "not found");
		})();
	});
	servers.push(server);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const port = (server.address() as AddressInfo).port;
	return { baseUrl: `http://127.0.0.1:${port}`, calls };
}

async function jsonFetch<T>(platform: PlatformServer, path: string, method: string, body?: unknown): Promise<T> {
	const response = await platformFetch(platform, path, {
		method,
		...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
	});
	const text = await response.text();
	if (response.status >= 400) throw new Error(`${response.status}: ${text}`);
	return (text === "" ? null : JSON.parse(text)) as T;
}

async function statusOf(platform: PlatformServer, path: string, method: string, body?: unknown): Promise<number> {
	const response = await platformFetch(platform, path, {
		method,
		...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
	});
	await response.text();
	return response.status;
}

type SettingsAnswer = {
	readonly settings: Record<string, unknown>;
	readonly sttConfigured: boolean;
	readonly ttsConfigured: boolean;
};

describe("voice plugin API", () => {
	it("serves voice settings, speech providers and session turns through platform routes", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-voice-api-"));
		const cwd = join(base, "workspace");
		const agentDir = join(base, "agent");
		const dataDir = join(base, "data");
		await mkdir(cwd, { recursive: true });
		await mkdir(agentDir, { recursive: true });
		const provider = await startSpeechProvider();
		const platform = await startPlatform({
			dataDir,
			configDir: join(base, "config"),
			port: 0,
			reach: false,
			cron: false,
			session: { cwd, agentDir, faux: true },
		});
		platforms.push(platform);

		// ---- settings: nothing configured yet, keys never leave the server ----
		const initial = await jsonFetch<SettingsAnswer>(platform, "/api/voice/settings", "GET");
		expect(initial.sttConfigured).toBe(false);
		expect(initial.ttsConfigured).toBe(false);
		expect(initial.settings).toMatchObject({
			voiceSttProvider: "custom",
			voiceSttLocalModel: "parakeet-unified-en-0.6b",
			voiceSttBaseUrl: "",
			voiceSttModel: "whisper-1",
			voiceTtsProvider: "custom",
			voiceTtsModel: "gpt-4o-mini-tts",
			voiceTtsVoice: "alloy",
			voiceCallSilenceMs: 1200,
			voiceCallMaxUtteranceMs: 15000,
			voiceBargeIn: false,
			voiceMicSensitivity: 0.5,
			voiceSpeechMode: "concise",
			voiceMaxSpokenChars: 1200,
			voiceCallCues: true,
		});
		expect("voiceSttApiKey" in initial.settings).toBe(false);
		expect("voiceTtsApiKey" in initial.settings).toBe(false);

		const patched = await jsonFetch<SettingsAnswer>(platform, "/api/voice/settings", "PUT", {
			voiceSttBaseUrl: provider.baseUrl,
			voiceSttApiKey: "sk-stt",
			voiceSttModel: "whisper-large",
			voiceTtsBaseUrl: provider.baseUrl,
			voiceTtsApiKey: "sk-tts",
			voiceTtsModel: "tts-1",
			voiceTtsVoice: "nova",
			voiceCallSilenceMs: 800,
			voiceBargeIn: true,
			voiceSpeechMode: "verbatim",
		});
		expect(patched).toMatchObject({ sttConfigured: true, ttsConfigured: true });
		expect(patched.settings).toMatchObject({
			voiceSttBaseUrl: provider.baseUrl,
			voiceSttModel: "whisper-large",
			voiceTtsVoice: "nova",
			voiceCallSilenceMs: 800,
			voiceBargeIn: true,
			voiceSpeechMode: "verbatim",
		});
		expect("voiceSttApiKey" in patched.settings).toBe(false);
		// The store is owner-only and keeps the keys server-side.
		const stored = await stat(join(dataDir, "voice-settings.json"));
		expect(stored.mode & 0o777).toBe(0o600);
		expect(JSON.parse(await readFile(join(dataDir, "voice-settings.json"), "utf8"))).toMatchObject({
			version: 1,
			settings: { voiceSttApiKey: "sk-stt", voiceTtsApiKey: "sk-tts" },
		});
		// A reload reads the stored settings back.
		const reread = await jsonFetch<SettingsAnswer>(platform, "/api/voice/settings", "GET");
		expect(reread.settings).toMatchObject({ voiceTtsModel: "tts-1", voiceCallSilenceMs: 800 });

		// Unknown keys, wrong types and out-of-range numbers are refused.
		expect(await statusOf(platform, "/api/voice/settings", "PUT", { voiceNope: 1 })).toBe(400);
		expect(await statusOf(platform, "/api/voice/settings", "PUT", { voiceBargeIn: "yes" })).toBe(400);
		expect(await statusOf(platform, "/api/voice/settings", "PUT", { voiceCallSilenceMs: 5 })).toBe(400);
		expect(await statusOf(platform, "/api/voice/settings", "PUT", { voiceSpeechMode: "shout" })).toBe(400);
		expect(await statusOf(platform, "/api/voice/settings", "PUT", { voiceTtsProvider: "cloud" })).toBe(400);
		expect(await statusOf(platform, "/api/voice/settings", "PUT", { voiceSttProvider: "cloud" })).toBe(400);
		const localSttProvider = await jsonFetch<SettingsAnswer>(platform, "/api/voice/settings", "PUT", {
			voiceSttProvider: "local",
			voiceSttLocalModel: "parakeet-unified-en-0.6b",
		});
		expect(localSttProvider).toMatchObject({ sttConfigured: true });
		expect(localSttProvider.settings).toMatchObject({
			voiceSttProvider: "local",
			voiceSttLocalModel: "parakeet-unified-en-0.6b",
		});
		const localModels = await jsonFetch<{
			models: { id: string; name: string; downloaded: boolean; size: number }[];
			selected: string;
		}>(platform, "/api/voice/local/stt/models", "GET");
		expect(localModels.selected).toBe("parakeet-unified-en-0.6b");
		expect(localModels.models).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					id: "parakeet-unified-en-0.6b",
					name: "Parakeet Unified EN 0.6B",
					downloaded: false,
				}),
			]),
		);
		await jsonFetch<SettingsAnswer>(platform, "/api/voice/settings", "PUT", { voiceSttProvider: "custom" });
		const localProvider = await jsonFetch<SettingsAnswer>(platform, "/api/voice/settings", "PUT", {
			voiceTtsProvider: "local",
		});
		expect(localProvider).toMatchObject({ ttsConfigured: true });
		expect(localProvider.settings.voiceTtsProvider).toBe("local");
		await jsonFetch<SettingsAnswer>(platform, "/api/voice/settings", "PUT", { voiceTtsProvider: "custom" });
		// Rejected patches leave the stored settings alone.
		expect((await jsonFetch<SettingsAnswer>(platform, "/api/voice/settings", "GET")).settings).toMatchObject({
			voiceTtsModel: "tts-1",
		});

		// ---- speech providers: called server-side with the stored settings ----
		const audioBase64 = Buffer.from("recorded mic bytes").toString("base64");
		const transcript = await jsonFetch<{ text: string }>(platform, "/api/voice/transcribe", "POST", {
			audioBase64,
			mimeType: "audio/webm",
		});
		expect(transcript.text).toBe("hello from stt");
		const transcribeCall = provider.calls.find((call) => call.path === "/v1/audio/transcriptions");
		expect(transcribeCall?.authorization).toBe("Bearer sk-stt");
		expect(transcribeCall?.body).toContain("whisper-large");
		expect(transcribeCall?.body).toContain("recorded mic bytes");
		expect(transcribeCall?.body).toContain('filename="audio.webm"');

		const speech = await jsonFetch<{ audioBase64: string; mimeType: string }>(
			platform,
			"/api/voice/synthesize",
			"POST",
			{
				text: "spoken words",
			},
		);
		expect(speech.mimeType).toBe("audio/mpeg");
		expect(Buffer.from(speech.audioBase64, "base64").toString("utf8")).toBe("synthesized speech");
		const speechCall = provider.calls.find((call) => call.path === "/v1/audio/speech");
		expect(speechCall?.authorization).toBe("Bearer sk-tts");
		expect(JSON.parse(speechCall?.body ?? "{}")).toEqual({ model: "tts-1", voice: "nova", input: "spoken words" });

		expect(await statusOf(platform, "/api/voice/transcribe", "POST", { audioBase64: "" })).toBe(400);
		expect(await statusOf(platform, "/api/voice/synthesize", "POST", { text: "   " })).toBe(400);

		// ---- the call's session: resolved for the panel's folder, created on first use ----
		expect(await statusOf(platform, "/api/voice/session", "GET")).toBe(400);
		expect(
			await statusOf(platform, `/api/voice/session?cwd=${encodeURIComponent(join(base, "missing"))}`, "GET"),
		).toBe(400);
		const opened = await jsonFetch<{ sessionId: string; created: boolean }>(
			platform,
			`/api/voice/session?cwd=${encodeURIComponent(cwd)}`,
			"GET",
		);
		expect(opened.created).toBe(true);
		expect(opened.sessionId).toMatch(/^voice-/);
		const reopened = await jsonFetch<{ sessionId: string; created: boolean }>(
			platform,
			`/api/voice/session?cwd=${encodeURIComponent(cwd)}`,
			"GET",
		);
		expect(reopened).toMatchObject({ sessionId: opened.sessionId, created: false });

		// ---- spoken turns, the call's prompt addendum and the session event feed ----
		const turned = await jsonFetch<{ sessionId: string; reply: string; messages: number; delivered: boolean }>(
			platform,
			"/api/voice/session/prompt",
			"POST",
			{ sessionId: opened.sessionId, message: "hello out loud" },
		);
		expect(turned).toMatchObject({ sessionId: opened.sessionId, reply: "Echo: hello out loud", delivered: true });
		expect(turned.messages).toBe(2);

		// The session the call opened is reused for the folder once its transcript exists.
		const afterTurn = await jsonFetch<{ sessionId: string; created: boolean }>(
			platform,
			`/api/voice/session?cwd=${encodeURIComponent(cwd)}`,
			"GET",
		);
		expect(afterTurn).toMatchObject({ sessionId: opened.sessionId, created: false });
		// An explicit sessionId (the session the user is chatting in) wins over the folder's newest transcript.
		const chosen = await jsonFetch<{ sessionId: string; created: boolean }>(
			platform,
			`/api/voice/session?cwd=${encodeURIComponent(cwd)}&sessionId=chosen-session`,
			"GET",
		);
		expect(chosen).toEqual({ sessionId: "chosen-session", created: false });

		// A frame attached to a spoken turn reaches the session's attachment store.
		const frame = Buffer.from("screen frame bytes");
		const withFrame = await jsonFetch<{ reply: string }>(platform, "/api/voice/session/prompt", "POST", {
			sessionId: opened.sessionId,
			message: "what is on screen",
			attachments: [{ mimeType: "image/png", data: frame.toString("base64"), name: "screen.png" }],
		});
		expect(withFrame.reply).toBe("Echo: what is on screen");
		const attachmentFiles = await readdir(join(dataDir, "sessions", "attachments", opened.sessionId)).catch(
			() => [] as string[],
		);
		expect(attachmentFiles.some((file) => file.endsWith(".png"))).toBe(true);
		expect(
			await statusOf(platform, "/api/voice/session/prompt", "POST", {
				sessionId: opened.sessionId,
				message: "bad frame",
				attachments: [{ mimeType: "application/pdf", data: frame.toString("base64") }],
			}),
		).toBe(400);

		// No turn is running, so a follow-up cannot be queued onto one.
		const idle = await jsonFetch<{ delivered: boolean }>(platform, "/api/voice/session/prompt", "POST", {
			sessionId: opened.sessionId,
			message: "late words",
			followUp: true,
		});
		expect(idle.delivered).toBe(false);

		// The phone-call addendum applies to the wrapped AgentSession runtime and clears with an empty string.
		expect(
			await jsonFetch<{ applied: boolean }>(platform, "/api/voice/session/addendum", "POST", {
				sessionId: opened.sessionId,
				addendum: "You are on a live voice call.",
			}),
		).toMatchObject({ applied: true });
		expect(
			await jsonFetch<{ applied: boolean }>(platform, "/api/voice/session/addendum", "POST", {
				sessionId: opened.sessionId,
				addendum: "",
			}),
		).toMatchObject({ applied: true });
		expect(await statusOf(platform, "/api/voice/session/addendum", "POST", { sessionId: opened.sessionId })).toBe(
			400,
		);

		const rows = await jsonFetch<{ events: { seq: number; event: string }[] }>(
			platform,
			`/api/voice/session/events?sessionId=${encodeURIComponent(opened.sessionId)}&after=0`,
			"GET",
		);
		const types = rows.events.map((row) => (JSON.parse(row.event) as { type?: string }).type);
		expect(types).toContain("agent_start");
		expect(types).toContain("agent_end");
		expect(rows.events.map((row) => row.seq)).toEqual([...rows.events.map((row) => row.seq)].sort((a, b) => a - b));
		expect(await statusOf(platform, "/api/voice/session/events?after=0", "GET")).toBe(400);
		expect(await statusOf(platform, `/api/voice/session/events?sessionId=x&after=-1`, "GET")).toBe(400);

		// Voice computer use: approval list + respond routes validate their inputs.
		const pending = await jsonFetch<{ approvals: unknown[] }>(
			platform,
			`/api/voice/session/approvals?sessionId=${encodeURIComponent(opened.sessionId)}`,
			"GET",
		);
		expect(Array.isArray(pending.approvals)).toBe(true);
		expect(await statusOf(platform, "/api/voice/session/approvals", "GET")).toBe(400);
		const missing = await jsonFetch<{ resolved: boolean }>(platform, "/api/voice/session/approvals/respond", "POST", {
			sessionId: opened.sessionId,
			approvalId: "missing",
			allow: true,
		});
		expect(missing.resolved).toBe(false);
		expect(
			await statusOf(platform, "/api/voice/session/approvals/respond", "POST", {
				sessionId: opened.sessionId,
				approvalId: "missing",
			}),
		).toBe(400);

		await rm(base, { recursive: true, force: true });
	}, 180_000);
});
