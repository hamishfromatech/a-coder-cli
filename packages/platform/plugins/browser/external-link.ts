// External-link handoff for the browser plugin. Uses the Tauri shell plugin in the desktop app and falls back to
// window.open in a browser/PWA host. Routed links open in the panel when linkTarget is "desktop".

import { open } from "@tauri-apps/plugin-shell";
import { useBrowserStore } from "./store.ts";
import { setBrowserRightSidebarTab } from "./shell.ts";

const DOMAIN_RE = /^(?:www\.)?[a-z0-9](?:[a-z0-9-]*\.)+[a-z]{2,}(?::\d+)?(?:\/[^\s]*)?$/i;
const SKIP_PROTO_RE = /^(?:file|data|mailto|javascript|blob|chrome|about|tauri):/i;
const LOCAL_HOST_RE = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?$/i;

export function normalizeExternalUrl(value: string): string {
	const trimmed = value.trim();
	if (!trimmed || /^https?:\/\//i.test(trimmed)) return trimmed;
	return DOMAIN_RE.test(trimmed) ? `https://${trimmed}` : trimmed;
}

function parseUrl(value: string): URL | null {
	try {
		return new URL(normalizeExternalUrl(value));
	} catch {
		return null;
	}
}

async function openSystemBrowser(target: string): Promise<void> {
	try {
		await open(target);
	} catch {
		const opened = typeof window !== "undefined" ? window.open(target, "_blank", "noopener,noreferrer") : null;
		if (opened === null) throw new Error("Could not open external link");
	}
}

export function openExternalLink(href: string, options?: { forceDefault?: boolean }): void {
	if (!href || SKIP_PROTO_RE.test(href)) return;
	const target = normalizeExternalUrl(href);
	if (!/^https?:\/\//i.test(target)) return;
	if (!options?.forceDefault && useBrowserStore.getState().linkTarget === "desktop") {
		const state = useBrowserStore.getState();
		if (state.supported) {
			void state.openTab(target).catch(() => {
				void openSystemBrowser(target).catch(() => undefined);
			});
			setBrowserRightSidebarTab("browser");
			return;
		}
	}
	if (LOCAL_HOST_RE.test(parseUrl(target)?.host ?? "")) return;
	void openSystemBrowser(target).catch(() => undefined);
}
