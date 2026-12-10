/**
 * Learn Mode progress: a single JSON document at `<agentDir>/learn/progress.json`.
 *
 * Written by the UI (a student submits an exercise or a quiz, a lesson is
 * opened) and read back for the dashboard. The file is small, so the whole
 * document is rewritten atomically on every change rather than appended.
 *
 * Failure policy: a missing, corrupt, or unreadable file yields empty progress.
 * Progress must never be able to break a session or a lesson.
 */

import {
	closeSync,
	existsSync,
	fsyncSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	renameSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
	createEmptyLearnProgress,
	createEmptyThreadProgress,
	LEARN_PROGRESS_VERSION,
	type LearnLessonSummary,
	type LearnLevel,
	type LearnProgress,
	type QuizAttempt,
	type ThreadProgress,
} from "./types.ts";

export interface LearnProgressRecordInput {
	kind: "exercise" | "quiz" | "lesson";
	threadId: string;
	exerciseId?: string;
	quizId?: string;
	lessonId?: string;
	solved?: boolean;
	hintsUsed?: number;
	score?: number;
	total?: number;
	completed?: boolean;
	sectionId?: string;
}

const BADGE_RULES: Array<{ id: string; label: string; test: (progress: LearnProgress) => boolean }> = [
	{ id: "first-lesson", label: "First lesson", test: (p) => p.global.lessonsCompleted >= 1 },
	{ id: "first-exercise", label: "First exercise solved", test: (p) => p.global.exercisesSolved >= 1 },
	{ id: "first-quiz", label: "First quiz taken", test: (p) => p.global.quizzesTaken >= 1 },
	{ id: "five-lessons", label: "Five lessons", test: (p) => p.global.lessonsCompleted >= 5 },
	{ id: "ten-exercises", label: "Ten exercises", test: (p) => p.global.exercisesSolved >= 10 },
	{ id: "five-quizzes", label: "Five quizzes", test: (p) => p.global.quizzesTaken >= 5 },
	{ id: "streak-3", label: "Three-day streak", test: (p) => p.global.streak.longest >= 3 },
	{ id: "streak-7", label: "Seven-day streak", test: (p) => p.global.streak.longest >= 7 },
	{
		id: "perfect-quiz",
		label: "Perfect quiz",
		test: (p) =>
			Object.values(p.threads).some((thread) => thread.quizzes.some((q) => q.total > 0 && q.score === q.total)),
	},
];

/** Local calendar day, `YYYY-MM-DD`. Streaks are local-time by design. */
export function localDay(date: Date = new Date()): string {
	const year = date.getFullYear();
	const month = String(date.getMonth() + 1).padStart(2, "0");
	const day = String(date.getDate()).padStart(2, "0");
	return `${year}-${month}-${day}`;
}

function dayBefore(day: string): string {
	const [year, month, date] = day.split("-").map(Number);
	if (!year || !month || !date) return "";
	const previous = new Date(year, month - 1, date);
	previous.setDate(previous.getDate() - 1);
	return localDay(previous);
}

/** Accept anything shaped roughly like progress, filling every gap. */
export function normalizeLearnProgress(raw: unknown): LearnProgress {
	const empty = createEmptyLearnProgress();
	if (!raw || typeof raw !== "object") return empty;
	const record = raw as Record<string, unknown>;

	const settings = (record.settings ?? {}) as Record<string, unknown>;
	const level: LearnLevel =
		settings.level === "beginner" || settings.level === "intermediate" || settings.level === "advanced"
			? settings.level
			: empty.settings.level;

	const globalRaw = (record.global ?? {}) as Record<string, unknown>;
	const streakRaw = (globalRaw.streak ?? {}) as Record<string, unknown>;
	const toCount = (value: unknown): number =>
		typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
	const toDay = (value: unknown): string =>
		typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : "";

	const threads: Record<string, ThreadProgress> = {};
	if (record.threads && typeof record.threads === "object") {
		for (const [threadId, threadRaw] of Object.entries(record.threads as Record<string, unknown>)) {
			const thread = (threadRaw ?? {}) as Record<string, unknown>;
			const progress = createEmptyThreadProgress();
			if (thread.lessons && typeof thread.lessons === "object") {
				for (const [lessonId, lessonRaw] of Object.entries(thread.lessons as Record<string, unknown>)) {
					const lesson = (lessonRaw ?? {}) as Record<string, unknown>;
					progress.lessons[lessonId] = {
						completed: lesson.completed === true,
						sectionsRead: Array.isArray(lesson.sectionsRead)
							? lesson.sectionsRead.filter((entry): entry is string => typeof entry === "string")
							: [],
						updatedAt: toCount(lesson.updatedAt),
					};
				}
			}
			if (thread.exercises && typeof thread.exercises === "object") {
				for (const [exerciseId, exerciseRaw] of Object.entries(thread.exercises as Record<string, unknown>)) {
					const exercise = (exerciseRaw ?? {}) as Record<string, unknown>;
					progress.exercises[exerciseId] = {
						attempts: toCount(exercise.attempts),
						solved: exercise.solved === true,
						hintsUsed: toCount(exercise.hintsUsed),
						updatedAt: toCount(exercise.updatedAt),
					};
				}
			}
			if (Array.isArray(thread.quizzes)) {
				progress.quizzes = thread.quizzes
					.filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === "object")
					.map((entry) => ({
						quizId: typeof entry.quizId === "string" ? entry.quizId : "",
						score: toCount(entry.score),
						total: toCount(entry.total),
						takenAt: toCount(entry.takenAt),
					}))
					.filter((attempt) => attempt.quizId.length > 0);
			}
			threads[threadId] = progress;
		}
	}

	return {
		version: LEARN_PROGRESS_VERSION,
		settings: { level, sound: settings.sound !== false },
		threads,
		global: {
			lessonsCompleted: toCount(globalRaw.lessonsCompleted),
			exercisesSolved: toCount(globalRaw.exercisesSolved),
			quizzesTaken: toCount(globalRaw.quizzesTaken),
			timeSpentMs: toCount(globalRaw.timeSpentMs),
			streak: {
				current: toCount(streakRaw.current),
				longest: toCount(streakRaw.longest),
				lastDay: toDay(streakRaw.lastDay),
			},
			badges: Array.isArray(globalRaw.badges)
				? globalRaw.badges.filter((entry): entry is string => typeof entry === "string")
				: [],
		},
	};
}

export class LearnProgressStore {
	readonly filePath: string;
	private state: LearnProgress;

	constructor(options: { agentDir: string; filePath?: string; now?: () => Date }) {
		this.filePath = options.filePath ?? join(options.agentDir, "learn", "progress.json");
		this.now = options.now ?? (() => new Date());
		this.state = this.read();
	}

	private readonly now: () => Date;

	private read(): LearnProgress {
		if (!existsSync(this.filePath)) return createEmptyLearnProgress();
		try {
			return normalizeLearnProgress(JSON.parse(readFileSync(this.filePath, "utf-8")));
		} catch {
			// Corrupt progress must not break a lesson, so we start clean — but the old file goes
			// somewhere findable first. Overwriting it in place would make one bad write unrecoverable:
			// streaks, badges and every recorded thread disappear with no way back.
			const aside = `${this.filePath}.corrupt-${Date.now()}`;
			try {
				renameSync(this.filePath, aside);
			} catch {
				// Nothing to preserve; the next write replaces it regardless.
			}
			return createEmptyLearnProgress();
		}
	}

	/** Monotonic suffix so two live processes (desktop plus a terminal CLI, or the overlap while
	 *  a project switch spawns the new engine before dropping the old) never write to the same
	 *  temp file and cross their renames. */
	private tempSequence = 0;

	private write(): void {
		mkdirSync(dirname(this.filePath), { recursive: true });
		this.tempSequence += 1;
		const temp = `${this.filePath}.${process.pid}.${this.tempSequence}.tmp`;
		const data = `${JSON.stringify(this.state, null, "\t")}\n`;

		// fsync before the rename, so a power loss leaves a complete old file rather than a
		// zero-length one that every later read interprets as "start clean".
		const handle = openSync(temp, "w");
		try {
			writeFileSync(handle, data, "utf-8");
			fsyncSync(handle);
		} finally {
			closeSync(handle);
		}
		renameSync(temp, this.filePath);
	}

	get(): LearnProgress {
		// A streak only survives until the next active day; report it as expired rather than
		// showing yesterday's count to a student who has not studied in two weeks. The stored value
		// is untouched — `longest` must not shrink, and nothing here should rewrite the file.
		const today = localDay(this.now());
		const { streak } = this.state.global;
		if (streak.lastDay !== today && dayBefore(today) !== streak.lastDay) {
			this.state = { ...this.state, global: { ...this.state.global, streak: { ...streak, current: 0 } } };
		}

		return this.state;
	}

	/** Advance the streak, counting at most one active day per calendar day. */
	private touchStreak(): void {
		const today = localDay(this.now());
		const streak = this.state.global.streak;
		if (streak.lastDay === today) return;
		streak.current = streak.lastDay && dayBefore(today) === streak.lastDay ? streak.current + 1 : 1;
		streak.lastDay = today;
		streak.longest = Math.max(streak.longest, streak.current);
	}

	private thread(threadId: string): ThreadProgress {
		const existing = this.state.threads[threadId];
		if (existing) return existing;
		const created = createEmptyThreadProgress();
		this.state.threads[threadId] = created;
		return created;
	}

	private refreshBadges(): void {
		const unlocked = new Set(this.state.global.badges);
		for (const rule of BADGE_RULES) {
			if (!unlocked.has(rule.id) && rule.test(this.state)) unlocked.add(rule.id);
		}
		this.state.global.badges = [...unlocked];
	}

	record(input: LearnProgressRecordInput): LearnProgress {
		const now = this.now().getTime();
		const thread = this.thread(input.threadId);

		if (input.kind === "exercise" && input.exerciseId) {
			const existing = thread.exercises[input.exerciseId];
			const wasSolved = existing?.solved ?? false;
			thread.exercises[input.exerciseId] = {
				attempts: (existing?.attempts ?? 0) + 1,
				solved: wasSolved || input.solved === true,
				hintsUsed: Math.max(existing?.hintsUsed ?? 0, input.hintsUsed ?? 0),
				updatedAt: now,
			};
			if (!wasSolved && input.solved === true) this.state.global.exercisesSolved += 1;
		} else if (input.kind === "quiz" && input.quizId) {
			const attempt: QuizAttempt = {
				quizId: input.quizId,
				score: Math.max(0, input.score ?? 0),
				total: Math.max(0, input.total ?? 0),
				takenAt: now,
			};
			thread.quizzes.push(attempt);
			this.state.global.quizzesTaken += 1;
		} else if (input.kind === "lesson" && input.lessonId) {
			const existing = thread.lessons[input.lessonId];
			const sections = new Set(existing?.sectionsRead ?? []);
			if (input.sectionId) sections.add(input.sectionId);
			const completed = existing?.completed === true || input.completed === true;
			thread.lessons[input.lessonId] = {
				completed,
				sectionsRead: [...sections],
				updatedAt: now,
			};
			if (existing?.completed !== true && completed) this.state.global.lessonsCompleted += 1;
		} else {
			return this.state;
		}

		this.touchStreak();
		this.refreshBadges();
		this.write();
		return this.state;
	}

	setLevel(level: LearnLevel): LearnProgress {
		this.state.settings.level = level;
		this.write();
		return this.state;
	}

	setSound(enabled: boolean): LearnProgress {
		this.state.settings.sound = enabled;
		this.write();
		return this.state;
	}

	addTimeSpent(ms: number): LearnProgress {
		if (Number.isFinite(ms) && ms > 0) {
			this.state.global.timeSpentMs += Math.floor(ms);
			this.write();
		}
		return this.state;
	}

	reset(scope: "progress" | "all" = "progress"): LearnProgress {
		const level = this.state.settings.level;
		this.state = createEmptyLearnProgress();
		this.state.settings.level = level;
		if (scope === "all") this.state.settings = { level, sound: true };
		this.write();
		return this.state;
	}

	/** Badge catalogue with unlock state, for the dashboard. */
	listBadges(): Array<{ id: string; label: string; unlocked: boolean }> {
		const unlocked = new Set(this.state.global.badges);
		return BADGE_RULES.map((rule) => ({ id: rule.id, label: rule.label, unlocked: unlocked.has(rule.id) }));
	}

	/**
	 * Lessons written by `display_lesson`, newest first. The title comes from the
	 * first Markdown heading so the list reads like a course rather than a set of
	 * timestamped filenames.
	 */
	listLessons(): LearnLessonSummary[] {
		const dir = join(dirname(this.filePath), "lessons");
		if (!existsSync(dir)) return [];
		let entries: string[];
		try {
			entries = readdirSync(dir).filter((entry) => entry.endsWith(".md"));
		} catch {
			return [];
		}

		const lessons: LearnLessonSummary[] = [];
		for (const entry of entries) {
			const path = join(dir, entry);
			let title = entry
				.replace(/\.md$/, "")
				.replace(/-[a-z0-9]+$/, "")
				.replace(/-/g, " ");
			let updatedAt = 0;
			try {
				updatedAt = statSync(path).mtimeMs;
				const head = readFileSync(path, "utf-8").slice(0, 2048);
				const heading = /^#{1,2}\s+(.+)$/m.exec(head);
				if (heading?.[1]) title = heading[1].trim();
			} catch {
				continue;
			}
			lessons.push({ id: entry.replace(/\.md$/, ""), title, path, updatedAt });
		}

		return lessons.sort((a, b) => b.updatedAt - a.updatedAt);
	}
}
