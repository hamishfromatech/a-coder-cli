/**
 * Triage verdict cache — keeps one agent's skill and MCP selection stable.
 *
 * A prefix cache only helps when the new prompt starts with the old one, so the
 * tool list and skill list at the top of a session must not differ from one wake
 * to the next for the same agent doing the same kind of work. Re-classifying
 * every wake optimises each prompt individually and pays for it with a full
 * re-prefill every time.
 *
 * The verdict is reused for a fixed window unless the request now points at a
 * skill or server the cached verdict does not carry — a deterministic BM25 check,
 * no model call — so genuinely different work still refreshes.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { rankByQuery } from "./skills.ts";

const DEFAULT_TTL_MS = 12 * 60 * 60 * 1000;
const FILE_VERSION = 1;

export interface TriageVerdict {
	/** Skill names injected for this agent's prompts. */
	skills: string[];
	/** MCP server names whose tools were advertised. */
	servers: string[];
	/** True once the MCP layer recorded a real selection; absent means it has not run. */
	mcpDecided?: boolean;
	/** Significant words of the request that produced this verdict. */
	keywords: string[];
	/** Epoch ms of the classification that produced this verdict. */
	updatedAt: number;
}

interface CacheFile {
	version: number;
	verdicts: Record<string, TriageVerdict>;
}

/** Stable cache key: the same agent in the same workspace on the same model. */
export function triageCacheKey(parts: { cwd: string; model: string; agentId?: string }): string {
	return [parts.agentId ?? "cli", parts.cwd, parts.model].join("|");
}

export class TriageCache {
	private readonly filePath: string;

	constructor(filePath: string) {
		this.filePath = filePath;
	}

	read(key: string): TriageVerdict | undefined {
		const file = this.load();
		const verdict = file.verdicts[key];
		if (!verdict || !Array.isArray(verdict.skills) || !Array.isArray(verdict.servers)) return undefined;
		return verdict;
	}

	write(key: string, verdict: TriageVerdict): void {
		const file = this.load();
		file.verdicts[key] = verdict;
		try {
			mkdirSync(dirname(this.filePath), { recursive: true });
			const tmp = `${this.filePath}.${process.pid}.tmp`;
			writeFileSync(tmp, JSON.stringify(file));
			renameSync(tmp, this.filePath);
		} catch {
			// A cache that cannot be written costs tokens, never correctness.
		}
	}

	private load(): CacheFile {
		try {
			const parsed = JSON.parse(readFileSync(this.filePath, "utf8")) as CacheFile;
			if (parsed.version === FILE_VERSION && parsed.verdicts) return parsed;
		} catch {
			// Missing or corrupt: start clean.
		}
		return { version: FILE_VERSION, verdicts: {} };
	}
}

const STOPWORDS = new Set([
	"the",
	"and",
	"for",
	"with",
	"that",
	"this",
	"you",
	"your",
	"are",
	"was",
	"have",
	"has",
	"not",
	"but",
	"from",
	"into",
	"then",
	"than",
	"them",
	"they",
	"will",
	"can",
	"should",
	"would",
	"could",
	"please",
	"just",
	"only",
	"all",
	"any",
	"out",
	"get",
	"got",
	"use",
	"using",
	"make",
	"made",
	"when",
	"what",
	"which",
	"how",
	"why",
]);

/** The words that describe what the request is about, for comparing requests. */
export function verdictKeywords(text: string): string[] {
	const counts = new Map<string, number>();
	for (const token of text.toLowerCase().split(/[^a-z0-9]+/)) {
		if (token.length < 3 || STOPWORDS.has(token)) continue;
		counts.set(token, (counts.get(token) ?? 0) + 1);
	}
	return [...counts.entries()]
		.sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
		.slice(0, 24)
		.map(([token]) => token)
		.sort();
}

/** Jaccard overlap of two keyword sets. */
function keywordOverlap(left: readonly string[], right: readonly string[]): number {
	if (left.length === 0 || right.length === 0) return 0;
	const a = new Set(left);
	const b = new Set(right);
	let shared = 0;
	for (const token of a) {
		if (b.has(token)) shared += 1;
	}
	return shared / (a.size + b.size - shared);
}

/** True when the request actually names the entity, rather than ranking it by default. */
function requestNamesEntity(name: string, requestText: string): boolean {
	const request = new Set(verdictKeywords(requestText));
	for (const token of verdictKeywords(name.replace(/-/g, " "))) {
		if (request.has(token)) return true;
	}
	return false;
}

/**
 * Whether a cached verdict still fits this request.
 *
 * Reuse requires the TTL to hold, the request not to name a server the verdict
 * lacks, and the request to look like the one that produced the verdict: either
 * enough shared words, or the skill the request points at most strongly is
 * already in the verdict. Anything else means the agent has moved to different
 * work, and a new prefix is worth the re-prefill.
 */
export function shouldReuseVerdict(
	verdict: TriageVerdict | undefined,
	input: {
		requestText: string;
		skillNames: readonly string[];
		serverDocs: ReadonlyArray<{ name: string; description: string }>;
		now?: number;
		ttlMs?: number;
		minSimilarity?: number;
	},
): boolean {
	if (!verdict) return false;
	const now = input.now ?? Date.now();
	const ttl = input.ttlMs ?? DEFAULT_TTL_MS;
	if (now - verdict.updatedAt > ttl) return false;

	const threshold = input.minSimilarity ?? 0.34;
	// A request that names a server the verdict does not carry has moved on, even
	// when the surrounding words still overlap.
	const bestServer = rankByQuery(input.serverDocs, input.requestText, 1)[0]?.item.name;
	if (
		bestServer !== undefined &&
		!verdict.servers.includes(bestServer) &&
		requestNamesEntity(bestServer, input.requestText)
	) {
		return false;
	}
	if (keywordOverlap(verdict.keywords ?? [], verdictKeywords(input.requestText)) >= threshold) return true;

	const bestSkill = rankByQuery(
		input.skillNames.map((name) => ({ name, description: "" })),
		input.requestText,
		1,
	)[0]?.item.name;
	return (
		bestSkill !== undefined && verdict.skills.includes(bestSkill) && requestNamesEntity(bestSkill, input.requestText)
	);
}

export { DEFAULT_TTL_MS };
