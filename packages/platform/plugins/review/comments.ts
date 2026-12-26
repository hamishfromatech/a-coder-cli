// Review comments persisted through the Review plugin's platform routes, with synchronous optimistic store updates.

import { platformRequest } from "@earendil-works/a-coder-platform/v1/web";
import { create } from "zustand";

export interface ReviewComment {
	id: string;
	projectPath: string;
	path: string;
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
	load: () => Promise<void>;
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

function quietly(promise: Promise<unknown>): void {
	void promise.catch((error) => console.warn("review comments persist failed", error));
}

export const useReviewStore = create<ReviewState>((set, get) => ({
	comments: [],
	load: async () => {
		const response = await platformRequest<{ readonly comments?: ReviewComment[] }>("GET", "/api/review/comments");
		if (response.status >= 200 && response.status < 300 && Array.isArray(response.body?.comments)) {
			set({ comments: response.body.comments });
		}
	},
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
		quietly(platformRequest("POST", "/api/review/comments", comment));
		return comment;
	},
	updateComment: (id, body) => {
		const comment = get().comments.find((entry) => entry.id === id);
		if (comment === undefined) return;
		const next = { ...comment, body };
		set((state) => ({ comments: state.comments.map((entry) => (entry.id === id ? next : entry)) }));
		quietly(platformRequest("PATCH", `/api/review/comments/${encodeURIComponent(id)}`, { body }));
	},
	setResolved: (id, resolved) => {
		const comment = get().comments.find((entry) => entry.id === id);
		if (comment === undefined) return;
		const next = { ...comment, resolved };
		set((state) => ({ comments: state.comments.map((entry) => (entry.id === id ? next : entry)) }));
		quietly(platformRequest("PATCH", `/api/review/comments/${encodeURIComponent(id)}`, { resolved }));
	},
	removeComment: (id) => {
		set((state) => ({ comments: state.comments.filter((entry) => entry.id !== id) }));
		quietly(platformRequest("DELETE", `/api/review/comments/${encodeURIComponent(id)}`));
	},
}));
