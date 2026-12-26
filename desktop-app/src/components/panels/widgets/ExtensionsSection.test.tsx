import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const platformExtensionsMock = vi.fn();
const platformExtensionMarketplaceMock = vi.fn();
const platformInstallExtensionMock = vi.fn();
const platformToggleExtensionMock = vi.fn();
const platformRemoveExtensionMock = vi.fn();
const platformUpdateExtensionMock = vi.fn();
const platformRollbackExtensionMock = vi.fn();
const platformAddExtensionMarketplaceMock = vi.fn();
const platformRemoveExtensionMarketplaceMock = vi.fn();

vi.mock("../../../lib/platform-server", () => ({
	platformExtensions: (...args: unknown[]) => platformExtensionsMock(...args),
	platformExtensionMarketplace: (...args: unknown[]) => platformExtensionMarketplaceMock(...args),
	platformInstallExtension: (...args: unknown[]) => platformInstallExtensionMock(...args),
	platformToggleExtension: (...args: unknown[]) => platformToggleExtensionMock(...args),
	platformRemoveExtension: (...args: unknown[]) => platformRemoveExtensionMock(...args),
	platformUpdateExtension: (...args: unknown[]) => platformUpdateExtensionMock(...args),
	platformRollbackExtension: (...args: unknown[]) => platformRollbackExtensionMock(...args),
	platformAddExtensionMarketplace: (...args: unknown[]) => platformAddExtensionMarketplaceMock(...args),
	platformRemoveExtensionMarketplace: (...args: unknown[]) => platformRemoveExtensionMarketplaceMock(...args),
}));

import { ExtensionsSection } from "./ExtensionsSection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setInputValue(input: HTMLInputElement, value: string): void {
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	setter?.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

const builtins = [
	{
		name: "ide",
		title: "IDE",
		description: "Editor and files",
		category: "Workspace",
		tags: ["editor"],
		kind: "builtin",
		source: { kind: "builtin" },
		installed: true,
		enabled: true,
		loaded: true,
		required: false,
		builtIn: true,
		components: {},
	},
	{
		name: "voice",
		title: "Voice",
		description: "Speech calls",
		category: "Communication",
		tags: ["audio"],
		kind: "builtin",
		source: { kind: "builtin" },
		installed: true,
		enabled: true,
		loaded: true,
		required: false,
		builtIn: true,
		components: {},
	},
];

const marketplaceEntry = {
	id: "market:claude-review",
	name: "claude-review",
	title: "Claude review",
	description: "Review helper",
	version: "1.0.0",
	marketplaceId: "market",
	marketplaceName: "Test market",
	source: { kind: "claude-local", path: "/plugins/claude-review" },
	installed: false,
	tags: ["review"],
};

describe("ExtensionsSection", () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		platformExtensionsMock.mockReset();
		platformExtensionMarketplaceMock.mockReset();
		platformInstallExtensionMock.mockReset();
		platformToggleExtensionMock.mockReset();
		platformRemoveExtensionMock.mockReset();
		platformUpdateExtensionMock.mockReset();
		platformRollbackExtensionMock.mockReset();
		platformAddExtensionMarketplaceMock.mockReset();
		platformRemoveExtensionMarketplaceMock.mockReset();
		platformExtensionsMock.mockResolvedValue({ ok: true, extensions: builtins, marketplaces: [] });
		platformExtensionMarketplaceMock.mockResolvedValue({
			ok: true,
			entries: [
				{
					...marketplaceEntry,
					id: "builtin:ide",
					name: "ide",
					title: "IDE",
					marketplaceId: "builtin",
					marketplaceName: "Built in",
					source: { kind: "builtin" },
					installed: true,
				},
				marketplaceEntry,
			],
			sources: [{ id: "market", name: "Test market", url: "/tmp/market", addedAt: "2026-01-01T00:00:00Z" }],
			errors: [],
		});
		platformInstallExtensionMock.mockResolvedValue({ ok: true });
		platformToggleExtensionMock.mockResolvedValue(builtins);
	});

	afterEach(() => {
		act(() => root.unmount());
		container.remove();
	});

	async function render(): Promise<void> {
		await act(async () => {
			root.render(<ExtensionsSection />);
			await Promise.resolve();
		});
	}

	it("lists installed built-in extensions and remote marketplace entries", async () => {
		await render();
		expect(container.textContent).toContain("IDE");
		expect(container.textContent).toContain("Voice");
		expect(container.textContent).toContain("Built in");
		expect(container.textContent).toContain("Claude review");
		expect(container.textContent).toContain("Test market");
	});

	it("installs a Claude plugin from a local folder", async () => {
		await render();
		const input = container.querySelector<HTMLInputElement>('input[aria-label="Claude plugin folder or git URL"]');
		expect(input).not.toBeNull();
		await act(async () => {
			setInputValue(input!, "/tmp/claude-review");
		});
		const section = input!.closest("section");
		const installButton = Array.from(section?.querySelectorAll("button") ?? []).find((button) =>
			button.textContent?.includes("Install"),
		);
		expect(installButton).toBeDefined();
		await act(async () => {
			installButton!.click();
			await Promise.resolve();
		});
		expect(platformInstallExtensionMock).toHaveBeenCalledWith({
			source: { kind: "claude-local", path: "/tmp/claude-review" },
		});
	});

	it("installs a marketplace entry", async () => {
		await render();
		const card = Array.from(container.querySelectorAll("div")).find(
			(element) => element.textContent?.includes("Claude review") && element.textContent?.includes("Install"),
		);
		const installButton = Array.from(card?.querySelectorAll("button") ?? []).find(
			(button) => button.textContent?.trim() === "Install",
		);
		expect(installButton).toBeDefined();
		await act(async () => {
			installButton!.click();
			await Promise.resolve();
		});
		expect(platformInstallExtensionMock).toHaveBeenCalledWith({
			marketplaceId: "market",
			name: "claude-review",
		});
	});
});
