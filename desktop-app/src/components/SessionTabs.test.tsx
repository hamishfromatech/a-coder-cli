import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const newPlatformSessionMock = vi.fn();
const startNewSessionMock = vi.fn();
const performSessionSwitchMock = vi.fn();

vi.mock("../lib/platform-chat", () => ({
	newPlatformSession: (...args: unknown[]) => newPlatformSessionMock(...args),
	usePlatformChatEnabled: () => useSettingsStore.getState().platformChat,
}));

vi.mock("../lib/new-session", () => ({
	startNewSession: (...args: unknown[]) => startNewSessionMock(...args),
}));

vi.mock("../lib/session-switch", () => ({
	performSessionSwitch: (...args: unknown[]) => performSessionSwitchMock(...args),
}));

import { useSessionStore } from "../stores/session-store";
import { useSettingsStore } from "../stores/settings-store";
import { useTabsStore } from "../stores/tabs-store";
import { SessionTabs } from "./SessionTabs";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function platformTab(container: HTMLElement): HTMLElement | null {
	return container.querySelector<HTMLElement>("[data-platform-session-tab]");
}

function tabLabels(container: HTMLElement): string[] {
	return [...container.querySelectorAll("[role='tab']")].map((tab) => tab.textContent ?? "");
}

describe("SessionTabs", () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		newPlatformSessionMock.mockReset();
		startNewSessionMock.mockReset();
		performSessionSwitchMock.mockReset();
		newPlatformSessionMock.mockResolvedValue(undefined);
		startNewSessionMock.mockResolvedValue(undefined);
		useSettingsStore.setState({ platformChat: false });
		useSessionStore.setState({ sessionName: null, isStreaming: false });
		useTabsStore.setState({
			tabs: [
				{ path: "/tmp/sessions/one.jsonl", name: "Engine one" },
				{ path: "/tmp/sessions/two.jsonl", name: "Engine two" },
			],
			activePath: "/tmp/sessions/one.jsonl",
		});
	});

	afterEach(() => {
		act(() => root.unmount());
		container.remove();
	});

	it("shows the engine tabs when platform chat is off", async () => {
		await act(async () => {
			root.render(<SessionTabs />);
		});
		expect(tabLabels(container)).toEqual(["Engine one", "Engine two"]);
		expect(platformTab(container)).toBeNull();
	});

	it("replaces the engine tabs with the active platform session", async () => {
		useSettingsStore.setState({ platformChat: true });
		useSessionStore.setState({ sessionName: "Fix login flow" });
		await act(async () => {
			root.render(<SessionTabs />);
		});
		const tab = platformTab(container);
		expect(tab).not.toBeNull();
		expect(tab?.getAttribute("aria-selected")).toBe("true");
		expect(tab?.textContent).toContain("Fix login flow");
		// Engine sessions are not open in platform chat: their tab list would be a lie.
		expect(tabLabels(container)).toHaveLength(1);
		expect(container.textContent).not.toContain("Engine one");
	});

	it("tracks the platform session name as it changes", async () => {
		useSettingsStore.setState({ platformChat: true });
		useSessionStore.setState({ sessionName: "First session" });
		await act(async () => {
			root.render(<SessionTabs />);
		});
		expect(platformTab(container)?.textContent).toContain("First session");

		await act(async () => {
			// What openPlatformSession / openPlatformWorkspace do on a switch.
			useSessionStore.getState().setSessionName("Second session");
		});
		expect(platformTab(container)?.textContent).toContain("Second session");
		expect(platformTab(container)?.textContent).not.toContain("First session");
	});

	it("falls back to a generic label for an unnamed platform session", async () => {
		useSettingsStore.setState({ platformChat: true });
		useSessionStore.setState({ sessionName: "   " });
		await act(async () => {
			root.render(<SessionTabs />);
		});
		expect(platformTab(container)?.textContent).toContain("Platform session");
	});

	it("starts a new platform session from the strip's plus button", async () => {
		useSettingsStore.setState({ platformChat: true });
		await act(async () => {
			root.render(<SessionTabs />);
		});
		const add = container.querySelector<HTMLButtonElement>("button[aria-label='New session']");
		expect(add).not.toBeNull();
		await act(async () => {
			add?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		expect(newPlatformSessionMock).toHaveBeenCalledTimes(1);
		expect(startNewSessionMock).not.toHaveBeenCalled();
	});

	it("starts a new engine session from the plus button in engine mode", async () => {
		await act(async () => {
			root.render(<SessionTabs />);
		});
		const add = container.querySelector<HTMLButtonElement>("button[aria-label='New session']");
		await act(async () => {
			add?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		expect(startNewSessionMock).toHaveBeenCalledTimes(1);
		expect(newPlatformSessionMock).not.toHaveBeenCalled();
	});
});
