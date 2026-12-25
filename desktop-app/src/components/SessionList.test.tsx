import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const platformSessionsMock = vi.fn();
const platformTranscriptMock = vi.fn();
const platformEventsMock = vi.fn();
const platformLiveMock = vi.fn();
const platformTurnMock = vi.fn();
const platformDeliverMock = vi.fn();
const platformPrepareSessionMock = vi.fn();
const platformRespondApprovalMock = vi.fn();
const platformRequestMock = vi.fn();
const platformRenameSessionMock = vi.fn();
const platformDeleteSessionMock = vi.fn();
const listSessionsMock = vi.fn();
const sendCommandMock = vi.fn();
const startNewSessionMock = vi.fn();
const performSessionSwitchMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

vi.mock("../lib/rpc", () => ({
	listSessions: (...args: unknown[]) => listSessionsMock(...args),
	sendCommand: (...args: unknown[]) => sendCommandMock(...args),
}));

vi.mock("../lib/platform-server", () => ({
	platformSessions: (...args: unknown[]) => platformSessionsMock(...args),
	platformTranscript: (...args: unknown[]) => platformTranscriptMock(...args),
	platformMarkRead: async (id: string) => ({ id, answeredAt: 0, readAt: null, unread: false }),
	platformEvents: (...args: unknown[]) => platformEventsMock(...args),
	platformLive: (...args: unknown[]) => platformLiveMock(...args),
	platformTurn: (...args: unknown[]) => platformTurnMock(...args),
	platformDeliver: (...args: unknown[]) => platformDeliverMock(...args),
	platformPrepareSession: (...args: unknown[]) => platformPrepareSessionMock(...args),
	platformRespondApproval: (...args: unknown[]) => platformRespondApprovalMock(...args),
	platformRequest: (...args: unknown[]) => platformRequestMock(...args),
	platformRenameSession: (...args: unknown[]) => platformRenameSessionMock(...args),
	platformDeleteSession: (...args: unknown[]) => platformDeleteSessionMock(...args),
}));

vi.mock("../lib/new-session", () => ({
	startNewSession: (...args: unknown[]) => startNewSessionMock(...args),
}));

vi.mock("../lib/session-switch", () => ({
	performSessionSwitch: (...args: unknown[]) => performSessionSwitchMock(...args),
}));

import {
	platformSessionId,
	setPlatformChatSession,
	setPlatformWorkspace,
} from "../lib/platform-chat";
import { usePlatformSessionStore } from "../stores/platform-session-store";
import { useSessionStore } from "../stores/session-store";
import { useSettingsStore } from "../stores/settings-store";
import { useTabsStore } from "../stores/tabs-store";
import { SessionList } from "./SessionList";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SESSIONS = [
	{
		id: "plat_one",
		name: "Fix login flow",
		cwd: "/tmp/one",
		createdAt: "2024-05-01T10:00:00.000Z",
		updatedAt: "2024-05-02T10:00:00.000Z",
		messageCount: 4,
		sessionFile: "/tmp/platform/plat_one.jsonl",
		workspaceId: "ws1",
		workspaceName: "Project One",
	},
	{
		id: "plat_two",
		name: "Ship the tab bar",
		cwd: "/tmp/one",
		createdAt: "2024-05-01T10:00:00.000Z",
		updatedAt: "2024-05-01T11:00:00.000Z",
		messageCount: 2,
		sessionFile: "/tmp/platform/plat_two.jsonl",
		workspaceId: "ws1",
		workspaceName: "Project One",
	},
];

function rows(container: HTMLElement): HTMLElement[] {
	return [...container.querySelectorAll<HTMLElement>("[role='option']")];
}

function selectedTitles(container: HTMLElement): string[] {
	return rows(container)
		.filter((row) => row.getAttribute("aria-selected") === "true")
		.map((row) => row.textContent ?? "");
}

function rowByText(container: HTMLElement, text: string): HTMLElement | undefined {
	return rows(container).find((row) => (row.textContent ?? "").includes(text));
}

describe("SessionList platform sessions", () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		for (const mock of [
			platformSessionsMock,
			platformTranscriptMock,
			platformEventsMock,
			platformLiveMock,
			platformTurnMock,
			platformDeliverMock,
			platformPrepareSessionMock,
			platformRespondApprovalMock,
			platformRequestMock,
			platformRenameSessionMock,
			platformDeleteSessionMock,
			listSessionsMock,
			sendCommandMock,
			startNewSessionMock,
			performSessionSwitchMock,
		]) {
			mock.mockReset();
		}
		platformSessionsMock.mockResolvedValue(SESSIONS);
		platformTranscriptMock.mockResolvedValue([]);
		platformEventsMock.mockResolvedValue([]);
		platformLiveMock.mockResolvedValue({ seq: 0, events: [], approvals: [] });
		useSettingsStore.setState({ platformChat: true });
		useSessionStore.setState({
			messages: [],
			sessionId: "engine_session",
			sessionFile: null,
			sessionName: null,
			isStreaming: false,
			streamingMessage: null,
		});
		useTabsStore.setState({ tabs: [], activePath: null });
		setPlatformChatSession(null);
		setPlatformWorkspace({ id: "ws1", name: "Project One", cwd: "/tmp/one" });
	});

	afterEach(() => {
		act(() => root.unmount());
		container.remove();
		setPlatformChatSession(null);
		setPlatformWorkspace(null);
	});

	it("highlights the row of the active platform session", async () => {
		setPlatformChatSession("plat_one");
		await act(async () => {
			root.render(<SessionList />);
		});
		expect(rows(container)).toHaveLength(2);
		expect(selectedTitles(container)).toHaveLength(1);
		expect(selectedTitles(container)[0]).toContain("Fix login flow");
	});

	it("follows a platform session opened from another surface", async () => {
		setPlatformChatSession("plat_one");
		await act(async () => {
			root.render(<SessionList />);
		});
		expect(selectedTitles(container)[0]).toContain("Fix login flow");

		// The platform server panel (or the project switcher) opens a session:
		// the rail must move its highlight without being clicked itself.
		await act(async () => {
			setPlatformChatSession("plat_two");
		});
		expect(selectedTitles(container)).toHaveLength(1);
		expect(selectedTitles(container)[0]).toContain("Ship the tab bar");
	});

	it("opens a platform session on click and keeps the highlight in sync", async () => {
		setPlatformChatSession("plat_one");
		await act(async () => {
			root.render(<SessionList />);
		});
		const target = rowByText(container, "Ship the tab bar");
		expect(target).toBeDefined();
		await act(async () => {
			target?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		expect(usePlatformSessionStore.getState().activeId).toBe("plat_two");
		expect(platformSessionId()).toBe("plat_two");
		expect(selectedTitles(container)).toHaveLength(1);
		expect(selectedTitles(container)[0]).toContain("Ship the tab bar");
		expect(platformTranscriptMock).toHaveBeenCalledWith("plat_two");
	});

	it("falls back to the engine session id when no platform session is selected", async () => {
		await act(async () => {
			root.render(<SessionList />);
		});
		// No override: the platform id follows the engine session, which is not in
		// the platform list, so nothing is highlighted.
		expect(platformSessionId()).toBe("engine_session");
		expect(selectedTitles(container)).toEqual([]);
	});
});
