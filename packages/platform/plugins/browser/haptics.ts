// Lightweight haptic intent helper for browser UI actions; uses the platform vibrate API when available.

export type HapticIntent = "cancel" | "open" | "selection" | "submit" | "close";

export function triggerHaptic(_intent: HapticIntent = "selection"): void {
	try {
		if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") navigator.vibrate(8);
	} catch {
		// Haptics unavailable.
	}
}
