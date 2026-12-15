/**
 * Skill search tool — discover skills that the prompt did not advertise.
 *
 * Only a shortlist of skills is injected into the system prompt (see
 * `core/skills-triage.ts`), so the model needs a way to ask for the rest.
 * Ranking is the same deterministic BM25 used to build that shortlist, so a
 * search never depends on a model being reachable.
 */

import type { AgentTool } from "@earendil-works/pi-agent-core";
import { type Static, Type } from "typebox";
import type { ToolDefinition } from "../extensions/types.ts";
import { rankSkills, type Skill } from "../skills.ts";
import { wrapToolDefinition } from "./tool-definition-wrapper.ts";

const skillSearchSchema = Type.Object({
	query: Type.String({
		description: "What the task needs, in a sentence or keywords (e.g. 'write a TikTok caption').",
	}),
	limit: Type.Optional(
		Type.Number({
			description: "Maximum number of skills to return. Default 5.",
			minimum: 1,
			maximum: 10,
		}),
	),
});

export type SkillSearchToolInput = Static<typeof skillSearchSchema>;

export interface SkillSearchToolOptions {
	/** Returns the currently loaded skills (session-scoped). */
	getSkills: () => Skill[];
}

const DEFAULT_LIMIT = 5;

export function createSkillSearchToolDefinition(
	options: SkillSearchToolOptions,
): ToolDefinition<typeof skillSearchSchema, { matches: string[] }> {
	return {
		name: "skill_search",
		label: "skill_search",
		description:
			"Search the full skill library by description and return the closest matching skills with their locations. Use it when the system prompt's available_skills list does not obviously cover the task; load a match afterwards with the skill tool.",
		promptSnippet: "Search skills that are not listed in the system prompt",
		promptGuidelines: [
			"If no skill in available_skills fits the task, call skill_search with a description of the work before improvising.",
		],
		parameters: skillSearchSchema,
		async execute(_toolCallId, params: SkillSearchToolInput) {
			const skills = options.getSkills().filter((skill) => !skill.disableModelInvocation);
			const limit = params.limit ?? DEFAULT_LIMIT;
			const matches = rankSkills(skills, params.query, limit);
			if (matches.length === 0) {
				return {
					content: [{ type: "text" as const, text: "No skills matched that query." }],
					details: { matches: [] },
				};
			}
			const lines = matches.map(
				(entry) => `- ${entry.skill.name}: ${entry.skill.description}\n  location: ${entry.skill.filePath}`,
			);
			const text = [
				`Closest skills for "${params.query}":`,
				...lines,
				"",
				"Load one with the skill tool (name), or read its location directly.",
			].join("\n");
			return {
				content: [{ type: "text" as const, text }],
				details: { matches: matches.map((entry) => entry.skill.name) },
			};
		},
	};
}

/** AgentTool flavor for the core runtime (createAllTools / createCodingTools). */
export function createSkillSearchTool(options: SkillSearchToolOptions): AgentTool<typeof skillSearchSchema> {
	return wrapToolDefinition(createSkillSearchToolDefinition(options));
}
