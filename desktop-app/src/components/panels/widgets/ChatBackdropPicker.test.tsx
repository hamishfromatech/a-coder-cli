import { open } from "@tauri-apps/plugin-dialog";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSettingsStore } from "../../../stores/settings-store";
import { ChatBackdropPicker } from "./ChatBackdropPicker";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("ChatBackdropPicker", () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		useSettingsStore.setState({ chatBackdrop: true, chatBackdropOpacity: 0.025, chatBackdropImage: null });
		act(() => {
			root.render(<ChatBackdropPicker />);
		});
	});

	afterEach(() => {
		act(() => root.unmount());
		container.remove();
	});

	it("shows the current opacity percentage and updates it from the slider", () => {
		expect(container.textContent).toContain("2.5%");
		const slider = container.querySelector<HTMLInputElement>("#chat-backdrop-opacity");
		expect(slider).not.toBeNull();
		act(() => {
			const setter = Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set;
			setter?.call(slider, "25");
			slider!.dispatchEvent(new Event("input", { bubbles: true }));
		});
		expect(useSettingsStore.getState().chatBackdropOpacity).toBe(0.25);
		expect(container.textContent).toContain("25%");
	});

	it("disables the opacity slider while the backdrop is off", () => {
		useSettingsStore.setState({ chatBackdrop: false });
		act(() => {
			root.render(<ChatBackdropPicker />);
		});
		const slider = container.querySelector<HTMLInputElement>("#chat-backdrop-opacity");
		expect(slider?.disabled).toBe(true);
	});

	it("clamps opacity to the 0..1 range in the store", () => {
		useSettingsStore.getState().setChatBackdropOpacity(2);
		expect(useSettingsStore.getState().chatBackdropOpacity).toBe(1);
		useSettingsStore.getState().setChatBackdropOpacity(-1);
		expect(useSettingsStore.getState().chatBackdropOpacity).toBe(0);
	});

	it("chooses a custom image, turns the backdrop on, and lifts faint texture opacity", async () => {
		vi.mocked(open).mockResolvedValueOnce("/Users/hamish/Pictures/My Trip (2).jpg");
		useSettingsStore.setState({ chatBackdrop: false, chatBackdropOpacity: 0.025 });
		act(() => {
			root.render(<ChatBackdropPicker />);
		});
		expect(container.textContent).toContain("Built-in texture");
		const choose = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent === "Choose…",
		);
		expect(choose).toBeDefined();
		await act(async () => {
			choose!.click();
			await Promise.resolve();
		});
		expect(useSettingsStore.getState().chatBackdropImage).toBe("/Users/hamish/Pictures/My Trip (2).jpg");
		expect(useSettingsStore.getState().chatBackdrop).toBe(true);
		expect(useSettingsStore.getState().chatBackdropOpacity).toBe(0.15);
		expect(container.textContent).toContain("My Trip (2).jpg");

		const reset = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent === "Use default",
		);
		act(() => reset!.click());
		expect(useSettingsStore.getState().chatBackdropImage).toBeNull();
		expect(container.textContent).toContain("Built-in texture");
	});

	it("leaves a chosen opacity alone and ignores a cancelled dialog", async () => {
		useSettingsStore.setState({ chatBackdropOpacity: 0.4 });
		act(() => {
			root.render(<ChatBackdropPicker />);
		});
		const choose = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent === "Choose…",
		)!;
		vi.mocked(open).mockResolvedValueOnce(null);
		await act(async () => {
			choose.click();
			await Promise.resolve();
		});
		expect(useSettingsStore.getState().chatBackdropImage).toBeNull();

		vi.mocked(open).mockResolvedValueOnce("/tmp/photo.png");
		await act(async () => {
			choose.click();
			await Promise.resolve();
		});
		expect(useSettingsStore.getState().chatBackdropImage).toBe("/tmp/photo.png");
		expect(useSettingsStore.getState().chatBackdropOpacity).toBe(0.4);
	});
});
