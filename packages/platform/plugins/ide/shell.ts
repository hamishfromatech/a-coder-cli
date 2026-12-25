// Shell integration for the IDE plugin: ask the desktop shell to switch interface mode or open the right sidebar
// through the shared window event contract.

export function setIdeInterfaceMode(mode: "simple" | "advanced" | "ide"): void {
	window.dispatchEvent(new CustomEvent("a-coder:set-interface-mode", { detail: { mode } }));
}

export function setIdeRightSidebarOpen(open: boolean): void {
	window.dispatchEvent(new CustomEvent("a-coder:set-right-sidebar-open", { detail: { open } }));
}
