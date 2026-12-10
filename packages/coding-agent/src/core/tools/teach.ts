/**
 * Teaching tools for Learn Mode.
 *
 * Two shapes:
 *
 * - Scaffolds (`explain_code`, `teach_concept`, `create_lesson_plan`) return a
 *   structure the model then fills in. The renderer shows a "preparing" state;
 *   the content reaches the student as normal assistant text or via
 *   `display_lesson`.
 *
 * - Artifacts (`create_exercise`, `create_quiz`, `display_lesson`) return a
 *   complete payload. The result must be renderable offline, with no follow-up
 *   model call and no network access, which is why the full exercise or quiz
 *   lives in `details` rather than being fetched later.
 *
 * Contracts live in ../learn/types.ts. Treat them as a wire format.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { StringEnum } from "@earendil-works/pi-ai";
import { Text } from "@earendil-works/pi-tui";
import { type Static, Type } from "typebox";
import { getAgentDir } from "../../config.ts";

import type { ToolDefinition } from "../extensions/types.ts";
import type {
	CreateLessonPlanArgs,
	ExerciseDetails,
	ExplainCodeArgs,
	LessonDetails,
	QuizDetails,
	QuizQuestion,
	ScaffoldDetails,
	TeachConceptArgs,
	TeachingToolDetails,
} from "../learn/types.ts";

const LEVEL = StringEnum(["beginner", "intermediate", "advanced"] as const, {
	description: 'Student level: "beginner", "intermediate", or "advanced".',
});

// ============================================================================
// explain_code
// ============================================================================

const explainCodeSchema = Type.Object(
	{
		code: Type.String({ minLength: 1, description: "The code to explain." }),
		language: Type.String({ description: "Language of the snippet, e.g. typescript, python." }),
		level: LEVEL,
		focus: Type.Optional(
			Type.String({ description: "Optional emphasis, e.g. 'the async flow' or 'why this mutates state'." }),
		),
	},
	{ additionalProperties: false },
);

export type ExplainCodeInput = Static<typeof explainCodeSchema>;

function explainTemplate(args: ExplainCodeArgs): string {
	const focus = args.focus?.trim() ? `\nFocus: ${args.focus.trim()}` : "";
	return [
		`Explain this ${args.language} code line by line for a ${args.level} student.${focus}`,
		"",
		"Structure:",
		"1. What the code does in one sentence.",
		"2. Walk through it in order, naming each construct the first time it appears.",
		"3. Call out the one thing a student usually gets wrong here.",
		"",
		"Do not rewrite the code unless the student asked for an alternative.",
	].join("\n");
}

export function createExplainCodeToolDefinition(): ToolDefinition<typeof explainCodeSchema, ScaffoldDetails> {
	return {
		name: "explain_code",
		label: "Explain code",
		description:
			"Explain a code snippet line by line at the student's level. Use when a student asks what code does, or when reviewing code they wrote or found. Returns a structure to fill in: write the explanation as normal assistant text.",
		promptSnippet: "Explain code at the student's level",
		parameters: explainCodeSchema,
		async execute(_id, args: ExplainCodeInput) {
			const details: ScaffoldDetails = { kind: "scaffold", template: explainTemplate(args) };
			return { content: [{ type: "text", text: details.template }], details };
		},
		renderCall(args, theme, context) {
			const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
			text.setText(
				`${theme.fg("toolTitle", theme.bold("explain_code"))} ${theme.fg("muted", `${args.language} · ${args.level}`)}`,
			);
			return text;
		},
		renderResult(_result, _options, theme, context) {
			const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
			text.setText(theme.fg("dim", "Preparing an explanation"));
			return text;
		},
	};
}

// ============================================================================
// teach_concept
// ============================================================================

const teachConceptSchema = Type.Object(
	{
		concept: Type.String({ minLength: 1, description: "The concept to teach, e.g. 'closures' or 'HTTP caching'." }),
		level: LEVEL,
		language: Type.Optional(Type.String({ description: "Language to use for examples." })),
		context: Type.Optional(Type.String({ description: "What the student is working on, for a relevant example." })),
	},
	{ additionalProperties: false },
);

export type TeachConceptInput = Static<typeof teachConceptSchema>;

function conceptTemplate(args: TeachConceptArgs): string {
	const language = args.language ? `\nExample language: ${args.language}` : "";
	const context = args.context?.trim() ? `\nStudent context: ${args.context.trim()}` : "";
	return [
		`Teach "${args.concept}" to a ${args.level} student.${language}${context}`,
		"",
		"Structure:",
		"1. One-sentence definition, no jargon.",
		"2. A real-world analogy.",
		"3. A minimal code example, annotated.",
		"4. The mistake people make most often.",
		"5. One short exercise to try next (use create_exercise if they want to type it).",
	].join("\n");
}

export function createTeachConceptToolDefinition(): ToolDefinition<typeof teachConceptSchema, ScaffoldDetails> {
	return {
		name: "teach_concept",
		label: "Teach concept",
		description:
			"Teach a programming concept from scratch at the student's level: definition, analogy, worked example, common mistake. Use when introducing a new idea. Returns a structure to fill in: write the lesson as normal assistant text.",
		promptSnippet: "Teach a concept from scratch",
		parameters: teachConceptSchema,
		async execute(_id, args: TeachConceptInput) {
			const details: ScaffoldDetails = { kind: "scaffold", template: conceptTemplate(args) };
			return { content: [{ type: "text", text: details.template }], details };
		},
		renderCall(args, theme, context) {
			const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
			text.setText(
				`${theme.fg("toolTitle", theme.bold("teach_concept"))} ${theme.fg("muted", `${args.concept} · ${args.level}`)}`,
			);
			return text;
		},
		renderResult(_result, _options, theme, context) {
			const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
			text.setText(theme.fg("dim", "Preparing a lesson"));
			return text;
		},
	};
}

// ============================================================================
// create_lesson_plan
// ============================================================================

const lessonPlanSchema = Type.Object(
	{
		goal: Type.String({ minLength: 1, description: "What the student wants to learn or build." }),
		level: LEVEL,
		time_available: Type.Optional(Type.Number({ description: "Minutes available, if the student said." })),
	},
	{ additionalProperties: false },
);

export type CreateLessonPlanInput = Static<typeof lessonPlanSchema>;

function planTemplate(args: CreateLessonPlanArgs): string {
	const time = args.time_available ? `\nTime available: ${args.time_available} minutes` : "";
	return [
		`Build a learning path: "${args.goal}" for a ${args.level} student.${time}`,
		"",
		"Return 3 to 6 modules, each with: a title, one-line objective, the concepts it covers,",
		"and a small thing the student builds to prove they understood it.",
		"Order them so each module only needs what the previous one taught.",
	].join("\n");
}

export function createLessonPlanToolDefinition(): ToolDefinition<typeof lessonPlanSchema, ScaffoldDetails> {
	return {
		name: "create_lesson_plan",
		label: "Lesson plan",
		description:
			"Create a multi-step learning path for a topic or project. Use when a student wants to learn something comprehensively. Returns a structure to fill in: write the plan as normal assistant text.",
		promptSnippet: "Plan a multi-step learning path",
		parameters: lessonPlanSchema,
		async execute(_id, args: CreateLessonPlanInput) {
			const details: ScaffoldDetails = { kind: "scaffold", template: planTemplate(args) };
			return { content: [{ type: "text", text: details.template }], details };
		},
		renderCall(args, theme, context) {
			const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
			text.setText(
				`${theme.fg("toolTitle", theme.bold("create_lesson_plan"))} ${theme.fg("muted", `${args.goal} · ${args.level}`)}`,
			);
			return text;
		},
		renderResult(_result, _options, theme, context) {
			const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
			text.setText(theme.fg("dim", "Preparing a learning path"));
			return text;
		},
	};
}

// ============================================================================
// create_exercise
// ============================================================================

const createExerciseSchema = Type.Object(
	{
		title: Type.String({ minLength: 1, description: "Short title for the exercise." }),
		instructions: Type.String({
			minLength: 1,
			description: "What the student must do: requirements, constraints, expected behaviour.",
		}),
		type: StringEnum(["fill_blank", "fix_bug", "write_function", "extend_code"] as const, {
			description: "Exercise kind.",
		}),
		language: Type.String({ description: "Language for the editor and syntax highlighting." }),
		initial_code: Type.String({ description: "Starter code the student sees." }),
		expected_solution: Type.String({
			description: "Canonical correct answer. Compared whitespace-normalised for instant validation.",
		}),
		hints: Type.Optional(
			Type.Array(Type.String(), {
				maxItems: 3,
				description: "1 to 3 progressive hints, vague to specific. Revealed one at a time.",
			}),
		),
		difficulty: Type.Optional(
			StringEnum(["easy", "medium", "hard"] as const, { description: "Difficulty, default medium." }),
		),
	},
	{ additionalProperties: false },
);

export type CreateExerciseInput = Static<typeof createExerciseSchema>;

let exerciseCounter = 0;

export function createExerciseToolDefinition(): ToolDefinition<typeof createExerciseSchema, ExerciseDetails> {
	return {
		name: "create_exercise",
		label: "Exercise",
		description:
			"Create an interactive practice exercise that renders a live editor inline. The student writes code and submits it for instant validation against the expected solution, revealing progressive hints on demand. Pass the full content in one call; do not also call display_lesson for the same exercise.",
		promptSnippet: "Set an interactive coding exercise",
		parameters: createExerciseSchema,
		async execute(_id, args: CreateExerciseInput) {
			exerciseCounter += 1;
			const exerciseId = `ex-${Date.now().toString(36)}-${exerciseCounter}`;
			const details: ExerciseDetails = {
				kind: "exercise",
				exerciseId,
				exercise: {
					id: exerciseId,
					title: args.title.trim(),
					instructions: args.instructions.trim(),
					type: args.type,
					language: args.language.trim() || "text",
					initialCode: args.initial_code,
					expectedSolution: args.expected_solution,
					hints: (args.hints ?? []).filter((hint) => hint.trim().length > 0).slice(0, 3),
					difficulty: args.difficulty ?? "medium",
				},
			};
			return {
				content: [
					{
						type: "text",
						text: `Exercise "${details.exercise.title}" is open in the student's editor. Wait for their attempt before revealing the solution.`,
					},
				],
				details,
			};
		},
		renderCall(args, theme, context) {
			const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
			text.setText(
				`${theme.fg("toolTitle", theme.bold("create_exercise"))} ${theme.fg("muted", `${args.title} · ${args.type}`)}`,
			);
			return text;
		},
		renderResult(result, _options, theme, context) {
			const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
			const exercise = result.details?.exercise;
			if (!exercise) {
				text.setText(theme.fg("dim", "Exercise"));
				return text;
			}
			text.setText(
				`${theme.fg("success", "exercise ready")} ${theme.fg("text", exercise.title)} ${theme.fg("dim", `· ${exercise.hints.length} hint${exercise.hints.length === 1 ? "" : "s"}`)}`,
			);
			return text;
		},
	};
}

// ============================================================================
// create_quiz
// ============================================================================

const quizQuestionSchema = Type.Object(
	{
		id: Type.String({ minLength: 1, description: "Stable id for this question, e.g. q1." }),
		question: Type.String({ minLength: 1, description: "The question text." }),
		type: StringEnum(["multiple_choice", "single_choice", "text", "true_false"] as const, {
			description: "Question kind.",
		}),
		options: Type.Optional(Type.Array(Type.String(), { description: "Options; omit for text answers." })),
		correct_answer: Type.Union([Type.String(), Type.Array(Type.String())], {
			description: "The correct option(s) (exact option text) or the expected text.",
		}),
		explanation: Type.Optional(Type.String({ description: "Shown after the student answers." })),
		points: Type.Optional(Type.Number({ description: "Points for this question, default 1." })),
	},
	{ additionalProperties: false },
);

const createQuizSchema = Type.Object(
	{
		title: Type.String({ minLength: 1, description: "Quiz title." }),
		description: Type.Optional(Type.String({ description: "One-line description." })),
		questions: Type.Array(quizQuestionSchema, { minItems: 1, description: "Quiz questions." }),
		total_points: Type.Optional(Type.Number({ description: "Optional override; defaults to the sum of points." })),
		time_limit_seconds: Type.Optional(Type.Number({ description: "Optional time limit." })),
	},
	{ additionalProperties: false },
);

export type CreateQuizInput = Static<typeof createQuizSchema>;

let quizCounter = 0;

export function createQuizToolDefinition(): ToolDefinition<typeof createQuizSchema, QuizDetails> {
	return {
		name: "create_quiz",
		label: "Quiz",
		description:
			"Create an interactive quiz to check the student's understanding. The student answers, submits, and gets an immediate score plus a per-question explanation. Use after teaching a concept, not instead of it.",
		promptSnippet: "Set a knowledge check quiz",
		parameters: createQuizSchema,
		async execute(_id, args: CreateQuizInput) {
			quizCounter += 1;
			const quizId = `quiz-${Date.now().toString(36)}-${quizCounter}`;
			const questions: QuizQuestion[] = args.questions.map((question, index) => ({
				id: question.id.trim() || `q${index + 1}`,
				question: question.question.trim(),
				type: question.type,
				...(question.options && question.options.length > 0 ? { options: question.options } : {}),
				correctAnswer: question.correct_answer,
				...(question.explanation ? { explanation: question.explanation } : {}),
				points: question.points ?? 1,
			}));
			const computedTotal = questions.reduce((sum, question) => sum + question.points, 0);
			const details: QuizDetails = {
				kind: "quiz",
				quizId,
				quiz: {
					id: quizId,
					title: args.title.trim(),
					...(args.description ? { description: args.description } : {}),
					questions,
					totalPoints: args.total_points ?? computedTotal,
					...(args.time_limit_seconds ? { timeLimitSeconds: args.time_limit_seconds } : {}),
				},
			};
			return {
				content: [
					{
						type: "text",
						text: `Quiz "${details.quiz.title}" is open: ${questions.length} question${questions.length === 1 ? "" : "s"}, ${details.quiz.totalPoints} points. Wait for the student to submit before discussing answers.`,
					},
				],
				details,
			};
		},
		renderCall(args, theme, context) {
			const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
			text.setText(
				`${theme.fg("toolTitle", theme.bold("create_quiz"))} ${theme.fg("muted", `${args.title} · ${args.questions.length}q`)}`,
			);
			return text;
		},
		renderResult(result, _options, theme, context) {
			const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
			const quiz = result.details?.quiz;
			if (!quiz) {
				text.setText(theme.fg("dim", "Quiz"));
				return text;
			}
			text.setText(
				`${theme.fg("success", "quiz ready")} ${theme.fg("text", quiz.title)} ${theme.fg("dim", `· ${quiz.questions.length} questions · ${quiz.totalPoints} points`)}`,
			);
			return text;
		},
	};
}

// ============================================================================
// display_lesson
// ============================================================================

const displayLessonSchema = Type.Object(
	{
		title: Type.String({ minLength: 1, description: "Lesson title." }),
		content: Type.String({ minLength: 1, description: "Lesson body as Markdown." }),
	},
	{ additionalProperties: false },
);

export type DisplayLessonInput = Static<typeof displayLessonSchema>;

const MAX_LESSON_BYTES = 256 * 1024;

function slugify(title: string): string {
	const slug = title
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 60);
	return slug || "lesson";
}

export function createDisplayLessonToolDefinition(): ToolDefinition<typeof displayLessonSchema, LessonDetails> {
	return {
		name: "display_lesson",
		label: "Lesson",
		description:
			"Render a finished Markdown lesson in a dedicated preview. Use for a complete lesson body; do not use it for a single explanation or for the same exercise you passed to create_exercise.",
		promptSnippet: "Show a lesson in the preview pane",
		parameters: displayLessonSchema,
		async execute(_id, args: DisplayLessonInput) {
			const lessonId = `${slugify(args.title)}-${Date.now().toString(36)}`;
			const details: LessonDetails = { kind: "lesson", lessonId, title: args.title.trim() };

			// Persist best-effort: losing the file must not lose the lesson, since
			// the content is returned to the renderer either way.
			if (Buffer.byteLength(args.content, "utf-8") <= MAX_LESSON_BYTES) {
				try {
					const dir = join(getAgentDir(), "learn", "lessons");
					mkdirSync(dir, { recursive: true });
					const filePath = join(dir, `${lessonId}.md`);
					writeFileSync(filePath, args.content, "utf-8");
					details.filePath = filePath;
				} catch {
					// Non-fatal: the lesson still renders from the tool result.
				}
			}

			return {
				content: [
					{
						type: "text",
						text: `Lesson "${details.title}" is open in the preview pane. Continue in the chat; do not repeat the lesson body.`,
					},
				],
				details,
			};
		},
		renderCall(args, theme, context) {
			const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
			text.setText(`${theme.fg("toolTitle", theme.bold("display_lesson"))} ${theme.fg("muted", args.title)}`);
			return text;
		},
		renderResult(result, _options, theme, context) {
			const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
			const lesson = result.details;
			text.setText(
				lesson?.title
					? `${theme.fg("success", "lesson open")} ${theme.fg("text", lesson.title)}`
					: theme.fg("dim", "Lesson"),
			);
			return text;
		},
	};
}

// ============================================================================
// Aggregates
// ============================================================================

export type TeachingToolName =
	| "explain_code"
	| "teach_concept"
	| "create_lesson_plan"
	| "create_exercise"
	| "create_quiz"
	| "display_lesson";

export const TEACHING_TOOL_NAMES: readonly TeachingToolName[] = [
	"explain_code",
	"teach_concept",
	"create_lesson_plan",
	"create_exercise",
	"create_quiz",
	"display_lesson",
];

export type TeachingToolDetailsOfName = TeachingToolDetails;

export function createTeachingToolDefinitions() {
	return {
		explain_code: createExplainCodeToolDefinition(),
		teach_concept: createTeachConceptToolDefinition(),
		create_lesson_plan: createLessonPlanToolDefinition(),
		create_exercise: createExerciseToolDefinition(),
		create_quiz: createQuizToolDefinition(),
		display_lesson: createDisplayLessonToolDefinition(),
	};
}
