/**
 * Formatting and argument parsing for Ollama Cloud account usage.
 *
 * Kept free of TUI imports so the `/usage` command and the standalone
 * `a-coder-cli usage` command share one rendering.
 */

import type {
	OllamaCloudBalanceResponse,
	OllamaCloudUsageRange,
	OllamaCloudUsageResponse,
} from "@earendil-works/pi-ai/providers/ollama-cloud-usage";

export interface CloudUsageReport {
	usage: OllamaCloudUsageResponse;
	balance?: OllamaCloudBalanceResponse;
}

export interface CloudUsageArgs {
	range: OllamaCloudUsageRange;
	groupByModel: boolean;
}

export function parseCloudUsageArgs(arg: string | undefined): CloudUsageArgs | { error: string } {
	let range: OllamaCloudUsageRange = "24h";
	let groupByModel = false;
	const tokens = (arg ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);
	for (const token of tokens) {
		if (token === "models" || token === "model" || token === "by-model") {
			groupByModel = true;
			continue;
		}
		if (token === "24h" || token === "7d" || token === "30d") {
			range = token;
			continue;
		}
		return { error: `Unknown /usage argument "${token}". Use 24h, 7d, 30d, or models.` };
	}
	return { range, groupByModel };
}

function formatCount(value: number | undefined): string | undefined {
	return typeof value === "number" && value > 0 ? value.toLocaleString("en-US") : undefined;
}

function formatUsd(value: number | undefined): string | undefined {
	return typeof value === "number" && value > 0 ? `$${value.toFixed(4)}` : undefined;
}

function formatReset(value: string | undefined): string | undefined {
	if (!value) return undefined;
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return value;
	const iso = date.toISOString();
	return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

function balanceSummary(balance: OllamaCloudBalanceResponse | undefined): string | undefined {
	if (!balance) return undefined;
	const parts: string[] = [];
	const included = balance.included;
	// Current plans report an included credit allowance instead of percentages.
	if (typeof included?.balance_usd === "number") {
		const reset = formatReset(included.period?.until);
		const allowance = typeof included.allowance_usd === "number" ? ` of $${included.allowance_usd.toFixed(2)}` : "";
		parts.push(`included $${included.balance_usd.toFixed(2)}${allowance}${reset ? ` (resets ${reset})` : ""}`);
	} else {
		const session = included?.session;
		if (typeof session?.remaining_percent === "number") {
			const reset = formatReset(session.resets_at);
			parts.push(`session ${session.remaining_percent.toFixed(1)}% left${reset ? ` (resets ${reset})` : ""}`);
		}
		const weekly = included?.weekly;
		if (typeof weekly?.remaining_percent === "number") {
			const reset = formatReset(weekly.resets_at);
			parts.push(`weekly ${weekly.remaining_percent.toFixed(1)}% left${reset ? ` (resets ${reset})` : ""}`);
		}
	}
	if (typeof balance.purchased?.balance_usd === "number") {
		parts.push(`purchased $${balance.purchased.balance_usd.toFixed(2)}`);
	}
	return parts.length > 0 ? parts.join(" · ") : undefined;
}

/** Render a usage report as transcript lines (no theme; the caller styles it). */
export function formatCloudUsage(report: CloudUsageReport): string[] {
	const { usage, balance } = report;
	const totals = usage.totals ?? {};
	const lines: string[] = [`Ollama Cloud · last ${usage.range}`];

	const requests = totals.request_count ?? 0;
	lines.push(`${requests.toLocaleString("en-US")} request${requests === 1 ? "" : "s"}`);

	const input = formatCount(totals.input_tokens);
	const cached = formatCount(totals.cached_input_tokens);
	const output = formatCount(totals.output_tokens);
	const tokens = [input && `${input} input`, cached && `${cached} cached`, output && `${output} output`].filter(
		Boolean,
	);
	if (tokens.length > 0) lines.push(tokens.join(" · "));

	const cost = formatUsd(totals.usage_usd);
	if (cost) lines.push(`Cost ${cost}`);

	const allowance = balanceSummary(balance);
	if (allowance) lines.push(`Balance ${allowance}`);

	const groups = totals.groups ?? [];
	if (groups.length > 0) {
		lines.push("", "Models");
		const ranked = [...groups].sort(
			(left, right) =>
				(right.usage_usd ?? 0) - (left.usage_usd ?? 0) ||
				(right.request_count ?? 0) - (left.request_count ?? 0) ||
				left.model.localeCompare(right.model),
		);
		for (const group of ranked.slice(0, 8)) {
			const count = group.request_count ?? 0;
			const groupCost = formatUsd(group.usage_usd);
			lines.push(
				`  ${group.model} — ${count.toLocaleString("en-US")} request${count === 1 ? "" : "s"}${groupCost ? ` · ${groupCost}` : ""}`,
			);
		}
	}

	if (requests === 0 && !allowance) lines.push("No usage recorded in this range.");
	return lines;
}
