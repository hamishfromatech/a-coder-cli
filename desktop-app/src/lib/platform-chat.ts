// Platform-chat adapter: routes desktop chat prompts through the local platform server's session worker
// (`/api/sessions/:id/turn`) instead of the legacy engine RPC. Enabled by the `platformChat` local pref.

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ImageContent, ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";
import { usePlatformConnectionStore } from "../stores/platform-connection-store";
import { usePlatformSessionStore } from "../stores/platform-session-store";
import { usePlatformTabsStore } from "../stores/platform-tabs-store";
import type { UiRequest } from "../stores/session-store";
import { useSessionStore } from "../stores/session-store";
import { useSettingsStore } from "../stores/settings-store";
import { toast } from "../stores/toast-store";
import { useToolProgressStore } from "../stores/tool-progress-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import { maybeRevealCanvas } from "./canvas-reveal";
import { readModelEffort } from "./model-effort";
import * as rpc from "./rpc";
import {
	platformDeliver,
	platformLive,
	platformMarkRead,
	platformPrepareSession,
	platformRequest,
	platformRespondApproval,
	platformRewind,
	platformSessionModel,
	platformSessionSetThinkingLevel,
	platformSessionStatus,
	platformTranscript,
	platformTurn,
	platformUnavailable,
	type PlatformApproval,
	type PlatformAttachment,
	type PlatformDeliverResult,
	type PlatformDeliveryMode,
	type PlatformLive,
} from "./platform-server";

const SESSION_OVERRIDE_KEY = "a-coder-platform-chat-session";
const WORKSPACE_KEY = "a-coder-platform-workspace";

/**
 * A platform failure the adapter already surfaced as a toast. Callers that
 * catch a prompt/deliver error use this to avoid stacking a second toast for
 * the same failure on top of it.
 */
export class PlatformChatError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "PlatformChatError";
	}
}

/** Put a platform failure in front of the user once, and mark it as shown. */
function surfaced(title: string, error: unknown): PlatformChatError {
	const message = error instanceof Error ? error.message : String(error);
	toast.error(title, message);
	return new PlatformChatError(message);
}

export type PlatformWorkspaceRef = {
	readonly id: string;
	readonly name: string;
	readonly cwd?: string;
};

function createPlatformSessionId(): string {
	const randomId = globalThis.crypto?.randomUUID?.();
	return randomId ?? `platform-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Ensure the platform session has a tab and keep its label/workspace current. */
function ensurePlatformTab(
	sessionId: string,
	name?: string,
	workspace?: PlatformWorkspaceRef,
): void {
	const existing = usePlatformTabsStore.getState().tabs.find((tab) => tab.id === sessionId);
	const fallbackName =
		existing?.name ??
		useSessionStore.getState().sessionName?.trim() ??
		"";
	usePlatformTabsStore.getState().ensureTab({
		id: sessionId,
		name: name?.trim() || fallbackName || "Platform session",
		...(workspace
			? {
					workspaceId: workspace.id,
					workspaceName: workspace.name,
					...(workspace.cwd ? { cwd: workspace.cwd } : {}),
				}
			: {}),
	});
}

function readPlatformWorkspace(): PlatformWorkspaceRef | null {
	try {
		if (typeof globalThis.localStorage === "undefined") return null;
		const raw = globalThis.localStorage.getItem(WORKSPACE_KEY);
		if (!raw) return null;
		const parsed: unknown = JSON.parse(raw);
		if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
		const record = parsed as Record<string, unknown>;
		if (typeof record.id !== "string" || typeof record.name !== "string") return null;
		return {
			id: record.id,
			name: record.name,
			...(typeof record.cwd === "string" ? { cwd: record.cwd } : {}),
		};
	} catch {
		return null;
	}
}

let activePlatformWorkspace: PlatformWorkspaceRef | null = readPlatformWorkspace();

export function platformWorkspace(): PlatformWorkspaceRef | null {
	return activePlatformWorkspace;
}

export function setPlatformWorkspace(workspace: PlatformWorkspaceRef | null): void {
	activePlatformWorkspace = workspace;
	try {
		if (typeof globalThis.localStorage === "undefined") return;
		if (workspace === null) globalThis.localStorage.removeItem(WORKSPACE_KEY);
		else globalThis.localStorage.setItem(WORKSPACE_KEY, JSON.stringify(workspace));
	} catch {
		// storage unavailable: keep the in-memory selection
	}
}

function readSessionOverride(): string | null {
	try {
		return typeof globalThis.localStorage === "undefined"
			? null
			: globalThis.localStorage.getItem(SESSION_OVERRIDE_KEY);
	} catch {
		return null;
	}
}

// The override lives in a store so every session surface (sidebar highlight,
// titlebar tab) re-renders on a switch, wherever it was triggered from.
usePlatformSessionStore.getState().setActiveId(readSessionOverride());

/**
 * Platform chat is the desktop default; it stays off when the user turned the
 * pref off or when the platform server is known to be unreachable (the legacy
 * engine pipeline is the fallback).
 */
export function platformChatEnabled(): boolean {
	return useSettingsStore.getState().platformChat && usePlatformConnectionStore.getState().status !== "disconnected";
}

/** Reactive form of `platformChatEnabled` for components that render platform vs legacy UI. */
export function usePlatformChatEnabled(): boolean {
	const pref = useSettingsStore((state) => state.platformChat);
	const disconnected = usePlatformConnectionStore((state) => state.status === "disconnected");
	return pref && !disconnected;
}

/** Choose a listed platform session to chat in (null returns to the engine session id mapping). */
export function setPlatformChatSession(sessionId: string | null): void {
	usePlatformSessionStore.getState().setActiveId(sessionId);
	try {
		if (typeof globalThis.localStorage === "undefined") return;
		if (sessionId === null) globalThis.localStorage.removeItem(SESSION_OVERRIDE_KEY);
		else globalThis.localStorage.setItem(SESSION_OVERRIDE_KEY, sessionId);
	} catch {
		// Private mode / storage unavailable: in-memory selection still works for this run.
	}
}

export function platformChatSessionOverride(): string | null {
	return usePlatformSessionStore.getState().activeId;
}

/** Stable session id for the platform worker: the engine session id if known, else the session file stem. */
export function platformSessionId(): string {
	const override = platformChatSessionOverride();
	if (override !== null) return override;
	const state = useSessionStore.getState();
	if (state.sessionId) return state.sessionId;
	const file = state.sessionFile;
	if (file) {
		const stem = file.split(/[\\/]/).pop()?.replace(/\.jsonl$/i, "");
		if (stem) return stem;
	}
	return "desktop";
}

function platformAssistantMessage(text: string): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text }],
		api: "faux",
		provider: "a-coder-platform" as AssistantMessage["provider"],
		model: "platform",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: Date.now(),
	};
}

type LooseSessionEvent = {
	readonly type?: unknown;
	readonly message?: AgentMessage;
	readonly toolCallId?: unknown;
	readonly toolName?: unknown;
	readonly isError?: unknown;
	readonly queued?: unknown;
};

type AppliedPlatformEvent = {
	readonly assistantEnd: boolean;
	readonly queuedTurnEnd: boolean;
};

const NOT_APPLIED: AppliedPlatformEvent = { assistantEnd: false, queuedTurnEnd: false };

/**
 * Applies one AgentSession event to the desktop stores. `assistantEnd` reports a committed final assistant
 * message; `queuedTurnEnd` reports the session worker's end marker for a delivered follow-up turn.
 */
function applyPlatformEvent(raw: string): AppliedPlatformEvent {
	let event: LooseSessionEvent;
	try {
		const parsed: unknown = JSON.parse(raw);
		if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return NOT_APPLIED;
		event = parsed as LooseSessionEvent;
	} catch {
		return NOT_APPLIED;
	}
	const store = useSessionStore.getState();
	switch (event.type) {
		case "agent_start":
			store.setIsStreaming(true);
			break;
		case "message_update": {
			const message = event.message;
			if (message !== undefined && message.role === "assistant") {
				store.setStreamingMessage(message as AssistantMessage);
			}
			break;
		}
		case "message_end": {
			const message = event.message;
			if (message === undefined) break;
			if (message.role === "assistant") {
				store.setStreamingMessage(null);
				store.commitAssistantMessage(message as AssistantMessage);
				return { assistantEnd: true, queuedTurnEnd: false };
			}
			if (message.role === "toolResult") {
				const result = message as ToolResultMessage & { readonly details?: unknown };
				maybeRevealCanvas(result);
				const messages = useSessionStore.getState().messages;
				const index = messages.findLastIndex(
					(entry) =>
						entry.role === "toolResult" &&
						(entry as ToolResultMessage).toolCallId === result.toolCallId,
				);
				if (index >= 0) {
					useSessionStore.getState().setMessages([
						...messages.slice(0, index),
						result,
						...messages.slice(index + 1),
					]);
				} else {
					useSessionStore.getState().appendMessage(result);
				}
			}
			break;
		}
		case "tool_execution_start":
			if (typeof event.toolCallId === "string" && typeof event.toolName === "string") {
				useToolProgressStore.getState().start(event.toolCallId, event.toolName);
			}
			break;
		case "tool_execution_end":
			if (typeof event.toolCallId === "string") {
				useToolProgressStore.getState().end(event.toolCallId, event.isError === true);
			}
			break;
		case "agent_end":
			store.setStreamingMessage(null);
			// The synthesized end of a queued follow-up arrives outside any turn's drain loop, so the
			// matching agent_start must not leave the composer stuck in the streaming state.
			if (event.queued === true) store.setIsStreaming(false);
			return { assistantEnd: false, queuedTurnEnd: event.queued === true };
	}
	return NOT_APPLIED;
}

/** Reconciles the live snapshot's pending session-worker approvals with the desktop's inline permission UI requests. */
function reconcileApprovals(
	sessionId: string,
	approvals: readonly PlatformApproval[],
	shown: Map<string, string>,
): void {
	const current = new Set(approvals.map((approval) => approval.id));
	for (const [uiId, workerId] of [...shown]) {
		if (!current.has(workerId)) {
			shown.delete(uiId);
			const state = useSessionStore.getState();
			if (state.uiRequests.some((request) => request.id === uiId)) {
				state.resolveUiRequest(uiId, { cancelled: true });
			}
		}
	}
	for (const approval of approvals) {
		const uiId = `platform-${approval.id}`;
		if (shown.has(uiId)) continue;
		shown.set(uiId, approval.id);
		let preview: UiRequest["preview"] | undefined;
		if (typeof approval.preview === "string") {
			try {
				const parsed: unknown = JSON.parse(approval.preview);
				if (parsed !== null && typeof parsed === "object") preview = parsed as UiRequest["preview"];
			} catch {
				preview = undefined;
			}
		}
		let workflow: UiRequest["workflow"] | undefined;
		if (typeof approval.workflow === "string") {
			try {
				const parsed: unknown = JSON.parse(approval.workflow);
				if (parsed !== null && typeof parsed === "object") workflow = parsed as UiRequest["workflow"];
			} catch {
				workflow = undefined;
			}
		}
		const response = useSessionStore.getState().addUiRequest({
			id: uiId,
			method: "confirm",
			kind: "permission",
			title: `Allow ${approval.toolName}?`,
			message: approval.reason,
			toolName: approval.toolName,
			...(preview === undefined ? {} : { preview }),
			...(workflow === undefined ? {} : { workflow }),
		});
		void response
			.then((answer) => {
				shown.delete(uiId);
				return answer.acceptedHunks !== undefined
					? platformRespondApproval(sessionId, approval.id, answer.confirmed === true, answer.acceptedHunks)
					: platformRespondApproval(sessionId, approval.id, answer.confirmed === true);
			})
			.catch(() => {
				// The approval may have been withdrawn/aborted with the turn.
			});
	}
}

function clearShownApprovals(shown: Map<string, string>): void {
	for (const uiId of [...shown.keys()]) {
		shown.delete(uiId);
		const state = useSessionStore.getState();
		if (state.uiRequests.some((request) => request.id === uiId)) {
			state.resolveUiRequest(uiId, { cancelled: true });
		}
	}
}

const eventCursors = new Map<string, number>();
/** Delivered follow-up turns per session still awaiting their end marker. */
const queuedTurns = new Map<string, number>();
/** Cap on how long a turn's drain loop waits for an armed follow-up turn to finish. */
const QUEUED_TURN_GRACE_MS = 10 * 60_000;
let turnQueue: Promise<void> = Promise.resolve();

function enqueueTurn<T>(work: () => Promise<T>): Promise<T> {
	const next = turnQueue.then(work, work);
	turnQueue = next.then(
		() => undefined,
		() => undefined,
	);
	return next;
}

/** Long-poll hold for the live state member: under the server's 30 s cap and the proxy's request timeout. */
const LIVE_WAIT_MS = 25_000;
/** Backoff when a live read answers without the seq moving (a worker that just went away, or a stub). */
const LIVE_RETRY_MS = 50;

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Move a session's event cursor past events the desktop never streamed (initial sync/hydration). */
async function syncEventCursor(sessionId: string): Promise<number> {
	try {
		const live = await platformLive(sessionId, 0, 0);
		eventCursors.set(sessionId, live.seq);
		return live.seq;
	} catch {
		return eventCursors.get(sessionId) ?? 0;
	}
}

type DrainState = { cursor: number; sawAssistantEnd: boolean; queuedTurnEnd?: boolean };

/** Applies the live snapshot's event log after the cursor; a seq behind the cursor means a fresh worker runtime. */
function applyLiveEvents(sessionId: string, live: PlatformLive, state: DrainState): void {
	if (live.seq < state.cursor) state.cursor = 0;
	for (const row of live.events) {
		if (row.seq <= state.cursor) continue;
		state.cursor = row.seq;
		const applied = applyPlatformEvent(row.event);
		if (applied.assistantEnd) state.sawAssistantEnd = true;
		if (applied.queuedTurnEnd) state.queuedTurnEnd = true;
	}
	eventCursors.set(sessionId, Math.max(eventCursors.get(sessionId) ?? 0, state.cursor));
}

/** Applies one live snapshot: its events and its pending approvals. */
function applyLive(
	sessionId: string,
	live: PlatformLive,
	state: DrainState,
	shownApprovals: Map<string, string>,
): void {
	applyLiveEvents(sessionId, live, state);
	reconcileApprovals(sessionId, live.approvals, shownApprovals);
}

/** One wait-free live read for when following must stop right away (turn exit, failure). */
async function drainLiveOnce(
	sessionId: string,
	state: DrainState,
	shownApprovals: Map<string, string>,
): Promise<void> {
	let live: PlatformLive;
	try {
		live = await platformLive(sessionId, state.cursor, 0);
	} catch {
		return;
	}
	applyLive(sessionId, live, state, shownApprovals);
}

/** Converts composer image content into the platform worker's attachment shape. */
function attachmentsOf(images: readonly ImageContent[] | undefined): PlatformAttachment[] | undefined {
	if (images === undefined || images.length === 0) return undefined;
	return images.map((image) => ({ mimeType: image.mimeType, data: image.data }));
}

/** A brand-new worker has not received the composer's model/thinking choice yet; send it before its first turn. */
async function syncPlatformControlsBeforeTurn(sessionId: string): Promise<void> {
	try {
		const status = await platformSessionStatus(sessionId);
		if (status.loaded) return;
		const store = useSessionStore.getState();
		const model = store.model;
		if (model) {
			await platformSessionModel(sessionId, model.provider, model.id).catch(() => undefined);
		}
		const level = (model ? readModelEffort(model.provider, model.id) : undefined) ?? store.thinkingLevel;
		if (level) {
			const applied = await platformSessionSetThinkingLevel(sessionId, level).catch(() => undefined);
			if (applied && platformSessionId() === sessionId) {
				useSessionStore.getState().setThinkingLevel(applied.level);
			}
		}
	} catch {
		// Best effort: the worker keeps its defaults if the pre-turn control sync fails.
	}
}

/** Send one prompt turn to the platform session worker, streaming its events and committing its reply. */
async function runPlatformPrompt(text: string, images?: readonly ImageContent[]): Promise<void> {
	const attachments = attachmentsOf(images);
	{
		const store = useSessionStore.getState();
		const sessionId = platformSessionId();
		await syncPlatformControlsBeforeTurn(sessionId);
		// A stale armed counter (e.g. from a worker that died before emitting an end marker) must not stall
		// the next turn.
		queuedTurns.set(sessionId, 0);
		const previousMessages = store.messages;
		const userMessage: UserMessage = { role: "user", content: text, timestamp: Date.now() };
		store.appendMessage(userMessage);
		if (!store.sessionName) store.setSessionName(text.trim().slice(0, 60) || "Platform session");
		store.setRunId(store.runId + 1);
		store.setIsStreaming(true);
		store.setAbortRequested(false);
		const state: DrainState = {
			cursor: eventCursors.get(sessionId) ?? (await syncEventCursor(sessionId)),
			sawAssistantEnd: false,
		};
		const shownApprovals = new Map<string, string>();
		let polling = true;
		// Follows the session's live state member through the server's long-poll route: each request is held
		// until the live seq moves, so events and approvals arrive as they happen rather than on a timer.
		const pollTask = (async () => {
			while (polling) {
				const before = state.cursor;
				let live: PlatformLive;
				try {
					live = await platformLive(sessionId, state.cursor, LIVE_WAIT_MS);
				} catch {
					if (!polling) break;
					await sleep(LIVE_RETRY_MS);
					continue;
				}
				if (!polling) break;
				applyLive(sessionId, live, state, shownApprovals);
				if (state.queuedTurnEnd === true && (queuedTurns.get(sessionId) ?? 0) > 0) {
					queuedTurns.set(sessionId, (queuedTurns.get(sessionId) ?? 0) - 1);
					state.queuedTurnEnd = false;
				}
				// A snapshot that lands without moving the seq would come right back forever; pace it.
				if (live.seq === before) await sleep(LIVE_RETRY_MS);
			}
		})();
		try {
			const result =
				attachments === undefined ? await platformTurn(sessionId, text) : await platformTurn(sessionId, text, attachments);
			// A delivered follow-up may still be queued behind this turn: its synthesized bridge record
			// arrives after the turn resolves, so keep following until its end marker (or the grace cap).
			const grace = Date.now() + QUEUED_TURN_GRACE_MS;
			while ((queuedTurns.get(sessionId) ?? 0) > 0 && Date.now() < grace) {
				await sleep(LIVE_RETRY_MS);
			}
			polling = false;
			// The in-flight long-poll cannot be aborted through the proxy: it is abandoned (its answer is
			// ignored once `polling` is false) and a wait-free read picks up whatever landed by now.
			void pollTask.catch(() => undefined);
			await drainLiveOnce(sessionId, state, shownApprovals);
			const current = useSessionStore.getState();
			current.setStreamingMessage(null);
			if (!state.sawAssistantEnd) current.commitAssistantMessage(platformAssistantMessage(result.reply));
			// The answer is on screen in the active session, so it counts as read.
			void platformMarkRead(sessionId).catch(() => undefined);
		} catch (error) {
			polling = false;
			void pollTask.catch(() => undefined);
			const current = useSessionStore.getState();
			current.setMessages(previousMessages);
			current.setStreamingMessage(null);
			// The transcript is restored silently above; the failure itself still
			// has to reach the user, so it is toasted here (and marked so the
			// composer does not toast it a second time).
			// An unreachable server is not toasted here: the composer falls back to the legacy engine pipeline.
			if (platformUnavailable(error)) {
				throw error instanceof PlatformChatError ? error : new PlatformChatError(error instanceof Error ? error.message : String(error));
			}
			throw error instanceof PlatformChatError ? error : surfaced("Platform turn failed", error);
		} finally {
			polling = false;
			clearShownApprovals(shownApprovals);
			const current = useSessionStore.getState();
			current.setStreamingMessage(null);
			current.setIsStreaming(false);
			current.setAbortRequested(false);
		}
	}
}

export function platformChatPrompt(text: string, images?: readonly ImageContent[]): Promise<void> {
	return enqueueTurn(() => runPlatformPrompt(text, images));
}

/**
 * Rewinds the active platform session to just before the Nth non-empty user message, refreshing the
 * transcript so the next prompt (or the edit composer) starts from that point. Returns the user text.
 */
export function platformChatRewind(ordinal: number): Promise<string> {
	const sessionId = platformSessionId();
	return enqueueTurn(async () => {
		if (platformSessionId() !== sessionId) throw new Error("Session changed before rewind");
		try {
			const result = await platformRewind(sessionId, ordinal);
			await hydratePlatformTranscript(sessionId);
			return result.text;
		} catch (error) {
			throw error instanceof PlatformChatError ? error : surfaced("Failed to rewind message", error);
		}
	});
}

/** Retry from the Nth user message in the active platform session (rewind, then send it again). */
export function platformChatRetry(ordinal: number, fallbackText: string): Promise<void> {
	const sessionId = platformSessionId();
	return enqueueTurn(async () => {
		if (platformSessionId() !== sessionId) return;
		try {
			const result = await platformRewind(sessionId, ordinal);
			await hydratePlatformTranscript(sessionId);
			if (platformSessionId() !== sessionId) return;
			await runPlatformPrompt(result.text || fallbackText);
		} catch (error) {
			throw error instanceof PlatformChatError ? error : surfaced("Failed to retry message", error);
		}
	});
}

/**
 * Replace the chat store's messages with the platform worker's transcript for this session (called on startup
 * and session switches while platform chat is enabled). Returns false when skipped (streaming or no change).
 */
export async function hydratePlatformTranscript(sessionId: string = platformSessionId()): Promise<boolean> {
	if (useSessionStore.getState().isStreaming) return false;
	const rows = await platformTranscript(sessionId);
	// A slow fetch must not paint over a newer session switch or a turn started meanwhile.
	if (useSessionStore.getState().isStreaming) return false;
	if (platformSessionId() !== sessionId) return false;
	const messages: import("@earendil-works/pi-agent-core").AgentMessage[] = [];
	for (const row of rows) {
		if (row.role === "user") {
			messages.push({ role: "user", content: row.text, timestamp: Date.now() });
		} else if (row.role === "assistant") {
			messages.push(platformAssistantMessage(row.text));
		}
	}
	const store = useSessionStore.getState();
	store.setMessages(messages);
	store.setMessageCount(messages.length);
	store.setSessionLoading(false);
	// Skip events from turns already reflected in the transcript.
	await syncEventCursor(sessionId);
	// Seeing the transcript is the read mark: the newest answer on screen is now read.
	void platformMarkRead(sessionId).catch(() => undefined);
	await syncPlatformSessionControls(sessionId);
	ensurePlatformTab(sessionId, useSessionStore.getState().sessionName ?? undefined);
	return true;
}

/** Pull the active platform session's model and thinking level into the UI store. */
async function syncPlatformSessionControls(sessionId: string): Promise<void> {
	let status: Awaited<ReturnType<typeof platformSessionStatus>>;
	try {
		status = await platformSessionStatus(sessionId);
	} catch {
		return;
	}
	if (platformSessionId() !== sessionId) return;
	const store = useSessionStore.getState();
	const slash = status.model.indexOf("/");
	const provider = slash > 0 ? status.model.slice(0, slash) : undefined;
	const id = slash > 0 ? status.model.slice(slash + 1) : undefined;
	const preset = provider && id ? readModelEffort(provider, id) : undefined;
	const currentModel = store.model;
	if (status.loaded && provider && id) {
		// Thinking level first: a slow/unavailable engine catalog must not block it.
		if (preset) {
			if (preset !== status.thinkingLevel) {
				try {
					const applied = await platformSessionSetThinkingLevel(sessionId, preset);
					if (platformSessionId() === sessionId) useSessionStore.getState().setThinkingLevel(applied.level);
				} catch {
					if (platformSessionId() === sessionId && status.thinkingLevel) {
						useSessionStore.getState().setThinkingLevel(status.thinkingLevel);
					}
				}
			} else if (platformSessionId() === sessionId) {
				useSessionStore.getState().setThinkingLevel(preset);
			}
		} else if (status.thinkingLevel && platformSessionId() === sessionId) {
			useSessionStore.getState().setThinkingLevel(status.thinkingLevel);
		}
	} else if (!status.model) {
		// No worker yet: restore the model's remembered effort preset for the composer, and the
		// first turn will push it (with the selected model) to the worker before submitting.
		const idlePreset = currentModel ? readModelEffort(currentModel.provider, currentModel.id) : undefined;
		if (idlePreset) store.setThinkingLevel(idlePreset);
		else if (status.thinkingLevel) store.setThinkingLevel(status.thinkingLevel);
		return;
	}
	if (!provider || !id) return;
	if (currentModel?.provider === provider && currentModel?.id === id) return;
	try {
		const available = await Promise.race([
			rpc.sendCommand({ type: "get_available_models" }) as Promise<{
				models?: Array<{ provider: string; id: string; name?: string }>;
			}>,
			new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 1_000)),
		]);
		const model = available?.models?.find((candidate) => candidate.provider === provider && candidate.id === id);
		if (model && platformSessionId() === sessionId) useSessionStore.getState().setModel(model as never);
	} catch {
		// The worker's model stays authoritative; the next catalog refresh can fill the display object.
	}
}

/** Apply a model choice to the active platform session; returns the model object and clamped thinking. */
export async function platformChatSetModel(
	provider: string,
	id: string,
): Promise<{ readonly thinkingLevel: string }> {
	const sessionId = platformSessionId();
	const result = await platformSessionModel(sessionId, provider, id);
	if (platformSessionId() !== sessionId) return { thinkingLevel: result.thinkingLevel };
	const store = useSessionStore.getState();
	store.setThinkingLevel(result.thinkingLevel);
	return { thinkingLevel: result.thinkingLevel };
}

/** Set the active platform session's thinking level and return the effective (clamped) level. */
export async function platformChatSetThinkingLevel(level: string): Promise<string> {
	const sessionId = platformSessionId();
	const result = await platformSessionSetThinkingLevel(sessionId, level);
	if (platformSessionId() === sessionId) useSessionStore.getState().setThinkingLevel(result.level);
	return result.level;
}

/** Open a listed platform session in chat: select it, set its name and hydrate its transcript. */
export async function openPlatformSession(
	sessionId: string,
	name?: string,
	workspace?: PlatformWorkspaceRef,
): Promise<boolean> {
	setPlatformChatSession(sessionId);
	if (workspace) setPlatformWorkspace(workspace);
	if (name) useSessionStore.getState().setSessionName(name);
	ensurePlatformTab(sessionId, name, workspace);
	useSessionStore.getState().setSessionLoading(true);
	try {
		return await hydratePlatformTranscript(sessionId);
	} finally {
		useSessionStore.getState().setSessionLoading(false);
	}
}

/** Open a platform workspace: prepare a fresh session id for its cwd and switch chat to it. */
export async function openPlatformWorkspace(workspace: {
	readonly id: string;
	readonly name: string;
	readonly cwd?: string;
}): Promise<void> {
	const sessionId = createPlatformSessionId();
	await platformPrepareSession(sessionId, {
		...(workspace.cwd ? { cwd: workspace.cwd } : {}),
		workspaceId: workspace.id,
	});
	setPlatformChatSession(sessionId);
	setPlatformWorkspace({
		id: workspace.id,
		name: workspace.name,
		...(workspace.cwd ? { cwd: workspace.cwd } : {}),
	});
	ensurePlatformTab(sessionId, workspace.name, {
		id: workspace.id,
		name: workspace.name,
		...(workspace.cwd ? { cwd: workspace.cwd } : {}),
	});
	const store = useSessionStore.getState();
	store.setMessages([]);
	store.setMessageCount(0);
	store.setSessionName(workspace.name);
	store.setStreamingMessage(null);
	store.setIsStreaming(false);
	store.setAbortRequested(false);
	store.setSessionLoading(false);
	if (workspace.cwd) useWorkspaceStore.getState().setCurrent(workspace.cwd);
}

/**
 * Start a fresh platform chat from any surface (titlebar tab strip, session
 * rail): a newly prepared platform session in the active workspace, or a fresh
 * platform session in the current cwd when no workspace is selected. Every call
 * gets its own tab instead of replacing the active one.
 */
export async function newPlatformSession(): Promise<void> {
	const workspace = platformWorkspace();
	if (workspace !== null) {
		await openPlatformWorkspace(workspace);
		return;
	}
	const sessionId = createPlatformSessionId();
	const cwd = useWorkspaceStore.getState().current || undefined;
	await platformPrepareSession(sessionId, cwd === undefined ? {} : { cwd });
	setPlatformChatSession(sessionId);
	ensurePlatformTab(sessionId, "New session");
	const store = useSessionStore.getState();
	store.setMessages([]);
	store.setMessageCount(0);
	store.setSessionName(null);
	store.setStreamingMessage(null);
	store.setIsStreaming(false);
	store.setAbortRequested(false);
	store.setSessionLoading(false);
}

/** Return to the engine session id mapping and hydrate that session's platform transcript. */
export async function useCurrentEngineSession(): Promise<boolean> {
	setPlatformChatSession(null);
	return await hydratePlatformTranscript(platformSessionId());
}

/**
 * Deliver a prompt into the active platform session without starting a new turn (steer / follow-up).
 * A delivered message is echoed into the chat locally (the worker records it in the bridge), and a
 * follow-up arms the running turn's drain loop to wait for the queued turn's end marker so its reply
 * and approvals stream in without a rehydration. Failures are toasted here, like turn failures, so
 * callers only need to handle control flow.
 */
export async function platformChatDeliver(
	prompt: string,
	mode: PlatformDeliveryMode = "steer",
	images?: readonly ImageContent[],
): Promise<PlatformDeliverResult> {
	let result: PlatformDeliverResult;
	try {
		const attachments = attachmentsOf(images);
		result =
			attachments === undefined
				? await platformDeliver(platformSessionId(), prompt, mode)
				: await platformDeliver(platformSessionId(), prompt, mode, attachments);
	} catch (error) {
		throw surfaced(mode === "followUp" ? "Failed to queue message" : "Failed to steer the turn", error);
	}
	if (!result.delivered) {
		// Non-durable runtime: the worker cannot inject or queue mid-session, so fall back to a
		// regular serial turn (the previous behaviour).
		await platformChatPrompt(prompt, images);
		return { delivered: true };
	}
	const sessionId = platformSessionId();
	const store = useSessionStore.getState();
	if (!store.sessionName) store.setSessionName(prompt.trim().slice(0, 60) || "Platform session");
	const userMessage: UserMessage = { role: "user", content: prompt, timestamp: Date.now() };
	store.appendMessage(userMessage);
	if (mode === "followUp") {
		queuedTurns.set(sessionId, (queuedTurns.get(sessionId) ?? 0) + 1);
	}
	return result;
}

/** Abort the platform session worker's in-flight turn (best effort). */
export async function platformChatAbort(): Promise<void> {
	try {
		await platformRequest("POST", `/api/sessions/${encodeURIComponent(platformSessionId())}/abort`, {});
	} catch {
		// Best effort: the turn may not have started a worker yet.
	}
}
