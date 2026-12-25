import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const setSessionNameMock = vi.fn();
const sendCommandMock = vi.fn();
const platformRenameSessionMock = vi.fn();

vi.mock("@tauri-apps/api/window", () => ({
	getCurrentWindow: () => ({
		toggleMaximize: vi.fn(),
		setTitle: vi.fn(),
	}),
}));

vi.mock("../lib/rpc", () => ({
	setSessionName: (...args: unknown[]) => setSessionNameMock(...args),
	sendCommand: (...args: unknown[]) => sendCommandMock(...args),
	getLastAssistantText: vi.fn().mockResolvedValue({ text: "" }),
}));

// Only the rename client is exercised here; the rest of the platform adapter's
// surface has to exist because `platform-chat` imports it.
vi.mock("../lib/platform-server", async (importOriginal) => {
	const actual = await importOriginal<Record<string, unknown>>();
	return {
		...actual,
		platformRenameSession: (...args: unknown[]) => platformRenameSessionMock(...args),
		platformDeliver: vi.fn(),
		platformLive: vi.fn().mockResolvedValue({ seq: 0, events: [], approvals: [] }),
		platformPrepareSession: vi.fn(),
		platformRequest: vi.fn(),
		platformRespondApproval: vi.fn(),
		platformTranscript: vi.fn().mockResolvedValue([]),
		platformMarkRead: async (id: string) => ({ id, answeredAt: 0, readAt: null, unread: false }),
		platformTurn: vi.fn(),
		platformReachStatus: vi.fn().mockResolvedValue([]),
	};
});

vi.mock("../lib/new-session", () => ({ startNewSession: vi.fn() }));
vi.mock("../lib/session-switch", () => ({ performSessionSwitch: vi.fn() }));
vi.mock("./Toolbar", () => ({ Toolbar: () => null }));
vi.mock("./WindowControls", () => ({ WindowControls: () => null }));

import { setPlatformChatSession } from "../lib/platform-chat";
import { useSessionStore } from "../stores/session-store";
import { useSettingsStore } from "../stores/settings-store";
import { useTabsStore } from "../stores/tabs-store";
import { Titlebar } from "./Titlebar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SESSION_PATH = "/tmp/sessions/engine_session.jsonl";

function click(element: Element | null | undefined) {
	expect(element).toBeDefined();
	act(() => {
		element?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
	});
}

/**
 * Drive the inline rename end to end: open it from the surface the current mode
 * offers (`platform` = the tab's own pencil, `menu` = the session-actions menu),
 * type the name and commit with Enter.
 */
async function renameThroughTitlebar(
	root: Root,
	container: HTMLElement,
	name: string,
	via: "platform" | "menu",
) {
	await act(async () => {
		root.render(
			<Titlebar
				onShowMemory={() => {}}
				onToggleBrowser={() => {}}
				browserOpen={false}
				onOpenCommandPalette={() => {}}
			/>,
		);
	});
	// Platform mode: the tab carries its own rename affordance (there is no engine
	// actions menu). Engine mode: the active tab's caret opens that menu.
	const platformRenameButton = container.querySelector("button[aria-label='Rename session']");
	const actionsCaret = container.querySelector("button[aria-label='Session actions']");
	if (via === "platform") {
		expect(platformRenameButton).not.toBeNull();
		expect(actionsCaret).toBeNull();
		click(platformRenameButton);
	} else {
		expect(platformRenameButton).toBeNull();
		click(actionsCaret);
		const renameItem = [...document.querySelectorAll("[role='menuitem']")].find((item) =>
			(item.textContent ?? "").includes("Rename"),
		);
		click(renameItem);
	}

	const input = document.querySelector<HTMLInputElement>("input[placeholder='Untitled session']");
	expect(input).not.toBeNull();
	if (!input) return;
	const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	await act(async () => {
		setValue?.call(input, name);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
	await act(async () => {
		input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
	});
}

describe("Titlebar session rename", () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		setSessionNameMock.mockReset().mockResolvedValue(undefined);
		sendCommandMock.mockReset().mockResolvedValue(undefined);
		platformRenameSessionMock
			.mockReset()
			.mockImplementation(async (id: string, name: string) => ({ renamed: true, id, name }));
		useSettingsStore.setState({ platformChat: false });
		useSessionStore.setState({
			sessionId: "engine_session",
			sessionFile: SESSION_PATH,
			sessionName: "Old name",
			isStreaming: false,
		});
		useTabsStore.setState({ tabs: [{ path: SESSION_PATH, name: "Old name" }], activePath: SESSION_PATH });
		setPlatformChatSession(null);
	});

	afterEach(() => {
		act(() => root.unmount());
		container.remove();
		setPlatformChatSession(null);
	});

	it("renames through the platform server while platform chat is on", async () => {
		useSettingsStore.setState({ platformChat: true });

		await renameThroughTitlebar(root, container, "Platform rename", "platform");

		expect(platformRenameSessionMock).toHaveBeenCalledWith("engine_session", "Platform rename");
		expect(setSessionNameMock).not.toHaveBeenCalled();
		expect(useSessionStore.getState().sessionName).toBe("Platform rename");
	});

	it("renames through the engine RPC when platform chat is off", async () => {
		await renameThroughTitlebar(root, container, "Engine rename", "menu");

		expect(setSessionNameMock).toHaveBeenCalledWith("Engine rename");
		expect(platformRenameSessionMock).not.toHaveBeenCalled();
		expect(useSessionStore.getState().sessionName).toBe("Engine rename");
	});
});
