// An action over a page's held resource. `run` allows one call at a time per visit and refuses
// with `busy` while another call of the same visit is out; `overlap` never refuses, so a fast
// second change supersedes the first. `pending` stays true until the last call settles. The visit
// is keyed by the owner (`of`) the action acts on: when the owner changes, callbacks from calls
// started under the previous owner no longer touch the shown pending/error state.
//
// Optimistic updates: pass `optimistic` to apply a local guess before the call goes out. If the
// call fails, the function returned by `optimistic` (when any) rolls the guess back.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export type Result<T> = { readonly kind: "done"; readonly value: T } | { readonly kind: "failed"; readonly error: string } | { readonly kind: "busy" };

export type Settled<T> = { readonly kind: "done"; readonly value: T } | { readonly kind: "failed"; readonly error: string };

export const BUSY_ERROR = "Another action is still running.";

export interface ActionContext {
	readonly of: unknown;
	readonly optimistic: boolean;
}

export type ActionCall<T> = (context: ActionContext) => T | Promise<T>;

export interface ActionOptions {
	/** Apply a local guess before the call; return a rollback to undo it when the call fails. */
	readonly optimistic?: () => void | (() => void);
}

export interface Action {
	readonly pending: boolean;
	readonly error: string | undefined;
	readonly of: unknown;
	run<T>(call: ActionCall<T>, options?: ActionOptions): Promise<Result<T>>;
	overlap<T>(call: ActionCall<T>, options?: ActionOptions): Promise<Settled<T>>;
}

interface Visit {
	readonly owner: unknown;
	readonly seq: number;
	inFlight: number;
	latestCall: number;
}

interface ActionUi {
	readonly pending: boolean;
	readonly error: string | undefined;
}

function errorOf(caught: unknown): string {
	if (caught instanceof Error) return caught.message;
	return String(caught);
}

/**
 * Create an action bound to `of` (the owner/resource it acts on). `of` should be a stable object
 * identity (a held value, a ref); when it changes, earlier callbacks stop updating the UI.
 */
export function useAction(of?: unknown): Action {
	const visitRef = useRef<Visit | undefined>(undefined);
	if (visitRef.current === undefined || visitRef.current.owner !== of) {
		visitRef.current = {
			owner: of,
			seq: (visitRef.current?.seq ?? 0) + 1,
			inFlight: 0,
			latestCall: 0,
		};
	}
	const [ui, setUi] = useState<ActionUi>({ pending: false, error: undefined });
	const mountedRef = useRef(true);
	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
		};
	}, []);
	useEffect(() => {
		// A new owner starts with no pending work or error of its own.
		setUi({ pending: false, error: undefined });
	}, [of]);

	const update = useCallback((target: Visit, updater: (previous: ActionUi) => ActionUi): void => {
		if (!mountedRef.current || visitRef.current !== target) return;
		setUi(updater);
	}, []);

	const execute = useCallback(
		async <T,>(target: Visit, call: ActionCall<T>, options?: ActionOptions): Promise<Settled<T>> => {
			const callId = target.seq * 1_000_000 + (target.latestCall += 1);
			target.inFlight += 1;
			update(target, () => ({ pending: true, error: undefined }));
			let rollback: void | (() => void) = undefined;
			let ranOptimistic = false;
			if (options?.optimistic !== undefined) {
				try {
					rollback = options.optimistic();
					ranOptimistic = true;
				} catch (caught) {
					// The guess itself failed; do not call the action.
					const error = errorOf(caught);
					target.inFlight -= 1;
					update(target, (previous) => ({
						pending: target.inFlight > 0 ? previous.pending : false,
						error: target.latestCall === callId || target.inFlight === 0 ? error : previous.error,
					}));
					return { kind: "failed", error };
				}
			}
			try {
				const value = await call({ of: target.owner, optimistic: ranOptimistic });
				target.inFlight -= 1;
				update(target, (previous) => ({ pending: target.inFlight > 0, error: previous.error }));
				return { kind: "done", value };
			} catch (caught) {
				const error = errorOf(caught);
				if (ranOptimistic && typeof rollback === "function") {
					try {
						rollback();
					} catch {
						// Rollback failures do not hide the action's own error.
					}
				}
				target.inFlight -= 1;
				update(target, (previous) => ({
					pending: target.inFlight > 0,
					error: target.inFlight === 0 || target.latestCall === callId ? error : previous.error,
				}));
				return { kind: "failed", error };
			}
		},
		[update],
	);

	const run = useCallback(
		async <T,>(call: ActionCall<T>, options?: ActionOptions): Promise<Result<T>> => {
			const target = visitRef.current!;
			if (target.inFlight > 0) {
				update(target, (previous) => ({ pending: previous.pending, error: BUSY_ERROR }));
				return { kind: "busy" };
			}
			return execute(target, call, options);
		},
		[execute, update],
	);

	const overlap = useCallback(
		async <T,>(call: ActionCall<T>, options?: ActionOptions): Promise<Settled<T>> => {
			return execute(visitRef.current!, call, options);
		},
		[execute],
	);

	return useMemo<Action>(
		() => ({
			pending: ui.pending,
			error: ui.error,
			of,
			run,
			overlap,
		}),
		[ui.pending, ui.error, of, run, overlap],
	);
}
