import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
		useSettingsStore.setState({ chatBackdrop: true, chatBackdropOpacity: 0.025 });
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
});
