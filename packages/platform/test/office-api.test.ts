import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type PlatformServer, platformFetch, startPlatform } from "../src/index.ts";

const platforms: PlatformServer[] = [];
const dirs: string[] = [];
const servers: Server[] = [];

afterEach(async () => {
	for (const platform of platforms.splice(0)) await platform.close();
	for (const server of servers.splice(0)) await new Promise<void>((resolve) => server.close(() => resolve()));
	for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

interface OfficePlatform {
	readonly platform: PlatformServer;
	readonly base: string;
	readonly dataDir: string;
	readonly configDir: string;
}

async function startOfficePlatform(): Promise<OfficePlatform> {
	const base = await mkdtemp(join(tmpdir(), "acoder-office-api-"));
	dirs.push(base);
	const dataDir = join(base, "data");
	const configDir = join(base, "config");
	const platform = await startPlatform({ dataDir, configDir, port: 0, reach: false, cron: false });
	platforms.push(platform);
	return { platform, base, dataDir, configDir };
}

async function restart(office: OfficePlatform): Promise<PlatformServer> {
	const index = platforms.indexOf(office.platform);
	if (index >= 0) platforms.splice(index, 1);
	await office.platform.close();
	const platform = await startPlatform({
		dataDir: office.dataDir,
		configDir: office.configDir,
		port: 0,
		reach: false,
		cron: false,
	});
	platforms.push(platform);
	return platform;
}

async function send(
	platform: PlatformServer,
	path: string,
	method: string,
	body?: unknown,
): Promise<{ readonly status: number; readonly text: string }> {
	const response = await platformFetch(platform, path, {
		method,
		...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
	});
	return { status: response.status, text: await response.text() };
}

async function jsonFetch<T>(platform: PlatformServer, path: string, method = "GET", body?: unknown): Promise<T> {
	const response = await send(platform, path, method, body);
	if (response.status >= 400) throw new Error(`${response.status}: ${response.text}`);
	return (response.text === "" ? null : JSON.parse(response.text)) as T;
}

interface Snapshot {
	readonly coworkers: Array<{ id: string; name: string; handle: string; title?: string; soul: string }>;
	readonly statuses: Record<string, { working: boolean; needsInput: boolean }>;
	readonly huddles: Array<{ id: string; name: string; members: string[]; preview?: string; lastActive?: number }>;
	readonly errands: Array<{ id: string; name: string; lastStatus?: string; lastError?: string; lastRunAt?: number }>;
	readonly pendingPrompts: unknown[];
}

async function snapshotOf(platform: PlatformServer): Promise<Snapshot> {
	return (await jsonFetch<{ readonly snapshot: Snapshot }>(platform, "/api/office/snapshot")).snapshot;
}

async function createCoworker(platform: PlatformServer, input: Record<string, unknown>): Promise<string> {
	const created = await jsonFetch<{ readonly coworker: { readonly id: string } }>(
		platform,
		"/api/office/coworkers",
		"POST",
		{
			coworker: input,
		},
	);
	return created.coworker.id;
}

describe("office plugin API", () => {
	it("creates, updates and deletes coworkers, and keeps a DM room per coworker", async () => {
		const { platform } = await startOfficePlatform();
		expect(await snapshotOf(platform)).toEqual({
			coworkers: [],
			statuses: {},
			huddles: [],
			errands: [],
			pendingPrompts: [],
		});

		const created = await jsonFetch<{
			readonly coworker: {
				readonly id: string;
				readonly name: string;
				readonly handle: string;
				readonly soul: string;
			};
		}>(platform, "/api/office/coworkers", "POST", {
			coworker: { name: "Atlas", title: "Scout", description: "Watches CI" },
		});
		const id = created.coworker.id;
		expect(created.coworker).toMatchObject({ name: "Atlas", handle: "atlas", face: { shape: "circle" } });
		expect(created.coworker.soul).toContain("# Atlas (Scout)");
		expect(created.coworker.soul).toContain("**Mission:** Watches CI");

		const afterHire = await snapshotOf(platform);
		expect(afterHire.coworkers.map((entry) => entry.handle)).toEqual(["atlas"]);
		expect(afterHire.statuses[id]).toEqual({ working: false, needsInput: false });
		expect(afterHire.huddles).toEqual([expect.objectContaining({ id: `dm:${id}`, name: "Atlas", members: [id] })]);

		// A duplicate name collides on the handle; the plain-text reason reaches the caller.
		const duplicate = await send(platform, "/api/office/coworkers", "POST", { name: "Atlas" });
		expect(duplicate.status).toBe(400);
		expect(duplicate.text).toContain("already exists");
		expect((await send(platform, "/api/office/coworkers", "POST", { name: "" })).status).toBe(400);

		const kept = await jsonFetch<{
			readonly coworker: {
				readonly name: string;
				readonly handle: string;
				readonly soul: string;
				readonly title?: string;
			};
		}>(platform, "/api/office/coworkers", "POST", {
			coworker: { id, name: "Atlas II", title: "Scout", keepSoul: true },
		});
		expect(kept.coworker).toMatchObject({ name: "Atlas II", handle: "atlas-ii", title: "Scout" });
		expect(kept.coworker.soul).toBe(created.coworker.soul);

		const recomposed = await jsonFetch<{ readonly coworker: { readonly soul: string } }>(
			platform,
			"/api/office/coworkers",
			"POST",
			{ coworker: { id, name: "Atlas II", title: "Reviewer", soul: "Speak plainly." } },
		);
		expect(recomposed.coworker.soul.startsWith("Speak plainly.\n")).toBe(true);
		expect(recomposed.coworker.soul).toContain("## Working with your office");

		expect(
			(await send(platform, "/api/office/coworkers", "POST", { coworker: { id: "gone", name: "X" } })).status,
		).toBe(404);

		expect(await jsonFetch(platform, `/api/office/coworkers/${id}`, "DELETE")).toEqual({ ok: true });
		const afterDelete = await snapshotOf(platform);
		expect(afterDelete.coworkers).toEqual([]);
		expect(afterDelete.huddles).toEqual([]);
		expect((await send(platform, `/api/office/coworkers/${id}`, "DELETE")).status).toBe(404);
	});

	it("summarizes coworker session files and manages errands", async () => {
		const office = await startOfficePlatform();
		const { platform, base } = office;

		// A coworker thing written by the legacy import carries its session files.
		const workspaceResponse = await platformFetch(platform, "/api/things/workspaces", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ kind: "acoder.coding.project", name: "Office", private: false, cwd: "" }),
		});
		const workspace = (await workspaceResponse.json()) as { readonly id: string };
		const sessionsDir = join(base, "sessions");
		await mkdir(sessionsDir, { recursive: true });
		const sessionFile = join(sessionsDir, "juniper.jsonl");
		await writeFile(
			sessionFile,
			[
				JSON.stringify({ type: "session_info", name: "Map the importer", timestamp: "2025-01-01T00:00:00.000Z" }),
				JSON.stringify({ type: "message", timestamp: "2025-01-01T00:00:01.000Z", message: { role: "user" } }),
				JSON.stringify({
					type: "message",
					timestamp: "2025-01-01T00:00:02.000Z",
					message: { role: "assistant", usage: { input: 10, output: 20, cacheRead: 5 } },
				}),
			].join("\n"),
		);
		const coworkerThing = await platformFetch(platform, `/api/things/workspaces/${workspace.id}/things`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				kind: "acoder.office.coworker",
				name: "Juniper",
				data: JSON.stringify({
					id: "cw-juniper",
					name: "Juniper",
					handle: "juniper",
					soul: "You are Juniper.",
					face: { shape: "cloud" },
					autonomy: "auto",
					createdAt: 1,
					sessions: { [base]: sessionFile },
				}),
			}),
		});
		expect(coworkerThing.status).toBe(200);

		const details = await jsonFetch<{
			readonly details: {
				readonly coworkerId: string;
				readonly name: string;
				readonly sessions: Array<{
					path: string;
					name?: string;
					turns: number;
					tokens: number;
					messageCount: number;
				}>;
				readonly totals: { sessions: number; turns: number; tokens: number; lastActivity: number };
			};
		}>(platform, "/api/office/coworkers/cw-juniper/details");
		expect(details.details).toMatchObject({
			coworkerId: "cw-juniper",
			name: "Juniper",
			totals: { sessions: 1, turns: 1, tokens: 35, lastActivity: Date.parse("2025-01-01T00:00:02.000Z") },
		});
		expect(details.details.sessions).toEqual([
			expect.objectContaining({
				name: "Map the importer",
				path: sessionFile,
				turns: 1,
				tokens: 35,
				messageCount: 2,
			}),
		]);
		expect((await send(platform, "/api/office/coworkers/nobody/details", "GET")).status).toBe(404);

		// Errands: clamp the interval, compute the next fire, update, run and delete.
		const before = Date.now();
		const created = await jsonFetch<{
			readonly errand: {
				id: string;
				schedule: { kind: string; minutes?: number };
				nextRunAt?: number;
				enabled: boolean;
				delivery: string;
				continuity: boolean;
			};
		}>(platform, "/api/office/errands", "POST", {
			errand: {
				coworkerId: "cw-juniper",
				name: "Morning sweep",
				prompt: "Check CI and report",
				schedule: { kind: "every", minutes: 1 },
				continuity: true,
				delivery: "dm",
			},
		});
		const errandId = created.errand.id;
		expect(created.errand).toMatchObject({ enabled: true, delivery: "dm", continuity: true });
		expect(created.errand.schedule).toEqual({ kind: "every", minutes: 5 });
		expect(created.errand.nextRunAt).toBeGreaterThanOrEqual(before + 5 * 60_000);
		expect(created.errand.nextRunAt).toBeLessThanOrEqual(Date.now() + 5 * 60_000);

		const huddle = await jsonFetch<{ readonly huddleId: string }>(platform, "/api/office/huddles", "POST", {
			huddle: { name: "Launch room", members: ["cw-juniper"] },
		});
		const updated = await jsonFetch<{
			readonly errand: {
				name: string;
				schedule: { kind: string; minutes?: number };
				delivery: string;
				huddleId?: string;
				continuity: boolean;
				nextRunAt?: number;
			};
		}>(platform, "/api/office/errands", "POST", {
			errand: {
				id: errandId,
				coworkerId: "cw-juniper",
				name: "Evening sweep",
				prompt: "Check CI and report",
				schedule: { kind: "daily", time: "09:30" },
				continuity: false,
				delivery: "huddle",
				huddleId: huddle.huddleId,
			},
		});
		expect(updated.errand).toMatchObject({
			name: "Evening sweep",
			schedule: { kind: "daily", time: "09:30" },
			delivery: "huddle",
			huddleId: huddle.huddleId,
			continuity: false,
		});
		expect(updated.errand.nextRunAt).toBeGreaterThan(Date.now());

		for (const [body, reason] of [
			[{ errand: { prompt: "x", coworkerId: "cw-juniper" } }, "Name is required"],
			[{ errand: { name: "x", coworkerId: "cw-juniper" } }, "Prompt is required"],
			[{ errand: { name: "x", prompt: "y" } }, "coworkerId is required"],
		] as const) {
			const invalid = await send(platform, "/api/office/errands", "POST", body);
			expect(invalid.status).toBe(400);
			expect(invalid.text).toBe(reason);
		}
		expect((await send(platform, "/api/office/errands", "POST", { errand: { id: "nope", name: "x" } })).status).toBe(
			404,
		);

		const ran = await jsonFetch<{
			readonly ok: boolean;
			readonly errand: { lastStatus?: string; lastError?: string; lastRunAt?: number };
		}>(platform, `/api/office/errands/${errandId}/run`, "POST");
		expect(ran.ok).toBe(false);
		expect(ran.errand.lastStatus).toBe("error");
		expect(ran.errand.lastError).toContain("engine session");
		expect(ran.errand.lastRunAt).toBeGreaterThan(0);
		expect((await snapshotOf(platform)).errands).toEqual([
			expect.objectContaining({ id: errandId, name: "Evening sweep", lastStatus: "error" }),
		]);

		expect(await jsonFetch(platform, `/api/office/errands/${errandId}`, "DELETE")).toEqual({ ok: true });
		expect((await snapshotOf(platform)).errands).toEqual([]);
		expect((await send(platform, `/api/office/errands/${errandId}`, "DELETE")).status).toBe(404);
	});

	it("persists huddle messages across restarts, deletes own messages, stops the room and searches it", async () => {
		const office = await startOfficePlatform();
		let platform = office.platform;
		const coworkerId = await createCoworker(platform, { name: "Atlas" });
		const huddle = await jsonFetch<{ readonly huddleId: string }>(platform, "/api/office/huddles", "POST", {
			huddle: { name: "Launch room", members: [coworkerId] },
		});
		const huddleId = huddle.huddleId;

		const first = await jsonFetch<{
			readonly message: { id: string; text: string; from: { kind: string; name: string } };
			readonly payload: { huddleId: string; data: { epoch: number; log: Array<{ id: string }> } };
		}>(platform, `/api/office/huddles/${huddleId}/messages`, "POST", { text: "  hello huddle  " });
		expect(first.message).toMatchObject({ text: "hello huddle", from: { kind: "user", name: "User" } });
		expect(first.payload.huddleId).toBe(huddleId);
		expect(first.payload.data.epoch).toBe(1);
		expect(first.payload.data.log).toHaveLength(1);

		const attached = await jsonFetch<{ readonly message: { images?: Array<{ name: string; kind: string }> } }>(
			platform,
			`/api/office/huddles/${huddleId}/messages`,
			"POST",
			{ text: "", images: [{ name: "shot.png", kind: "image", data: "aGk=" }] },
		);
		expect(attached.message.images).toEqual([{ name: "shot.png", kind: "image", data: "aGk=" }]);

		// A DM room is addressed as `dm:<coworkerId>` and shows up in the snapshot.
		const dmId = `dm:${coworkerId}`;
		await jsonFetch(platform, `/api/office/huddles/${dmId}/messages`, "POST", { text: "direct hello" });
		const dm = await jsonFetch<{ readonly payload: { data: { log: Array<{ text: string }> } } | null }>(
			platform,
			`/api/office/huddles/${dmId}`,
		);
		expect(dm.payload?.data.log.map((message) => message.text)).toEqual(["direct hello"]);
		const snapshot = await snapshotOf(platform);
		expect(snapshot.huddles).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ id: huddleId, name: "Launch room", members: [coworkerId] }),
				expect.objectContaining({ id: dmId, name: "Atlas", preview: "direct hello" }),
			]),
		);

		// The room log is on disk before the restart and comes back with it.
		const stored = JSON.parse(await readFile(join(office.dataDir, "office-state.json"), "utf8")) as {
			readonly huddles: Record<string, { readonly epoch: number; readonly log: Array<{ readonly text: string }> }>;
		};
		expect(stored.huddles[huddleId]?.epoch).toBe(2);
		expect(stored.huddles[huddleId]?.log.map((message) => message.text)).toEqual(["hello huddle", ""]);

		platform = await restart(office);
		const reloaded = await jsonFetch<{
			readonly payload: { data: { epoch: number; log: Array<{ id: string; text: string }> } } | null;
		}>(platform, `/api/office/huddles/${huddleId}`);
		expect(reloaded.payload?.data.epoch).toBe(2);
		expect(reloaded.payload?.data.log.map((message) => message.text)).toEqual(["hello huddle", ""]);

		// Search hits room names and message text.
		const byText = await jsonFetch<{
			readonly hits: Array<{
				huddleId: string;
				title: string;
				snippet: string;
				messageId?: string;
				author?: string;
			}>;
		}>(platform, "/api/office/search?q=hello");
		expect(byText.hits).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ huddleId, title: "Launch room", author: "You", messageId: first.message.id }),
			]),
		);
		const byTitle = await jsonFetch<{ readonly hits: Array<{ huddleId: string; snippet: string }> }>(
			platform,
			"/api/office/search?q=launch&limit=5",
		);
		expect(byTitle.hits).toEqual([expect.objectContaining({ huddleId, snippet: "Room name" })]);
		expect((await jsonFetch<{ readonly hits: unknown[] }>(platform, "/api/office/search?q=%20")).hits).toEqual([]);

		// Only the user's own messages can be deleted.
		const removed = await jsonFetch<{
			readonly removed: boolean;
			readonly payload: { data: { log: Array<{ id: string }> } };
		}>(platform, `/api/office/huddles/${huddleId}/messages/${first.message.id}`, "DELETE");
		expect(removed.removed).toBe(true);
		expect(removed.payload.data.log.map((message) => message.id)).not.toContain(first.message.id);
		const again = await jsonFetch<{ readonly removed: boolean }>(
			platform,
			`/api/office/huddles/${huddleId}/messages/${first.message.id}`,
			"DELETE",
		);
		expect(again.removed).toBe(false);

		const stopped = await jsonFetch<{
			readonly payload: {
				data: {
					epoch: number;
					holds: Record<string, number>;
					log: Array<{ id: string; text: string; from: { kind: string } }>;
				};
			};
		}>(platform, `/api/office/huddles/${huddleId}/stop`, "POST");
		expect(stopped.payload.data.epoch).toBe(3);
		expect(Object.keys(stopped.payload.data.holds)).toEqual([coworkerId]);
		const systemMessage = stopped.payload.data.log.at(-1);
		expect(systemMessage?.text).toContain("Stopped.");
		expect(systemMessage?.from.kind).toBe("system");
		const refused = await send(platform, `/api/office/huddles/${huddleId}/messages/${systemMessage?.id}`, "DELETE");
		expect(refused.status).toBe(400);
		expect(refused.text).toBe("Only your own messages can be deleted");

		// Room CRUD and validation.
		const renamed = await jsonFetch<{ readonly huddleId: string }>(platform, "/api/office/huddles", "POST", {
			huddle: { id: huddleId, name: "Launch room II", members: [coworkerId] },
		});
		expect(renamed.huddleId).toBe(huddleId);
		expect((await snapshotOf(platform)).huddles.find((entry) => entry.id === huddleId)?.name).toBe("Launch room II");
		expect(
			(await send(platform, "/api/office/huddles", "POST", { huddle: { name: "Empty", members: [] } })).status,
		).toBe(400);
		expect((await send(platform, "/api/office/huddles", "POST", { huddle: { name: "No members" } })).status).toBe(
			400,
		);
		const tooMany = Array.from({ length: 25 }, (_, index) => `c${index}`);
		expect(
			(await send(platform, "/api/office/huddles", "POST", { huddle: { name: "Big", members: tooMany } })).status,
		).toBe(400);
		expect(
			(
				await send(platform, "/api/office/huddles", "POST", {
					huddle: { id: "gone", name: "x", members: [coworkerId] },
				})
			).status,
		).toBe(404);

		expect(await jsonFetch(platform, `/api/office/huddles/${huddleId}`, "DELETE")).toEqual({ ok: true });
		expect(await jsonFetch<{ readonly payload: unknown }>(platform, `/api/office/huddles/${huddleId}`)).toEqual({
			payload: null,
		});
		expect((await send(platform, `/api/office/huddles/${huddleId}`, "DELETE")).status).toBe(404);
		expect((await send(platform, "/api/office/huddles/nope/messages", "POST", { text: "hi" })).status).toBe(404);
		expect((await send(platform, `/api/office/huddles/${dmId}/messages`, "POST", { text: "   " })).status).toBe(400);
		const badImages = await send(platform, `/api/office/huddles/${dmId}/messages`, "POST", {
			text: "x",
			images: [{ name: "a", kind: "video", data: "" }],
		});
		expect(badImages.status).toBe(400);
		expect(badImages.text).toContain("attachment kind");

		expect(await jsonFetch(platform, "/api/office/respond", "POST", { requestId: "r1", choice: null })).toEqual({
			handled: false,
		});
		expect((await send(platform, "/api/office/respond", "POST", {})).status).toBe(400);
	});

	it("proxies huddle speech through the server without the webview", async () => {
		const { platform, dataDir } = await startOfficePlatform();
		const seen: Array<{ url: string; authorization?: string; body: string }> = [];
		let fail = false;
		const server = createServer((request, response) => {
			const chunks: Buffer[] = [];
			request.on("data", (chunk: Buffer) => chunks.push(chunk));
			request.on("end", () => {
				seen.push({
					url: request.url ?? "",
					authorization: request.headers.authorization,
					body: Buffer.concat(chunks).toString("utf8"),
				});
				if (fail) {
					response.writeHead(500).end("upstream exploded");
					return;
				}
				if (request.url?.endsWith("/audio/transcriptions") === true) {
					response
						.writeHead(200, { "content-type": "application/json" })
						.end(JSON.stringify({ text: "hello there" }));
					return;
				}
				response.writeHead(200, { "content-type": "audio/mpeg" }).end(Buffer.from("mp3bytes"));
			});
		});
		servers.push(server);
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
		const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

		const settings = {
			sttBaseUrl: base,
			sttApiKey: "stt-key",
			sttModel: "",
			ttsBaseUrl: `${base}/v1`,
			ttsApiKey: "tts-key",
			ttsModel: "",
			ttsVoice: "nova",
		};
		const transcribed = await jsonFetch<{ readonly text: string }>(platform, "/api/office/voice/transcribe", "POST", {
			audio: Buffer.from("webm-bytes").toString("base64"),
			mimeType: "audio/webm",
			settings,
		});
		expect(transcribed.text).toBe("hello there");
		const transcription = seen.at(-1);
		expect(transcription?.url).toBe("/v1/audio/transcriptions");
		expect(transcription?.authorization).toBe("Bearer stt-key");
		expect(transcription?.body).toContain('name="model"');
		expect(transcription?.body).toContain("whisper-1");

		const synthesized = await jsonFetch<{ readonly audio: string }>(
			platform,
			"/api/office/voice/synthesize",
			"POST",
			{
				text: "Atlas says: done",
				settings,
			},
		);
		expect(synthesized.audio).toBe(Buffer.from("mp3bytes").toString("base64"));
		const synthesis = seen.at(-1);
		expect(synthesis?.url).toBe("/v1/audio/speech");
		expect(synthesis?.authorization).toBe("Bearer tts-key");
		expect(JSON.parse(synthesis?.body ?? "{}")).toMatchObject({
			model: "gpt-4o-mini-tts",
			input: "Atlas says: done",
			voice: "nova",
			response_format: "mp3",
		});

		fail = true;
		const failedTranscription = await send(platform, "/api/office/voice/transcribe", "POST", {
			audio: "aGk=",
			settings,
		});
		expect(failedTranscription.status).toBe(400);
		expect(failedTranscription.text).toContain("Transcription failed: 500");
		const failedSynthesis = await send(platform, "/api/office/voice/synthesize", "POST", { text: "hi", settings });
		expect(failedSynthesis.status).toBe(400);
		expect(failedSynthesis.text).toContain("Speech synthesis failed: 500");

		const unconfigured = await send(platform, "/api/office/voice/synthesize", "POST", {
			text: "hi",
			settings: { ...settings, ttsBaseUrl: " " },
		});
		expect(unconfigured.status).toBe(400);
		expect(unconfigured.text).toBe("Speech endpoint base URL is not configured");
		expect((await send(platform, "/api/office/voice/synthesize", "POST", { text: "  " })).status).toBe(400);
		expect((await send(platform, "/api/office/voice/transcribe", "POST", { audio: "" })).status).toBe(400);

		// Without a per-request settings body, the office speech proxy reads the shared voice-settings file.
		await writeFile(
			join(dataDir, "voice-settings.json"),
			JSON.stringify({
				version: 1,
				settings: {
					voiceSttBaseUrl: base,
					voiceSttApiKey: "stt-key",
					voiceSttModel: "",
					voiceTtsBaseUrl: base,
					voiceTtsApiKey: "tts-key",
					voiceTtsModel: "",
					voiceTtsVoice: "nova",
				},
			}),
		);
		fail = false;
		const storedTranscription = await jsonFetch<{ readonly text: string }>(
			platform,
			"/api/office/voice/transcribe",
			"POST",
			{ audio: "aGk=", mimeType: "audio/webm" },
		);
		expect(storedTranscription.text).toBe("hello there");
		const storedSynthesis = await jsonFetch<{ readonly audio: string }>(
			platform,
			"/api/office/voice/synthesize",
			"POST",
			{ text: "stored settings", ttsVoice: "echo" },
		);
		expect(storedSynthesis.audio).toBe(Buffer.from("mp3bytes").toString("base64"));
		expect(JSON.parse(seen.at(-1)?.body ?? "{}")).toMatchObject({ input: "stored settings", voice: "echo" });
	}, 60_000);
});
