// The page host's address grammar (`/w/<workspace…>[/t/<thing>][/settings][/-/<piece>]`,
// `?app=` or `?view=`), deep links (`/at/w/...`), overlays as history entries (`?modal=` and
// `?sheet=`), and the history operations every page reads and writes.
//
// The desktop shell keeps its routes in the hash (`#/w/...`), so reloads and shareable links work
// without the Tauri webview serving arbitrary paths. A hash that is not a page address (the legacy
// `#settings` shell anchors) reads as the home page.

import { useSyncExternalStore } from "react";
import {
	addressStringOf,
	ensureEntryState,
	newEntryId,
	newScreenId,
	notifyHistory,
	stateOf,
	subscribeHistory,
	type HistoryEntryState,
} from "./history-bus.ts";

export const PIECE = "-";
const AT = "at";
const WORKSPACE = "w";
const THING = "t";
const SETTINGS = "settings";
export const RESERVED_SEGMENTS: ReadonlySet<string> = new Set([THING, SETTINGS, PIECE, AT, WORKSPACE]);

export interface WorkspaceTarget {
	readonly kind: "workspace";
	readonly path: readonly string[];
}

export interface ThingTarget {
	readonly kind: "thing";
	readonly path: readonly string[];
	readonly thing: string;
}

export type Target = WorkspaceTarget | ThingTarget;

export type Face =
	| { readonly kind: "none" }
	| { readonly kind: "settings" }
	| { readonly kind: "app"; readonly app: string }
	| { readonly kind: "view"; readonly view: string };

export const NO_FACE: Face = { kind: "none" };

export interface HomeRoute {
	readonly kind: "home";
	readonly app?: string;
	readonly view?: string;
	readonly piece: readonly string[];
}

export interface TargetRoute {
	readonly kind: "target";
	readonly target: Target;
	readonly face: Face;
	readonly piece: readonly string[];
}

export interface AtRoute {
	readonly kind: "at";
	readonly target: Target;
	readonly face: Face;
	readonly piece: readonly string[];
}

export interface UnknownRoute {
	readonly kind: "unknown";
	readonly raw: string;
}

export type Route = HomeRoute | TargetRoute | AtRoute | UnknownRoute;

export interface ModalRoute {
	readonly id: string;
	readonly inner: readonly string[];
	readonly piece: readonly string[];
}

export type ModalRouteAddress =
	| { readonly kind: "none" }
	| { readonly kind: "modal-route"; readonly route: ModalRoute }
	| { readonly kind: "malformed"; readonly raw: string };

export type SheetAddress =
	| { readonly kind: "none" }
	| { readonly kind: "sheet"; readonly id: string }
	| { readonly kind: "malformed"; readonly raw: string };

export interface Address {
	readonly raw: string;
	readonly route: Route;
	readonly modal: ModalRouteAddress;
	readonly sheet: SheetAddress;
}

export interface AddressParts {
	readonly route: Route;
	readonly modal?: ModalRouteAddress;
	readonly sheet?: SheetAddress;
}

const NONE_MODAL: ModalRouteAddress = { kind: "none" };
const NONE_SHEET: SheetAddress = { kind: "none" };

function decode(value: string): string | undefined {
	try {
		return decodeURIComponent(value);
	} catch {
		return undefined;
	}
}

function encodeSegment(value: string): string {
	// A segment that is exactly the piece separator keeps its percent-encoded form.
	return value === PIECE ? "%2D" : encodeURIComponent(value);
}

function validSegment(value: string): boolean {
	return value.length > 0 && value !== "." && value !== "..";
}

function validNamedSegment(value: string): boolean {
	return validSegment(value) && !RESERVED_SEGMENTS.has(value);
}

interface RawQuery {
	readonly app: string | undefined;
	readonly view: string | undefined;
	readonly modalRaw: string | undefined;
	readonly sheetRaw: string | undefined;
	readonly malformed: boolean;
}

function parseQuery(rawQuery: string | undefined): RawQuery {
	const result = { app: undefined, view: undefined, modalRaw: undefined, sheetRaw: undefined, malformed: false } as {
		app: string | undefined;
		view: string | undefined;
		modalRaw: string | undefined;
		sheetRaw: string | undefined;
		malformed: boolean;
	};
	if (rawQuery === undefined || rawQuery === "") return result;
	for (const pair of rawQuery.split("&")) {
		if (pair === "") continue;
		const at = pair.indexOf("=");
		const rawKey = at < 0 ? pair : pair.slice(0, at);
		const rawValue = at < 0 ? "" : pair.slice(at + 1);
		const key = decode(rawKey);
		if (key === undefined) {
			result.malformed = true;
			continue;
		}
		if (key === "app" || key === "view") {
			const value = decode(rawValue);
			if (value === undefined) result.malformed = true;
			else if (key === "app" ? result.app === undefined : result.view === undefined) {
				if (key === "app") result.app = value;
				else result.view = value;
			}
		} else if (key === "modal") {
			if (result.modalRaw === undefined) result.modalRaw = rawValue;
		} else if (key === "sheet") {
			if (result.sheetRaw === undefined) result.sheetRaw = rawValue;
		}
	}
	return result;
}

function parsePath(rawPath: string): readonly string[] | undefined {
	if (rawPath === "" || rawPath === "/") return [];
	if (!rawPath.startsWith("/")) return undefined;
	const parts = rawPath.slice(1).split("/");
	const segments: string[] = [];
	for (const raw of parts) {
		if (raw === "") return undefined;
		const value = decode(raw);
		if (value === undefined || !validSegment(value)) return undefined;
		segments.push(value);
	}
	return segments;
}

interface ParsedTarget {
	readonly path: readonly string[];
	readonly target: Target;
	readonly pathFace: "settings" | "none";
	readonly piece: readonly string[];
}

function parseTargetSegments(segments: readonly string[], start: number): ParsedTarget | undefined {
	const path: string[] = [];
	let at = start;
	while (at < segments.length) {
		const segment = segments[at]!;
		if (segment === THING || segment === SETTINGS || segment === PIECE) break;
		if (!validSegment(segment)) return undefined;
		path.push(segment);
		at += 1;
	}
	if (path.length === 0) return undefined;
	let thing: string | undefined;
	if (segments[at] === THING) {
		const value = segments[at + 1];
		if (value === undefined || !validNamedSegment(value)) return undefined;
		thing = value;
		at += 2;
	}
	let pathFace: "settings" | "none" = "none";
	if (segments[at] === SETTINGS) {
		pathFace = "settings";
		at += 1;
	}
	let piece: readonly string[] = [];
	if (segments[at] === PIECE) {
		const rest = segments.slice(at + 1);
		if (rest.length === 0) return undefined;
		piece = rest;
		at = segments.length;
	}
	if (at !== segments.length) return undefined;
	const target: Target = thing === undefined ? { kind: "workspace", path } : { kind: "thing", path, thing };
	return { path, target, pathFace, piece };
}

function faceOf(parsed: ParsedTarget, query: RawQuery): Face | undefined {
	if (query.app !== undefined && query.view !== undefined) return undefined;
	if ((query.app !== undefined || query.view !== undefined) && parsed.pathFace === SETTINGS) return undefined;
	if (query.app !== undefined) return { kind: "app", app: query.app };
	if (query.view !== undefined) return { kind: "view", view: query.view };
	return parsed.pathFace === SETTINGS ? { kind: "settings" } : NO_FACE;
}

function parseModalRaw(raw: string | undefined): ModalRouteAddress {
	if (raw === undefined || raw === "") return NONE_MODAL;
	const pieces = raw.split("/");
	const segments: string[] = [];
	for (const part of pieces) {
		if (part === "") return { kind: "malformed", raw };
		const value = decode(part);
		if (value === undefined || !validSegment(value)) return { kind: "malformed", raw };
		segments.push(value);
	}
	const separator = segments.indexOf(PIECE);
	const head = separator < 0 ? segments : segments.slice(0, separator);
	const piece = separator < 0 ? [] : segments.slice(separator + 1);
	if (head.length === 0 || (separator >= 0 && piece.length === 0)) return { kind: "malformed", raw };
	const [id, ...inner] = head;
	return { kind: "modal-route", route: { id: id!, inner, piece } };
}

function parseSheetRaw(raw: string | undefined): SheetAddress {
	if (raw === undefined || raw === "") return NONE_SHEET;
	const id = decode(raw);
	if (id === undefined || !validSegment(id)) return { kind: "malformed", raw };
	return { kind: "sheet", id };
}

export function parseAddress(raw: string): Address {
	let text = raw.trim();
	if (text.startsWith("#")) text = text.slice(1);
	if (text === "") text = "/";
	if (text.startsWith("?")) text = `/${text}`;
	const queryAt = text.indexOf("?");
	const pathText = queryAt < 0 ? text : text.slice(0, queryAt);
	const rawQuery = queryAt < 0 ? undefined : text.slice(queryAt + 1);
	const query = parseQuery(rawQuery);
	const modal = parseModalRaw(query.modalRaw);
	const sheet = parseSheetRaw(query.sheetRaw);
	const segments = query.malformed ? undefined : parsePath(pathText);
	const unknown = (): Address => ({
		raw,
		route: { kind: "unknown", raw: text },
		modal,
		sheet,
	});
	if (segments === undefined) return unknown();
	let route: Route | undefined;
	if (segments.length === 0) {
		if (query.app !== undefined && query.view !== undefined) return unknown();
		route = {
			kind: "home",
			...(query.app !== undefined ? { app: query.app } : {}),
			...(query.view !== undefined ? { view: query.view } : {}),
			piece: [],
		};
	} else if (segments[0] === PIECE) {
		if (segments.length < 2) return unknown();
		route = {
			kind: "home",
			...(query.app !== undefined ? { app: query.app } : {}),
			...(query.view !== undefined ? { view: query.view } : {}),
			piece: segments.slice(1),
		};
	} else if (segments[0] === AT) {
		if (segments[1] !== WORKSPACE) return unknown();
		const parsed = parseTargetSegments(segments, 2);
		const face = parsed && faceOf(parsed, query);
		if (parsed && face) route = { kind: "at", target: parsed.target, face, piece: parsed.piece };
	} else if (segments[0] === WORKSPACE) {
		const parsed = parseTargetSegments(segments, 1);
		const face = parsed && faceOf(parsed, query);
		if (parsed && face) route = { kind: "target", target: parsed.target, face, piece: parsed.piece };
	}
	if (route === undefined) return unknown();
	return { raw, route, modal, sheet };
}

export function formatModal(modal: ModalRoute): string {
	const segments = modalSegment(modal);
	const head = segments.map(encodeSegment).join("/");
	if (modal.piece.length === 0) return head;
	return `${head}/${PIECE}/${modal.piece.map(encodeSegment).join("/")}`;
}

function modalSegment(modal: ModalRoute): readonly string[] {
	if (!validSegment(modal.id) || modal.id === PIECE) throw new RangeError(`Invalid modal id: ${modal.id}`);
	for (const segment of modal.inner) {
		if (!validSegment(segment) || segment === PIECE) throw new RangeError(`Invalid modal segment: ${segment}`);
	}
	for (const segment of modal.piece) {
		if (!validSegment(segment)) throw new RangeError(`Invalid modal segment: ${segment}`);
	}
	return [modal.id, ...modal.inner];
}

function appendQuery(base: string, params: readonly [string, string][]): string {
	if (params.length === 0) return base;
	const query = params.map(([key, value]) => `${key}=${value}`).join("&");
	return base.includes("?") ? `${base}&${query}` : `${base}?${query}`;
}

export function formatRoute(route: Route): string {
	switch (route.kind) {
		case "unknown":
			return route.raw;
		case "home": {
			const parts = route.piece.length > 0 ? [PIECE, ...route.piece.map(encodeSegment)] : [];
			const path = parts.length === 0 ? "/" : `/${parts.join("/")}`;
			const params: [string, string][] = [];
			if (route.app !== undefined) params.push(["app", encodeURIComponent(route.app)]);
			if (route.view !== undefined) params.push(["view", encodeURIComponent(route.view)]);
			return appendQuery(path, params);
		}
		case "target":
		case "at": {
			const head = route.kind === "at" ? [AT, WORKSPACE] : [WORKSPACE];
			const target = route.target;
			for (const segment of target.path) {
				if (!validNamedSegment(segment)) throw new RangeError(`Invalid workspace segment: ${segment}`);
			}
			const segments = [...head, ...target.path.map(encodeSegment)];
			if (target.kind === "thing") {
				if (!validNamedSegment(target.thing)) throw new RangeError(`Invalid thing id: ${target.thing}`);
				segments.push(THING, encodeSegment(target.thing));
			}
			if (route.face.kind === "settings") segments.push(SETTINGS);
			if (route.piece.length > 0) segments.push(PIECE, ...route.piece.map(encodeSegment));
			const params: [string, string][] = [];
			if (route.face.kind === "app") params.push(["app", encodeURIComponent(route.face.app)]);
			if (route.face.kind === "view") params.push(["view", encodeURIComponent(route.face.view)]);
			return appendQuery(`/${segments.join("/")}`, params);
		}
	}
}

export function formatAddress(input: AddressParts): string {
	const route = input.route;
	if (route.kind === "unknown") return route.raw;
	const base = formatRoute(route);
	const modal = input.modal ?? NONE_MODAL;
	const sheet = input.sheet ?? NONE_SHEET;
	const params: [string, string][] = [];
	if (modal.kind === "modal-route") params.push(["modal", formatModal(modal.route)]);
	else if (modal.kind === "malformed") params.push(["modal", encodeURIComponent(modal.raw)]);
	if (sheet.kind === "sheet") params.push(["sheet", encodeURIComponent(sheet.id)]);
	else if (sheet.kind === "malformed") params.push(["sheet", encodeURIComponent(sheet.raw)]);
	return appendQuery(base, params);
}

export function routeOf(at: string | Address): Route {
	return typeof at === "string" ? parseAddress(at).route : at.route;
}

/** The canonical page-only address of `at` (modal and sheet query removed). */
export function pageOf(at: string | Address): string {
	return formatRoute(routeOf(at));
}

export function modalRouteOf(value: string | null | undefined): ModalRouteAddress {
	if (value === null || value === undefined || value === "") return NONE_MODAL;
	return parseModalRaw(value);
}

export function homePath(piece: readonly string[] = [], app?: string, view?: string): string {
	return formatRoute({
		kind: "home",
		piece,
		...(app !== undefined ? { app } : {}),
		...(view !== undefined ? { view } : {}),
	});
}

export function targetPath(target: Target, face: Face = NO_FACE, piece: readonly string[] = []): string {
	return formatRoute({ kind: "target", target, face, piece });
}

export function atPath(target: Target, face: Face = NO_FACE, piece: readonly string[] = []): string {
	return formatRoute({ kind: "at", target, face, piece });
}

export function modalRoutePath(
	page: string,
	modal: ModalRoute | ModalRouteAddress,
	piece?: readonly string[],
): string {
	const parsedPage = parseAddress(page);
	if ("kind" in modal) {
		const normalized =
			modal.kind === "modal-route" && piece !== undefined
				? ({ kind: "modal-route", route: { ...modal.route, piece } } as const)
				: modal;
		return formatAddress({ route: parsedPage.route, modal: normalized, sheet: parsedPage.sheet });
	}
	const route = piece === undefined ? modal : { ...modal, piece };
	return formatAddress({
		route: parsedPage.route,
		modal: { kind: "modal-route", route },
		sheet: parsedPage.sheet,
	});
}

/** A hash href for deep links and shareable page addresses. */
export function pageHref(path: string): string {
	const address = formatAddress(parseAddress(path));
	return `#${address}`;
}

/** An absolute shareable URL for a page address. */
export function pageUrl(path: string, base: string = window.location.href): string {
	return new URL(pageHref(path), base).toString();
}

function stripOverlayState(state: HistoryEntryState, keepModal: boolean, keepSheet: boolean): HistoryEntryState {
	const { modalBase, sheetBase, sheetStack, ...rest } = state;
	const next: Record<string, unknown> = { ...rest };
	if (keepModal && modalBase !== undefined) next.modalBase = modalBase;
	if (keepSheet) {
		if (sheetBase !== undefined) next.sheetBase = sheetBase;
		if (sheetStack !== undefined) next.sheetStack = sheetStack;
	}
	return next as HistoryEntryState;
}

function commitPush(win: Window, address: string, state: HistoryEntryState): void {
	win.history.pushState(state, "", `#${address}`);
	notifyHistory(win);
}

function commitReplace(win: Window, address: string, state: HistoryEntryState): void {
	win.history.replaceState(state, "", `#${address}`);
	notifyHistory(win);
}

export function currentAddress(win: Window = window): Address {
	return parseAddress(addressStringOf(win));
}

/** Push a new page address; overlays the path does not name are dropped (sheets and modal close). */
export function navigate(path: string): void {
	const win = window;
	const address = parseAddress(path);
	const state = stripOverlayState(stateOf(win), false, false);
	const entry: HistoryEntryState = {
		...state,
		pageScreenId: newScreenId(),
		pageEntryId: newEntryId(),
	};
	commitPush(win, formatAddress(address), entry);
}

/**
 * Replace the current address in place. A path naming no modal or sheet keeps the current overlays, so
 * canonicalising a route never closes an open sheet or modal.
 */
export function redirect(path: string): void {
	const win = window;
	const next = parseAddress(path);
	const current = parseAddress(addressStringOf(win));
	const modal = next.modal.kind === "none" ? current.modal : next.modal;
	const sheet = next.sheet.kind === "none" ? current.sheet : next.sheet;
	const address = formatAddress({ route: next.route, modal, sheet });
	const state = ensureEntryState(win);
	commitReplace(win, address, stripOverlayState(state, modal.kind !== "none", sheet.kind !== "none"));
}

/** Replace the whole address of the current history entry. */
export function replaceAddress(path: string): void {
	const win = window;
	const next = parseAddress(path);
	const address = formatAddress(next);
	const state = ensureEntryState(win);
	const sheetState = next.sheet.kind === "sheet" ? state : stripOverlayState(state, next.modal.kind !== "none", false);
	commitReplace(
		win,
		address,
		stripOverlayState(sheetState, next.modal.kind !== "none", next.sheet.kind === "sheet"),
	);
}

function normalizeModalInput(modal: string | ModalRoute | ModalRouteAddress | null): ModalRouteAddress {
	if (modal === null) return NONE_MODAL;
	if (typeof modal === "string") return parseModalRaw(modal);
	if ("kind" in modal) return modal;
	return { kind: "modal-route", route: modal };
}

/** Open a modal route as its own history entry; Back closes it. */
export function openModalRoute(modal: string | ModalRoute): void {
	const win = window;
	const normalized = normalizeModalInput(modal);
	if (normalized.kind === "none") return;
	const current = currentAddress(win);
	if (normalized.kind === "modal-route" && current.modal.kind === "modal-route") {
		if (formatModal(normalized.route) === formatModal(current.modal.route)) return;
	}
	const state = ensureEntryState(win);
	const entryId = typeof state.pageEntryId === "string" ? state.pageEntryId : newEntryId();
	const address = formatAddress({ route: current.route, modal: normalized, sheet: current.sheet });
	commitPush(win, address, {
		...state,
		pageEntryId: newEntryId(),
		modalBase: entryId,
	});
}

/** Move a modal route's inner address in place without adding a history entry. */
export function replaceModalRoute(modal: string | ModalRoute | null): void {
	const win = window;
	const normalized = normalizeModalInput(modal);
	const current = currentAddress(win);
	const address = formatAddress({ route: current.route, modal: normalized, sheet: current.sheet });
	const state = ensureEntryState(win);
	commitReplace(win, address, stripOverlayState(state, normalized.kind !== "none", current.sheet.kind === "sheet"));
}

/** Close the modal route: Back to the entry it opened from when this entry was pushed for it. */
export function closeModalRoute(): void {
	const win = window;
	const current = currentAddress(win);
	if (current.modal.kind === "none") return;
	const state = stateOf(win);
	if (typeof state.modalBase === "string") {
		win.history.back();
		return;
	}
	const address = formatAddress({ route: current.route, modal: NONE_MODAL, sheet: current.sheet });
	commitReplace(win, address, stripOverlayState(state, false, current.sheet.kind === "sheet"));
}

/** Make sure the current history entry has a screen and entry id (called at page start). */
export function startPageHistory(win: Window = window): HistoryEntryState {
	const state = ensureEntryState(win);
	notifyHistory(win);
	return state;
}

/** The current screen id; changes on navigation pushes, not on overlay changes or in-place redirects. */
export function useScreenId(): string {
	const win = window;
	return useSyncExternalStore(
		(listener) => subscribeHistory(win, listener),
		() => {
			const id = stateOf(win).pageScreenId;
			return typeof id === "string" ? id : "default";
		},
		() => "default",
	);
}

let lastRouteRaw: { readonly key: string; readonly route: Route } | undefined;
function routeSnapshot(): Route {
	const address = currentAddress(window);
	const route = address.route;
	const key = route.kind === "unknown" ? `unknown:${route.raw}` : formatRoute(route);
	if (lastRouteRaw !== undefined && lastRouteRaw.key === key) return lastRouteRaw.route;
	lastRouteRaw = { key, route };
	return route;
}

/** The page route of the current address; modal and sheet changes do not change its identity. */
export function useRoute(): Route {
	return useSyncExternalStore(
		(listener) => subscribeHistory(window, listener),
		routeSnapshot,
		routeSnapshot,
	);
}

let lastAddressRaw: { readonly raw: string; readonly address: Address } | undefined;
function addressSnapshot(): Address {
	const raw = addressStringOf(window);
	if (lastAddressRaw !== undefined && lastAddressRaw.raw === raw) return lastAddressRaw.address;
	const address = parseAddress(raw);
	lastAddressRaw = { raw, address };
	return address;
}

/** The whole current address (route, modal, sheet). */
export function useAddress(): Address {
	return useSyncExternalStore(
		(listener) => subscribeHistory(window, listener),
		addressSnapshot,
		addressSnapshot,
	);
}

let lastModalKey: { readonly key: string; readonly modal: ModalRouteAddress } | undefined;
function modalSnapshot(): ModalRouteAddress {
	const modal = currentAddress(window).modal;
	const key =
		modal.kind === "none"
			? "none"
			: modal.kind === "malformed"
				? `malformed:${modal.raw}`
				: `route:${formatModal(modal.route)}`;
	if (lastModalKey !== undefined && lastModalKey.key === key) return lastModalKey.modal;
	lastModalKey = { key, modal };
	return modal;
}

/** The current modal route; page route changes and sheet changes do not change its identity. */
export function useModalRouteAddress(): ModalRouteAddress {
	return useSyncExternalStore(
		(listener) => subscribeHistory(window, listener),
		modalSnapshot,
		modalSnapshot,
	);
}
