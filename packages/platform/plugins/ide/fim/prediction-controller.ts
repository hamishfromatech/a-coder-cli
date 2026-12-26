/**
 * Debounce, cancellation and sanitisation for inline completions.
 *
 * This module deliberately knows nothing about Monaco or Tauri: the transport is a
 * function you pass in, so it can be tested with fake timers alone. That matters here
 * more than usual because Monaco decides when to ask a provider, and its own internal
 * scheduling is not part of the public API — so this module assumes it may be called
 * constantly and makes sure only one request ever leaves anyway.
 */

import type { CompletionCache } from "./completion-cache.ts";

/** What goes out on the wire. `requestToken` lets us abort a request we have superseded. */
export interface PredictionTransportRequest {
	text: string;
	/** Caret offset in UTF-16 code units, matching JavaScript string indexing. */
	cursorOffset: number;
	requestToken?: string;
}

export type PredictionTransport = (request: PredictionTransportRequest) => Promise<{ text?: string } | null>;

export interface PredictionControllerOptions {
	transport: PredictionTransport;
	/** Idle time before a request is sent. Typing bursts collapse into one call.
	 *  A getter is read when each timer is scheduled, so a settings change takes effect
	 *  without rebuilding the provider. */
	debounceMs: number | (() => number);
	/** Tell the engine to abort an in-flight token instead of letting it finish. Without
	 *  this, a superseded request still costs a full round trip and its result races us. */
	cancel?: (requestToken: string) => Promise<unknown> | void;
	/** Optional completion cache. A hit still goes through debounce and the staleness check, so a
	 *  cached answer cannot outlive a caret move. */
	cache?: CompletionCache;
	/** The parts of the key the controller cannot know: which model answers, and its budget.
	 *  Returning undefined disables the cache for that call rather than guessing. */
	cacheScope?: () => { model: string; maxTokens: number } | undefined;
}

/** Completions longer than this are treated as a misfire, not code to insert. */
export const MAX_COMPLETION_CHARS = 8_192;

export interface PredictionController {
	/** Request a completion for the current state. Resolves to text, or undefined when
	 *  this request was superseded before its result arrived. */
	request(text: string, cursorOffset: number, language?: string): Promise<string | undefined>;
	/** Abort everything in flight and drop any pending timer. */
	cancel(): void;
	/** Number of RPCs sent so far; a test hook, and useful for "why is it quiet". */
	sentCount(): number;
}

/** Normalise model output into something safe to insert at the caret.
 *
 * Two rules only. A completion that is nothing but whitespace has no value as ghost
 * text, and a trailing newline would insert a blank line on every accept. Everything
 * else about the content is the model's problem — trimming deeper than this starts
 * deleting code we wanted. */
/**
 * Cut a completion back to the block the caret is actually in.
 *
 * With no suffix to stop against — the caret at the end of a file, or on the last line of a
 * function — a FIM model keeps writing: it finishes the statement, leaves a blank line, then
 * invents `# Example usage` scaffolding that one Tab press pastes into the file. The ghost
 * preview only shows the first line or two, so the user accepts two lines and gets six.
 *
 * A blank line is the strongest natural boundary in code, so everything after the first one is
 * dropped. Inside a multi-line construct there is no blank line, so nothing legitimate is cut.
 */
export function sanitizeCompletion(raw: string | undefined | null): string | undefined {
	if (typeof raw !== "string") return undefined;
	// Model output sometimes carries CRLF, which would insert literal carriage returns.
	const normalized = raw.replace(/\r\n/g, "\n").replace(/\r/g, "");
	const capped = normalized.slice(0, MAX_COMPLETION_CHARS);
	// `\n\n` or a line that is only indentation — both read as "the block ended here".
	const boundary = capped.search(/\n[ \t]*\n/);
	const text = boundary >= 0 ? capped.slice(0, boundary) : capped;
	if (text.trim() === "") return undefined;
	return text.replace(/\n+$/, "");
}

/**
 * Build a controller whose `request` waits for `debounceMs` of quiet before calling the
 * transport. Successive calls collapse: only the last one reaches the server, and any
 * in-flight request is aborted so its result cannot arrive after a newer one.
 */
export function createPredictionController(options: PredictionControllerOptions): PredictionController {
	let timer: ReturnType<typeof setTimeout> | undefined;
	/** Bumped per request. A result whose generation is no longer current is dropped. */
	let generation = 0;
	/** The token handed to the most recent in-flight transport call, if any. */
	let activeToken: string | undefined;
	let sent = 0;
	/** True between sending a request and its result landing. */
	let inFlight = false;

	const cancelInFlight = (): void => {
		if (activeToken === undefined) return;
		try {
			void options.cancel?.(activeToken);
		} catch {
			// Losing an abort is not a failure: the request still completes and gets dropped.
		}
		activeToken = undefined;
	};

	return {
		request(text: string, cursorOffset: number, language?: string): Promise<string | undefined> {
			const mine = ++generation;
			if (timer !== undefined) clearTimeout(timer);
			// A newer request makes the old one stale. Abort it now instead of waiting for
			// its result to land and be discarded — otherwise every keystroke that arrives
			// during a round trip costs a full server call whose answer we then throw away.
			if (inFlight) cancelInFlight();

			return new Promise<string | undefined>((resolve) => {
				const debounceMs =
					typeof options.debounceMs === "function" ? options.debounceMs() : options.debounceMs;
				timer = setTimeout(() => {
					timer = undefined;
					// A repeat of a request already answered costs nothing: no token, no round trip,
					// and `sent` stays a count of actual RPCs rather than of intents.
					const scope = options.cacheScope?.();
					const cacheKey =
						options.cache && scope
							? {
									model: scope.model,
									maxTokens: scope.maxTokens,
									language: language ?? "unknown",
									prefix: text.slice(0, cursorOffset),
									suffix: text.slice(cursorOffset),
								}
							: undefined;
					if (cacheKey) {
						const cached = options.cache?.get(cacheKey);
						if (cached !== undefined) {
							resolve(cached);
							return;
						}
					}

					const startedAt = Date.now();
					activeToken = `fim-${mine}`;
					sent += 1;
					inFlight = true;
					void options
						.transport({ text, cursorOffset, requestToken: activeToken })
						.then((result) => {
							inFlight = false;
							if (activeToken === `fim-${mine}`) activeToken = undefined;
							// Someone typed after this started. Their request owns the editor now.
							if (generation !== mine) {
								resolve(undefined);
								return;
							}
							const completion = sanitizeCompletion(result?.text);
							if (cacheKey && completion !== undefined) {
								// The round trip is the cost being avoided, so record it per entry.
								options.cache?.set(cacheKey, completion, Date.now() - startedAt);
							}
							resolve(completion);
						})
						.catch(() => {
							inFlight = false;
							if (activeToken === `fim-${mine}`) activeToken = undefined;
							// A failed completion is invisible: autocomplete that errors out is
							// worse than one that says nothing.
							resolve(undefined);
						});
				}, Math.max(0, Number.isFinite(debounceMs) ? debounceMs : 0));
			});
		},

		cancel(): void {
			generation += 1; // orphans any pending result
			inFlight = false;
			if (timer !== undefined) {
				clearTimeout(timer);
				timer = undefined;
			}
			cancelInFlight();
		},

		sentCount(): number {
			return sent;
		},
	};
}
