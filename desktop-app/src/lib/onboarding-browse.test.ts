import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	supported: vi.fn(async () => true),
	tabList: vi.fn(async (): Promise<Array<{ tabId: string; url: string | null; title: string }>> => []),
	agent: vi.fn(async () => ({ installed: true, result: { ok: true, text: "Example Domain text" } })),
	close: vi.fn(async () => undefined),
}));

vi.mock("./browser", () => ({
	default: {
		supported: mocks.supported,
		tabList: mocks.tabList,
		agent: mocks.agent,
		close: mocks.close,
	},
}));

import { browseProfileLinks } from "./onboarding-browse";
import { useUiStore } from "../stores/ui-store";

describe("browseProfileLinks", () => {
	beforeEach(() => {
		mocks.supported.mockResolvedValue(true);
		mocks.tabList.mockResolvedValue([]);
		mocks.agent.mockResolvedValue({ installed: true, result: { ok: true, text: "Example Domain text" } });
		mocks.close.mockClear();
		useUiStore.setState({ rightSidebarOpen: false, rightSidebarTab: "files" });
		document.body.innerHTML = `
			<form id="address">
				<input aria-label="Address and search" />
			</form>
			<button aria-label="New tab" type="button"></button>
		`;
	});

	afterEach(() => {
		document.body.innerHTML = "";
	});

	it("navigates through the visible browser address form and reads the page snapshot", async () => {
		const form = document.getElementById("address") as HTMLFormElement;
		const input = form.querySelector("input") as HTMLInputElement;
		let submitted = "";
		form.addEventListener("submit", (event) => {
			event.preventDefault();
			submitted = input.value;
		});
		mocks.tabList.mockImplementation(async () =>
			submitted === ""
				? []
				: [{ tabId: "tab-1", url: submitted, title: "Example Domain" }],
		);
		const result = await browseProfileLinks(["https://example.com"]);
		expect(submitted).toBe("https://example.com");
		expect(result).toEqual([
			{
				url: "https://example.com",
				title: "Example Domain",
				text: "Example Domain text",
			},
		]);
		expect(mocks.agent).toHaveBeenCalledWith("tab-1", { op: "snapshot", fullPage: false }, true);
		expect(mocks.close).toHaveBeenCalledWith("tab-1");
		expect(useUiStore.getState().rightSidebarOpen).toBe(false);
	});
});
