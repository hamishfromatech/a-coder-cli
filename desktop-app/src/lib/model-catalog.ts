import * as rpc from "./rpc";

/**
 * Shared in-flight/throttled refresh for the engine's dynamic model catalogs.
 *
 * Settings renders several model pickers at once; without sharing one refresh
 * every widget fires its own `refresh_models` RPC and races the same provider
 * fetch. Partial provider failures are ignored here because the engine keeps
 * last-known models and callers re-read `get_available_models` afterwards.
 */
let inFlight: Promise<void> | null = null;
let lastRefreshAt = 0;
const THROTTLE_MS = 5_000;

export function refreshModelCatalog(force = false): Promise<void> {
	const now = Date.now();
	if (!force && now - lastRefreshAt < THROTTLE_MS) {
		return inFlight ?? Promise.resolve();
	}
	if (inFlight) return inFlight;
	inFlight = (async () => {
		try {
			await rpc.refreshModels();
		} catch {
			// Best effort: one unavailable provider must not hide the refreshed ones.
		} finally {
			lastRefreshAt = Date.now();
			inFlight = null;
		}
	})();
	return inFlight;
}
