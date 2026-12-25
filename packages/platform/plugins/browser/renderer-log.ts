import { invoke } from "@tauri-apps/api/core";

/** Renderer diagnostics; mirrors the desktop debug log when available. */
export function rendererLog(line: string): void {
	try {
		void invoke("debug_log", { line: `${new Date().toISOString()} ${line}` }).catch(() => undefined);
	} catch {
		// Not running under Tauri (browser/dev) — ignore.
	}
}
