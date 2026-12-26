import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("qrcode", () => ({
	default: { toDataURL: vi.fn().mockResolvedValue("data:image/png;base64,qr") },
}));

import type { PlatformReachStatus } from "../../lib/platform-server.ts";
import { ReachSharePanel, type ReachClient } from "./ReachSharePanel.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
const containers: HTMLElement[] = [];

afterEach(() => {
	for (const root of roots.splice(0)) act(() => root.unmount());
	for (const container of containers.splice(0)) container.remove();
});

function mount(node: React.ReactNode): HTMLElement {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	roots.push(root);
	containers.push(container);
	act(() => root.render(node));
	return container;
}

function click(element: Element | null | undefined): void {
	expect(element).not.toBeNull();
	act(() => {
		element?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
	});
}

function fakeClient(): ReachClient & {
	on: ReturnType<typeof vi.fn>;
	off: ReturnType<typeof vi.fn>;
} {
	let statuses: PlatformReachStatus[] = [
		{
			id: "local",
			title: "This device",
			available: true,
			active: true,
			baseUrl: "http://127.0.0.1:4321",
			allowedHosts: [],
		},
		{
			id: "tailscale",
			title: "Tailscale",
			available: true,
			active: false,
			allowedHosts: [],
			hint: "Private tailnet address",
		},
		{
			id: "cloudflare",
			title: "Cloudflare",
			available: true,
			active: false,
			allowedHosts: [],
			hint: "Public quick or named tunnel",
		},
	];
	const on = vi.fn(async (input: { readonly provider: "tailscale" | "cloudflare"; readonly mode?: string; readonly quick?: boolean }) => {
		statuses = statuses.map((status) =>
			status.id === input.provider
				? {
						...status,
						active: true,
						baseUrl: input.provider === "tailscale" ? "https://box.tail.ts.net" : "https://quick.trycloudflare.com",
						allowedHosts: [input.provider === "tailscale" ? "box.tail.ts.net" : "quick.trycloudflare.com"],
						...(input.mode === "funnel" ? { detail: "funnel mode" } : {}),
					}
				: status,
		);
		return statuses.find((status) => status.id === input.provider)!;
	});
	const off = vi.fn(async (provider: "tailscale" | "cloudflare") => {
		statuses = statuses.map((status) =>
			status.id === provider ? { ...status, active: false, baseUrl: undefined, allowedHosts: [] } : status,
		);
		return statuses.find((status) => status.id === provider)!;
	});
	return {
		status: vi.fn(async () => [...statuses]),
		on,
		off,
		health: vi.fn(async () => true),
	};
}

describe("ReachSharePanel", () => {
	it("shows local link/QR, toggles Tailscale and confirms public Cloudflare exposure", async () => {
		const client = fakeClient();
		const container = mount(<ReachSharePanel client={client} />);
		await vi.waitFor(() => {
			expect(container.querySelector("[data-reach-provider='local']")).not.toBeNull();
			expect(container.querySelector("[data-reach-health]")?.textContent).toBe("Healthy");
		});
		expect(container.querySelector("[data-reach-link='This device link']")?.textContent).toContain("http://127.0.0.1:4321");
		await vi.waitFor(() => {
			expect(container.querySelector("img[alt='QR code for This device link']")).not.toBeNull();
		});
		const copy = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Copy link"));
		click(copy);
		expect(navigator.clipboard.writeText).toHaveBeenCalledWith("http://127.0.0.1:4321");

		const enableTailscale = [...container.querySelectorAll("button")].find(
			(button) => button.textContent === "Enable tailnet",
		);
		click(enableTailscale);
		await vi.waitFor(() => {
			expect(client.on).toHaveBeenCalledWith({ provider: "tailscale", mode: "serve" });
		});
		await vi.waitFor(() => {
			expect(container.textContent).toContain("https://box.tail.ts.net");
		});
		const disable = [...container.querySelectorAll("button")].find((button) => button.textContent === "Disable");
		click(disable);
		await vi.waitFor(() => {
			expect(client.off).toHaveBeenCalledWith("tailscale");
		});
		await vi.waitFor(() => {
			expect(
				[...container.querySelectorAll("button")].some((button) => button.textContent === "Enable tailnet"),
			).toBe(true);
		});

		const quick = [...container.querySelectorAll("button")].find((button) =>
			button.textContent?.includes("Quick tunnel"),
		);
		click(quick);
		expect(container.querySelector("[data-reach-confirm]")).not.toBeNull();
		expect(client.on).not.toHaveBeenCalledWith(expect.objectContaining({ provider: "cloudflare" }));
		const expose = [...container.querySelectorAll("button")].find((button) => button.textContent === "Expose publicly");
		click(expose);
		await vi.waitFor(() => {
			expect(client.on).toHaveBeenCalledWith({ provider: "cloudflare", quick: true });
		});
		await vi.waitFor(() => {
			expect(container.querySelector("[data-public-warning]")?.textContent).toContain("Public exposure");
		});
	});
});
