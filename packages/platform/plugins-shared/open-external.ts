// Shared external-link helper for plugins: Tauri shell plugin when available, window.open fallback otherwise.

import { open } from "@tauri-apps/plugin-shell";

export async function openExternalUrl(url: string): Promise<void> {
	try {
		await open(url);
	} catch {
		const opened = typeof window !== "undefined" ? window.open(url, "_blank", "noopener,noreferrer") : null;
		if (opened === null) throw new Error("Could not open external link");
	}
}

export function openExternalLink(href: string, _options?: { forceDefault?: boolean }): void {
	if (!/^https?:\/\//i.test(href)) return;
	void openExternalUrl(href).catch(() => undefined);
}
