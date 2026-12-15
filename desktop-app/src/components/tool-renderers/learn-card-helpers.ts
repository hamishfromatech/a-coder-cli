/**
 * Pure Learn-card logic: payload narrowing and answer grading.
 *
 * Separate from LearnToolCard.tsx so the grading rules can be tested without
 * mounting the card (which imports the RPC client and, through it, Tauri).
 */

export type LearnLevel = "beginner" | "intermediate" | "advanced";

export interface ExercisePayload {
	id: string;
	title: string;
	instructions: string;
	type: "fill_blank" | "fix_bug" | "write_function" | "extend_code";
	language: string;
	initialCode: string;
	expectedSolution: string;
	hints: string[];
	difficulty: "easy" | "medium" | "hard";
}

export interface QuizQuestion {
	id: string;
	question: string;
	type: "multiple_choice" | "single_choice" | "text" | "true_false";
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

export type LearnToolDetails =
	| { kind: "scaffold"; template: string }
	| { kind: "lesson"; lessonId: string; title: string; filePath?: string }
	| { kind: "exercise"; exerciseId: string; exercise: ExercisePayload }
	| { kind: "quiz"; quizId: string; quiz: QuizPayload };

/** Narrow an unknown tool-result details payload to a Learn card payload. */
export function readLearnDetails(details: unknown): LearnToolDetails | null {
	if (!details || typeof details !== "object") return null;
	const kind = (details as { kind?: unknown }).kind;
	if (kind !== "scaffold" && kind !== "lesson" && kind !== "exercise" && kind !== "quiz") return null;
	return details as LearnToolDetails;
}

/**
 * Comparison key for an exercise answer.
 *
 * Whitespace is removed entirely (not just collapsed), because `a - 1` and
 * `a-1` are the same program and a student should not fail on spacing. String
 * literals are preserved verbatim: `"a b"` and `"ab"` are different answers.
 * Comments are stripped first so a student's notes do not change the verdict.
 */
export function normalizeAnswer(code: string): string {
	const stripped = code
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

	let out = "";
	let quote: string | null = null;
	for (let i = 0; i < stripped.length; i++) {
		const char = stripped[i]!;
		if (quote) {
			out += char;
			if (char === "\\") {
				out += stripped[++i] ?? "";
				continue;
			}
			if (char === quote) quote = null;
			continue;
		}
		if (char === '"' || char === "'" || char === "`") {
			quote = char;
			out += char;
			continue;
		}
		if (/\s/.test(char)) continue;
		out += char;
	}
	return out;
}

export function gradeAnswer(submitted: string, expected: string): boolean {
	return normalizeAnswer(submitted) === normalizeAnswer(expected);
}

function sameSet(a: string[], b: string[]): boolean {
	if (a.length !== b.length) return false;
	const left = [...a].map((entry) => entry.trim()).sort();
	const right = [...b].map((entry) => entry.trim()).sort();
	return left.every((entry, index) => entry === right[index]);
}

export function gradeQuestion(question: QuizQuestion, answer: string | string[] | undefined): boolean {
	if (answer === undefined) return false;
	const expected = question.correctAnswer;
	if (Array.isArray(expected)) {
		const given = Array.isArray(answer) ? answer : [answer];
		return sameSet(given, expected);
	}
	if (Array.isArray(answer)) return answer.length === 1 && answer[0]?.trim() === expected.trim();
	if (question.type === "text") return normalizeAnswer(answer) === normalizeAnswer(expected);
	return answer.trim().toLowerCase() === expected.trim().toLowerCase();
}

/**
 * Monaco language id for an exercise's `language` field.
 *
 * The engine names languages the way a person would ("python", "typescript", "c++",
 * "shell"), Monaco names them the way its tokenizer does. Anything unrecognised falls back to
 * plain text: a wrong grammar colours the code misleadingly, which is worse than no colour at all.
 */
const MONACO_LANGUAGE: Record<string, string> = {
	js: "javascript",
	ts: "typescript",
	py: "python",
	rb: "ruby",
	rs: "rust",
	csharp: "csharp",
	"c#": "csharp",
	cplusplus: "cpp",
	"c++": "cpp",
	sh: "shell",
	bash: "shell",
	zsh: "shell",
	sql: "sql",
	html: "html",
	css: "css",
};

export function monacoLanguageOf(language: string | undefined): string {
	if (!language) return "plaintext";
	const key = language.trim().toLowerCase();
	return MONACO_LANGUAGE[key] ?? key;
}
