import { describe, expect, it, vi } from "vitest";
import {
	fetchOllamaCloudBalance,
	fetchOllamaCloudUsage,
	type OllamaCloudBalanceResponse,
	type OllamaCloudUsageResponse,
} from "../src/providers/ollama-cloud-usage.ts";

const usage: OllamaCloudUsageResponse = {
	range: "7d",
	scope: "self",
	granularity: "day",
	from: "2026-09-23T00:00:00Z",
	until: "2026-09-30T12:00:00Z",
	totals: {
		request_count: 12,
		usage_usd: 0.0132,
		input_tokens: 24000,
		cached_input_tokens: 4000,
		output_tokens: 3200,
		groups: [{ model: "glm-5.3-flash", request_count: 12, usage_usd: 0.0132 }],
	},
	buckets: [
		{
			from: "2026-09-30T00:00:00Z",
			until: "2026-10-01T00:00:00Z",
			partial: true,
			request_count: 12,
		},
	],
};

describe("fetchOllamaCloudUsage", () => {
	it("requests the range and model breakdown and parses the response", async () => {
		const fetchMock = vi.fn(async () => Response.json(usage));
		vi.stubGlobal("fetch", fetchMock);
		try {
			const result = await fetchOllamaCloudUsage({ apiKey: "key", range: "7d", groupByModel: true });
			expect(result).toEqual(usage);
			expect(fetchMock).toHaveBeenCalledWith(
				"https://ollama.com/api/usage?range=7d&group_by=model",
				expect.objectContaining({
					headers: expect.objectContaining({ Authorization: "Bearer key" }),
				}),
			);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("defaults to 24h without a model breakdown", async () => {
		const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => Response.json(usage));
		vi.stubGlobal("fetch", fetchMock);
		try {
			await fetchOllamaCloudUsage({ apiKey: "key" });
			expect(fetchMock.mock.calls[0]).toBeDefined();
			expect(fetchMock.mock.calls[0]?.[0]).toBe("https://ollama.com/api/usage?range=24h");
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("surfaces the status and body on failure", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response('{"error":"invalid key"}', { status: 401, statusText: "Unauthorized" })),
		);
		try {
			await expect(fetchOllamaCloudUsage({ apiKey: "bad" })).rejects.toThrow(
				'Ollama Cloud usage request failed (401 Unauthorized: {"error":"invalid key"})',
			);
		} finally {
			vi.unstubAllGlobals();
		}
	});
});

describe("fetchOllamaCloudBalance", () => {
	it("parses the legacy session/weekly balance", async () => {
		const balance: OllamaCloudBalanceResponse = {
			included: {
				session: { remaining_percent: 75, resets_at: "2026-10-01T07:00:00Z" },
				weekly: { remaining_percent: 40, resets_at: "2026-10-05T00:00:00Z" },
			},
			purchased: { balance_usd: 25 },
		};
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => Response.json(balance)),
		);
		try {
			await expect(fetchOllamaCloudBalance({ apiKey: "key" })).resolves.toEqual(balance);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("parses the included-credit balance", async () => {
		const balance: OllamaCloudBalanceResponse = {
			included: {
				balance_usd: 72.5,
				allowance_usd: 100,
				period: { from: "2026-09-15T09:30:00Z", until: "2026-10-15T09:30:00Z" },
			},
			purchased: { balance_usd: 25 },
		};
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => Response.json(balance)),
		);
		try {
			await expect(fetchOllamaCloudBalance({ apiKey: "key" })).resolves.toEqual(balance);
		} finally {
			vi.unstubAllGlobals();
		}
	});
});
