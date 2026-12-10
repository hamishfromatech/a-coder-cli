import { describe, expect, it } from "vitest";
import { isLessonCompleted, lessonIdFromPath } from "./learn-helpers";
import type { LearnProgress } from "../../stores/learn-store";

function progressWith(threads: LearnProgress["threads"]): LearnProgress {
	return {
		version: 1,
		settings: { level: "beginner", sound: true },
		threads,
		global: {
			lessonsCompleted: 0,
			exercisesSolved: 0,
			quizzesTaken: 0,
			timeSpentMs: 0,
			streak: { current: 0, longest: 0, lastDay: "" },
			badges: [],
		},
	};
}

describe("lessonIdFromPath", () => {
	it("strips directories and the .md extension", () => {
		expect(lessonIdFromPath("/Users/me/.a-coder/cli/agent/learn/lessons/closures-abc.md")).toBe("closures-abc");
		expect(lessonIdFromPath("C:\\Users\\me\\learn\\lessons\\intro.md")).toBe("intro");
	});

	it("leaves an id alone when there is no extension", () => {
		expect(lessonIdFromPath("async-basics")).toBe("async-basics");
	});
});

describe("isLessonCompleted", () => {
	it("is false when no thread recorded the lesson", () => {
		expect(isLessonCompleted(progressWith({}), "closures")).toBe(false);
	});

	it("finds the record in any thread, not just the first", () => {
		const progress = progressWith({
			"thread-a": { lessons: {}, exercises: {}, quizzes: [] },
			"thread-b": {
				lessons: { closures: { completed: true, sectionsRead: [], updatedAt: 1 } },
				exercises: {},
				quizzes: [],
			},
		});
		expect(isLessonCompleted(progress, "closures")).toBe(true);
	});

	it("does not treat a partially read lesson as complete", () => {
		const progress = progressWith({
			t: {
				lessons: { closures: { completed: false, sectionsRead: ["intro"], updatedAt: 1 } },
				exercises: {},
				quizzes: [],
			},
		});
		expect(isLessonCompleted(progress, "closures")).toBe(false);
	});
});
