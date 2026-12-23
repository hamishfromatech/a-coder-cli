import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
	CallToolRequestSchema,
	ListResourcesRequestSchema,
	ListToolsRequestSchema,
	ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ToolDefinition, ToolNamespace } from "../src/core/extensions/types.ts";
import { McpClient } from "../src/core/mcp/client.ts";
import { createMcpExtensionFactory, MAX_FIRST_CLASS_TOOLS } from "../src/core/mcp/inline-extension.ts";
import type { McpServerConfig } from "../src/core/mcp/types.ts";

const serverConfig: McpServerConfig = { name: "testsrv", transport: "stdio", commandOrUrl: "unused" };

/** Every fixture tool requires a `q` string so the empty-arguments fail-fast triggers. */
function makeMcpTool(name: string): { name: string; description: string; inputSchema: Record<string, unknown> } {
	return {
		name,
		description: `desc ${name}`,
		inputSchema: { type: "object", properties: { q: { type: "string" } }, required: ["q"] },
	};
}

interface FactoryFixture {
	registered: Map<string, ToolDefinition>;
	toolCalls: string[];
	clientTransport: ReturnType<typeof InMemoryTransport.createLinkedPair>[0];
	pendingNamespaces: Array<{ namespace: ToolNamespace; ready: Promise<unknown> }>;
}

/**
 * Build an in-memory MCP server exposing `toolCount` tools plus a factory
 * bound to it via the createClient test seam. Discovery runs in the
 * background; wait on `registered` in each test.
 */
async function setupFactory(toolCount: number, options: { structured?: boolean } = {}): Promise<FactoryFixture> {
	const injected = new Client({ name: "test-client", version: "1.0.0" }, { capabilities: {} });
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	const server = new Server({ name: "test-server", version: "1.0.0" }, { capabilities: { tools: {} } });
	const toolCalls: string[] = [];
	const outputSchema = { type: "object", properties: { files: { type: "number" } }, required: ["files"] };
	server.setRequestHandler(ListToolsRequestSchema, async () => ({
		tools: Array.from({ length: toolCount }, (_, i) => ({
			...makeMcpTool(`t${i + 1}`),
			...(options.structured ? { outputSchema } : {}),
			annotations: { readOnlyHint: true },
		})),
	}));
	server.setRequestHandler(CallToolRequestSchema, async (request) => {
		toolCalls.push(request.params.name);
		return {
			content: [{ type: "text", text: `ran ${request.params.name}` }],
			...(options.structured ? { structuredContent: { files: 1 } } : {}),
		};
	});
	await server.connect(serverTransport);

	const mc = new McpClient(serverConfig, { client: injected, transport: clientTransport });
	const registered = new Map<string, ToolDefinition>();
	const pendingNamespaces: FactoryFixture["pendingNamespaces"] = [];
	const pi = {
		registerTool: (tool: ToolDefinition): void => {
			registered.set(tool.name, tool);
		},
		registerPendingNamespace: (namespace: ToolNamespace, ready: Promise<unknown>): void => {
			pendingNamespaces.push({ namespace, ready });
		},
		on: () => {},
	};
	const factory = createMcpExtensionFactory({
		servers: [serverConfig],
		createClient: () => mc,
	});
	await factory(pi as unknown as Parameters<typeof factory>[0]);
	return { registered, toolCalls, clientTransport, pendingNamespaces };
}

const emptyCtx = {} as never;

function callStub(stub: ToolDefinition, params: unknown): Promise<unknown> {
	return stub.execute("id", params as never, undefined, undefined, emptyCtx);
}

function callToolToolDefinition(tool: ToolDefinition, params: unknown): Promise<unknown> {
	return tool.execute("id", params as never, undefined, undefined, emptyCtx);
}

describe("MCP resource tools", () => {
	it("lists resources across servers and reads one by uri", async () => {
		const injected = new Client({ name: "test-client", version: "1.0.0" }, { capabilities: {} });
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		const server = new Server(
			{ name: "test-server", version: "1.0.0" },
			{ capabilities: { tools: {}, resources: {} } },
		);
		server.setRequestHandler(ListResourcesRequestSchema, async () => ({
			resources: [{ uri: "file:///a.txt", name: "A", description: "File A", mimeType: "text/plain" }],
		}));
		server.setRequestHandler(ReadResourceRequestSchema, async (request) => ({
			contents: [{ uri: request.params.uri, text: "contents of A", mimeType: "text/plain" }],
		}));
		await server.connect(serverTransport);
		const mc = new McpClient(serverConfig, { client: injected, transport: clientTransport });

		const registered = new Map<string, ToolDefinition>();
		const pi = {
			registerTool: (tool: ToolDefinition): void => {
				registered.set(tool.name, tool);
			},
			on: () => {},
		};
		await createMcpExtensionFactory({
			servers: [serverConfig],
			createClient: () => mc,
		})(pi as unknown as Parameters<ReturnType<typeof createMcpExtensionFactory>>[0]);

		const listTool = registered.get("mcp_list_resources");
		const readTool = registered.get("mcp_read_resource");
		expect(listTool).toBeDefined();
		expect(readTool).toBeDefined();

		const listed = (await callToolToolDefinition(listTool as ToolDefinition, {})) as {
			content: { type: string; text: string }[];
		};
		expect(listed.content[0]?.text).toContain("[testsrv] A: file:///a.txt (text/plain) — File A");

		const read = (await callToolToolDefinition(readTool as ToolDefinition, {
			server: "testsrv",
			uri: "file:///a.txt",
		})) as { content: { type: string; text: string }[] };
		expect(read.content[0]?.text).toContain("contents of A");

		await expect(
			callToolToolDefinition(readTool as ToolDefinition, { server: "unknown", uri: "x" }),
		).resolves.toMatchObject({ details: { error: "unknown-server" } });

		await mc.close();
	});
});

describe("MCP image results", () => {
	async function setupImageServer(): Promise<Map<string, ToolDefinition>> {
		const injected = new Client({ name: "test-client", version: "1.0.0" }, { capabilities: {} });
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		const server = new Server(
			{ name: "test-server", version: "1.0.0" },
			{ capabilities: { tools: {}, resources: {} } },
		);
		server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [makeMcpTool("shot")] }));
		server.setRequestHandler(CallToolRequestSchema, async () => ({
			content: [
				{ type: "text", text: "screenshot" },
				{ type: "image", data: "aGVsbG8=", mimeType: "image/png" },
			],
		}));
		server.setRequestHandler(ListResourcesRequestSchema, async () => ({ resources: [] }));
		server.setRequestHandler(ReadResourceRequestSchema, async () => ({
			contents: [{ uri: "file:///a.png", mimeType: "image/png", blob: "aGVsbG8=" }],
		}));
		await server.connect(serverTransport);
		const mc = new McpClient(serverConfig, { client: injected, transport: clientTransport });
		const registered = new Map<string, ToolDefinition>();
		const pi = {
			registerTool: (tool: ToolDefinition): void => {
				registered.set(tool.name, tool);
			},
			on: () => {},
		};
		await createMcpExtensionFactory({ servers: [serverConfig], createClient: () => mc })(
			pi as unknown as Parameters<ReturnType<typeof createMcpExtensionFactory>>[0],
		);
		await vi.waitFor(() => expect(registered.has("mcp__testsrv__shot")).toBe(true));
		return registered;
	}

	it("keeps image blocks from a tool result and strips their base64 from details", async () => {
		const registered = await setupImageServer();
		const call = registered.get("mcp__testsrv__shot") as ToolDefinition;
		const result = (await callToolToolDefinition(call, { q: "x" })) as {
			content: Array<{ type: string; data?: string; mimeType?: string; text?: string }>;
			details: unknown;
		};
		expect(result.content[0]).toEqual({ type: "text", text: "screenshot" });
		expect(result.content[1]).toEqual({ type: "image", data: "aGVsbG8=", mimeType: "image/png" });
		expect(JSON.stringify(result.details)).not.toContain("aGVsbG8=");
	});

	it("keeps an image resource as an image block", async () => {
		const registered = await setupImageServer();
		const read = registered.get("mcp_read_resource") as ToolDefinition;
		const result = (await callToolToolDefinition(read, { server: "testsrv", uri: "file:///a.png" })) as {
			content: Array<{ type: string; data?: string; mimeType?: string; text?: string }>;
		};
		expect(result.content[0]).toEqual({ type: "text", text: "[image: image/png] file:///a.png" });
		expect(result.content[1]).toEqual({ type: "image", data: "aGVsbG8=", mimeType: "image/png" });
	});
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("MCP extension registration", () => {
	it("registers only first-class tools (no stub) for a server within the tool budget", async () => {
		const { registered } = await setupFactory(2);
		await vi.waitFor(() => expect(registered.size).toBe(4)); // 2 first-class + 2 resource tools
		expect(registered.has("mcp__testsrv__t1")).toBe(true);
		expect(registered.has("mcp__testsrv__t2")).toBe(true);
		expect(registered.has("mcp_testsrv")).toBe(false);
	});

	it("registers only the gateway stub for a server above the tool budget", async () => {
		const { registered } = await setupFactory(MAX_FIRST_CLASS_TOOLS + 1);
		await vi.waitFor(() => expect(registered.has("mcp_testsrv")).toBe(true));
		expect(registered.size).toBe(3); // stub + 2 resource tools
		expect(registered.has("mcp__testsrv__t1")).toBe(false);
	});
});

describe("gateway stub", () => {
	async function setupStub(): Promise<FactoryFixture & { stub: ToolDefinition }> {
		const fixture = await setupFactory(MAX_FIRST_CLASS_TOOLS + 1);
		await vi.waitFor(() => expect(fixture.registered.has("mcp_testsrv")).toBe(true));
		return { ...fixture, stub: fixture.registered.get("mcp_testsrv") as ToolDefinition };
	}

	it("executes the server tool when arguments match its schema", async () => {
		const { stub, toolCalls } = await setupStub();
		const result = (await callStub(stub, { tool: "t2", arguments: { q: "x" } })) as {
			content: { type: string; text: string }[];
		};
		expect(result.content).toEqual([{ type: "text", text: "ran t2" }]);
		expect(toolCalls).toEqual(["t2"]);
	});

	it("fails fast with the input schema when arguments are omitted", async () => {
		const { stub, toolCalls } = await setupStub();
		await expect(callStub(stub, { tool: "t1" })).rejects.toThrow(/Required properties: q[\s\S]*"required"[\s\S]*"q"/);
		expect(toolCalls).toHaveLength(0);
	});

	it("fails fast with the input schema when arguments are empty", async () => {
		const { stub, toolCalls } = await setupStub();
		await expect(callStub(stub, { tool: "t1", arguments: {} })).rejects.toThrow(
			/requires arguments but none were provided/,
		);
		expect(toolCalls).toHaveLength(0);
	});

	it("lists available tool names when called with an unknown tool", async () => {
		const { stub } = await setupStub();
		const result = (await callStub(stub, { tool: "nope" })) as { content: { type: string; text: string }[] };
		const text = result.content[0]?.type === "text" ? result.content[0].text : "";
		expect(text).toContain('Tool "nope" not found');
		expect(text).toContain("Available: t1");
	});
});

describe("MCP tools in codemode", () => {
	it("puts first-class tools in the server's namespace and passes annotations and output schema", async () => {
		const { registered, pendingNamespaces } = await setupFactory(1, { structured: true });
		await vi.waitFor(() => expect(registered.has("mcp__testsrv__t1")).toBe(true));
		const tool = registered.get("mcp__testsrv__t1")!;
		expect(tool.namespace).toEqual({ name: "mcp__testsrv", aliases: ["testsrv"] });
		expect(tool.annotations).toEqual({ readOnlyHint: true });
		expect(tool.outputSchema).toMatchObject({ type: "object", properties: { files: { type: "number" } } });
		expect(pendingNamespaces).toHaveLength(1);
		expect(pendingNamespaces[0]?.namespace.name).toBe("mcp__testsrv");
		await expect(pendingNamespaces[0]?.ready).resolves.toBeUndefined();
	});

	it("returns the server's structuredContent to programmatic callers", async () => {
		const { registered } = await setupFactory(1, { structured: true });
		await vi.waitFor(() => expect(registered.has("mcp__testsrv__t1")).toBe(true));
		const result = (await registered
			.get("mcp__testsrv__t1")!
			.execute("id", { q: "x" } as never, undefined, undefined, emptyCtx)) as {
			structuredContent?: unknown;
		};
		expect(result.structuredContent).toEqual({ files: 1 });
	});
});
