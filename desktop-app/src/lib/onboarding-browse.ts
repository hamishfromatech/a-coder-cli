/** Best-effort profile-link browsing through the desktop browser panel. Opens
 *  each supplied URL in a real tab through the panel's own address bar, waits
 *  for it to settle, reads its text snapshot through the page agent, then
 *  restores the sidebar. */

import browser, { type TabInfo } from "./browser";
import type { ProfileLinkSnapshot } from "./onboarding-plan";
import { useUiStore } from "../stores/ui-store";

export type BrowseProgressStatus = "pending" | "loading" | "done" | "error";

const ADDRESS_SELECTOR = 'input[aria-label="Address and search"]';

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function comparableUrl(value: string): string | null {
	try {
		const url = new URL(value);
		return `${url.origin}${url.pathname}${url.search}`;
	} catch {
		return null;
	}
}

function findAddressInput(): HTMLInputElement | null {
	const input = document.querySelector<HTMLInputElement>(ADDRESS_SELECTOR);
	if (!input || !input.closest("form")) return null;
	return input;
}

function setAddressValue(input: HTMLInputElement, value: string): void {
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	if (!setter) throw new Error("Could not set the browser address");
	input.focus();
	setter.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Visit each URL in the desktop browser and return its page text snapshot. */
export async function browseProfileLinks(
	urls: readonly string[],
	onProgress?: (url: string, status: BrowseProgressStatus, detail?: string) => void,
): Promise<ProfileLinkSnapshot[]> {
	if (urls.length === 0) return [];
	const previousTab = useUiStore.getState().rightSidebarTab;
	const previousOpen = useUiStore.getState().rightSidebarOpen;
	const results: ProfileLinkSnapshot[] = [];
	let preexistingTabIds: Set<string> | null = null;
	try {
		const supported = await browser.supported().catch(() => false);
		if (!supported) {
			for (const url of urls) {
				onProgress?.(url, "error", "Desktop browser preview is not available here");
				results.push({ url, error: "Desktop browser preview is not available here" });
			}
			return results;
		}
		preexistingTabIds = new Set((await browser.tabList().catch(() => [])).map((tab) => tab.tabId));
		// Show the browser panel and wait for its own address bar. The browser
		// panel runs from the platform web facet and owns its tab store; driving
		// the visible address form keeps this flow identical to a real visit.
		useUiStore.getState().setRightSidebarTab("browser");
		const mountDeadline = Date.now() + 5000;
		let input: HTMLInputElement | null = null;
		while (Date.now() < mountDeadline) {
			input = findAddressInput();
			if (input) break;
			await sleep(80);
		}
		if (!input) {
			throw new Error("The browser panel did not open");
		}
		// Give the panel a fresh start tab so restored tabs stay untouched.
		const newTab = document.querySelector<HTMLButtonElement>('button[aria-label="New tab"]');
		newTab?.click();
		await sleep(300);

		for (const url of urls) {
			onProgress?.(url, "loading");
			try {
				const currentInput = findAddressInput();
				const form = currentInput?.closest("form");
				if (!currentInput || !form) throw new Error("The browser address bar is not available");
				setAddressValue(currentInput, url);
				await sleep(40);
				form.requestSubmit();

				const wanted = comparableUrl(url);
				let tab: TabInfo | undefined;
				const navDeadline = Date.now() + 12_000;
				while (Date.now() < navDeadline) {
					const tabs = await browser.tabList().catch(() => []);
					tab = tabs.find((entry) => {
						if (!entry.url) return false;
						if (wanted !== null && comparableUrl(entry.url) === wanted) return true;
						return entry.url === url;
					});
					if (tab?.title) break;
					await sleep(150);
				}
				if (!tab) throw new Error("The page did not open in the browser tab");
				// Let client-rendered pages settle before reading the DOM.
				await sleep(700);
				const answer = await browser.agent(tab.tabId, { op: "snapshot", fullPage: false }, true);
				const raw = answer.result;
				const result =
					raw !== null && typeof raw === "object" && !Array.isArray(raw)
						? (raw as { readonly ok?: unknown; readonly text?: unknown })
						: undefined;
				const text = typeof result?.text === "string" ? result.text.trim() : "";
				if (result?.ok === false || text === "") throw new Error("The page returned no readable text");
				onProgress?.(url, "done", tab.title || url);
				results.push({
					url,
					...(tab.title ? { title: tab.title } : {}),
					text: text.slice(0, 8000),
				});
			} catch (error) {
				const detail = errorText(error);
				onProgress?.(url, "error", detail);
				results.push({ url, error: detail });
			}
		}
		return results;
	} finally {
		// Close the tabs this pass opened; leave any session tabs from before.
		if (preexistingTabIds !== null) {
			const tabs = await browser.tabList().catch(() => []);
			for (const tab of tabs) {
				if (preexistingTabIds.has(tab.tabId)) continue;
				await browser.close(tab.tabId).catch(() => undefined);
			}
		}
		if (previousOpen) {
			useUiStore.getState().setRightSidebarTab(previousTab);
		} else {
			useUiStore.getState().setRightSidebarOpen(false);
		}
	}
}
