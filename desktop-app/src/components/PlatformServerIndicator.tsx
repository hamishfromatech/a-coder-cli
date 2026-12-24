import { useEffect, useState } from "react";
import { Server } from "lucide-react";
import { useSettingsStore } from "../stores/settings-store";
import { platformHealth } from "../lib/platform-server";
import { Tip } from "./ui/Tip";

/**
 * Status-bar indicator for the local A-Coder platform server.
 *
 * Only meaningful when platform chat is enabled (chat then goes through
 * `/api/sessions/:id/turn` instead of the engine RPC), so it renders nothing
 * otherwise. Flat by design: a dot plus one word, no modal, no popover.
 */

export type PlatformConnectionState = "checking" | "connected" | "disconnected";

/** Health is one cheap authenticated GET via the Rust proxy; poll it lazily. */
export const PLATFORM_SERVER_POLL_MS = 20_000;

const STATE_META: Record<
	PlatformConnectionState,
	{ readonly label: string; readonly dot: string; readonly text: string }
> = {
	checking: {
		label: "checking",
		dot: "bg-pi-warning motion-safe:animate-pulse",
		text: "text-pi-text-faint",
	},
	connected: { label: "connected", dot: "bg-pi-success", text: "text-pi-text-faint" },
	disconnected: { label: "disconnected", dot: "bg-pi-error", text: "text-pi-text-faint" },
};

/**
 * Open Settings on the Platform server page. SettingsPanel reads the nav id from
 * the hash on mount, so the hash has to be set before the open event fires.
 */
export function openPlatformServerSettings(): void {
	window.location.hash = "platform";
	window.dispatchEvent(new CustomEvent("a-coder:open-settings"));
}

/**
 * Poll the platform server health while `enabled`. Failures (unreachable
 * server, missing token, a Rust proxy error) read as disconnected rather than
 * throwing out of the render tree.
 */
export function usePlatformServerHealth(enabled: boolean): PlatformConnectionState {
	const [state, setState] = useState<PlatformConnectionState>("checking");

	useEffect(() => {
		if (!enabled) {
			setState("checking");
			return;
		}
		let cancelled = false;
		const check = async () => {
			let next: PlatformConnectionState = "disconnected";
			try {
				next = (await platformHealth()) === true ? "connected" : "disconnected";
			} catch {
				next = "disconnected";
			}
			if (!cancelled) setState(next);
		};
		void check();
		const timer = window.setInterval(() => void check(), PLATFORM_SERVER_POLL_MS);
		// Coming back to the window is the moment a stale "disconnected" is most
		// likely wrong (the server was started while we were away).
		const onFocus = () => void check();
		const onVisibilityChange = () => {
			if (document.visibilityState === "visible") void check();
		};
		window.addEventListener("focus", onFocus);
		document.addEventListener("visibilitychange", onVisibilityChange);
		return () => {
			cancelled = true;
			window.clearInterval(timer);
			window.removeEventListener("focus", onFocus);
			document.removeEventListener("visibilitychange", onVisibilityChange);
		};
	}, [enabled]);

	return state;
}

export function PlatformServerIndicator() {
	const platformChat = useSettingsStore((state) => state.platformChat);
	const state = usePlatformServerHealth(platformChat);

	if (!platformChat) return null;

	const meta = STATE_META[state];
	return (
		<Tip content={`Platform server: ${meta.label}. Click to open settings.`} placement="control">
			<button
				type="button"
				onClick={openPlatformServerSettings}
				aria-label={`Platform server ${meta.label}`}
				data-platform-state={state}
				className={`flex shrink-0 items-center gap-1 rounded-pi-sm px-1 py-0.5 font-mono text-4xs uppercase tracking-[0.12em] hover-paint hover:bg-pi-surface-raised hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none ${meta.text}`}
			>
				<Server className="h-2.5 w-2.5 shrink-0" aria-hidden />
				<span className={`h-1.5 w-1.5 shrink-0 rounded-full ${meta.dot}`} aria-hidden />
				<span>Platform</span>
			</button>
		</Tip>
	);
}
