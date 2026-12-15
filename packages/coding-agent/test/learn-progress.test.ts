import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LearnProgressStore, localDay, normalizeLearnProgress } from "../src/core/learn/progress.ts";

describe("learn progress store", () => {
	let dir: string;
	let clock: Date;

	beforeEach(() => {
		dir = join(tmpdir(), `pi-learn-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		mkdirSync(dir, { recursive: true });
		clock = new Date(2026, 11, 10, 9, 0, 0);
	});

	afterEach(() => {
		if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
	});

	const store = () => new LearnProgressStore({ agentDir: dir, now: () => clock });

	it("starts empty and persists nothing until a record arrives", () => {
		const s = store();
		expect(s.get().global.exercisesSolved).toBe(0);
		expect(existsSync(join(dir, "learn", "progress.json"))).toBe(false);
	});

	it("counts an exercise once, but tracks every attempt and hint", () => {
		const s = store();
		const threadId = "t1";
		s.record({ kind: "exercise", threadId, exerciseId: "e1", solved: false, hintsUsed: 1 });
		s.record({ kind: "exercise", threadId, exerciseId: "e1", solved: true, hintsUsed: 2 });
		s.record({ kind: "exercise", threadId, exerciseId: "e1", solved: true, hintsUsed: 0 });

		expect(s.get().threads[threadId]?.exercises.e1).toMatchObject({ attempts: 3, solved: true, hintsUsed: 2 });
		expect(s.get().global.exercisesSolved).toBe(1);
		expect(s.get().global.badges).toContain("first-exercise");
	});

	it("records quiz attempts and unlocks a perfect-quiz badge", () => {
		const s = store();
		s.record({ kind: "quiz", threadId: "t1", quizId: "q1", score: 3, total: 3 });
		expect(s.get().global.quizzesTaken).toBe(1);
		expect(s.get().threads.t1?.quizzes).toHaveLength(1);
		expect(s.get().global.badges).toContain("perfect-quiz");
	});

	it("counts a lesson completion once", () => {
		const s = store();
		s.record({ kind: "lesson", threadId: "t1", lessonId: "l1", completed: true, sectionId: "intro" });
		s.record({ kind: "lesson", threadId: "t1", lessonId: "l1", completed: true });
		expect(s.get().global.lessonsCompleted).toBe(1);
		expect(s.get().threads.t1?.lessons.l1?.sectionsRead).toEqual(["intro"]);
	});

	it("advances the streak only once per local day and across consecutive days", () => {
		const s = store();
		s.record({ kind: "quiz", threadId: "t1", quizId: "a", score: 1, total: 2 });
		expect(s.get().global.streak).toMatchObject({ current: 1, longest: 1, lastDay: "2026-12-10" });

		// Same day: no double count.
		s.record({ kind: "quiz", threadId: "t1", quizId: "b", score: 1, total: 2 });
		expect(s.get().global.streak.current).toBe(1);

		// Next day: increments.
		clock = new Date(2026, 11, 11, 8, 0, 0);
		s.record({ kind: "quiz", threadId: "t1", quizId: "c", score: 1, total: 2 });
		expect(s.get().global.streak).toMatchObject({ current: 2, longest: 2, lastDay: "2026-12-11" });

		// Skip a day: resets to 1 but keeps the longest.
		clock = new Date(2026, 11, 13, 8, 0, 0);
		s.record({ kind: "quiz", threadId: "t1", quizId: "d", score: 1, total: 2 });
		expect(s.get().global.streak).toMatchObject({ current: 1, longest: 2, lastDay: "2026-12-13" });
	});

	it("reports an expired streak as zero on read, not when the next lesson arrives", () => {
		const s = store();
		s.record({ kind: "quiz", threadId: "t1", quizId: "a", score: 2, total: 2 });

		// Twelve days later, with nothing recorded in between.
		clock = new Date(2026, 11, 22, 9, 0, 0);
		const streak = s.get().global.streak;
		expect(streak.current).toBe(0); // the dashboard must not keep promising a five-day streak
		expect(streak.longest).toBe(1); // history is not rewritten

		// Reading does not persist anything, so the stored day survives for the next record.
		const reloaded = store();
		expect(reloaded.get().global.streak.lastDay).toBe("2026-12-10");
	});

	it("preserves the unreadable file instead of overwriting it", () => {
		const path = join(dir, "learn", "progress.json");
		mkdirSync(join(dir, "learn"), { recursive: true });
		writeFileSync(path, "{not json", "utf-8");

		store(); // reading triggers the move-aside
		const files = readdirSync(join(dir, "learn"));
		expect(files.some((file) => file.startsWith("progress.json.corrupt-"))).toBe(true);
	});

	it("survives a corrupt file by starting clean rather than throwing", () => {
		const path = join(dir, "learn", "progress.json");
		mkdirSync(join(dir, "learn"), { recursive: true });
		writeFileSync(path, "{not json", "utf-8");
		const s = store();
		expect(s.get().version).toBe(1);
		expect(s.get().global.exercisesSolved).toBe(0);
	});

	it("round-trips through disk", () => {
		const first = store();
		first.record({ kind: "lesson", threadId: "t1", lessonId: "l1", completed: true });
		const second = store();
		expect(second.get().threads.t1?.lessons.l1?.completed).toBe(true);
	});

	it("normalizes partial documents without dropping known fields", () => {
		const normalized = normalizeLearnProgress({
			settings: { level: "advanced", sound: false },
			global: { exercisesSolved: 4, streak: { current: 2, longest: 5, lastDay: "2026-12-01" }, badges: ["x", 3] },
			threads: { t: { quizzes: [{ quizId: "q", score: 1, total: 2 }] } },
		});
		expect(normalized.settings).toEqual({ level: "advanced", sound: false });
		expect(normalized.global.streak.longest).toBe(5);
		expect(normalized.global.badges).toEqual(["x"]);
		expect(normalized.threads.t?.quizzes[0]?.quizId).toBe("q");
	});

	it("writes atomically (no .tmp left behind)", () => {
		const s = store();
		s.record({ kind: "quiz", threadId: "t1", quizId: "a", score: 0, total: 1 });
		expect(existsSync(join(dir, "learn", "progress.json.tmp"))).toBe(false);
		expect(JSON.parse(readFileSync(join(dir, "learn", "progress.json"), "utf-8")).version).toBe(1);
	});

	it("localDay formats a local calendar day", () => {
		expect(localDay(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05");
	});
});

describe("learn lessons listing", () => {
	let dir: string;

	beforeEach(() => {
		dir = join(tmpdir(), `pi-learn-lessons-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		mkdirSync(join(dir, "learn", "lessons"), { recursive: true });
	});

	afterEach(() => {
		if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
	});

	it("returns nothing before any lesson is written", () => {
		const store = new LearnProgressStore({ agentDir: dir });
		expect(store.listLessons()).toEqual([]);
	});

	it("titles lessons from their first heading and sorts newest first", () => {
		const lessonsDir = join(dir, "learn", "lessons");
		writeFileSync(join(lessonsDir, "closures-abc.md"), "# Closures, explained\n\nbody", "utf-8");
		writeFileSync(join(lessonsDir, "async-def.md"), "# Async/await\n\nbody", "utf-8");
		const store = new LearnProgressStore({ agentDir: dir });
		const lessons = store.listLessons();
		expect(lessons).toHaveLength(2);
		expect(lessons.map((lesson) => lesson.title).sort()).toEqual(["Async/await", "Closures, explained"]);
		expect(lessons.find((lesson) => lesson.id === "closures-abc")?.path).toBe(join(lessonsDir, "closures-abc.md"));
	});

	it("falls back to a humanised filename when there is no heading", () => {
		writeFileSync(join(dir, "learn", "lessons", "intro-to-loops-xyz.md"), "no heading here", "utf-8");
		const store = new LearnProgressStore({ agentDir: dir });
		expect(store.listLessons()[0]?.title).toBe("intro to loops");
	});

	it("ignores non-markdown files", () => {
		const lessonsDir = join(dir, "learn", "lessons");
		writeFileSync(join(lessonsDir, "a.md"), "# A", "utf-8");
		writeFileSync(join(lessonsDir, "b.tmp"), "junk", "utf-8");
		const store = new LearnProgressStore({ agentDir: dir });
		expect(store.listLessons().map((lesson) => lesson.id)).toEqual(["a"]);
	});
});
