import { create } from "zustand";

/**
 * Whether the desktop can reach the local platform server through the Rust
 * proxy. "unknown" until the first request settles; platform chat runs
 * optimistically while unknown and falls back to the legacy engine pipeline
 * once the server is known to be unreachable.
 */
export type PlatformConnectionStatus = "unknown" | "connected" | "disconnected";

interface PlatformConnectionStore {
	status: PlatformConnectionStatus;
	setStatus: (status: PlatformConnectionStatus) => void;
}

export const usePlatformConnectionStore = create<PlatformConnectionStore>((set) => ({
	status: "unknown",
	setStatus: (status) => set({ status }),
}));

/** Record the outcome of a platform request; only changes the store when the status moves. */
export function reportPlatformConnection(reachable: boolean): void {
	const next: PlatformConnectionStatus = reachable ? "connected" : "disconnected";
	if (usePlatformConnectionStore.getState().status !== next) usePlatformConnectionStore.getState().setStatus(next);
}
