import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readHooksConfig } from "../src/core/hooks/hook-config-reader.ts";
import { DefaultResourceLoader } from "../src/core/resource-loader.ts";

describe("Claude plugin package loading", () => {
	let tempDir: string;
	let agentDir: string;
	let cwd: string;
	let pluginDir: string;

	beforeEach(() => {
		tempDir = join(tmpdir(), `claude-plugin-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		agentDir = join(tempDir, "agent");
		cwd = join(tempDir, "project");
		pluginDir = join(tempDir, "plugins", "claude-demo");
		mkdirSync(agentDir, { recursive: true });
		mkdirSync(cwd, { recursive: true });
		mkdirSync(join(pluginDir, ".claude-plugin"), { recursive: true });
		mkdirSync(join(pluginDir, "skills", "demo-skill"), { recursive: true });
		mkdirSync(join(pluginDir, "commands"), { recursive: true });
		mkdirSync(join(pluginDir, "agents"), { recursive: true });
		mkdirSync(join(pluginDir, "hooks"), { recursive: true });
		writeFileSync(join(agentDir, "settings.json"), "{}");
		writeFileSync(
			join(pluginDir, ".claude-plugin", "plugin.json"),
			JSON.stringify({
				name: "claude-demo",
				description: "Claude plugin test fixture",
				version: "1.0.0",
			}),
		);
		writeFileSync(
			join(pluginDir, "skills", "demo-skill", "SKILL.md"),
			"---\nname: demo-skill\ndescription: Demo skill from a Claude plugin\n---\nUse this skill.\n",
		);
		writeFileSync(
			join(pluginDir, "commands", "review.md"),
			"---\ndescription: Review the current changes\n---\nReview $ARGUMENTS carefully.\n",
		);
		writeFileSync(
			join(pluginDir, "agents", "helper.md"),
			"---\nname: claude-helper\ndescription: Helper from a Claude plugin\n---\nYou help with reviews.\n",
		);
		writeFileSync(
			join(pluginDir, "hooks", "hooks.json"),
			JSON.stringify({
				hooks: {
					PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo plugin-hook" }] }],
				},
			}),
		);
		writeFileSync(
			join(pluginDir, ".mcp.json"),
			JSON.stringify({
				mcpServers: {
					"claude-demo-server": {
						command: "node",
						args: ["server.js"],
					},
				},
			}),
		);
		vi.stubEnv("HOME", tempDir);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		rmSync(tempDir, { recursive: true, force: true });
	});

	it("loads Claude skills, commands, agents, hooks and MCP servers as session resources", async () => {
		const loader = new DefaultResourceLoader({
			cwd,
			agentDir,
			additionalExtensionPaths: [pluginDir],
		});
		await loader.reload();

		expect(loader.getSkills().skills.some((skill) => skill.name === "demo-skill")).toBe(true);
		expect(loader.getPrompts().prompts.some((prompt) => prompt.name === "review")).toBe(true);
		expect(loader.getSubAgents().some((agent) => agent.agentType === "claude-helper")).toBe(true);

		const hookFiles = loader.getHookFiles();
		expect(hookFiles).toHaveLength(1);
		const hooks = readHooksConfig({ home: tempDir, cwd, additionalFiles: hookFiles });
		expect(hooks.PreToolUse?.[0]?.hooks?.[0]?.command).toBe("echo plugin-hook");

		const gate = loader.getMcpToolGate();
		expect(gate?.servers.some((server) => server.name === "claude-demo-server")).toBe(true);
	});
});
