// Held views over Chord-style references: one reference per page per (contract, params), shared by
// every hook that asks for it and released after a linger when the last reader unmounts. A hold is
// loading while the reference is connecting or waiting on access, unavailable when access was
// denied or the reference ended, failed when it broke, and ready otherwise.
//
// The contract is a structural descriptor (`defineHeldContract`), so this layer does not import
// Chord's runtime; a Chord adapter supplies the same shape from `memberNames` / `ticksOf` and a
// reference whose state is subscribable (`state.subscribe`). Read members are tick-gated: asking
// for a member no granted tick gives makes the whole hold unavailable, while `plain` and `can`
// expose only what the reference actually grants.

import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
	type ReactNode,
} from "react";

export const HELD_LINGER_MS = 30_000;
export const LINGER_CAP = 256;

export type HeldMemberKind = "state" | "method" | "event";

export interface HeldMember {
	readonly name: string;
	readonly kind: HeldMemberKind;
}

export interface HeldTick {
	readonly name: string;
	readonly gives: readonly string[];
}

export interface HeldContractShape {
	readonly name?: string;
	readonly members: readonly HeldMember[];
	readonly ticks?: readonly HeldTick[];
}

export interface HeldContractBuilder {
	state(name: string): HeldContractBuilder;
	method(name: string): HeldContractBuilder;
	event(name: string): HeldContractBuilder;
	tick(name: string, gives: readonly string[] | string): HeldContractBuilder;
	readonly shape: HeldContractShape;
}

/** Build a structural contract descriptor (`state`/`method`/`event`/`tick` chain). */
export function defineHeldContract(name: string): HeldContractBuilder {
	const members: { name: string; kind: HeldMemberKind }[] = [];
	const ticks: { name: string; gives: readonly string[] }[] = [];
	const builder: HeldContractBuilder = {
		state(member) {
			members.push({ name: member, kind: "state" });
			return builder;
		},
		method(member) {
			members.push({ name: member, kind: "method" });
			return builder;
		},
		event(member) {
			members.push({ name: member, kind: "event" });
			return builder;
		},
		tick(tick, gives) {
			ticks.push({ name: tick, gives: typeof gives === "string" ? [gives] : gives });
			return builder;
		},
		get shape() {
			return {
				name,
				members: members.map((member) => ({ ...member })),
				ticks: ticks.length === 0 ? [] : ticks.map((tick) => ({ ...tick })),
			};
		},
	};
	return builder;
}

/** A subscribable read-only value; the adapter over a Chord state member's watchable. */
export interface HeldReadable<T> {
	readonly value: T;
	subscribe(listener: () => void): () => void;
}

export interface HeldRefCause {
	readonly kind?: string;
	readonly error?: string;
}

export interface HeldRefState {
	readonly kind: string;
	readonly cause?: HeldRefCause;
	readonly error?: string;
}

/** A reference as the hold sees it: state, optional grants, raw members, and release. */
export interface HeldReference {
	readonly state: HeldReadable<HeldRefState>;
	readonly granted?: ReadonlySet<string>;
	release(): void;
	retry?(): void;
	[member: string]: unknown;
}

export interface HeldValue<C extends HeldContractShape = HeldContractShape, R extends HeldReference = HeldReference> {
	readonly contract: C;
	readonly data: Readonly<Record<string, unknown>>;
	readonly can: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
	readonly plain: Readonly<Record<string, unknown>>;
	readonly granted: ReadonlySet<string>;
	readonly ref: R;
}

export type Held<C extends HeldContractShape = HeldContractShape, R extends HeldReference = HeldReference> =
	| { readonly kind: "loading" }
	| { readonly kind: "unavailable"; readonly why?: string }
	| { readonly kind: "failed"; readonly error: string }
	| { readonly kind: "ready"; readonly held: HeldValue<C, R> };

export type HeldState<C extends HeldContractShape = HeldContractShape, R extends HeldReference = HeldReference> = Held<
	C,
	R
>;

export const LOADING: HeldState = { kind: "loading" };
export const UNAVAILABLE: HeldState = { kind: "unavailable" };

const GIVEN_NAMES = new WeakMap<HeldContractShape, ReadonlySet<string>>();
const CONTRACT_IDS = new WeakMap<HeldContractShape, number>();
let contractCounter = 0;

function givenNamesOf(contract: HeldContractShape): ReadonlySet<string> {
	const cached = GIVEN_NAMES.get(contract);
	if (cached !== undefined) return cached;
	const names = new Set(contract.members.map((member) => member.name));
	const given = new Set<string>();
	for (const tick of contract.ticks ?? []) {
		for (const name of tick.gives) if (names.has(name)) given.add(name);
	}
	GIVEN_NAMES.set(contract, given);
	return given;
}

function contractKeyOf(contract: HeldContractShape): string {
	if (contract.name !== undefined) return contract.name;
	const known = CONTRACT_IDS.get(contract);
	if (known !== undefined) return `contract-${known}`;
	contractCounter += 1;
	CONTRACT_IDS.set(contract, contractCounter);
	return `contract-${contractCounter}`;
}

export function stableParamsKey(value: unknown): string {
	const seen = new WeakSet<object>();
	const walk = (item: unknown): unknown => {
		if (item === null || typeof item !== "object") {
			if (typeof item === "bigint") return { bigint: item.toString() };
			if (typeof item === "undefined") return { undefined: true };
			if (typeof item === "function") return { function: item.name };
			return item;
		}
		if (seen.has(item)) return { cycle: true };
		seen.add(item);
		if (Array.isArray(item)) return item.map(walk);
		const record = item as Record<string, unknown>;
		const out: Record<string, unknown> = {};
		for (const key of Object.keys(record).sort()) out[key] = walk(record[key]);
		return out;
	};
	return JSON.stringify(walk(value));
}

function keyOf(contract: HeldContractShape, params: unknown): string {
	return `${contractKeyOf(contract)}|${stableParamsKey(params)}`;
}

/** The set of granted names: the reference's grants closed over the contract's ticks. */
export function grantClosure(contract: HeldContractShape, granted: ReadonlySet<string> | undefined): ReadonlySet<string> {
	const closure = new Set<string>(granted ?? []);
	let changed = true;
	while (changed) {
		changed = false;
		for (const tick of contract.ticks ?? []) {
			const active =
				closure.has(tick.name) || (tick.gives.length > 0 && tick.gives.every((name) => closure.has(name)));
			if (!active) continue;
			if (!closure.has(tick.name)) {
				closure.add(tick.name);
				changed = true;
			}
			for (const name of tick.gives) {
				if (!closure.has(name)) {
					closure.add(name);
					changed = true;
				}
			}
		}
	}
	return closure;
}

function isWatchableLike(value: unknown): value is { value: unknown; subscribe: (listener: () => void) => () => void } {
	return (
		value !== null &&
		typeof value === "object" &&
		"value" in value &&
		typeof (value as { subscribe?: unknown }).subscribe === "function"
	);
}

function rawMember(ref: HeldReference, name: string): unknown {
	try {
		return ref[name];
	} catch {
			return undefined;
	}
}

function unwrapMember(value: unknown): unknown {
	return isWatchableLike(value) ? value.value : value;
}

function subscribeReadable(value: unknown, listener: () => void): () => void {
	if (value !== null && typeof value === "object") {
		const subscribe = (value as { subscribe?: unknown }).subscribe;
		if (typeof subscribe === "function") {
			const unsubscribe = (subscribe as (callback: () => void) => unknown).call(value, listener);
			if (typeof unsubscribe === "function") return unsubscribe as () => void;
		}
	}
	return () => undefined;
}

function mapRefState(
	state: HeldRefState | undefined,
): { readonly kind: "loading" } | { readonly kind: "unavailable"; readonly why?: string } | { readonly kind: "failed"; readonly error: string } | { readonly kind: "live" } {
	if (state === undefined) return { kind: "loading" };
	const cause = state.cause;
	switch (state.kind) {
		case "loading":
			return { kind: "loading" };
		case "live":
			return { kind: "live" };
		case "transient":
		case "waiting":
			return { kind: "loading" };
		case "ended":
			return { kind: "unavailable", why: state.error ?? "The resource is no longer available" };
		case "denied":
			return { kind: "unavailable", why: cause?.error ?? state.error ?? "Access was denied" };
		case "broken":
			return { kind: "failed", error: cause?.error ?? state.error ?? "The reference broke" };
		case "failed":
			if (cause?.kind === "denied") return { kind: "unavailable", why: cause.error ?? "Access was denied" };
			if (cause?.kind === "transient" || cause?.kind === "waiting") return { kind: "loading" };
			return { kind: "failed", error: cause?.error ?? state.error ?? "The reference failed" };
		default:
			if (cause?.kind === "denied") return { kind: "unavailable", why: cause.error ?? "Access was denied" };
			if (cause?.kind === "transient" || cause?.kind === "waiting") return { kind: "loading" };
			return { kind: "failed", error: cause?.error ?? state.error ?? `The reference is ${state.kind}` };
	}
}

/** Build the held view of a reference against a contract and the members the caller reads. */
export function holdReference<C extends HeldContractShape, R extends HeldReference>(
	contract: C,
	ref: R,
	read?: readonly string[],
): Held<C, R> {
	const mapped = mapRefState(ref.state?.value);
	if (mapped.kind !== "live") return mapped;

	const granted = grantClosure(contract, ref.granted);
	const given = givenNamesOf(contract);
	const memberByName = new Map(contract.members.map((member) => [member.name, member]));
	const closureGives = new Set<string>();
	for (const tick of contract.ticks ?? []) {
		const active = granted.has(tick.name) || (tick.gives.length > 0 && tick.gives.every((name) => granted.has(name)));
		if (active) for (const name of tick.gives) if (memberByName.has(name)) closureGives.add(name);
	}

	if (read !== undefined) {
		for (const name of read) {
			const member = memberByName.get(name);
			if (member === undefined) return { kind: "unavailable", why: `Unknown member "${name}"` };
			if (given.has(name) && !closureGives.has(name) && !granted.has(name)) {
				return { kind: "unavailable", why: `The "${name}" member was not granted` };
			}
		}
	}

	const plain: Record<string, unknown> = {};
	for (const member of contract.members) {
		if (!given.has(member.name)) plain[member.name] = rawMember(ref, member.name);
	}

	const can: Record<string, Record<string, unknown>> = Object.create(null) as Record<string, Record<string, unknown>>;
	for (const tick of contract.ticks ?? []) {
		const active = granted.has(tick.name) || (tick.gives.length > 0 && tick.gives.every((name) => granted.has(name)));
		if (!active) continue;
		const view = Object.create(null) as Record<string, unknown>;
		for (const name of tick.gives) {
			if (memberByName.has(name)) view[name] = rawMember(ref, name);
		}
		can[tick.name] = view;
	}

	const data: Record<string, unknown> = {};
	const wanted = read === undefined ? contract.members.map((member) => member.name) : read;
	for (const name of wanted) {
		const member = memberByName.get(name);
		if (member === undefined || member.kind !== "state") continue;
		if (given.has(name) && !closureGives.has(name) && !granted.has(name)) continue;
		data[name] = unwrapMember(rawMember(ref, name));
	}

	return {
		kind: "ready",
		held: {
			contract,
			data,
			can,
			plain,
			granted,
			ref,
		},
	};
}

interface HeldSlot {
	readonly key: string;
	readonly contract: HeldContractShape;
	readonly params: unknown;
	ref: HeldReference | undefined;
	readonly error?: string;
	readers: number;
	version: number;
	releaseAt: number | undefined;
	timer: ReturnType<typeof setTimeout> | undefined;
	readonly listeners: Set<() => void>;
	readonly cleanups: (() => void)[];
}

export interface HeldStoreOptions {
	readonly obtain: (contract: HeldContractShape, params: unknown) => HeldReference;
	readonly lingerMs?: number;
	readonly cap?: number;
	readonly now?: () => number;
}

/** Shared references per page, keyed by contract and params, with a linger after the last reader. */
export class HeldStore {
	readonly #obtain: HeldStoreOptions["obtain"];
	readonly #lingerMs: number;
	readonly #cap: number;
	readonly #now: () => number;
	readonly #slots = new Map<string, HeldSlot>();

	constructor(options: HeldStoreOptions) {
		this.#obtain = options.obtain;
		this.#lingerMs = options.lingerMs ?? HELD_LINGER_MS;
		this.#cap = options.cap ?? LINGER_CAP;
		this.#now = options.now ?? (() => Date.now());
	}

	get size(): number {
		return this.#slots.size;
	}

	acquire(contract: HeldContractShape, params: unknown): HeldSlot {
		const key = keyOf(contract, params);
		const existing = this.#slots.get(key);
		if (existing !== undefined) {
			existing.readers += 1;
			if (existing.timer !== undefined) {
				clearTimeout(existing.timer);
				existing.timer = undefined;
			}
			existing.releaseAt = undefined;
			return existing;
		}
		let ref: HeldReference | undefined;
		let error: string | undefined;
		try {
			ref = this.#obtain(contract, params);
		} catch (caught) {
			error = caught instanceof Error ? caught.message : String(caught);
		}
		const slot: HeldSlot = {
			key,
			contract,
			params,
			ref,
			...(error !== undefined ? { error } : {}),
			readers: 1,
			version: 0,
			releaseAt: undefined,
			timer: undefined,
			listeners: new Set(),
			cleanups: [],
		};
		this.#slots.set(key, slot);
		if (ref !== undefined) this.#attach(slot, ref);
		this.#enforceCap();
		return slot;
	}

	#attach(slot: HeldSlot, ref: HeldReference): void {
		const notify = (): void => {
			slot.version += 1;
			for (const listener of [...slot.listeners]) listener();
		};
		if (ref.state !== undefined && typeof ref.state.subscribe === "function") {
			slot.cleanups.push(ref.state.subscribe(notify));
		}
		for (const member of slot.contract.members) {
			if (member.kind !== "state") continue;
			const value = rawMember(ref, member.name);
			if (value === null || typeof value !== "object") continue;
			const subscribe = (value as { subscribe?: unknown }).subscribe;
			if (typeof subscribe !== "function") continue;
			const cleanup = subscribeReadable(value, notify);
			if (cleanup !== undefined) slot.cleanups.push(cleanup);
		}
	}

	release(slot: HeldSlot): void {
		if (slot.readers === 0) return;
		slot.readers -= 1;
		if (slot.readers > 0) return;
		if (this.#lingerMs <= 0) {
			this.#evict(slot);
			return;
		}
		slot.releaseAt = this.#now() + this.#lingerMs;
		slot.timer = setTimeout(() => {
			slot.timer = undefined;
			if (slot.readers === 0) this.#evict(slot);
		}, this.#lingerMs);
		const timer = slot.timer as { unref?: () => void };
		timer.unref?.();
		this.#enforceCap();
	}

	#evict(slot: HeldSlot): void {
		if (slot.timer !== undefined) clearTimeout(slot.timer);
		slot.timer = undefined;
		for (const cleanup of slot.cleanups) {
			try {
				cleanup();
			} catch {
				// A cleanup after release must not stop the rest.
			}
		}
		slot.cleanups.length = 0;
		const ref = slot.ref;
		slot.ref = undefined;
		try {
			ref?.release();
		} catch {
			// Release is best-effort during eviction.
		}
		if (this.#slots.get(slot.key) === slot) this.#slots.delete(slot.key);
	}

	#enforceCap(): void {
		while (this.#slots.size > this.#cap) {
			let oldest: HeldSlot | undefined;
			for (const slot of this.#slots.values()) {
				if (slot.readers > 0 || slot.releaseAt === undefined) continue;
				if (oldest === undefined || slot.releaseAt < (oldest.releaseAt ?? Number.POSITIVE_INFINITY)) oldest = slot;
			}
			if (oldest === undefined) return;
			this.#evict(oldest);
		}
	}

	/** The slot for a key without acquiring (tests, diagnostics). */
	peek(contract: HeldContractShape, params: unknown): HeldedPeek | undefined {
		const slot = this.#slots.get(keyOf(contract, params));
		if (slot === undefined) return undefined;
		return { readers: slot.readers, hasRef: slot.ref !== undefined, lingering: slot.releaseAt !== undefined };
	}

	subscribe(slot: HeldSlot, listener: () => void): () => void {
		slot.listeners.add(listener);
		return () => {
			slot.listeners.delete(listener);
		};
	}

	/** Release every slot immediately (page teardown). */
	dispose(): void {
		for (const slot of [...this.#slots.values()]) this.#evict(slot);
	}
}

export interface HeldedPeek {
	readonly readers: number;
	readonly hasRef: boolean;
	readonly lingering: boolean;
}

interface HeldProviderValue {
	readonly store: HeldStore;
}

const HeldContext = createContext<HeldProviderValue | undefined>(undefined);

export interface HeldProviderProps {
	readonly obtain: HeldStoreOptions["obtain"];
	readonly lingerMs?: number;
	readonly cap?: number;
	readonly children: ReactNode;
}

export function HeldProvider(props: HeldProviderProps): ReactNode {
	const storeRef = useRef<HeldStore | undefined>(undefined);
	if (storeRef.current === undefined) {
		storeRef.current = new HeldStore({
			obtain: props.obtain,
			...(props.lingerMs !== undefined ? { lingerMs: props.lingerMs } : {}),
			...(props.cap !== undefined ? { cap: props.cap } : {}),
		});
	}
	useEffect(
		() => () => {
			storeRef.current?.dispose();
		},
		[],
	);
	const value = useMemo<HeldProviderValue>(() => ({ store: storeRef.current! }), []);
	return <HeldContext.Provider value={value}>{props.children}</HeldContext.Provider>;
}

export function useHeldStore(): HeldStore {
	const context = useContext(HeldContext);
	if (context === undefined) throw new Error("useHeld must be used inside a HeldProvider");
	return context.store;
}

const noopSubscribe = (): (() => void) => () => undefined;

/**
 * Hold the reference for (contract, params) and read `read` (a list of member names, or every state
 * member when omitted). Returns loading while params are undefined or the reference is connecting.
 */
export function useHeld<C extends HeldContractShape = HeldContractShape, R extends HeldReference = HeldReference>(
	contract: C,
	params: unknown,
	read?: readonly string[],
): Held<C, R> {
	const store = useHeldStore();
	const paramsKey = params === undefined ? undefined : stableParamsKey(params);
	const readKey = read === undefined ? "*" : JSON.stringify(read);
	const [slot, setSlot] = useState<HeldSlot | undefined>(undefined);

	useEffect(() => {
		if (paramsKey === undefined) {
			setSlot(undefined);
			return;
		}
		const next = store.acquire(contract, params);
		setSlot(next);
		return () => {
			store.release(next);
		};
		// paramsKey captures params deeply; contract identity is stable for a page's contract constant.
	}, [store, contract, paramsKey]);

	const subscribe = useCallback(
		(listener: () => void) => (slot === undefined ? noopSubscribe() : store.subscribe(slot, listener)),
		[store, slot],
	);
	const version = useSyncExternalStore(
		subscribe,
		() => (slot === undefined ? 0 : slot.version),
		() => 0,
	);

	return useMemo(() => {
		if (paramsKey === undefined || slot === undefined) return LOADING as Held<C, R>;
		if (slot.error !== undefined) return { kind: "failed", error: slot.error } as Held<C, R>;
		if (slot.ref === undefined) return UNAVAILABLE as Held<C, R>;
		return holdReference(contract, slot.ref as R, read);
		// readKey captures the read list contents.
	}, [contract, slot, version, readKey, paramsKey]);
}
