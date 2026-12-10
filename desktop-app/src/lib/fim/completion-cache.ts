/**
 * Completion cache.
 *
 * A FIM round trip costs the model's latency (measured at ~800 ms on a 0.5B local model), and
 * the same request repeats often in real editing: retyping a line, undo/redo, moving between two
 * similar call sites, scrolling away and back. Serving those from memory is the only way to make
 * a repeat *free*, since nothing about the request has got cheaper.
 *
 * The key is the whole answer's inputs, not the line number. The IDE's version cached per line
 * and never validated the text above the caret, so an answer stayed "valid" after an import
 * shifted every line in the file — the one case where a cache makes a programmer distrust the
 * feature permanently. Here a hit requires the model, the token budget, the language, the prefix
 * *and* the suffix to match, which is exactly the set of things that change the answer.
 *
 * Exactness: the key is a 32-bit hash plus lengths plus the head and tail of each half, and a hit
 * re-checks all of those. Storing the full document per entry would be tens of megabytes for a
 * large file; a bare 32-bit hash could serve a wrong completion, which for code is worse than a
 * miss. Hash, length and two samples make a collision something you could not hit by accident.
 */

export interface CompletionCacheKey {
	/** Provider/model id, including the reasoning level if it can change output. */
	model: string;
	/** Token budget: the same prefix with a different cap is a different answer. */
	maxTokens: number;
	language: string;
	/** Document text before the caret. */
	prefix: string;
	/** Document text after the caret. */
	suffix: string;
}

export interface CompletionCacheStats {
	hits: number;
	misses: number;
	stored: number;
	evicted: number;
	/** Milliseconds the cache has saved, estimated from the average observed round trip. */
	savedMs: number;
}

interface Entry {
	completion: string;
	model: string;
	maxTokens: number;
	language: string;
	prefixLength: number;
	suffixLength: number;
	prefixHash: number;
	suffixHash: number;
	prefixHead: string;
	prefixTail: string;
	suffixHead: string;
	suffixTail: string;
}

export interface CompletionCache {
	get(key: CompletionCacheKey): string | undefined;
	/** Store a completion and, optionally, how long its round trip took, for the saved-time figure. */
	set(key: CompletionCacheKey, completion: string, latencyMs?: number): void;
	stats(): CompletionCacheStats;
	clear(): void;
}

/** How many characters of each end of each half are kept for verification. */
const SAMPLE_CHARS = 512;

/** FNV-1a, 32-bit. Chosen for speed on multi-hundred-KB documents; see the exactness note above
 *  for why it is not trusted on its own. */
function hash(text: string): number {
	let h = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) {
		h ^= text.charCodeAt(i);
		// Multiply by the FNV prime with shifts to stay inside 32 bits.
		h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
	}
	return h >>> 0;
}

function matches(entry: Entry, key: CompletionCacheKey): boolean {
	return (
		entry.model === key.model &&
		entry.maxTokens === key.maxTokens &&
		entry.language === key.language &&
		entry.prefixLength === key.prefix.length &&
		entry.suffixLength === key.suffix.length &&
		entry.prefixHash === hash(key.prefix) &&
		entry.suffixHash === hash(key.suffix) &&
		entry.prefixHead === key.prefix.slice(0, SAMPLE_CHARS) &&
		entry.prefixTail === key.prefix.slice(-SAMPLE_CHARS) &&
		entry.suffixHead === key.suffix.slice(0, SAMPLE_CHARS) &&
		entry.suffixTail === key.suffix.slice(-SAMPLE_CHARS)
	);
}

function bucketOf(key: CompletionCacheKey): string {
	// Everything except the document text, so a model change cannot be answered from another
	// model's entries and an eviction pass never has to scan.
	return `${key.model}\u0000${key.maxTokens}\u0000${key.language}`;
}

function slotOf(key: CompletionCacheKey): string {
	return `${hash(key.prefix)}:${key.prefix.length}:${hash(key.suffix)}:${key.suffix.length}`;
}

/**
 * Bounded LRU. Capacity is in entries, not bytes: entries are already sample-bounded, and a
 * byte budget would need accounting for every string it holds for no practical gain at this size.
 */
export function createCompletionCache(capacity = 48): CompletionCache {
	/** Map insertion order is the recency order: delete + set on both read and write. */
	const entries = new Map<string, Entry>();
	const stats: CompletionCacheStats = { hits: 0, misses: 0, stored: 0, evicted: 0, savedMs: 0 };
	let totalLatency = 0;
	let latencySamples = 0;

	return {
		get(key) {
			const bucket = bucketOf(key);
			const slot = slotOf(key);
			const full = `${bucket}\u0000${slot}`;
			const entry = entries.get(full);
			if (!entry || !matches(entry, key)) {
				stats.misses += 1;
				return undefined;
			}
			// Refresh recency: a completion you keep coming back to should not age out.
			entries.delete(full);
			entries.set(full, entry);
			stats.hits += 1;
			if (latencySamples > 0) stats.savedMs += Math.round(totalLatency / latencySamples);
			return entry.completion;
		},

		set(key, completion, latencyMs) {
			if (completion.trim() === "") return;
			const bucket = bucketOf(key);
			const full = `${bucket}\u0000${slotOf(key)}`;
			entries.delete(full);
			entries.set(full, {
				completion,
				model: key.model,
				maxTokens: key.maxTokens,
				language: key.language,
				prefixLength: key.prefix.length,
				suffixLength: key.suffix.length,
				prefixHash: hash(key.prefix),
				suffixHash: hash(key.suffix),
				prefixHead: key.prefix.slice(0, SAMPLE_CHARS),
				prefixTail: key.prefix.slice(-SAMPLE_CHARS),
				suffixHead: key.suffix.slice(0, SAMPLE_CHARS),
				suffixTail: key.suffix.slice(-SAMPLE_CHARS),
			});
			stats.stored += 1;
			if (latencyMs !== undefined && Number.isFinite(latencyMs) && latencyMs > 0) {
				totalLatency += latencyMs;
				latencySamples += 1;
			}
			while (entries.size > capacity) {
				const oldest = entries.keys().next().value;
				if (oldest === undefined) break;
				entries.delete(oldest);
				stats.evicted += 1;
			}
		},

		stats() {
			return { ...stats };
		},

		clear() {
			entries.clear();
		},
	};
}
