/**
 * Learn Mode tool cards: exercise, quiz, lesson and scaffold results.
 *
 * The engine returns everything needed to render and grade these offline (see
 * packages/coding-agent/src/core/learn/types.ts), so this component owns the
 * student interaction and reports outcomes to the progress store over RPC.
 *
 * v1 uses a textarea for the exercise editor rather than Monaco: the card sits
 * inside a virtualised transcript, and Monaco inside that list is the one
 * integration hazard worth deferring. Syntax highlighting is not the point of
 * the exercise; running it is.
 */

import { memo, useMemo, useState, type ReactNode } from "react";
import { BookOpen, Check, ChevronDown, GraduationCap, Lightbulb, RotateCcw, X } from "lucide-react";

import { useSessionStore } from "../../stores/session-store";
import { useLearnStore } from "../../stores/learn-store";
import { useUiStore } from "../../stores/ui-store";
import { MarkdownTextContent } from "../markdown/MarkdownText";
import { Button } from "../ui/Button";
import { cn } from "../../lib/cn.ts";
import { gradeAnswer, gradeQuestion, type LearnToolDetails } from "./learn-card-helpers";

// ---------------------------------------------------------------------------

function CardShell({
	icon,
	label,
	title,
	children,
}: {
	icon: ReactNode;
	label: string;
	title: string;
	children: ReactNode;
}): ReactNode {
	return (
		<div className="mx-1 my-1.5 overflow-hidden rounded-pi-xl border border-pi-border/70 bg-pi-surface-raised/40">
			<div className="flex items-center gap-2 border-b border-pi-border/60 px-3 py-2">
				<span className="flex h-5 w-5 items-center justify-center rounded-pi-sm bg-pi-accent-soft text-pi-accent">
					{icon}
				</span>
				<div className="min-w-0 flex-1">
					<div className="text-4xs font-semibold uppercase tracking-[0.08em] text-pi-text-faint">{label}</div>
					<div className="truncate text-xs font-medium text-pi-text">{title}</div>
				</div>
			</div>
			<div className="px-3 py-2.5">{children}</div>
		</div>
	);
}

// ---------------------------------------------------------------------------

function ExerciseCard({ details }: { details: Extract<LearnToolDetails, { kind: "exercise" }> }): ReactNode {
	const exercise = details.exercise;
	const sessionId = useSessionStore((s) => s.sessionId);
	const record = useLearnStore((s) => s.record);
	const [code, setCode] = useState(exercise.initialCode);
	const [revealed, setRevealed] = useState(0);
	const [result, setResult] = useState<"correct" | "wrong" | null>(null);
	const [attempts, setAttempts] = useState(0);

	const submit = async (): Promise<void> => {
		const correct = gradeAnswer(code, exercise.expectedSolution);
		setResult(correct ? "correct" : "wrong");
		setAttempts((n) => n + 1);
		await record({
			kind: "exercise",
			threadId: sessionId ?? "local",
			exerciseId: details.exerciseId,
			solved: correct,
			hintsUsed: revealed,
		});
	};

	const reset = (): void => {
		setCode(exercise.initialCode);
		setResult(null);
	};

	return (
		<CardShell icon={<GraduationCap className="h-3 w-3" />} label={`Exercise · ${exercise.difficulty}`} title={exercise.title}>
			<div className="mb-2 text-xs leading-relaxed text-pi-text-secondary">
				<MarkdownTextContent text={exercise.instructions} isRunning={false} />
			</div>

			<textarea
				value={code}
				onChange={(event) => setCode(event.target.value)}
				spellCheck={false}
				rows={Math.min(16, Math.max(4, code.split("\n").length))}
				className="w-full resize-y rounded-pi-md border border-pi-border bg-pi-bg/60 px-2.5 py-2 font-mono text-xs leading-relaxed text-pi-text focus:border-pi-accent focus:outline-none"
				aria-label={`${exercise.language} solution`}
			/>

			<div className="mt-2 flex flex-wrap items-center gap-2">
				<Button size="sm" variant="primary" onClick={() => void submit()} disabled={code.trim().length === 0}>
					Check answer
				</Button>
				{exercise.hints.length > 0 && (
					<Button
						size="sm"
						variant="ghost"
						icon={Lightbulb}
						onClick={() => setRevealed((n) => Math.min(n + 1, exercise.hints.length))}
						disabled={revealed >= exercise.hints.length}
					>
						{revealed === 0 ? "Hint" : `Hint ${revealed}/${exercise.hints.length}`}
					</Button>
				)}
				<Button size="sm" variant="ghost" icon={RotateCcw} onClick={reset}>
					Reset
				</Button>
				{attempts > 0 && (
					<span className="text-3xs text-pi-text-faint">
						{attempts} attempt{attempts === 1 ? "" : "s"}
					</span>
				)}
			</div>

			{revealed > 0 && (
				<ol className="mt-2 space-y-1">
					{exercise.hints.slice(0, revealed).map((hint, index) => (
						<li
							key={`${exercise.id}-hint-${index}`}
							className="flex gap-2 rounded-pi-sm bg-pi-warning/10 px-2 py-1.5 text-2xs leading-relaxed text-pi-text-secondary"
						>
							<span className="font-semibold text-pi-warning">{index + 1}</span>
							<span>{hint}</span>
						</li>
					))}
				</ol>
			)}

			{result && (
				<div
					className={cn(
						"mt-2 rounded-pi-sm px-2 py-1.5 text-2xs",
						result === "correct" ? "bg-pi-success/10 text-pi-success" : "bg-pi-error/10 text-pi-error",
					)}
					role="status"
				>
					{result === "correct"
						? "Correct. Nice work."
						: attempts >= 2
							? "Not quite yet. Reveal another hint or ask for a walkthrough."
							: "Not quite. Try once more before asking for the answer."}
				</div>
			)}
		</CardShell>
	);
}

// ---------------------------------------------------------------------------

function QuizCard({ details }: { details: Extract<LearnToolDetails, { kind: "quiz" }> }): ReactNode {
	const quiz = details.quiz;
	const sessionId = useSessionStore((s) => s.sessionId);
	const record = useLearnStore((s) => s.record);
	const [answers, setAnswers] = useState<Record<string, string | string[]>>({});
	const [submitted, setSubmitted] = useState(false);

	const score = useMemo(
		() =>
			quiz.questions.reduce(
				(sum, question) => sum + (gradeQuestion(question, answers[question.id]) ? question.points : 0),
				0,
			),
		[quiz.questions, answers],
	);

	const submit = async (): Promise<void> => {
		setSubmitted(true);
		await record({
			kind: "quiz",
			threadId: sessionId ?? "local",
			quizId: details.quizId,
			score,
			total: quiz.totalPoints,
		});
	};

	const setAnswer = (questionId: string, value: string | string[]): void => {
		if (submitted) return;
		setAnswers((current) => ({ ...current, [questionId]: value }));
	};

	return (
		<CardShell
			icon={<BookOpen className="h-3 w-3" />}
			label={`Quiz · ${quiz.questions.length} question${quiz.questions.length === 1 ? "" : "s"}`}
			title={quiz.title}
		>
			{quiz.description && (
				<div className="mb-2 text-xs text-pi-text-secondary">
					<MarkdownTextContent text={quiz.description} isRunning={false} />
				</div>
			)}

			<ol className="space-y-3">
				{quiz.questions.map((question, index) => {
					const answer = answers[question.id];
					const correct = submitted ? gradeQuestion(question, answer) : null;
					return (
						<li key={question.id} className="rounded-pi-md border border-pi-border/60 px-2.5 py-2">
							<div className="flex items-start gap-2">
								<span className="mt-0.5 font-mono text-3xs text-pi-text-faint">{index + 1}</span>
								<div className="flex-1 text-xs leading-relaxed text-pi-text">{question.question}</div>
								{submitted && (
									<span className={correct ? "text-pi-success" : "text-pi-error"}>
										{correct ? <Check className="h-3.5 w-3.5" /> : <X className="h-3.5 w-3.5" />}
									</span>
								)}
							</div>

							<div className="mt-2 space-y-1 pl-5">
								{question.type === "text" ? (
									<input
										type="text"
										value={typeof answer === "string" ? answer : ""}
										onChange={(event) => setAnswer(question.id, event.target.value)}
										disabled={submitted}
										className="w-full rounded-pi-sm border border-pi-border bg-pi-bg/60 px-2 py-1 text-xs text-pi-text focus:border-pi-accent focus:outline-none disabled:opacity-70"
									/>
								) : (
									(question.options ?? (question.type === "true_false" ? ["true", "false"] : [])).map(
										(option) => {
											const multi = question.type === "multiple_choice";
											const selected = multi
												? Array.isArray(answer) && answer.includes(option)
												: answer === option;
											const isExpected = Array.isArray(question.correctAnswer)
												? question.correctAnswer.includes(option)
												: question.correctAnswer === option;
											return (
												<label
													key={option}
													className={cn(
														"flex cursor-pointer items-center gap-2 rounded-pi-sm px-1.5 py-1 text-xs",
														selected ? "bg-pi-accent-soft text-pi-text" : "text-pi-text-secondary",
														submitted && isExpected && "text-pi-success",
														submitted && selected && !isExpected && "text-pi-error",
													)}
												>
													<input
														type={multi ? "checkbox" : "radio"}
														name={`${details.quizId}-${question.id}`}
														checked={selected}
														disabled={submitted}
														onChange={() => {
															if (!multi) {
																setAnswer(question.id, option);
																return;
															}
															const current = Array.isArray(answer) ? answer : [];
															setAnswer(
																question.id,
																current.includes(option)
																	? current.filter((entry) => entry !== option)
																	: [...current, option],
															);
														}}
														className="accent-pi-accent"
													/>
													<span>{option}</span>
												</label>
											);
										},
									)
								)}
							</div>

							{submitted && question.explanation && (
								<div className="mt-1.5 pl-5 text-2xs leading-relaxed text-pi-text-muted">
									{question.explanation}
								</div>
							)}
						</li>
					);
				})}
			</ol>

			<div className="mt-2.5 flex items-center gap-2">
				{!submitted ? (
					<Button size="sm" variant="primary" onClick={() => void submit()}>
						Submit quiz
					</Button>
				) : (
					<span className="text-xs font-medium text-pi-text">
						{score} / {quiz.totalPoints}
						<span className="ml-2 text-2xs text-pi-text-muted">
							{quiz.totalPoints > 0 ? `${Math.round((score / quiz.totalPoints) * 100)}%` : ""}
						</span>
					</span>
				)}
			</div>
		</CardShell>
	);
}

// ---------------------------------------------------------------------------

function LessonCard({ details }: { details: Extract<LearnToolDetails, { kind: "lesson" }> }): ReactNode {
	const setSelectedLessonPath = useUiStore((s) => s.setSelectedLessonPath);
	const refreshLessons = useLearnStore((s) => s.refreshLessons);
	return (
		<CardShell icon={<BookOpen className="h-3 w-3" />} label="Lesson" title={details.title}>
			<div className="flex flex-wrap items-center gap-2">
				{details.filePath ? (
					<Button
						size="sm"
						variant="ghost"
						icon={BookOpen}
						onClick={() => {
							setSelectedLessonPath(details.filePath!);
							void refreshLessons();
						}}
					>
						Read lesson
					</Button>
				) : (
					<span className="text-2xs text-pi-text-muted">Lesson saved in the transcript only.</span>
				)}
			</div>
		</CardShell>
	);
}

function ScaffoldCard({ details }: { details: Extract<LearnToolDetails, { kind: "scaffold" }> }): ReactNode {
	const [expanded, setExpanded] = useState(false);
	return (
		<div className="mx-1 my-1 rounded-pi-md border border-dashed border-pi-border/60 px-2.5 py-1.5">
			<button
				onClick={() => setExpanded((v) => !v)}
				className="flex w-full items-center gap-1.5 text-left text-2xs text-pi-text-muted"
			>
				<ChevronDown className={cn("h-3 w-3 transition-smooth", expanded && "rotate-180")} />
				<span>Lesson scaffold</span>
			</button>
			{expanded && (
				<pre className="mt-1.5 whitespace-pre-wrap font-mono text-3xs leading-relaxed text-pi-text-faint">
					{details.template}
				</pre>
			)}
		</div>
	);
}

export const LearnToolCard = memo(function LearnToolCard({ details }: { details: LearnToolDetails }): ReactNode {
	switch (details.kind) {
		case "exercise":
			return <ExerciseCard details={details} />;
		case "quiz":
			return <QuizCard details={details} />;
		case "lesson":
			return <LessonCard details={details} />;
		case "scaffold":
			return <ScaffoldCard details={details} />;
	}
});

/** Names handled here; the transcript falls back to the generic renderer otherwise. */
export const LEARN_TOOL_NAMES = new Set([
	"explain_code",
	"teach_concept",
	"create_lesson_plan",
	"create_exercise",
	"create_quiz",
	"display_lesson",
]);


export type { ExercisePayload, QuizPayload, QuizQuestion } from "./learn-card-helpers";
