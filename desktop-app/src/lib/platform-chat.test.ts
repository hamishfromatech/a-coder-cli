import { beforeEach, describe, expect, it, vi } from "vitest";

const platformTurnMock = vi.fn();
const platformDeliverMock = vi.fn();
const platformRewindMock = vi.fn();
const platformSessionStatusMock = vi.fn();
const platformSessionModelMock = vi.fn();
const platformSessionSetThinkingLevelMock = vi.fn();
const platformRequestMock = vi.fn();
const platformTranscriptMock = vi.fn();
const platformLiveMock = vi.fn();
const platformPrepareSessionMock = vi.fn();
const platformRespondApprovalMock = vi.fn();
const startNewSessionMock = vi.fn();

vi.mock("./platform-server", () => ({
	platformTurn: (...args: unknown[]) => platformTurnMock(...args),
	platformDeliver: (...args: unknown[]) => platformDeliverMock(...args),
	platformRewind: (...args: unknown[]) => platformRewindMock(...args),
	platformSessionStatus: (...args: unknown[]) => platformSessionStatusMock(...args),
	platformSessionModel: (...args: unknown[]) => platformSessionModelMock(...args),
	platformSessionSetThinkingLevel: (...args: unknown[]) => platformSessionSetThinkingLevelMock(...args),
	platformRequest: (...args: unknown[]) => platformRequestMock(...args),
	platformTranscript: (...args: unknown[]) => platformTranscriptMock(...args),
	platformMarkRead: async (id: string) => ({ id, answeredAt: 0, readAt: null, unread: false }),
	platformLive: (...args: unknown[]) => platformLiveMock(...args),
	platformPrepareSession: (...args: unknown[]) => platformPrepareSessionMock(...args),
	platformRespondApproval: (...args: unknown[]) => platformRespondApprovalMock(...args),
	platformUnavailable: (error: unknown) =>
		(error instanceof Error ? error.message : String(error)).includes("no platform server found"),
}));

vi.mock("./new-session", () => ({
	startNewSession: (...args: unknown[]) => startNewSessionMock(...args),
}));

import { usePlatformSessionStore } from "../stores/platform-session-store";
import { usePlatformTabsStore } from "../stores/platform-tabs-store";
import { useSessionStore } from "../stores/session-store";
import { useSettingsStore } from "../stores/settings-store";
import { useToastStore } from "../stores/toast-store";
import { useUiStore } from "../stores/ui-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import {
	hydratePlatformTranscript,
	newPlatformSession,
	openPlatformSession,
	openPlatformWorkspace,
	platformChatAbort,
	platformChatDeliver,
	platformChatEnabled,
	platformWorkspace,
	PlatformChatError,
	platformChatPrompt,
	platformChatRetry,
	platformChatSetModel,
	platformChatSetThinkingLevel,
	platformSessionId,
	setPlatformChatSession,
	setPlatformWorkspace,
} from "./platform-chat";

describe("platform chat adapter", () => {
	beforeEach(() => {
		platformTurnMock.mockReset();
		platformDeliverMock.mockReset();
		platformRequestMock.mockReset();
		platformTranscriptMock.mockReset();
		platformLiveMock.mockReset();
		platformPrepareSessionMock.mockReset();
		platformRespondApprovalMock.mockReset();
		startNewSessionMock.mockReset();
		useToastStore.getState().clear();
		useSettingsStore.setState({ platformChat: false });
		setPlatformChatSession(null);
		setPlatformWorkspace(null);
		usePlatformTabsStore.getState().clear();
		platformLiveMock.mockResolvedValue({ seq: 0, events: [], approvals: [] });
		useSessionStore.setState({
			messages: [],
			sessionId: "s1",
			sessionFile: null,
			sessionName: null,
			runId: 0,
			isStreaming: false,
			abortRequested: false,
			streamingMessage: null,
		});
	});

	it("derives a session id from the engine session id or session file", () => {
		expect(platformSessionId()).toBe("s1");
		useSessionStore.setState({ sessionId: null, sessionFile: "/tmp/sessions/abc.jsonl" });
		expect(platformSessionId()).toBe("abc");
		useSessionStore.setState({ sessionFile: null });
		expect(platformSessionId()).toBe("desktop");
	});

	it("hydrates the platform session's thinking level with its transcript", async () => {
		setPlatformChatSession("session-b");
		useSessionStore.setState({ model: { provider: "llama-cpp", id: "qwen4", name: "qwen4" } as never });
		platformTranscriptMock.mockResolvedValue([{ role: "user", text: "hi" }]);
		platformSessionStatusMock.mockResolvedValue({
			loaded: true,
			sessionFile: "/tmp/session-b.jsonl",
			cwd: "/tmp",
			messages: 1,
			streaming: false,
			model: "llama-cpp/qwen4",
			thinkingLevel: "xhigh",
			thinkingLevels: ["off", "low", "medium", "high", "xhigh"],
		});

		await hydratePlatformTranscript("session-b");

		expect(platformSessionStatusMock).toHaveBeenCalledWith("session-b");
		expect(useSessionStore.getState().thinkingLevel).toBe("xhigh");
	});

	it("applies model and thinking level to the active platform session", async () => {
		setPlatformChatSession("session-b");
		platformSessionModelMock.mockResolvedValue({
			model: "llama-cpp/qwen4",
			thinkingLevel: "high",
			thinkingLevels: ["off", "low", "medium", "high", "xhigh"],
		});
		platformSessionSetThinkingLevelMock.mockResolvedValue({
			level: "xhigh",
			levels: ["off", "low", "medium", "high", "xhigh"],
		});

		expect(await platformChatSetModel("llama-cpp", "qwen4")).toEqual({ thinkingLevel: "high" });
		expect(platformSessionModelMock).toHaveBeenCalledWith("session-b", "llama-cpp", "qwen4");
		expect(useSessionStore.getState().thinkingLevel).toBe("high");

		expect(await platformChatSetThinkingLevel("xhigh")).toBe("xhigh");
		expect(platformSessionSetThinkingLevelMock).toHaveBeenCalledWith("session-b", "xhigh");
		expect(useSessionStore.getState().thinkingLevel).toBe("xhigh");
	});

	it("retries the active platform session rather than the engine session", async () => {
		useSettingsStore.setState({ platformChat: true });
		setPlatformChatSession("session-b");
		platformRewindMock.mockResolvedValue({ text: "hi", messages: 0 });
		platformTranscriptMock.mockResolvedValue([]);
		platformTurnMock.mockResolvedValue({
			reply: "Echo: hi",
			messages: 2,
			sessionFile: "/tmp/session-b.jsonl",
		});
		platformLiveMock.mockResolvedValue({ seq: 0, events: [], approvals: [] });

		await platformChatRetry(0, "hi");

		expect(platformRewindMock).toHaveBeenCalledWith("session-b", 0);
		expect(platformTurnMock).toHaveBeenCalledWith("session-b", "hi");
		const state = useSessionStore.getState();
		expect(state.messages).toHaveLength(2);
		expect(state.messages[0]).toMatchObject({ role: "user", content: "hi" });
		expect(state.messages[1]).toMatchObject({ role: "assistant" });
	});

	it("sends a turn through the platform worker and commits user + assistant messages", async () => {
		useSettingsStore.setState({ platformChat: true });
		expect(platformChatEnabled()).toBe(true);
		platformTurnMock.mockResolvedValue({ reply: "Echo: hi", messages: 2, sessionFile: "/tmp/s1.jsonl" });
		await platformChatPrompt("hi");
		expect(platformTurnMock).toHaveBeenCalledWith("s1", "hi");
		const state = useSessionStore.getState();
		expect(state.messages).toHaveLength(2);
		expect(state.messages[0]).toMatchObject({ role: "user", content: "hi" });
		expect(state.messages[1]).toMatchObject({
			role: "assistant",
			content: [{ type: "text", text: "Echo: hi" }],
		});
		expect(state.sessionName).toBe("hi");
		expect(state.isStreaming).toBe(false);
		expect(state.abortRequested).toBe(false);
	});

	it("forwards image attachments to platform turns and steers", async () => {
		useSettingsStore.setState({ platformChat: true });
		const image = { type: "image" as const, mimeType: "image/png", data: "aGk=" };
		platformTurnMock.mockResolvedValue({ reply: "Echo: look", messages: 2, sessionFile: "/tmp/s1.jsonl" });
		await platformChatPrompt("look", [image]);
		expect(platformTurnMock).toHaveBeenCalledWith("s1", "look", [{ mimeType: "image/png", data: "aGk=" }]);

		platformDeliverMock.mockResolvedValue({ delivered: true, id: "d-img" });
		await platformChatDeliver("also look", "steer", [image]);
		expect(platformDeliverMock).toHaveBeenCalledWith("s1", "also look", "steer", [
			{ mimeType: "image/png", data: "aGk=" },
		]);
	});

	it("restores the transcript and clears streaming when the turn fails", async () => {
		platformTurnMock.mockRejectedValue(new Error("worker failed"));
		const before = useSessionStore.getState().messages;
		await expect(platformChatPrompt("hello")).rejects.toThrow("worker failed");
		expect(useSessionStore.getState().messages).toBe(before);
		expect(useSessionStore.getState().isStreaming).toBe(false);
	});

	it("rethrows an unreachable-server failure without a toast so the composer can fall back", async () => {
		platformTurnMock.mockRejectedValue(new Error("no platform server found (no server.json)"));
		const failure = await platformChatPrompt("hello").catch((error: unknown) => error);
		expect(failure).toBeInstanceOf(PlatformChatError);
		expect(useToastStore.getState().toasts).toHaveLength(0);
		expect(useSessionStore.getState().isStreaming).toBe(false);
	});

	it("toasts the failure and marks it as already surfaced", async () => {
		useToastStore.getState().clear();
		platformTurnMock.mockRejectedValue(new Error("worker failed"));
		const failure = await platformChatPrompt("hello").catch((error: unknown) => error);
		expect(failure).toBeInstanceOf(PlatformChatError);
		const toasts = useToastStore.getState().toasts;
		expect(toasts).toHaveLength(1);
		expect(toasts[0]).toMatchObject({
			kind: "error",
			title: "Platform turn failed",
			message: "worker failed",
		});
	});

	it("does not toast when the turn succeeds", async () => {
		platformTurnMock.mockResolvedValue({ reply: "ok", messages: 2, sessionFile: "/tmp/s1.jsonl" });
		await platformChatPrompt("hello");
		expect(useToastStore.getState().toasts).toHaveLength(0);
	});

	it("delivers into the active session and toasts deliver failures", async () => {
		platformDeliverMock.mockResolvedValue({ delivered: true, id: "d1" });
		await expect(platformChatDeliver("keep going", "followUp")).resolves.toEqual({
			delivered: true,
			id: "d1",
		});
		expect(platformDeliverMock).toHaveBeenCalledWith("s1", "keep going", "followUp");
		expect(useToastStore.getState().toasts).toHaveLength(0);

		platformDeliverMock.mockRejectedValue(new Error("worker busy"));
		const failure = await platformChatDeliver("nudge").catch((error: unknown) => error);
		expect(failure).toBeInstanceOf(PlatformChatError);
		const toasts = useToastStore.getState().toasts;
		expect(toasts).toHaveLength(1);
		expect(toasts[0]).toMatchObject({
			kind: "error",
			title: "Failed to steer the turn",
			message: "worker busy",
		});
	});

	it("echoes a delivered message locally and names an unnamed session", async () => {
		platformDeliverMock.mockResolvedValue({ delivered: true, id: "d-echo" });
		await expect(platformChatDeliver("keep going", "steer")).resolves.toEqual({
			delivered: true,
			id: "d-echo",
		});
		expect(platformDeliverMock).toHaveBeenCalledWith("s1", "keep going", "steer");
		const state = useSessionStore.getState();
		expect(state.messages).toHaveLength(1);
		expect(state.messages[0]).toMatchObject({ role: "user", content: "keep going" });
		expect(state.sessionName).toBe("keep going");
		expect(useToastStore.getState().toasts).toHaveLength(0);
	});

	it("falls back to a serial turn when the worker cannot deliver mid-session", async () => {
		platformDeliverMock.mockResolvedValue({ delivered: false });
		platformTurnMock.mockResolvedValue({ reply: "Echo: later", messages: 2, sessionFile: "/tmp/s1.jsonl" });
		await expect(platformChatDeliver("later", "followUp")).resolves.toEqual({ delivered: true });
		expect(platformTurnMock).toHaveBeenCalledWith("s1", "later");
		const state = useSessionStore.getState();
		expect(state.messages).toHaveLength(2);
		expect(state.messages[0]).toMatchObject({ role: "user", content: "later" });
		expect(state.messages[1]).toMatchObject({
			role: "assistant",
			content: [{ type: "text", text: "Echo: later" }],
		});
	});

	it("keeps draining after the turn resolves until a delivered follow-up's end marker", async () => {
		useSessionStore.setState({ sessionId: "queued1" });
		let resolveTurn!: (value: { reply: string; messages: number; sessionFile: string }) => void;
		platformTurnMock.mockReturnValue(
			new Promise((resolve) => {
				resolveTurn = resolve;
			}),
		);
		let turnDone = false;
		let markerServed = false;
		platformLiveMock.mockImplementation(async () => {
			if (!turnDone) return { seq: 0, events: [], approvals: [] };
			markerServed = true;
			return {
				seq: 7,
				events: [{ seq: 7, event: JSON.stringify({ type: "agent_end", queued: true }) }],
				approvals: [],
			};
		});
		const turn = platformChatPrompt("hello");
		// Let the poll loop start, then deliver a follow-up while the turn is still running.
		await new Promise((resolve) => setTimeout(resolve, 20));
		platformDeliverMock.mockResolvedValue({ delivered: true, id: "q1" });
		await platformChatDeliver("later", "followUp");
		expect(useSessionStore.getState().messages).toHaveLength(2);
		resolveTurn({ reply: "turn done", messages: 2, sessionFile: "/tmp/queued1.jsonl" });
		turnDone = true;
		const resolvedAt = Date.now();
		await turn;
		// The follow loop must outlive the turn: the marker is only served once the turn resolved, and
		// the grace wait only ends after the marker disarmed the follow-up counter (>= one follow cycle).
		expect(markerServed).toBe(true);
		expect(Date.now() - resolvedAt).toBeGreaterThanOrEqual(30);
		const state = useSessionStore.getState();
		expect(state.messages).toHaveLength(3);
		expect(state.messages[1]).toMatchObject({ role: "user", content: "later" });
		expect(state.messages[2]).toMatchObject({
			role: "assistant",
			content: [{ type: "text", text: "turn done" }],
		});
		expect(state.isStreaming).toBe(false);
	});

	it("hydrates the chat store from the platform worker transcript", async () => {
		useSessionStore.setState({
			messages: [{ role: "user", content: "old engine message", timestamp: 1 }],
			isStreaming: false,
		});
		platformTranscriptMock.mockResolvedValue([
			{ role: "user", text: "restored prompt" },
			{ role: "assistant", text: "restored reply" },
		]);
		await expect(hydratePlatformTranscript()).resolves.toBe(true);
		expect(platformTranscriptMock).toHaveBeenCalledWith("s1");
		const state = useSessionStore.getState();
		expect(state.messages).toHaveLength(2);
		expect(state.messages[0]).toMatchObject({ role: "user", content: "restored prompt" });
		expect(state.messages[1]).toMatchObject({
			role: "assistant",
			content: [{ type: "text", text: "restored reply" }],
		});
		expect(state.messageCount).toBe(2);
	});

	it("skips hydration while streaming and when the session switched mid-fetch", async () => {
		useSessionStore.setState({ isStreaming: true });
		await expect(hydratePlatformTranscript()).resolves.toBe(false);
		expect(platformTranscriptMock).not.toHaveBeenCalled();

		useSessionStore.setState({ isStreaming: false, messages: [], sessionId: "s1" });
		let resolveRows!: (rows: { role: string; text: string }[]) => void;
		platformTranscriptMock.mockReturnValueOnce(
			new Promise((resolve) => {
				resolveRows = resolve;
			}),
		);
		const pending = hydratePlatformTranscript();
		useSessionStore.setState({ sessionId: "s2" });
		resolveRows([{ role: "user", text: "stale" }]);
		await expect(pending).resolves.toBe(false);
		expect(useSessionStore.getState().messages).toEqual([]);
	});

	it("streams AgentSession events while a turn runs and commits the event's final assistant message once", async () => {
		const assistant = (text: string) => ({
			role: "assistant",
			content: [{ type: "text", text }],
			api: "faux",
			provider: "faux",
			model: "faux-1",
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
		});
		useSessionStore.setState({ sessionId: "stream1" });
		const events = [
			{ seq: 1, event: JSON.stringify({ type: "message_update", message: assistant("partial") }) },
			{ seq: 2, event: JSON.stringify({ type: "message_end", message: assistant("streamed final") }) },
		];
		platformLiveMock.mockImplementation(async (_id: string, after: number) => {
			const pending = events.filter((row) => row.seq > after);
			const batch = pending.slice(0, 1);
			return { seq: batch[batch.length - 1]?.seq ?? after, events: batch, approvals: [] };
		});
		platformTurnMock.mockImplementation(async () => {
			await new Promise((resolve) => setTimeout(resolve, 160));
			return { reply: "turn fallback", messages: 2, sessionFile: "/tmp/s1.jsonl" };
		});
		await platformChatPrompt("hello");
		const state = useSessionStore.getState();
		expect(state.messages).toHaveLength(2);
		expect(state.messages[1]).toMatchObject({
			role: "assistant",
			content: [{ type: "text", text: "streamed final" }],
		});
		expect(state.streamingMessage).toBeNull();
		expect(state.isStreaming).toBe(false);
	});

	it("opens the Canvas panel on the canvas created by a tool result", async () => {
		useSessionStore.setState({ sessionId: "canvas-open" });
		useUiStore.setState({ rightSidebarOpen: false, rightSidebarTab: "files", selectedCanvasId: null });
		const event = {
			seq: 1,
			event: JSON.stringify({
				type: "message_end",
				message: {
					role: "toolResult",
					toolCallId: "call-canvas",
					toolName: "canvas",
					content: [{ type: "text", text: "{\"canvas\":{\"id\":\"canvas-1\",\"name\":\"Draw a Cat\"}}" }],
					details: { kind: "canvas", canvasId: "canvas-1", canvasName: "Draw a Cat" },
					isError: false,
					timestamp: Date.now(),
				},
			}),
		};
		platformLiveMock.mockImplementation(async (_id: string, after: number, waitMs: number) => {
			if (waitMs === 0 && after === 0) return { seq: 0, events: [], approvals: [] };
			const batch = after < event.seq ? [event] : [];
			return { seq: batch[batch.length - 1]?.seq ?? after, events: batch, approvals: [] };
		});
		platformTurnMock.mockImplementation(async () => {
			await new Promise((resolve) => setTimeout(resolve, 120));
			return { reply: "done", messages: 2, sessionFile: "/tmp/canvas-open.jsonl" };
		});
		await platformChatPrompt("draw a cat");
		expect(useUiStore.getState()).toMatchObject({
			rightSidebarOpen: true,
			rightSidebarTab: "canvases",
			selectedCanvasId: "canvas-1",
		});
	});

	it("shows a pending worker approval inline and responds when the user decides", async () => {
		useSessionStore.setState({ sessionId: "approval1", uiRequests: [] });
		const approvals = [
			{
				id: "a1",
				toolName: "edit",
				reason: "Approval required for edit",
				args: '{"path":"src/a.ts"}',
				preview: JSON.stringify({
					path: "src/a.ts",
					diff: "@@ -1 +1 @@\n-old\n+new",
					added: 1,
					removed: 1,
					hunks: [{ id: "e0", index: 0, added: 1, removed: 1, diff: "@@ -1 +1 @@\n-old\n+new" }],
				}),
				workflow: JSON.stringify({ name: "deploy", phases: ["build", "ship"] }),
			},
		];
		let approved = false;
		platformLiveMock.mockImplementation(async () => ({
			seq: 0,
			events: [],
			approvals: approved ? [] : approvals,
		}));
		let resolveTurn!: (value: { reply: string; messages: number; sessionFile: string }) => void;
		platformTurnMock.mockReturnValue(
			new Promise((resolve) => {
				resolveTurn = resolve;
			}),
		);
		platformRespondApprovalMock.mockImplementation(async () => {
			approved = true;
			resolveTurn({ reply: "ran after approval", messages: 2, sessionFile: "/tmp/approval1.jsonl" });
			return { resolved: true };
		});
		const turn = platformChatPrompt("run ls");
		for (let i = 0; i < 50 && useSessionStore.getState().uiRequests.length === 0; i++) {
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
		const pending = useSessionStore.getState().uiRequests;
		expect(pending).toHaveLength(1);
		expect(pending[0]).toMatchObject({
			id: "platform-a1",
			kind: "permission",
			toolName: "edit",
			message: "Approval required for edit",
			preview: { path: "src/a.ts", added: 1, removed: 1 },
			workflow: { name: "deploy", phases: ["build", "ship"] },
		});
		useSessionStore.getState().resolveUiRequest("platform-a1", { confirmed: true, acceptedHunks: ["e0"] });
		await turn;
		expect(platformRespondApprovalMock).toHaveBeenCalledWith("approval1", "a1", true, ["e0"]);
		expect(useSessionStore.getState().uiRequests).toEqual([]);
		expect(useSessionStore.getState().messages[1]).toMatchObject({
			role: "assistant",
			content: [{ type: "text", text: "ran after approval" }],
		});
	});

	it("opens a listed platform session: sets the override and hydrates its transcript", async () => {
		platformTranscriptMock.mockResolvedValue([{ role: "user", text: "from listed session" }]);
		await expect(openPlatformSession("session_abc", "Listed")).resolves.toBe(true);
		expect(platformSessionId()).toBe("session_abc");
		expect(useSessionStore.getState().sessionName).toBe("Listed");
		expect(useSessionStore.getState().messages[0]).toMatchObject({ role: "user", content: "from listed session" });
		expect(localStorage.getItem("a-coder-platform-chat-session")).toBe("session_abc");
		setPlatformChatSession(null);
		expect(platformSessionId()).toBe("s1");
		expect(localStorage.getItem("a-coder-platform-chat-session")).toBeNull();
	});

	it("opens a platform workspace by preparing a session for its cwd", async () => {
		platformPrepareSessionMock.mockResolvedValue({ prepared: true, id: "new-id" });
		useWorkspaceStore.setState({ current: "", recentProjects: [] });
		await openPlatformWorkspace({ id: "ws1", name: "Project One", cwd: "/tmp/project-one" });
		expect(platformPrepareSessionMock).toHaveBeenCalledWith(expect.any(String), {
			cwd: "/tmp/project-one",
			workspaceId: "ws1",
		});
		expect(platformSessionId()).not.toBe("s1");
		expect(useSessionStore.getState().sessionName).toBe("Project One");
		expect(useSessionStore.getState().messages).toEqual([]);
		expect(useWorkspaceStore.getState().current).toBe("/tmp/project-one");
		expect(platformWorkspace()).toEqual({ id: "ws1", name: "Project One", cwd: "/tmp/project-one" });
		expect(localStorage.getItem("a-coder-platform-workspace")).toContain("Project One");
		setPlatformWorkspace(null);
		expect(platformWorkspace()).toBeNull();
	});

	it("aborts the active platform session (best effort)", async () => {
		platformRequestMock.mockResolvedValue({ status: 200, body: { aborted: true } });
		await platformChatAbort();
		expect(platformRequestMock).toHaveBeenCalledWith("POST", "/api/sessions/s1/abort", {});
		platformRequestMock.mockRejectedValueOnce(new Error("offline"));
		await expect(platformChatAbort()).resolves.toBeUndefined();
	});

	it("mirrors the session override into the reactive platform-session store", async () => {
		expect(usePlatformSessionStore.getState().activeId).toBeNull();
		setPlatformChatSession("session_abc");
		expect(usePlatformSessionStore.getState().activeId).toBe("session_abc");
		platformTranscriptMock.mockResolvedValue([]);
		await openPlatformSession("session_def", "Other");
		expect(usePlatformSessionStore.getState().activeId).toBe("session_def");
		setPlatformChatSession(null);
		expect(usePlatformSessionStore.getState().activeId).toBeNull();
	});

	it("starts a new platform session in the active workspace", async () => {
		platformPrepareSessionMock.mockResolvedValue({ prepared: true, id: "prepared" });
		setPlatformWorkspace({ id: "ws1", name: "Project One", cwd: "/tmp/project-one" });
		await newPlatformSession();
		expect(platformPrepareSessionMock).toHaveBeenCalledWith(expect.any(String), {
			cwd: "/tmp/project-one",
			workspaceId: "ws1",
		});
		expect(startNewSessionMock).not.toHaveBeenCalled();
		expect(usePlatformSessionStore.getState().activeId).not.toBeNull();
	});

	it("starts a new platform session tab when no workspace is active", async () => {
		platformPrepareSessionMock.mockResolvedValue({ prepared: true, id: "prepared" });
		setPlatformChatSession("session_abc");
		await newPlatformSession();
		expect(platformPrepareSessionMock).toHaveBeenCalledWith(expect.any(String), expect.any(Object));
		expect(startNewSessionMock).not.toHaveBeenCalled();
		expect(usePlatformSessionStore.getState().activeId).not.toBeNull();
		expect(usePlatformSessionStore.getState().activeId).not.toBe("session_abc");
		expect(usePlatformTabsStore.getState().tabs.some((tab) => tab.id === usePlatformSessionStore.getState().activeId)).toBe(true);
	});
});
