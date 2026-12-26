import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const platformHealthMock = vi.fn();

vi.mock("../lib/platform-server", () => ({
	platformHealth: (...args: unknown[]) => platformHealthMock(...args),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("../lib/rpc", () => ({
	listModes: vi.fn().mockResolvedValue({ modes: [] }),
	setMode: vi.fn(),
	setPlanMode: vi.fn(),
	setPermissionMode: vi.fn(),
	killBackgroundProcess: vi.fn(),
}));

import { useSettingsStore } from "../stores/settings-store";
import { StatusBar } from "./StatusBar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The status bar is where the indicator lives; this only guards the wiring. */
describe("StatusBar → platform server indicator", () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		platformHealthMock.mockReset();
		platformHealthMock.mockResolvedValue(true);
		useSettingsStore.setState({ platformChat: false });
	});

	afterEach(() => {
		act(() => root.unmount());
		container.remove();
	});

	const render = async () => {
		await act(async () => {
			root.render(<StatusBar projectPath="/tmp/demo" onReconnect={() => {}} />);
		});
	};

	it("stays out of the bar while platform chat is off", async () => {
		await render();
		expect(container.querySelector("[data-platform-state]")).toBeNull();
	});

	it("shows the platform server state while platform chat is on", async () => {
		useSettingsStore.setState({ platformChat: true });
		await render();
		const button = container.querySelector("[data-platform-state]");
		expect(button?.getAttribute("data-platform-state")).toBe("connected");
	});
});
