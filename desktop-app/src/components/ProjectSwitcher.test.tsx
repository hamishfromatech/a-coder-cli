import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectSwitcher } from "./ProjectSwitcher";
import { useWorkspaceStore } from "../stores/workspace-store";
import { useSettingsStore } from "../stores/settings-store";
import { open } from "@tauri-apps/plugin-dialog";

const platformWorkspacesMock = vi.fn();
const openPlatformWorkspaceMock = vi.fn();

vi.mock("@tauri-apps/plugin-dialog", () => ({
	open: vi.fn(),
}));

vi.mock("../lib/platform-server", () => ({
	platformWorkspaces: (...args: unknown[]) => platformWorkspacesMock(...args),
	platformRequest: vi.fn(),
}));

vi.mock("../lib/platform-chat", () => ({
	openPlatformWorkspace: (...args: unknown[]) => openPlatformWorkspaceMock(...args),
	usePlatformChatEnabled: () => useSettingsStore.getState().platformChat,
}));

const mockedOpen = vi.mocked(open);

function setInputValue(input: HTMLInputElement, value: string): void {
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	setter?.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("ProjectSwitcher", () => {
	let container: HTMLDivElement;
	let root: Root;
	const onClose = vi.fn();
	const onSelect = vi.fn();

	beforeEach(() => {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		onClose.mockReset();
		onSelect.mockReset();
		platformWorkspacesMock.mockReset();
		openPlatformWorkspaceMock.mockReset();
		useSettingsStore.setState({ platformChat: false });
		useWorkspaceStore.setState({
			current: "/repo/alpha",
			recentProjects: ["/repo/alpha", "/repo/beta", "/repo/gamma"],
		});
	});

	afterEach(() => {
		act(() => root.unmount());
		container.remove();
		vi.clearAllMocks();
	});

	it("lists recents, marks the current project, filters and selects with Enter", () => {
		act(() => root.render(<ProjectSwitcher onClose={onClose} onSelect={onSelect} />));
		const options = Array.from(container.querySelectorAll('[role="option"]'));
		expect(options.map((option) => option.textContent)).toEqual([
			expect.stringContaining("alpha"),
			expect.stringContaining("beta"),
			expect.stringContaining("gamma"),
		]);
		expect(options[0]?.getAttribute("aria-selected")).toBe("true");

		const input = container.querySelector<HTMLInputElement>('input[aria-label="Filter recent projects"]');
		expect(input).not.toBeNull();
		act(() => setInputValue(input!, "bet"));
		const filtered = Array.from(container.querySelectorAll('[role="option"]'));
		expect(filtered).toHaveLength(1);
		expect(filtered[0]?.textContent).toContain("beta");

		act(() => {
			container
				.querySelector('[role="dialog"]')!
				.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
		});
		expect(onSelect).toHaveBeenCalledWith("/repo/beta");
	});

	it("opens the folder picker and closes on Escape", async () => {
		mockedOpen.mockResolvedValue("/repo/new" as never);
		act(() => root.render(<ProjectSwitcher onClose={onClose} onSelect={onSelect} />));

		const choose = Array.from(container.querySelectorAll("button")).find((button) =>
			button.textContent?.includes("Choose folder"),
		);
		expect(choose).toBeDefined();
		await act(async () => {
			choose!.click();
			await Promise.resolve();
		});
		expect(mockedOpen).toHaveBeenCalledWith({ directory: true });
		expect(onSelect).toHaveBeenCalledWith("/repo/new");

		act(() => {
			window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		expect(onClose).toHaveBeenCalled();
	});

	it("lists platform workspaces and opens the selected workspace when platform chat is on", async () => {
		useSettingsStore.setState({ platformChat: true });
		platformWorkspacesMock.mockResolvedValue([
			{
				id: "w1",
				kind: "acoder.coding.project",
				name: "Platform Project",
				parent: "",
				path: "/w1",
				private: false,
				createdAt: 1,
				cwd: "/repo/platform",
			},
		]);
		openPlatformWorkspaceMock.mockResolvedValue(undefined);
		await act(async () => {
			root.render(<ProjectSwitcher onClose={onClose} onSelect={onSelect} />);
		});
		const options = Array.from(container.querySelectorAll('[role="option"]'));
		expect(options.map((option) => option.textContent)).toEqual([
			expect.stringContaining("Platform Project"),
		]);
		expect(options[0]?.textContent).toContain("/repo/platform");
		act(() => {
			container
				.querySelector('[role="dialog"]')!
				.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
		});
		expect(openPlatformWorkspaceMock).toHaveBeenCalledWith({
			id: "w1",
			name: "Platform Project",
			cwd: "/repo/platform",
		});
		expect(onSelect).not.toHaveBeenCalled();
	});

	it("removes a recent without switching to it", () => {
		act(() => root.render(<ProjectSwitcher onClose={onClose} onSelect={onSelect} />));
		const removeBeta = container.querySelector<HTMLButtonElement>(
			'button[aria-label="Remove beta from recent"]',
		);
		expect(removeBeta).not.toBeNull();
		act(() => removeBeta!.click());
		expect(onSelect).not.toHaveBeenCalled();
		expect(useWorkspaceStore.getState().recentProjects).toEqual(["/repo/alpha", "/repo/gamma"]);
	});
});
