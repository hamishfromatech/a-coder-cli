/** Best-effort profile-link browsing through the desktop browser panel. Opens
 *  each supplied URL in a real tab, waits for it to settle, reads its text
 *  snapshot through the page agent, then restores the sidebar. */

import browser from "./browser";
import type { ProfileLinkSnapshot } from "./onboarding-plan";
import { useBrowserStore } from "../stores/browser-store";
import { useUiStore } from "../stores/ui-store";

export type BrowseProgressStatus = "pending" | "loading" | "done" | "error";

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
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
	try {
		await useBrowserStore.getState().init();
		const supported = useBrowserStore.getState().supported;
		if (!supported) {
			for (const url of urls) {
				onProgress?.(url, "error", "Desktop browser preview is not available here");
				results.push({ url, error: "Desktop browser preview is not available here" });
			}
			return results;
		}
		// Show the browser panel so its native page view has bounds and can load.
		useUiStore.getState().setRightSidebarTab("browser");
		await sleep(250);
		for (const url of urls) {
			onProgress?.(url, "loading");
			let tabId: string | null = null;
			try {
				const before = new Set(useBrowserStore.getState().tabs.map((tab) => tab.id));
				await useBrowserStore.getState().openTab(url);
				const opened = useBrowserStore.getState();
				tabId =
					opened.activeId && !before.has(opened.activeId)
						? opened.activeId
						: (opened.tabs.find((tab) => tab.url === url && !before.has(tab.id))?.id ?? opened.activeId);
				if (!tabId) throw new Error("The browser did not open a tab");
				const deadline = Date.now() + 12_000;
				let tab = useBrowserStore.getState().tabs.find((entry) => entry.id === tabId);
				while (Date.now() < deadline) {
					tab = useBrowserStore.getState().tabs.find((entry) => entry.id === tabId);
					if (tab && tab.url !== "" && !tab.loading) break;
					await sleep(300);
				}
				if (!tab) throw new Error("The browser tab closed before the page loaded");
				// Let client-rendered pages settle before reading the DOM.
				await sleep(800);
				const answer = await browser.agent(tabId, { op: "snapshot", fullPage: false }, true);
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
			} finally {
				if (tabId) await useBrowserStore.getState().close(tabId).catch(() => undefined);
			}
		}
		return results;
	} finally {
		if (previousOpen) {
			useUiStore.getState().setRightSidebarTab(previousTab);
		} else {
			useUiStore.getState().setRightSidebarOpen(false);
		}
	}
}
