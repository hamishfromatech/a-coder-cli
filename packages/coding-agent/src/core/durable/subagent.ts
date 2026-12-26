/**
 * Subagent tool for Durable conversations.
 *
 * A `subagent` tool call creates a child conversation owned by the call's task, runs one task there, waits for the
 * child's final answer, and returns its text to the parent. The child starts as a copy of the parent's agent — model,
 * thinking level, cwd, instructions, tools and extensions — minus this extension, so it cannot delegate further. Being
 * task-owned, the child is aborted when the call is aborted, and the harness resumes it on recovery rather than
 * starting a second one: a replayed call finds the child it already created and the submission it already made.
 *
 * This is the durable counterpart of the coding agent's `spawn_subagent`: a conversation model of its own, with a
 * one-shot reply, instead of an in-process nested agent loop.
 */

import type { Context } from "@earendil-works/chord/context";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
	AssistantEntry,
	configure,
	defineExtension,
	defineTool,
	type EntryId,
	type Extension,
	type Registry,
	type ToolExecutionApi,
} from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";

/** Name of the subagent extension; a child's extensions omit it so a subagent cannot spawn another. */
export const DURABLE_SUBAGENT_EXTENSION = "acoder-durable-subagent";

/** Name of the tool the model calls to delegate. */
export const DURABLE_SUBAGENT_TOOL = "subagent";

export interface DurableSubagentInstallation {
	/** Whether the tool was installed; `false` when the session turned it off. */
	readonly installed: boolean;
	/** Names of the tools installed, in install order. */
	readonly toolNames: readonly string[];
}

const NOT_INSTALLED: DurableSubagentInstallation = { installed: false, toolNames: [] };

/** Text of the assistant entry an answer id points at. */
async function answerText(api: ToolExecutionApi, answer: EntryId, callContext: Context): Promise<string> {
	const entry = await api.commit((tx) => tx.entry(AssistantEntry, answer), callContext);
	const message = entry?.model?.[0] as AssistantMessage | undefined;
	if (message === undefined) return "";
	return message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
}

/**
 * Install the durable `subagent` tool into `registry`, unless `enabled` is `false`. The extension is registered before
 * the harness opens so its tool is offered beside the coding tools and inherited by the session's child conversations.
 */
export function installDurableSubagent(registry: Registry, enabled = true): DurableSubagentInstallation {
	if (!enabled) return NOT_INSTALLED;
	const extension: Extension = defineExtension({
		name: DURABLE_SUBAGENT_EXTENSION,
		tools: [
			defineTool({
				name: DURABLE_SUBAGENT_TOOL,
				description:
					"Delegate a self-contained task to a subagent and get its answer back. The subagent runs in its own conversation with the same model, tools, and working directory; it reports its final answer and cannot delegate further.",
				parameters: obj({
					task: str({ description: "What the subagent should do" }),
				}),
				// Safe to rerun after a crash: a rerun finds the child it already created and the submission it already made.
				replay: "safe",
				execute: async (args, api, callContext) => {
					const { task } = args;
					// The child inherits the parent's extensions minus this one, taken from the resolved agent: `{ remove }`
					// would edit the host's default selection instead of this conversation's.
					const parent = await api.agent(callContext);
					const extensions = parent.extensions.filter(
						(candidate) => candidate.name !== DURABLE_SUBAGENT_EXTENSION,
					);
					// Task-owned by this call, so aborting the call aborts the child and the call settles only when the
					// child's work does. Ownership records the child: a rerun finds it instead of creating another.
					const child = await api.commit(async (tx) => {
						const existing = (await tx.scanConversations({ ownerTaskId: api.taskId }, 1)).items[0];
						if (existing !== undefined) return existing.id;
						const created = await tx.createConversation({
							ownership: { kind: "task", taskId: api.taskId },
						});
						await configure(tx, created.id, { extensions });
						return created.id;
					}, callContext);
					// A UI watching the parent sees this and can attach to the child.
					await api.details({ conversationId: child }, callContext);
					const handle = await api.conversation(child, callContext);
					if (handle === undefined) throw new Error(`Subagent conversation ${child} is not available`);
					// The request ID makes a rerun get back the submission it made before the crash.
					const request = { type: "input", content: task, requestId: `subagent:${api.taskId}` } as const;
					const settled = await (await handle.submit(request, callContext)).wait(callContext);
					if (settled.status !== "done" || settled.type !== "input") {
						throw new Error(`Subagent failed: ${settled.status}`);
					}
					const text = await answerText(api, settled.answer, callContext);
					return { output: [{ type: "text", text }], details: { conversationId: child } };
				},
			}),
		],
	});
	registry.install(extension);
	return { installed: true, toolNames: [DURABLE_SUBAGENT_TOOL] };
}
