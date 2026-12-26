import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUSY_ERROR, useAction, type Action, type Result, type Settled } from "./action";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

describe("useAction", () => {
	let container: HTMLDivElement;
	let root: Root;
	let action: Action;

	function Probe(props: { readonly of: unknown }): null {
		action = useAction(props.of);
		return null;
	}

	beforeEach(async () => {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		await act(async () => {
			root.render(<Probe of="owner-a" />);
		});
	});

	afterEach(async () => {
		await act(async () => {
			root.unmount();
		});
		container.remove();
	});

	it("runs one call at a time, refuses a second with busy, and clears the error on the next call", async () => {
		const gate = deferred<string>();
		let first!: Promise<Result<string>>;
		let contextSeen: { of: unknown; optimistic: boolean } | undefined;
		act(() => {
			first = action.run((context) => {
				contextSeen = context;
				return gate.promise;
			});
		});
		expect(contextSeen).toEqual({ of: "owner-a", optimistic: false });
		expect(action.pending).toBe(true);
		expect(action.error).toBeUndefined();

		let busy!: Result<string>;
		await act(async () => {
			busy = await action.run(() => "never");
		});
		expect(busy).toEqual({ kind: "busy" });
		expect(action.error).toBe(BUSY_ERROR);
		expect(action.pending).toBe(true);

		let result!: Result<string>;
		await act(async () => {
			gate.resolve("done");
			result = await first;
		});
		expect(result).toEqual({ kind: "done", value: "done" });
		expect(action.pending).toBe(false);
		expect(action.error).toBe(BUSY_ERROR);

		let next!: Result<string>;
		await act(async () => {
			next = await action.run(async () => "again");
		});
		expect(next).toEqual({ kind: "done", value: "again" });
		expect(action.error).toBeUndefined();
		expect(action.pending).toBe(false);
	});

	it("lets overlap calls run together and keeps pending until the last one settles", async () => {
		const firstGate = deferred<string>();
		const secondGate = deferred<string>();
		let first!: Promise<Settled<string>>;
		let second!: Promise<Settled<string>>;
		act(() => {
			first = action.overlap(() => firstGate.promise);
			second = action.overlap(() => secondGate.promise);
		});
		expect(action.pending).toBe(true);

		let firstResult!: Settled<string>;
		await act(async () => {
			firstGate.resolve("one");
			firstResult = await first;
		});
		expect(firstResult).toEqual({ kind: "done", value: "one" });
		expect(action.pending).toBe(true);

		let secondResult!: Settled<string>;
		await act(async () => {
			secondGate.resolve("two");
			secondResult = await second;
		});
		expect(secondResult).toEqual({ kind: "done", value: "two" });
		expect(action.pending).toBe(false);
		expect(action.error).toBeUndefined();
	});

	it("reports call failures and clears the error on the next call", async () => {
		let failed!: Result<string>;
		await act(async () => {
			failed = await action.run(async () => {
				throw new Error("network down");
			});
		});
		expect(failed).toEqual({ kind: "failed", error: "network down" });
		expect(action.error).toBe("network down");
		expect(action.pending).toBe(false);

		let ok!: Result<string>;
		await act(async () => {
			ok = await action.run(() => "ok");
		});
		expect(ok).toEqual({ kind: "done", value: "ok" });
		expect(action.error).toBeUndefined();
	});

	it("applies an optimistic guess before the call and rolls it back on failure", async () => {
		const order: string[] = [];
		const guess = vi.fn(() => {
			order.push("guess");
			return () => {
				order.push("rollback");
			};
		});
		let failed!: Result<string>;
		await act(async () => {
			failed = await action.run(
				async () => {
					order.push("call");
					throw new Error("rejected");
				},
				{ optimistic: guess },
			);
		});
		expect(order).toEqual(["guess", "call", "rollback"]);
		expect(failed).toEqual({ kind: "failed", error: "rejected" });
		expect(action.error).toBe("rejected");

		const successGuess = vi.fn();
		let ok!: Result<string>;
		await act(async () => {
			ok = await action.run(async () => "fine", { optimistic: successGuess });
		});
		expect(successGuess).toHaveBeenCalledTimes(1);
		expect(ok).toEqual({ kind: "done", value: "fine" });
		expect(action.error).toBeUndefined();
	});

	it("stops earlier visit callbacks from changing the new owner's shown state", async () => {
		const gate = deferred<string>();
		let oldRun!: Promise<Result<string>>;
		act(() => {
			oldRun = action.run(() => gate.promise);
		});
		expect(action.pending).toBe(true);

		await act(async () => {
			root.render(<Probe of="owner-b" />);
		});
		expect(action.of).toBe("owner-b");
		expect(action.pending).toBe(false);
		expect(action.error).toBeUndefined();

		let oldResult!: Result<string>;
		await act(async () => {
			gate.resolve("old");
			oldResult = await oldRun;
		});
		expect(oldResult).toEqual({ kind: "done", value: "old" });
		expect(action.pending).toBe(false);

		let newResult!: Result<string>;
		await act(async () => {
			newResult = await action.run(() => "new");
		});
		expect(newResult).toEqual({ kind: "done", value: "new" });
		expect(action.pending).toBe(false);
	});

	it("fails without calling the action when the optimistic guess throws", async () => {
		const call = vi.fn(() => "never");
		let failed!: Result<string>;
		await act(async () => {
			failed = await action.run(call, {
				optimistic: () => {
					throw new Error("guess failed");
				},
			});
		});
		expect(call).not.toHaveBeenCalled();
		expect(failed).toEqual({ kind: "failed", error: "guess failed" });
		expect(action.error).toBe("guess failed");
		expect(action.pending).toBe(false);
	});
});
