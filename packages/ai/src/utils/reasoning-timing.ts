import type { ThinkingContent } from "../types.ts";

/**
 * Reasoning timing is capture-only metadata. Replayed blocks (provider
 * signature round-trips, session JSONL reloads) carry their original numbers
 * back to us, so a replay must never overwrite the first measurement.
 */
export function markThinkingStarted(block: ThinkingContent, now: number = Date.now()): void {
	if (block.startedAt === undefined) block.startedAt = now;
}

export function markThinkingCompleted(block: ThinkingContent, now: number = Date.now()): void {
	if (block.completedAt === undefined) block.completedAt = now;
}
