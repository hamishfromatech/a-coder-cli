// Read desktop UI preferences that are persisted in the desktop settings store's localStorage entry without
// importing the desktop store itself. Components re-read on the shell's settings-changed event.

import { useSyncExternalStore } from "react";

const SETTINGS_KEY = "a-coder-desktop-settings";
const CHANGE_EVENT = "a-coder:settings-changed";

function readStoredSettings(): Record<string, unknown> {
	try {
		if (typeof globalThis.localStorage === "undefined") return {};
		const raw = globalThis.localStorage.getItem(SETTINGS_KEY);
		if (!raw) return {};
		const parsed: unknown = JSON.parse(raw);
		if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
		const state = (parsed as { readonly state?: unknown }).state;
		return state !== null && typeof state === "object" && !Array.isArray(state)
			? (state as Record<string, unknown>)
			: {};
	} catch {
		return {};
	}
}

function subscribe(onChange: () => void): () => void {
	window.addEventListener(CHANGE_EVENT, onChange);
	window.addEventListener("storage", onChange);
	return () => {
		window.removeEventListener(CHANGE_EVENT, onChange);
		window.removeEventListener("storage", onChange);
	};
}

export function useDesktopSetting<T>(key: string, fallback: T): T {
	return useSyncExternalStore(
		subscribe,
		() => {
			const value = readStoredSettings()[key];
			return value === undefined || value === null ? fallback : (value as T);
		},
		() => fallback,
	);
}
