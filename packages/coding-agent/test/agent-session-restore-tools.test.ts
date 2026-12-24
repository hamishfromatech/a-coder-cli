import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Tool } from "@earendil-works/pi-ai";
import { getModel } from "@earendil-works/pi-ai/compat";
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DefaultResourceLoader } from "../src/core/resource-loader.ts";
import { createAgentSession } from "../src/core/sdk.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";

function declaration(name: string): Tool {
	return { name, description: `${name} tool`, parameters: Type.Object({}) as unknown as Tool["parameters"] };
}

describe("AgentSession transcript tool restore", () => {
	let tempDir: string;
	let agentDir: string;

	beforeEach(() => {
		tempDir = join(tmpdir(), `pi-restore-tools-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		agentDir = join(tempDir, "agent");
		mkdirSync(agentDir, { recursive: true });
		writeFileSync(join(agentDir, "settings.json"), "{}");
	});

	afterEach(() => {
		if (tempDir && existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true });
	});

	it("restores the active tools declared by the transcript on resume and applies +name/-name modifiers", async () => {
		const settingsManager = SettingsManager.create(tempDir, agentDir);
		const sessionManager = SessionManager.inMemory();
		sessionManager.appendMessage({
			role: "system",
			content: "",
			toolsAdded: [declaration("read"), declaration("edit")],
			toolsRemoved: [{ name: "bash" }],
			timestamp: 1,
		});
		sessionManager.appendMessage({
			role: "user",
			content: [{ type: "text", text: "earlier prompt" }],
			timestamp: 2,
		});
		const resourceLoader = new DefaultResourceLoader({ cwd: tempDir, agentDir, settingsManager });
		await resourceLoader.reload();
		const model = getModel("anthropic", "claude-sonnet-4-6")!;

		const { session } = await createAgentSession({
			cwd: tempDir,
			agentDir,
			model,
			settingsManager,
			sessionManager,
			resourceLoader,
		});
		expect(session.getActiveToolNames()).toContain("read");
		expect(session.getActiveToolNames()).toContain("edit");
		expect(session.getActiveToolNames()).not.toContain("bash");
		session.dispose();

		// Modifiers apply to the restored loadout, not the default tool selection.
		const modifiedManager = SessionManager.inMemory();
		modifiedManager.appendMessage({
			role: "system",
			content: "",
			toolsAdded: [declaration("read"), declaration("edit")],
			timestamp: 1,
		});
		const resourceLoader2 = new DefaultResourceLoader({ cwd: tempDir, agentDir, settingsManager });
		await resourceLoader2.reload();
		const { session: modified } = await createAgentSession({
			cwd: tempDir,
			agentDir,
			model,
			settingsManager,
			sessionManager: modifiedManager,
			resourceLoader: resourceLoader2,
			tools: ["-edit", "+write"],
		});
		expect(modified.getActiveToolNames()).toContain("read");
		expect(modified.getActiveToolNames()).toContain("write");
		expect(modified.getActiveToolNames()).not.toContain("edit");
		expect(modified.getActiveToolNames()).not.toContain("bash");
		modified.dispose();
	});

	it("keeps restored tools pending until a late-registering tool (e.g. MCP) appears", async () => {
		const settingsManager = SettingsManager.create(tempDir, agentDir);
		const sessionManager = SessionManager.inMemory();
		sessionManager.appendMessage({
			role: "system",
			content: "",
			toolsAdded: [declaration("read"), declaration("mcp__docs__search")],
			timestamp: 1,
		});
		const resourceLoader = new DefaultResourceLoader({
			cwd: tempDir,
			agentDir,
			settingsManager,
			extensionFactories: [
				(pi) => {
					pi.on("session_start", () => {
						pi.registerTool({
							name: "mcp__docs__search",
							label: "Docs search",
							description: "Search the docs",
							parameters: Type.Object({ query: Type.String() }),
							execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
						});
					});
				},
			],
		});
		await resourceLoader.reload();
		const model = getModel("anthropic", "claude-sonnet-4-6")!;
		const { session } = await createAgentSession({
			cwd: tempDir,
			agentDir,
			model,
			settingsManager,
			sessionManager,
			resourceLoader,
		});
		await session.bindExtensions({});
		expect(session.getActiveToolNames()).toContain("read");
		expect(session.getActiveToolNames()).toContain("mcp__docs__search");
		session.dispose();
	});

	it("restores the loadout of the branch navigated to with /tree", async () => {
		const settingsManager = SettingsManager.create(tempDir, agentDir);
		const sessionManager = SessionManager.inMemory();
		sessionManager.appendMessage({
			role: "system",
			content: "",
			toolsAdded: [declaration("read"), declaration("edit")],
			timestamp: 1,
		});
		const firstUser = sessionManager.appendMessage({
			role: "user",
			content: [{ type: "text", text: "first branch" }],
			timestamp: 2,
		});
		const resourceLoader = new DefaultResourceLoader({ cwd: tempDir, agentDir, settingsManager });
		await resourceLoader.reload();
		const model = getModel("anthropic", "claude-sonnet-4-6")!;
		const { session } = await createAgentSession({
			cwd: tempDir,
			agentDir,
			model,
			settingsManager,
			sessionManager,
			resourceLoader,
		});
		expect(session.getActiveToolNames()).toContain("read");
		expect(session.getActiveToolNames()).toContain("edit");

		// A later system patch swaps edit for bash on the current branch.
		sessionManager.appendMessage({
			role: "system",
			content: "",
			toolsAdded: [declaration("bash")],
			toolsRemoved: [{ name: "edit" }],
			timestamp: 3,
		});
		sessionManager.appendMessage({
			role: "user",
			content: [{ type: "text", text: "second branch" }],
			timestamp: 4,
		});
		await session.navigateTree(firstUser, { summarize: false });
		expect(session.getActiveToolNames()).toContain("read");
		expect(session.getActiveToolNames()).toContain("edit");
		expect(session.getActiveToolNames()).not.toContain("bash");
		session.dispose();
	});
});
