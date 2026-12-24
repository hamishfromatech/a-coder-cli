/**
 * Builds the durable harness instructions for a session: an identity preamble matching the regular CLI's system
 * prompt, the project's `AGENTS.md`, an index of the skills the agent can load, an index of the prompt templates
 * (the worker expands `/name` messages before they reach the model), and the A-Coder documentation pointers.
 * Kept dependency-light so the platform session worker (and tests) can reuse it.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { getAgentDir, getDocsPath, getExamplesPath, getReadmePath } from "../../config.ts";
import { loadPromptTemplates } from "../prompt-templates.ts";
import { loadSkills } from "../skills.ts";

/** Identical to the regular CLI system prompt preamble, so durable sessions introduce themselves the same way. */
const IDENTITY_SECTION =
	"You are A-Coder, an expert coding and computer-use assistant. A-Coder CLI runs in the terminal; A-Coder Desktop wraps the same engine in a native GUI. You help users by reading files, executing commands, editing code, writing new files, and operating the desktop or connected tools when those capabilities are available.";

async function readAgentsFile(cwd: string): Promise<string | undefined> {
	try {
		const text = await readFile(join(cwd, "AGENTS.md"), "utf8");
		const trimmed = text.trim();
		return trimmed === "" ? undefined : trimmed;
	} catch {
		return undefined;
	}
}

function skillsSection(cwd: string, agentDir: string): string | undefined {
	try {
		const { skills } = loadSkills({ cwd, agentDir, skillPaths: [], includeDefaults: true });
		const lines: string[] = [];
		for (const skill of skills) {
			if (skill.disableModelInvocation) continue;
			const description = skill.description.trim();
			lines.push(`- ${skill.name}${description === "" ? "" : `: ${description}`}`);
		}
		if (lines.length === 0) return undefined;
		return [
			"## Skills",
			"The following skills are available. When one is relevant, use the read tool on its file to load it before acting.",
			lines.join("\n"),
		].join("\n");
	} catch {
		return undefined;
	}
}

function promptTemplatesSection(cwd: string, agentDir: string): string | undefined {
	try {
		const templates = loadPromptTemplates({ cwd, agentDir, promptPaths: [], includeDefaults: true });
		if (templates.length === 0) return undefined;
		const lines = templates.map((template) => {
			const description = template.description.trim();
			const hint = template.argumentHint === undefined ? "" : ` ${template.argumentHint}`;
			return `- /${template.name}${description === "" ? "" : `: ${description}`}${hint}`;
		});
		return [
			"## Prompt Templates",
			"A message that starts with /<name> is expanded into the template's content, with the given arguments substituted, before it reaches you. The templates available are:",
			lines.join("\n"),
		].join("\n");
	} catch {
		return undefined;
	}
}

function docsSection(): string {
	const readmePath = getReadmePath();
	const docsPath = getDocsPath();
	const docsIndexPath = join(docsPath, "index.md");
	const examplesPath = getExamplesPath();
	return [
		"A-Coder documentation (read only when the user asks about A-Coder itself, its SDK, extensions, skills, desktop, MCP, computer use, office, workflows, or TUI):",
		`- Documentation index: ${docsIndexPath}`,
		`- Additional docs: ${docsPath}`,
		`- Main README: ${readmePath}`,
		`- Examples: ${examplesPath} (extensions, custom tools, SDK)`,
		"- Start at the documentation index; it links quickstart, usage, settings, providers, sessions, subagents, skills, workflows/SOPs, computer use, office, RPC, SDK, and the desktop app.",
		"- When working on A-Coder topics, read the docs and examples, and follow .md cross-references before implementing.",
	].join("\n");
}

/** Combine identity, `AGENTS.md`, the skills index, the prompt-template index and the docs pointers. */
export async function buildDurableInstructions(options: {
	readonly cwd: string;
	readonly agentDir?: string;
}): Promise<string> {
	const agentDir = options.agentDir ?? getAgentDir();
	const parts: string[] = [IDENTITY_SECTION];
	const agents = await readAgentsFile(options.cwd);
	if (agents !== undefined) parts.push(agents);
	const skills = skillsSection(options.cwd, agentDir);
	if (skills !== undefined) parts.push(skills);
	const templates = promptTemplatesSection(options.cwd, agentDir);
	if (templates !== undefined) parts.push(templates);
	parts.push(docsSection());
	return parts.join("\n\n");
}
