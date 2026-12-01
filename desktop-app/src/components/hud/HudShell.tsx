import { useEffect, useRef } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { X, GripHorizontal } from "lucide-react";
import { rendererLog } from "../../lib/renderer-log";

/** Tauri's manual resize-direction strings (Window.startResizeDragging). */
type ResizeDirection = "East" | "North" | "NorthEast" | "NorthWest" | "South" | "SouthEast" | "SouthWest" | "West";
import * as rpc from "../../lib/rpc";
import { processAgentEvent, mergeUserEchoes } from "../../lib/agent-event-pipeline";
import { applyHistoryPage, HISTORY_PAGE_SIZE } from "../../lib/history";
import { MessageList } from "../MessageList";
import { Composer } from "../Composer";
import { useSessionStore, type QuestionUiRequest } from "../../stores/session-store";
import { loadCliSettings, useSettingsStore, type Theme } from "../../stores/settings-store";
import { applyNamedTheme, normalizeSkin } from "../../lib/themes";

/** Pull the authoritative engine state into the stores — a condensed copy of
 *  App's syncEngineState covering what the HUD renders (identity, model pill,
 *  streaming state, counts). Dedupe with App's version when the app window
 *  itself is refactored onto store-level sync. **Also flips the session
 *  status to connected** — App does that in its own connect path, but the HUD
 *  window never runs App, so without it the composer stays "not connected". */
async function hudSyncEngineState(): Promise<void> {
	try {
		// One round trip when the engine supports the activation snapshot.
		const snapshot = await Promise.race([
			rpc.getSessionSnapshot(),
			new Promise<null>((resolve) => setTimeout(() => resolve(null), 500)),
		]);
		const s = snapshot
			? snapshot.state
			: ((await rpc.sendCommand({ type: "get_state" })) as rpc.EngineSessionState);
		const store = useSessionStore.getState();
		store.setStatus("connected");
		if (s?.model) store.setModel(s.model as never);
		if (s?.thinkingLevel) store.setThinkingLevel(s.thinkingLevel);
		if (s?.permissionMode) store.setPermissionMode(s.permissionMode);
		store.setSessionName(s?.sessionName ?? null);
		store.setSessionFile(s?.sessionFile ?? null);
		store.setActivationId(s?.activationId ?? 0);
		if (s?.sessionId) store.setSessionId(s.sessionId);
		if (typeof s?.messageCount === "number") store.setMessageCount(s.messageCount);
		if (typeof s?.pendingMessageCount === "number") store.setPendingMessageCount(s.pendingMessageCount);
		try {
			const cmds = await rpc.getCommands();
			store.setAvailableCommands(cmds.commands ?? []);
		} catch {
			// slash catalog is best-effort in the HUD
		}
	} catch (e) {
		console.warn("[hud] state sync failed", e);
	}
}

/**
 * Paint the HUD with the user's skin + light/dark choice.
 *
 * The HUD is a second webview, so it rehydrates the persisted settings store on
 * its own but never runs App's theme effect. Apply here, then follow three
 * sources of change: the CLI settings file (authoritative, same file App
 * reads), localStorage writes from the main window (`storage` event), and the
 * OS appearance when the mode is `system`.
 */
function useHudTheme(): void {
	useEffect(() => {
		const apply = () => {
			const { skin, theme } = useSettingsStore.getState();
			applyNamedTheme(skin, theme);
		};
		apply();
		void loadCliSettings()
			.then(({ global }) => {
				const store = useSettingsStore.getState();
				const fileTheme = global.theme;
				if (fileTheme === "light" || fileTheme === "dark" || fileTheme === "system") {
					store.setTheme(fileTheme as Theme);
				}
				const fileSkin = (global as { skin?: unknown }).skin;
				if (typeof fileSkin === "string" && fileSkin) store.setSkin(normalizeSkin(fileSkin));
			})
			.catch(() => undefined)
			.finally(apply);

		const unsubscribe = useSettingsStore.subscribe(apply);
		const onStorage = (event: StorageEvent) => {
			if (event.key !== "a-coder-desktop-settings") return;
			void useSettingsStore.persist.rehydrate?.();
		};
		const media = window.matchMedia("(prefers-color-scheme: dark)");
		window.addEventListener("storage", onStorage);
		media.addEventListener("change", apply);
		return () => {
			unsubscribe();
			window.removeEventListener("storage", onStorage);
			media.removeEventListener("change", apply);
		};
	}, []);
}

/**
 * The chrome-free floating chat surface (HUD mode). Runs the same event
 * pipeline as the main window against the same stores, renders the real
 * message list + composer with a drag-region grip on top.
 */
export function HudShell() {
	const loadingHistoryRef = useRef(true);
	const sessionStartGenerationRef = useRef(0);
	const parkedQuestionsRef = useRef<Map<string, QuestionUiRequest>>(new Map());
	// User echoes deferred by the history latch during the boot fetch.
	const deferredUserEchoesRef = useRef<import("@earendil-works/pi-agent-core").AgentMessage[]>([]);
	const sessionName = useSessionStore((s) => s.sessionName);
	const connected = useSessionStore((s) => Boolean(s.sessionFile || s.sessionId));
	useHudTheme();

	useEffect(() => {
		let unlisten: (() => void) | null = null;
		let disposed = false;

		void (async () => {
			loadingHistoryRef.current = true;
			// Register BEFORE the state fetches: same boot-window race as the main
			// window — late registration drops the events of a first message.
			const u = await rpc.onRpcEvent((event) => {
				processAgentEvent(event, {
					loadingHistoryRef,
					sessionStartGenerationRef,
					parkedQuestionsRef: parkedQuestionsRef.current,
					deferredUserEchoesRef,
					syncEngineState: hudSyncEngineState,
				});
			});
			if (disposed) u();
			else unlisten = u;
			// The engine is already connected by the main window — this window only
			// paints state and listens; it never spawns a second engine.
			await hudSyncEngineState();
			let fetchedMessages: import("@earendil-works/pi-agent-core").AgentMessage[] | undefined;
			try {
				const msgsRes = await rpc.getMessages({ limit: HISTORY_PAGE_SIZE });
				if (msgsRes?.messages) {
					applyHistoryPage(msgsRes, "replace");
					fetchedMessages = msgsRes.messages;
				}
			} catch (e) {
				console.warn("[hud] history load failed", e);
			} finally {
				// Latch off, then drain deferred user echoes into the snapshot —
				// single setMessages, mirroring the main window's boot flow.
				loadingHistoryRef.current = false;
				const deferred = deferredUserEchoesRef.current;
				deferredUserEchoesRef.current = [];
				if (fetchedMessages || deferred.length > 0) {
					useSessionStore
						.getState()
						.setMessages(fetchedMessages ? mergeUserEchoes(fetchedMessages, deferred) : deferred);
				}
			}

			// Drag/close failures log to the shared renderer diagnostics sink —
			// startDragging in a transparent undecorated WKWebView is opaque to
			// reason about otherwise.
			const w = getCurrentWindow();
			if (import.meta.env.DEV) rendererLog(`[hud] mounted label=${w.label}`);
		})();

		return () => {
			disposed = true;
			unlisten?.();
		};
	}, []);

	const win = getCurrentWindow();

	const beginDrag = (e: React.PointerEvent) => {
		// Explicit API call — the injected data-tauri-drag-region listener is
		// flaky in a transparent, undecorated WKWebView window.
		e.preventDefault();
		rendererLog("[hud] drag begin");
		win.startDragging().catch((e) => rendererLog(`[hud] drag failed: ${e}`));
	};

	const beginResize = (e: React.PointerEvent, direction: ResizeDirection) => {
		e.preventDefault();
		e.stopPropagation();
		rendererLog("[hud] resize begin " + direction);
		win.startResizeDragging(direction).catch((e) => rendererLog(`[hud] resize failed: ${e}`));
	};

	const closeHud = () => {
		rendererLog("[hud] close click");
		getCurrentWindow()
			.close()
			.catch((e) => rendererLog(`[hud] close failed: ${e}`));
	};

	return (
		<div className="relative h-screen p-1.5">
			{/* Manual resize handles: a frameless macOS window exposes no native
			    edge hot-zones, so small hit areas drive startResizeDragging. */}
			{(
				[
					{ dir: "West", pos: "left-0 top-0 bottom-0 w-1 cursor-w-resize" },
					{ dir: "East", pos: "right-0 top-0 bottom-0 w-1 cursor-e-resize" },
					{ dir: "North", pos: "top-0 left-0 right-0 h-1 cursor-n-resize" },
					{ dir: "South", pos: "bottom-0 left-0 right-0 h-1 cursor-s-resize" },
					{ dir: "NorthWest", pos: "top-0 left-0 h-3 w-3 cursor-nw-resize" },
					{ dir: "NorthEast", pos: "top-0 right-0 h-3 w-3 cursor-ne-resize" },
					{ dir: "SouthWest", pos: "bottom-0 left-0 h-3 w-3 cursor-sw-resize" },
					{ dir: "SouthEast", pos: "bottom-0 right-0 h-3 w-3 cursor-se-resize" },
				] as const
			).map(({ dir, pos }) => (
				<div
					key={dir}
					onPointerDown={(e) => beginResize(e, dir)}
					className={`absolute z-30 ${pos}`}
				/>
			))}

			<div className="flex h-full flex-col overflow-hidden rounded-[13px] border border-pi-border bg-pi-bg shadow-[0_24px_60px_-12px_rgba(0,0,0,0.55)]">
				{/* Grip strip: drag region for the whole bar except the buttons. */}
				<header className="flex h-9 shrink-0 items-center gap-2 border-b border-pi-border px-3">
					<div
						data-tauri-drag-region
						onPointerDown={beginDrag}
						className="flex h-full min-w-0 flex-1 cursor-grab items-center gap-2"
					>
						<GripHorizontal className="h-3 w-3 shrink-0 text-pi-text-faint" data-tauri-drag-region />
						<span className="truncate text-2xs font-medium text-pi-text" data-tauri-drag-region>
							{sessionName || (connected ? "Session" : "Connecting…")}
						</span>
						<span className="shrink-0 font-mono text-[9px] uppercase tracking-[0.18em] text-pi-text-faint" data-tauri-drag-region>
							HUD
						</span>
					</div>
					<button
						type="button"
						onClick={closeHud}
						aria-label="Close HUD"
						className="rounded-md p-1 text-pi-text-muted transition-hover hover:bg-pi-text/10 hover:text-pi-text"
					>
						<X className="h-3.5 w-3.5" />
					</button>
				</header>

				<div className="flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden overscroll-contain px-2 pb-1 pt-1">
					<MessageList compact />
				</div>

				<div className="hud-composer shrink-0 border-t border-pi-border px-2 py-2">
					<Composer />
				</div>
			</div>
		</div>
	);
}