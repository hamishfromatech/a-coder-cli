import { invoke } from "@tauri-apps/api/core";
import React from "react";

// Debug aid: capture renderer fatals before the window goes dark.
window.addEventListener("error", (e) => {
	void invoke("debug_log", {
		line: `${new Date().toISOString()} ERROR ${e.message} @ ${e.filename}:${e.lineno}:${e.colno}`,
	}).catch(() => {});
});
window.addEventListener("unhandledrejection", (e) => {
	void invoke("debug_log", {
		line: `${new Date().toISOString()} REJECTION ${String(e.reason).slice(0, 500)}`,
	}).catch(() => {});
});

import ReactDOM from "react-dom/client";
import App from "./App";
import { HudShell } from "./components/hud/HudShell";
import { isHudWindow } from "./lib/hud";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { HapticsProvider } from "./components/HapticsProvider";
import { ExtensionProvider, WebFacetsBridge } from "./extensions";
import { useSettingsStore } from "./stores/settings-store";
import { applyNamedTheme } from "./lib/themes";
import { primeAudio } from "./lib/completion-sound";
import { applyChatTextScale, useChatTextStore } from "./stores/chat-text-store";
import { getMonacoWorker } from "./lib/monaco-workers";
import "./index.css";
import "@xterm/xterm/css/xterm.css";
import "@monaco-editor-root/min/vs/editor/editor.main.css";

// Plugin web facets resolve Monaco workers through this host factory.
(globalThis as { [key: symbol]: unknown })[Symbol.for("acoder.monaco.get-worker")] = getMonacoWorker;

// Apply the persisted chat typography scale before first paint of the transcript.
applyChatTextScale(useChatTextStore.getState().scale);
useChatTextStore.subscribe((state) => applyChatTextScale(state.scale));

// Desktop webviews (Tauri/WKWebView) gate AudioContext playback on a user
// gesture. Prime audio on the first click/key anywhere in the app so
// completion chimes, haptics, and voice playback can fire subsequently.
const primeAudioOnce = () => {
	primeAudio();
};
document.addEventListener("pointerdown", primeAudioOnce, { capture: true, once: true });
document.addEventListener("keydown", primeAudioOnce, { capture: true, once: true });
// Also listen for the custom event fired by triggerHaptic/previewHaptic so a
// haptic can prime audio even if no pointer/key gesture has happened yet.
document.addEventListener("a-coder:prime-audio", primeAudioOnce, { once: true });

// Mark the HUD document before mount so the transparent-window rules apply on
// the very first paint (no opaque flash behind the floating card).
const hudWindow = isHudWindow();
if (hudWindow) {
	document.documentElement.classList.add("hud-window");
	// The HUD has no App to run the theme effect; paint the persisted skin and
	// light/dark choice synchronously so the first frame is already themed.
	const { skin, theme } = useSettingsStore.getState();
	applyNamedTheme(skin, theme);
}

const mount = ReactDOM.createRoot(document.getElementById("root") as HTMLElement);
// HUD mode mounts a chrome-free surface in its own window; everything else is
// the regular app.
if (hudWindow) {
	mount.render(
		<React.StrictMode>
			<ErrorBoundary label="hud">
				<HudShell />
			</ErrorBoundary>
		</React.StrictMode>,
	);
} else {
	mount.render(
		<React.StrictMode>
			<ErrorBoundary label="app">
				<HapticsProvider>
					<ExtensionProvider>
						<WebFacetsBridge />
						<App />
					</ExtensionProvider>
				</HapticsProvider>
			</ErrorBoundary>
		</React.StrictMode>,
	);
}
