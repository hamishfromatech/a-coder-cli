/**
 * Task graph tools for Durable conversations.
 *
 * The coding agent's regular `task_create`/`task_get`/`task_list`/`task_update` tools read an external SQLite task
 * store keyed by session id. On the harness the graph is a per-conversation document instead: rewindable with `asOf`
 * (a fork starts with the tasks its parent had at the fork entry), durable with the conversation, and rendered into the
 * system prompt by a section so the model always sees its current work frontier. Tools keep the regular names and
 * semantics — ascending ids, `blocks`/`blockedBy` dependencies, `owner`, metadata patches, delete cascade and the
 * read-only archived tail past `VISIBLE_COMPLETED_LIMIT` recent completions.
 */

import { copyJson, type JsonValue } from "@earendil-works/chord/json";
import {
	defineDoc,
	defineExtension,
	defineTool,
	type Extension,
	type Registry,
	section,
} from "@earendil-works/pi-durable";
import { arr, map, obj, oneOf, opt, str, unknown } from "@earendil-works/pi-schema";
import { VISIBLE_COMPLETED_LIMIT } from "../tasks/task-store.ts";

/** Name of the tasks extension installed into the durable registry. */
export const DURABLE_TASKS_EXTENSION = "acoder-durable-tasks";

/** Tool names installed by the tasks extension, in install order. */
export const DURABLE_TASK_TOOLS = ["task_create", "task_get", "task_list", "task_update"] as const;

export type DurableTaskStatus = "pending" | "in_progress" | "completed" | "deleted";

export type DurableTaskRow = {
	id: string;
	subject: string;
	description: string;
	activeForm?: string;
	status: "pending" | "in_progress" | "completed";
	owner?: string;
	blocks: string[];
	blockedBy: string[];
	metadata?: Record<string, JsonValue>;
	archived: boolean;
	/** Harness clock (ms) when the task last entered `completed`; orders the archived tail. */
	completedAt?: number;
	createdAt: number;
	updatedAt: number;
};

type TasksDocValue = {
	nextId: number;
	tasks: DurableTaskRow[];
};

const TasksDoc = defineDoc<TasksDocValue>({
	checkpointWhen: () => false,
	kind: "acoder.coding.tasks",
	version: 1,
	scope: "conversation",
	history: "rewindable",
	fork: "asOf",
	initial: () => ({ nextId: 1, tasks: [] }),
});

export interface DurableTasksInstallation {
	/** Whether the extension was installed; `false` when the session turned it off. */
	readonly installed: boolean;
	/** Names of the tools installed, in install order. */
	readonly toolNames: readonly string[];
}

const NOT_INSTALLED: DurableTasksInstallation = { installed: false, toolNames: [] };

const LIFECYCLE_NOTE = `The graph is a work frontier: completed tasks become history. Only the ${VISIBLE_COMPLETED_LIMIT} most recent completed tasks stay in the live graph; older ones auto-archive to read-only history. task_get still resolves archived ids (marked archived); task_list include_archived=true lists them; task_update refuses to mutate them.`;

function liveTasks(doc: TasksDocValue): DurableTaskRow[] {
	return doc.tasks.filter((task) => !task.archived);
}

function archivedTasks(doc: TasksDocValue): DurableTaskRow[] {
	return doc.tasks.filter((task) => task.archived);
}

/** Archive completed tasks beyond the most recent `VISIBLE_COMPLETED_LIMIT`, oldest completion first. */
function archiveOverflow(doc: TasksDocValue): void {
	const completed = doc.tasks
		.filter((task) => task.status === "completed" && !task.archived)
		.sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0));
	for (const task of completed.slice(VISIBLE_COMPLETED_LIMIT)) task.archived = true;
}

function formatTaskLines(tasks: readonly DurableTaskRow[], resolvedIdsPreset?: ReadonlySet<string>): string[] {
	const resolvedIds =
		resolvedIdsPreset ?? new Set(tasks.filter((task) => task.status === "completed").map((task) => task.id));
	return tasks
		.slice()
		.sort((a, b) => Number(a.id) - Number(b.id))
		.map((task) => {
			const openBlockers = task.blockedBy.filter((id) => !resolvedIds.has(id));
			const blocked =
				openBlockers.length > 0 ? ` [blocked by ${openBlockers.map((id) => `#${id}`).join(", ")}]` : "";
			const owner = task.owner !== undefined ? ` (owner: ${task.owner})` : "";
			return `#${task.id} [${task.status}] ${task.subject}${owner}${blocked}`;
		});
}

function mergeMetadata(
	existing: Record<string, JsonValue> | undefined,
	patch: Record<string, unknown>,
): Record<string, JsonValue> {
	const merged: Record<string, JsonValue> = { ...(existing ?? {}) };
	for (const [key, value] of Object.entries(patch)) {
		if (value === null) delete merged[key];
		else merged[key] = value as JsonValue;
	}
	return merged;
}

/** Wire `upstream` blocks `downstream`; both rows exist, are live and distinct. */
function blockTask(doc: TasksDocValue, upstreamId: string, downstreamId: string): boolean {
	if (upstreamId === downstreamId) return false;
	const upstream = doc.tasks.find((task) => task.id === upstreamId && !task.archived);
	const downstream = doc.tasks.find((task) => task.id === downstreamId && !task.archived);
	if (upstream === undefined || downstream === undefined) return false;
	let changed = false;
	if (!upstream.blocks.includes(downstreamId)) {
		upstream.blocks.push(downstreamId);
		changed = true;
	}
	if (!downstream.blockedBy.includes(upstreamId)) {
		downstream.blockedBy.push(upstreamId);
		changed = true;
	}
	return changed;
}

/** Copy rows out of an open document overlay as plain JSON; a settled overlay can no longer be read. */
function cloneRows(rows: readonly DurableTaskRow[]): DurableTaskRow[] {
	return copyJson(rows as unknown as JsonValue, { omitUndefinedProperties: true }) as unknown as DurableTaskRow[];
}

function snapshot(doc: TasksDocValue): { tasks: DurableTaskRow[] } {
	return { tasks: cloneRows(liveTasks(doc)) };
}

function describeTask(task: DurableTaskRow): string[] {
	const lines = [
		`Task #${task.id}: ${task.subject}${task.archived ? " [archived — completed history, read-only]" : ""}`,
		`Status: ${task.status}`,
		`Description: ${task.description}`,
	];
	if (task.completedAt !== undefined) lines.push(`Completed: ${new Date(task.completedAt).toISOString()}`);
	if (task.activeForm !== undefined) lines.push(`ActiveForm: ${task.activeForm}`);
	if (task.owner !== undefined) lines.push(`Owner: ${task.owner}`);
	if (task.blockedBy.length > 0) lines.push(`Blocked by: ${task.blockedBy.map((id) => `#${id}`).join(", ")}`);
	if (task.blocks.length > 0) lines.push(`Blocks: ${task.blocks.map((id) => `#${id}`).join(", ")}`);
	return lines;
}

function textResult(text: string, details: { tasks: DurableTaskRow[] }) {
	return { output: [{ type: "text" as const, text }], details };
}

function renderGraph(tasks: readonly DurableTaskRow[]): string | undefined {
	const live = tasks.filter((task) => !task.archived);
	if (live.length === 0) return undefined;
	return formatTaskLines(live).join("\n");
}

/** Name of the tool the model calls to create tasks. */
export const DURABLE_TASK_CREATE_TOOL = DURABLE_TASK_TOOLS[0];
export const DURABLE_TASK_GET_TOOL = DURABLE_TASK_TOOLS[1];
export const DURABLE_TASK_LIST_TOOL = DURABLE_TASK_TOOLS[2];
export const DURABLE_TASK_UPDATE_TOOL = DURABLE_TASK_TOOLS[3];

/**
 * Install the durable task graph tools into `registry`, unless `enabled` is `false`. The extension is registered
 * before the harness opens so its tools are offered beside the coding tools and its section shows the current graph
 * to the model before every request.
 */
export function installDurableTasks(registry: Registry, enabled = true): DurableTasksInstallation {
	if (!enabled) return NOT_INSTALLED;
	const extension: Extension = defineExtension({
		name: DURABLE_TASKS_EXTENSION,
		tools: [
			defineTool({
				name: DURABLE_TASK_CREATE_TOOL,
				description:
					"Create one or more tasks in this conversation's task graph. Pass the complete tasks array in one call when planning; do not call task_create once per task. Tasks are stored with the conversation (forks inherit them) and support dependencies via blocks/blockedBy (wire them afterwards with task_update). Use proactively for 3+ step work. " +
					LIFECYCLE_NOTE,
				parameters: obj({
					tasks: arr(
						obj({
							subject: str({ description: "Imperative one-line title, e.g. 'Fix login bug'." }),
							description: str({ description: "What needs to be done. One or two paragraphs is fine." }),
							activeForm: opt(str({ description: "Present-progressive shown while the task is in_progress." })),
							metadata: opt(map(unknown(), { description: "Free-form metadata attached to the task." })),
						}),
						{ description: "One or more task specs, created in order." },
					),
				}),
				execute: async (args, api, callContext) => {
					const created = await api.commit(async (tx) => {
						const doc = await tx.doc(TasksDoc, api.conversationId);
						doc.nextId = doc.tasks.reduce((max, task) => Math.max(max, Number(task.id) + 1), doc.nextId);
						const ids: string[] = [];
						for (const spec of args.tasks) {
							const id = String(doc.nextId++);
							const now = api.now();
							doc.tasks.push({
								id,
								subject: spec.subject,
								description: spec.description,
								...(spec.activeForm === undefined ? {} : { activeForm: spec.activeForm }),
								status: "pending",
								blocks: [],
								blockedBy: [],
								...(spec.metadata === undefined
									? {}
									: { metadata: spec.metadata as Record<string, JsonValue> }),
								archived: false,
								createdAt: now,
								updatedAt: now,
							});
							ids.push(id);
						}
						return { ids, doc: snapshot(doc) };
					}, callContext);
					const { ids } = created;
					const text =
						ids.length === 1 && args.tasks[0] !== undefined
							? `Task #${ids[0]} created: ${args.tasks[0].subject}`
							: `${ids.length} tasks created: ${ids
									.map((id, index) => `#${id}: ${args.tasks[index]?.subject ?? ""}`)
									.join(", ")}`;
					return textResult(text, created.doc);
				},
			}),
			defineTool({
				name: DURABLE_TASK_GET_TOOL,
				description:
					"Retrieve the full details of a single task by id. Always call this before task_update to read current state. Resolves archived completed history too (read-only).",
				parameters: obj({
					taskId: str({ description: "The id of the task to retrieve." }),
				}),
				execute: async (args, api, callContext) => {
					const task = await api.commit(async (tx) => {
						const doc = await tx.doc(TasksDoc, api.conversationId);
						const found = doc.tasks.find((candidate) => candidate.id === args.taskId.trim());
						return found === undefined ? undefined : cloneRows([found])[0];
					}, callContext);
					if (task === undefined) {
						return { output: [{ type: "text" as const, text: "Task not found" }], isError: true };
					}
					return textResult(describeTask(task).join("\n"), { tasks: [task] });
				},
			}),
			defineTool({
				name: DURABLE_TASK_LIST_TOOL,
				description:
					"List every task in this conversation's task graph. Use this before starting work to find the next unblocked task, and after finishing one to see what was unblocked. Prefer tasks in ascending id order when multiple are ready. Completed history: the most recent completed tasks are listed; pass include_archived=true to also list the read-only archived tail.",
				parameters: obj({
					include_archived: opt(
						unknown({
							description:
								"Also list the archived completed history (read-only rows auto-archived past the recent-completed window). Default false.",
						}),
					),
				}),
				execute: async (args, api, callContext) => {
					const result = await api.commit(async (tx) => {
						const doc = await tx.doc(TasksDoc, api.conversationId);
						const live = cloneRows(liveTasks(doc));
						const archived = cloneRows(archivedTasks(doc));
						return { live, archived, doc: snapshot(doc) };
					}, callContext);
					const { live, archived } = result;
					if (live.length === 0 && archived.length === 0) {
						return textResult("No tasks found", result.doc);
					}
					const lines = formatTaskLines(live);
					if (args.include_archived === true && archived.length > 0) {
						const resolvedIds = new Set(
							[...live, ...archived].filter((task) => task.status === "completed").map((task) => task.id),
						);
						lines.push(
							"",
							formatTaskLines(archived, resolvedIds)
								.map((line) => `${line} [archived]`)
								.join("\n"),
						);
					}
					const open = live.filter((task) => task.status !== "completed").length;
					let summary = live.length > 0 ? `${open} open · ${live.length - open} done` : "No live tasks";
					if (archived.length > 0) {
						summary += ` · ${archived.length} archived${args.include_archived === true ? "" : " (include_archived=true lists them)"}`;
					}
					return textResult(`${summary}\n\n${lines.join("\n")}`, result.doc);
				},
			}),
			defineTool({
				name: DURABLE_TASK_UPDATE_TOOL,
				description:
					"Update a task in this conversation's task graph. Use this to mark progress (pending → in_progress → completed), edit fields, assign an owner, add dependencies, or delete tasks by setting status to 'deleted'. Always read the task's latest state with task_get before editing. Archived completed history is read-only — task_update refuses it.",
				parameters: obj({
					taskId: str({ description: "The id of the task to update." }),
					subject: opt(str({ description: "New subject (imperative form)." })),
					description: opt(str({ description: "New description." })),
					activeForm: opt(str({ description: "Present-continuous shown while the task is in_progress." })),
					status: opt(
						oneOf(["pending", "in_progress", "completed", "deleted"], {
							description: "New status. 'deleted' removes the task and cleans up references.",
						}),
					),
					owner: opt(str({ description: "Teammate name that owns this task. Omit to keep unowned." })),
					addBlocks: opt(
						arr(str(), {
							description: "Task ids that this task blocks (downstream dependencies).",
						}),
					),
					addBlockedBy: opt(arr(str(), { description: "Task ids that block this task (upstream dependencies)." })),
					metadata: opt(
						map(unknown(), { description: "Metadata keys to merge. Set a key to null to delete it." }),
					),
				}),
				execute: async (args, api, callContext) => {
					const taskId = args.taskId.trim();
					const outcome = await api.commit(async (tx) => {
						const doc = await tx.doc(TasksDoc, api.conversationId);
						const existing = doc.tasks.find((candidate) => candidate.id === taskId);
						if (existing === undefined) {
							return { kind: "missing" as const, doc: snapshot(doc) };
						}
						if (args.status === "deleted") {
							// Cascading delete: drop the row and remove its references from every other row.
							doc.tasks = doc.tasks.filter((candidate) => candidate.id !== taskId);
							for (const other of doc.tasks) {
								other.blocks = other.blocks.filter((id) => id !== taskId);
								other.blockedBy = other.blockedBy.filter((id) => id !== taskId);
							}
							return { kind: "deleted" as const, doc: snapshot(doc) };
						}
						if (existing.archived) {
							return { kind: "archived" as const, doc: snapshot(doc) };
						}
						const updatedFields: string[] = [];
						const now = api.now();
						if (args.subject !== undefined && args.subject !== existing.subject) {
							existing.subject = args.subject;
							updatedFields.push("subject");
						}
						if (args.description !== undefined && args.description !== existing.description) {
							existing.description = args.description;
							updatedFields.push("description");
						}
						if (args.activeForm !== undefined && args.activeForm !== existing.activeForm) {
							existing.activeForm = args.activeForm;
							updatedFields.push("activeForm");
						}
						if (args.status !== undefined && args.status !== existing.status) {
							existing.status = args.status;
							if (args.status === "completed") existing.completedAt = now;
							else existing.completedAt = undefined;
							updatedFields.push("status");
						}
						if (args.owner !== undefined && args.owner !== existing.owner) {
							if (args.owner === "") existing.owner = undefined;
							else existing.owner = args.owner;
							updatedFields.push("owner");
						}
						if (args.metadata !== undefined) {
							existing.metadata = mergeMetadata(existing.metadata, args.metadata);
							updatedFields.push("metadata");
						}
						if (updatedFields.length > 0) existing.updatedAt = now;
						for (const downstreamId of args.addBlocks ?? []) {
							if (existing.blocks.includes(downstreamId)) continue;
							if (blockTask(doc, taskId, downstreamId)) updatedFields.push("blocks");
						}
						for (const upstreamId of args.addBlockedBy ?? []) {
							if (existing.blockedBy.includes(upstreamId)) continue;
							if (blockTask(doc, upstreamId, taskId)) updatedFields.push("blockedBy");
						}
						archiveOverflow(doc);
						return { kind: "updated" as const, updatedFields: [...new Set(updatedFields)], doc: snapshot(doc) };
					}, callContext);
					if (outcome.kind === "missing") {
						return {
							output: [{ type: "text" as const, text: `Task #${taskId} not found` }],
							isError: true,
							details: outcome.doc,
						};
					}
					if (outcome.kind === "deleted") {
						return textResult(`Task #${taskId} deleted.`, outcome.doc);
					}
					if (outcome.kind === "archived") {
						return textResult(
							`Task #${taskId} is archived completed history — read-only. ${LIFECYCLE_NOTE}`,
							outcome.doc,
						);
					}
					if (outcome.updatedFields.length === 0) {
						return textResult(`Task #${taskId} unchanged.`, outcome.doc);
					}
					return textResult(`Updated task #${taskId}: ${outcome.updatedFields.join(", ")}`, outcome.doc);
				},
			}),
		],
		sections: [
			section("tasks", async (input, renderContext) => {
				const doc = await input.read.snapshot(TasksDoc, input.conversationId, renderContext);
				if (doc === undefined) return undefined;
				return renderGraph(doc.tasks);
			}),
		],
	});
	registry.install(extension);
	return { installed: true, toolNames: [...DURABLE_TASK_TOOLS] };
}
