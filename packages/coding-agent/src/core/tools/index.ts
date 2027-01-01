export {
	type BashOperations,
	type BashSpawnContext,
	type BashSpawnHook,
	type BashToolDetails,
	type BashToolInput,
	type BashToolOptions,
	createBashTool,
	createBashToolDefinition,
	createLocalBashOperations,
} from "./bash.ts";
export {
	createEditTool,
	createEditToolDefinition,
	type EditOperations,
	type EditToolDetails,
	type EditToolInput,
	type EditToolOptions,
} from "./edit.ts";
export { withFileMutationQueue } from "./file-mutation-queue.ts";
export {
	createFindTool,
	createFindToolDefinition,
	type FindOperations,
	type FindToolDetails,
	type FindToolInput,
	type FindToolOptions,
} from "./find.ts";
export {
	createGrepTool,
	createGrepToolDefinition,
	type GrepOperations,
	type GrepToolDetails,
	type GrepToolInput,
	type GrepToolOptions,
} from "./grep.ts";
export {
	createLsTool,
	createLsToolDefinition,
	type LsOperations,
	type LsToolDetails,
	type LsToolInput,
	type LsToolOptions,
} from "./ls.ts";

import { createAskUserQuestionTool, createAskUserQuestionToolDefinition } from "./ask-user-question.ts";
import { createComputerTool, createComputerToolDefinition } from "./computer-use/computer.ts";
import {
	createTaskCreateTool,
	createTaskCreateToolDefinition,
	createTaskGetTool,
	createTaskGetToolDefinition,
	createTaskListTool,
	createTaskListToolDefinition,
	createTaskUpdateTool,
	createTaskUpdateToolDefinition,
} from "./tasks.ts";
import {
	createDisplayLessonToolDefinition,
	createExerciseToolDefinition,
	createExplainCodeToolDefinition,
	createLessonPlanToolDefinition,
	createQuizToolDefinition,
	createTeachConceptToolDefinition,
	createTeachingToolDefinitions,
} from "./teach.ts";
import {
	createSendMessageTool,
	createSendMessageToolDefinition,
	createTeamCreateTool,
	createTeamCreateToolDefinition,
	createTeamDeleteTool,
	createTeamDeleteToolDefinition,
} from "./teams.ts";
import { createTodoTool, createTodoToolDefinition } from "./todo.ts";
import { wrapToolDefinition } from "./tool-definition-wrapper.ts";

export {
	createMemoryTool,
	createMemoryToolDefinition,
	type MemoryToolInput,
} from "./memory.ts";
export {
	createPlanModeTool,
	createPlanModeToolDefinition,
	type PlanModeToolCallbacks,
	type PlanModeToolDetails,
	type PlanModeToolInput,
} from "./plan-mode.ts";
export {
	createReadTool,
	createReadToolDefinition,
	type ReadOperations,
	type ReadToolDetails,
	type ReadToolInput,
	type ReadToolOptions,
} from "./read.ts";
export {
	createScheduleTaskTool,
	createScheduleTaskToolDefinition,
	type ScheduleTaskDetails,
	type ScheduleTaskInput,
} from "./schedule.ts";
export {
	DEFAULT_MAX_BYTES,
	DEFAULT_MAX_LINES,
	formatSize,
	type TruncationOptions,
	type TruncationResult,
	truncateHead,
	truncateLine,
	truncateTail,
} from "./truncate.ts";
export {
	type CheckRun,
	createWatchChecksTool,
	createWatchChecksToolDefinition,
	type WatchChecksDetails,
	type WatchChecksInput,
	type WatchChecksOptions,
} from "./watch-checks.ts";
export {
	createWriteTool,
	createWriteToolDefinition,
	type WriteOperations,
	type WriteToolInput,
	type WriteToolOptions,
} from "./write.ts";

import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { CronToolService } from "../cron/service.ts";
import type { ToolDefinition } from "../extensions/types.ts";
import { type BashToolOptions, createBashTool, createBashToolDefinition } from "./bash.ts";
import { createDecideTool, createDecideToolDefinition, type DecideToolDefinitionContext } from "./decide.ts";
import { createEditTool, createEditToolDefinition, type EditToolOptions } from "./edit.ts";
import { createFindTool, createFindToolDefinition, type FindToolOptions } from "./find.ts";
import { createGrepTool, createGrepToolDefinition, type GrepToolOptions } from "./grep.ts";
import { createLsTool, createLsToolDefinition, type LsToolOptions } from "./ls.ts";
import { createMemoryTool, createMemoryToolDefinition } from "./memory.ts";
import {
	createSandboxTool,
	createSandboxToolDefinitions,
	type OpenTerminalToolOptions,
	SANDBOX_TOOL_NAMES,
} from "./open-terminal.ts";

export { type OpenTerminalToolOptions, SANDBOX_TOOL_NAMES } from "./open-terminal.ts";

import { createPlanModeTool, createPlanModeToolDefinition, type PlanModeToolCallbacks } from "./plan-mode.ts";
import { createPrReviewTool, createPrReviewToolDefinition, type PrReviewOptions } from "./pr-review.ts";
import { createReadTool, createReadToolDefinition, type ReadToolOptions } from "./read.ts";
import { createScheduleTaskTool, createScheduleTaskToolDefinition } from "./schedule.ts";
import { createSkillTool, createSkillToolDefinition, type SkillToolOptions } from "./skill.ts";
import { createSkillSearchTool, createSkillSearchToolDefinition, type SkillSearchToolOptions } from "./skill-search.ts";
import { createToolSearchTool, createToolSearchToolDefinition, type ToolSearchToolOptions } from "./tool-search.ts";
import { createWatchChecksTool, createWatchChecksToolDefinition, type WatchChecksOptions } from "./watch-checks.ts";
import { createWriteTool, createWriteToolDefinition, type WriteToolOptions } from "./write.ts";

export type Tool = AgentTool<any>;
export type ToolDef = ToolDefinition<any, any>;
export type ToolName =
	| "skill"
	| "skill_search"
	| "tool_search"
	| "read"
	| "bash"
	| "edit"
	| "write"
	| "grep"
	| "find"
	| "ls"
	| "todo"
	| "ask_user_question"
	| "task_create"
	| "task_get"
	| "task_list"
	| "task_update"
	| "memory"
	| "schedule_task"
	| "watch_checks"
	| "pr_review"
	| "decide"
	| "plan_mode"
	| "computer"
	| "team_create"
	| "team_delete"
	| "send_message"
	| "explain_code"
	| "teach_concept"
	| "create_lesson_plan"
	| "create_exercise"
	| "create_quiz"
	| "display_lesson"
	| "sandbox_command"
	| "sandbox_process"
	| "sandbox_read"
	| "sandbox_write"
	| "sandbox_edit"
	| "sandbox_files"
	| "sandbox_browser"
	| "sandbox_desktop";
export const allToolNames: Set<ToolName> = new Set([
	"skill",
	"skill_search",
	"tool_search",
	"read",
	"bash",
	"edit",
	"write",
	"grep",
	"find",
	"ls",
	"todo",
	"ask_user_question",
	"computer",
	"task_create",
	"task_get",
	"task_list",
	"task_update",
	"memory",
	"schedule_task",
	"watch_checks",
	"pr_review",
	"decide",
	"plan_mode",
	"team_create",
	"team_delete",
	"send_message",
	"explain_code",
	"teach_concept",
	"create_lesson_plan",
	"create_exercise",
	"create_quiz",
	"display_lesson",
	...SANDBOX_TOOL_NAMES,
]);

export interface ToolsOptions {
	read?: ReadToolOptions;
	bash?: BashToolOptions;
	write?: WriteToolOptions;
	edit?: EditToolOptions;
	grep?: GrepToolOptions;
	find?: FindToolOptions;
	ls?: LsToolOptions;
	planMode?: { callbacks: PlanModeToolCallbacks };
	memory?: { sessionDir: string; sessionId: string };
	schedule?: { getService: () => CronToolService | undefined };
	watchChecks?: WatchChecksOptions;
	prReview?: PrReviewOptions;
	skill?: SkillToolOptions;
	skillSearch?: SkillSearchToolOptions;
	toolSearch?: ToolSearchToolOptions;
	decide?: DecideToolDefinitionContext;
	/** Open Terminal sandbox tools; omitted tools fail with a connect hint. */
	openTerminal?: OpenTerminalToolOptions;
}

export function createToolDefinition(toolName: ToolName, cwd: string, options?: ToolsOptions): ToolDef {
	switch (toolName) {
		case "skill":
			return createSkillToolDefinition(options?.skill ?? { getSkills: () => [] });
		case "skill_search":
			return createSkillSearchToolDefinition(options?.skillSearch ?? { getSkills: () => [] });
		case "tool_search":
			return createToolSearchToolDefinition(options?.toolSearch ?? { getServers: () => [] });
		case "read":
			return createReadToolDefinition(cwd, options?.read);
		case "bash":
			return createBashToolDefinition(cwd, options?.bash);
		case "edit":
			return createEditToolDefinition(cwd, options?.edit);
		case "write":
			return createWriteToolDefinition(cwd, options?.write);
		case "grep":
			return createGrepToolDefinition(cwd, options?.grep);
		case "find":
			return createFindToolDefinition(cwd, options?.find);
		case "ls":
			return createLsToolDefinition(cwd, options?.ls);
		case "memory":
			return createMemoryToolDefinition(options?.memory);
		case "schedule_task":
			return createScheduleTaskToolDefinition(options?.schedule);
		case "watch_checks":
			return createWatchChecksToolDefinition(options?.watchChecks);
		case "pr_review":
			return createPrReviewToolDefinition(options?.prReview);
		case "decide":
			return createDecideToolDefinition(options?.decide);
		case "plan_mode":
			return createPlanModeToolDefinition(
				options?.planMode?.callbacks ?? {
					getPlanMode: () => false,
					setPlanMode: () => {},
					getPlanFilePath: () => "",
				},
			);
		case "todo":
			return createTodoToolDefinition();
		case "computer":
			return createComputerToolDefinition();
		case "ask_user_question":
			return createAskUserQuestionToolDefinition();
		case "task_create":
			return createTaskCreateToolDefinition();
		case "task_get":
			return createTaskGetToolDefinition();
		case "task_list":
			return createTaskListToolDefinition();
		case "task_update":
			return createTaskUpdateToolDefinition();
		case "team_create":
			return createTeamCreateToolDefinition();
		case "team_delete":
			return createTeamDeleteToolDefinition();
		case "send_message":
			return createSendMessageToolDefinition();
		case "explain_code":
			return createExplainCodeToolDefinition();
		case "teach_concept":
			return createTeachConceptToolDefinition();
		case "create_lesson_plan":
			return createLessonPlanToolDefinition();
		case "create_exercise":
			return createExerciseToolDefinition();
		case "create_quiz":
			return createQuizToolDefinition();
		case "display_lesson":
			return createDisplayLessonToolDefinition();
		case "sandbox_command":
		case "sandbox_process":
		case "sandbox_read":
		case "sandbox_write":
		case "sandbox_edit":
		case "sandbox_files":
		case "sandbox_browser":
		case "sandbox_desktop":
			return createSandboxToolDefinitions(options?.openTerminal ?? { getClient: () => undefined })[toolName];
		default:
			throw new Error(`Unknown tool name: ${toolName}`);
	}
}

export function createTool(toolName: ToolName, cwd: string, options?: ToolsOptions): Tool {
	switch (toolName) {
		case "read":
			return createReadTool(cwd, options?.read);
		case "bash":
			return createBashTool(cwd, options?.bash);
		case "edit":
			return createEditTool(cwd, options?.edit);
		case "write":
			return createWriteTool(cwd, options?.write);
		case "grep":
			return createGrepTool(cwd, options?.grep);
		case "find":
			return createFindTool(cwd, options?.find);
		case "ls":
			return createLsTool(cwd, options?.ls);
		case "memory":
			return createMemoryTool(options?.memory);
		case "schedule_task":
			return createScheduleTaskTool(options?.schedule);
		case "watch_checks":
			return createWatchChecksTool(options?.watchChecks);
		case "pr_review":
			return createPrReviewTool(options?.prReview);
		case "decide":
			return createDecideTool(options?.decide);
		case "plan_mode":
			return createPlanModeTool(
				options?.planMode?.callbacks ?? {
					getPlanMode: () => false,
					setPlanMode: () => {},
					getPlanFilePath: () => "",
				},
			);
		case "todo":
			return createTodoTool();
		case "computer":
			return createComputerTool();
		case "ask_user_question":
			return createAskUserQuestionTool();
		case "task_create":
			return createTaskCreateTool();
		case "task_get":
			return createTaskGetTool();
		case "task_list":
			return createTaskListTool();
		case "task_update":
			return createTaskUpdateTool();
		case "team_create":
			return createTeamCreateTool();
		case "team_delete":
			return createTeamDeleteTool();
		case "send_message":
			return createSendMessageTool();
		case "explain_code":
			return wrapToolDefinition(createExplainCodeToolDefinition());
		case "teach_concept":
			return wrapToolDefinition(createTeachConceptToolDefinition());
		case "create_lesson_plan":
			return wrapToolDefinition(createLessonPlanToolDefinition());
		case "create_exercise":
			return wrapToolDefinition(createExerciseToolDefinition());
		case "create_quiz":
			return wrapToolDefinition(createQuizToolDefinition());
		case "display_lesson":
			return wrapToolDefinition(createDisplayLessonToolDefinition());
		case "sandbox_command":
		case "sandbox_process":
		case "sandbox_read":
		case "sandbox_write":
		case "sandbox_edit":
		case "sandbox_files":
		case "sandbox_browser":
		case "sandbox_desktop":
			return createSandboxTool(toolName, options?.openTerminal ?? { getClient: () => undefined });
		default:
			throw new Error(`Unknown tool name: ${toolName}`);
	}
}

export function createReadOnlyToolDefinitions(cwd: string, options?: ToolsOptions): ToolDef[] {
	return [
		createReadToolDefinition(cwd, options?.read),
		createGrepToolDefinition(cwd, options?.grep),
		createFindToolDefinition(cwd, options?.find),
		createLsToolDefinition(cwd, options?.ls),
		createMemoryToolDefinition(options?.memory),
		createDecideToolDefinition(options?.decide),
	];
}

export function createAllToolDefinitions(cwd: string, options?: ToolsOptions): Record<ToolName, ToolDef> {
	return {
		skill: createSkillToolDefinition(options?.skill ?? { getSkills: () => [] }),
		skill_search: createSkillSearchToolDefinition(options?.skillSearch ?? { getSkills: () => [] }),
		tool_search: createToolSearchToolDefinition(options?.toolSearch ?? { getServers: () => [] }),
		read: createReadToolDefinition(cwd, options?.read),
		bash: createBashToolDefinition(cwd, options?.bash),
		edit: createEditToolDefinition(cwd, options?.edit),
		write: createWriteToolDefinition(cwd, options?.write),
		grep: createGrepToolDefinition(cwd, options?.grep),
		find: createFindToolDefinition(cwd, options?.find),
		ls: createLsToolDefinition(cwd, options?.ls),
		plan_mode: createPlanModeToolDefinition(
			options?.planMode?.callbacks ?? { getPlanMode: () => false, setPlanMode: () => {}, getPlanFilePath: () => "" },
		),
		todo: createTodoToolDefinition(),
		computer: createComputerToolDefinition(),
		ask_user_question: createAskUserQuestionToolDefinition(),
		task_create: createTaskCreateToolDefinition(),
		task_get: createTaskGetToolDefinition(),
		task_list: createTaskListToolDefinition(),
		task_update: createTaskUpdateToolDefinition(),
		memory: createMemoryToolDefinition(options?.memory),
		schedule_task: createScheduleTaskToolDefinition(options?.schedule),
		watch_checks: createWatchChecksToolDefinition(options?.watchChecks),
		pr_review: createPrReviewToolDefinition(options?.prReview),
		decide: createDecideToolDefinition(options?.decide),
		team_create: createTeamCreateToolDefinition(),
		team_delete: createTeamDeleteToolDefinition(),
		send_message: createSendMessageToolDefinition(),
		...createTeachingToolDefinitions(),
		...createSandboxToolDefinitions(options?.openTerminal ?? { getClient: () => undefined }),
	};
}

export function createCodingTools(cwd: string, options?: ToolsOptions): Tool[] {
	return [
		createReadTool(cwd, options?.read),
		createBashTool(cwd, options?.bash),
		createEditTool(cwd, options?.edit),
		createWriteTool(cwd, options?.write),
		createPlanModeTool(
			options?.planMode?.callbacks ?? { getPlanMode: () => false, setPlanMode: () => {}, getPlanFilePath: () => "" },
		),
		createTodoTool(),
		createAskUserQuestionTool(),
		createTaskCreateTool(),
		createTaskGetTool(),
		createTaskListTool(),
		createTaskUpdateTool(),
		createMemoryTool(options?.memory),
		createScheduleTaskTool(options?.schedule),
		createDecideTool(options?.decide),
		createTeamCreateTool(),
		createTeamDeleteTool(),
		createSendMessageTool(),
	];
}

export function createReadOnlyTools(cwd: string, options?: ToolsOptions): Tool[] {
	return [
		createReadTool(cwd, options?.read),
		createGrepTool(cwd, options?.grep),
		createFindTool(cwd, options?.find),
		createLsTool(cwd, options?.ls),
		createMemoryTool(options?.memory),
		createDecideTool(options?.decide),
	];
}

export function createAllTools(cwd: string, options?: ToolsOptions): Record<ToolName, Tool> {
	return {
		read: createReadTool(cwd, options?.read),
		bash: createBashTool(cwd, options?.bash),
		edit: createEditTool(cwd, options?.edit),
		write: createWriteTool(cwd, options?.write),
		grep: createGrepTool(cwd, options?.grep),
		find: createFindTool(cwd, options?.find),
		ls: createLsTool(cwd, options?.ls),
		plan_mode: createPlanModeTool(
			options?.planMode?.callbacks ?? { getPlanMode: () => false, setPlanMode: () => {}, getPlanFilePath: () => "" },
		),
		todo: createTodoTool(),
		computer: createComputerTool(),
		ask_user_question: createAskUserQuestionTool(),
		task_create: createTaskCreateTool(),
		task_get: createTaskGetTool(),
		task_list: createTaskListTool(),
		task_update: createTaskUpdateTool(),
		memory: createMemoryTool(options?.memory),
		schedule_task: createScheduleTaskTool(options?.schedule),
		watch_checks: createWatchChecksTool(options?.watchChecks),
		pr_review: createPrReviewTool(options?.prReview),
		decide: createDecideTool(options?.decide),
		skill: createSkillTool(options?.skill ?? { getSkills: () => [] }),
		skill_search: createSkillSearchTool(options?.skillSearch ?? { getSkills: () => [] }),
		tool_search: createToolSearchTool(options?.toolSearch ?? { getServers: () => [] }),
		team_create: createTeamCreateTool(),
		team_delete: createTeamDeleteTool(),
		send_message: createSendMessageTool(),
		explain_code: wrapToolDefinition(createExplainCodeToolDefinition()),
		teach_concept: wrapToolDefinition(createTeachConceptToolDefinition()),
		create_lesson_plan: wrapToolDefinition(createLessonPlanToolDefinition()),
		create_exercise: wrapToolDefinition(createExerciseToolDefinition()),
		create_quiz: wrapToolDefinition(createQuizToolDefinition()),
		display_lesson: wrapToolDefinition(createDisplayLessonToolDefinition()),
		sandbox_command: createSandboxTool("sandbox_command", options?.openTerminal ?? { getClient: () => undefined }),
		sandbox_process: createSandboxTool("sandbox_process", options?.openTerminal ?? { getClient: () => undefined }),
		sandbox_read: createSandboxTool("sandbox_read", options?.openTerminal ?? { getClient: () => undefined }),
		sandbox_write: createSandboxTool("sandbox_write", options?.openTerminal ?? { getClient: () => undefined }),
		sandbox_edit: createSandboxTool("sandbox_edit", options?.openTerminal ?? { getClient: () => undefined }),
		sandbox_files: createSandboxTool("sandbox_files", options?.openTerminal ?? { getClient: () => undefined }),
		sandbox_browser: createSandboxTool("sandbox_browser", options?.openTerminal ?? { getClient: () => undefined }),
		sandbox_desktop: createSandboxTool("sandbox_desktop", options?.openTerminal ?? { getClient: () => undefined }),
	};
}

export {
	clearToolRendererOverrides,
	getToolRendererOverride,
	registerToolRendererOverride,
	subscribeToolRendererOverrides,
	type ToolRendererOverride,
	unregisterToolRendererOverride,
} from "./tool-renderer-registry.ts";
