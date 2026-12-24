/**
 * Builds the durable harness instructions for a session: the project's `AGENTS.md` plus an index of the skills the
 * agent can load. Kept dependency-light so the platform session worker (and tests) can reuse it.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { getAgentDir } from "../../config.ts";
import { loadSkills } from "../skills.ts";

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

/** Combine `AGENTS.md` and the skills index into the durable agent instructions (undefined when there is neither). */
export async function buildDurableInstructions(options: {
	readonly cwd: string;
	readonly agentDir?: string;
}): Promise<string | undefined> {
	const parts: string[] = [];
	const agents = await readAgentsFile(options.cwd);
	if (agents !== undefined) parts.push(agents);
	const skills = skillsSection(options.cwd, options.agentDir ?? getAgentDir());
	if (skills !== undefined) parts.push(skills);
	return parts.length === 0 ? undefined : parts.join("\n\n");
}
