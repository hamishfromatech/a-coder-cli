import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { openNodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { openStore, sqliteBackend } from "@earendil-works/chord/store";
import {
	type AssistantMessage,
	createModels,
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
	getCurrentTools,
} from "@earendil-works/pi-ai";
import { createRegistry } from "@earendil-works/pi-durable";
import { StoreStorage } from "@earendil-works/pi-durable/storage/store";
import { afterAll, describe, expect, it } from "vitest";
import { openDurableSession } from "../../src/core/durable/session.ts";
import {
	DURABLE_TASK_CREATE_TOOL,
	DURABLE_TASK_GET_TOOL,
	DURABLE_TASK_LIST_TOOL,
	DURABLE_TASK_TOOLS,
	DURABLE_TASK_UPDATE_TOOL,
	DURABLE_TASKS_EXTENSION,
	installDurableTasks,
} from "../../src/core/durable/tasks.ts";
import { VISIBLE_COMPLETED_LIMIT } from "../../src/core/tasks/task-store.ts";

const directories = new Set<string>();

async function tempDir(): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), "durable-tasks-"));
	directories.add(directory);
	return directory;
}

afterAll(async () => {
	for (const directory of directories) await rm(directory, { recursive: true, force: true });
});

async function openSession(runId: string, options: { tasks?: boolean } = {}) {
	const dir = await tempDir();
	const cwd = await tempDir();
	const store = await openStore(
		sqliteBackend(await openNodeSqliteDatabase(join(dir, "store.sqlite"))),
		BACKGROUND_CONTEXT,
	);
	const storage = await StoreStorage.open(store, `test.${runId}`, BACKGROUND_CONTEXT);
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	const session = await openDurableSession({
		storage,
		runId,
		models,
		model: { provider: "faux", id: "faux-1" },
		cwd,
		...(options.tasks === undefined ? {} : { tasks: options.tasks }),
	});
	return {
		session,
		faux,
		async cleanup() {
			await session.close();
			await storage.close(BACKGROUND_CONTEXT);
			await store.close(BACKGROUND_CONTEXT);
		},
	};
}

function toolCall(name: string, args: Record<string, unknown>, id: string): AssistantMessage {
	return fauxAssistantMessage([fauxToolCall(name, args, { id })], { stopReason: "toolUse" });
}

/** Model context with JSON escapes undone, so assertions read like the prompt text the model saw. */
function plainContext(messages: unknown): string {
	return JSON.stringify(messages).replaceAll('\\"', '"').replaceAll("\\n", "\n");
}

/** The tasks section of the newest system message, without the section's <tasks> tags. */
function currentTasksSection(messages: unknown): string {
	const list = messages as readonly { role?: unknown; sections?: Record<string, string | undefined> }[];
	for (let index = list.length - 1; index >= 0; index--) {
		const message = list[index]!;
		if (message.role === "system" && message.sections?.tasks !== undefined) {
			return message.sections.tasks.replace(/^<tasks>\n?/, "").replace(/\n?<\/tasks>$/, "");
		}
	}
	return "";
}

describe("durable task graph tools", () => {
	it("installs the tasks extension and tools unless turned off", () => {
		const registry = createRegistry();
		const installed = installDurableTasks(registry);
		expect(installed).toEqual({ installed: true, toolNames: [...DURABLE_TASK_TOOLS] });
		expect(registry.snapshot().extension(DURABLE_TASKS_EXTENSION)).toBeDefined();
		expect(
			registry
				.snapshot()
				.tools()
				.map((entry) => entry.tool.name),
		).toEqual([...DURABLE_TASK_TOOLS]);

		const off = createRegistry();
		expect(installDurableTasks(off, false)).toEqual({ installed: false, toolNames: [] });
		expect(off.snapshot().extension(DURABLE_TASKS_EXTENSION)).toBeUndefined();
		expect(off.snapshot().tools()).toEqual([]);
	});

	it("creates, wires, lists, updates and deletes tasks and renders the graph in the prompt", async () => {
		const { session, faux, cleanup } = await openSession("tasks-run");
		try {
			const seen: { context: string; tasks: string }[] = [];
			const record = (context: { messages: unknown }) => {
				seen.push({ context: plainContext(context.messages), tasks: currentTasksSection(context.messages) });
			};
			faux.setResponses([
				(context) => {
					record(context);
					return toolCall(
						DURABLE_TASK_CREATE_TOOL,
						{
							tasks: [
								{ subject: "Write the plan", description: "Draft the slices" },
								{ subject: "Ship it", description: "Land the change", metadata: { lane: "a" } },
							],
						},
						"call-1",
					);
				},
				(context) => {
					record(context);
					return toolCall(DURABLE_TASK_UPDATE_TOOL, { taskId: "2", addBlockedBy: ["1"] }, "call-2");
				},
				(context) => {
					record(context);
					return toolCall(DURABLE_TASK_LIST_TOOL, {}, "call-3");
				},
				(context) => {
					record(context);
					return toolCall(DURABLE_TASK_UPDATE_TOOL, { taskId: "1", status: "in_progress" }, "call-4");
				},
				(context) => {
					record(context);
					return toolCall(DURABLE_TASK_UPDATE_TOOL, { taskId: "2", status: "deleted" }, "call-5");
				},
				(context) => {
					record(context);
					return toolCall(DURABLE_TASK_UPDATE_TOOL, { taskId: "99", subject: "x" }, "call-6");
				},
				(context) => {
					record(context);
					return fauxAssistantMessage("planned");
				},
			]);
			const first = await session.submit("plan the work");
			expect((await first.wait()).text).toBe("planned");

			expect(seen[0]!.context).toContain(DURABLE_TASK_CREATE_TOOL);
			expect(seen[0]!.tasks).toBe("");
			// The result of task_create is in the next request, and so is the graph section the extension renders.
			expect(seen[1]!.context).toContain("2 tasks created: #1: Write the plan, #2: Ship it");
			expect(seen[1]!.tasks).toBe("#1 [pending] Write the plan\n#2 [pending] Ship it");
			// Wiring a dependency adds the open blocker marker the next prompt renders.
			expect(seen[2]!.context).toContain("Updated task #2: blockedBy");
			expect(seen[2]!.tasks).toBe("#1 [pending] Write the plan\n#2 [pending] Ship it [blocked by #1]");
			expect(seen[3]!.context).toContain(
				"2 open · 0 done\n\n#1 [pending] Write the plan\n#2 [pending] Ship it [blocked by #1]",
			);
			expect(seen[4]!.context).toContain("Updated task #1: status");
			expect(seen[4]!.tasks).toBe("#1 [in_progress] Write the plan\n#2 [pending] Ship it [blocked by #1]");
			// Deleting #2 drops it from the graph and cleans its references.
			expect(seen[5]!.context).toContain("Task #2 deleted.");
			expect(seen[5]!.tasks).toBe("#1 [in_progress] Write the plan");
			expect(seen[6]!.context).toContain("Task #99 not found");
			expect(seen[6]!.tasks).toBe("#1 [in_progress] Write the plan");

			// A second turn reads the stored task back: the graph outlives the turn and feeds task_get.
			faux.setResponses([
				() => toolCall(DURABLE_TASK_GET_TOOL, { taskId: "1" }, "call-7"),
				() => fauxAssistantMessage("ok"),
			]);
			const second = await session.submit("what am I working on?");
			expect((await second.wait()).text).toBe("ok");
			const entries = await session.entries();
			const toolText = entries.map((entry) => entry.text).join("\n");
			expect(toolText).toContain("Task #1: Write the plan");
			expect(toolText).toContain("Status: in_progress");
			expect(toolText).toContain("Description: Draft the slices");
		} finally {
			await cleanup();
		}
	});

	it("archives completed tasks past the visible limit and keeps them read-only", async () => {
		const total = VISIBLE_COMPLETED_LIMIT + 2;
		const { session, faux, cleanup } = await openSession("tasks-archive");
		try {
			const tasks = Array.from({ length: total }, (_, index) => ({
				subject: `task ${index + 1}`,
				description: "work",
			}));
			const responses: AssistantMessage[] = [toolCall(DURABLE_TASK_CREATE_TOOL, { tasks }, "create-all")];
			for (let index = 0; index < total; index++) {
				responses.push(
					toolCall(DURABLE_TASK_UPDATE_TOOL, { taskId: String(index + 1), status: "completed" }, `done-${index}`),
				);
			}
			responses.push(fauxAssistantMessage("all done"));
			faux.setResponses(responses);
			const submission = await session.submit("do everything");
			expect((await submission.wait()).text).toBe("all done");

			const seen: { context: string; tasks: string }[] = [];
			const record = (context: { messages: unknown }) => {
				seen.push({ context: plainContext(context.messages), tasks: currentTasksSection(context.messages) });
			};
			faux.setResponses([
				(context) => {
					record(context);
					return toolCall(DURABLE_TASK_LIST_TOOL, { include_archived: true }, "list-all");
				},
				(context) => {
					record(context);
					return toolCall(DURABLE_TASK_GET_TOOL, { taskId: "1" }, "get-archived");
				},
				(context) => {
					record(context);
					return toolCall(DURABLE_TASK_UPDATE_TOOL, { taskId: "1", subject: "reopen" }, "update-archived");
				},
				(context) => {
					record(context);
					return fauxAssistantMessage("checked");
				},
			]);
			const second = await session.submit("show history");
			expect((await second.wait()).text).toBe("checked");

			// The prompt renders the visible window only: the two oldest completions archived, not listed.
			expect(seen[0]!.tasks.split("\n")).toEqual(
				Array.from(
					{ length: VISIBLE_COMPLETED_LIMIT },
					(_, index) => `#${index + 3} [completed] task ${index + 3}`,
				),
			);
			// task_list include_archived=true appends the read-only archived tail.
			expect(seen[1]!.context).toContain(
				"0 open · 15 done · 2 archived\n\n#3 [completed] task 3\n#4 [completed] task 4",
			);
			expect(seen[1]!.context).toContain("#1 [completed] task 1 [archived]");
			expect(seen[1]!.context).toContain("#2 [completed] task 2 [archived]");
			// task_get still resolves an archived id, marked archived.
			expect(seen[2]!.context).toContain("Task #1: task 1 [archived — completed history, read-only]");
			expect(seen[2]!.context).toContain("Completed: ");
			// task_update refuses to mutate archived history.
			expect(seen[3]!.context).toContain("Task #1 is archived completed history — read-only.");
			expect(seen[3]!.context).toContain("The graph is a work frontier");
		} finally {
			await cleanup();
		}
	});

	it("leaves the task tools out of the model's tools when tasks is false", async () => {
		const { session, faux, cleanup } = await openSession("tasks-off", { tasks: false });
		try {
			let offered: string[] = [];
			faux.setResponses([
				(context) => {
					offered = getCurrentTools(context.messages).map((tool) => tool.name);
					return fauxAssistantMessage("no tasks");
				},
			]);
			const submission = await session.submit("hello");
			expect((await submission.wait()).text).toBe("no tasks");
			expect(offered).toContain("read");
			for (const name of DURABLE_TASK_TOOLS) expect(offered).not.toContain(name);
		} finally {
			await cleanup();
		}
	});
});
