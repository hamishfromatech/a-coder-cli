/**
 * Durable execution for unattended runs (cron, background turns).
 *
 * Upstream Pi 1.x extracted `pi-durable`: a harness where every step of a run is a
 * checkpointed task over pluggable storage. A run that dies mid–model-request or
 * mid–tool-call is resumed by the next process that opens the same storage, instead
 * of being lost — the failure mode our heartbeat/background runs kept hitting.
 *
 * This module adapts the vendored harness to the engine: JSONL storage under the
 * engine data directory, the durable coding tools, and a Node execution env scoped to
 * the run's working directory. Our providers keep working unchanged: durable builds
 * system-message transcripts, and `Models` normalizes them into `Context` before
 * dispatch (see `ai/src/utils/transcript.ts`).
 */

import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import type { AssistantMessage, Models } from "@earendil-works/pi-ai";
import {
	AssistantEntry,
	createRegistry,
	Harness as DurableHarness,
	type Harness,
	type Registry,
	type Storage,
} from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { openNodeJsonlStorage } from "@earendil-works/pi-durable/storage/jsonl/node";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import type { McpServerConfig } from "../mcp/types.ts";
import type { ModelRegistry } from "../model-registry.ts";
import {
	createDurableApprovalGate,
	type DurableApprovalGate,
	type DurableApprovalOptions,
	DurableApprovalSignal,
} from "./approvals.ts";
import { type DurableCodemodeOptions, installDurableCodemode } from "./codemode.ts";
import { createDurableExecutionEnv, type DurableEnvSpec } from "./env.ts";
import { type DurableMcpToolSourceFactory, installDurableMcpTools } from "./mcp-tools.ts";
import { createRegistryModels } from "./models.ts";
import { installDurableSubagent } from "./subagent.ts";
import { installDurableTasks } from "./tasks.ts";
import { installDurableTeams } from "./teams.ts";
import { type DurableWorkflowOptions, installDurableWorkflow } from "./workflow.ts";

export { createDurableApprovalGate, DurableApprovalSignal };
export { StoreStorage } from "@earendil-works/pi-durable/storage/store";
export {
	expandPromptTemplate,
	type LoadPromptTemplatesOptions,
	loadPromptTemplates,
	type PromptTemplate,
} from "../prompt-templates.ts";
export type { DurableApprovalGate, DurableApprovalOptions, DurableApprovalRequest } from "./approvals.ts";
export {
	type DurableCodemodeInstallation,
	type DurableCodemodeOptions,
	installDurableCodemode,
} from "./codemode.ts";
export { buildDurableInstructions } from "./instructions.ts";
export {
	type DurableMcpInstallation,
	type DurableMcpOptions,
	type DurableMcpReport,
	type DurableMcpToolSource,
	type DurableMcpToolSourceFactory,
	durableMcpToolName,
	durableMcpTools,
	installDurableMcpTools,
} from "./mcp-tools.ts";
export { createRegistryModels } from "./models.ts";
export {
	type DurableEntryRow,
	type DurableSession,
	type DurableSessionOptions,
	type DurableSubmission,
	openDurableSession,
} from "./session.ts";
export {
	DURABLE_SUBAGENT_EXTENSION,
	DURABLE_SUBAGENT_TOOL,
	type DurableSubagentInstallation,
	installDurableSubagent,
} from "./subagent.ts";
export {
	DURABLE_TASK_CREATE_TOOL,
	DURABLE_TASK_GET_TOOL,
	DURABLE_TASK_LIST_TOOL,
	DURABLE_TASK_TOOLS,
	DURABLE_TASK_UPDATE_TOOL,
	DURABLE_TASKS_EXTENSION,
	type DurableTaskRow,
	type DurableTaskStatus,
	type DurableTasksInstallation,
	installDurableTasks,
} from "./tasks.ts";
export {
	DURABLE_TEAM_TOOLS,
	DURABLE_TEAMS_EXTENSION,
	type DurableTeamMember,
	type DurableTeamsInstallation,
	installDurableTeams,
} from "./teams.ts";
export {
	DURABLE_WORKFLOW_EXTENSION,
	DURABLE_WORKFLOW_TOOL,
	type DurableWorkflowInstallation,
	type DurableWorkflowOptions,
	installDurableWorkflow,
} from "./workflow.ts";

/** The harness context every call takes; background work is not bound to a UI request. */
const context: Context = BACKGROUND_CONTEXT;

export interface DurableRunOptions {
	/** Directory holding one JSONL storage file per run; ignored when `storage` is given. */
	storageDir?: string;
	/** Pre-opened Durable storage (e.g. `StoreStorage`); takes precedence over `storageDir`. */
	storage?: Storage;
	/** Stable run id; the JSONL storage file name when using `storageDir`. Reopening the same id resumes that run. */
	runId: string;
	/** pi-ai models; omit and pass `registry` to run through the engine registry. */
	models?: Models;
	/** Engine registry: models, auth and request configs resolve per request. */
	registry?: ModelRegistry;
	/** Provider and model the run's conversation is pinned to. */
	model: { provider: string; id: string };
	/** Working directory the tools execute in. */
	cwd: string;
	/** The task prompt. */
	prompt: string;
	/** Extra instructions prepended to the durable agent prompt. */
	instructions?: string;
	/** Park side-effecting tool calls until the host approves them (openDurableRun only). */
	approvals?: DurableApprovalOptions;
	/** Where the run's tools execute: local (default), the local pi-env daemon, or SSH. */
	env?: DurableEnvSpec;
	/**
	 * MCP servers whose tools are installed into the run's registry beside the coding tools (as
	 * `mcp__<server>__<tool>`). Their tool lists are discovered once, when the run opens; a server that cannot be
	 * reached is reported and contributes nothing.
	 */
	mcpServers?: readonly McpServerConfig[];
	/** Test seam: how a server's tools are discovered and called; defaults to a live `McpClient`. */
	createMcpToolSource?: DurableMcpToolSourceFactory;
	/**
	 * Install code mode beside the coding and MCP tools, so the model can write one JavaScript script that calls them.
	 * `true` uses the defaults (a Node `CodemodeSandbox`, `models.*` available to scripts); an object overrides them.
	 * Omitted or `false` installs nothing: code mode is opt-in.
	 */
	codemode?: boolean | DurableCodemodeOptions;
	/**
	 * Install the durable `subagent` tool beside the coding tools, so the model can delegate a task to a child
	 * conversation and get its answer back. Defaults to on; `false` leaves the tool out.
	 */
	subagent?: boolean;
	/**
	 * Install the durable `workflow` tool beside the coding tools, so the model can run a workflow script whose
	 * `agent()` invocations each run on their own child conversation. Defaults to on; `false` leaves the tool out.
	 */
	workflows?: boolean | DurableWorkflowOptions;
	/**
	 * Install the durable `task_create`/`task_get`/`task_list`/`task_update` tools beside the coding tools, storing
	 * the task graph as a rewindable per-conversation document that the system prompt renders before every request.
	 * Defaults to on; `false` leaves the tools out.
	 */
	tasks?: boolean;
	/**
	 * Install the durable `team_create`/`send_message`/`team_delete` tools beside the coding tools, keeping the active
	 * team as a session document whose teammates are long-lived child conversations that report answers back.
	 * Defaults to on; `false` leaves the tools out.
	 */
	teams?: boolean;
}

export type DurableRunStatus = "done" | "unanswered";

export interface DurableRunResult {
	status: DurableRunStatus;
	/** The final assistant text, when the run produced one. */
	text?: string;
}

/** Storage directory for a run id (JSONL storage is directory-backed). */
export function durableStoragePath(storageDir: string, runId: string): string {
	return join(storageDir, runId.replace(/[^A-Za-z0-9._-]+/g, "_"));
}

/**
 * Tools whose interruption may be replayed on recovery. Reads have no side
 * effects; writes, edits and bash do, so an interrupted call is reported to the
 * model with its partial output instead of being re-run.
 */
const REPLAY_SAFE_TOOLS = new Set(["read"]);

/** Registry with the durable coding tools (read, write, edit, bash) installed. */
export function createDurableRegistry(gate?: DurableApprovalGate): Registry {
	const registry = createRegistry();
	const coding = createCodingTools();
	registry.install({
		...coding,
		tools: (coding.tools ?? []).map((tool) =>
			REPLAY_SAFE_TOOLS.has(tool.name) ? { ...tool, replay: "safe" as const } : tool,
		),
	});
	if (gate !== undefined) registry.install(gate.extension);
	return registry;
}

async function openHarness(
	options: DurableRunOptions,
	gate?: DurableApprovalGate,
): Promise<{ harness: Harness; registry: Registry; close: () => Promise<void> }> {
	const models = options.models ?? (options.registry ? createRegistryModels(options.registry) : undefined);
	if (models === undefined) throw new Error("Durable run needs `models` or `registry`");
	if (options.storage === undefined && options.storageDir === undefined) {
		throw new Error("Durable run needs `storage` or `storageDir`");
	}
	if (options.storageDir !== undefined) await mkdir(options.storageDir, { recursive: true });
	const registry = createDurableRegistry(gate);
	installDurableSubagent(registry, options.subagent !== false);
	installDurableWorkflow(registry, options.workflows ?? true);
	installDurableTasks(registry, options.tasks !== false);
	installDurableTeams(registry, options.teams !== false);
	// Code mode and MCP tools go in beside the coding tools, before the harness opens: code mode lists the callable
	// tools in its prompt section, and an interrupted MCP call is reported rather than replayed on recovery.
	const codemode = installDurableCodemode(registry, options.codemode);
	const mcp = await installDurableMcpTools(registry, options.mcpServers ?? [], {
		...(options.createMcpToolSource === undefined ? {} : { createSource: options.createMcpToolSource }),
		workspaceRoots: [options.cwd],
	});
	// Remote execution environments are created lazily on first use and closed with the harness.
	let remoteEnv: ReturnType<typeof createDurableExecutionEnv>;
	const env =
		options.env && options.env.kind !== "local"
			? () => {
					remoteEnv ??= createDurableExecutionEnv(options.env, { id: options.runId, cwd: options.cwd });
					if (!remoteEnv) throw new Error(`No execution environment for durable run "${options.runId}"`);
					return remoteEnv.env;
				}
			: (target: { readonly cwd?: string }) => new NodeExecutionEnv({ cwd: target.cwd ?? options.cwd });
	let harness: Harness;
	try {
		harness = await DurableHarness.open(
			options.storage ??
				(await openNodeJsonlStorage(durableStoragePath(options.storageDir!, options.runId), context)),
			{
				models,
				registry,
				env,
				onReport: (report) => {
					// Unattended runs have no UI; surface faults on the run log only.
					console.error(`[durable:${report.kind}]`, report.error);
				},
			},
			context,
		);
	} catch (error) {
		// Nothing ran yet: release the tool connections the registry holds before surfacing the failure.
		await mcp.close().catch(() => {});
		await codemode.close().catch(() => {});
		await remoteEnv?.close().catch(() => {});
		throw error;
	}
	// One closer for everything the harness owns, so every run path tears down in the same order the session does.
	const close = async (): Promise<void> => {
		await harness.close(context).catch(() => {});
		await mcp.close().catch(() => {});
		await codemode.close().catch(() => {});
		await remoteEnv?.close().catch(() => {});
	};
	return { harness, registry, close };
}

/** Text of the assistant message an answer entry points at. */
function answerText(entry: { model?: readonly unknown[] } | undefined): string | undefined {
	const message = entry?.model?.[0] as AssistantMessage | undefined;
	if (message === undefined) return undefined;
	return message.content
		.flatMap((block) => (block.type === "text" ? [block.text] : []))
		.join("")
		.trim();
}

/** Run a prompt to completion under durable storage; safe to retry by reopening. */
export async function runDurablePrompt(options: DurableRunOptions): Promise<DurableRunResult> {
	const { harness, close } = await openHarness(options);
	try {
		const root = await harness.root(context, {
			agent: {
				model: { provider: options.model.provider, modelId: options.model.id },
				cwd: options.cwd,
				...(options.instructions === undefined ? {} : { instructions: options.instructions }),
			},
		});
		harness.resume();
		const submission = await root.submit({ type: "input", content: options.prompt }, context);
		const settled = await submission.wait(context);
		if (settled.status !== "done") return { status: settled.status };
		const entry =
			settled.answer === undefined
				? undefined
				: await root.commit((tx) => tx.entry(AssistantEntry, settled.answer!), context);
		return { status: "done", text: answerText(entry) };
	} finally {
		await close();
	}
}

/** A durable run handle kept open across calls so a host can abort or close it. */
export interface DurableRunHandle {
	readonly runId: string;
	/** Submit a prompt to the same conversation and wait for its answer. */
	submit(prompt: string): Promise<DurableSubmissionHandle>;
	/** Abort the conversation's ordinary ownership scope and wait until it is idle. */
	abort(): Promise<boolean>;
	/** Deliver an approval decision to a parked tool call. Returns false when no such call is parked. */
	respondApproval(id: string, allow: boolean, reason?: string): Promise<boolean>;
	close(): Promise<void>;
}

export interface DurableSubmissionHandle {
	readonly id: string;
	wait(): Promise<DurableRunResult>;
	abort(): Promise<boolean>;
}

/**
 * Open a durable run without submitting a prompt. The returned handle keeps the harness open so callers can submit,
 * abort and close it independently; `close()` must still be called when the run is finished.
 */
export async function openDurableRun(options: Omit<DurableRunOptions, "prompt">): Promise<DurableRunHandle> {
	const gate = options.approvals === undefined ? undefined : createDurableApprovalGate(options.approvals);
	const { harness, close: closeHarness } = await openHarness({ ...options, prompt: "" }, gate);
	let root: Awaited<ReturnType<Harness["root"]>>;
	try {
		root = await harness.root(context, {
			agent: {
				model: { provider: options.model.provider, modelId: options.model.id },
				cwd: options.cwd,
				...(options.instructions === undefined ? {} : { instructions: options.instructions }),
			},
		});
	} catch (error) {
		await closeHarness();
		throw error;
	}
	harness.resume();
	await harness.waitForIdle(context).catch(() => {});
	let closed = false;
	const close = async (): Promise<void> => {
		if (closed) return;
		closed = true;
		await closeHarness();
	};
	return {
		runId: options.runId,
		async submit(prompt: string): Promise<DurableSubmissionHandle> {
			const submission = await root.submit({ type: "input", content: prompt }, context);
			return {
				id: String(submission.id),
				async wait(): Promise<DurableRunResult> {
					const settled = await submission.wait(context);
					if (settled.status !== "done") return { status: settled.status };
					const entry =
						settled.answer === undefined
							? undefined
							: await root.commit((tx) => tx.entry(AssistantEntry, settled.answer!), context);
					return { status: "done", text: answerText(entry) };
				},
				async abort(): Promise<boolean> {
					const result = await submission.abort(context);
					return result === "aborted" || result === "already_placed";
				},
			};
		},
		async abort(): Promise<boolean> {
			await root.abort(context);
			return true;
		},
		async respondApproval(id: string, allow: boolean, reason?: string): Promise<boolean> {
			if (gate === undefined) return false;
			const pending = gate.pending.get(id);
			if (pending === undefined) return false;
			const result = await harness.signal(
				pending.taskId,
				DurableApprovalSignal,
				pending.key,
				{ allow, reason: reason ?? (allow ? "Approved" : "Denied") },
				context,
			);
			gate.pending.delete(id);
			return result === "delivered" || result === "duplicate";
		},
		close,
	};
}

/**
 * Continue an existing durable run with a follow-up prompt: reopens the run's
 * storage, waits for any interrupted step to settle, then submits the prompt to
 * the same conversation. Creates the run when its storage does not exist yet.
 */
export async function continueDurableRun(options: DurableRunOptions): Promise<DurableRunResult> {
	const { harness, close } = await openHarness(options);
	try {
		const root = await harness.root(context, {
			agent: {
				model: { provider: options.model.provider, modelId: options.model.id },
				cwd: options.cwd,
				...(options.instructions === undefined ? {} : { instructions: options.instructions }),
			},
		});
		harness.resume();
		await harness.waitForIdle(context).catch(() => {});
		const submission = await root.submit({ type: "input", content: options.prompt }, context);
		const settled = await submission.wait(context);
		if (settled.status !== "done") return { status: settled.status };
		const entry =
			settled.answer === undefined
				? undefined
				: await root.commit((tx) => tx.entry(AssistantEntry, settled.answer!), context);
		return { status: "done", text: answerText(entry) };
	} finally {
		await close();
	}
}

/**
 * Reopen a run's storage and let the harness finish whatever was interrupted
 * (cut-off model requests, tool calls, nested tasks). Resolves undefined when the
 * storage file does not exist.
 */
export async function resumeDurableRun(
	options: Omit<DurableRunOptions, "prompt">,
): Promise<DurableRunResult | undefined> {
	const { harness, close } = await openHarness({ ...options, prompt: "" });
	try {
		harness.resume();
		const root = await harness.root(context);
		await harness.waitForIdle(context);
		// `entries()` pages newest first.
		const entries = await root.entries({}, 200, undefined, context);
		const last = entries.items.find((entry) => entry.kind === "pi.assistant");
		return { status: "done", text: answerText(last) };
	} catch {
		return undefined;
	} finally {
		await close();
	}
}
