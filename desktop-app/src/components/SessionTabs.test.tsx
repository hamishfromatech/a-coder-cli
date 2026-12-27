import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const newPlatformSessionMock = vi.fn();
const openPlatformSessionMock = vi.fn();
const startNewSessionMock = vi.fn();
const performSessionSwitchMock = vi.fn();

vi.mock("../lib/platform-chat", () => ({
	newPlatformSession: (...args: unknown[]) => newPlatformSessionMock(...args),
	openPlatformSession: (...args: unknown[]) => openPlatformSessionMock(...args),
	platformSessionId: () => usePlatformSessionStore.getState().activeId ?? "engine_session",
	platformWorkspace: () => null,
	usePlatformChatEnabled: () => useSettingsStore.getState().platformChat,
}));

vi.mock("../lib/new-session", () => ({
	startNewSession: (...args: unknown[]) => startNewSessionMock(...args),
}));

vi.mock("../lib/session-switch", () => ({
	performSessionSwitch: (...args: unknown[]) => performSessionSwitchMock(...args),
}));

import { usePlatformSessionStore } from "../stores/platform-session-store";
import { usePlatformTabsStore } from "../stores/platform-tabs-store";
import { useSessionStore } from "../stores/session-store";
import { useSettingsStore } from "../stores/settings-store";
import { useSwitchStore } from "../stores/switch-store";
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
		openPlatformSessionMock.mockReset();
		startNewSessionMock.mockReset();
		performSessionSwitchMock.mockReset();
		newPlatformSessionMock.mockResolvedValue(undefined);
		openPlatformSessionMock.mockImplementation(async (id: string) => {
			usePlatformSessionStore.getState().setActiveId(id);
			return true;
		});
		startNewSessionMock.mockResolvedValue(undefined);
		useSettingsStore.setState({ platformChat: false });
		useSessionStore.setState({ sessionId: null, sessionFile: null, sessionName: null, isStreaming: false });
		useSwitchStore.setState({ pending: null });
		usePlatformSessionStore.getState().setActiveId(null);
		usePlatformTabsStore.getState().clear();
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

	it("shows multiple platform tabs, switches between them and closes with a neighbor switch", async () => {
		useSettingsStore.setState({ platformChat: true });
		usePlatformSessionStore.getState().setActiveId("plat_one");
		usePlatformTabsStore.setState({
			tabs: [
				{ id: "plat_one", name: "Fix login flow" },
				{ id: "plat_two", name: "Ship the tab bar" },
			],
		});
		await act(async () => {
			root.render(<SessionTabs />);
		});
		expect(tabLabels(container)).toEqual(["Fix login flowplatform", "Ship the tab barplatform"]);
		expect(container.querySelector("[role='tab'][aria-selected='true']")?.textContent).toContain("Fix login flow");

		const second = container.querySelector<HTMLButtonElement>("[data-session-tab-id='plat_two'] [data-session-tab-label]");
		expect(second).not.toBeNull();
		await act(async () => {
			second?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		expect(openPlatformSessionMock).toHaveBeenCalledWith("plat_two", "Ship the tab bar", undefined);
		expect(container.querySelector("[role='tab'][aria-selected='true']")?.textContent).toContain("Ship the tab bar");

		const close = container.querySelector<HTMLButtonElement>("button[aria-label='Close Ship the tab bar']");
		await act(async () => {
			close?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		expect(usePlatformTabsStore.getState().tabs.map((tab) => tab.id)).toEqual(["plat_one"]);
		expect(openPlatformSessionMock).toHaveBeenLastCalledWith("plat_one", "Fix login flow", undefined);
	});

	it("reorders platform tabs by pointer drag without switching tabs", async () => {
		useSettingsStore.setState({ platformChat: true });
		usePlatformSessionStore.getState().setActiveId("plat_one");
		usePlatformTabsStore.setState({
			tabs: [
				{ id: "plat_one", name: "Fix login flow" },
				{ id: "plat_two", name: "Ship the tab bar" },
			],
		});
		await act(async () => {
			root.render(<SessionTabs />);
		});
		const first = container.querySelector<HTMLElement>("[data-session-tab-id='plat_one']");
		const second = container.querySelector<HTMLElement>("[data-session-tab-id='plat_two']");
		expect(first).not.toBeNull();
		expect(second).not.toBeNull();
		// jsdom has no layout: give the two tabs explicit rects so the pointer
		// drag can compute which half the pointer is over.
		if (first && second) {
			first.getBoundingClientRect = () => ({ left: 0, right: 100, top: 0, bottom: 28, width: 100, height: 28, x: 0, y: 0, toJSON: () => ({}) });
			second.getBoundingClientRect = () => ({ left: 100, right: 200, top: 0, bottom: 28, width: 100, height: 28, x: 100, y: 0, toJSON: () => ({}) });
		}
		await act(async () => {
			first?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
			window.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 160, clientY: 10 }));
			window.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 160, clientY: 10 }));
		});
		expect(usePlatformTabsStore.getState().tabs.map((tab) => tab.id)).toEqual(["plat_two", "plat_one"]);
		expect(openPlatformSessionMock).not.toHaveBeenCalled();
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
