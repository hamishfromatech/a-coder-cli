/**
 * Ollama Cloud account usage and balance.
 *
 * `GET /api/usage` reports request counts and (when the account has metered
 * usage) tokens and USD cost, bucketed by hour for 24h and by day for 7d/30d.
 * `GET /api/balance` reports the included session/weekly allowance and the
 * purchased credit balance. Both are account-scoped, so they use the same
 * bearer key as chat.
 *
 * Docs: https://docs.ollama.com/api/cloud-usage
 */

export type OllamaCloudUsageRange = "24h" | "7d" | "30d";

export const OLLAMA_CLOUD_USAGE_RANGES: readonly OllamaCloudUsageRange[] = ["24h", "7d", "30d"];

export interface OllamaCloudUsageCounts {
	request_count?: number;
	usage_usd?: number;
	input_tokens?: number;
	cached_input_tokens?: number;
	output_tokens?: number;
}

export interface OllamaCloudUsageGroup {
	model: string;
	request_count?: number;
	usage_usd?: number;
	input_tokens?: number;
	cached_input_tokens?: number;
	output_tokens?: number;
}

export interface OllamaCloudUsageTotals extends OllamaCloudUsageCounts {
	groups?: OllamaCloudUsageGroup[];
}

export interface OllamaCloudUsageBucket extends OllamaCloudUsageCounts {
	from: string;
	until: string;
	/** The current hour/day is still in progress. */
	partial?: boolean;
	groups?: OllamaCloudUsageGroup[];
}

export interface OllamaCloudUsageResponse {
	range: OllamaCloudUsageRange;
	scope?: string;
	granularity?: "hour" | "day";
	from?: string;
	until?: string;
	totals?: OllamaCloudUsageTotals;
	buckets?: OllamaCloudUsageBucket[];
}

export interface OllamaCloudAllowance {
	remaining_percent?: number;
	/** ISO timestamp when the window resets. */
	resets_at?: string;
}

export interface OllamaCloudBalanceResponse {
	included?: {
		/** Current plans: included credit balance and allowance for the period. */
		balance_usd?: number;
		allowance_usd?: number;
		period?: {
			from?: string;
			until?: string;
		};
		/** Legacy plans: session and weekly percentage limits. */
		session?: OllamaCloudAllowance;
		weekly?: OllamaCloudAllowance;
	};
	purchased?: {
		balance_usd?: number;
	};
}

export interface OllamaCloudUsageRequest {
	apiKey: string;
	range?: OllamaCloudUsageRange;
	/** Add `group_by=model` to totals and every bucket. */
	groupByModel?: boolean;
	signal?: AbortSignal;
}

export interface OllamaCloudBalanceRequest {
	apiKey: string;
	signal?: AbortSignal;
}

async function readError(response: Response): Promise<string> {
	const body = await response.text().catch(() => "");
	const trimmed = body.trim();
	return trimmed.length > 0
		? `${response.status} ${response.statusText}: ${trimmed.slice(0, 300)}`
		: `${response.status} ${response.statusText}`;
}

export async function fetchOllamaCloudUsage(request: OllamaCloudUsageRequest): Promise<OllamaCloudUsageResponse> {
	const params = new URLSearchParams({ range: request.range ?? "24h" });
	if (request.groupByModel) params.set("group_by", "model");
	const response = await fetch(`https://ollama.com/api/usage?${params.toString()}`, {
		headers: {
			Authorization: `Bearer ${request.apiKey}`,
			accept: "application/json",
		},
		signal: request.signal,
	});
	if (!response.ok) {
		throw new Error(`Ollama Cloud usage request failed (${await readError(response)})`);
	}
	return (await response.json()) as OllamaCloudUsageResponse;
}

export async function fetchOllamaCloudBalance(request: OllamaCloudBalanceRequest): Promise<OllamaCloudBalanceResponse> {
	const response = await fetch("https://ollama.com/api/balance", {
		headers: {
			Authorization: `Bearer ${request.apiKey}`,
			accept: "application/json",
		},
		signal: request.signal,
	});
	if (!response.ok) {
		throw new Error(`Ollama Cloud balance request failed (${await readError(response)})`);
	}
	return (await response.json()) as OllamaCloudBalanceResponse;
}
