import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { CallToolRequestSchema, type JSONRPCMessage, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
	McpClient,
	type McpDiscoveredTool,
	resolveEnvPlaceholders,
	resolveHeaderPlaceholders,
} from "../src/core/mcp/client.ts";
import {
	firstClassToolName,
	formatMcpResourceResult,
	formatMcpResult,
	MAX_FIRST_CLASS_TOOLS,
	mcpResourceContent,
	mcpResourceDetails,
	mcpResultContent,
	mcpResultDetails,
} from "../src/core/mcp/inline-extension.ts";
import type { McpServerConfig } from "../src/core/mcp/types.ts";

const config: McpServerConfig = { name: "test", transport: "stdio", commandOrUrl: "unused" };

function makeTool(name: string): { name: string; inputSchema: Record<string, unknown> } {
	return { name, inputSchema: { type: "object", properties: {} } };
}

interface LinkedFixture {
	mc: McpClient;
	server: Server;
	serverTransport: InMemoryTransport;
	clientTransport: InMemoryTransport;
	injected: Client;
}

/** Client + in-memory server pair. connect() is NOT called; tests decide when. */
async function createLinked(): Promise<LinkedFixture> {
	const injected = new Client({ name: "test-client", version: "1.0.0" }, { capabilities: {} });
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	const server = new Server({ name: "test-server", version: "1.0.0" }, { capabilities: { tools: {} } });
	const mc = new McpClient(config, { client: injected, transport: clientTransport });
	await server.connect(serverTransport);
	return { mc, server, serverTransport, clientTransport, injected };
}

const originalAgentDir = process.env.A_CODER_CLI_CODING_AGENT_DIR;
const testAgentDirs: string[] = [];

afterEach(() => {
	vi.restoreAllMocks();
	if (originalAgentDir === undefined) delete process.env.A_CODER_CLI_CODING_AGENT_DIR;
	else process.env.A_CODER_CLI_CODING_AGENT_DIR = originalAgentDir;
	for (const dir of testAgentDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function useTempAgentDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "mcp-agent-"));
	testAgentDirs.push(dir);
	process.env.A_CODER_CLI_CODING_AGENT_DIR = dir;
	return dir;
}

describe("McpClient", () => {
	it("aggregates paginated listTools results", async () => {
		const { mc, server } = await createLinked();
		server.setRequestHandler(ListToolsRequestSchema, async (request) => {
			if (!request.params?.cursor) {
				return { tools: [makeTool("a")], nextCursor: "page-2" };
			}
			return { tools: [makeTool("b"), makeTool("c")] };
		});
		await mc.connect();
		const tools = await mc.listTools();
		expect(tools.map((t) => t.name)).toEqual(["a", "b", "c"]);
		await mc.close();
	});

	it("stops paginating after the safety cap even if the server keeps returning cursors", async () => {
		const { mc, server } = await createLinked();
		let calls = 0;
		server.setRequestHandler(ListToolsRequestSchema, async () => {
			calls++;
			return { tools: [makeTool(`t${calls}`)], nextCursor: `page-${calls}` };
		});
		await mc.connect();
		const tools = await mc.listTools();
		expect(calls).toBeLessThanOrEqual(64);
		expect(tools).toHaveLength(calls);
		await mc.close();
	});

	it("returns raw callTool results including isError flags", async () => {
		const { mc, server } = await createLinked();
		server.setRequestHandler(CallToolRequestSchema, async (request) => {
			if (request.params.name === "fail") {
				return { content: [{ type: "text", text: "boom" }], isError: true };
			}
			return { content: [{ type: "text", text: "ok" }] };
		});
		await mc.connect();
		const result = await mc.callTool("fail", {});
		expect(result.isError).toBe(true);
		expect(result.content).toEqual([{ type: "text", text: "boom" }]);
		const ok = await mc.callTool("succeed", {});
		expect(ok.isError).toBeUndefined();
		await mc.close();
	});

	it("opts into and forwards MCP progress notifications", async () => {
		const { mc, server } = await createLinked();
		server.setRequestHandler(CallToolRequestSchema, async (request) => {
			const token = request.params._meta?.progressToken;
			if (token !== undefined) {
				await server.notification({
					method: "notifications/progress",
					params: { progressToken: token, progress: 2, total: 4, message: "halfway" },
				});
			}
			return { content: [{ type: "text", text: "ok" }] };
		});
		await mc.connect();
		const progress: Array<{ progress: number; total?: number; message?: string }> = [];
		const result = await mc.callTool("work", {}, { onProgress: (update) => progress.push(update) });
		expect(result.content).toEqual([{ type: "text", text: "ok" }]);
		expect(progress).toEqual([{ progress: 2, total: 4, message: "halfway" }]);
		await mc.close();
	});

	it("propagates abort signals to in-flight calls", async () => {
		const { mc, server } = await createLinked();
		let release: (() => void) | undefined;
		server.setRequestHandler(CallToolRequestSchema, async () => {
			await new Promise<void>((resolve) => {
				release = resolve;
			});
			return { content: [] };
		});
		await mc.connect();
		const controller = new AbortController();
		const pending = mc.callTool("slow", {}, { signal: controller.signal });
		await vi.waitFor(() => expect(release).toBeDefined());
		controller.abort();
		await expect(pending).rejects.toThrow();
		release?.();
		await mc.close();
	});

	it("flags disconnection when the server transport dies", async () => {
		const { mc, serverTransport } = await createLinked();
		const onDisconnected = vi.fn();
		mc.onDisconnected = onDisconnected;
		await mc.connect();
		expect(mc.connected).toBe(true);
		await serverTransport.close();
		await vi.waitFor(() => expect(onDisconnected).toHaveBeenCalled());
		expect(mc.connected).toBe(false);
		expect(onDisconnected.mock.calls[0]?.[0]).toBeUndefined();
	});

	it("reports the transport error through onDisconnected when available", async () => {
		const { mc, clientTransport, serverTransport } = await createLinked();
		const onDisconnected = vi.fn();
		mc.onDisconnected = onDisconnected;
		await mc.connect();
		// Simulate a transport-level error (e.g. stdio crash detail) followed by close.
		clientTransport.onerror?.(new Error("process exited with code 1"));
		await serverTransport.close();
		await vi.waitFor(() => expect(onDisconnected).toHaveBeenCalled());
		expect(onDisconnected.mock.calls[0]?.[0]?.message).toBe("process exited with code 1");
	});

	it("does not report disconnection for a deliberate close()", async () => {
		const { mc } = await createLinked();
		const onDisconnected = vi.fn();
		mc.onDisconnected = onDisconnected;
		await mc.connect();
		await mc.close();
		expect(mc.connected).toBe(false);
		expect(onDisconnected).not.toHaveBeenCalled();
	});

	it("shares a single handshake across concurrent connect() calls", async () => {
		const { mc, injected } = await createLinked();
		const connectSpy = vi.spyOn(injected, "connect");
		await Promise.all([mc.connect(), mc.connect(), mc.connect()]);
		expect(connectSpy).toHaveBeenCalledTimes(1);
		expect(mc.connected).toBe(true);
		await mc.close();
	});

	it("rejects connect() when the transport is dead and stays disconnected", async () => {
		const { mc, serverTransport } = await createLinked();
		await serverTransport.close();
		await expect(mc.connect()).rejects.toThrow();
		expect(mc.connected).toBe(false);
	});

	it("rejects listTools/callTool before connect", async () => {
		const { mc } = await createLinked();
		await expect(mc.listTools()).rejects.toThrow("not connected");
		await expect(mc.callTool("x", {})).rejects.toThrow("not connected");
	});

	it("notifies onToolsChanged when the server sends tools/list_changed", async () => {
		const { mc, server } = await createLinked();
		const onToolsChanged = vi.fn();
		mc.onToolsChanged = onToolsChanged;
		await mc.connect();
		await server.notification({ method: "notifications/tools/list_changed", params: {} });
		await vi.waitFor(() => expect(onToolsChanged).toHaveBeenCalled());
		await mc.close();
	});

	describe("connect timeout", () => {
		class HangingTransport implements Transport {
			onclose?: () => void;
			onerror?: (error: Error) => void;
			onmessage?: (message: JSONRPCMessage) => void;
			async start(): Promise<void> {
				return new Promise(() => {});
			}
			async send(): Promise<void> {}
			async close(): Promise<void> {
				this.onclose?.();
			}
		}

		function withConnectTimeout(value: string): void {
			process.env.A_CODER_CLI_MCP_CONNECT_TIMEOUT = value;
		}

		function clearConnectTimeout(): void {
			delete process.env.A_CODER_CLI_MCP_CONNECT_TIMEOUT;
			delete process.env.MCP_CONNECT_TIMEOUT;
		}

		it("fails connect() after the configured timeout when the handshake hangs", async () => {
			withConnectTimeout("50");
			try {
				const mc = new McpClient(config, { transport: new HangingTransport() });
				await expect(mc.connect()).rejects.toThrow(/connection timed out after 50ms/);
				expect(mc.connected).toBe(false);
			} finally {
				clearConnectTimeout();
			}
		});

		it("attaches the server stderr tail to timeout errors and inherits the parent env", async () => {
			useTempAgentDir();
			withConnectTimeout("400");
			const mc = new McpClient({
				name: "noisy",
				transport: "stdio",
				commandOrUrl: process.execPath,
				args: [
					"-e",
					"process.stderr.write('my-var=' + (process.env.MCP_TEST_TOKEN ?? 'missing') + '\\n');setInterval(() => {}, 1000)",
				],
				env: { MCP_TEST_TOKEN: "inherited-merge" },
			});
			try {
				await expect(mc.connect()).rejects.toThrow(/timed out after 400ms[\s\S]*my-var=inherited-merge/s);
			} finally {
				clearConnectTimeout();
				await mc.close();
			}
		}, 10_000);

		it("captures stdio stderr to the MCP log instead of the terminal", async () => {
			withConnectTimeout("400");
			const agentDir = useTempAgentDir();
			const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
			const mc = new McpClient({
				name: "noisy",
				transport: "stdio",
				commandOrUrl: process.execPath,
				args: ["-e", "process.stderr.write('leak-test\\n');setInterval(() => {}, 1000)"],
			});
			try {
				await expect(mc.connect()).rejects.toThrow(/timed out after 400ms/);
				const logPath = join(agentDir, "logs", "mcp", "noisy.log");
				await vi.waitFor(() => {
					expect(existsSync(logPath)).toBe(true);
					expect(readFileSync(logPath, "utf8")).toContain("leak-test");
				});
				expect(write).not.toHaveBeenCalled();
			} finally {
				clearConnectTimeout();
				await mc.close();
			}
		}, 10_000);
	});
});

describe("resolveHeaderPlaceholders", () => {
	const withEnv = async (vars: Record<string, string | undefined>, fn: () => void | Promise<void>): Promise<void> => {
		const saved: Record<string, string | undefined> = {};
		for (const [k, v] of Object.entries(vars)) {
			saved[k] = process.env[k];
			if (v === undefined) delete process.env[k];
			else process.env[k] = v;
		}
		try {
			await fn();
		} finally {
			for (const [k, v] of Object.entries(saved)) {
				if (v === undefined) delete process.env[k];
				else process.env[k] = v;
			}
		}
	};

	// Placeholder literals built at runtime: the linter flags `${...}` inside
	// string literals, and the literal IS the shape under test here.
	const PH = (name: string): string => ["$", "{", name, "}"].join("");

	it("passes literal values through untouched", () => {
		expect(resolveHeaderPlaceholders({ Authorization: "Bearer ck_live_key" })).toEqual({
			Authorization: "Bearer ck_live_key",
		});
	});

	it("expands a full placeholder from the environment", async () => {
		await withEnv({ COMPOSIO_API_KEY: "ck_from_env" }, () => {
			expect(resolveHeaderPlaceholders({ "x-consumer-api-key": PH("COMPOSIO_API_KEY") })).toEqual({
				"x-consumer-api-key": "ck_from_env",
			});
		});
	});

	it("drops an unresolvable placeholder instead of sending it literal", async () => {
		await withEnv({ MCP_MISSING_VAR_TEST: undefined }, () => {
			expect(resolveHeaderPlaceholders({ "x-key": PH("MCP_MISSING_VAR_TEST") })).toBeUndefined();
			expect(resolveHeaderPlaceholders({ "x-key": PH("MCP_MISSING_VAR_TEST"), "x-other": "v" })).toEqual({
				"x-other": "v",
			});
		});
	});

	it("does not interpolate partial placeholders", async () => {
		await withEnv({ MCP_PARTIAL_VAR_TEST: "x" }, () => {
			expect(resolveHeaderPlaceholders({ "x-key": `prefix ${PH("MCP_PARTIAL_VAR_TEST")} suffix` })).toEqual({
				"x-key": `prefix ${PH("MCP_PARTIAL_VAR_TEST")} suffix`,
			});
		});
	});

	it("returns undefined for absent headers", () => {
		expect(resolveHeaderPlaceholders(undefined)).toBeUndefined();
		expect(resolveHeaderPlaceholders({})).toBeUndefined();
	});
});

describe("resolveEnvPlaceholders", () => {
	const PH = (name: string): string => ["$", "{", name, "}"].join("");

	it("expands stdio environment placeholders and drops missing variables", () => {
		const previous = process.env.MCP_TEST_FIGMA_KEY;
		process.env.MCP_TEST_FIGMA_KEY = "figd_from_env";
		try {
			expect(resolveEnvPlaceholders({ FIGMA_API_KEY: PH("MCP_TEST_FIGMA_KEY") })).toEqual({
				FIGMA_API_KEY: "figd_from_env",
			});
			expect(
				resolveEnvPlaceholders({
					FIGMA_API_KEY: PH("MCP_TEST_MISSING_KEY"),
					GODOT_PATH: "/Applications/Godot.app",
				}),
			).toEqual({ GODOT_PATH: "/Applications/Godot.app" });
		} finally {
			if (previous === undefined) delete process.env.MCP_TEST_FIGMA_KEY;
			else process.env.MCP_TEST_FIGMA_KEY = previous;
		}
	});

	it("returns undefined when there is nothing to pass", () => {
		expect(resolveEnvPlaceholders(undefined)).toBeUndefined();
		expect(resolveEnvPlaceholders({})).toBeUndefined();
	});
});

describe("formatMcpResult", () => {
	it("joins text blocks and placeholders for non-text blocks", () => {
		expect(
			formatMcpResult({
				content: [
					{ type: "text", text: "line1" },
					{ type: "image", data: "…", mimeType: "image/png" },
					{ type: "text", text: "line2" },
				],
			}),
		).toBe("line1\n[image: image/png]\nline2");
	});

	it("falls back to structuredContent when there are no content blocks", () => {
		expect(formatMcpResult({ content: [], structuredContent: { total: 42 } })).toBe('{\n  "total": 42\n}');
	});

	it("extracts embedded text resources", () => {
		expect(
			formatMcpResult({
				content: [{ type: "resource", resource: { uri: "file:///a.txt", text: "contents" } }],
			}),
		).toBe("contents");
	});

	it("returns empty string for empty content", () => {
		expect(formatMcpResult({ content: [] })).toBe("");
	});
});

describe("MCP result content", () => {
	const image = { type: "image" as const, data: "aGVsbG8=", mimeType: "image/png" };

	it("keeps a text-only tool result as one text block", () => {
		expect(mcpResultContent({ content: [{ type: "text", text: "hello" }] })).toEqual([
			{ type: "text", text: "hello" },
		]);
	});

	it("preserves image blocks alongside text, in order", () => {
		expect(
			mcpResultContent({
				content: [{ type: "text", text: "screenshot" }, image, { type: "text", text: "done" }],
			}),
		).toEqual([
			{ type: "text", text: "screenshot" },
			{ type: "image", data: "aGVsbG8=", mimeType: "image/png" },
			{ type: "text", text: "done" },
		]);
	});

	it("turns an embedded image resource into an image block", () => {
		expect(
			mcpResultContent({
				content: [
					{ type: "resource", resource: { uri: "file:///shot.png", mimeType: "image/png", blob: "aGVsbG8=" } },
				],
			}),
		).toEqual([
			{ type: "text", text: "[image: image/png] file:///shot.png" },
			{ type: "image", data: "aGVsbG8=", mimeType: "image/png" },
		]);
	});

	it("strips image payloads from details", () => {
		const result = mcpResultDetails({ content: [{ type: "text", text: "x" }, image] }) as {
			content: Array<Record<string, unknown>>;
		};
		expect(result.content[1]).toEqual({ type: "image", mimeType: "image/png", bytes: 5 });
		expect(JSON.stringify(result)).not.toContain("aGVsbG8=");
	});

	it("keeps a text-only resource read as its existing text block", () => {
		const result = { contents: [{ uri: "file:///a.txt", mimeType: "text/plain", text: "contents" }] };
		expect(mcpResourceContent(result)).toEqual([{ type: "text", text: formatMcpResourceResult(result) }]);
	});

	it("renders an image resource as a text header plus an image block", () => {
		const result = { contents: [{ uri: "file:///a.png", mimeType: "image/png", blob: "aGVsbG8=" }] };
		expect(mcpResourceContent(result)).toEqual([
			{ type: "text", text: "[image: image/png] file:///a.png" },
			{ type: "image", data: "aGVsbG8=", mimeType: "image/png" },
		]);
		expect(mcpResourceDetails(result)).toMatchObject({
			contents: [{ uri: "file:///a.png", mimeType: "image/png", bytes: 5 }],
		});
	});
});

describe("tool mapping", () => {
	it("keeps schema and description from the server tool", async () => {
		const { mc, server } = await createLinked();
		server.setRequestHandler(ListToolsRequestSchema, async () => ({
			tools: [
				{
					name: "grep",
					description: "Search files",
					inputSchema: { type: "object", properties: { q: { type: "string" } }, required: ["q"] },
				},
			],
		}));
		await mc.connect();
		const tools: McpDiscoveredTool[] = await mc.listTools();
		expect(tools[0]).toEqual({
			serverName: "test",
			name: "grep",
			description: "Search files",
			inputSchema: { type: "object", properties: { q: { type: "string" } }, required: ["q"] },
		});
		await mc.close();
	});
});

describe("firstClassToolName", () => {
	it("builds mcp__server__tool names", () => {
		expect(firstClassToolName("chrome-devtools", "navigate_page")).toBe("mcp__chrome-devtools__navigate_page");
	});

	it("sanitizes characters providers reject", () => {
		expect(firstClassToolName("my server", "tool.variant")).toBe("mcp__my_server__tool_variant");
		expect(firstClassToolName("srv", "")).toBe("mcp__srv__tool");
	});

	it("caps the composite name at 128 chars", () => {
		const name = firstClassToolName("s", "x".repeat(200));
		expect(name.length).toBe(128);
		expect(name.startsWith("mcp__s__")).toBe(true);
	});

	it("cap constant keeps aggregator servers on the stub path", () => {
		expect(MAX_FIRST_CLASS_TOOLS).toBeGreaterThan(0);
	});
});

describe("McpClient roots capability", () => {
	it("advertises the roots capability and answers roots/list with the configured roots", async () => {
		const dir = mkdtempSync(join(tmpdir(), "mcp-roots-"));
		try {
			const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
			const server = new Server({ name: "test-server", version: "1.0.0" }, { capabilities: {} });
			const mc = new McpClient(config, {
				transport: clientTransport,
				workspaceRoots: [dir],
			});
			await server.connect(serverTransport);
			await mc.connect();

			const result = await server.request({ method: "roots/list" }, z.object({ roots: z.array(z.any()) }));
			expect(result.roots).toHaveLength(1);
			expect(result.roots[0].uri).toBe(pathToFileURL(dir).href);
			expect(result.roots[0].name).toBe(dir.split("/").filter(Boolean).pop());
			await mc.close();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("defaults the reported root to the process working directory", async () => {
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		const server = new Server({ name: "test-server", version: "1.0.0" }, { capabilities: {} });
		const mc = new McpClient(config, { transport: clientTransport });
		await server.connect(serverTransport);
		await mc.connect();

		const result = await server.request({ method: "roots/list" }, z.object({ roots: z.array(z.any()) }));
		expect(result.roots).toHaveLength(1);
		expect(result.roots[0].uri).toBe(pathToFileURL(process.cwd()).href);
		await mc.close();
	});
});
