/**
 * Durable control tools for a project run: ask the user (parks until answered)
 * and mark the project complete (terminates the run).
 */

import { createHash } from "node:crypto";
import { defineExtension, defineSignal, defineTool } from "@earendil-works/pi-durable";
import { obj as schemaObj, str } from "@earendil-works/pi-schema";
import type { ProjectPendingRequest } from "./types.ts";

/** Signal a parked `ask_user` question is answered on: `{ text: string }`. */
export const ProjectQuestion = defineSignal({
	name: "project.question-answer",
	version: 1,
	schema: schemaObj({ text: str() }),
});

/** Stable signal key for one question text. */
export function projectQuestionKey(question: string): string {
	return createHash("sha256").update(question.trim()).digest("hex").slice(0, 16);
}

const DEFAULT_QUESTION_TIMEOUT_MS = 24 * 60 * 60 * 1000;

export interface ProjectControlToolOptions {
	readonly onPending?: (request: ProjectPendingRequest) => void;
	readonly onResolved?: (key: string) => void;
	readonly questionTimeoutMs?: number;
}

/** The durable control tools + their extension. */
export function createProjectControlTools(options: ProjectControlToolOptions = {}) {
	const timeoutMs = options.questionTimeoutMs ?? DEFAULT_QUESTION_TIMEOUT_MS;

	const askUser = defineTool({
		name: "ask_user",
		description:
			"Ask the user a question and wait for their answer. Use when blocked on a decision, missing information, credentials, or approval; do not guess.",
		parameters: schemaObj({ question: str() }),
		replay: "safe",
		async execute({ question }, api, context) {
			const key = projectQuestionKey(question);
			const state = await api.readSignal(ProjectQuestion, key, context);
			if (state?.kind === "value") {
				options.onResolved?.(key);
				return { output: [{ type: "text", text: `User answered: ${state.value.text}` }] };
			}
			if (state?.kind === "expired") {
				options.onResolved?.(key);
				return {
					output: [{ type: "text", text: "No answer arrived before the deadline. Continue carefully or stop." }],
					isError: true,
				};
			}
			const until = api.now() + timeoutMs;
			options.onPending?.({
				kind: "question",
				key,
				taskId: Number(api.taskId),
				createdAt: api.now(),
				expiresAt: until,
				question,
			});
			return { kind: "sleep", signals: [ProjectQuestion.key(key)], until };
		},
	});

	const finish = defineTool({
		name: "project_finish",
		description: "Mark the project complete. Give a concise summary of what was done and anything left over.",
		parameters: schemaObj({ summary: str() }),
		async execute({ summary }) {
			return {
				output: [{ type: "text", text: `Project marked complete: ${summary}` }],
				details: { finished: true, summary },
				control: { terminate: true },
			};
		},
	});

	return {
		askUser,
		finish,
		extension: defineExtension({ name: "project-control", tools: [askUser, finish] }),
	};
}
