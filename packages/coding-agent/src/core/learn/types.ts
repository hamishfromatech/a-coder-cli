/**
 * Learn Mode contracts.
 *
 * These shapes are the boundary between the teaching tools (engine) and the
 * renderers (desktop/CLI). They are deliberately narrow and complete: a
 * renderer must be able to draw a quiz or an exercise from the tool result
 * alone, with no follow-up model call and no network access.
 *
 * Changing a field here means re-prompting every model that produces it and
 * updating every renderer that consumes it. Treat it as a wire format: add
 * fields with defaults, never repurpose or remove one.
 */

export type LearnLevel = "beginner" | "intermediate" | "advanced";

export type ExerciseType = "fill_blank" | "fix_bug" | "write_function" | "extend_code";

export type ExerciseDifficulty = "easy" | "medium" | "hard";

export type QuizQuestionType = "multiple_choice" | "single_choice" | "text" | "true_false";

// ============================================================================
// Tool arguments (model -> tool)
// ============================================================================

export interface ExplainCodeArgs {
	code: string;
	language: string;
	level: LearnLevel;
	focus?: string;
}

export interface TeachConceptArgs {
	concept: string;
	level: LearnLevel;
	language?: string;
	context?: string;
}

export interface CreateLessonPlanArgs {
	goal: string;
	level: LearnLevel;
	time_available?: number;
}

export interface DisplayLessonArgs {
	title: string;
	content: string;
}

export interface CreateExerciseArgs {
	title: string;
	instructions: string;
	type: ExerciseType;
	language: string;
	/** Starter code the student sees. */
	initial_code: string;
	/** Canonical correct answer, compared whitespace-normalised. */
	expected_solution: string;
	/** 1..3 progressive hints, vague -> specific. */
	hints?: string[];
	difficulty?: ExerciseDifficulty;
}

export interface QuizQuestionArgs {
	id: string;
	question: string;
	type: QuizQuestionType;
	options?: string[];
	correct_answer: string | string[];
	explanation?: string;
	points?: number;
}

export interface CreateQuizArgs {
	title: string;
	description?: string;
	questions: QuizQuestionArgs[];
	total_points?: number;
	time_limit_seconds?: number;
}

// ============================================================================
// Tool results (tool -> renderer)
// ============================================================================

/**
 * Scaffolding tools do not carry student-facing content. They return a
 * structure the model then fills in (and usually shows via `display_lesson`),
 * so the renderer only shows a "preparing" state.
 */
export interface ScaffoldDetails {
	kind: "scaffold";
	template: string;
}

export interface LessonDetails {
	kind: "lesson";
	lessonId: string;
	title: string;
	/** Absolute path of the generated HTML, when written to disk. */
	filePath?: string;
}

export interface ExercisePayload {
	id: string;
	title: string;
	instructions: string;
	type: ExerciseType;
	language: string;
	initialCode: string;
	expectedSolution: string;
	hints: string[];
	difficulty: ExerciseDifficulty;
}

export interface ExerciseDetails {
	kind: "exercise";
	exerciseId: string;
	exercise: ExercisePayload;
}

export interface QuizQuestion {
	id: string;
	question: string;
	type: QuizQuestionType;
	options?: string[];
	correctAnswer: string | string[];
	explanation?: string;
	points: number;
}

export interface QuizPayload {
	id: string;
	title: string;
	description?: string;
	questions: QuizQuestion[];
	totalPoints: number;
	timeLimitSeconds?: number;
}

export interface QuizDetails {
	kind: "quiz";
	quizId: string;
	quiz: QuizPayload;
}

export type TeachingToolDetails = ScaffoldDetails | LessonDetails | ExerciseDetails | QuizDetails;

// ============================================================================
// Progress (persisted at <agentDir>/learn/progress.json)
// ============================================================================

export const LEARN_PROGRESS_VERSION = 1;

export interface LessonProgress {
	completed: boolean;
	sectionsRead: string[];
	updatedAt: number;
}

export interface ExerciseProgress {
	attempts: number;
	solved: boolean;
	hintsUsed: number;
	updatedAt: number;
}

export interface QuizAttempt {
	quizId: string;
	score: number;
	total: number;
	takenAt: number;
}

export interface ThreadProgress {
	lessons: Record<string, LessonProgress>;
	exercises: Record<string, ExerciseProgress>;
	quizzes: QuizAttempt[];
}

export interface StreakState {
	current: number;
	longest: number;
	/** Local calendar day of the last activity, `YYYY-MM-DD`. */
	lastDay: string;
}

export interface GlobalLearnStats {
	lessonsCompleted: number;
	exercisesSolved: number;
	quizzesTaken: number;
	timeSpentMs: number;
	streak: StreakState;
	badges: string[];
}

export interface LearnProgress {
	version: number;
	settings: {
		level: LearnLevel;
		sound: boolean;
	};
	threads: Record<string, ThreadProgress>;
	global: GlobalLearnStats;
}

/** A lesson written by `display_lesson`, as listed for the dashboard. */
export interface LearnLessonSummary {
	id: string;
	title: string;
	/** Absolute path of the Markdown file, for the client to read. */
	path: string;
	updatedAt: number;
}

export function createEmptyThreadProgress(): ThreadProgress {
	return { lessons: {}, exercises: {}, quizzes: [] };
}

export function createEmptyLearnProgress(): LearnProgress {
	return {
		version: LEARN_PROGRESS_VERSION,
		settings: { level: "beginner", sound: true },
		threads: {},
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
