// The session plugin's worker facet: one session runtime per worker process, backed by the session's JSONL file in
// the server's data directory. Default mode wraps today's coding-agent AgentSession (legacy JSONL format). With
// `durable: true` the worker uses the Durable harness runner for the turns (mid-turn kill/resume), while still
// appending legacy JSONL message entries so transcript/list/desktop hydration stay compatible.

import { createHash, randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
	defineFacet,
	diffRevisions,
	SessionConversation,
	WorkerInfo,
	type ApprovalRow,
	type ChordContext,
	type JsonValue,
	type Op,
	type SessionEventRow,
	type SessionLive,
	type SessionAttachment,
	type SessionTasksSnapshot,
	type TranscriptMessage,
	type WatchCall,
	type WatchEnd,
} from "@earendil-works/a-coder-platform/v1";
import {
	BACKGROUND_CONTEXT,
	openNodeSqliteDatabase,
	openStore,
	privateStore,
	sqliteBackend,
	type Store,
} from "@earendil-works/a-coder-platform/v1/worker";
import {
	createModels,
	fauxAssistantMessage,
	fauxProvider as createFauxHandle,
	type FauxProviderHandle,
	type Models,
} from "@earendil-works/pi-ai";
import {
	registerFauxProvider,
	type FauxProviderRegistration,
	type Model,
} from "@earendil-works/pi-ai/compat";
import {
	AgentSession,
	AuthStorage,
	createAgentSession,
	createAgentSessionServices,
	createPlatformToolsExtension,
	getAgentDir,
	type ExtensionFactory,
	ModelRegistry,
	SessionManager,
	SettingsManager,
	type AgentSessionServices,
} from "@earendil-works/pi-coding-agent";
import {
	buildDurableInstructions,
	createRegistryModels,
	expandPromptTemplate,
	loadPromptTemplates,
	openDurableSession,
	StoreStorage,
	type DurableSession,
	type DurableSessionOptions,
	type DurableSubmission,
	type PromptTemplate,
} from "@earendil-works/pi-coding-agent/durable";
import {
	buildPermissionPreview,
	resolveHunkApproval,
	workflowPermissionInfo,
} from "@earendil-works/pi-coding-agent/rpc-mode";
import {
	killSessionSubAgent,
	removeSessionSubAgent,
	rerunSessionSubAgent,
	sessionTasksSnapshot,
	stopSessionWorkflowRun,
} from "@earendil-works/pi-coding-agent/tasks";
import { mapToolSwitches } from "./tool-switches.ts";

type CompactionPolicy = {
	readonly enabled?: boolean;
	readonly reserveTokens?: number;
	readonly keepRecentTokens?: number;
	readonly backgroundTokens?: number;
};

/** One durable-harness MCP server description, taken from the harness so the worker and harness cannot drift apart. */
type McpServerConfig = NonNullable<DurableSessionOptions["mcpServers"]>[number];

type StartData = {
	readonly session: string;
	readonly sessionFile: string;
	readonly cwd: string;
	readonly agentDir?: string;
	readonly faux?: boolean;
	readonly durable?: boolean;
	readonly fauxHang?: boolean;
	readonly model?: { readonly provider: string; readonly id: string };
	readonly compaction?: CompactionPolicy;
	readonly mcpServers?: readonly McpServerConfig[];
	readonly codemode?: boolean;
	readonly toolSwitches?: Readonly<Record<string, boolean>>;
	readonly claudePluginPaths?: readonly string[];
	readonly platformDataDir?: string;
	readonly workspaceId?: string;
};

/** Resource-loader options carrying Claude plugin paths and the platform tools extension. */
function sessionResourceLoaderOptions(start: StartData): {
	readonly additionalExtensionPaths?: string[];
	readonly extensionFactories?: ExtensionFactory[];
} | undefined {
	const additionalExtensionPaths =
		start.claudePluginPaths !== undefined && start.claudePluginPaths.length > 0
			? [...start.claudePluginPaths]
			: undefined;
	const extensionFactories: ExtensionFactory[] =
		start.platformDataDir === undefined
			? []
			: [
					createPlatformToolsExtension({
						dataDir: start.platformDataDir,
						...(start.workspaceId === undefined ? {} : { workspaceId: start.workspaceId }),
						...(start.agentDir === undefined ? {} : { agentDir: start.agentDir }),
					}),
				];
	if (additionalExtensionPaths === undefined && extensionFactories.length === 0) return undefined;
	return {
		...(additionalExtensionPaths === undefined ? {} : { additionalExtensionPaths }),
		...(extensionFactories.length === 0 ? {} : { extensionFactories }),
	};
}

type ApprovalEntry = {
	readonly row: ApprovalRow;
	readonly args: Record<string, unknown> | undefined;
	readonly resolve: (allow: boolean) => void;
};

type EventLog = { nextSeq: number; rows: SessionEventRow[]; readonly changed: () => void };

/** The live snapshot a runtime shows through the `live` state member. */
function liveValue(active: SessionRuntime | undefined): SessionLive {
	if (active === undefined) return { seq: 0, events: [], approvals: [] };
	return {
		seq: active.eventLog.nextSeq - 1,
		events: active.eventLog.rows.map((row) => ({ ...row })),
		approvals: [...active.approvals.values()].map((entry) => ({ ...entry.row })),
	};
}

/** The same snapshot as plain JSON, the base `diffRevisions` computes the ops between two snapshots from. */
function liveJson(live: SessionLive): JsonValue {
	return {
		seq: live.seq,
		events: live.events.map((row) => ({ seq: row.seq, event: row.event })),
		approvals: live.approvals.map((row) => {
			const approval: Record<string, JsonValue> = {
				id: row.id,
				toolName: row.toolName,
				reason: row.reason,
				args: row.args,
			};
			if (row.preview !== undefined) approval.preview = row.preview;
			if (row.workflow !== undefined) approval.workflow = row.workflow;
			return approval;
		}),
	};
}

/** What `self.follow` hands to an attach: Durable's `Observer<T>` shape (the chord root does not export the follow types). */
type LiveObserver = {
	advance(call: WatchCall<unknown>, context: ChordContext): void;
	end(end: WatchEnd): void;
};

/**
 * The hub behind the `live` state member: every mutation of the runtime's event log or pending approvals calls `touch`,
 * which snapshots the runtime once per microtask and advances the followed source with the diff's ops. Several
 * mutations in one tick therefore reach watch listeners as one value call. The hub outlives object activations (the
 * runtime does): a new activation attaches to the same hub.
 */
class LiveHub {
	readonly #observers = new Set<LiveObserver>();
	readonly #active: () => SessionRuntime | undefined;
	#previous: JsonValue = liveJson(liveValue(undefined));
	#scheduled = false;

	constructor(active: () => SessionRuntime | undefined) {
		this.#active = active;
	}

	/** The `attach` of the session object's `live` state member. */
	readonly attach = async (observer: LiveObserver, _context: ChordContext) => {
		// Brings what was attached before to the current state first, so every observer starts from the same value.
		if (this.#observers.size > 0) this.#flush();
		const value = liveValue(this.#active());
		this.#previous = liveJson(value);
		this.#observers.add(observer);
		return {
			value,
			detach: () => {
				this.#observers.delete(observer);
			},
		};
	};

	/** A mutation of the runtime: one snapshot and one advance per microtask, nothing while nobody follows it. */
	readonly touch = (): void => {
		if (this.#observers.size === 0 || this.#scheduled) return;
		this.#scheduled = true;
		queueMicrotask(() => {
			this.#scheduled = false;
			this.#flush();
		});
	};

	#flush(): void {
		if (this.#observers.size === 0) return;
		const value = liveValue(this.#active());
		const next = liveJson(value);
		const ops: readonly Op[] = diffRevisions(this.#previous, next);
		if (ops.length === 0) return;
		this.#previous = next;
		for (const observer of [...this.#observers]) {
			const call: WatchCall<SessionLive> = { kind: "value", value, ops, retired: false };
			observer.advance(call, BACKGROUND_CONTEXT);
		}
	}
}

type AgentRuntime = {
	readonly kind: "agent";
	readonly session: AgentSession;
	readonly faux: FauxProviderRegistration | undefined;
	readonly start: StartData;
	readonly eventLog: EventLog;
	readonly approvals: Map<string, ApprovalEntry>;
};

type DurableRuntime = {
	readonly kind: "durable";
	readonly start: StartData;
	readonly templates: PromptTemplate[];
	readonly eventLog: EventLog;
	readonly approvals: Map<string, ApprovalEntry>;
	readonly transcript: TranscriptMessage[];
	readonly models: Models;
	readonly faux: FauxProviderHandle | undefined;
	readonly model: { readonly provider: string; readonly id: string };
	readonly services: AgentSessionServices | undefined;
	readonly storePath: string;
	readonly store: Store;
	readonly storage: StoreStorage;
	readonly runId: string;
	lastEntryId: string | null;
	/** Legacy source file this session was imported from (session meta sidecar); JSONL writes mirror into it. */
	legacyFile: string | undefined;
	session: DurableSession | undefined;
	creatingSession: Promise<DurableSession> | undefined;
	currentSubmission: DurableSubmission | undefined;
	queuedSubmission: DurableSubmission | undefined;
};

type SessionRuntime = AgentRuntime | DurableRuntime;

const MAX_EVENTS = 500;

function parseStart(value: unknown): StartData {
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		throw new Error("session worker start data must be an object");
	}
	const record = value as Record<string, unknown>;
	const session = record.session;
	const sessionFile = record.sessionFile;
	const cwd = record.cwd;
	if (typeof session !== "string" || typeof sessionFile !== "string" || typeof cwd !== "string") {
		throw new Error("session worker start data needs session, sessionFile and cwd");
	}
	const start: {
		session: string;
		sessionFile: string;
		cwd: string;
			agentDir?: string;
		faux?: boolean;
		durable?: boolean;
		fauxHang?: boolean;
		model?: { readonly provider: string; readonly id: string };
		compaction?: CompactionPolicy;
		mcpServers?: readonly McpServerConfig[];
		codemode?: boolean;
		toolSwitches?: Readonly<Record<string, boolean>>;
		claudePluginPaths?: readonly string[];
		platformDataDir?: string;
		workspaceId?: string;
	} = { session, sessionFile, cwd };
	if (typeof record.agentDir === "string") start.agentDir = record.agentDir;
	if (Array.isArray(record.claudePluginPaths)) {
		start.claudePluginPaths = record.claudePluginPaths.filter((entry): entry is string => typeof entry === "string" && entry !== "");
	}
	if (typeof record.platformDataDir === "string" && record.platformDataDir !== "") start.platformDataDir = record.platformDataDir;
	if (typeof record.workspaceId === "string" && record.workspaceId !== "") start.workspaceId = record.workspaceId;
	if (record.faux === true) start.faux = true;
	if (record.durable === true) start.durable = true;
	if (record.fauxHang === true) start.fauxHang = true;
	const model = record.model;
	if (model !== null && typeof model === "object" && !Array.isArray(model)) {
		const provider = (model as Record<string, unknown>).provider;
		const id = (model as Record<string, unknown>).id;
		if (typeof provider === "string" && typeof id === "string") start.model = { provider, id };
	}
	const compaction = record.compaction;
	if (compaction !== null && typeof compaction === "object" && !Array.isArray(compaction)) {
		const source = compaction as Record<string, unknown>;
		const policy: {
			enabled?: boolean;
			reserveTokens?: number;
			keepRecentTokens?: number;
			backgroundTokens?: number;
		} = {};
		if (typeof source.enabled === "boolean") policy.enabled = source.enabled;
		if (typeof source.reserveTokens === "number") policy.reserveTokens = source.reserveTokens;
		if (typeof source.keepRecentTokens === "number") policy.keepRecentTokens = source.keepRecentTokens;
		if (typeof source.backgroundTokens === "number") policy.backgroundTokens = source.backgroundTokens;
		if (Object.keys(policy).length > 0) start.compaction = policy;
	}
	const mcpServers = mcpServerConfigs(record.mcpServers);
	if (mcpServers.length > 0) start.mcpServers = mcpServers;
	if (record.codemode === true) start.codemode = true;
	const toolSwitches = record.toolSwitches;
	if (toolSwitches !== null && typeof toolSwitches === "object" && !Array.isArray(toolSwitches)) {
		const parsed: Record<string, boolean> = {};
		for (const [name, switchValue] of Object.entries(toolSwitches)) {
			if (typeof switchValue === "boolean") parsed[name] = switchValue;
		}
		if (Object.keys(parsed).length > 0) start.toolSwitches = parsed;
	}
	return start;
}

/**
 * Keeps the start-data entries that are usable MCP server configs. A malformed entry is dropped rather than thrown:
 * an unreachable or wrong-shaped server contributes no tools anyway, and it must not stop a durable session from
 * starting. Real (well-formed) servers are installed by the harness, which reports its own connection faults.
 */
function mcpServerConfigs(value: unknown): McpServerConfig[] {
	if (!Array.isArray(value)) return [];
	const servers: McpServerConfig[] = [];
	for (const entry of value) {
		if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
		const server = entry as Record<string, unknown>;
		if (typeof server.name !== "string" || typeof server.commandOrUrl !== "string") continue;
		const transport = server.transport;
		if (transport !== "stdio" && transport !== "http" && transport !== "sse") continue;
		servers.push(entry as McpServerConfig);
	}
	return servers;
}

function textOf(value: unknown): string {
	if (value === null || typeof value !== "object") return "";
	const content = (value as { readonly content?: unknown }).content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const part of content) {
		if (part !== null && typeof part === "object" && (part as { readonly type?: unknown }).type === "text") {
			const text = (part as { readonly text?: unknown }).text;
			if (typeof text === "string") parts.push(text);
		}
	}
	return parts.join("\n");
}

function lastUserText(messages: readonly unknown[] | undefined): string {
	if (!Array.isArray(messages)) return "";
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];
		if (message !== null && typeof message === "object" && (message as { readonly role?: unknown }).role === "user") {
			return textOf(message);
		}
	}
	return "";
}

function visibleMessages(session: AgentSession): typeof session.messages {
	return session.messages.filter((message) => message.role !== "system");
}

function assistantEventMessage(text: string, provider: string, model: string, timestamp = Date.now()): Record<string, unknown> {
	return {
		role: "assistant",
		content: [{ type: "text", text }],
		api: "faux",
		provider,
		model,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp,
	};
}

function hangingFauxResponse(
	_context: unknown,
	options: { readonly signal?: AbortSignal } | undefined,
): Promise<never> {
	return new Promise((_resolve, reject) => {
		options?.signal?.addEventListener("abort", () => reject(options?.signal?.reason), { once: true });
	});
}

function appendEvent(eventLog: EventLog, event: string): void {
	eventLog.rows.push({ seq: eventLog.nextSeq++, event });
	if (eventLog.rows.length > MAX_EVENTS) eventLog.rows.splice(0, eventLog.rows.length - MAX_EVENTS);
	eventLog.changed();
}

function pushEvent(eventLog: EventLog, event: Record<string, unknown>): void {
	appendEvent(eventLog, JSON.stringify(event));
}

async function readLegacyTranscript(file: string): Promise<{ rows: TranscriptMessage[]; lastEntryId: string | null }> {
	const rows: TranscriptMessage[] = [];
	let lastEntryId: string | null = null;
	try {
		const text = await readFile(file, "utf8");
		for (const line of text.split("\n")) {
			if (line.trim() === "") continue;
			try {
				const entry: unknown = JSON.parse(line);
				if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
				const record = entry as Record<string, unknown>;
				if (typeof record.id === "string") lastEntryId = record.id;
				if (record.type !== "message") continue;
				const message = record.message as { readonly role?: unknown } | undefined;
				const role = typeof message?.role === "string" ? message.role : "";
				if (role === "user" || role === "assistant" || role === "toolResult") {
					rows.push({ role, text: textOf(message) });
				}
			} catch {
				// Ignore a partial or malformed line.
			}
		}
	} catch {
		// New session file.
	}
	return { rows, lastEntryId };
}

/**
 * Read the session meta sidecar (`<sessionFile>.json`) written by the importer. When the session was copied
 * from a legacy engine transcript, the sidecar records the source path so platform writes can dual-write
 * into it during migration.
 */
async function readLegacyFileFromSidecar(sessionFile: string): Promise<string | undefined> {
	const sidecar = sessionFile.replace(/\.jsonl$/i, ".json");
	try {
		const parsed: unknown = JSON.parse(await readFile(sidecar, "utf8"));
		if (
			parsed !== null &&
			typeof parsed === "object" &&
			typeof (parsed as { readonly legacyFile?: unknown }).legacyFile === "string"
		) {
			return (parsed as { readonly legacyFile: string }).legacyFile;
		}
	} catch {
		// No sidecar: the session was not imported from a legacy file.
	}
	return undefined;
}

const MAX_ATTACHMENTS = 8;
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const IMAGE_EXTENSIONS: Readonly<Record<string, string>> = {
	"image/png": "png",
	"image/jpeg": "jpg",
	"image/jpg": "jpg",
	"image/webp": "webp",
	"image/gif": "gif",
	"image/bmp": "bmp",
	"image/svg+xml": "svg",
};

/** Validates a prompt's image attachments and returns normalized copies (lowercase mime, whitespace-free base64). */
function normalizeAttachments(raw: readonly SessionAttachment[] | undefined): SessionAttachment[] {
	if (raw === undefined) return [];
	if (!Array.isArray(raw)) throw new Error("attachments must be an array");
	if (raw.length > MAX_ATTACHMENTS) throw new Error(`at most ${MAX_ATTACHMENTS} attachments per message`);
	return raw.map((rawAttachment, index) => {
		const label = `attachment ${index + 1}`;
		if (rawAttachment === null || typeof rawAttachment !== "object") throw new Error(`${label} must be an object`);
		const mimeType = typeof rawAttachment.mimeType === "string" ? rawAttachment.mimeType.toLowerCase() : "";
		if (IMAGE_EXTENSIONS[mimeType] === undefined) {
			throw new Error(`${label} has unsupported image type: ${mimeType || "(missing)"}`);
		}
		const data = typeof rawAttachment.data === "string" ? rawAttachment.data.replace(/\s+/g, "") : "";
		const unpadded = data.replace(/=+$/, "");
		if (unpadded === "" || !/^[A-Za-z0-9+/]+$/.test(unpadded)) {
			throw new Error(`${label} is not valid base64`);
		}
		const bytes = Buffer.from(data, "base64");
		if (bytes.toString("base64").replace(/=+$/, "") !== unpadded) {
			throw new Error(`${label} is not valid base64`);
		}
		if (bytes.length === 0) throw new Error(`${label} is empty`);
		if (bytes.length > MAX_ATTACHMENT_BYTES) {
			throw new Error(`${label} exceeds ${MAX_ATTACHMENT_BYTES / (1024 * 1024)} MB`);
		}
		const name =
			typeof rawAttachment.name === "string" && rawAttachment.name.trim() !== "" ? rawAttachment.name : undefined;
		return { mimeType, data, ...(name === undefined ? {} : { name }) };
	});
}

/** Where a worker's attachment blobs live: a sibling directory of the session's JSONL file, keyed by run id. */
function attachmentDir(start: StartData): string {
	return join(dirname(start.sessionFile), "attachments", basename(start.sessionFile).replace(/\.jsonl$/i, ""));
}

/** Writes each attachment blob to the session's attachment directory, content-addressed by SHA-256. */
async function storeAttachments(start: StartData, attachments: readonly SessionAttachment[]): Promise<void> {
	if (attachments.length === 0) return;
	const dir = attachmentDir(start);
	await mkdir(dir, { recursive: true });
	for (const attachment of attachments) {
		const bytes = Buffer.from(attachment.data, "base64");
		const sha256 = createHash("sha256").update(bytes).digest("hex");
		const extension = IMAGE_EXTENSIONS[attachment.mimeType] ?? "bin";
		await writeFile(join(dir, `${sha256}.${extension}`), bytes);
	}
}

/** The image content parts sent to the model (Durable submit content and legacy AgentSession prompt images). */
function imageParts(attachments: readonly SessionAttachment[]): Array<{
	readonly type: "image";
	readonly mimeType: string;
	readonly data: string;
}> {
	return attachments.map((attachment) => ({ type: "image", mimeType: attachment.mimeType, data: attachment.data }));
}

/** Durable/model content for a user message: plain text, or a text block followed by image blocks. */
function userContent(
	text: string,
	attachments: readonly SessionAttachment[],
): string | Array<{ readonly type: "text"; readonly text: string } | { readonly type: "image"; readonly mimeType: string; readonly data: string }> {
	if (attachments.length === 0) return text;
	return [{ type: "text", text }, ...imageParts(attachments)];
}

async function appendLegacyMessage(
	runtime: DurableRuntime,
	role: "user" | "assistant",
	text: string,
	attachments: readonly SessionAttachment[] = [],
): Promise<void> {
	const now = Date.now();
	const timestamp = new Date(now).toISOString();
	const message =
		role === "user"
			? { role: "user", content: userContent(text, attachments), timestamp: now }
			: assistantEventMessage(text, runtime.model.provider, runtime.model.id, now);
	const entry = {
		type: "message",
		id: `msg_${randomUUID()}`,
		parentId: runtime.lastEntryId,
		timestamp,
		message,
	};
	const exists = await stat(runtime.start.sessionFile).then(
		() => true,
		() => false,
	);
	if (!exists) {
		const header = {
			type: "session",
			version: 3,
			id: randomUUID(),
			timestamp: new Date(now).toISOString(),
			cwd: runtime.start.cwd,
		};
		await writeFile(runtime.start.sessionFile, `${JSON.stringify(header)}\n`, "utf8");
	}
	await appendFile(runtime.start.sessionFile, `${JSON.stringify(entry)}\n`, "utf8");
	if (runtime.legacyFile !== undefined) {
		// Migration dual-write: keep the legacy transcript in sync with the platform file. Best-effort
		// only — a missing or unwritable legacy file must never fail a platform turn.
		await appendFile(runtime.legacyFile, `${JSON.stringify(entry)}\n`, "utf8").catch(() => undefined);
	}
	runtime.lastEntryId = entry.id;
}

/**
 * Emits the bridge record for a queued follow-up turn once the durable session has settled it. The events and
 * JSONL rows are written after the fact so the running turn's own records keep their user -> assistant order;
 * a terminal agent_start/agent_end pair (flagged `queued`) is always pushed, even when the submission did not
 * complete, so event consumers can tell the queued turn ended.
 */
async function emitQueuedTurn(
	active: DurableRuntime,
	prompt: string,
	submission: DurableSubmission,
	attachments: readonly SessionAttachment[] = [],
): Promise<void> {
	try {
		let result: { readonly status: string; readonly text?: string };
		try {
			result = await submission.wait();
		} catch {
			result = { status: "aborted" };
		}
		const now = Date.now();
		const userMessage = { role: "user", content: userContent(prompt, attachments), timestamp: now };
		const seed = assistantEventMessage("", active.model.provider, active.model.id, now);
		pushEvent(active.eventLog, { type: "agent_start" });
		pushEvent(active.eventLog, { type: "message_start", message: userMessage });
		if (result.status !== "done") {
			pushEvent(active.eventLog, {
				type: "agent_end",
				messages: [userMessage],
				willRetry: false,
				queued: true,
			});
			return;
		}
		const reply = result.text ?? "";
		const assistantMessage = assistantEventMessage(reply, active.model.provider, active.model.id);
		pushEvent(active.eventLog, { type: "message_start", message: seed });
		pushEvent(active.eventLog, { type: "message_update", message: assistantMessage });
		pushEvent(active.eventLog, { type: "message_end", message: assistantMessage });
		pushEvent(active.eventLog, {
			type: "agent_end",
			messages: [userMessage, assistantMessage],
			willRetry: false,
			queued: true,
		});
		await appendLegacyMessage(active, "user", prompt, attachments);
		await appendLegacyMessage(active, "assistant", reply);
		active.transcript.push({ role: "user", text: prompt });
		active.transcript.push({ role: "assistant", text: reply });
	} finally {
		if (active.queuedSubmission === submission) active.queuedSubmission = undefined;
	}
}

async function resolveDurableModel(
	services: AgentSessionServices,
	requested: { readonly provider: string; readonly id: string } | undefined,
): Promise<{ readonly provider: string; readonly id: string }> {
	const registry = services.modelRegistry;
	await registry.refreshDynamicModels().catch(() => {});
	const pick = (provider: string, id: string) =>
		registry.find(provider, id) ?? registry.getAvailable().find((model) => model.provider === provider && model.id === id);
	if (requested !== undefined) {
		const model = pick(requested.provider, requested.id);
		if (model === undefined) {
			throw new Error(`Durable session model ${requested.provider}/${requested.id} is not available`);
		}
		if (!registry.hasConfiguredAuth(model)) {
			throw new Error(`Durable session model ${requested.provider}/${requested.id} has no configured credentials`);
		}
		return { provider: model.provider, id: model.id };
	}
	const provider = services.settingsManager.getDefaultProvider();
	const modelId = services.settingsManager.getDefaultModel();
	if (provider !== undefined && modelId !== undefined) {
		const model = pick(provider, modelId);
		if (model !== undefined && registry.hasConfiguredAuth(model)) {
			return { provider: model.provider, id: model.id };
		}
	}
	const available = registry.getAvailable();
	if (available.length === 0) {
		throw new Error("Durable session needs a model: configure auth or set session.model");
	}
	if (available.length === 1) {
		const model = available[0]!;
		return { provider: model.provider, id: model.id };
	}
	throw new Error(
		`Durable session needs an explicit model: ${available.length} models are available; set session.model.provider/session.model.id`,
	);
}

async function createDurableRuntime(start: StartData, changed: () => void): Promise<DurableRuntime> {
	await mkdir(dirname(start.sessionFile), { recursive: true });
	const runId = basename(start.sessionFile).replace(/\.jsonl$/i, "");
	const storeDir = join(dirname(start.sessionFile), "durable-stores");
	await mkdir(storeDir, { recursive: true });
	const storePath = join(storeDir, `${runId}.sqlite`);
	await privateStore(storePath);
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(storePath)), BACKGROUND_CONTEXT);
	const owner = `acoder.session.${createHash("sha256").update(start.sessionFile).digest("hex").slice(0, 16)}`;
	const storage = await StoreStorage.open(store, owner, BACKGROUND_CONTEXT);
	let faux: FauxProviderHandle | undefined;
	let models: Models;
	let model: { provider: string; id: string };
	let services: AgentSessionServices | undefined;
	if (start.faux === true) {
		const requested = start.model;
		const base = createFauxHandle();
		const baseModel = base.getModel();
		const wantsOtherFauxModel = requested !== undefined && requested.provider === baseModel.provider && requested.id !== baseModel.id;
		faux = wantsOtherFauxModel
			? createFauxHandle({ models: [{ id: baseModel.id, name: baseModel.name }, { id: requested.id, name: requested.id }] })
			: base;
		const mutableModels = createModels();
		mutableModels.setProvider(faux.provider);
		models = mutableModels;
		faux.setResponses([]);
		const registered =
			requested !== undefined && requested.provider === faux.getModel().provider
				? (faux.getModel(requested.id) ?? faux.getModel())
				: faux.getModel();
		model = { provider: registered.provider, id: registered.id };
	} else {
		const resourceLoaderOptions = sessionResourceLoaderOptions(start);
		services = await createAgentSessionServices({
			cwd: start.cwd,
			...(start.agentDir === undefined ? {} : { agentDir: start.agentDir }),
			surface: "platform",
			...(resourceLoaderOptions === undefined ? {} : { resourceLoaderOptions }),
		});
		model = await resolveDurableModel(services, start.model);
		models = createRegistryModels(services.modelRegistry);
	}
	const { rows, lastEntryId } = await readLegacyTranscript(start.sessionFile);
	const legacyFile = await readLegacyFileFromSidecar(start.sessionFile);
	const templates = loadPromptTemplates({
		cwd: start.cwd,
		agentDir: start.agentDir ?? getAgentDir(),
		promptPaths: [],
		includeDefaults: true,
	});
	return {
		kind: "durable",
		start,
		templates,
		eventLog: { nextSeq: 1, rows: [], changed },
		approvals: new Map(),
		transcript: rows,
		models,
		faux,
		model,
		services,
		storePath,
		store,
		storage,
		runId,
		lastEntryId,
		legacyFile,
		session: undefined,
		creatingSession: undefined,
		currentSubmission: undefined,
		queuedSubmission: undefined,
	};
}

async function createAgentRuntime(start: StartData, changed: () => void): Promise<AgentRuntime> {
	await mkdir(dirname(start.sessionFile), { recursive: true });
	const sessionsDir = dirname(start.sessionFile);
	const sessionManager = SessionManager.open(start.sessionFile, sessionsDir, start.cwd);
	const resourceLoaderOptions = sessionResourceLoaderOptions(start);
	let faux: FauxProviderRegistration | undefined;
	let session: AgentSession;
	if (start.faux === true) {
		faux = registerFauxProvider({});
		faux.setResponses([]);
		const model: Model<string> = faux.getModel();
		const authStorage = AuthStorage.inMemory();
		authStorage.setRuntimeApiKey(model.provider, "faux-key");
		const modelRegistry = ModelRegistry.inMemory(authStorage);
		modelRegistry.registerProvider(model.provider, {
			baseUrl: model.baseUrl,
			apiKey: "faux-key",
			api: faux.api,
			models: faux.models.map((registered) => ({
				id: registered.id,
				name: registered.name,
				api: registered.api,
				reasoning: registered.reasoning,
				input: registered.input,
				cost: registered.cost,
				contextWindow: registered.contextWindow,
				maxTokens: registered.maxTokens,
				baseUrl: registered.baseUrl,
			})),
		});
		const settingsManager = SettingsManager.inMemory();
		const created = await createAgentSession({
			cwd: start.cwd,
			...(start.agentDir === undefined ? {} : { agentDir: start.agentDir }),
			authStorage,
			modelRegistry,
			model,
			settingsManager,
			sessionManager,
			tools: [],
			surface: "platform",
			...(resourceLoaderOptions === undefined ? {} : { resourceLoaderOptions }),
		});
		session = created.session;
	} else {
		const created = await createAgentSession({
			cwd: start.cwd,
			...(start.agentDir === undefined ? {} : { agentDir: start.agentDir }),
			sessionManager,
			surface: "platform",
			...(resourceLoaderOptions === undefined ? {} : { resourceLoaderOptions }),
		});
		session = created.session;
	}
	const approvals = new Map<string, ApprovalEntry>();
	session.setPermissionPromptHandler(async (toolName, reason, args) => {
		const id = randomUUID();
		const preview = await buildPermissionPreview(toolName, args, start.cwd);
		const workflow = workflowPermissionInfo(toolName, args, start.cwd, start.agentDir ?? getAgentDir());
		const row: ApprovalRow = {
			id,
			toolName,
			reason,
			args: JSON.stringify(args ?? {}),
			...(preview === undefined ? {} : { preview: JSON.stringify(preview) }),
			...(workflow === undefined ? {} : { workflow: JSON.stringify(workflow) }),
		};
		return await new Promise<boolean>((resolve) => {
			approvals.set(id, {
				row,
				args,
				resolve: (allow) => {
					approvals.delete(id);
					changed();
					resolve(allow);
				},
			});
			changed();
		});
	});
	const eventLog: EventLog = { nextSeq: 1, rows: [], changed };
	session.subscribe((event) => {
		let serialized: string;
		try {
			serialized = JSON.stringify(event);
		} catch {
			serialized = JSON.stringify({ type: String((event as { readonly type?: unknown }).type ?? "unknown") });
		}
		appendEvent(eventLog, serialized);
	});
	return { kind: "agent", session, faux, start, eventLog, approvals };
}

async function createRuntime(start: StartData, changed: () => void): Promise<SessionRuntime> {
	return start.durable === true ? await createDurableRuntime(start, changed) : await createAgentRuntime(start, changed);
}

function unregisterFaux(runtime: SessionRuntime): void {
	if (runtime.faux === undefined) return;
	if (runtime.kind === "agent") runtime.faux.unregister();
}

export default defineFacet((host) => {
	// One session runtime per session id per worker process, kept across remote reference lifetimes.
	const runtimes = new Map<string, SessionRuntime>();
	const creating = new Map<string, Promise<SessionRuntime>>();
	const queues = new Map<string, Promise<unknown>>();
	// One `live` hub per session id, kept across object activations: the runtime that feeds it is per-process too.
	const hubs = new Map<string, LiveHub>();
	const hubFor = (key: string): LiveHub => {
		let hub = hubs.get(key);
		if (hub === undefined) {
			hub = new LiveHub(() => runtimes.get(key));
			hubs.set(key, hub);
		}
		return hub;
	};

	host.serve(SessionConversation, (params, _principal, self) => {
		const key = params.id;
		const hub = hubFor(key);
		const info = self.get(WorkerInfo, {});
		const startData = (): StartData => parseStart(info.start.value);

		const serial = <T>(work: () => Promise<T>): Promise<T> => {
			const previous = queues.get(key) ?? Promise.resolve();
			const next = previous.then(work, work);
			queues.set(
				key,
				next.then(
					() => undefined,
					() => undefined,
				),
			);
			return next;
		};

		const ensure = (): Promise<SessionRuntime> => {
			const existing = runtimes.get(key);
			if (existing !== undefined) return Promise.resolve(existing);
			let pending = creating.get(key);
			if (pending === undefined) {
				pending = createRuntime(startData(), hub.touch)
					.then((created) => {
						runtimes.set(key, created);
						return created;
					})
					.finally(() => {
						creating.delete(key);
					});
				creating.set(key, pending);
			}
			return pending;
		};

		const ensureSession = async (active: DurableRuntime): Promise<DurableSession> => {
			if (active.session !== undefined) return Promise.resolve(active.session);
			if (active.creatingSession !== undefined) return active.creatingSession;
			const instructions = await buildDurableInstructions({
				cwd: active.start.cwd,
				...(active.start.agentDir === undefined ? {} : { agentDir: active.start.agentDir }),
			});
			const switchFlags = mapToolSwitches(active.start.toolSwitches);
			const codemode = switchFlags.codemode ?? (active.start.codemode === true ? true : undefined);
			const pending = openDurableSession({
				storage: active.storage,
				runId: active.runId,
				models: active.models,
				model: active.model,
				cwd: active.start.cwd,
				instructions,
				...(active.start.compaction === undefined ? {} : { settings: { compaction: active.start.compaction } }),
				...(active.start.mcpServers === undefined ? {} : { mcpServers: active.start.mcpServers }),
				...(switchFlags.subagent === undefined ? {} : { subagent: switchFlags.subagent }),
				...(switchFlags.workflows === undefined ? {} : { workflows: switchFlags.workflows }),
				...(switchFlags.tasks === undefined ? {} : { tasks: switchFlags.tasks }),
				...(switchFlags.teams === undefined ? {} : { teams: switchFlags.teams }),
				...(codemode === undefined ? {} : { codemode }),
				approvals: {
					request: (request) => {
						const row: ApprovalRow = {
							id: request.id,
							toolName: request.toolName,
							reason: `Allow ${request.toolName}?`,
							args: JSON.stringify(request.args),
						};
						active.approvals.set(request.id, {
							row,
							args: request.args,
							resolve: (allow) => {
								active.approvals.delete(request.id);
								hub.touch();
								void active.session?.respondApproval(request.id, allow, allow ? "Approved" : "Denied");
							},
						});
						hub.touch();
					},
				},
			})
				.then((session) => {
					active.session = session;
					return session;
				})
				.finally(() => {
					active.creatingSession = undefined;
				});
			active.creatingSession = pending;
			return pending;
		};

		/** The session's live AgentSession, when it has one: only the legacy runtime owns sub-agents. */
		const agentSession = (): AgentSession | undefined => {
			const active = runtimes.get(key);
			return active?.kind === "agent" ? active.session : undefined;
		};

		return {
			live: self.follow<SessionLive>(hub.attach),
			turn: ({ prompt, attachments: rawAttachments, voiceTurn }, ctx) =>
				serial(async () => {
					void ctx;
					const attachments = normalizeAttachments(rawAttachments);
					const active = await ensure();
					await storeAttachments(active.start, attachments);
					if (active.kind === "durable") {
						// Durable turns expand /prompt-templates like the regular CLI: the expanded text reaches the
						// model, the transcript, the bridge events and the legacy mirror.
						const expanded = expandPromptTemplate(prompt, active.templates);
						const now = Date.now();
						const userMessage = { role: "user", content: userContent(expanded, attachments), timestamp: now };
						const seed = assistantEventMessage("", active.model.provider, active.model.id, now);
						pushEvent(active.eventLog, { type: "agent_start" });
						pushEvent(active.eventLog, { type: "message_start", message: userMessage });
						await appendLegacyMessage(active, "user", expanded, attachments);
						active.transcript.push({ role: "user", text: expanded });
						if (active.faux !== undefined) {
							if (active.start.fauxHang === true && expanded.startsWith("hang")) {
								active.faux.setResponses([
									hangingFauxResponse,
									() => fauxAssistantMessage("resumed after hang"),
								]);
							} else {
								active.faux.setResponses([
									(context) => fauxAssistantMessage(`Echo: ${lastUserText(context.messages)}`),
								]);
							}
						}
						const session = await ensureSession(active);
						const submission = await session.submit(userContent(expanded, attachments));
						active.currentSubmission = submission;
						let result: { readonly status: string; readonly text?: string };
						try {
							result = await submission.wait();
						} finally {
							active.currentSubmission = undefined;
						}
						if (result.status !== "done") {
							return {
								reply: "",
								messages: active.transcript.length,
								sessionFile: active.start.sessionFile,
							};
						}
						const reply = result.text ?? "";
						const assistantMessage = assistantEventMessage(reply, active.model.provider, active.model.id);
						pushEvent(active.eventLog, { type: "message_start", message: seed });
						pushEvent(active.eventLog, { type: "message_update", message: assistantMessage });
						pushEvent(active.eventLog, { type: "message_end", message: assistantMessage });
						pushEvent(active.eventLog, {
							type: "agent_end",
							messages: [userMessage, assistantMessage],
							willRetry: false,
						});
						await appendLegacyMessage(active, "assistant", reply);
						active.transcript.push({ role: "assistant", text: reply });
						return {
							reply,
							messages: active.transcript.length,
							sessionFile: active.start.sessionFile,
						};
					}
					if (active.faux !== undefined) {
						active.faux.setResponses([
							(context) => fauxAssistantMessage(`Echo: ${lastUserText(context.messages)}`),
						]);
					}
					// Pick up desktop settings edits (recipe models, toggles, decision policy) before the turn.
					await active.session.settingsManager.reload().catch(() => {});
					// Voice turns bind the auxiliary voice model for this turn only; typed turns and background work
					// keep the user's model. Unknown or unconfigured ids fall back to the current model.
					let unbindTurnModel: (() => void) | undefined;
					if (voiceTurn === true) {
						const configured = active.session.settingsManager.getVoiceTurnModel();
						const slash = configured?.indexOf("/") ?? -1;
						if (configured !== undefined && slash > 0) {
							unbindTurnModel = active.session.bindTurnModel(
								configured.slice(0, slash),
								configured.slice(slash + 1),
							);
						}
					}
					try {
						await active.session.prompt(prompt, {
							expandPromptTemplates: false,
							...(attachments.length === 0 ? {} : { images: imageParts(attachments) }),
						});
					} finally {
						unbindTurnModel?.();
					}
					const visible = visibleMessages(active.session);
					const assistant = [...visible].reverse().find((message) => message.role === "assistant");
					return {
						reply: assistant === undefined ? "" : textOf(assistant),
						messages: visible.length,
						sessionFile: active.session.sessionFile ?? active.start.sessionFile,
					};
				}),

			rewind: ({ ordinal }, ctx) =>
				serial(async () => {
					void ctx;
					const active = await ensure();
					if (active.kind !== "agent") {
						throw new Error("Rewind is not supported for durable sessions");
					}
					if (active.session.isStreaming) {
						throw new Error("Wait for the current turn to finish before rewinding.");
					}
					const users = active.session.sessionManager
						.getBranch()
						.filter(
							(entry) => entry.type === "message" && entry.message.role === "user" && textOf(entry.message).length > 0,
						);
					const target = users[ordinal];
					if (target === undefined || target.type !== "message") {
						throw new Error(`User message ${ordinal} was not found`);
					}
					const result = await active.session.navigateTree(target.id, {});
					if (result.cancelled) throw new Error("Rewind was cancelled");
					active.session.emitSessionStartEvent({ type: "session_start", reason: "reload" });
					return {
						text: result.editorText ?? textOf(target.message),
						messages: visibleMessages(active.session).length,
					};
				}),

			setModel: ({ provider, id }, ctx) =>
				serial(async () => {
					void ctx;
					const active = await ensure();
					if (active.kind !== "agent") throw new Error("Model switching is not supported for durable sessions");
					const model = active.session.modelRegistry
						.getAvailable()
						.find((candidate) => candidate.provider === provider && candidate.id === id);
					if (model === undefined) throw new Error(`Model not found: ${provider}/${id}`);
					await active.session.setModel(model);
					return {
						model: `${model.provider}/${model.id}`,
						thinkingLevel: active.session.thinkingLevel,
						thinkingLevels: active.session.getAvailableThinkingLevels() as string[],
					};
				}),

			setThinkingLevel: ({ level }, ctx) =>
				serial(async () => {
					void ctx;
					const active = await ensure();
					if (active.kind !== "agent") {
						throw new Error("Thinking level is not supported for durable sessions");
					}
					const allowed = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
					if (!allowed.includes(level)) throw new Error(`Unknown thinking level: ${level}`);
					active.session.setThinkingLevel(level as Parameters<AgentSession["setThinkingLevel"]>[0]);
					return {
						level: active.session.thinkingLevel,
						levels: active.session.getAvailableThinkingLevels() as string[],
					};
				}),

			setAddendum: async ({ addendum }, ctx) => {
				void ctx;
				const active = await ensure();
				// Only the AgentSession runtime carries a transient prompt addendum; the durable harness owns its prompt.
				if (active.kind !== "agent") return { applied: false };
				active.session.setSystemPromptAddendum(addendum.trim() === "" ? null : addendum);
				return { applied: true };
			},

			resume: (_args, ctx) =>
				serial(async () => {
					void ctx;
					const active = await ensure();
					if (active.kind !== "durable") return { resumed: false, reply: "", messages: 0 };
					const last = active.transcript.at(-1);
					if (last === undefined || last.role !== "user") {
						return { resumed: false, reply: "", messages: active.transcript.length };
					}
					if (active.faux !== undefined) {
						active.faux.setResponses([() => fauxAssistantMessage("resumed after hang")]);
					}
					const session = await ensureSession(active);
					await session.idle();
					const reply = (await session.lastAnswer()) ?? "";
					if (reply === "") return { resumed: false, reply: "", messages: active.transcript.length };
					const assistantMessage = assistantEventMessage(reply, active.model.provider, active.model.id);
					pushEvent(active.eventLog, { type: "message_start", message: assistantMessage });
					pushEvent(active.eventLog, { type: "message_update", message: assistantMessage });
					pushEvent(active.eventLog, { type: "message_end", message: assistantMessage });
					pushEvent(active.eventLog, {
						type: "agent_end",
						messages: [{ role: "user", content: last.text, timestamp: Date.now() }, assistantMessage],
						willRetry: false,
					});
					await appendLegacyMessage(active, "assistant", reply);
					active.transcript.push({ role: "assistant", text: reply });
					return { resumed: true, reply, messages: active.transcript.length };
				}),

			deliver: async ({ prompt, mode, attachments: rawAttachments }, ctx) => {
				void ctx;
				const attachments = normalizeAttachments(rawAttachments);
				const active = await ensure();
				if (active.kind !== "durable") {
					// Wrapped AgentSession: only a turn that is already streaming can take a steered or queued message.
					// A parked session has nothing to steer into, so the caller starts a normal turn instead.
					if (mode === "reject" || !active.session.isStreaming) return { delivered: false };
					await active.session.settingsManager.reload().catch(() => {});
					await storeAttachments(active.start, attachments);
					const images = attachments.length === 0 ? undefined : imageParts(attachments);
					if (mode === "followUp") await active.session.followUp(prompt, images, { source: "rpc" });
					else await active.session.steer(prompt, images, { source: "rpc" });
					return { delivered: true };
				}
				await storeAttachments(active.start, attachments);
				const expanded = expandPromptTemplate(prompt, active.templates);
				if (active.faux !== undefined) {
					active.faux.setResponses([
						(context) => fauxAssistantMessage(`Echo: ${lastUserText(context.messages)}`),
					]);
				}
				const session = await ensureSession(active);
				const submission = await session.submit(userContent(expanded, attachments), { whenBusy: mode });
				if (mode === "followUp") {
					// The queued turn runs after the current one; its bridge record is emitted when it settles.
					active.queuedSubmission = submission;
					void emitQueuedTurn(active, expanded, submission, attachments).catch(() => {});
				} else {
					// A steered message joins the running turn, so it precedes that turn's assistant reply in the
					// bridge log and is recorded immediately.
					const now = Date.now();
					const userMessage = { role: "user", content: userContent(expanded, attachments), timestamp: now };
					pushEvent(active.eventLog, { type: "message_start", message: userMessage });
					await appendLegacyMessage(active, "user", expanded, attachments);
					active.transcript.push({ role: "user", text: expanded });
				}
				return { delivered: true, id: submission.id };
			},

			entries: async (query, ctx) => {
				void ctx;
				const { minEntry, maxEntry, order, limit } = query;
				for (const [name, value] of [["minEntry", minEntry], ["maxEntry", maxEntry]] as const) {
					if (value !== undefined && (!Number.isInteger(value) || value < 1)) {
						throw new Error(`${name} must be a positive integer`);
					}
				}
				if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 100)) {
					throw new Error("limit must be an integer between 1 and 100");
				}
				const active = await ensure();
				if (active.kind !== "durable") return { items: [], more: false };
				const session = await ensureSession(active);
				return session.entriesPage({
					...(minEntry === undefined ? {} : { minEntry }),
					...(maxEntry === undefined ? {} : { maxEntry }),
					...(order === undefined ? {} : { order }),
					...(limit === undefined ? {} : { limit }),
				});
			},

			compact: async ({ instructions }, ctx) => {
				void ctx;
				const active = await ensure();
				if (active.kind !== "durable") return { status: "unsupported" };
				if (active.faux !== undefined) {
					if (active.start.fauxHang === true && instructions !== undefined && instructions.startsWith("hang")) {
						// Mirror the turn hang: the summary request stalls so a cancel can land mid-compaction.
						active.faux.setResponses([hangingFauxResponse, () => fauxAssistantMessage("compacted after hang")]);
					} else {
						active.faux.setResponses([() => fauxAssistantMessage("Conversation compacted.")]);
					}
				}
				const session = await ensureSession(active);
				return session.compact(instructions);
			},

			cancelCompaction: async (_args, ctx) => {
				void ctx;
				// Never spins up a session just to report "nothing running", and is not behind the turn queue:
				// a cancel must be deliverable while the turn that triggered compaction is still waiting.
				const active = runtimes.get(key);
				if (active === undefined || active.kind !== "durable") return false;
				return (await active.session?.cancelCompaction()) ?? false;
			},

			info: async (_args, ctx) => {
				void ctx;
				const active = await ensure();
				if (active.kind === "durable") {
					const session = await ensureSession(active);
					const usage = await session.usage();
					let input = 0;
					let output = 0;
					let totalTokens = 0;
					let cost = 0;
					for (const bucket of [usage.models, usage.tools]) {
						for (const entry of Object.values(bucket)) {
							input += entry.input;
							output += entry.output;
							totalTokens += entry.totalTokens;
							cost += entry.cost?.total ?? 0;
						}
					}
					const entries = await session.entries(1000);
					const compaction = await session.compactionState();
					return {
						model: `${active.model.provider}/${active.model.id}`,
						cwd: active.start.cwd,
						entries: entries.length,
						input,
						output,
						totalTokens,
						cost,
						compaction: compaction.running,
						...(compaction.failure === undefined ? {} : { compactionFailure: compaction.failure }),
					};
				}
				const visible = visibleMessages(active.session);
				const model = active.session.model;
				return {
					model: model === undefined ? "" : `${model.provider}/${model.id}`,
					cwd: active.start.cwd,
					entries: visible.length,
					input: 0,
					output: 0,
					totalTokens: 0,
					cost: 0,
					compaction: [],
				};
			},

			transcript: (_args, ctx) =>
				serial(async () => {
					void ctx;
					const active = await ensure();
					if (active.kind === "durable") return active.transcript.map((row) => ({ ...row }));
					const rows: TranscriptMessage[] = [];
					for (const message of visibleMessages(active.session)) {
						rows.push({ role: String(message.role), text: textOf(message) });
					}
					return rows;
				}),

			status: async (_args, ctx) => {
				void ctx;
				const start = startData();
				const existing = runtimes.get(key);
				if (existing === undefined) {
					return {
						loaded: false,
						sessionFile: start.sessionFile,
						cwd: start.cwd,
						messages: 0,
						streaming: false,
						model: "",
					};
				}
				if (existing.kind === "durable") {
					return {
						loaded: true,
						sessionFile: existing.start.sessionFile,
						cwd: existing.start.cwd,
						messages: existing.transcript.length,
						streaming: false,
						model: `${existing.model.provider}/${existing.model.id}`,
					};
				}
				const model = existing.session.model;
				return {
					loaded: true,
					sessionFile: existing.session.sessionFile ?? start.sessionFile,
					cwd: start.cwd,
					messages: visibleMessages(existing.session).length,
					streaming: existing.session.isStreaming,
					model: model === undefined ? "" : `${model.provider}/${model.id}`,
					thinkingLevel: existing.session.thinkingLevel,
					thinkingLevels: existing.session.getAvailableThinkingLevels() as string[],
				};
			},

			abort: async (_args, ctx) => {
				void ctx;
				const existing = runtimes.get(key);
				if (existing === undefined) return { aborted: false };
				if (existing.kind === "durable") {
					if (existing.session === undefined && existing.creatingSession === undefined) {
						return { aborted: false };
					}
					for (const pending of [...existing.approvals.values()]) pending.resolve(false);
					try {
						const session = await ensureSession(existing);
						await session.abort();
						// A queued follow-up never starts after the abort: settle it so its bridge record
						// terminates instead of leaving event consumers waiting for its end marker.
						const queued = existing.queuedSubmission;
						existing.queuedSubmission = undefined;
						if (queued !== undefined) await queued.abort().catch(() => {});
						return { aborted: true };
					} catch {
						return { aborted: false };
					}
				}
				for (const pending of [...existing.approvals.values()]) pending.resolve(false);
				await existing.session.abort();
				return { aborted: true };
			},

			approvals: async (_args, ctx) => {
				void ctx;
				const active = runtimes.get(key) ?? (await ensure());
				return [...active.approvals.values()].map((entry) => ({ ...entry.row }));
			},

			respondApproval: async ({ id, allow, acceptedHunks }, ctx) => {
				void ctx;
				const active = runtimes.get(key);
				const pending = active?.approvals.get(id);
				if (pending === undefined) return { resolved: false };
				pending.resolve(resolveHunkApproval(pending.args, allow, acceptedHunks));
				return { resolved: true };
			},

			tasks: async (_args, ctx) => {
				void ctx;
				// Never spins a runtime up to answer: sub-agents belong to a loaded AgentSession (a durable or a
				// not-yet-loaded session reports none), while background processes and workflow runs are
				// process-wide registries this worker fills as the session's tools start them.
				const snapshot: SessionTasksSnapshot = sessionTasksSnapshot(agentSession());
				return JSON.stringify(snapshot);
			},

			killSubagent: async ({ id }, ctx) => {
				void ctx;
				const session = agentSession();
				if (session === undefined) throw new Error(`Unknown sub-agent: ${id}`);
				const record = killSessionSubAgent(session, id);
				if (record === undefined) throw new Error(`Unknown sub-agent: ${id}`);
				return JSON.stringify(record);
			},

			removeSubagent: async ({ id }, ctx) => {
				void ctx;
				const session = agentSession();
				return session !== undefined && removeSessionSubAgent(session, id);
			},

			rerunSubagent: async ({ id }, ctx) => {
				void ctx;
				const session = agentSession();
				if (session === undefined) throw new Error(`Unknown sub-agent: ${id}`);
				return rerunSessionSubAgent(session, id);
			},

			stopWorkflowRun: async ({ id }, ctx) => {
				void ctx;
				return stopSessionWorkflowRun(id);
			},

			events: async ({ after }, ctx) => {
				void ctx;
				// Not behind the turn queue: events must be readable while a turn is running.
				const active = runtimes.get(key) ?? (await ensure());
				return active.eventLog.rows.filter((row) => row.seq > after).map((row) => ({ ...row }));
			},

			cancel: (_args, ctx) =>
				serial(async () => {
					void ctx;
					const existing = runtimes.get(key);
					if (existing === undefined) return { cancelled: false };
					for (const pending of [...existing.approvals.values()]) pending.resolve(false);
					if (existing.kind === "agent") existing.session.dispose();
					else {
						await existing.session?.close().catch(() => {});
						await existing.storage.close(BACKGROUND_CONTEXT).catch(() => {});
						await existing.store.close(BACKGROUND_CONTEXT).catch(() => {});
					}
					unregisterFaux(existing);
					runtimes.delete(key);
					hub.touch();
					return { cancelled: true };
				}),
		};
	});
});
