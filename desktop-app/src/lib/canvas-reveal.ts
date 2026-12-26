import { useUiStore } from "../stores/ui-store";

/**
 * Bring the Canvas panel forward for a finished canvas tool result. Driven
 * from the tool result (which carries the canvas id) rather than the call, so
 * a failed create never opens an empty panel. History hydration does not
 * replay tool results, so this only fires for live agent work.
 */
export function maybeRevealCanvas(message: { readonly role?: unknown; readonly details?: unknown }): void {
	if (message.role !== "toolResult") return;
	const details = message.details;
	if (details === null || typeof details !== "object" || Array.isArray(details)) return;
	const record = details as { readonly kind?: unknown; readonly canvasId?: unknown };
	if (record.kind !== "canvas" || typeof record.canvasId !== "string" || record.canvasId === "") return;
	const ui = useUiStore.getState();
	if (ui.rightSidebarOpen && ui.rightSidebarTab === "canvases" && ui.selectedCanvasId === record.canvasId) return;
	ui.openCanvas(record.canvasId);
}
