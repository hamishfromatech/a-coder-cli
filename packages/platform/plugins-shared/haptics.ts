// Shared haptic intent helper: dispatches a window event the desktop haptics provider handles.

export type HapticIntent =
	| "cancel"
	| "close"
	| "crisp"
	| "error"
	| "open"
	| "selection"
	| "streamDone"
	| "streamStart"
	| "submit"
	| "success"
	| "tap"
	| "warning";

let lastSelectionAt = 0;

export function triggerHaptic(intent: HapticIntent = "selection"): void {
	if (typeof window === "undefined") return;
	const now = performance.now();
	if (intent === "selection") {
		if (now - lastSelectionAt < 50) return;
		lastSelectionAt = now;
	}
	window.dispatchEvent(new CustomEvent("a-coder:haptic", { detail: { intent } }));
}
