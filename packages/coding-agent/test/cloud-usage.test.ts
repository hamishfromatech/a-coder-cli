import { describe, expect, it } from "vitest";
import { type CloudUsageReport, formatCloudUsage, parseCloudUsageArgs } from "../src/core/cloud-usage.ts";

describe("parseCloudUsageArgs", () => {
	it("defaults to 24h with no model breakdown", () => {
		expect(parseCloudUsageArgs(undefined)).toEqual({ range: "24h", groupByModel: false });
		expect(parseCloudUsageArgs("")).toEqual({ range: "24h", groupByModel: false });
	});

	it("accepts a range, a model flag, and both in any order", () => {
		expect(parseCloudUsageArgs("7d")).toEqual({ range: "7d", groupByModel: false });
		expect(parseCloudUsageArgs("models 30d")).toEqual({ range: "30d", groupByModel: true });
		expect(parseCloudUsageArgs("30d by-model")).toEqual({ range: "30d", groupByModel: true });
	});

	it("rejects unknown tokens", () => {
		expect(parseCloudUsageArgs("90d")).toEqual({
			error: 'Unknown /usage argument "90d". Use 24h, 7d, 30d, or models.',
		});
	});
});

const legacy: CloudUsageReport = {
	usage: {
		range: "24h",
		totals: { request_count: 4690 },
	},
	balance: {
		included: {
			session: { remaining_percent: 87.25, resets_at: "2026-12-07T04:00:00Z" },
			weekly: { remaining_percent: 98.11, resets_at: "2026-12-14T00:00:00Z" },
		},
		purchased: { balance_usd: 32.08877 },
	},
};

describe("formatCloudUsage", () => {
	it("renders a request-only legacy report with the balance", () => {
		expect(formatCloudUsage(legacy)).toEqual([
			"Ollama Cloud · last 24h",
			"4,690 requests",
			"Balance session 87.3% left (resets 2026-12-07 04:00 UTC) · weekly 98.1% left (resets 2026-12-14 00:00 UTC) · purchased $32.09",
		]);
	});

	it("renders tokens, cost and a model breakdown", () => {
		const lines = formatCloudUsage({
			usage: {
				range: "7d",
				totals: {
					request_count: 12,
					input_tokens: 24000,
					cached_input_tokens: 4000,
					output_tokens: 3200,
					usage_usd: 0.0132,
					groups: [
						{ model: "glm-5.3-flash", request_count: 12, usage_usd: 0.0132 },
						{ model: "kimi-k3", request_count: 3, usage_usd: 0 },
					],
				},
			},
		});
		expect(lines).toEqual([
			"Ollama Cloud · last 7d",
			"12 requests",
			"24,000 input · 4,000 cached · 3,200 output",
			"Cost $0.0132",
			"",
			"Models",
			"  glm-5.3-flash — 12 requests · $0.0132",
			"  kimi-k3 — 3 requests",
		]);
	});

	it("renders the included-credit balance", () => {
		const lines = formatCloudUsage({
			usage: { range: "30d", totals: { request_count: 0 } },
			balance: {
				included: {
					balance_usd: 72.5,
					allowance_usd: 100,
					period: { until: "2026-10-15T09:30:00Z" },
				},
				purchased: { balance_usd: 25 },
			},
		});
		expect(lines).toEqual([
			"Ollama Cloud · last 30d",
			"0 requests",
			"Balance included $72.50 of $100.00 (resets 2026-10-15 09:30 UTC) · purchased $25.00",
		]);
	});
});
