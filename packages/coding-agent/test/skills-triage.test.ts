/**
 * Skill triage — deterministic ranking, decision-model choice, and every
 * fallback path. No provider calls: the decisions collection is mocked.
 */

import type { DecisionResult, DecisionsModel } from "@earendil-works/pi-ai";
import type { DecisionsModels } from "@earendil-works/pi-ai/compat";
import { describe, expect, it, vi } from "vitest";
import { rankSkills, type Skill } from "../src/core/skills.ts";
import { buildSkillTriageState, decideSkillTriage, rankSkillSelection } from "../src/core/skills-triage.ts";

const MODEL = {
	id: "clef-flash",
	provider: "ollama",
	api: "systemone",
	name: "Clef Flash",
	input: ["text"],
	contextWindow: 65536,
} as unknown as DecisionsModel<"systemone">;

function skill(name: string, description: string): Skill {
	return {
		name,
		description,
		filePath: `/skills/${name}/SKILL.md`,
		baseDir: `/skills/${name}`,
		sourceInfo: {
			path: `/skills/${name}/SKILL.md`,
			source: "local",
			scope: "user",
			origin: "top-level",
			baseDir: `/skills/${name}`,
		},
		disableModelInvocation: false,
	};
}

const SKILLS = [
	skill("hormozi-hooks", "Write stronger hooks for short-form video using the Hormozi hook generator."),
	skill("tiktok-comment-replies", "Reply to TikTok comments daily and triage the inbox."),
	skill("pdf", "Create, read, merge and OCR PDF files."),
	skill("test-driven-development", "Enforce red-green-refactor with tests written before code."),
	skill("songwriting-and-ai-music", "Songwriting craft and prompts for AI music models."),
];

function decisionsReturning(result: Partial<DecisionResult>): DecisionsModels {
	return {
		postDecisions: vi.fn(async () => ({ stopReason: "stop", answers: {}, ...result }) as DecisionResult),
	} as unknown as DecisionsModels;
}

describe("rankSkills", () => {
	it("ranks a matching skill first and is deterministic", () => {
		const first = rankSkills(SKILLS, "how should I reply to TikTok comments?", 3);
		const second = rankSkills(SKILLS, "how should I reply to TikTok comments?", 3);
		expect(first[0]?.skill.name).toBe("tiktok-comment-replies");
		expect(first.map((entry) => entry.skill.name)).toEqual(second.map((entry) => entry.skill.name));
		expect(first.length).toBeLessThanOrEqual(3);
	});

	it("weights the skill name above the description", () => {
		const named = skill("pdf", "Nothing relevant here.");
		const described = skill("unrelated", "Also handles pdf files sometimes.");
		const ranked = rankSkills([described, named], "pdf", 2);
		expect(ranked[0]?.skill.name).toBe("pdf");
	});

	it("falls back to every skill when the query has no usable terms", () => {
		const ranked = rankSkills(SKILLS, "a", 2);
		expect(ranked).toHaveLength(2);
	});

	it("returns nothing for an empty library", () => {
		expect(rankSkills([], "pdf", 5)).toEqual([]);
	});
});

describe("buildSkillTriageState", () => {
	it("keeps short requests intact", () => {
		expect(buildSkillTriageState("Write a TikTok caption")).toBe("Write a TikTok caption");
	});

	it("truncates long requests at a line boundary and says so", () => {
		const long = `${"line\n".repeat(2000)}tail`;
		const state = buildSkillTriageState(long, 200);
		expect(state.length).toBeLessThan(long.length);
		expect(state).toContain("characters omitted");
	});
});

describe("decideSkillTriage", () => {
	it("returns the skill the decision model chose", async () => {
		const models = decisionsReturning({
			answers: { primary: { type: "choice", choice: "skill_1", confidence: 0.9 } },
			usage: { inputTokens: 210, outputTokens: 1 },
		});
		const result = await decideSkillTriage(
			{ requestText: "reply to TikTok comments", skills: SKILLS, strategy: "choice" },
			models,
			MODEL,
		);
		expect(result.source).toBe("decision");
		expect(result.inject[0]?.name).toBe("tiktok-comment-replies");
		expect(result.confidence).toBeCloseTo(0.9);
		expect(result.tokensIn).toBe(210);
	});

	it("falls back to ranking when the model answers none", async () => {
		const models = decisionsReturning({
			answers: { primary: { type: "choice", choice: "none", confidence: 0.8 } },
		});
		const result = await decideSkillTriage(
			{ requestText: "make a PDF invoice", skills: SKILLS, strategy: "choice" },
			models,
			MODEL,
		);
		expect(result.source).toBe("rank");
		expect(result.inject[0]?.name).toBe("pdf");
		expect(result.reason).toContain("none");
	});

	it("falls back to ranking when confidence is below the floor", async () => {
		const models = decisionsReturning({
			answers: { primary: { type: "choice", choice: "skill_1", confidence: 0.1 } },
		});
		const result = await decideSkillTriage(
			{ requestText: "reply to TikTok comments", skills: SKILLS, minConfidence: 0.5, strategy: "choice" },
			models,
			MODEL,
		);
		expect(result.source).toBe("rank");
		expect(result.reason).toContain("confidence");
	});

	it("falls back to ranking when the decision model throws", async () => {
		const models = {
			postDecisions: vi.fn(async () => {
				throw new Error("connect ECONNREFUSED");
			}),
		} as unknown as DecisionsModels;
		const result = await decideSkillTriage(
			{ requestText: "make a PDF", skills: SKILLS, strategy: "choice" },
			models,
			MODEL,
		);
		expect(result.source).toBe("rank");
		expect(result.inject.length).toBeGreaterThan(0);
	});

	it("selects a set when the model answers yes per candidate", async () => {
		// Two skills share terms with this request, so two questions are asked.
		const models = decisionsReturning({
			answers: {
				skill_1: { type: "noul", noul: 0.91 },
				skill_2: { type: "noul", noul: 0.62 },
			},
		});
		const result = await decideSkillTriage(
			{ requestText: "reply to TikTok comments and write hooks", skills: SKILLS, strategy: "noul" },
			models,
			MODEL,
		);
		expect(result.source).toBe("decision");
		expect(result.inject.length).toBe(2);
		expect(result.inject.map((skill) => skill.name)).toContain("tiktok-comment-replies");
	});

	it("falls back to ranking when nothing clears the floor", async () => {
		const models = decisionsReturning({
			answers: {
				skill_1: { type: "noul", noul: 0.02 },
				skill_2: { type: "noul", noul: 0.01 },
			},
		});
		const result = await decideSkillTriage(
			{ requestText: "reply to TikTok comments", skills: SKILLS, strategy: "noul" },
			models,
			MODEL,
		);
		expect(result.source).toBe("rank");
		expect(result.inject.length).toBeGreaterThan(0);
	});

	it("offers the shortlist plus none, and never more than the choice limit", async () => {
		const many = Array.from({ length: 60 }, (_, index) => skill(`skill-${index}`, `description ${index}`));
		const postDecisions = vi.fn(
			async (..._args: unknown[]) => ({ stopReason: "stop", answers: {} }) as DecisionResult,
		);
		const models = { postDecisions } as unknown as DecisionsModels;
		await decideSkillTriage(
			{ requestText: "anything", skills: many, shortlistLimit: 24, strategy: "choice" },
			models,
			MODEL,
		);
		const context = postDecisions.mock.calls[0]?.[1] as unknown as {
			questions: { primary: { criteria: Record<string, string> } };
		};
		const options = Object.keys(context.questions.primary.criteria);
		expect(options.length).toBe(25);
		expect(options).toContain("none");
	});
});

describe("rankSkillSelection", () => {
	it("skips skills the model may not invoke", () => {
		const hidden = { ...skill("secret", "internal only"), disableModelInvocation: true };
		const result = rankSkillSelection([hidden, ...SKILLS], "pdf", 2);
		expect(result.inject.find((entry: { name: string }) => entry.name === "secret")).toBeUndefined();
	});
});
