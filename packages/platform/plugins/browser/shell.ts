// Shell integration for the browser plugin: open/switch the right sidebar through the shared window event contract.

export function setBrowserRightSidebarTab(tab: string): void {
	window.dispatchEvent(new CustomEvent("a-coder:set-right-sidebar-tab", { detail: { tab } }));
}

export function setBrowserRightSidebarOpen(open: boolean): void {
	window.dispatchEvent(new CustomEvent("a-coder:set-right-sidebar-open", { detail: { open } }));
}
