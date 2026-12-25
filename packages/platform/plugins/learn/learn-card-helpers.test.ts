import { describe, expect, it } from "vitest";
import {
	gradeAnswer,
	gradeQuestion,
	monacoLanguageOf,
	readLearnDetails,
	type QuizQuestion,
} from "./learn-card-helpers.ts";

describe("readLearnDetails", () => {
	it("accepts the four known kinds", () => {
		expect(readLearnDetails({ kind: "scaffold", template: "x" })?.kind).toBe("scaffold");
		expect(readLearnDetails({ kind: "lesson", lessonId: "l", title: "t" })?.kind).toBe("lesson");
		expect(readLearnDetails({ kind: "quiz", quizId: "q", quiz: {} })?.kind).toBe("quiz");
		expect(readLearnDetails({ kind: "exercise", exerciseId: "e", exercise: {} })?.kind).toBe("exercise");
	});

	it("rejects unknown shapes instead of rendering garbage", () => {
		expect(readLearnDetails(undefined)).toBeNull();
		expect(readLearnDetails({ kind: "diff" })).toBeNull();
		expect(readLearnDetails("quiz")).toBeNull();
	});
});

describe("gradeAnswer", () => {
	it("ignores whitespace and line breaks", () => {
		expect(gradeAnswer("return  arr[arr.length - 1];", "return arr[arr.length-1];")).toBe(true);
	});

	it("ignores comments", () => {
		expect(gradeAnswer("// fix me\nreturn 2;", "return 2;")).toBe(true);
	});

	it("preserves string literals byte for byte", () => {
		expect(gradeAnswer('return "a b";', 'return "ab";')).toBe(false);
	});

	it("is still strict about the code itself", () => {
		expect(gradeAnswer("return arr[arr.length];", "return arr[arr.length - 1];")).toBe(false);
	});
});

function q(overrides: Partial<QuizQuestion>): QuizQuestion {
	return { id: "q1", question: "?", type: "single_choice", correctAnswer: "b", points: 1, ...overrides };
}

describe("gradeQuestion", () => {
	it("grades single choice case-insensitively", () => {
		expect(gradeQuestion(q({}), "B")).toBe(true);
		expect(gradeQuestion(q({}), "a")).toBe(false);
	});

	it("requires the exact set for multi-select, in any order", () => {
		const question = q({ type: "multiple_choice", correctAnswer: ["a", "c"] });
		expect(gradeQuestion(question, ["c", "a"])).toBe(true);
		expect(gradeQuestion(question, ["a"])).toBe(false);
		expect(gradeQuestion(question, ["a", "b", "c"])).toBe(false);
	});

	it("grades text answers with whitespace normalisation", () => {
		const question = q({ type: "text", correctAnswer: "O(log n)" });
		expect(gradeQuestion(question, "  O(log   n) ")).toBe(true);
		expect(gradeQuestion(question, "O(n)")).toBe(false);
	});

	it("treats an unanswered question as wrong", () => {
		expect(gradeQuestion(q({}), undefined)).toBe(false);
	});

	it("does not accept a multi answer for a single-answer question", () => {
		expect(gradeQuestion(q({}), ["b"])).toBe(true);
		expect(gradeQuestion(q({}), ["b", "c"])).toBe(false);
	});
});

describe("monacoLanguageOf", () => {
	it("maps the aliases a model actually emits", () => {
		expect(monacoLanguageOf("py")).toBe("python");
		expect(monacoLanguageOf("Python")).toBe("python");
		expect(monacoLanguageOf("ts")).toBe("typescript");
		expect(monacoLanguageOf("c++")).toBe("cpp");
		expect(monacoLanguageOf("bash")).toBe("shell");
	});

	it("passes through names Monaco already knows", () => {
		expect(monacoLanguageOf("rust")).toBe("rust");
		expect(monacoLanguageOf("sql")).toBe("sql");
	});

	it("falls back to plaintext rather than guessing a grammar", () => {
		// A wrong grammar colours the code misleadingly, which is worse than no colour.
		expect(monacoLanguageOf("brainfuck")).toBe("brainfuck");
		expect(monacoLanguageOf(undefined)).toBe("plaintext");
		expect(monacoLanguageOf("")).toBe("plaintext");
	});
});
