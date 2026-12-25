// Sheets as history entries: the first sheet opens one stack entry (`?sheet=<id>`), further sheets
// in the same stack replace that entry's address and stack state. Closing the last sheet goes Back
// when the entry was pushed for it and replaces the address otherwise, so the browser Back button
// and a sheet's close control agree.

import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { ensureEntryState, newEntryId, notifyHistory, stateOf, subscribeHistory } from "./history-bus.ts";
import { currentAddress, formatAddress, parseAddress } from "./route.ts";

export const SHEET_STATE = "roamSheet";

export interface SheetStackEntry {
	readonly id: string;
	readonly owner: string;
	readonly ended?: true;
}

export interface Sheet {
	open(id: string, options?: { readonly ended?: boolean }): void;
	close(): void;
	isOpen(id: string): boolean;
}

interface SheetEntryState {
	readonly sheetStack?: readonly SheetStackEntry[];
	readonly sheetBase?: string;
}

const EXTERNAL_OWNER = "";

function validStack(value: unknown): SheetStackEntry[] {
	if (!Array.isArray(value)) return [];
	const result: SheetStackEntry[] = [];
	for (const item of value) {
		if (item !== null && typeof item === "object") {
			const id = (item as { id?: unknown }).id;
			const owner = (item as { owner?: unknown }).owner;
			if (typeof id === "string" && id.length > 0 && typeof owner === "string") {
				result.push({ id, owner, ...((item as { ended?: unknown }).ended === true ? { ended: true } : {}) });
			}
		}
	}
	return result;
}

/** The open sheets of the current history entry; the address's `?sheet=` is authoritative for the top. */
export function sheetStackOf(win: Window = window): readonly SheetStackEntry[] {
	const address = currentAddress(win);
	if (address.sheet.kind === "malformed") return [];
	const stateStack = validStack((stateOf(win) as SheetEntryState).sheetStack);
	if (address.sheet.kind === "none") return [];
	const id = address.sheet.id;
	if (stateStack.at(-1)?.id === id) return stateStack;
	// A deep link or foreign address names a sheet this entry did not open.
	return [{ id, owner: EXTERNAL_OWNER }];
}

function pushEntry(win: Window, address: string, state: Record<string, unknown>): void {
	win.history.pushState(state, "", `#${address}`);
	notifyHistory(win);
}

function replaceEntry(win: Window, address: string, state: Record<string, unknown>): void {
	win.history.replaceState(state, "", `#${address}`);
	notifyHistory(win);
}

function withoutSheetState(state: Record<string, unknown>): Record<string, unknown> {
	const { sheetStack, sheetBase, ...rest } = state as { sheetStack?: unknown; sheetBase?: unknown } & Record<
		string,
		unknown
	>;
	void sheetStack;
	void sheetBase;
	return rest;
}

function openSheet(win: Window, owner: string, id: string, options?: { readonly ended?: boolean }): void {
	if (id.length === 0) throw new RangeError("Sheet id must not be empty");
	const current = currentAddress(win);
	const stack = sheetStackOf(win);
	if (stack.at(-1)?.id === id) return;
	const entry: SheetStackEntry = { id, owner, ...(options?.ended === true ? { ended: true } : {}) };
	const nextStack = [...stack, entry];
	const address = formatAddress({ route: current.route, modal: current.modal, sheet: { kind: "sheet", id } });
	const state = ensureEntryState(win) as Record<string, unknown>;
	if (stack.length === 0) {
		pushEntry(win, address, {
			...state,
			...withoutSheetState(state),
			pageEntryId: newEntryId(),
			sheetBase: typeof state.pageEntryId === "string" ? state.pageEntryId : newEntryId(),
			sheetStack: nextStack,
			[SHEET_STATE]: true,
		});
	} else {
		replaceEntry(win, address, { ...state, sheetStack: nextStack, [SHEET_STATE]: true });
	}
}

function closeEntries(win: Window, cut: number): void {
	const stack = sheetStackOf(win);
	if (cut < 0 || cut >= stack.length) return;
	const remaining = stack.slice(0, cut);
	const current = currentAddress(win);
	const state = ensureEntryState(win) as Record<string, unknown>;
	const sheetState = state as SheetEntryState;
	if (remaining.length === 0) {
		if (typeof sheetState.sheetBase === "string") {
			win.history.back();
			return;
		}
		const address = formatAddress({ route: current.route, modal: current.modal, sheet: { kind: "none" } });
		replaceEntry(win, address, withoutSheetState(state));
		return;
	}
	const top = remaining.at(-1)!;
	const address = formatAddress({ route: current.route, modal: current.modal, sheet: { kind: "sheet", id: top.id } });
	replaceEntry(win, address, { ...state, sheetStack: remaining, [SHEET_STATE]: true });
}

/** Close the topmost sheet owned by `owner` and every sheet above it. */
function closeOwner(win: Window, owner: string): void {
	let lastOwned = -1;
	const stack = sheetStackOf(win);
	for (let index = 0; index < stack.length; index += 1) {
		if (stack[index]!.owner === owner) lastOwned = index;
	}
	if (lastOwned < 0) return;
	closeEntries(win, lastOwned);
}

let ownerCounter = 0;
function newOwnerId(): string {
	const crypto = globalThis.crypto as Crypto | undefined;
	if (crypto !== undefined && typeof crypto.randomUUID === "function") return `sheet-owner-${crypto.randomUUID()}`;
	ownerCounter += 1;
	return `sheet-owner-${Date.now().toString(36)}-${ownerCounter}`;
}

export class SheetCoordinator {
	readonly #win: Window;
	#unsubscribe: (() => void) | undefined;
	#onChange: (() => void) | undefined;

	constructor(win: Window = window) {
		this.#win = win;
	}

	/** Begin following navigation; sheets left by a navigated-away entry are simply gone with it. */
	start(onChange?: () => void): void {
		this.stop();
		this.#onChange = onChange;
		this.#unsubscribe = subscribeHistory(this.#win, () => {
			this.#onChange?.();
		});
		notifyHistory(this.#win);
	}

	stop(): void {
		this.#unsubscribe?.();
		this.#unsubscribe = undefined;
		this.#onChange = undefined;
	}

	sheets(): readonly SheetStackEntry[] {
		return sheetStackOf(this.#win);
	}

	get stack(): readonly SheetStackEntry[] {
		return sheetStackOf(this.#win);
	}

	isOpen(id: string): boolean {
		return sheetStackOf(this.#win).some((entry) => entry.id === id);
	}

	open(id: string, options?: { readonly ended?: boolean; readonly owner?: string }): void {
		openSheet(this.#win, options?.owner ?? "coordinator", id, options);
	}

	/** Close the topmost sheet (or the topmost sheet owned by `owner`), and every sheet above it. */
	close(owner?: string): void {
		const stack = sheetStackOf(this.#win);
		if (stack.length === 0) return;
		if (owner === undefined) closeEntries(this.#win, stack.length - 1);
		else closeOwner(this.#win, owner);
	}

	closeOwner(owner: string): void {
		closeOwner(this.#win, owner);
	}
}

const coordinators = new WeakMap<Window, SheetCoordinator>();

/** The sheet coordinator for a window (not started; call `start()` to follow navigation). */
export function sheetsOf(win: Window = window): SheetCoordinator {
	const known = coordinators.get(win);
	if (known !== undefined) return known;
	const coordinator = new SheetCoordinator(win);
	coordinators.set(win, coordinator);
	return coordinator;
}

let lastStackRef: { readonly win: Window; readonly key: string; readonly stack: readonly SheetStackEntry[] } | undefined;

function stackSnapshot(win: Window): readonly SheetStackEntry[] {
	const stack = sheetStackOf(win);
	const key = JSON.stringify(stack);
	if (lastStackRef !== undefined && lastStackRef.win === win && lastStackRef.key === key) return lastStackRef.stack;
	lastStackRef = { win, key, stack };
	return stack;
}

/** The current sheet stack, re-rendering when sheets open or close. */
export function useSheetStack(win: Window = window): readonly SheetStackEntry[] {
	return useSyncExternalStore(
		(listener) => subscribeHistory(win, listener),
		() => stackSnapshot(win),
		() => stackSnapshot(win),
	);
}

/**
 * The calling component's sheet controls. `isOpen(id)` is true while a sheet with that id is in the
 * stack; unmounting the caller closes its sheets (the first sheet's history entry is popped).
 */
export function useSheet(win: Window = window): Sheet {
	const stack = useSheetStack(win);
	const ownerRef = useRef<string | undefined>(undefined);
	if (ownerRef.current === undefined) ownerRef.current = newOwnerId();
	const owner = ownerRef.current;
	useEffect(
		() => () => {
			closeOwner(win, owner);
		},
		[win, owner],
	);
	return useMemo<Sheet>(
		() => ({
			open: (id, options) => openSheet(win, owner, id, options),
			close: () => closeOwner(win, owner),
			isOpen: (id) => stack.some((entry) => entry.id === id),
		}),
		[win, owner, stack],
	);
}

/** Parse a `?sheet=` query value from a link; `undefined` when absent or malformed. */
export function sheetIdOf(address: string): string | undefined {
	const sheet = parseAddress(address).sheet;
	return sheet.kind === "sheet" ? sheet.id : undefined;
}
