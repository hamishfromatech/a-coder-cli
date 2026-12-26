/**
 * Workflow tool for Durable conversations.
 *
 * A `workflow` tool call runs a workflow script (the same meta block + top-level-await format as the regular
 * `run_workflow` tool) inside the durable harness. Every `agent()` invocation in the script runs on its own child
 * conversation owned by the call's task, so the fan-out, structured outputs, resume and abort semantics come from the
 * existing workflow runtime while the agent work lives on the harness instead of in-process subagents.
 *
 * Children start as copies of the parent's agent minus this extension (they cannot start another workflow run), and
 * each child conversation is reused positionally across a rerun of the call, with request ids derived from the
 * workflow's deterministic invocation ids so a replayed submission returns the one already made.
 */

import type { Context } from "@earendil-works/chord/context";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
	AssistantEntry,
	type ConversationId,
	configure,
	defineExtension,
	defineTool,
	type EntryId,
	type Extension,
	type Registry,
	type ToolDiagnostic,
	type ToolExecutionApi,
} from "@earendil-works/pi-durable";
import { obj, opt, str, unknown } from "@earendil-works/pi-schema";
import { getAgentDir } from "../../config.ts";
import { extractWorkflowMeta, findWorkflow, loadWorkflows } from "../workflows/loader.ts";
import { WorkflowRuntime } from "../workflows/runtime.ts";
import { extractJson, validateAgainstSchema } from "../workflows/structured-output.ts";
import {
	WORKFLOW_DEFAULT_MAX_CONCURRENT,
	WORKFLOW_STRUCTURED_OUTPUT_RETRIES,
	type WorkflowAgentInvocationResult,
	type WorkflowRunState,
} from "../workflows/types.ts";

/** Name of the workflow extension; a child's extensions omit it so a workflow agent cannot start another run. */
export const DURABLE_WORKFLOW_EXTENSION = "acoder-durable-workflow";

/** Name of the tool the model calls to run a workflow script. */
export const DURABLE_WORKFLOW_TOOL = "workflow";

export interface DurableWorkflowOptions {
	/** Agent config directory whose `workflows/` holds user workflows; defaults to the configured agent dir. */
	readonly agentDir?: string;
	/** Agent invocations allowed to run at once; defaults to the workflow runtime's default. */
	readonly maxConcurrent?: number;
}

export interface DurableWorkflowInstallation {
	/** Whether the tool was installed; `false` when the session turned it off. */
	readonly installed: boolean;
	/** Names of the tools installed, in install order. */
	readonly toolNames: readonly string[];
}

const NOT_INSTALLED: DurableWorkflowInstallation = { installed: false, toolNames: [] };

/** Text of the assistant entry an answer id points at. */
async function answerText(api: ToolExecutionApi, answer: EntryId, callContext: Context): Promise<string> {
	const entry = await api.commit((tx) => tx.entry(AssistantEntry, answer), callContext);
	const message = entry?.model?.[0] as AssistantMessage | undefined;
	if (message === undefined) return "";
	return message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
}

function firstLine(text: string): string {
	const line = text.trim().split("\n")[0] ?? "";
	return line.length > 80 ? `${line.slice(0, 77)}...` : line;
}

function renderState(state: WorkflowRunState): string {
	const lines = [`Workflow "${state.workflowName}" ${state.status} — ${state.agentCount} agent(s) (run ${state.id})`];
	if (state.error !== undefined) lines.push(`error: ${state.error}`);
	for (const agent of state.agents) {
		const mark = agent.status === "completed" ? "ok" : agent.status === "running" ? ".." : agent.status;
		const error = agent.error === undefined ? "" : ` — ${agent.error}`;
		lines.push(`  [${agent.phase}] #${agent.seq} ${agent.label} — ${mark}${error}`);
	}
	if (state.returnValue !== undefined) {
		let value: string;
		try {
			value = JSON.stringify(state.returnValue) ?? "undefined";
		} catch {
			value = String(state.returnValue);
		}
		lines.push("", value.length > 6000 ? `${value.slice(0, 6000)}…` : value);
	}
	return lines.join("\n");
}

/**
 * Install the durable `workflow` tool into `registry`, unless `enabled` is `false`. The extension is registered before
 * the harness opens so its tool is offered beside the coding tools and inherited by the session's child conversations.
 */
export function installDurableWorkflow(
	registry: Registry,
	enabled: boolean | DurableWorkflowOptions = true,
): DurableWorkflowInstallation {
	if (enabled === false) return NOT_INSTALLED;
	const options: DurableWorkflowOptions = enabled === true ? {} : enabled;
	const extension: Extension = defineExtension({
		name: DURABLE_WORKFLOW_EXTENSION,
		tools: [
			defineTool({
				name: DURABLE_WORKFLOW_TOOL,
				description:
					"Run a workflow script: a saved .js workflow (meta block + top-level-await body) or an inline script that orchestrates subagent conversations through agent()/pipeline()/parallel(), with JSON-Schema structured outputs. Each agent() call runs on its own child conversation with the same model and tools; intermediate data stays inside the run and the final report returns to you. Use for work larger than one conversation (fan-out audits, batch migrations, cross-checked research).",
				parameters: obj({
					name: opt(
						str({
							description:
								"Saved workflow name (from .a-coder-cli/workflows/ or the agent workflows dir), or the name for an inline script.",
						}),
					),
					script: opt(str({ description: "Inline workflow script source (meta block plus script body)" })),
					args: opt(unknown({ description: "Invocation input for the workflow's args global" })),
				}),
				// Safe to rerun after a crash: children are found positionally and submissions reuse their deterministic ids.
				replay: "safe",
				execute: async (toolArgs, api, callContext) => {
					const parent = await api.agent(callContext);
					const cwd = parent.cwd ?? process.cwd();
					const agentDir = options.agentDir ?? getAgentDir();

					let spec: { name: string; content: string; filePath?: string; phases?: string[] };
					if (toolArgs.script !== undefined) {
						if (toolArgs.script.trim().length === 0) {
							return { output: [{ type: "text", text: "workflow script must not be empty" }], isError: true };
						}
						const extracted = extractWorkflowMeta(toolArgs.script);
						spec = {
							name: toolArgs.name ?? extracted.meta?.name ?? "inline",
							content: toolArgs.script,
							...(extracted.meta?.phases === undefined ? {} : { phases: extracted.meta.phases }),
						};
					} else if (toolArgs.name !== undefined) {
						const found = findWorkflow(toolArgs.name, { cwd, agentDir });
						if (!found.workflow) {
							const saved = loadWorkflows({ cwd, agentDir })
								.workflows.map((w) => w.name)
								.join(", ");
							return {
								output: [
									{
										type: "text",
										text: `Workflow "${toolArgs.name}" not found. Saved workflows: ${saved || "(none)"}.`,
									},
								],
								isError: true,
							};
						}
						spec = found.workflow;
					} else {
						return {
							output: [{ type: "text", text: "Provide a saved workflow `name` or an inline `script`." }],
							isError: true,
						};
					}

					// Children inherit the parent's extensions minus this one, taken from the resolved agent so the
					// host's default selection is untouched. One child conversation per agent() invocation, allocated
					// in invocation order and reused positionally on rerun.
					const extensions = parent.extensions.filter(
						(candidate) => candidate.name !== DURABLE_WORKFLOW_EXTENSION,
					);
					const slots = await api.commit(async (tx) => {
						const existing = await tx.scanConversations({ ownerTaskId: api.taskId }, 1000);
						return existing.items.map((item) => item.id);
					}, callContext);
					let nextIndex = 0;
					let allocation: Promise<void> = Promise.resolve();
					const allocateConversation = (): Promise<ConversationId> => {
						const allocated = allocation.then(async (): Promise<ConversationId> => {
							const index = nextIndex++;
							const existing = slots[index];
							if (existing !== undefined) return existing;
							const created = await api.commit(async (tx) => {
								const record = await tx.createConversation({
									ownership: { kind: "task", taskId: api.taskId },
								});
								await configure(tx, record.id, { extensions });
								return record.id;
							}, callContext);
							slots[index] = created;
							return created;
						});
						allocation = allocated.then(
							() => undefined,
							() => undefined,
						);
						return allocated;
					};

					const runAgent = async (request: {
						id: string;
						prompt: string;
						schema?: Record<string, unknown>;
					}): Promise<WorkflowAgentInvocationResult> => {
						try {
							const conversation = await allocateConversation();
							await api.details({ conversationId: conversation }, callContext);
							const handle = await api.conversation(conversation, callContext);
							if (handle === undefined) {
								return {
									ok: false,
									error: `Workflow agent conversation ${conversation} is not available`,
									kind: "agent-failed",
								};
							}
							let prompt = request.prompt;
							for (let attempt = 0; attempt <= WORKFLOW_STRUCTURED_OUTPUT_RETRIES; attempt++) {
								const requestId = `workflow:${request.id}:${attempt}`;
								const submission = await handle.submit(
									{ type: "input", content: prompt, requestId },
									callContext,
								);
								const settled = await submission.wait(callContext);
								if (settled.status !== "done" || settled.type !== "input") {
									return {
										ok: false,
										error: `workflow agent ${settled.status}`,
										kind: "agent-failed",
									};
								}
								const text = await answerText(api, settled.answer, callContext);
								if (request.schema === undefined) return { ok: true, output: text };
								const parsed = extractJson(text);
								if (parsed !== undefined) {
									const issues = validateAgainstSchema(parsed, request.schema);
									if (issues.length === 0) return { ok: true, output: parsed };
									prompt = `${request.prompt}\n\nYour previous response failed schema validation: ${issues.length} issue(s) — ${issues
										.map((issue) => `${issue.path || "(root)"}: ${issue.message}`)
										.join("; ")}. Return ONLY a JSON value matching the schema, no prose.`;
								} else {
									prompt = `${request.prompt}\n\nYour previous response could not be parsed as JSON. Return ONLY a JSON value matching the schema, with no surrounding prose.`;
								}
							}
							return {
								ok: false,
								error: `structured output failed validation after ${WORKFLOW_STRUCTURED_OUTPUT_RETRIES} retries`,
								kind: "invalid-output",
							};
						} catch (error) {
							return {
								ok: false,
								error: error instanceof Error ? error.message : String(error),
								kind: "agent-failed",
							};
						}
					};

					const runId = `run-${api.callId}`;
					const diagnostics: ToolDiagnostic[] = [];
					const runtime = new WorkflowRuntime(
						spec,
						{
							invoker: (request) => runAgent(request),
							maxConcurrent: options.maxConcurrent ?? WORKFLOW_DEFAULT_MAX_CONCURRENT,
							// No shared prompt cache across durable conversations: skip the launch stagger.
							staggerMs: 0,
							signal: callContext.abortSignal,
							onEvent: (event) => {
								if (event.type === "agent_start") {
									diagnostics.push({
										severity: "info",
										message: `workflow ${spec.name}: agent #${event.seq} ${event.label}`,
									});
								}
							},
						},
						runId,
					);
					const state = await runtime.run(toolArgs.args);
					return {
						output: [{ type: "text", text: renderState(state) }],
						isError: state.status !== "completed",
						diagnostics,
						details: {
							workflow: state.workflowName,
							status: state.status,
							agentCount: state.agentCount,
							phases: [...state.phases],
							agents: state.agents.map((agent) => ({
								seq: agent.seq,
								label: firstLine(agent.label),
								phase: agent.phase,
								status: agent.status,
							})),
						},
					};
				},
			}),
		],
	});
	registry.install(extension);
	return { installed: true, toolNames: [DURABLE_WORKFLOW_TOOL] };
}
