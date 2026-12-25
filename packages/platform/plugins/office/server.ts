// The Office plugin's server facet: coworkers, huddles and errands live as `acoder.office.*` things in the Office
// workspace (the same kinds the legacy import writes), room logs live in the platform office state file, and huddle
// speech runs through a server-side OpenAI-compatible proxy. The plugin's web facet talks to these routes through
// `platformRequest`, so it needs neither the desktop RPC bridge nor the native voice IPC.

import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
	AppInfo,
	defineFacet,
	Things,
	type Ctx,
	type JsonValue,
	type ThingRow,
	type WorkspaceRow,
} from "@earendil-works/a-coder-platform/v1";
import { Http, type HttpRoute, type HttpResponse } from "@earendil-works/a-coder-platform/v1/server";
import { listAvailableModels } from "@earendil-works/pi-coding-agent/models";
import { composeSoul, handleFromName } from "./soul.ts";
import type {
	OfficeAttachment,
	OfficeCoworker,
	OfficeCoworkerDetails,
	OfficeCoworkerSession,
	OfficeErrand,
	OfficeErrandSchedule,
	OfficeFace,
	OfficeHuddleData,
	OfficeHuddlePayload,
	OfficeHuddleSummary,
	OfficeMessage,
	OfficeSearchHit,
	OfficeSnapshot,
} from "./types.ts";

const COWORKER_KIND = "acoder.office.coworker";
const HUDDLE_KIND = "acoder.office.huddle";
const ERRAND_KIND = "acoder.office.errand";
const MAX_HUDDLE_MEMBERS = 24;
const MAX_LOG_MESSAGES = 500;
const MAX_ATTACHMENTS = 4;
const MAX_ATTACHMENT_CHARS = 8 * 1024 * 1024;
const MAX_ATTACHMENT_TOTAL_CHARS = 16 * 1024 * 1024;
const MIN_INTERVAL_MINUTES = 5;
const OFFICE_STATE_FILE = "office-state.json";
const DAY_MS = 24 * 60 * 60 * 1000;
const FACE_SHAPES = new Set(["circle", "hexagon", "squircle", "triangle", "drop", "cloud"]);
const DEFAULT_FACE_SHAPE = "circle" as const;

interface OfficeHuddle {
	readonly id: string;
	readonly name: string;
	readonly members: string[];
	readonly createdAt: number;
	readonly pinned?: boolean;
}

/** The Things members the office routes use (owner-authenticated platform calls). */
interface OfficeThings {
	listWorkspaces(query: { includeArchived: boolean }, ctx: Ctx): Promise<WorkspaceRow[]>;
	listThings(query: { workspace: string; includeHidden: boolean }, ctx: Ctx): Promise<ThingRow[]>;
	createWorkspace(input: { kind: string; name: string; private: boolean; cwd: string }, ctx: Ctx): Promise<string>;
	createThing(input: { workspace: string; kind: string; name: string; data: string }, ctx: Ctx): Promise<string>;
	updateThing(input: { id: string; name: string; data: string }, ctx: Ctx): Promise<boolean>;
	deleteThing(input: { id: string }, ctx: Ctx): Promise<boolean>;
}

interface OfficeStateFile {
	version: number;
	huddles: Record<string, OfficeHuddleData>;
}

function route(
	handler: (request: Parameters<HttpRoute>[0], ctx: Ctx) => Promise<HttpResponse>,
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

function optionalString(body: Record<string, unknown>, key: string): string | undefined {
	const value = body[key];
	if (value === undefined || value === null) return undefined;
	if (typeof value !== "string") throw new Error(`${key} must be a string`);
	return value;
}

function trimmedOrUndefined(value: string | undefined): string | undefined {
	const trimmed = value?.trim() ?? "";
	return trimmed === "" ? undefined : trimmed;
}

function rawOf(row: ThingRow): Record<string, unknown> {
	try {
		const parsed: unknown = JSON.parse(row.data);
		if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
			return parsed as Record<string, unknown>;
		}
	} catch {
		// A malformed record maps to defaults.
	}
	return {};
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
	const value = record[key];
	return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function faceOf(value: unknown): OfficeFace {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return { shape: DEFAULT_FACE_SHAPE };
	const raw = value as Record<string, unknown>;
	const shape = typeof raw.shape === "string" && FACE_SHAPES.has(raw.shape) ? raw.shape : DEFAULT_FACE_SHAPE;
	return {
		shape: shape as OfficeFace["shape"],
		...(typeof raw.color === "string" && raw.color !== "" ? { color: raw.color } : {}),
		...(typeof raw.image === "string" && raw.image !== "" ? { image: raw.image } : {}),
	};
}

function faceInput(value: unknown): Partial<OfficeFace> | undefined {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
	const raw = value as Record<string, unknown>;
	const shape = typeof raw.shape === "string" && FACE_SHAPES.has(raw.shape) ? (raw.shape as OfficeFace["shape"]) : undefined;
	return {
		...(shape === undefined ? {} : { shape }),
		...(typeof raw.color === "string" && raw.color !== "" ? { color: raw.color } : {}),
		...(typeof raw.image === "string" && raw.image !== "" ? { image: raw.image } : {}),
	};
}

function sessionsOf(value: unknown): Record<string, string> {
	const sessions: Record<string, string> = {};
	if (value === null || typeof value !== "object" || Array.isArray(value)) return sessions;
	for (const [cwd, path] of Object.entries(value as Record<string, unknown>)) {
		if (typeof path === "string") sessions[cwd] = path;
	}
	return sessions;
}

// ---------------------------------------------------------------------------------------------------------------
// Thing record mapping.
// ---------------------------------------------------------------------------------------------------------------

function coworkerFromRow(row: ThingRow): OfficeCoworker {
	const raw = rawOf(row);
	const name = stringField(raw, "name") ?? row.name;
	return {
		id: stringField(raw, "id") ?? row.id,
		name,
		handle: stringField(raw, "handle") ?? handleFromName(name),
		...(stringField(raw, "title") === undefined ? {} : { title: stringField(raw, "title") }),
		...(stringField(raw, "description") === undefined ? {} : { description: stringField(raw, "description") }),
		soul: typeof raw.soul === "string" ? raw.soul : "",
		face: faceOf(raw.face),
		...(stringField(raw, "model") === undefined ? {} : { model: stringField(raw, "model") }),
		...(stringField(raw, "voice") === undefined ? {} : { voice: stringField(raw, "voice") }),
		autonomy: raw.autonomy === "auto" ? "auto" : "supervised",
		createdAt: typeof raw.createdAt === "number" ? raw.createdAt : row.createdAt,
		sessions: sessionsOf(raw.sessions),
		...(raw.hidden === true ? { hidden: true } : {}),
	};
}

function huddleFromRow(row: ThingRow): OfficeHuddle {
	const raw = rawOf(row);
	const members = Array.isArray(raw.members)
		? raw.members.filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "")
		: [];
	return {
		id: stringField(raw, "id") ?? row.id,
		name: stringField(raw, "name") ?? row.name,
		members: [...new Set(members)],
		createdAt: typeof raw.createdAt === "number" ? raw.createdAt : row.createdAt,
		...(raw.pinned === true ? { pinned: true } : {}),
	};
}

function scheduleOf(value: unknown): OfficeErrandSchedule {
	if (value !== null && typeof value === "object" && !Array.isArray(value)) {
		const raw = value as Record<string, unknown>;
		if (raw.kind === "every" && typeof raw.minutes === "number" && Number.isFinite(raw.minutes)) {
			return { kind: "every", minutes: Math.max(MIN_INTERVAL_MINUTES, Math.floor(raw.minutes)) };
		}
		if (raw.kind === "daily" && typeof raw.time === "string") return { kind: "daily", time: raw.time };
		if (raw.kind === "once" && typeof raw.at === "number" && Number.isFinite(raw.at)) {
			return { kind: "once", at: raw.at };
		}
	}
	return { kind: "every", minutes: 60 };
}

function errandFromRow(row: ThingRow): OfficeErrand {
	const raw = rawOf(row);
	const coworkerId = stringField(raw, "coworkerId") ?? "";
	const delivery = raw.delivery === "huddle" ? "huddle" : "dm";
	const lastStatus = raw.lastStatus === "ok" || raw.lastStatus === "error" || raw.lastStatus === "timeout"
		? raw.lastStatus
		: undefined;
	return {
		id: stringField(raw, "id") ?? row.id,
		coworkerId,
		name: stringField(raw, "name") ?? row.name,
		prompt: typeof raw.prompt === "string" ? raw.prompt : "",
		schedule: scheduleOf(raw.schedule),
		continuity: raw.continuity !== false,
		delivery,
		...(delivery === "huddle" && stringField(raw, "huddleId") !== undefined
			? { huddleId: stringField(raw, "huddleId") }
			: {}),
		enabled: raw.enabled !== false,
		createdAt: typeof raw.createdAt === "number" ? raw.createdAt : row.createdAt,
		...(typeof raw.lastRunAt === "number" ? { lastRunAt: raw.lastRunAt } : {}),
		...(lastStatus === undefined ? {} : { lastStatus }),
		...(typeof raw.lastError === "string" ? { lastError: raw.lastError } : {}),
		...(typeof raw.nextRunAt === "number" ? { nextRunAt: raw.nextRunAt } : {}),
	};
}

/** First fire strictly after `from`, or undefined for a spent one-shot. */
function nextRunAt(schedule: OfficeErrandSchedule, from: number): number | undefined {
	if (schedule.kind === "once") return schedule.at > from ? schedule.at : undefined;
	if (schedule.kind === "every") {
		return from + Math.max(MIN_INTERVAL_MINUTES, Math.floor(schedule.minutes)) * 60_000;
	}
	if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.time)) return undefined;
	const [hourText, minuteText] = schedule.time.split(":");
	const fire = new Date(from);
	fire.setHours(Number.parseInt(hourText ?? "0", 10), Number.parseInt(minuteText ?? "0", 10), 0, 0);
	if (fire.getTime() <= from) fire.setTime(fire.getTime() + DAY_MS);
	return fire.getTime();
}

async function allThings(
	things: OfficeThings,
	ctx: Ctx,
): Promise<{
	readonly coworkers: { readonly row: ThingRow; readonly coworker: OfficeCoworker }[];
	readonly huddles: { readonly row: ThingRow; readonly huddle: OfficeHuddle }[];
	readonly errands: { readonly row: ThingRow; readonly errand: OfficeErrand }[];
}> {
	const coworkers: { row: ThingRow; coworker: OfficeCoworker }[] = [];
	const huddles: { row: ThingRow; huddle: OfficeHuddle }[] = [];
	const errands: { row: ThingRow; errand: OfficeErrand }[] = [];
	for (const workspace of await things.listWorkspaces({ includeArchived: true }, ctx)) {
		const rows = await things.listThings({ workspace: workspace.id, includeHidden: true }, ctx).catch(() => []);
		for (const row of rows) {
			if (row.kind === COWORKER_KIND) coworkers.push({ row, coworker: coworkerFromRow(row) });
			else if (row.kind === HUDDLE_KIND) huddles.push({ row, huddle: huddleFromRow(row) });
			else if (row.kind === ERRAND_KIND) errands.push({ row, errand: errandFromRow(row) });
		}
	}
	return { coworkers, huddles, errands };
}

/** The Office workspace (`cwd` "" project workspace named Office); created on first write. */
async function ensureOfficeWorkspace(things: OfficeThings, ctx: Ctx): Promise<string> {
	const workspaces = await things.listWorkspaces({ includeArchived: true }, ctx);
	for (const workspace of workspaces) {
		if (workspace.kind === "acoder.coding.project" && (workspace.cwd ?? "") === "" && workspace.name === "Office") {
			return workspace.id;
		}
	}
	for (const workspace of workspaces) {
		if (workspace.kind === "acoder.coding.project" && (workspace.cwd ?? "") === "" && workspace.name !== "Config") {
			return workspace.id;
		}
	}
	return await things.createWorkspace(
		{ kind: "acoder.coding.project", name: "Office", private: false, cwd: "" },
		ctx,
	);
}

// ---------------------------------------------------------------------------------------------------------------
// Room log persistence (`<dataDir>/office-state.json`).
// ---------------------------------------------------------------------------------------------------------------

function statePath(dataDir: string): string {
	return join(dataDir, OFFICE_STATE_FILE);
}

function emptyHuddleData(): OfficeHuddleData {
	return { epoch: 0, log: [], watermarks: {}, holds: {}, speakerCursor: 0 };
}

function isMessage(value: unknown): value is OfficeMessage {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
	const raw = value as Record<string, unknown>;
	if (typeof raw.id !== "string" || typeof raw.at !== "number" || typeof raw.text !== "string") return false;
	const from = raw.from;
	if (from === null || typeof from !== "object" || Array.isArray(from)) return false;
	const author = from as Record<string, unknown>;
	return (author.kind === "user" || author.kind === "coworker" || author.kind === "system") && typeof author.name === "string";
}

function numberMap(value: unknown): Record<string, number> {
	const out: Record<string, number> = {};
	if (value === null || typeof value !== "object" || Array.isArray(value)) return out;
	for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
		if (typeof entry === "number" && Number.isFinite(entry)) out[key] = entry;
	}
	return out;
}

function normalizeHuddleData(value: unknown): OfficeHuddleData {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return emptyHuddleData();
	const raw = value as Record<string, unknown>;
	const runningRaw = raw.running;
	const running =
		runningRaw !== null && typeof runningRaw === "object" && !Array.isArray(runningRaw)
			? (() => {
					const entry = runningRaw as Record<string, unknown>;
					if (typeof entry.startedAt !== "number" || typeof entry.thread !== "number") return undefined;
					return {
						startedAt: entry.startedAt,
						thread: entry.thread,
						...(typeof entry.current === "string" ? { current: entry.current } : {}),
					};
				})()
			: undefined;
	return {
		epoch: typeof raw.epoch === "number" ? raw.epoch : 0,
		log: Array.isArray(raw.log) ? raw.log.filter(isMessage) : [],
		watermarks: numberMap(raw.watermarks),
		holds: numberMap(raw.holds),
		...(running === undefined ? {} : { running }),
		...(typeof raw.speakerCursor === "number" ? { speakerCursor: raw.speakerCursor } : {}),
	};
}

function trimLog(data: OfficeHuddleData): void {
	const overflow = data.log.length - MAX_LOG_MESSAGES;
	if (overflow <= 0) return;
	data.log = data.log.slice(overflow);
	for (const key of Object.keys(data.watermarks)) {
		data.watermarks[key] = Math.max(0, (data.watermarks[key] ?? 0) - overflow);
	}
	for (const marker of Object.values(data.stranded ?? {})) {
		marker.before = Math.max(0, marker.before - overflow);
	}
}

async function loadStateFile(dataDir: string): Promise<OfficeStateFile> {
	let parsed: unknown;
	try {
		parsed = JSON.parse(await readFile(statePath(dataDir), "utf8"));
	} catch {
		return { version: 1, huddles: {} };
	}
	const raw = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
		? (parsed as Record<string, unknown>)
		: {};
	const huddles: Record<string, OfficeHuddleData> = {};
	const stored = raw.huddles;
	if (stored !== null && typeof stored === "object" && !Array.isArray(stored)) {
		for (const [id, data] of Object.entries(stored as Record<string, unknown>)) {
			huddles[id] = normalizeHuddleData(data);
		}
	}
	return { version: 1, huddles };
}

async function saveStateFile(dataDir: string, state: OfficeStateFile): Promise<void> {
	const path = statePath(dataDir);
	await mkdir(dirname(path), { recursive: true });
	const temp = `${path}.${process.pid}.tmp`;
	await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
	await rename(temp, path);
}

const stateQueues = new Map<string, Promise<void>>();

async function mutateState<T>(dataDir: string, mutate: (state: OfficeStateFile) => T | Promise<T>): Promise<T> {
	const path = statePath(dataDir);
	const previous = stateQueues.get(path) ?? Promise.resolve();
	const run = previous.then(async () => {
		const state = await loadStateFile(dataDir);
		const result = await mutate(state);
		await saveStateFile(dataDir, state);
		return result;
	});
	const queued = run.then(
		() => undefined,
		() => undefined,
	);
	stateQueues.set(path, queued);
	try {
		return await run;
	} finally {
		if (stateQueues.get(path) === queued) stateQueues.delete(path);
	}
}

async function readState(dataDir: string): Promise<OfficeStateFile> {
	const pending = stateQueues.get(statePath(dataDir));
	if (pending !== undefined) await pending;
	return await loadStateFile(dataDir);
}

function mintMessageId(): string {
	return `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function payloadOf(huddleId: string, data: OfficeHuddleData): OfficeHuddlePayload {
	return { huddleId, data, working: {} };
}

function roomOf(state: OfficeStateFile, huddleId: string): OfficeHuddleData {
	return state.huddles[huddleId] ?? emptyHuddleData();
}

// ---------------------------------------------------------------------------------------------------------------
// Rosters, snapshots, search and stats.
// ---------------------------------------------------------------------------------------------------------------

async function buildSnapshot(things: OfficeThings, ctx: Ctx, dataDir: string): Promise<OfficeSnapshot> {
	const { coworkers, huddles, errands } = await allThings(things, ctx);
	const state = await readState(dataDir);
	const roster = coworkers.map((entry) => entry.coworker).sort((a, b) => a.createdAt - b.createdAt || a.name.localeCompare(b.name));
	const statuses: OfficeSnapshot["statuses"] = {};
	for (const coworker of roster) statuses[coworker.id] = { working: false, needsInput: false };

	const summaries = new Map<string, OfficeHuddleSummary>();
	for (const entry of huddles) {
		const data = state.huddles[entry.huddle.id];
		const last = data?.log[data.log.length - 1];
		summaries.set(entry.huddle.id, {
			id: entry.huddle.id,
			name: entry.huddle.name,
			members: entry.huddle.members,
			...(entry.huddle.pinned === true ? { pinned: true } : {}),
			...(last === undefined ? {} : { preview: last.text.slice(0, 120), lastActive: last.at }),
		});
	}
	// Every coworker has a DM room (`dm:<id>`); keep its display name in sync with the roster.
	for (const coworker of roster) {
		const dmId = `dm:${coworker.id}`;
		const existing = summaries.get(dmId);
		if (existing !== undefined) {
			summaries.set(dmId, { ...existing, name: coworker.name, members: [coworker.id] });
			continue;
		}
		const last = state.huddles[dmId]?.log.at(-1);
		summaries.set(dmId, {
			id: dmId,
			name: coworker.name,
			members: [coworker.id],
			...(last === undefined ? {} : { preview: last.text.slice(0, 120), lastActive: last.at }),
		});
	}

	return {
		coworkers: roster,
		statuses,
		huddles: [...summaries.values()],
		errands: errands.map((entry) => entry.errand).sort((a, b) => a.createdAt - b.createdAt),
		pendingPrompts: [],
	};
}

async function searchRooms(
	things: OfficeThings,
	ctx: Ctx,
	dataDir: string,
	query: string,
	limit: number,
): Promise<OfficeSearchHit[]> {
	const needle = query.trim().toLowerCase();
	if (needle === "") return [];
	const { coworkers, huddles } = await allThings(things, ctx);
	const state = await readState(dataDir);
	const titles = new Map<string, string>();
	for (const entry of huddles) titles.set(entry.huddle.id, entry.huddle.name);
	for (const entry of coworkers) {
		const dmId = `dm:${entry.coworker.id}`;
		if (!titles.has(dmId)) titles.set(dmId, entry.coworker.name);
	}
	const hits: OfficeSearchHit[] = [];
	for (const [huddleId, title] of titles) {
		const log = state.huddles[huddleId]?.log ?? [];
		const lastAt = log[log.length - 1]?.at ?? 0;
		if (title.toLowerCase().includes(needle)) {
			hits.push({ huddleId, title, snippet: "Room name", author: "Room", at: lastAt });
		}
		for (const message of log) {
			const index = message.text.toLowerCase().indexOf(needle);
			if (index < 0) continue;
			const start = Math.max(0, index - 36);
			const end = Math.min(message.text.length, index + needle.length + 60);
			const snippet = `${start > 0 ? "…" : ""}${message.text.slice(start, end).replace(/\s+/g, " ").trim()}${end < message.text.length ? "…" : ""}`;
			hits.push({
				huddleId,
				title,
				snippet,
				author: message.from.kind === "user" ? "You" : message.from.name,
				messageId: message.id,
				at: message.at,
			});
		}
	}
	hits.sort((a, b) => b.at - a.at);
	return hits.slice(0, limit);
}

function usageTokens(usage: unknown): number {
	if (usage === null || typeof usage !== "object") return 0;
	const value = usage as Record<string, unknown>;
	const number = (entry: unknown): number => (typeof entry === "number" && Number.isFinite(entry) ? entry : 0);
	return number(value.input) + number(value.output) + number(value.cacheRead) + number(value.cacheWrite);
}

/** Session stats for the coworker detail view, read from the coworker's session JSONL files. */
async function summarizeSessionFile(path: string, cwd: string): Promise<OfficeCoworkerSession | undefined> {
	let text: string;
	try {
		text = await readFile(path, "utf8");
	} catch {
		return undefined;
	}
	let turns = 0;
	let tokens = 0;
	let messageCount = 0;
	let lastActivity = 0;
	let name: string | undefined;
	for (const line of text.split("\n")) {
		const trimmed = line.trim();
		if (trimmed === "") continue;
		let entry: unknown;
		try {
			entry = JSON.parse(trimmed);
		} catch {
			continue;
		}
		if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
		const record = entry as Record<string, unknown>;
		if (typeof record.timestamp === "string") {
			const at = Date.parse(record.timestamp);
			if (Number.isFinite(at)) lastActivity = Math.max(lastActivity, at);
		}
		if (record.type === "session_info" && stringField(record, "name") !== undefined) name = stringField(record, "name");
		if (record.type !== "message") continue;
		const message = record.message;
		if (message === null || typeof message !== "object" || Array.isArray(message)) continue;
		messageCount += 1;
		const role = (message as Record<string, unknown>).role;
		if (role === "user") turns += 1;
		if (role === "assistant") tokens += usageTokens((message as Record<string, unknown>).usage);
	}
	return {
		path,
		cwd,
		...(name === undefined ? {} : { name }),
		messageCount,
		turns,
		tokens,
		lastActivity,
	};
}

async function coworkerDetailsOf(coworker: OfficeCoworker): Promise<OfficeCoworkerDetails> {
	const sessions: OfficeCoworkerSession[] = [];
	for (const [cwd, path] of Object.entries(coworker.sessions)) {
		const summary = await summarizeSessionFile(path, cwd);
		if (summary !== undefined) sessions.push(summary);
	}
	sessions.sort((a, b) => b.lastActivity - a.lastActivity);
	const totals = sessions.reduce(
		(acc, entry) => ({
			sessions: acc.sessions + 1,
			turns: acc.turns + entry.turns,
			tokens: acc.tokens + entry.tokens,
			lastActivity: Math.max(acc.lastActivity, entry.lastActivity),
		}),
		{ sessions: 0, turns: 0, tokens: 0, lastActivity: 0 },
	);
	return { coworkerId: coworker.id, name: coworker.name, handle: coworker.handle, sessions, totals };
}

// ---------------------------------------------------------------------------------------------------------------
// Speech proxy (OpenAI-compatible STT/TTS; bypasses webview CORS without native IPC).
// ---------------------------------------------------------------------------------------------------------------

interface SpeechSettings {
	readonly sttBaseUrl: string;
	readonly sttApiKey: string;
	readonly sttModel: string;
	readonly ttsBaseUrl: string;
	readonly ttsApiKey: string;
	readonly ttsModel: string;
	readonly ttsVoice: string;
}

function speechSettingsOf(value: unknown): SpeechSettings {
	const raw = value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
	const text = (key: string): string => (typeof raw[key] === "string" ? (raw[key] as string) : "");
	return {
		sttBaseUrl: text("sttBaseUrl"),
		sttApiKey: text("sttApiKey"),
		sttModel: text("sttModel"),
		ttsBaseUrl: text("ttsBaseUrl"),
		ttsApiKey: text("ttsApiKey"),
		ttsModel: text("ttsModel"),
		ttsVoice: text("ttsVoice"),
	};
}

/** Read the shared voice-settings file the Voice plugin writes (`<dataDir>/voice-settings.json`). */
async function voiceSpeechSettings(dataDir: string): Promise<SpeechSettings> {
	let text = (key: string): string => "";
	try {
		const parsed: unknown = JSON.parse(await readFile(join(dataDir, "voice-settings.json"), "utf8"));
		if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
			const stored = (parsed as { readonly settings?: unknown }).settings;
			if (stored !== null && typeof stored === "object" && !Array.isArray(stored)) {
				const record = stored as Record<string, unknown>;
				text = (key: string): string => (typeof record[key] === "string" ? (record[key] as string) : "");
			}
		}
	} catch {
		// Settings file missing: endpoints stay unconfigured.
	}
	return {
		sttBaseUrl: text("voiceSttBaseUrl"),
		sttApiKey: text("voiceSttApiKey"),
		sttModel: text("voiceSttModel"),
		ttsBaseUrl: text("voiceTtsBaseUrl"),
		ttsApiKey: text("voiceTtsApiKey"),
		ttsModel: text("voiceTtsModel"),
		ttsVoice: text("voiceTtsVoice"),
	};
}

/** Normalize a user base URL to end with `/v1` (no trailing slash). */
function normalizeBaseUrl(raw: string): string {
	let url = raw.trim().replace(/\/+$/, "");
	if (url === "") throw new Error("Speech endpoint base URL is not configured");
	url = url.replace(/\/audio\/(speech|transcriptions)$/i, "");
	if (!/\/v1$/i.test(url)) url = `${url}/v1`;
	return url;
}

function bearer(apiKey: string): Record<string, string> {
	const key = apiKey.trim();
	return key === "" ? {} : { authorization: `Bearer ${key}` };
}

async function transcribeAudio(audio: string, mimeType: string, settings: SpeechSettings): Promise<string> {
	const base = normalizeBaseUrl(settings.sttBaseUrl);
	const bytes = Uint8Array.from(Buffer.from(audio.trim(), "base64"));
	const extension = mimeType.includes("webm")
		? "webm"
		: mimeType.includes("ogg")
			? "ogg"
			: mimeType.includes("wav")
				? "wav"
				: "bin";
	const form = new FormData();
	form.append("model", settings.sttModel.trim() === "" ? "whisper-1" : settings.sttModel.trim());
	form.append("response_format", "json");
	form.append("file", new Blob([bytes], { type: mimeType === "" ? "application/octet-stream" : mimeType }), `recording.${extension}`);
	const response = await fetch(`${base}/audio/transcriptions`, {
		method: "POST",
		headers: bearer(settings.sttApiKey),
		body: form,
	});
	const text = await response.text();
	if (!response.ok) throw new Error(`Transcription failed: ${response.status} ${text}`);
	try {
		const parsed: unknown = JSON.parse(text);
		if (parsed !== null && typeof parsed === "object" && typeof (parsed as { text?: unknown }).text === "string") {
			return (parsed as { text: string }).text;
		}
	} catch {
		// Plain-text responses are accepted as-is.
	}
	return text;
}

async function synthesizeSpeech(text: string, settings: SpeechSettings): Promise<string> {
	const base = normalizeBaseUrl(settings.ttsBaseUrl);
	if (text.trim() === "") throw new Error("Nothing to synthesize");
	const response = await fetch(`${base}/audio/speech`, {
		method: "POST",
		headers: { "content-type": "application/json", ...bearer(settings.ttsApiKey) },
		body: JSON.stringify({
			model: settings.ttsModel.trim() === "" ? "gpt-4o-mini-tts" : settings.ttsModel.trim(),
			input: text,
			voice: settings.ttsVoice.trim() === "" ? "alloy" : settings.ttsVoice.trim(),
			response_format: "mp3",
			speed: 1,
		}),
	});
	if (!response.ok) {
		throw new Error(`Speech synthesis failed: ${response.status} ${await response.text()}`);
	}
	return Buffer.from(await response.arrayBuffer()).toString("base64");
}

// ---------------------------------------------------------------------------------------------------------------
// Routes.
// ---------------------------------------------------------------------------------------------------------------

export default defineFacet((_host, self) => {
	self.contribute(Http, {
		routes: {
			"GET /api/office/models": route(async () => {
				const models = await listAvailableModels();
				return { kind: "json", value: { models } as unknown as JsonValue };
			}),
			"GET /api/office/snapshot": route(async (_request, ctx) => {
				const things = await ctx.get(Things, {});
				try {
					const info = await ctx.get(AppInfo, {});
					const snapshot = await buildSnapshot(things, ctx, info.dataDir.value);
					return { kind: "json", value: { snapshot } as unknown as JsonValue };
				} finally {
					things.release();
				}
			}),
			"GET /api/office/coworkers/:id/details": route(async (request, ctx) => {
				const id = request.params.id ?? "";
				const things = await ctx.get(Things, {});
				try {
					const { coworkers } = await allThings(things, ctx);
					const entry = coworkers.find((candidate) => candidate.coworker.id === id);
					if (entry === undefined) throw new Error("coworker not found");
					const details = await coworkerDetailsOf(entry.coworker);
					return { kind: "json", value: { details } as unknown as JsonValue };
				} finally {
					things.release();
				}
			}),
			"POST /api/office/coworkers": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const input = body.coworker === undefined ? body : bodyObject(body.coworker);
				const things = await ctx.get(Things, {});
				try {
					const { coworkers } = await allThings(things, ctx);
					const roster = coworkers.map((entry) => entry.coworker);
					const id = optionalString(input, "id");
					const nameInput = trimmedOrUndefined(optionalString(input, "name"));
					const title = trimmedOrUndefined(optionalString(input, "title"));
					const description = trimmedOrUndefined(optionalString(input, "description"));
					const model = trimmedOrUndefined(optionalString(input, "model"));
					const voice = trimmedOrUndefined(optionalString(input, "voice"));
					const soulInput = optionalString(input, "soul");
					const keepSoul = input.keepSoul === true;
					const autonomyInput = optionalString(input, "autonomy");
					const face = faceInput(input.face);

					if (id !== undefined && id !== "") {
						const existing = coworkers.find((entry) => entry.coworker.id === id);
						if (existing === undefined) throw new Error("coworker not found");
						const current = existing.coworker;
						const name = nameInput ?? current.name;
						const handle = name === current.name ? current.handle : handleFromName(name);
						if (handle !== current.handle && roster.some((c) => c.handle === handle && c.id !== id)) {
							throw new Error(`A coworker named "${name}" already exists`);
						}
						const next: OfficeCoworker = {
							...current,
							name,
							handle,
							soul: current.soul,
							face: {
								shape: face?.shape ?? current.face.shape,
								...(face?.color === undefined ? {} : { color: face.color }),
								...(face?.image === undefined ? {} : { image: face.image }),
							},
							autonomy:
								autonomyInput === "auto" || autonomyInput === "supervised" ? autonomyInput : current.autonomy,
						};
						const withOptional = { ...next } as OfficeCoworker & { title?: string };
						withOptional.title = title;
						withOptional.description = description;
						withOptional.model = model;
						withOptional.voice = voice;
						if (!keepSoul) {
							withOptional.soul = composeSoul({
								name,
								title: title,
								description,
								handle,
								roster,
								customSoul: soulInput,
							});
						}
						await things.updateThing(
							{ id: existing.row.id, name: withOptional.name, data: JSON.stringify(withOptional) },
							ctx,
						);
						return { kind: "json", value: { coworker: withOptional } as unknown as JsonValue };
					}

					const name = nameInput ?? "";
					if (name === "") throw new Error("Name is required");
					const handle = handleFromName(name);
					if (roster.some((c) => c.handle === handle)) {
						throw new Error(`A coworker named "${name}" already exists`);
					}
					const now = Date.now();
					const titleValue = title;
					const coworker: OfficeCoworker = {
						id: randomUUID(),
						name,
						handle,
						...(titleValue === undefined ? {} : { title: titleValue }),
						...(description === undefined ? {} : { description }),
						soul: composeSoul({ name, title: titleValue, description, handle, roster, customSoul: soulInput }),
						face: {
							shape: face?.shape ?? DEFAULT_FACE_SHAPE,
							...(face?.color === undefined ? {} : { color: face.color }),
							...(face?.image === undefined ? {} : { image: face.image }),
						},
						...(model === undefined ? {} : { model }),
						...(voice === undefined ? {} : { voice }),
						autonomy: autonomyInput === "auto" ? "auto" : "supervised",
						createdAt: now,
						sessions: {},
					};
					const workspace = await ensureOfficeWorkspace(things, ctx);
					await things.createThing(
						{ workspace, kind: COWORKER_KIND, name: coworker.name, data: JSON.stringify(coworker) },
						ctx,
					);
					// Seed the DM huddle so the roster shows a chat target immediately.
					const dmId = `dm:${coworker.id}`;
					await things.createThing(
						{
							workspace,
							kind: HUDDLE_KIND,
							name: coworker.name,
							data: JSON.stringify({ id: dmId, name: coworker.name, members: [coworker.id], createdAt: now }),
						},
						ctx,
					);
					return { kind: "json", value: { coworker } as unknown as JsonValue };
				} finally {
					things.release();
				}
			}),
			"DELETE /api/office/coworkers/:id": route(async (request, ctx) => {
				const id = request.params.id ?? "";
				const things = await ctx.get(Things, {});
				try {
					const { coworkers, huddles } = await allThings(things, ctx);
					const entry = coworkers.find((candidate) => candidate.coworker.id === id);
					if (entry === undefined) throw new Error("coworker not found");
					await things.deleteThing({ id: entry.row.id }, ctx);
					const dmId = `dm:${id}`;
					for (const huddleEntry of huddles) {
						if (huddleEntry.huddle.id === dmId) {
							await things.deleteThing({ id: huddleEntry.row.id }, ctx);
							continue;
						}
						if (!huddleEntry.huddle.members.includes(id)) continue;
						const next: OfficeHuddle = {
							...huddleEntry.huddle,
							members: huddleEntry.huddle.members.filter((member) => member !== id),
						};
						await things.updateThing(
							{ id: huddleEntry.row.id, name: next.name, data: JSON.stringify(next) },
							ctx,
						);
					}
					const info = await ctx.get(AppInfo, {});
					await mutateState(info.dataDir.value, (state) => {
						delete state.huddles[dmId];
					});
					return { kind: "json", value: { ok: true } };
				} finally {
					things.release();
				}
			}),
			"POST /api/office/huddles": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const input = body.huddle === undefined ? body : bodyObject(body.huddle);
				const id = optionalString(input, "id");
				const name = trimmedOrUndefined(optionalString(input, "name"));
				const membersRaw = input.members;
				if (!Array.isArray(membersRaw)) throw new Error("members must be an array");
				const members = [
					...new Set(membersRaw.filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "")),
				];
				if (members.length === 0) throw new Error("Pick at least one coworker");
				if (members.length > MAX_HUDDLE_MEMBERS) {
					throw new Error(`A huddle can seat at most ${MAX_HUDDLE_MEMBERS} coworkers`);
				}
				const things = await ctx.get(Things, {});
				try {
					const { huddles } = await allThings(things, ctx);
					if (id !== undefined && id !== "") {
						const existing = huddles.find((entry) => entry.huddle.id === id);
						if (existing === undefined) throw new Error("huddle not found");
						const next: OfficeHuddle = { ...existing.huddle, name: name ?? existing.huddle.name, members };
						await things.updateThing(
							{ id: existing.row.id, name: next.name, data: JSON.stringify(next) },
							ctx,
						);
						return { kind: "json", value: { huddleId: id } as unknown as JsonValue };
					}
					if (name === undefined) throw new Error("Name is required");
					const huddle: OfficeHuddle = { id: randomUUID(), name, members, createdAt: Date.now() };
					const workspace = await ensureOfficeWorkspace(things, ctx);
					await things.createThing(
						{ workspace, kind: HUDDLE_KIND, name: huddle.name, data: JSON.stringify(huddle) },
						ctx,
					);
					return { kind: "json", value: { huddleId: huddle.id } as unknown as JsonValue };
				} finally {
					things.release();
				}
			}),
			"DELETE /api/office/huddles/:id": route(async (request, ctx) => {
				const id = request.params.id ?? "";
				const things = await ctx.get(Things, {});
				try {
					const { huddles } = await allThings(things, ctx);
					const entry = huddles.find((candidate) => candidate.huddle.id === id);
					if (entry === undefined) throw new Error("huddle not found");
					await things.deleteThing({ id: entry.row.id }, ctx);
					const info = await ctx.get(AppInfo, {});
					await mutateState(info.dataDir.value, (state) => {
						delete state.huddles[id];
					});
					return { kind: "json", value: { ok: true } };
				} finally {
					things.release();
				}
			}),
			"GET /api/office/huddles/:id": route(async (request, ctx) => {
				const id = request.params.id ?? "";
				const things = await ctx.get(Things, {});
				try {
					const room = await resolveRoom(things, ctx, id);
					if (room === undefined) return { kind: "json", value: { payload: null } as unknown as JsonValue };
					const info = await ctx.get(AppInfo, {});
					const state = await readState(info.dataDir.value);
					return {
						kind: "json",
						value: { payload: payloadOf(id, roomOf(state, id)) } as unknown as JsonValue,
					};
				} finally {
					things.release();
				}
			}),
			"POST /api/office/huddles/:id/messages": route(async (request, ctx) => {
				const id = request.params.id ?? "";
				const body = bodyObject(await request.json());
				const text = (optionalString(body, "text") ?? "").trim();
				const images = attachmentsOf(body.images);
				if (text === "" && images.length === 0) throw new Error("Message is empty");
				const things = await ctx.get(Things, {});
				try {
					const room = await resolveRoom(things, ctx, id);
					if (room === undefined) throw new Error("huddle not found");
					const message: OfficeMessage = {
						id: mintMessageId(),
						at: Date.now(),
						from: { kind: "user", name: "User" },
						text,
						...(images.length === 0 ? {} : { images }),
					};
					const info = await ctx.get(AppInfo, {});
					const payload = await mutateState(info.dataDir.value, (state) => {
						const data = roomOf(state, id);
						data.log.push(message);
						data.epoch += 1;
						trimLog(data);
						state.huddles[id] = data;
						return payloadOf(id, data);
					});
					return { kind: "json", value: { message, payload } as unknown as JsonValue };
				} finally {
					things.release();
				}
			}),
			"POST /api/office/huddles/:id/stop": route(async (request, ctx) => {
				const id = request.params.id ?? "";
				const things = await ctx.get(Things, {});
				try {
					const room = await resolveRoom(things, ctx, id);
					if (room === undefined) throw new Error("huddle not found");
					const info = await ctx.get(AppInfo, {});
					const payload = await mutateState(info.dataDir.value, (state) => {
						const data = roomOf(state, id);
						data.epoch += 1;
						const at = Date.now();
						for (const member of room.members) data.holds[member] = at;
						data.log.push({
							id: mintMessageId(),
							at,
							from: { kind: "system", name: "Office" },
							text: 'Stopped. Re-mention a coworker or say "@all resume" to bring them back.',
						});
						trimLog(data);
						state.huddles[id] = data;
						return payloadOf(id, data);
					});
					return { kind: "json", value: { payload } as unknown as JsonValue };
				} finally {
					things.release();
				}
			}),
			"DELETE /api/office/huddles/:id/messages/:messageId": route(async (request, ctx) => {
				const id = request.params.id ?? "";
				const messageId = request.params.messageId ?? "";
				const things = await ctx.get(Things, {});
				try {
					const room = await resolveRoom(things, ctx, id);
					if (room === undefined) throw new Error("huddle not found");
					const info = await ctx.get(AppInfo, {});
					const result = await mutateState(info.dataDir.value, (state) => {
						const data = roomOf(state, id);
						const index = data.log.findIndex((message) => message.id === messageId);
						if (index < 0) return { removed: false, payload: payloadOf(id, data) };
						if (data.log[index]?.from.kind !== "user") {
							throw new Error("Only your own messages can be deleted");
						}
						data.log.splice(index, 1);
						for (const key of Object.keys(data.watermarks)) {
							if ((data.watermarks[key] ?? 0) > index) {
								data.watermarks[key] = (data.watermarks[key] ?? 1) - 1;
							}
						}
						for (const marker of Object.values(data.stranded ?? {})) {
							if (marker.before > index) marker.before -= 1;
						}
						state.huddles[id] = data;
						return { removed: true, payload: payloadOf(id, data) };
					});
					return { kind: "json", value: result as unknown as JsonValue };
				} finally {
					things.release();
				}
			}),
			"POST /api/office/respond": route(async (request) => {
				const body = bodyObject(await request.json());
				const requestId = optionalString(body, "requestId") ?? "";
				if (requestId === "") throw new Error("requestId is required");
				// Supervised prompts live in an engine session; the platform office service holds none.
				return { kind: "json", value: { handled: false } };
			}),
			"GET /api/office/search": route(async (request, ctx) => {
				const query = request.query.get("q") ?? "";
				const rawLimit = request.query.get("limit");
				const parsedLimit = rawLimit === null ? 20 : Number.parseInt(rawLimit, 10);
				const limit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : 20;
				const things = await ctx.get(Things, {});
				try {
					const info = await ctx.get(AppInfo, {});
					const hits = await searchRooms(things, ctx, info.dataDir.value, query, limit);
					return { kind: "json", value: { hits } as unknown as JsonValue };
				} finally {
					things.release();
				}
			}),
			"POST /api/office/errands": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const input = body.errand === undefined ? body : bodyObject(body.errand);
				const things = await ctx.get(Things, {});
				try {
					const { errands } = await allThings(things, ctx);
					const id = optionalString(input, "id");
					const name = trimmedOrUndefined(optionalString(input, "name"));
					const prompt = trimmedOrUndefined(optionalString(input, "prompt"));
					const coworkerId = trimmedOrUndefined(optionalString(input, "coworkerId"));
					const scheduleInput = input.schedule;
					const schedule = scheduleInput === undefined ? undefined : scheduleOf(scheduleInput);
					const deliveryInput = optionalString(input, "delivery");
					const delivery = deliveryInput === "huddle" ? "huddle" : deliveryInput === "dm" ? "dm" : undefined;
					const huddleId = trimmedOrUndefined(optionalString(input, "huddleId"));
					const enabledInput = typeof input.enabled === "boolean" ? input.enabled : undefined;
					const now = Date.now();
					if (id !== undefined && id !== "") {
						const existing = errands.find((entry) => entry.errand.id === id);
						if (existing === undefined) throw new Error("errand not found");
						const current = existing.errand;
						const nextSchedule = schedule ?? current.schedule;
						const nextEnabled = enabledInput ?? current.enabled;
						const next: OfficeErrand = {
							...current,
							name: name ?? current.name,
							prompt: prompt ?? current.prompt,
							schedule: nextSchedule,
							continuity: typeof input.continuity === "boolean" ? input.continuity : current.continuity,
							delivery: delivery ?? current.delivery,
							enabled: nextEnabled,
						};
						const withHuddle = { ...next } as OfficeErrand & { huddleId?: string };
						withHuddle.huddleId = (delivery ?? current.delivery) === "huddle" ? huddleId : undefined;
						const nextRun = nextEnabled ? nextRunAt(nextSchedule, now) : undefined;
						const withRun = { ...withHuddle } as OfficeErrand & { nextRunAt?: number };
						withRun.nextRunAt = nextRun;
						await things.updateThing({ id: existing.row.id, name: withRun.name, data: JSON.stringify(withRun) }, ctx);
						return { kind: "json", value: { errand: withRun } as unknown as JsonValue };
					}
					if (name === undefined) throw new Error("Name is required");
					if (prompt === undefined) throw new Error("Prompt is required");
					if (coworkerId === undefined) throw new Error("coworkerId is required");
					const nextSchedule = schedule ?? { kind: "every" as const, minutes: 60 };
					const nextDelivery = delivery ?? "dm";
					const errand: OfficeErrand = {
						id: randomUUID(),
						coworkerId,
						name,
						prompt,
						schedule: nextSchedule,
						continuity: input.continuity !== false,
						delivery: nextDelivery,
						...(nextDelivery === "huddle" && huddleId !== undefined ? { huddleId } : {}),
						enabled: enabledInput ?? true,
						createdAt: now,
						nextRunAt: nextRunAt(nextSchedule, now),
					};
					const workspace = await ensureOfficeWorkspace(things, ctx);
					await things.createThing(
						{ workspace, kind: ERRAND_KIND, name: errand.name, data: JSON.stringify(errand) },
						ctx,
					);
					return { kind: "json", value: { errand } as unknown as JsonValue };
				} finally {
					things.release();
				}
			}),
			"DELETE /api/office/errands/:id": route(async (request, ctx) => {
				const id = request.params.id ?? "";
				const things = await ctx.get(Things, {});
				try {
					const { errands } = await allThings(things, ctx);
					const entry = errands.find((candidate) => candidate.errand.id === id);
					if (entry === undefined) throw new Error("errand not found");
					await things.deleteThing({ id: entry.row.id }, ctx);
					return { kind: "json", value: { ok: true } };
				} finally {
					things.release();
				}
			}),
			"POST /api/office/errands/:id/run": route(async (request, ctx) => {
				const id = request.params.id ?? "";
				const things = await ctx.get(Things, {});
				try {
					const { errands } = await allThings(things, ctx);
					const entry = errands.find((candidate) => candidate.errand.id === id);
					if (entry === undefined) throw new Error("errand not found");
					// Errand turns run in a coworker's engine session; without an attached engine the run is
					// recorded as failed so the roster shows why nothing happened.
					const now = Date.now();
					const next: OfficeErrand = {
						...entry.errand,
						lastRunAt: now,
						lastStatus: "error",
						lastError: "Errand runs need an A-Coder engine session attached to the platform server.",
						...(entry.errand.enabled
							? { nextRunAt: nextRunAt(entry.errand.schedule, now) }
							: entry.errand.nextRunAt === undefined
								? {}
								: { nextRunAt: entry.errand.nextRunAt }),
					};
					await things.updateThing({ id: entry.row.id, name: next.name, data: JSON.stringify(next) }, ctx);
					return { kind: "json", value: { ok: false, errand: next } as unknown as JsonValue };
				} finally {
					things.release();
				}
			}),
			"POST /api/office/voice/transcribe": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const audio = optionalString(body, "audio") ?? "";
				if (audio.trim() === "") throw new Error("audio is required");
				const mimeType = optionalString(body, "mimeType") ?? "audio/webm";
				const info = await ctx.get(AppInfo, {});
				const settings =
					body.settings === undefined
						? await voiceSpeechSettings(info.dataDir.value)
						: speechSettingsOf(body.settings);
				const text = await transcribeAudio(audio, mimeType, settings);
				return { kind: "json", value: { text } };
			}),
			"POST /api/office/voice/synthesize": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				const text = optionalString(body, "text") ?? "";
				if (text.trim() === "") throw new Error("text is required");
				const info = await ctx.get(AppInfo, {});
				const base =
					body.settings === undefined
						? await voiceSpeechSettings(info.dataDir.value)
						: speechSettingsOf(body.settings);
				const voiceOverride = optionalString(body, "ttsVoice");
				const settings =
					voiceOverride !== undefined && voiceOverride.trim() !== ""
						? { ...base, ttsVoice: voiceOverride.trim() }
						: base;
				const audio = await synthesizeSpeech(text, settings);
				return { kind: "json", value: { audio } };
			}),
		},
	});
});

/** Resolve a room id (a huddle thing, or a `dm:<coworkerId>` room for a roster coworker). */
async function resolveRoom(
	things: OfficeThings,
	ctx: Ctx,
	huddleId: string,
): Promise<{ readonly id: string; readonly members: string[] } | undefined> {
	const { coworkers, huddles } = await allThings(things, ctx);
	const huddle = huddles.find((entry) => entry.huddle.id === huddleId);
	if (huddle !== undefined) return { id: huddle.huddle.id, members: huddle.huddle.members };
	if (huddleId.startsWith("dm:")) {
		const coworkerId = huddleId.slice(3);
		const coworker = coworkers.find((entry) => entry.coworker.id === coworkerId);
		if (coworker !== undefined) return { id: huddleId, members: [coworkerId] };
	}
	return undefined;
}

function attachmentsOf(value: unknown): OfficeAttachment[] {
	if (value === undefined) return [];
	if (!Array.isArray(value)) throw new Error("images must be an array");
	if (value.length > MAX_ATTACHMENTS) {
		throw new Error(`At most ${MAX_ATTACHMENTS} attachments are allowed per message`);
	}
	const attachments: OfficeAttachment[] = [];
	let total = 0;
	for (const entry of value) {
		if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
			throw new Error("each attachment must be an object");
		}
		const raw = entry as Record<string, unknown>;
		if (typeof raw.name !== "string" || typeof raw.data !== "string") {
			throw new Error("each attachment needs a name and data");
		}
		if (raw.kind !== "image" && raw.kind !== "file") throw new Error("attachment kind must be image or file");
		if (raw.data.length > MAX_ATTACHMENT_CHARS) {
			throw new Error(`Attachment "${raw.name}" is too large`);
		}
		total += raw.data.length;
		attachments.push({ name: raw.name, kind: raw.kind, data: raw.data });
	}
	if (total > MAX_ATTACHMENT_TOTAL_CHARS) throw new Error("Attachments are too large for one message");
	return attachments;
}
