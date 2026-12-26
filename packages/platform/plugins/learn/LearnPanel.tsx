/**
 * Learn Mode panel: progress dashboard plus a lesson reader.
 *
 * Both halves come from the engine: `learn_get_progress` owns the stats, streak
 * and badges, `learn_list_lessons` lists the Markdown `display_lesson` wrote.
 * The reader renders that Markdown with the app's normal renderer, so lessons
 * get KaTeX, Mermaid and Shiki for free and need no network (the IDE shelled out
 * to a standalone HTML file with CDN assets).
 */

import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
	ArrowLeft,
	Award,
	BookOpen,
	Check,
	ChevronRight,
	Flame,
	GraduationCap,
	Loader2,
	Puzzle,
	RefreshCw,
} from "lucide-react";

import { MarkdownTextContent } from "@a-coder/plugin-ui";
import { cn } from "@a-coder/plugin-ui";
import { learnReadTextFile, learnThreadSessionId, openLessonInEditor } from "./api.ts";
import { useLearnUiStore } from "./ui-store.ts";
import { isLessonCompleted, lessonIdFromPath } from "./learn-helpers.ts";
import { useLearnStore } from "./store.ts";

function LessonReader({ path, title, onBack }: { path: string; title: string; onBack: () => void }): ReactNode {
	const [content, setContent] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const record = useLearnStore((s) => s.record);
	const sessionId = learnThreadSessionId();
	const lessonId = lessonIdFromPath(path);

	useEffect(() => {
		let cancelled = false;
		setContent(null);
		setError(null);
		void learnReadTextFile(path)
			.then((text: string) => {
				if (cancelled) return;
				setContent(text);
				// Opening the reader means the lesson was delivered; it counts once.
				void record({ kind: "lesson", threadId: sessionId ?? "local", lessonId, completed: true });
			})
			.catch((e: unknown) => {
				if (!cancelled) setError(e instanceof Error ? e.message : String(e));
			});
		return () => {
			cancelled = true;
		};
	}, [path, lessonId, record, sessionId]);

	const openInEditor = (): void => {
		void openLessonInEditor(path).catch(() => undefined);
	};

	return (
		<div className="flex h-full min-h-0 flex-col">
			<div className="flex shrink-0 items-center gap-1.5 border-b border-pi-border px-2 py-2">
				<button
					type="button"
					onClick={onBack}
					className="flex h-6 shrink-0 items-center gap-1 rounded-pi-md px-1.5 text-2xs text-pi-text-muted transition-hover hover:bg-pi-surface-raised hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none"
				>
					<ArrowLeft className="h-3 w-3" aria-hidden />
					Lessons
				</button>
				<span
					className="min-w-0 flex-1 truncate font-serif text-sm leading-tight tracking-tight text-pi-text"
					title={title}
				>
					{title}
				</span>
				<button
					type="button"
					onClick={openInEditor}
					className="h-6 shrink-0 rounded-pi-md px-2 text-2xs text-pi-text-muted transition-hover hover:bg-pi-surface-raised hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none"
				>
					Open file
				</button>
			</div>
			<div className="min-h-0 flex-1 overflow-auto px-4 py-3">
				{error ? (
					<div className="rounded-pi-md bg-pi-error-soft px-2.5 py-1.5 text-2xs text-pi-error">{error}</div>
				) : content === null ? (
					<div className="flex items-center gap-2 text-2xs text-pi-text-muted">
						<Loader2 className="h-3 w-3 animate-spin" /> Loading lesson…
					</div>
				) : (
					<div className="text-[13px] leading-relaxed text-pi-text">
						<MarkdownTextContent text={content} isRunning={false} />
					</div>
				)}
			</div>
		</div>
	);
}

function Stat({
	icon,
	label,
	value,
	sub,
}: {
	icon: ReactNode;
	label: string;
	value: string;
	sub?: string;
}): ReactNode {
	return (
		<div className="min-w-0 px-3 py-2.5">
			<div className="flex items-center gap-1 font-mono text-4xs uppercase tracking-[0.16em] text-pi-text-faint">
				{icon}
				<span className="truncate">{label}</span>
			</div>
			<div className="mt-1 font-mono text-sm font-medium tabular-nums leading-none text-pi-text">
				{value}
			</div>
			{sub && <div className="mt-1 font-mono text-4xs leading-none text-pi-text-faint">{sub}</div>}
		</div>
	);
}

function SectionLabel({ icon, title, count }: { icon: ReactNode; title: string; count?: string }): ReactNode {
	return (
		<div className="mb-2 flex items-center gap-1.5 font-mono text-3xs uppercase tracking-[0.16em] text-pi-text-faint">
			{icon}
			<span>{title}</span>
			{count !== undefined && <span className="ml-auto tabular-nums tracking-normal text-pi-text-muted">{count}</span>}
		</div>
	);
}

export function LearnPanel(): ReactNode {
	const progress = useLearnStore((s) => s.progress);
	const badges = useLearnStore((s) => s.badges);
	const lessons = useLearnStore((s) => s.lessons);
	const loading = useLearnStore((s) => s.loading);
	const loadError = useLearnStore((state) => state.loadError);
	const loaded = useLearnStore((s) => s.loaded);
	const refresh = useLearnStore((s) => s.refresh);
	const selectedLessonPath = useLearnUiStore((s) => s.selectedLessonPath);
	const setSelectedLessonPath = useLearnUiStore((s) => s.setSelectedLessonPath);

	// Retry on mount as well as on a failed attempt: reopening this tab is the recovery path users
	// actually find, and `refresh` is idempotent.
	useEffect(() => {
		if (!loaded) void refresh();
	}, [loaded, refresh]);

	const selected = useMemo(
		() => lessons.find((lesson) => lesson.path === selectedLessonPath) ?? null,
		[lessons, selectedLessonPath],
	);

	if (selected) {
		return (
			<LessonReader
				path={selected.path}
				title={selected.title}
				onBack={() => setSelectedLessonPath(null)}
			/>
		);
	}

	const stats = progress.global;
	const unlocked = badges.filter((badge) => badge.unlocked);
	const level = progress.settings.level;
	const completedLessons = lessons.filter((lesson) => isLessonCompleted(progress, lesson.id)).length;

	return (
		<div className="flex h-full min-h-0 flex-col bg-pi-bg/30">
			{/* Header — same shape as Review: serif title, mono meta, one action. */}
			<div className="flex shrink-0 items-center gap-2 border-b border-pi-border bg-pi-surface px-3 py-3">
				<span className="font-serif text-lg font-semibold leading-tight tracking-tight text-pi-text">Learn</span>
				<span className="ml-auto truncate font-mono text-3xs text-pi-text-muted">
					{level} · {lessons.length} {lessons.length === 1 ? "lesson" : "lessons"}
				</span>
				<button
					type="button"
					onClick={() => void refresh()}
					disabled={loading}
					aria-label="Refresh progress"
					title="Refresh progress"
					className="shrink-0 rounded-pi-sm p-1 text-pi-text-muted transition-hover hover:bg-pi-surface-raised hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none disabled:opacity-50"
				>
					<RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
				</button>
			</div>

			{/* Flat stat strip — no boxes, hairlines between the four numbers. */}
			<div className="grid shrink-0 grid-cols-4 divide-x divide-pi-border/60 border-b border-pi-border">
				<Stat icon={<BookOpen className="h-2.5 w-2.5" />} label="Lessons" value={String(stats.lessonsCompleted)} />
				<Stat
					icon={<Puzzle className="h-2.5 w-2.5" />}
					label="Solved"
					value={String(stats.exercisesSolved)}
				/>
				<Stat
					icon={<GraduationCap className="h-2.5 w-2.5" />}
					label="Quizzes"
					value={String(stats.quizzesTaken)}
				/>
				<Stat
					icon={<Flame className={cn("h-2.5 w-2.5", stats.streak.current > 0 && "text-pi-accent")} />}
					label="Streak"
					value={`${stats.streak.current}d`}
					sub={stats.streak.longest > 0 ? `best ${stats.streak.longest}d` : undefined}
				/>
			</div>

			{/* An error card beats an empty dashboard, which reads as "you have not started yet". */}
			{loadError && (
				<div className="shrink-0 border-b border-pi-border px-3 py-1.5 text-3xs text-pi-error">
					<span className="block">{loadError}</span>
					<button
						type="button"
						className="mt-0.5 cursor-pointer text-pi-accent underline decoration-dotted hover:text-pi-accent-hover focus-visible:outline-none"
						onClick={() => void refresh()}
					>
						Retry
					</button>
				</div>
			)}

			<div className="min-h-0 flex-1 overflow-auto px-3 py-3.5">
				{/* Badges: a quiet tally, then one hairline of progress. */}
				<section>
					<SectionLabel
						icon={<Award className="h-3 w-3" />}
						title="Badges"
						count={`${unlocked.length}/${badges.length}`}
					/>
					{badges.length === 0 ? (
						<p className="text-2xs text-pi-text-muted">No badges yet.</p>
					) : (
						<>
							<div className="mb-2 h-0.5 w-full overflow-hidden rounded-full bg-pi-border/60" aria-hidden>
								<div
									className="h-full rounded-full bg-pi-accent transition-[width] duration-300"
									style={{ width: `${badges.length > 0 ? Math.round((unlocked.length / badges.length) * 100) : 0}%` }}
								/>
							</div>
							<div className="flex flex-wrap gap-1">
								{badges.map((badge) => (
									<span
										key={badge.id}
										title={badge.unlocked ? badge.label : `${badge.label} (locked)`}
										className={cn(
											"inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-3xs",
											badge.unlocked
												? "bg-pi-accent-soft text-pi-accent"
												: "bg-pi-surface-raised/60 text-pi-text-faint",
										)}
									>
										<span
											aria-hidden
											className={cn(
												"h-1 w-1 rounded-full",
												badge.unlocked ? "bg-pi-accent" : "bg-pi-text-faint/60",
											)}
										/>
										{badge.label}
									</span>
								))}
							</div>
						</>
					)}
				</section>

				{/* Lessons: flat rows; completed ones take the accent tile and a check. */}
				<section className="mt-5">
					<SectionLabel
						icon={<BookOpen className="h-3 w-3" />}
						title="Lessons"
						count={
							lessons.length > 0 ? `${completedLessons}/${lessons.length}` : undefined
						}
					/>
					{lessons.length === 0 ? (
						<p className="text-2xs leading-relaxed text-pi-text-muted">
							No lessons yet. Switch to Learn mode and ask for a lesson; it will appear here.
						</p>
					) : (
						<ul className="flex flex-col gap-0.5">
							{lessons.map((lesson) => {
								const completed = isLessonCompleted(progress, lesson.id);
								return (
									<li key={lesson.id}>
										<button
											type="button"
											onClick={() => setSelectedLessonPath(lesson.path)}
											className="group flex w-full items-center gap-2.5 rounded-pi-md px-1.5 py-1.5 text-left transition-hover hover:bg-pi-surface-raised focus-visible:shadow-focus focus-visible:outline-none"
										>
											<span
												className={cn(
													"flex h-6 w-6 shrink-0 items-center justify-center rounded-pi-md",
													completed
														? "bg-pi-accent-soft text-pi-accent"
														: "bg-pi-surface-raised/70 text-pi-text-faint",
												)}
												aria-hidden
											>
												{completed ? (
													<Check className="h-3 w-3" strokeWidth={2.5} />
												) : (
													<BookOpen className="h-3 w-3" />
												)}
											</span>
											<span className="min-w-0 flex-1">
												<span className="block truncate text-xs text-pi-text">{lesson.title}</span>
												<span className="mt-0.5 block font-mono text-4xs text-pi-text-faint">
													{new Date(lesson.updatedAt).toLocaleDateString()}
													{completed ? " · completed" : ""}
												</span>
											</span>
											<ChevronRight
												className="h-3 w-3 shrink-0 text-pi-text-faint opacity-0 transition-hover group-hover:opacity-100"
												aria-hidden
											/>
										</button>
									</li>
								);
							})}
						</ul>
					)}
				</section>

				<p className="mt-5 font-mono text-4xs leading-relaxed text-pi-text-faint">
					Progress is stored per agent profile and survives restarts. Streaks count local calendar days.
				</p>
			</div>
		</div>
	);
}
