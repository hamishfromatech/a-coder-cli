import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { stripBom } from "../utils/text.ts";

export interface PiManifest {
	extensions?: string[];
	skills?: string[];
	prompts?: string[];
	themes?: string[];
	/** Script-based dynamic workflows (A-Coder extension of the manifest contract). */
	workflows?: string[];
	/** Sub-agent definitions (Claude plugin `agents` directory / markdown files). */
	agents?: string[];
	/** Claude-compatible hook configuration JSON files. */
	hooks?: string[];
	/** MCP server configuration JSON files (Claude `.mcp.json` shape). */
	mcpServers?: string[];
}

const RESOURCE_FIELDS = [
	"extensions",
	"skills",
	"prompts",
	"themes",
	"workflows",
	"agents",
	"hooks",
	"mcpServers",
] as const;

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringArray(value: unknown): string[] | undefined {
	if (typeof value === "string" && value.trim() !== "") return [value.trim()];
	if (Array.isArray(value) && value.every((entry) => typeof entry === "string")) {
		const entries = value.filter((entry) => entry.trim() !== "").map((entry) => entry.trim());
		return entries.length > 0 ? entries : undefined;
	}
	return undefined;
}

function readJson(path: string): unknown {
	if (!existsSync(path)) return undefined;
	try {
		return JSON.parse(stripBom(readFileSync(path, "utf-8")));
	} catch {
		return undefined;
	}
}

function readClaudeManifest(pluginRoot: string): PiManifest | null {
	const manifest = readJson(join(pluginRoot, ".claude-plugin", "plugin.json"));
	if (!isObject(manifest)) return null;
	const result: PiManifest = {};
	const skills = stringArray(manifest.skills) ?? stringArray(manifest.skill) ?? ["skills"];
	const prompts = stringArray(manifest.commands) ?? stringArray(manifest.commandsDir) ?? ["commands"];
	const agents = stringArray(manifest.agents) ?? stringArray(manifest.agentsDir) ?? ["agents"];
	const hooks = stringArray(manifest.hooks) ?? ["hooks/hooks.json"];
	const mcpServers = stringArray(manifest.mcpServers) ?? [".mcp.json"];
	if (skills.length > 0) result.skills = skills;
	if (prompts.length > 0) result.prompts = prompts;
	if (agents.length > 0) result.agents = agents;
	if (hooks.length > 0) result.hooks = hooks;
	if (mcpServers.length > 0) result.mcpServers = mcpServers;
	return result;
}

export function readPiManifest(packageJsonPath: string): PiManifest | null {
	const pkg = readJson(packageJsonPath);
	if (isObject(pkg) && isObject(pkg.pi)) {
		const manifest: PiManifest = {};
		for (const field of RESOURCE_FIELDS) {
			const entries = pkg.pi[field];
			if (Array.isArray(entries) && entries.every((entry) => typeof entry === "string")) {
				manifest[field] = entries;
			}
		}
		return manifest;
	}
	return readClaudeManifest(dirname(packageJsonPath));
}
