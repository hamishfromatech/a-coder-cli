import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
	invoke: (...args: unknown[]) => invokeMock(...args),
}));

import {
	platformApprovals,
	platformCancelCompaction,
	platformEvents,
	platformLive,
	platformMarkRead,
	platformSearch,
	platformSessions,
	platformHealth,
	platformInfo,
	platformDeleteSession,
	platformRenameSession,
	platformRequest,
	platformRequestBytes,
	platformRespondApproval,
	platformTranscript,
	platformTurn,
	platformWorkspaces,
	platformThingKinds,
	platformWorkspaceThings,
} from "./platform-server";

describe("platform client", () => {
	beforeEach(() => {
		invokeMock.mockReset();
	});

	it("reads connection info through the Tauri platform_info command", async () => {
		invokeMock.mockResolvedValueOnce({
			found: true,
			dataDir: "/tmp/a-coder",
			url: "http://127.0.0.1:4931",
			healthy: true,
			error: null,
		});
		const info = await platformInfo();
		expect(invokeMock).toHaveBeenCalledWith("platform_info");
		expect(info.healthy).toBe(true);
		expect(info.url).toBe("http://127.0.0.1:4931");
	});

	it("proxies requests with method, path and optional JSON body", async () => {
		invokeMock.mockResolvedValueOnce({ status: 200, body: { ok: true } });
		const health = await platformHealth();
		expect(health).toBe(true);
		expect(invokeMock).toHaveBeenCalledWith("platform_request", {
			args: { method: "GET", path: "/health" },
		});

		invokeMock.mockResolvedValueOnce({ status: 200, body: { reply: "hi", messages: 2, sessionFile: "/x" } });
		const turn = await platformTurn("s 1", "hello");
		expect(turn.reply).toBe("hi");
		expect(invokeMock).toHaveBeenLastCalledWith("platform_request", {
			args: { method: "POST", path: "/api/sessions/s%201/turn", body: { prompt: "hello" } },
		});

		invokeMock.mockResolvedValueOnce({ status: 200, body: { reply: "seen", messages: 2, sessionFile: "/x" } });
		await platformTurn("s 1", "look", [{ mimeType: "image/png", data: "aGk=" }]);
		expect(invokeMock).toHaveBeenLastCalledWith("platform_request", {
			args: {
				method: "POST",
				path: "/api/sessions/s%201/turn",
				body: { prompt: "look", attachments: [{ mimeType: "image/png", data: "aGk=" }] },
			},
		});
	});

	it("proxies raw bytes and decodes base64 payloads", async () => {
		invokeMock.mockResolvedValueOnce({
			status: 200,
			mime: "image/png",
			data: "aGk=",
			text: null,
		});
		const response = await platformRequestBytes("GET", "/api/ide/files/raw?path=%2Ftmp%2Fhi.png");
		expect(invokeMock).toHaveBeenLastCalledWith("platform_request_bytes", {
			args: { method: "GET", path: "/api/ide/files/raw?path=%2Ftmp%2Fhi.png" },
		});
		expect(response.status).toBe(200);
		expect(response.mime).toBe("image/png");
		expect(Array.from(response.bytes)).toEqual([104, 105]);
		expect(response.text).toBeUndefined();
	});

	it("turns a stale loopback connection failure into an actionable offline error", async () => {
		invokeMock.mockRejectedValueOnce(
			new Error("platform request failed: error sending request for url (http://127.0.0.1:52362/api/widgets)"),
		);
		await expect(platformRequest("GET", "/api/widgets")).rejects.toThrow(
			"Platform server is not running. Start it with `a-coder server`.",
		);
	});

	it("unwraps workspaces and transcripts and surfaces server errors", async () => {
		invokeMock.mockResolvedValueOnce({ status: 200, body: [{ id: "w1", kind: "project", name: "Demo" }] });
		expect(await platformWorkspaces()).toHaveLength(1);
		invokeMock.mockResolvedValueOnce({ status: 200, body: [{ role: "user", text: "hi" }] });
		expect(await platformTranscript("s1")).toEqual([{ role: "user", text: "hi" }]);

		invokeMock.mockResolvedValueOnce({ status: 200, body: [{ seq: 4, event: "{}" }] });
		expect(await platformEvents("s1", 3)).toEqual([{ seq: 4, event: "{}" }]);
		expect(invokeMock).toHaveBeenLastCalledWith("platform_request", {
			args: { method: "GET", path: "/api/sessions/s1/events?after=3" },
		});

		invokeMock.mockResolvedValueOnce({
			status: 200,
			body: { seq: 4, events: [{ seq: 4, event: "{}" }], approvals: [] },
		});
		expect(await platformLive("s 1", 3, 25_000)).toEqual({
			seq: 4,
			events: [{ seq: 4, event: "{}" }],
			approvals: [],
		});
		expect(invokeMock).toHaveBeenLastCalledWith("platform_request", {
			args: { method: "GET", path: "/api/sessions/s%201/live?after=3&wait=25000" },
		});

		invokeMock.mockResolvedValueOnce({
			status: 200,
			body: { query: "hello world", hits: [], more: false },
		});
		expect(await platformSearch("hello world", { limit: 5, session: "s 1", workspace: "w1" })).toEqual({
			query: "hello world",
			hits: [],
			more: false,
		});
		expect(invokeMock).toHaveBeenLastCalledWith("platform_request", {
			args: { method: "GET", path: "/api/search?q=hello+world&limit=5&session=s+1&workspace=w1" },
		});

		invokeMock.mockResolvedValueOnce({
			status: 200,
			body: { id: "s1", answeredAt: 20, readAt: 20, unread: false },
		});
		expect(await platformMarkRead("s1")).toEqual({ id: "s1", answeredAt: 20, readAt: 20, unread: false });
		expect(invokeMock).toHaveBeenLastCalledWith("platform_request", {
			args: { method: "POST", path: "/api/sessions/s1/read", body: {} },
		});

		invokeMock.mockResolvedValueOnce({
			status: 200,
			body: [{ id: "s1", sessionFile: "/tmp/s1.jsonl", name: "Session", cwd: "/tmp", createdAt: "", updatedAt: 1, messageCount: 2 }],
		});
		expect(await platformSessions()).toHaveLength(1);
		invokeMock.mockResolvedValueOnce({ status: 200, body: { renamed: true, id: "s1", name: "New" } });
		expect(await platformRenameSession("s1", "New")).toEqual({ renamed: true, id: "s1", name: "New" });
		invokeMock.mockResolvedValueOnce({ status: 200, body: { deleted: true, id: "s1" } });
		expect(await platformDeleteSession("s1")).toEqual({ deleted: true, id: "s1" });

		invokeMock.mockResolvedValueOnce({
			status: 200,
			body: [{ id: "a1", toolName: "bash", reason: "needs approval", args: "{}" }],
		});
		expect(await platformApprovals("s1")).toEqual([
			{ id: "a1", toolName: "bash", reason: "needs approval", args: "{}" },
		]);
		invokeMock.mockResolvedValueOnce({ status: 200, body: { resolved: true } });
		expect(await platformRespondApproval("s1", "a1", true)).toEqual({ resolved: true });
		expect(invokeMock).toHaveBeenLastCalledWith("platform_request", {
			args: { method: "POST", path: "/api/sessions/s1/approvals/a1/respond", body: { allow: true } },
		});
		invokeMock.mockResolvedValueOnce({ status: 200, body: { resolved: true } });
		await platformRespondApproval("s1", "a1", true, ["e0"]);
		expect(invokeMock).toHaveBeenLastCalledWith("platform_request", {
			args: {
				method: "POST",
				path: "/api/sessions/s1/approvals/a1/respond",
				body: { allow: true, acceptedHunks: ["e0"] },
			},
		});

		invokeMock.mockResolvedValueOnce({ status: 403, body: { message: "denied" } });
		await expect(platformRequest("GET", "/api/things/workspaces")).resolves.toEqual({
			status: 403,
			body: { message: "denied" },
		});
		invokeMock.mockResolvedValueOnce({ status: 400, body: { message: "prompt must be a string" } });
		await expect(platformTurn("s1", "")).rejects.toThrow("prompt must be a string");
	});

	it("reads thing kinds and a workspace's things", async () => {
		invokeMock.mockResolvedValueOnce({
			status: 200,
			body: [{ name: "acoder.cron.job", title: "Cron job", workspace: false, leaf: false, agent: false, ticks: [] }],
		});
		expect(await platformThingKinds()).toHaveLength(1);
		expect(invokeMock).toHaveBeenLastCalledWith("platform_request", {
			args: { method: "GET", path: "/api/things/kinds" },
		});

		invokeMock.mockResolvedValueOnce({
			status: 200,
			body: [{ id: "t1", workspace: "w 1", kind: "acoder.cron.job", name: "Daily", data: "{}", createdBy: "owner", createdAt: 1 }],
		});
		expect(await platformWorkspaceThings("w 1")).toHaveLength(1);
		expect(invokeMock).toHaveBeenLastCalledWith("platform_request", {
			args: { method: "GET", path: "/api/things/workspaces/w%201/things" },
		});

		invokeMock.mockResolvedValueOnce({ status: 200, body: [] });
		await platformWorkspaceThings("w1", "daily job");
		expect(invokeMock).toHaveBeenLastCalledWith("platform_request", {
			args: { method: "GET", path: "/api/things/workspaces/w1/things?q=daily%20job" },
		});

		invokeMock.mockResolvedValueOnce({ status: 403, body: { message: "denied" } });
		await expect(platformWorkspaceThings("w1")).rejects.toThrow("denied");
	});

	it("cancels a running compaction", async () => {
		invokeMock.mockResolvedValueOnce({ status: 200, body: { cancelled: true } });
		expect(await platformCancelCompaction("s1")).toBe(true);
		expect(invokeMock).toHaveBeenLastCalledWith("platform_request", {
			args: { method: "POST", path: "/api/sessions/s1/cancel-compaction", body: {} },
		});

		invokeMock.mockResolvedValueOnce({ status: 200, body: { cancelled: false } });
		expect(await platformCancelCompaction("s1")).toBe(false);
	});
});
