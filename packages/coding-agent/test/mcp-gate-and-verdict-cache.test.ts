import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	applyMcpSelection,
	awaitMcpServersSettled,
	createMcpToolGate,
	forceMcpServer,
	freezeMcpGate,
	markMcpServerSettled,
	offerMcpServerTools,
} from "../src/core/mcp/gate.ts";
import {
	shouldReuseVerdict,
	TriageCache,
	type TriageVerdict,
	triageCacheKey,
	verdictKeywords,
} from "../src/core/triage-cache.ts";

describe("MCP tool gate", () => {
	it("holds registrations until a selection is applied", () => {
		const gate = createMcpToolGate([{ name: "browser" }, { name: "scheduler" }] as never);
		const registered: string[] = [];
		offerMcpServerTools(gate, "browser", () => registered.push("browser"));
		offerMcpServerTools(gate, "scheduler", () => registered.push("scheduler"));
		expect(registered).toEqual([]);
		applyMcpSelection(gate, ["browser"]);
		expect(registered).toEqual(["browser"]);
	});

	it("holds a registration that arrives after the freeze", () => {
		const gate = createMcpToolGate();
		applyMcpSelection(gate, ["browser"]);
		freezeMcpGate(gate);
		const registered: string[] = [];
		// The server was selected, but discovery finished after the prompt was built.
		offerMcpServerTools(gate, "browser", () => registered.push("browser"));
		expect(registered).toEqual([]);
	});

	it("attaches a server the selection skipped when it is forced", () => {
		const gate = createMcpToolGate([{ name: "browser" }, { name: "scheduler" }] as never);
		const registered: string[] = [];
		offerMcpServerTools(gate, "browser", () => registered.push("browser"));
		offerMcpServerTools(gate, "scheduler", () => registered.push("scheduler"));
		applyMcpSelection(gate, ["browser"]);
		expect(registered).toEqual(["browser"]);
		// This is the tool_search / /mcp reconnect path: the server was not in the
		// request, and its registration must still be there to release.
		forceMcpServer(gate, "scheduler");
		expect(registered).toEqual(["browser", "scheduler"]);
	});

	it("lets an explicit reconnect past the freeze", () => {
		const gate = createMcpToolGate();
		applyMcpSelection(gate, ["browser"]);
		freezeMcpGate(gate);
		const registered: string[] = [];
		offerMcpServerTools(gate, "browser", () => registered.push("browser"));
		forceMcpServer(gate, "browser");
		expect(registered).toEqual(["browser"]);
	});

	it("resolves when every named server has settled", async () => {
		const gate = createMcpToolGate();
		let done = false;
		const wait = awaitMcpServersSettled(gate, ["browser"], 1_000).then(() => {
			done = true;
		});
		markMcpServerSettled(gate, "browser");
		await wait;
		expect(done).toBe(true);
	});

	it("gives up at the timeout rather than hold the first request hostage", async () => {
		const gate = createMcpToolGate();
		const started = Date.now();
		await awaitMcpServersSettled(gate, ["never-answers"], 40);
		expect(Date.now() - started).toBeGreaterThanOrEqual(30);
	});
});

describe("triage verdict cache", () => {
	const request = "post the weekly update to the skool community";
	const verdict: TriageVerdict = {
		skills: ["skool-posting"],
		servers: ["trypost"],
		keywords: verdictKeywords(request),
		updatedAt: Date.now(),
	};

	it("keys on agent, workspace and model", () => {
		const base = { cwd: "/work/skool", model: "llama-cpp/qwen4" };
		const a = triageCacheKey({ ...base, agentId: "agent-1" });
		expect(a).toBe(triageCacheKey({ ...base, agentId: "agent-1" }));
		expect(a).not.toBe(triageCacheKey({ ...base, agentId: "agent-2" }));
		expect(a).not.toBe(triageCacheKey({ ...base, agentId: "agent-1", model: "ollama-cloud/gemma4:31b" }));
	});

	it("reuses a verdict for the same kind of work", () => {
		expect(
			shouldReuseVerdict(verdict, {
				requestText: "post the weekly update to the skool community again",
				skillNames: ["skool-posting", "hormozi-hooks", "tiktok-comment-replies"],
				serverDocs: [
					{ name: "trypost", description: "schedule posts to social accounts" },
					{ name: "chrome-devtools", description: "drive a browser" },
				],
			}),
		).toBe(true);
	});

	it("refreshes when the request names a server the verdict does not carry", () => {
		expect(
			shouldReuseVerdict(verdict, {
				requestText: "post the weekly update to the skool community with chrome devtools",
				skillNames: ["skool-posting"],
				serverDocs: [
					{ name: "trypost", description: "schedule posts to social accounts" },
					{ name: "chrome-devtools", description: "drive a live browser for comment replies" },
				],
			}),
		).toBe(false);
	});

	it("reuses when the request names a server the verdict already carries", () => {
		expect(
			shouldReuseVerdict(verdict, {
				requestText: "post the weekly update to the skool community with trypost",
				skillNames: ["skool-posting"],
				serverDocs: [
					{ name: "trypost", description: "schedule posts to social accounts" },
					{ name: "chrome-devtools", description: "drive a live browser for comment replies" },
				],
			}),
		).toBe(true);
	});

	it("refreshes when the agent has moved to different work", () => {
		expect(
			shouldReuseVerdict(verdict, {
				requestText: "drive the browser to reply to a tiktok comment thread",
				skillNames: ["skool-posting"],
				serverDocs: [
					{ name: "trypost", description: "schedule posts to social accounts" },
					{ name: "chrome-devtools", description: "drive a live browser for comment replies" },
				],
			}),
		).toBe(false);
	});

	it("refreshes after the TTL", () => {
		expect(
			shouldReuseVerdict(verdict, {
				requestText: "post the weekly update",
				skillNames: ["skool-posting"],
				serverDocs: [],
				now: verdict.updatedAt + 13 * 60 * 60 * 1000,
			}),
		).toBe(false);
	});

	it("ignores a missing or corrupt cache file", () => {
		const dir = mkdtempSync(join(tmpdir(), "triage-cache-"));
		const path = join(dir, "triage-cache.json");
		writeFileSync(path, "{not json");
		const cache = new TriageCache(path);
		expect(cache.read("key")).toBeUndefined();
		cache.write("key", verdict);
		expect(cache.read("key")).toEqual(verdict);
		expect(JSON.parse(readFileSync(path, "utf8")).version).toBe(1);
	});
});
