import { useEffect, useState } from "react";

/**
 * Keeps a drawer's children mounted for the exit transition after `open`
 * turns false, so the panel slides out with its content instead of blanking
 * to an empty shell.
 */
export function usePresence(open: boolean, durationMs = 320): boolean {
	const [present, setPresent] = useState(open);
	useEffect(() => {
		if (open) {
			setPresent(true);
			return;
		}
		const timer = window.setTimeout(() => setPresent(false), durationMs);
		return () => window.clearTimeout(timer);
	}, [open, durationMs]);
	return open || present;
}
