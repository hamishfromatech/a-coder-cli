/**
 * Durable project control for an interactive session: list/get/create/run/stop/
 * answer/remove project records and check off plan items. Runs started from a
 * tool execute in the background so the conversation stays responsive.
 */

import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { getAgentDir } from "../../config.ts";
import type { ExtensionToolContext, ToolDefinition } from "../../core/extensions/types.ts";
import { agentProjectsDir, createProjectService } from "../../core/project/runtime.ts";
import type { ProjectRunResult, ProjectService } from "../../core/project/service.ts";
import { SettingsManager } from "../../core/settings-manager.ts";

const projectSchema = Type.Object({
	action: Type.Union(
		[
			Type.Literal("list"),
			Type.Literal("get"),
			Type.Literal("create"),
			Type.Literal("run"),
			Type.Literal("stop"),
			Type.Literal("answer"),
			Type.Literal("remove"),
			Type.Literal("update_plan"),
		],
		{ description: "Project operation to perform." },
	),
	project: Type.Optional(Type.String({ description: "Project id (returned by create/list)." })),
	goal: Type.Optional(Type.String({ description: "create: what the durable project should achieve." })),
	plan: Type.Optional(
		Type.String({
			description:
				"create: optional markdown plan; checklist items become tracked plan items and are checked off during the run.",
		}),
	),
	title: Type.Optional(Type.String({ description: "create: optional short project title." })),
	run: Type.Optional(
		Type.Boolean({
			description:
				"create: start the project run in the background immediately (default true). Pass false to only create the record.",
		}),
	),
	worktree: Type.Optional(
		Type.Boolean({ description: "create: run in an isolated git worktree (only inside a git repository)." }),
	),
	prompt: Type.Optional(
		Type.String({ description: "run: optional follow-up prompt or instruction for the project." }),
	),
	maxRounds: Type.Optional(Type.Number({ description: "run/create: maximum supervisor rounds for this run." })),
	item: Type.Optional(
		Type.String({
			description: "update_plan: 0-based item index or a distinctive phrase from the plan item text.",
		}),
	),
	done: Type.Optional(Type.Boolean({ description: "update_plan: true marks done (default), false reopens." })),
	key: Type.Optional(Type.String({ description: "answer: pending request key." })),
	allow: Type.Optional(Type.Boolean({ description: "answer: approve or deny an approval request." })),
	text: Type.Optional(Type.String({ description: "answer: answer text for a question request." })),
	limit: Type.Optional(Type.Number({ description: "get: transcript entry limit (default 50)." })),
});

export type ProjectToolInput = {
	readonly action: "list" | "get" | "create" | "run" | "stop" | "answer" | "remove" | "update_plan";
	readonly project?: string;
	readonly goal?: string;
	readonly plan?: string;
	readonly title?: string;
	readonly run?: boolean;
	readonly worktree?: boolean;
	readonly prompt?: string;
	readonly maxRounds?: number;
	readonly item?: string;
	readonly done?: boolean;
	readonly key?: string;
	readonly allow?: boolean;
	readonly text?: string;
	readonly limit?: number;
};

export interface ProjectToolsOptions {
	/** Global agent directory; defaults to the coding-agent agent dir. */
	readonly agentDir?: string;
	/** Projects directory; defaults to `<agentDir>/projects`. */
	readonly projectsDir?: string;
}

function result(value: unknown): AgentToolResult<undefined> {
	return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }], details: undefined };
}

export function createProjectTool(options: ProjectToolsOptions = {}): ToolDefinition<typeof projectSchema, undefined> {
	let servicePromise: Promise<ProjectService> | undefined;
	const runs = new Map<string, Promise<ProjectRunResult>>();

	const serviceFor = async (ctx: ExtensionToolContext): Promise<ProjectService> => {
		if (servicePromise === undefined) {
			const agentDir = options.agentDir ?? getAgentDir();
			const settingsManager: SettingsManager = SettingsManager.create(ctx.cwd, agentDir);
			servicePromise = createProjectService({
				projectsDir: options.projectsDir ?? agentProjectsDir(agentDir),
				registry: ctx.modelRegistry,
				settings: settingsManager,
			}).catch((error) => {
				servicePromise = undefined;
				throw error;
			});
		}
		return await servicePromise!;
	};

	const startBackgroundRun = (
		service: ProjectService,
		projectId: string,
		runOptions: { readonly prompt?: string; readonly maxRounds?: number },
	): boolean => {
		if (runs.has(projectId)) return false;
		const promise = service
			.run(projectId, {
				...(runOptions.prompt === undefined ? {} : { prompt: runOptions.prompt }),
				...(runOptions.maxRounds === undefined ? {} : { maxRounds: runOptions.maxRounds }),
			})
			.catch(() => undefined)
			.finally(() => {
				runs.delete(projectId);
			}) as Promise<ProjectRunResult>;
		runs.set(projectId, promise);
		return true;
	};

	return {
		name: "project",
		label: "Project",
		description:
			"Create, monitor and control durable projects (right sidebar → Projects). Actions: list projects; get one with its status, plan progress, pending approvals/questions and recent transcript; create a project from a goal/plan (optionally starting its background run); run/stop a project; answer a parked request; update a plan checkbox; remove a project. Use this instead of editing project files by hand.",
		promptSnippet: "project: create, inspect, run and update durable projects in the Projects panel",
		promptGuidelines: [
			"Use the `project` tool to create or update durable projects; do not create project state files directly.",
			"After starting a project, report its project id and poll `project` get/list for status instead of blocking the chat.",
		],
		parameters: projectSchema,
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const service = await serviceFor(ctx);
			switch (params.action) {
				case "list": {
					return result({ projects: service.summaries() });
				}
				case "get": {
					if (!params.project) throw new Error("project get requires `project` (the project id).");
					const summary = service.summary(params.project);
					if (!summary) throw new Error(`Unknown project "${params.project}".`);
					const transcript = await service.getTranscript(params.project, params.limit ?? 50);
					return result({ project: summary, transcript, runningInBackground: runs.has(params.project) });
				}
				case "create": {
					if (!params.goal || params.goal.trim() === "") {
						throw new Error("project create requires a non-empty `goal`.");
					}
					const model = ctx.model;
					if (!model) throw new Error("No active model is available for a durable project.");
					const thinkingLevel: ModelThinkingLevel | undefined = ctx.thinkingLevel;
					const started = await service.startFromPlan({
						goal: params.goal.trim(),
						...(params.plan === undefined ? {} : { plan: params.plan }),
						...(params.title === undefined || params.title.trim() === "" ? {} : { title: params.title.trim() }),
						cwd: ctx.cwd,
						provider: model.provider,
						modelId: model.id,
						...(thinkingLevel === undefined ? {} : { thinkingLevel }),
						...(params.worktree === true ? { worktree: true } : {}),
					});
					const shouldRun = params.run !== false;
					const runStarted = shouldRun
						? startBackgroundRun(service, started.record.id, {
								...(params.prompt === undefined ? {} : { prompt: params.prompt }),
								...(params.maxRounds === undefined ? {} : { maxRounds: params.maxRounds }),
							})
						: false;
					const project = service.summary(started.record.id) ?? started.record;
					return result({
						project,
						fit: started.fit,
						runStarted,
						...(shouldRun
							? { note: "Project run is executing in the background. Use project get/list to monitor it." }
							: {}),
					});
				}
				case "run": {
					if (!params.project) throw new Error("project run requires `project`.");
					if (!service.summary(params.project)) throw new Error(`Unknown project "${params.project}".`);
					const started = startBackgroundRun(service, params.project, {
						...(params.prompt === undefined ? {} : { prompt: params.prompt }),
						...(params.maxRounds === undefined ? {} : { maxRounds: params.maxRounds }),
					});
					return result({
						project: params.project,
						started,
						...(started ? {} : { note: "A run is already active for this project." }),
					});
				}
				case "stop": {
					if (!params.project) throw new Error("project stop requires `project`.");
					const stopped = await service.stop(params.project);
					return result({ project: params.project, stopped });
				}
				case "answer": {
					if (!params.project) throw new Error("project answer requires `project`.");
					if (!params.key) throw new Error("project answer requires `key` (the pending request key).");
					const resolved = await service.resolvePending(params.project, params.key, {
						...(params.allow === undefined ? {} : { allow: params.allow }),
						...(params.text === undefined ? {} : { text: params.text }),
					});
					return result({ project: params.project, resolved });
				}
				case "remove": {
					if (!params.project) throw new Error("project remove requires `project`.");
					if (runs.has(params.project)) await service.stop(params.project).catch(() => false);
					const removed = service.remove(params.project);
					return result({ project: params.project, removed });
				}
				case "update_plan": {
					if (!params.project) throw new Error("project update_plan requires `project`.");
					if (!params.item || params.item.trim() === "") {
						throw new Error("project update_plan requires `item` (index or plan text snippet).");
					}
					const updated = service.updatePlanItem(params.project, {
						item: params.item.trim(),
						done: params.done ?? true,
					});
					if (!updated) {
						throw new Error(`No plan item matches "${params.item}" in project "${params.project}".`);
					}
					return result({
						project: params.project,
						updated,
						summary: service.summary(params.project),
					});
				}
			}
		},
	};
}
