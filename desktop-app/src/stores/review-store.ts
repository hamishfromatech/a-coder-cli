/**
 * Review comments — line-anchored notes left on a diff in the Review panel.
 * They live here (persisted) so they survive tab switches, and they travel to
 * the composer as attachment cards when the reader chooses "Attach to composer".
 */

import { create } from "zustand";
import { persist } from "zustand/middleware";

export interface ReviewComment {
	id: string;
	projectPath: string;
	/** Repo-relative file path. */
	path: string;
	/** Line number in the new file (or the old file for a removed line). */
	line: number;
	body: string;
	createdAt: number;
	resolved: boolean;
}

export interface ReviewCommentInput {
	projectPath: string;
	path: string;
	line: number;
	body: string;
}

interface ReviewState {
	comments: ReviewComment[];
	addComment: (input: ReviewCommentInput) => ReviewComment;
	updateComment: (id: string, body: string) => void;
	setResolved: (id: string, resolved: boolean) => void;
	removeComment: (id: string) => void;
}

let nextCommentId = 1;

function mintCommentId(): string {
	if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
		return `review-${crypto.randomUUID()}`;
	}
	return `review-${Date.now()}-${nextCommentId++}`;
}

export const useReviewStore = create<ReviewState>()(
	persist(
		(set) => ({
			comments: [],
			addComment: (input) => {
				const comment: ReviewComment = {
					id: mintCommentId(),
					projectPath: input.projectPath,
					path: input.path,
					line: input.line,
					body: input.body.trim(),
					createdAt: Date.now(),
					resolved: false,
				};
				set((state) => ({ comments: [...state.comments, comment].slice(-500) }));
				return comment;
			},
			updateComment: (id, body) =>
				set((state) => ({
					comments: state.comments.map((comment) =>
						comment.id === id ? { ...comment, body } : comment,
					),
				})),
			setResolved: (id, resolved) =>
				set((state) => ({
					comments: state.comments.map((comment) =>
						comment.id === id ? { ...comment, resolved } : comment,
					),
				})),
			removeComment: (id) =>
				set((state) => ({ comments: state.comments.filter((comment) => comment.id !== id) })),
		}),
		{
			name: "a-coder-desktop-review",
			version: 1,
			partialize: (state) => ({ comments: state.comments }),
		},
	),
);
