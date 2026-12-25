import { act, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	defineHeldContract,
	grantClosure,
	HeldProvider,
	HeldStore,
	holdReference,
	LOADING,
	useHeld,
	useHeldStore,
	type HeldReadable,
	type HeldRefState,
	type HeldReference,
} from "./held";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface TestReadable<T> extends HeldReadable<T> {
	set(next: T): void;
}

function readable<T>(initial: T): TestReadable<T> {
	let value = initial;
	const listeners = new Set<() => void>();
	return {
		get value() {
			return value;
		},
		set(next: T) {
			value = next;
			for (const listener of [...listeners]) listener();
		},
		subscribe(listener: () => void) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
	};
}

function watchable<T>(initial: T): TestReadable<T> {
	return readable(initial);
}

function makeRef(options: { granted?: ReadonlySet<string>; members?: Record<string, unknown>; state?: HeldRefState } = {}): {
	ref: HeldReference;
	refState: TestReadable<HeldRefState>;
	release: ReturnType<typeof vi.fn>;
} {
	const refState = readable<HeldRefState>(options.state ?? { kind: "live" });
	const release = vi.fn();
	const ref = {
		state: refState,
		...(options.granted !== undefined ? { granted: options.granted } : {}),
		release,
		...(options.members ?? {}),
	} as HeldReference;
	return { ref, refState, release };
}

const contract = defineHeldContract("session")
	.state("title")
	.state("count")
	.method("rename")
	.state("secret")
	.tick("admin", "secret")
	.shape;

const nestedContract = defineHeldContract("nested")
	.state("a")
	.tick("outer", "inner")
	.tick("inner", "a")
	.shape;

afterEach(() => {
	vi.useRealTimers();
});

describe("holdReference", () => {
	it("unwraps read state members into data and leaves plain and gated members raw", () => {
		const title = watchable("Hello");
		const secret = watchable(42);
		const rename = vi.fn();
		const { ref } = makeRef({ members: { title, count: 3, secret, rename } });

		const held = holdReference(contract, ref, ["title", "count", "rename"]);
		expect(held.kind).toBe("ready");
		if (held.kind !== "ready") return;
		expect(held.held.data).toEqual({ title: "Hello", count: 3 });
		expect(held.held.plain.title).toBe(title);
		expect(held.held.plain.count).toBe(3);
		expect(held.held.plain.rename).toBe(rename);
		expect("secret" in held.held.plain).toBe(false);
		expect(Object.keys(held.held.can)).toEqual([]);
		expect(held.held.granted.size).toBe(0);
		expect(held.held.ref).toBe(ref);
	});

	it("makes gated members readable only when a tick grants them", () => {
		const secret = watchable(42);
		const { ref } = makeRef({ granted: new Set(["admin"]), members: { title: watchable("Hi"), count: 1, secret } });
		const held = holdReference(contract, ref, ["secret"]);
		expect(held.kind).toBe("ready");
		if (held.kind !== "ready") return;
		expect(held.held.data).toEqual({ secret: 42 });
		expect(held.held.can.admin?.secret).toBe(secret);
		expect(held.held.granted.has("admin")).toBe(true);
		expect(held.held.granted.has("secret")).toBe(true);
	});

	it("closes grants over ticks that give ticks and accepts a given member as activating its tick", () => {
		const closure = grantClosure(nestedContract, new Set(["outer"]));
		expect([...closure].sort()).toEqual(["a", "inner", "outer"]);
		expect([...grantClosure(nestedContract, new Set(["a"]))].sort()).toEqual(["a", "inner", "outer"]);
		const { ref } = makeRef({ granted: new Set(["a"]), members: { a: watchable("value") } });
		const held = holdReference(nestedContract, ref, ["a"]);
		expect(held.kind).toBe("ready");
		if (held.kind !== "ready") return;
		expect(held.held.data).toEqual({ a: "value" });
		expect(Object.keys(held.held.can).sort()).toEqual(["inner", "outer"]);
	});

	it("is unavailable when a read member was not granted or is unknown", () => {
		const { ref } = makeRef({ members: { title: watchable("Hi"), count: 1, secret: watchable(1) } });
		const denied = holdReference(contract, ref, ["title", "secret"]);
		expect(denied).toEqual({ kind: "unavailable", why: 'The "secret" member was not granted' });
		expect(holdReference(contract, ref, ["missing"])).toEqual({
			kind: "unavailable",
			why: 'Unknown member "missing"',
		});
	});

	it("maps reference states to loading, unavailable and failed", () => {
		const { ref, refState } = makeRef({ state: { kind: "loading" } });
		expect(holdReference(contract, ref, [])).toEqual(LOADING);
		refState.set({ kind: "transient" });
		expect(holdReference(contract, ref, [])).toEqual({ kind: "loading" });
		refState.set({ kind: "waiting" });
		expect(holdReference(contract, ref, [])).toEqual({ kind: "loading" });
		refState.set({ kind: "failed", cause: { kind: "transient", error: "retry" } });
		expect(holdReference(contract, ref, [])).toEqual({ kind: "loading" });
		refState.set({ kind: "failed", cause: { kind: "denied", error: "no access" } });
		expect(holdReference(contract, ref, [])).toEqual({ kind: "unavailable", why: "no access" });
		refState.set({ kind: "failed", cause: { kind: "broken", error: "boom" } });
		expect(holdReference(contract, ref, [])).toEqual({ kind: "failed", error: "boom" });
		refState.set({ kind: "ended" });
		expect(holdReference(contract, ref, [])).toMatchObject({ kind: "unavailable" });
		refState.set({ kind: "live" });
		expect(holdReference(contract, ref, []).kind).toBe("ready");
	});
});

describe("HeldStore", () => {
	it("shares a reference between readers and releases it after the linger", () => {
		vi.useFakeTimers();
		const refs: ReturnType<typeof makeRef>[] = [];
		const obtain = vi.fn(() => {
			const next = makeRef({ members: { title: watchable("Hi"), count: 1 } });
			refs.push(next);
			return next.ref;
		});
		const store = new HeldStore({ obtain, lingerMs: 1000 });
		const first = store.acquire(contract, { id: 1 });
		const second = store.acquire(contract, { id: 1 });
		expect(first).toBe(second);
		expect(obtain).toHaveBeenCalledTimes(1);
		expect(store.peek(contract, { id: 1 })).toEqual({ readers: 2, hasRef: true, lingering: false });

		store.release(first);
		expect(store.peek(contract, { id: 1 })).toEqual({ readers: 1, hasRef: true, lingering: false });
		store.release(second);
		expect(store.peek(contract, { id: 1 })).toEqual({ readers: 0, hasRef: true, lingering: true });

		vi.advanceTimersByTime(999);
		expect(store.peek(contract, { id: 1 })).toBeDefined();
		vi.advanceTimersByTime(1);
		expect(store.peek(contract, { id: 1 })).toBeUndefined();
		expect(store.size).toBe(0);
		expect(refs[0]?.release).toHaveBeenCalledTimes(1);
		expect(obtain).toHaveBeenCalledTimes(1);
		vi.useRealTimers();
	});

	it("cancels the linger when a reader reacquires the reference", () => {
		vi.useFakeTimers();
		const { ref, release } = makeRef({ members: { title: watchable("Hi"), count: 1 } });
		const store = new HeldStore({ obtain: () => ref, lingerMs: 1000 });
		const first = store.acquire(contract, "k");
		store.release(first);
		expect(store.peek(contract, "k")?.lingering).toBe(true);
		const again = store.acquire(contract, "k");
		expect(again).toBe(first);
		vi.advanceTimersByTime(5000);
		expect(release).not.toHaveBeenCalled();
		expect(store.peek(contract, "k")).toEqual({ readers: 1, hasRef: true, lingering: false });
		vi.useRealTimers();
	});

	it("evicts the oldest lingering slot when over the cap and keeps active slots", () => {
		vi.useFakeTimers();
		const refs: ReturnType<typeof makeRef>[] = [];
		const store = new HeldStore({
			obtain: () => {
				const next = makeRef({ members: { title: watchable("Hi"), count: 1 } });
				refs.push(next);
				return next.ref;
			},
			lingerMs: 10_000,
			cap: 3,
		});
		const a = store.acquire(contract, "a");
		store.release(a);
		vi.advanceTimersByTime(1);
		const b = store.acquire(contract, "b");
		store.release(b);
		vi.advanceTimersByTime(1);
		const c = store.acquire(contract, "c");
		const d = store.acquire(contract, "d");
		// a was the oldest lingering and is evicted; c and d are active and stay.
		expect(store.peek(contract, "a")).toBeUndefined();
		expect(refs[0]?.release).toHaveBeenCalledTimes(1);
		expect(store.peek(contract, "b")).toBeDefined();
		expect(store.peek(contract, "c")?.hasRef).toBe(true);
		expect(store.peek(contract, "d")?.hasRef).toBe(true);
		expect(store.size).toBe(3);
		store.release(c);
		store.release(d);
		expect(store.size).toBe(3);
		store.dispose();
		expect(store.size).toBe(0);
		vi.useRealTimers();
	});

	it("reports an acquisition failure as a failed slot", () => {
		const store = new HeldStore({
			obtain: () => {
				throw new Error("no connection");
			},
		});
		const slot = store.acquire(contract, "x");
		expect(slot.error).toBe("no connection");
		expect(slot.ref).toBeUndefined();
		store.release(slot);
		store.dispose();
	});
});

describe("useHeld", () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(async () => {
		await act(async () => {
			root.unmount();
		});
		container.remove();
	});

	it("loads a reference, tracks its state and unwatched members, and renders loading for undefined params", async () => {
		const title = watchable("Hello");
		const refState = readable<HeldRefState>({ kind: "loading" });
		const ref = {
			state: refState,
			granted: new Set<string>(),
			release: vi.fn(),
			title,
			count: 1,
		} as HeldReference;
		const obtain = vi.fn(() => ref);
		let seen: ReturnType<typeof useHeld> | undefined;
		function Probe(props: { params: unknown }): null {
			seen = useHeld(contract, props.params, ["title", "count"]);
			return null;
		}

		await act(async () => {
			root.render(
				<HeldProvider obtain={obtain}>
					<Probe params={undefined} />
				</HeldProvider>,
			);
		});
		expect(seen).toEqual({ kind: "loading" });
		expect(obtain).not.toHaveBeenCalled();

		await act(async () => {
			root.render(
				<HeldProvider obtain={obtain}>
					<Probe params={{ id: 1 }} />
				</HeldProvider>,
			);
		});
		expect(seen).toEqual({ kind: "loading" });

		act(() => {
			refState.set({ kind: "live" });
		});
		expect(seen).toMatchObject({ kind: "ready", held: { data: { title: "Hello", count: 1 } } });

		act(() => {
			title.set("Changed");
		});
		expect(seen).toMatchObject({ kind: "ready", held: { data: { title: "Changed", count: 1 } } });

		act(() => {
			refState.set({ kind: "ended" });
		});
		expect(seen).toMatchObject({ kind: "unavailable" });
		expect(obtain).toHaveBeenCalledTimes(1);
	});

	it("shares one reference between components and releases after the last unmounts", async () => {
		const refs: ReturnType<typeof makeRef>[] = [];
		const obtain = vi.fn(() => {
			const next = makeRef({ members: { title: watchable("Hi"), count: 1 } });
			refs.push(next);
			return next.ref;
		});
		let toggleSecond: (show: boolean) => void = () => undefined;
		function Reader(): null {
			useHeld(contract, "same", ["title"]);
			return null;
		}
		function Host(): ReactNode {
			const [show, setShow] = useState(true);
			toggleSecond = setShow;
			useHeld(contract, "same", ["title"]);
			return show ? <Reader /> : null;
		}

		await act(async () => {
			root.render(
				<HeldProvider obtain={obtain} lingerMs={5000}>
					<Host />
				</HeldProvider>,
			);
		});
		expect(obtain).toHaveBeenCalledTimes(1);
		await act(async () => {
			toggleSecond(false);
		});
		expect(refs[0]?.release).not.toHaveBeenCalled();
		await act(async () => {
			root.unmount();
		});
		expect(refs[0]?.release).toHaveBeenCalledTimes(1);

		// The provider is remounted fresh for the next test's unmount hook.
		root = createRoot(container);
	});

	it("shows a failed hold when acquisition throws and exposes the store", async () => {
		let seen: ReturnType<typeof useHeld> | undefined;
		let storeSize = -1;
		function Probe(): null {
			seen = useHeld(contract, "bad", []);
			storeSize = useHeldStore().size;
			return null;
		}
		await act(async () => {
			root.render(
				<HeldProvider
					obtain={() => {
						throw new Error("broken acquire");
					}}
				>
					<Probe />
				</HeldProvider>,
			);
		});
		expect(seen).toEqual({ kind: "failed", error: "broken acquire" });
		expect(storeSize).toBe(1);
	});
});
