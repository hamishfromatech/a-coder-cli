import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const platformCompactMock = vi.fn();
const platformCancelCompactionMock = vi.fn();
const platformSessionIdMock = vi.fn();

vi.mock("../lib/platform-server", () => ({
	platformCompact: (...args: unknown[]) => platformCompactMock(...args),
	platformCancelCompaction: (...args: unknown[]) => platformCancelCompactionMock(...args),
}));

vi.mock("../lib/platform-chat", () => ({
	platformSessionId: () => platformSessionIdMock() as string,
	usePlatformChatEnabled: () => useSettingsStore.getState().platformChat,
}));

import { PlatformCompactAction } from "./PlatformCompactAction";
import { useSessionStore } from "../stores/session-store";
import { useSettingsStore } from "../stores/settings-store";
import { useToastStore } from "../stores/toast-store";

function compactButton(container: HTMLElement): HTMLButtonElement {
	const button = container.querySelector<HTMLButtonElement>("button[aria-label='Compact platform session context']");
	if (!button) throw new Error("compact control not rendered");
	return button;
}

describe("PlatformCompactAction", () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		platformCompactMock.mockReset();
		platformCancelCompactionMock.mockReset();
		platformSessionIdMock.mockReset();
		platformSessionIdMock.mockReturnValue("session-42");
		useToastStore.getState().clear();
		useSettingsStore.setState({ platformChat: false });
		useSessionStore.setState({ isStreaming: false });
	});

	afterEach(() => {
		act(() => root.unmount());
		container.remove();
		vi.clearAllMocks();
	});

	const render = () =>
		act(() => {
			root.render(<PlatformCompactAction />);
		});

	it("stays out of the chat when platform chat is off", () => {
		render();
		expect(container.querySelector("button")).toBeNull();
	});

	it("compacts the active platform session and echoes the worker's status inline", async () => {
		useSettingsStore.setState({ platformChat: true });
		platformCompactMock.mockResolvedValue({ status: "compacted", entryId: "e1" });
		render();

		await act(async () => {
			compactButton(container).click();
		});

		expect(platformCompactMock).toHaveBeenCalledWith("session-42");
		expect(container.textContent).toContain("compacted");
		const toasts = useToastStore.getState().toasts;
		expect(toasts).toHaveLength(1);
		expect(toasts[0]).toMatchObject({ kind: "success", title: "Context compacted", message: "compacted" });
	});

	it("shows a busy label while the worker is compacting", async () => {
		useSettingsStore.setState({ platformChat: true });
		let resolveCompact!: (value: { status: string }) => void;
		platformCompactMock.mockReturnValue(
			new Promise((resolve) => {
				resolveCompact = resolve;
			}),
		);
		render();

		act(() => {
			compactButton(container).click();
		});

		expect(container.textContent).toContain("compacting");
		expect(compactButton(container).disabled).toBe(true);

		await act(async () => {
			resolveCompact({ status: "compacted" });
		});
		expect(container.textContent).toContain("compacted");
	});

	it("offers a cancel control while compacting and stops the compaction", async () => {
		useSettingsStore.setState({ platformChat: true });
		let resolveCompact!: (value: { status: string }) => void;
		platformCompactMock.mockReturnValue(
			new Promise((resolve) => {
				resolveCompact = resolve;
			}),
		);
		platformCancelCompactionMock.mockResolvedValue(true);
		render();

		act(() => {
			compactButton(container).click();
		});

		const cancelButton = container.querySelector<HTMLButtonElement>(
			"button[aria-label='Cancel platform session compaction']",
		);
		expect(cancelButton).not.toBeNull();
		await act(async () => {
			cancelButton!.click();
		});
		expect(platformCancelCompactionMock).toHaveBeenCalledWith("session-42");

		await act(async () => {
			resolveCompact({ status: "aborted" });
		});
		expect(container.textContent).toContain("aborted");
	});

	it("warns instead of claiming success when the worker cannot compact", async () => {
		useSettingsStore.setState({ platformChat: true });
		platformCompactMock.mockResolvedValue({ status: "unsupported" });
		render();

		await act(async () => {
			compactButton(container).click();
		});

		expect(useToastStore.getState().toasts[0]).toMatchObject({
			kind: "warning",
			title: "Compaction unavailable",
		});
	});

	it("surfaces a failure inline and as an error toast", async () => {
		useSettingsStore.setState({ platformChat: true });
		platformCompactMock.mockRejectedValue(new Error("worker offline"));
		render();

		await act(async () => {
			compactButton(container).click();
		});

		expect(container.textContent).toContain("worker offline");
		expect(useToastStore.getState().toasts[0]).toMatchObject({
			kind: "error",
			title: "Compaction failed",
			message: "worker offline",
		});
	});

	it("is disabled while a turn is streaming", () => {
		useSettingsStore.setState({ platformChat: true });
		useSessionStore.setState({ isStreaming: true });
		render();
		expect(compactButton(container).disabled).toBe(true);
	});
});
