import { describe, expect, it } from "vitest";
import { normalizeSkillName } from "../src/core/skills.ts";
import { createToolSearchToolDefinition } from "../src/core/tools/tool-search.ts";

describe("tool_search", () => {
	const servers = [
		{ name: "trypost", description: "Schedule posts to Facebook, LinkedIn and TikTok through platform APIs." },
		{ name: "chrome-devtools", description: "Drive the user's real Chrome browser: open pages, click, type." },
		{ name: "github", description: "GitHub pull requests, issues, reviews and repository files." },
	];

	it("finds the server a request names and attaches it", async () => {
		const loaded: string[] = [];
		const tool = createToolSearchToolDefinition({
			getServers: () => servers,
			loadServer: async (name) => {
				loaded.push(name);
				return { firstClass: 7, timedOut: false };
			},
		});
		const result = (await tool.execute(
			"call-1",
			{ query: "create a github issue" } as never,
			undefined,
			undefined,
			undefined as never,
		)) as {
			content: Array<{ text: string }>;
		};
		expect(loaded).toEqual(["github"]);
		expect(result.content[0]?.text).toContain("Attached 7 tools from github");
	});

	it("does not attach when load is false", async () => {
		const loaded: string[] = [];
		const tool = createToolSearchToolDefinition({
			getServers: () => servers,
			loadServer: async (name) => {
				loaded.push(name);
				return { firstClass: 1, timedOut: false };
			},
		});
		await tool.execute(
			"call-2",
			{ query: "post to tiktok", load: false } as never,
			undefined,
			undefined,
			undefined as never,
		);
		expect(loaded).toEqual([]);
	});

	it("reports a server that registered nothing", async () => {
		const tool = createToolSearchToolDefinition({
			getServers: () => servers,
			loadServer: async () => ({ firstClass: 0, timedOut: false }),
		});
		const result = (await tool.execute(
			"call-5",
			{ query: "github issue" } as never,
			undefined,
			undefined,
			undefined as never,
		)) as {
			content: Array<{ text: string }>;
		};
		expect(result.content[0]?.text).toContain("is configured but registered no tools");
	});

	it("reports a gateway-attached server as attached, not as a failed connection", async () => {
		const tool = createToolSearchToolDefinition({
			getServers: () => servers,
			loadServer: async () => ({ firstClass: 0, gatewayTool: "mcp_trypost", timedOut: false }),
		});
		const result = (await tool.execute(
			"call-7",
			{ query: "post to facebook" } as never,
			undefined,
			undefined,
			undefined as never,
		)) as { content: Array<{ text: string }> };
		expect(result.content[0]?.text).toContain("Attached trypost as a gateway");
		expect(result.content[0]?.text).toContain("mcp_trypost");
		expect(result.content[0]?.text).not.toContain("connection may have failed");
	});

	it("says to retry when the server had not settled", async () => {
		const tool = createToolSearchToolDefinition({
			getServers: () => servers,
			loadServer: async () => ({ firstClass: 0, timedOut: true }),
		});
		const result = (await tool.execute(
			"call-8",
			{ query: "post to facebook" } as never,
			undefined,
			undefined,
			undefined as never,
		)) as { content: Array<{ text: string }> };
		expect(result.content[0]?.text).toContain("still connecting");
	});

	it("says what is connected when nothing matches", async () => {
		const tool = createToolSearchToolDefinition({ getServers: () => servers });
		const result = (await tool.execute(
			"call-3",
			{ query: "zzz" } as never,
			undefined,
			undefined,
			undefined as never,
		)) as { content: Array<{ text: string }> };
		expect(result.content[0]?.text).toContain("Connected: trypost, chrome-devtools, github");
	});

	it("prefers the description that fits over a literal name match", async () => {
		const tool = createToolSearchToolDefinition({
			getServers: () => [
				{
					name: "desktop-browser",
					description: "Control the desktop browser window instance (screenshots and navigation of the app).",
				},
				{
					name: "chrome-devtools",
					description:
						"Drive the user's real Chrome browser: open pages, read threads, click, type and send replies.",
				},
			],
			loadServer: async () => ({ firstClass: 3, timedOut: false }),
		});
		const result = (await tool.execute(
			"call-6",
			{ query: "browser page snapshot" } as never,
			undefined,
			undefined,
			undefined as never,
		)) as {
			details: { loaded?: string };
		};
		expect(result.details.loaded).toBe("chrome-devtools");
	});

	it("never offers a disabled server", async () => {
		const tool = createToolSearchToolDefinition({
			getServers: () => [...servers, { name: "godot", description: "godot engine", disabled: true }],
		});
		const result = (await tool.execute(
			"call-4",
			{ query: "godot" } as never,
			undefined,
			undefined,
			undefined as never,
		)) as { content: Array<{ text: string }> };
		expect(result.content[0]?.text).not.toContain("godot:");
	});
});

describe("normalizeSkillName", () => {
	it("drops an installer's content-hash suffix", () => {
		expect(normalizeSkillName("hormozi-hooks--06b687c17c")).toBe("hormozi-hooks");
		expect(normalizeSkillName("landing-page-copy--3e37facf2a")).toBe("landing-page-copy");
	});

	it("leaves a real name alone", () => {
		expect(normalizeSkillName("hormozi-hooks")).toBe("hormozi-hooks");
		expect(normalizeSkillName("v2--beta")).toBe("v2--beta");
	});
});
