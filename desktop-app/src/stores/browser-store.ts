// Re-export the browser plugin store so the desktop shell and plugin panel share one implementation.
export * from "../../../packages/platform/plugins/browser/store.ts";

// The plugin web facet bundles its own copy of the store module. Both copies
// already relay state through DOM events, but the plugin module labels its
// own emissions "plugin" and listens only for "shell". Re-emit plugin updates
// as "shell" from this shell copy so changes made in the browser panel reach
// shell callers (settings, external links) and shell changes reach the panel.
interface BrowserStoreSyncDetail {
	readonly source: "shell" | "plugin";
	readonly state: Record<string, unknown>;
}

if (typeof window !== "undefined") {
	window.addEventListener("a-coder:browser-store-changed", (event) => {
		const detail = (event as CustomEvent<BrowserStoreSyncDetail>).detail;
		if (detail?.source !== "plugin" || detail.state === undefined) return;
		window.dispatchEvent(
			new CustomEvent<BrowserStoreSyncDetail>("a-coder:browser-store-changed", {
				detail: { source: "shell", state: detail.state },
			}),
		);
	});
}
