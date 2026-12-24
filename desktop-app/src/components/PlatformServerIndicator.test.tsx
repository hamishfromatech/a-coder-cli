import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const platformHealthMock = vi.fn();

vi.mock("../lib/platform-server", () => ({
	platformHealth: (...args: unknown[]) => platformHealthMock(...args),
}));

import { useSettingsStore } from "../stores/settings-store";
import { PLATFORM_SERVER_POLL_MS, PlatformServerIndicator } from "./PlatformServerIndicator";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function indicator(container: HTMLElement): HTMLButtonElement | null {
	return container.querySelector<HTMLButtonElement>("[data-platform-state]");
}

describe("PlatformServerIndicator", () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		platformHealthMock.mockReset();
		platformHealthMock.mockResolvedValue(true);
		window.location.hash = "";
		useSettingsStore.setState({ platformChat: false });
	});

	afterEach(() => {
		act(() => root.unmount());
		container.remove();
		vi.useRealTimers();
		window.location.hash = "";
	});

	it("renders nothing while platform chat is off", async () => {
		await act(async () => {
			root.render(<PlatformServerIndicator />);
		});
		expect(indicator(container)).toBeNull();
		expect(platformHealthMock).not.toHaveBeenCalled();
	});

	it("shows connected when the health check passes", async () => {
		useSettingsStore.setState({ platformChat: true });
		await act(async () => {
			root.render(<PlatformServerIndicator />);
		});
		const button = indicator(container);
		expect(button).not.toBeNull();
		expect(button?.dataset.platformState).toBe("connected");
		expect(button?.getAttribute("aria-label")).toContain("connected");
	});

	it("shows disconnected when the server answers unhealthy", async () => {
		useSettingsStore.setState({ platformChat: true });
		platformHealthMock.mockResolvedValue(false);
		await act(async () => {
			root.render(<PlatformServerIndicator />);
		});
		expect(indicator(container)?.dataset.platformState).toBe("disconnected");
	});

	it("shows disconnected without throwing when the health call rejects", async () => {
		useSettingsStore.setState({ platformChat: true });
		platformHealthMock.mockRejectedValue(new Error("platform server unreachable"));
		await act(async () => {
			root.render(<PlatformServerIndicator />);
		});
		const button = indicator(container);
		expect(button?.dataset.platformState).toBe("disconnected");
		expect(button?.getAttribute("aria-label")).toContain("disconnected");
	});

	it("re-checks on window focus and on its poll interval", async () => {
		vi.useFakeTimers();
		useSettingsStore.setState({ platformChat: true });
		platformHealthMock.mockResolvedValue(true);
		await act(async () => {
			root.render(<PlatformServerIndicator />);
		});
		expect(platformHealthMock).toHaveBeenCalledTimes(1);

		platformHealthMock.mockResolvedValue(false);
		await act(async () => {
			window.dispatchEvent(new Event("focus"));
		});
		expect(platformHealthMock).toHaveBeenCalledTimes(2);
		expect(indicator(container)?.dataset.platformState).toBe("disconnected");

		platformHealthMock.mockResolvedValue(true);
		await act(async () => {
			await vi.advanceTimersByTimeAsync(PLATFORM_SERVER_POLL_MS);
		});
		expect(platformHealthMock).toHaveBeenCalledTimes(3);
		expect(indicator(container)?.dataset.platformState).toBe("connected");
	});

	it("opens Settings on the platform server page when clicked", async () => {
		useSettingsStore.setState({ platformChat: true });
		const onOpenSettings = vi.fn();
		window.addEventListener("a-coder:open-settings", onOpenSettings);
		await act(async () => {
			root.render(<PlatformServerIndicator />);
		});
		act(() => {
			indicator(container)?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		expect(onOpenSettings).toHaveBeenCalledTimes(1);
		expect(window.location.hash).toBe("#platform");
		window.removeEventListener("a-coder:open-settings", onOpenSettings);
	});

	it("stops polling once platform chat is turned off", async () => {
		useSettingsStore.setState({ platformChat: true });
		await act(async () => {
			root.render(<PlatformServerIndicator />);
		});
		expect(indicator(container)).not.toBeNull();
		act(() => {
			useSettingsStore.setState({ platformChat: false });
		});
		expect(indicator(container)).toBeNull();
		const callsAfterDisable = platformHealthMock.mock.calls.length;
		act(() => {
			window.dispatchEvent(new Event("focus"));
		});
		expect(platformHealthMock.mock.calls.length).toBe(callsAfterDisable);
	});
});
