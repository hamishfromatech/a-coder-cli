// The page host's connection to one window's history: one subscription for every page hook,
// address extraction from the location hash (`#/w/...`; other hashes are legacy shell state
// and read as the home page), and the history-state fields the page host owns.

export interface HistoryEntryState {
	readonly pageScreenId?: string;
	readonly pageEntryId?: string;
	readonly modalBase?: string;
	readonly sheetBase?: string;
	readonly sheetStack?: readonly { readonly id: string; readonly owner: string }[];
	readonly [key: string]: unknown;
}

export interface HistoryBus {
	readonly listeners: Set<() => void>;
	readonly emit: () => void;
	readonly subscribe: (listener: () => void) => () => void;
}

const buses = new WeakMap<Window, HistoryBus>();

/** The raw page-host address in the window's hash; non page-host hashes are the home page. */
export function addressStringOf(win: Window): string {
	const hash = win.location.hash;
	if (hash.startsWith("#/")) return hash.slice(1);
	return "/";
}

/** The window's history state as a plain record (a foreign state is not modified). */
export function stateOf(win: Window): HistoryEntryState {
	const state = win.history.state;
	if (state !== null && typeof state === "object") return state as HistoryEntryState;
	return {};
}

/** The bus of a window; installs the popstate/hashchange listeners once per window. */
export function historyBusOf(win: Window): HistoryBus {
	const known = buses.get(win);
	if (known !== undefined) return known;
	const listeners = new Set<() => void>();
	const emit = (): void => {
		for (const listener of [...listeners]) listener();
	};
	const subscribe = (listener: () => void): (() => void) => {
		listeners.add(listener);
		return () => {
			listeners.delete(listener);
		};
	};
	const bus: HistoryBus = { listeners, emit, subscribe };
	buses.set(win, bus);
	win.addEventListener("popstate", emit);
	win.addEventListener("hashchange", emit);
	return bus;
}

/** Subscribe to the page-host address and history state of a window. */
export function subscribeHistory(win: Window, listener: () => void): () => void {
	return historyBusOf(win).subscribe(listener);
}

/** Tell every page hook that the window's address or history state changed. */
export function notifyHistory(win: Window): void {
	historyBusOf(win).emit();
}

let screenCounter = 0;

/** A fresh screen id; `crypto.randomUUID` when the webview has it. */
export function newScreenId(): string {
	const crypto = globalThis.crypto as Crypto | undefined;
	if (crypto !== undefined && typeof crypto.randomUUID === "function") return crypto.randomUUID();
	screenCounter += 1;
	return `screen-${Date.now().toString(36)}-${screenCounter}`;
}

let entryCounter = 0;

/** A fresh history entry id, distinct from every previous entry in this document. */
export function newEntryId(): string {
	const crypto = globalThis.crypto as Crypto | undefined;
	if (crypto !== undefined && typeof crypto.randomUUID === "function") return `entry-${crypto.randomUUID()}`;
	entryCounter += 1;
	return `entry-${Date.now().toString(36)}-${entryCounter}`;
}

/** Ensure the current history entry has a screen and entry id; returns the state with both. */
export function ensureEntryState(win: Window): HistoryEntryState {
	const state = stateOf(win);
	if (typeof state.pageScreenId === "string" && typeof state.pageEntryId === "string") return state;
	const next: HistoryEntryState = {
		...state,
		pageScreenId: state.pageScreenId ?? newScreenId(),
		pageEntryId: state.pageEntryId ?? newEntryId(),
	};
	win.history.replaceState(next, "", win.location.href);
	return next;
}
