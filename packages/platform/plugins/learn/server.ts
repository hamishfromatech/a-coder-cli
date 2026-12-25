// The Learn plugin's server facet: progress, record/reset and lesson listing backed by the coding agent's
// LearnProgressStore (<agentDir>/learn/progress.json), so the panel and the PWA both use platform routes instead of
// the legacy desktop RPC bridge.

import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { defineFacet, type JsonValue } from "@earendil-works/a-coder-platform/v1";
import { Http, type HttpRoute, type HttpResponse } from "@earendil-works/a-coder-platform/v1/server";
import {
	getAgentDir,
	type LearnProgressRecordInput,
	LearnProgressStore,
} from "@earendil-works/pi-coding-agent/learn";

function route(
	handler: (request: Parameters<HttpRoute>[0], ctx: Parameters<HttpRoute>[1]) => Promise<HttpResponse>,
): HttpRoute {
	return async (request, ctx) => {
		try {
			return await handler(request, ctx);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return { kind: "error", status: message === "denied" ? 403 : 400, message };
		}
	};
}

function bodyObject(value: unknown): Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		throw new Error("expected a JSON object");
	}
	return value as Record<string, unknown>;
}

function requiredString(body: Record<string, unknown>, key: string): string {
	const value = body[key];
	if (typeof value !== "string" || value.trim() === "") throw new Error(`${key} must be a non-empty string`);
	return value;
}

function optionalString(body: Record<string, unknown>, key: string): string | undefined {
	const value = body[key];
	if (value === undefined) return undefined;
	if (typeof value !== "string") throw new Error(`${key} must be a string`);
	return value;
}

function optionalNumber(body: Record<string, unknown>, key: string): number | undefined {
	const value = body[key];
	if (value === undefined) return undefined;
	if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${key} must be a number`);
	return value;
}

function optionalBoolean(body: Record<string, unknown>, key: string): boolean | undefined {
	const value = body[key];
	if (value === undefined) return undefined;
	if (typeof value !== "boolean") throw new Error(`${key} must be a boolean`);
	return value;
}

function recordInput(body: Record<string, unknown>): LearnProgressRecordInput {
	const kind = requiredString(body, "kind");
	if (kind !== "exercise" && kind !== "quiz" && kind !== "lesson") {
		throw new Error('kind must be "exercise", "quiz" or "lesson"');
	}
	const input: LearnProgressRecordInput = {
		kind,
		threadId: requiredString(body, "threadId"),
	};
	const exerciseId = optionalString(body, "exerciseId");
	if (exerciseId !== undefined) input.exerciseId = exerciseId;
	const quizId = optionalString(body, "quizId");
	if (quizId !== undefined) input.quizId = quizId;
	const lessonId = optionalString(body, "lessonId");
	if (lessonId !== undefined) input.lessonId = lessonId;
	const solved = optionalBoolean(body, "solved");
	if (solved !== undefined) input.solved = solved;
	const hintsUsed = optionalNumber(body, "hintsUsed");
	if (hintsUsed !== undefined) input.hintsUsed = hintsUsed;
	const score = optionalNumber(body, "score");
	if (score !== undefined) input.score = score;
	const total = optionalNumber(body, "total");
	if (total !== undefined) input.total = total;
	const completed = optionalBoolean(body, "completed");
	if (completed !== undefined) input.completed = completed;
	const sectionId = optionalString(body, "sectionId");
	if (sectionId !== undefined) input.sectionId = sectionId;
	return input;
}

export default defineFacet((_host, self) => {
	const store = (): LearnProgressStore => new LearnProgressStore({ agentDir: getAgentDir() });

	self.contribute(Http, {
		routes: {
			"GET /api/learn/progress": route(async () => {
				const progressStore = store();
				return { kind: "json", value: { progress: progressStore.get(), badges: progressStore.listBadges() } as unknown as JsonValue };
			}),
			"POST /api/learn/record": route(async (request) => {
				const input = recordInput(bodyObject(await request.json()));
				const progressStore = store();
				const progress = progressStore.record(input);
				return { kind: "json", value: { progress, badges: progressStore.listBadges() } as unknown as JsonValue };
			}),
			"POST /api/learn/reset": route(async (request) => {
				const body = bodyObject(await request.json().catch(() => ({})));
				const scope = body.scope === "all" ? "all" : "progress";
				const progressStore = store();
				const progress = progressStore.reset(scope);
				return { kind: "json", value: { progress, badges: progressStore.listBadges() } as unknown as JsonValue };
			}),
			"GET /api/learn/lessons": route(async () => ({ kind: "json", value: { lessons: store().listLessons() } as unknown as JsonValue })),
			"POST /api/learn/read": route(async (request) => {
				const body = bodyObject(await request.json());
				const path = requiredString(body, "path");
				return { kind: "json", value: { content: await readFile(path, "utf8") } };
			}),
			"POST /api/learn/open": route(async (request) => {
				const body = bodyObject(await request.json());
				const path = requiredString(body, "path");
				if (process.platform === "darwin") spawn("open", [path], { detached: true, stdio: "ignore" }).unref();
				else if (process.platform === "win32") spawn("cmd", ["/c", "start", "", path], { detached: true, stdio: "ignore" }).unref();
				else spawn("xdg-open", [path], { detached: true, stdio: "ignore" }).unref();
				return { kind: "json", value: { ok: true } };
			}),
		},
	});
});
