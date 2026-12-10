import { describe, expect, it } from "vitest";
import { createTeachingToolDefinitions } from "../src/core/tools/teach.ts";

describe("teaching tools", () => {
	it("create_exercise returns a complete offline payload", async () => {
		const tool = createTeachingToolDefinitions().create_exercise;
		const result = await tool.execute(
			"c1",
			{
				title: "Fix the off-by-one",
				instructions: "Return the last element.",
				type: "fix_bug" as const,
				language: "typescript",
				initial_code: "return arr[arr.length];",
				expected_solution: "return arr[arr.length - 1];",
				hints: ["look at the index", "length is one past the end", "extra hint", "4th hint dropped"],
			},
			undefined,
			undefined,
			{} as never,
		);
		const details = result.details;
		expect(details?.kind).toBe("exercise");
		if (details?.kind !== "exercise") throw new Error("wrong kind");
		expect(details.exercise.hints).toHaveLength(3);
		expect(details.exercise.difficulty).toBe("medium");
		expect(details.exercise.expectedSolution).toContain("- 1");
		expect(details.exerciseId).toBe(details.exercise.id);
	});

	it("create_quiz computes total points from question points", async () => {
		const tool = createTeachingToolDefinitions().create_quiz;
		const result = await tool.execute(
			"c2",
			{
				title: "Basics",
				questions: [
					{
						id: "q1",
						question: "1+1?",
						type: "single_choice" as const,
						options: ["1", "2"],
						correct_answer: "2",
						points: 2,
					},
					{ id: "q2", question: "true?", type: "true_false" as const, correct_answer: "true" },
				],
			},
			undefined,
			undefined,
			{} as never,
		);
		const details = result.details;
		if (details?.kind !== "quiz") throw new Error("wrong kind");
		expect(details.quiz.totalPoints).toBe(3);
		expect(details.quiz.questions[1]?.points).toBe(1);
	});

	it("explain_code returns a scaffold, not content", async () => {
		const tool = createTeachingToolDefinitions().explain_code;
		const result = await tool.execute(
			"c3",
			{ code: "x()", language: "ts", level: "beginner" as const },
			undefined,
			undefined,
			{} as never,
		);
		if (result.details?.kind !== "scaffold") throw new Error("wrong kind");
		expect(result.details.template).toContain("beginner");
	});
});
