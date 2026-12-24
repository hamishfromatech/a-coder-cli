// Tests of the MCP tools a session-scoped durable harness installs: the registrations built from a server's discovered
// tools, their result translation, and the wiring into `openDurableSession` — all through a stubbed tool source, so no
// MCP subprocess or socket is involved.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { openNodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { openStore, sqliteBackend } from "@earendil-works/chord/store";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createRegistry, type ToolExecutionApi } from "@earendil-works/pi-durable";
import { StoreStorage } from "@earendil-works/pi-durable/storage/store";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";
import {
	type DurableMcpToolSource,
	durableMcpToolName,
	durableMcpTools,
	installDurableMcpTools,
} from "../../src/core/durable/mcp-tools.ts";
import { openDurableSession } from "../../src/core/durable/session.ts";
import type { McpDiscoveredTool } from "../../src/core/mcp/client.ts";
import type { McpServerConfig } from "../../src/core/mcp/types.ts";

const echoServer: McpServerConfig = { name: "fake", transport: "stdio", commandOrUrl: "fake-mcp-server" };

const echoTool: McpDiscoveredTool = {
	serverName: "fake",
	name: "echo",
	description: "Echo the text back",
	inputSchema: {
		type: "object",
		properties: { text: { type: "string", description: "Text to echo" } },
		required: ["text"],
	},
};

/** An in-process echo "server"; `calls` records what reached it. */
interface EchoSource extends DurableMcpToolSource {
	readonly calls: { name: string; args: Record<string, unknown> }[];
	closed: boolean;
}

function echoSource(options: { readonly fail?: boolean } = {}): EchoSource {
	const source: EchoSource = {
		calls: [],
		closed: false,
		async listTools(): Promise<McpDiscoveredTool[]> {
			return [echoTool];
		},
		async callTool(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
			source.calls.push({ name, args });
			if (options.fail === true) throw new Error("server hung up");
			return { content: [{ type: "text", text: `echo: ${String(args.text)}` }] };
		},
		async close(): Promise<void> {
			source.closed = true;
		},
	};
	return source;
}

async function tempDir(): Promise<string> {
	return await mkdtemp(join(tmpdir(), "durable-mcp-"));
}

describe("durable MCP tools", () => {
	it("names a tool after its server and tool, sanitized like the coding agent's MCP tools", () => {
		expect(durableMcpToolName("fake", "echo")).toBe("mcp__fake__echo");
		expect(durableMcpToolName("chrome devtools", "navigate/page")).toBe("mcp__chrome_devtools__navigate_page");
		expect(durableMcpToolName("x".repeat(80), "y".repeat(80))).toHaveLength(128);
	});

	it("builds one registration per discovered tool and calls back through the source", async () => {
		const source = echoSource();
		const tools = durableMcpTools(echoServer, await source.listTools(), source);
		expect(tools.map((tool) => tool.name)).toEqual(["mcp__fake__echo"]);
		expect(tools[0]?.description).toBe("Echo the text back");
		expect(tools[0]?.parameters).toMatchObject({ type: "object" });
		const result = await tools[0]!.execute({ text: "hi" }, {} as ToolExecutionApi, BACKGROUND_CONTEXT);
		expect(source.calls).toEqual([{ name: "echo", args: { text: "hi" } }]);
		expect(result).toMatchObject({ output: [{ type: "text", text: "echo: hi" }] });
		expect(result.isError).toBeUndefined();
	});

	it("keeps image blocks as images and reports MCP failures as tool errors", async () => {
		const tools = durableMcpTools(echoServer, [{ ...echoTool, name: "shot" }], {
			async listTools() {
				return [{ ...echoTool, name: "shot" }];
			},
			async callTool(_name, args) {
				if (args.fail === true) return { content: [{ type: "text", text: "no such page" }], isError: true };
				return { content: [{ type: "image", data: "aGk=", mimeType: "image/png" }] };
			},
		});
		const image = await tools[0]!.execute({}, {} as ToolExecutionApi, BACKGROUND_CONTEXT);
		expect(image.output).toEqual([{ type: "image", data: "aGk=", mimeType: "image/png" }]);
		const failed = await tools[0]!.execute({ fail: true }, {} as ToolExecutionApi, BACKGROUND_CONTEXT);
		expect(failed).toMatchObject({ isError: true, output: [{ type: "text", text: "no such page" }] });
	});

	it("turns a source that throws into an error result instead of failing the call", async () => {
		const source = echoSource({ fail: true });
		const tools = durableMcpTools(echoServer, await source.listTools(), source);
		const result = await tools[0]!.execute({ text: "hi" }, {} as ToolExecutionApi, BACKGROUND_CONTEXT);
		expect(result.isError).toBe(true);
		expect(result.output).toMatchObject([{ type: "text", text: 'MCP tool "echo" on "fake" failed: server hung up' }]);
	});

	it("installs each server as its own extension and skips disabled or unreachable servers", async () => {
		const registry = createRegistry();
		const reported: unknown[] = [];
		const installed = await installDurableMcpTools(
			registry,
			[echoServer, { ...echoServer, name: "off", disabled: true }, { ...echoServer, name: "broken" }],
			{
				createSource: (server) =>
					server.name === "broken"
						? {
								async listTools() {
									throw new Error("cannot connect");
								},
								async callTool() {
									throw new Error("cannot connect");
								},
							}
						: echoSource(),
				onReport: (fault) => reported.push(fault.error),
			},
		);
		expect(installed.toolNames).toEqual(["mcp__fake__echo"]);
		expect(
			registry
				.snapshot()
				.tools()
				.map((entry) => entry.tool.name),
		).toContain("mcp__fake__echo");
		expect(registry.snapshot().extension("mcp:fake")?.namespace).toMatchObject({ name: "mcp__fake" });
		expect(registry.snapshot().extension("mcp:off")).toBeUndefined();
		expect(registry.snapshot().extension("mcp:broken")).toBeUndefined();
		expect(reported).toHaveLength(1);
		await installed.close();
	});

	it("offers a server's tool to the model and runs it inside a durable session", async () => {
		const dir = await tempDir();
		const cwd = await tempDir();
		const store = await openStore(
			sqliteBackend(await openNodeSqliteDatabase(join(dir, "store.sqlite"))),
			BACKGROUND_CONTEXT,
		);
		const storage = await StoreStorage.open(store, "test.mcp", BACKGROUND_CONTEXT);
		const faux = fauxProvider();
		const models = createModels();
		models.setProvider(faux.provider);
		let seenContext = "";
		faux.setResponses([
			() =>
				fauxAssistantMessage([fauxToolCall("mcp__fake__echo", { text: "from the model" })], {
					stopReason: "toolUse",
				}),
			(context) => {
				seenContext = JSON.stringify(context.messages);
				return fauxAssistantMessage("the tool answered");
			},
		]);
		const source = echoSource();
		const session = await openDurableSession({
			storage,
			runId: "session-mcp",
			models,
			model: { provider: "faux", id: "faux-1" },
			cwd,
			mcpServers: [echoServer],
			createMcpToolSource: () => source,
		});
		try {
			const submission = await session.submit("call the echo tool");
			expect((await submission.wait()).text).toBe("the tool answered");
			expect(source.calls).toEqual([{ name: "echo", args: { text: "from the model" } }]);
			// The tool was offered to the model and its result came back in the next request.
			expect(seenContext).toContain('"name":"mcp__fake__echo"');
			expect(seenContext).toContain("echo: from the model");
		} finally {
			await session.close();
			expect(source.closed).toBe(true);
			await storage.close(BACKGROUND_CONTEXT);
			await store.close(BACKGROUND_CONTEXT);
			await rm(dir, { recursive: true, force: true });
			await rm(cwd, { recursive: true, force: true });
		}
	});

	it("opens a session even when a server cannot be listed, reporting the fault", async () => {
		const dir = await tempDir();
		const cwd = await tempDir();
		const store = await openStore(
			sqliteBackend(await openNodeSqliteDatabase(join(dir, "store.sqlite"))),
			BACKGROUND_CONTEXT,
		);
		const storage = await StoreStorage.open(store, "test.mcp-down", BACKGROUND_CONTEXT);
		const faux = fauxProvider();
		const models = createModels();
		models.setProvider(faux.provider);
		faux.setResponses([() => fauxAssistantMessage("still here")]);
		const reported: unknown[] = [];
		const session = await openDurableSession({
			storage,
			runId: "session-mcp-down",
			models,
			model: { provider: "faux", id: "faux-1" },
			cwd,
			mcpServers: [echoServer],
			createMcpToolSource: () => ({
				async listTools() {
					throw new Error("cannot connect");
				},
				async callTool() {
					throw new Error("cannot connect");
				},
			}),
			onReport: (fault) => reported.push(fault.error),
		});
		try {
			const submission = await session.submit("hello");
			expect((await submission.wait()).text).toBe("still here");
			expect(reported).toHaveLength(1);
		} finally {
			await session.close();
			await storage.close(BACKGROUND_CONTEXT);
			await store.close(BACKGROUND_CONTEXT);
			await rm(dir, { recursive: true, force: true });
			await rm(cwd, { recursive: true, force: true });
		}
	});
});
