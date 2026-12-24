// Platform-chat adapter: routes desktop chat prompts through the local platform server's session worker
// (`/api/sessions/:id/turn`) instead of the legacy engine RPC. Enabled by the `platformChat` local pref.

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";
import { usePlatformSessionStore } from "../stores/platform-session-store";
import type { UiRequest } from "../stores/session-store";
import { useSessionStore } from "../stores/session-store";
import { useSettingsStore } from "../stores/settings-store";
import { toast } from "../stores/toast-store";
import { useToolProgressStore } from "../stores/tool-progress-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import { startNewSession } from "./new-session";
import {
	platformApprovals,
	platformDeliver,
	platformEvents,
	platformPrepareSession,
	platformRequest,
	platformRespondApproval,
	platformTranscript,
	platformTurn,
	type PlatformApproval,
	type PlatformDeliverResult,
	type PlatformDeliveryMode,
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

export function platformChatEnabled(): boolean {
	return useSettingsStore.getState().platformChat;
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
				const result = message as ToolResultMessage;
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

/** Turns pending session-worker approvals into the desktop's inline permission UI requests. */
async function drainApprovals(sessionId: string, shown: Map<string, string>): Promise<void> {
	let approvals: PlatformApproval[];
	try {
		approvals = await platformApprovals(sessionId);
	} catch {
		return;
	}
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

function enqueueTurn(work: () => Promise<void>): Promise<void> {
	const next = turnQueue.then(work, work);
	turnQueue = next.then(
		() => undefined,
		() => undefined,
	);
	return next;
}

/** Move a session's event cursor past events the desktop never streamed (initial sync/hydration). */
async function syncEventCursor(sessionId: string): Promise<number> {
	try {
		const rows = await platformEvents(sessionId, 0);
		const last = rows.reduce((max, row) => Math.max(max, row.seq), 0);
		eventCursors.set(sessionId, last);
		return last;
	} catch {
		return eventCursors.get(sessionId) ?? 0;
	}
}

type DrainState = { cursor: number; sawAssistantEnd: boolean; queuedTurnEnd?: boolean };

async function drainEvents(sessionId: string, state: DrainState): Promise<void> {
	let rows;
	try {
		rows = await platformEvents(sessionId, state.cursor);
	} catch {
		return;
	}
	for (const row of rows) {
		if (row.seq <= state.cursor) continue;
		state.cursor = row.seq;
		const applied = applyPlatformEvent(row.event);
		if (applied.assistantEnd) state.sawAssistantEnd = true;
		if (applied.queuedTurnEnd) state.queuedTurnEnd = true;
	}
	eventCursors.set(sessionId, Math.max(eventCursors.get(sessionId) ?? 0, state.cursor));
}

/** Send one prompt turn to the platform session worker, streaming its events and committing its reply. */
export async function platformChatPrompt(text: string, images?: readonly unknown[]): Promise<void> {
	if (images !== undefined && images.length > 0) {
		throw new Error("Attachments are not supported by the platform session worker yet.");
	}
	return enqueueTurn(async () => {
		const store = useSessionStore.getState();
		const sessionId = platformSessionId();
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
		const pollTask = (async () => {
			while (polling) {
				await drainEvents(sessionId, state);
				await drainApprovals(sessionId, shownApprovals);
				if (state.queuedTurnEnd === true && (queuedTurns.get(sessionId) ?? 0) > 0) {
					queuedTurns.set(sessionId, (queuedTurns.get(sessionId) ?? 0) - 1);
					state.queuedTurnEnd = false;
				}
				if (!polling) break;
				await new Promise((resolve) => setTimeout(resolve, 90));
			}
		})();
		try {
			const result = await platformTurn(sessionId, text);
			// A delivered follow-up may still be queued behind this turn: its synthesized bridge record
			// arrives after the turn resolves, so keep draining until its end marker (or the grace cap).
			const grace = Date.now() + QUEUED_TURN_GRACE_MS;
			while ((queuedTurns.get(sessionId) ?? 0) > 0 && Date.now() < grace) {
				await new Promise((resolve) => setTimeout(resolve, 90));
			}
			polling = false;
			await pollTask;
			await drainEvents(sessionId, state);
			await drainApprovals(sessionId, shownApprovals);
			const current = useSessionStore.getState();
			current.setStreamingMessage(null);
			if (!state.sawAssistantEnd) current.commitAssistantMessage(platformAssistantMessage(result.reply));
		} catch (error) {
			polling = false;
			await pollTask;
			const current = useSessionStore.getState();
			current.setMessages(previousMessages);
			current.setStreamingMessage(null);
			// The transcript is restored silently above; the failure itself still
			// has to reach the user, so it is toasted here (and marked so the
			// composer does not toast it a second time).
			throw error instanceof PlatformChatError ? error : surfaced("Platform turn failed", error);
		} finally {
			polling = false;
			clearShownApprovals(shownApprovals);
			const current = useSessionStore.getState();
			current.setStreamingMessage(null);
			current.setIsStreaming(false);
			current.setAbortRequested(false);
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
	return true;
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
	const randomId = globalThis.crypto?.randomUUID?.();
	const sessionId = randomId ?? `ws-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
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
 * rail): a newly prepared session in the active workspace, or — with no
 * workspace selected — a fresh engine session, whose id the platform id
 * derivation follows.
 */
export async function newPlatformSession(): Promise<void> {
	const workspace = platformWorkspace();
	if (workspace !== null) {
		await openPlatformWorkspace(workspace);
		return;
	}
	setPlatformChatSession(null);
	await startNewSession();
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
	images?: readonly unknown[],
): Promise<PlatformDeliverResult> {
	if (images !== undefined && images.length > 0) {
		throw new Error("Attachments are not supported by the platform session worker yet.");
	}
	let result: PlatformDeliverResult;
	try {
		result = await platformDeliver(platformSessionId(), prompt, mode);
	} catch (error) {
		throw surfaced(mode === "followUp" ? "Failed to queue message" : "Failed to steer the turn", error);
	}
	if (!result.delivered) {
		// Non-durable runtime: the worker cannot inject or queue mid-session, so fall back to a
		// regular serial turn (the previous behaviour).
		await platformChatPrompt(prompt);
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
