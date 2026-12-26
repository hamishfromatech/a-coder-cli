/**
 * Per-model reasoning-effort presets — borrowed from the Hermes desktop
 * pattern: a model remembers the effort it was last used with and that
 * level is re-applied when the model is picked again.
 */

const STORAGE_KEY = "a-coder:model-effort-presets";
const MAX_PRESETS = 60;

export const EFFORT_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh"] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];

export function isEffortLevel(value: unknown): value is EffortLevel {
	return typeof value === "string" && (EFFORT_LEVELS as readonly string[]).includes(value);
}

function storageKey(provider: string, id: string): string {
	return `${provider}/${id}`;
}

function readAll(storage?: Pick<Storage, "getItem">): Record<string, string> {
	try {
		const raw = (storage ?? globalThis.localStorage).getItem(STORAGE_KEY);
		if (!raw) return {};
		const parsed = JSON.parse(raw) as unknown;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
		const out: Record<string, string> = {};
		for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
			if (isEffortLevel(value)) out[key] = value;
		}
		return out;
	} catch {
		return {};
	}
}

export function readModelEffort(
	provider: string,
	id: string,
	storage?: Pick<Storage, "getItem">,
): EffortLevel | undefined {
	const value = readAll(storage)[storageKey(provider, id)];
	return isEffortLevel(value) ? value : undefined;
}

export function rememberModelEffort(
	provider: string,
	id: string,
	level: EffortLevel,
	storage?: Pick<Storage, "setItem">,
): void {
	try {
		const all = readAll(storage as Pick<Storage, "getItem"> | undefined);
		delete all[storageKey(provider, id)];
		all[storageKey(provider, id)] = level;
		const keys = Object.keys(all);
		for (const stale of keys.slice(0, Math.max(0, keys.length - MAX_PRESETS))) {
			delete all[stale];
		}
		(storage ?? globalThis.localStorage).setItem(STORAGE_KEY, JSON.stringify(all));
	} catch {
		// storage unavailable — presets simply don't persist
	}
}
