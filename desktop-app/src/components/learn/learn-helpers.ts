/**
 * Pure helpers for the Learn panel.
 *
 * Kept out of LearnPanel.tsx so they can be tested without mounting the panel:
 * the component imports the RPC client, which touches Tauri at module load.
 */

import type { LearnProgress } from "../../stores/learn-store";

/** `…/learn/lessons/closures-abc.md` -> `closures-abc` (the id progress is keyed by). */
export function lessonIdFromPath(path: string): string {
	const name = path.split(/[/\\]/).pop() ?? path;
	return name.replace(/\.md$/i, "");
}

/** A lesson is complete if any thread recorded it; progress is per-thread. */
export function isLessonCompleted(progress: LearnProgress, lessonId: string): boolean {
	return Object.values(progress.threads).some((thread) => thread.lessons[lessonId]?.completed === true);
}
