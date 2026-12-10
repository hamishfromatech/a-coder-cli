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
import { ArrowLeft, Award, BookOpen, Flame, GraduationCap, Loader2, Puzzle, RefreshCw } from "lucide-react";

import * as rpc from "../../lib/rpc";
import { useLearnStore } from "../../stores/learn-store";
import { isLessonCompleted, lessonIdFromPath } from "./learn-helpers";
import { useSessionStore } from "../../stores/session-store";
import { useUiStore } from "../../stores/ui-store";
import { MarkdownTextContent } from "../markdown/MarkdownText";
import { Button } from "../ui/Button";
import { cn } from "../../lib/cn.ts";

function Stat({ icon, label, value }: { icon: ReactNode; label: string; value: string }): ReactNode {
	return (
		<div className="rounded-pi-md border border-pi-border/60 bg-pi-surface/50 px-2 py-1.5">
			<div className="flex items-center gap-1 text-4xs uppercase tracking-[0.08em] text-pi-text-faint">
				{icon}
				<span>{label}</span>
			</div>
			<div className="mt-0.5 text-sm font-semibold text-pi-text">{value}</div>
		</div>
	);
}

function LessonReader({ path, title, onBack }: { path: string; title: string; onBack: () => void }): ReactNode {
	const [content, setContent] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const record = useLearnStore((s) => s.record);
	const sessionId = useSessionStore((s) => s.sessionId);
	const lessonId = lessonIdFromPath(path);

	useEffect(() => {
		let cancelled = false;
		setContent(null);
		setError(null);
		void rpc
			.readTextFile(path)
			.then((text) => {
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
		void rpc.openInEditor(path).catch(() => undefined);
	};

	return (
		<div className="flex h-full min-h-0 flex-col">
			<div className="flex items-center gap-1.5 border-b border-pi-border/60 px-2 py-1.5">
				<Button size="sm" variant="ghost" icon={ArrowLeft} onClick={onBack}>
					Lessons
				</Button>
				<span className="min-w-0 flex-1 truncate text-2xs text-pi-text-muted" title={title}>
					{title}
				</span>
				<Button size="sm" variant="ghost" onClick={openInEditor}>
					Open file
				</Button>
			</div>
			<div className="min-h-0 flex-1 overflow-auto px-3 py-2.5">
				{error ? (
					<div className="rounded-pi-sm bg-pi-error/10 px-2 py-1.5 text-2xs text-pi-error">{error}</div>
				) : content === null ? (
					<div className="flex items-center gap-2 text-2xs text-pi-text-muted">
						<Loader2 className="h-3 w-3 animate-spin" /> Loading lesson…
					</div>
				) : (
					<div className="text-xs leading-relaxed text-pi-text">
						<MarkdownTextContent text={content} isRunning={false} />
					</div>
				)}
			</div>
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
	const selectedLessonPath = useUiStore((s) => s.selectedLessonPath);
	const setSelectedLessonPath = useUiStore((s) => s.setSelectedLessonPath);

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

	return (
		<div className="flex h-full min-h-0 flex-col">
			<div className="flex items-center justify-between border-b border-pi-border/60 px-2.5 py-1.5">
				<span className="text-2xs font-semibold uppercase tracking-[0.08em] text-pi-text-faint">Learning</span>
				<Button
					size="sm"
					variant="ghost"
					icon={RefreshCw}
					onClick={() => void refresh()}
					disabled={loading}
					aria-label="Refresh progress"
				/>
			</div>

			{/* An error card beats an empty dashboard, which reads as "you have not started yet". */}
			{loadError && (
				<div className="border-b border-pi-border/60 px-2.5 py-1.5 text-3xs text-pi-error">
					<span className="block">{loadError}</span>
					<button
						type="button"
						className="mt-0.5 cursor-pointer text-pi-accent underline decoration-dotted hover:text-pi-accent-brighter focus-visible:outline-none"
						onClick={() => void refresh()}
					>
						Retry
					</button>
				</div>
			)}

			<div className="min-h-0 flex-1 overflow-auto px-2.5 py-2.5">
				<div className="grid grid-cols-2 gap-1.5">
					<Stat icon={<BookOpen className="h-3 w-3" />} label="Lessons" value={String(stats.lessonsCompleted)} />
					<Stat
						icon={<Puzzle className="h-3 w-3" />}
						label="Exercises"
						value={String(stats.exercisesSolved)}
					/>
					<Stat
						icon={<GraduationCap className="h-3 w-3" />}
						label="Quizzes"
						value={String(stats.quizzesTaken)}
					/>
					<Stat
						icon={<Flame className="h-3 w-3" />}
						label="Streak"
						value={`${stats.streak.current}d${stats.streak.longest > stats.streak.current ? ` · best ${stats.streak.longest}d` : ""}`}
					/>
				</div>

				<div className="mt-3">
					<div className="mb-1 flex items-center gap-1.5 text-4xs uppercase tracking-[0.08em] text-pi-text-faint">
						<Award className="h-3 w-3" /> Badges
						<span className="text-pi-text-muted">
							{unlocked.length}/{badges.length}
						</span>
					</div>
					{badges.length === 0 ? (
						<div className="text-2xs text-pi-text-muted">No badges yet.</div>
					) : (
						<div className="flex flex-wrap gap-1">
							{badges.map((badge) => (
								<span
									key={badge.id}
									title={badge.unlocked ? badge.label : `${badge.label} (locked)`}
									className={cn(
										"rounded-full border px-1.5 py-0.5 text-3xs",
										badge.unlocked
											? "border-pi-accent/40 bg-pi-accent-soft text-pi-accent"
											: "border-pi-border/60 text-pi-text-faint",
									)}
								>
									{badge.label}
								</span>
							))}
						</div>
					)}
				</div>

				<div className="mt-3">
					<div className="mb-1 flex items-center gap-1.5 text-4xs uppercase tracking-[0.08em] text-pi-text-faint">
						<BookOpen className="h-3 w-3" /> Lessons
					</div>
					{lessons.length === 0 ? (
						<div className="rounded-pi-sm border border-dashed border-pi-border/60 px-2 py-2 text-2xs leading-relaxed text-pi-text-muted">
							No lessons yet. Switch to Learn mode and ask for a lesson; it will appear here.
						</div>
					) : (
						<ul className="space-y-0.5">
							{lessons.map((lesson) => {
								const completed = isLessonCompleted(progress, lesson.id);
								return (
									<li key={lesson.id}>
										<button
											onClick={() => setSelectedLessonPath(lesson.path)}
											className="flex w-full items-start gap-1.5 rounded-pi-sm px-1.5 py-1 text-left transition-hover hover:bg-pi-surface-raised"
										>
											<BookOpen className="mt-0.5 h-3 w-3 shrink-0 text-pi-text-faint" />
											<span className="min-w-0 flex-1">
												<span className="block truncate text-2xs text-pi-text">{lesson.title}</span>
												<span className="block text-3xs text-pi-text-faint">
													{new Date(lesson.updatedAt).toLocaleDateString()}
													{completed ? " · completed" : ""}
												</span>
											</span>
										</button>
									</li>
								);
							})}
						</ul>
					)}
				</div>

				<div className="mt-3 rounded-pi-sm bg-pi-surface-raised/50 px-2 py-1.5 text-3xs leading-relaxed text-pi-text-muted">
					Progress is stored per agent profile and survives restarts. Streaks count local calendar days.
				</div>
			</div>
		</div>
	);
}
