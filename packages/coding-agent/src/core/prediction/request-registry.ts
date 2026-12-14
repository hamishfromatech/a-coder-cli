/**
 * In-flight completion registry.
 *
 * A client that stops caring about a request has two ways to say so: disconnect (and
 * wait for the timeout) or abort explicitly. This is the second one — keyed by a token
 * the caller chose, because `id` values can repeat across a session and must not be
 * used to identify a single in-flight completion.
 */

export class PredictionRequestRegistry {
	private controllers = new Map<string, AbortController>();

	/**
	 * Tokens cancelled before their request arrived. A cancel can land first: the registry is
	 * filled after the model lookup awaits, and clients abort synchronously when they start a
	 * replacement request, so "cancel says nothing was in flight" does not mean "there will be
	 * nothing to cancel later". Without this tombstone an abandoned completion runs to its full
	 * timeout — on a single-slot local server that means it blocks the request that follows it.
	 */
	private cancelledBeforeArrival = new Map<string, number>();

	/** Register a request under `token`, returning its controller. Re-registering a
	 * token replaces the previous one, which aborts it: a duplicate request means the
	 * earlier one is stale by definition. */
	register(token: string): AbortController {
		const existing = this.controllers.get(token);
		if (existing) existing.abort();

		// A cancel that arrived before we knew the token existed applies to us.
		const pendingCancel = this.cancelledBeforeArrival.get(token);
		const controller = new AbortController();
		this.controllers.set(token, controller);
		if (pendingCancel !== undefined) {
			this.cancelledBeforeArrival.delete(token);
			controller.abort();
		}
		return controller;
	}

	/** Abort and unbind a request. Returns true when something was in flight. */
	cancel(token: string): boolean {
		const controller = this.controllers.get(token);
		if (!controller) {
			// Nothing in flight, but remember that this token has been cancelled so a
			// request that registers it next is already aborted rather than starting work.
			this.cancelledBeforeArrival.set(token, Date.now());
			return false;
		}
		this.controllers.delete(token);
		controller.abort();
		return true;
	}

	/** Unbind a request without aborting it. Only unbinds when `token` still maps to this
	 *  exact controller — a client reuses tokens, and an identity check is what stops one
	 *  request's cleanup from cancelling its replacement. */
	release(token: string, controller: AbortController): void {
		if (this.controllers.get(token) !== controller) return;
		this.controllers.delete(token);
	}

	/** Abort everything registered. Used on shutdown so no request outlives the process. */
	cancelAll(): number {
		const controllers = [...this.controllers.values()];
		this.controllers.clear();
		this.cancelledBeforeArrival.clear();
		for (const controller of controllers) controller.abort();
		return controllers.length;
	}

	/** Number currently in flight, for diagnostics and tests. */
	size(): number {
		return this.controllers.size;
	}
}
