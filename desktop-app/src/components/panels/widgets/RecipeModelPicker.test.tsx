import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getAvailableModelsMock = vi.fn();
const getDecisionModelsMock = vi.fn();
const refreshModelsMock = vi.fn();

vi.mock("../../../lib/rpc", () => ({
	getAvailableModels: (...args: unknown[]) => getAvailableModelsMock(...args),
	getDecisionModels: (...args: unknown[]) => getDecisionModelsMock(...args),
	refreshModels: (...args: unknown[]) => refreshModelsMock(...args),
}));

import { RecipeModelPicker } from "./RecipeModelPicker";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setSelectValue(select: HTMLSelectElement, value: string): void {
	const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
	setter?.call(select, value);
	select.dispatchEvent(new Event("change", { bubbles: true }));
}

describe("RecipeModelPicker", () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		getAvailableModelsMock.mockReset();
		getDecisionModelsMock.mockReset();
		refreshModelsMock.mockReset();
		getAvailableModelsMock.mockResolvedValue({
			models: [
				{ provider: "ollama", id: "lfm3-vl:2b-nvfp4", name: "Local vision" },
				{ provider: "openai", id: "gpt-5", name: "Cloud chat" },
			],
		});
		getDecisionModelsMock.mockResolvedValue({
			models: [
				{
					provider: "ollama",
					id: "tev1:4b-nvfp4",
					name: "Local judge",
					input: ["text"],
					contextWindow: 32000,
				},
			],
		});
		refreshModelsMock.mockResolvedValue(undefined);
	});

	afterEach(() => {
		act(() => root.unmount());
		container.remove();
	});

	it("lists only local chat models and reports selections", async () => {
		const onChange = vi.fn();
		await act(async () => {
			root.render(<RecipeModelPicker kind="chat" value={undefined} onChange={onChange} />);
			await Promise.resolve();
		});
		const select = container.querySelector<HTMLSelectElement>('select[aria-label="Recipe local model"]');
		expect(select).not.toBeNull();
		expect(container.textContent).toContain("Local vision");
		expect(container.textContent).not.toContain("Cloud chat");
		await act(async () => {
			setSelectValue(select!, "ollama/lfm3-vl:2b-nvfp4");
		});
		expect(onChange).toHaveBeenCalledWith("ollama/lfm3-vl:2b-nvfp4");
	});

	it("lists decision models and clears to automatic", async () => {
		const onChange = vi.fn();
		await act(async () => {
			root.render(
				<RecipeModelPicker kind="decision" value="ollama/tev1:4b-nvfp4" onChange={onChange} />,
			);
			await Promise.resolve();
		});
		const select = container.querySelector<HTMLSelectElement>('select[aria-label="Recipe decision model"]');
		expect(select?.value).toBe("ollama/tev1:4b-nvfp4");
		expect(container.textContent).toContain("Local judge");
		await act(async () => {
			setSelectValue(select!, "");
		});
		expect(onChange).toHaveBeenCalledWith(undefined);
	});
});
