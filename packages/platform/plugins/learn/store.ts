/**
 * Learn Mode progress as the UI sees it.
 *
 * Mirrors the engine's document (`packages/coding-agent/src/core/learn/types.ts`);
 * the engine owns the file and the streak/badge rules, so this store only
 * caches the last snapshot and forwards records over RPC. Writing progress
 * optimistically would mean two implementations of the rules, which is how
 * streaks drift.
 */

import { platformRequest } from "@earendil-works/a-coder-platform/v1/web";
import { create } from "zustand";
import { toast } from "@a-coder/desktop-host";

export interface LearnLessonSummary {
	id: string;
	title: string;
	path: string;
	updatedAt: number;
}

export type LearnLevel = "beginner" | "intermediate" | "advanced";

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

export interface LearnProgress {
	version: number;
	settings: { level: LearnLevel; sound: boolean };
	threads: Record<string, ThreadProgress>;
	global: {
		lessonsCompleted: number;
		exercisesSolved: number;
		quizzesTaken: number;
		timeSpentMs: number;
		streak: { current: number; longest: number; lastDay: string };
		badges: string[];
	};
}


async function learnJson<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
	const response = await platformRequest<T>(method, path, body);
	if (response.status < 200 || response.status >= 300) {
		const reason =
			response.body !== null && typeof response.body === "object" && !Array.isArray(response.body)
				? ((response.body as { readonly message?: unknown; readonly error?: unknown }).message ??
					(response.body as { readonly error?: unknown }).error)
				: undefined;
		throw new Error(typeof reason === "string" && reason !== "" ? reason : `Learn request failed (${response.status})`);
	}
	return response.body;
}

export interface BadgeState {
	id: string;
	label: string;
	unlocked: boolean;
}

export interface LearnRecordInput {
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

function emptyProgress(): LearnProgress {
	return {
		version: 1,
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

interface LearnStore {
	progress: LearnProgress;
	badges: BadgeState[];
	loaded: boolean;
	loading: boolean;
	/** Why the last load failed, if it did. Cleared by a successful one. */
	loadError: string | null;
	refresh: () => Promise<void>;
	record: (input: LearnRecordInput) => Promise<void>;
	reset: (scope?: "progress" | "all") => Promise<void>;
	lessons: LearnLessonSummary[];
	refreshLessons: () => Promise<void>;
}

export const useLearnStore = create<LearnStore>()((set, get) => ({
	progress: emptyProgress(),
	badges: [],
	lessons: [],
	loaded: false,
	loading: false,
	loadError: null,

	refresh: async () => {
		if (get().loading) return;
		set({ loading: true });
		try {
			const [result, lessons] = await Promise.all([
				learnJson<{ progress: LearnProgress; badges: BadgeState[] }>("GET", "/api/learn/progress"),
				learnJson<{ lessons: LearnLessonSummary[] }>("GET", "/api/learn/lessons").catch(() => ({ lessons: [] })),
			]);
			set({
				progress: result.progress as LearnProgress,
				badges: result.badges,
				lessons: lessons.lessons,
				loaded: true,
				loadError: null,
			});
		} catch (error) {
			// Keep the reason and clear `loading` either way. Swallowing it left `loaded`
			// false forever, so the panel rendered an empty dashboard indistinguishable
			// from a new profile, and nothing retried — closing and reopening the tab was
			// the only way out.
			console.error("learn progress load failed", error);
			set({ loadError: error instanceof Error ? error.message : "Could not load Learn progress" });
		} finally {
			set({ loading: false });
		}
	},

	refreshLessons: async () => {
		try {
			const result = await learnJson<{ lessons: LearnLessonSummary[] }>("GET", "/api/learn/lessons");
			set({ lessons: result.lessons });
		} catch (error) {
			console.error("learn lessons load failed", error);
		}
	},

	record: async (input) => {
		const before = new Set(get().progress.global.badges ?? []);
		try {
			const result = await learnJson<{ progress: LearnProgress; badges: BadgeState[] }>(
				"POST",
				"/api/learn/record",
				input,
			);
			const progress = result.progress as LearnProgress;
			const newlyUnlocked = (progress.global.badges ?? []).filter((badge) => !before.has(badge));
			set({ progress, badges: result.badges, loaded: true });

			// The badge list was written to state for a toast that never came: nothing read this
			// field and nothing cleared it. Announcing them is the whole point of recording them.
			const labels = newlyUnlocked.map((id) => result.badges.find((badge) => badge.id === id)?.label ?? id);
			for (const label of labels) toast.success("Badge unlocked", label);
		} catch (error) {
			console.error("learn record failed", error);
		}
	},

	reset: async (scope = "progress") => {
		try {
			const result = await learnJson<{ progress: LearnProgress; badges: BadgeState[] }>(
				"POST",
				"/api/learn/reset",
				{ scope },
			);
			set({ progress: result.progress as LearnProgress, badges: result.badges });
		} catch (error) {
			console.error("learn reset failed", error);
		}
	},
}));
