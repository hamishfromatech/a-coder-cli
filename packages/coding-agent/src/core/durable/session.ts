/**
 * A session-scoped Durable harness: one long-lived `Harness` per session worker, opened once over its `Storage`
 * (typically `StoreStorage`) and kept across turns. This is the substrate for steer/follow-up/abort/compact against an
 * existing conversation; the one-shot helpers in `runner.ts` remain for unattended runs.
 */

import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import type { AssistantMessage, Models } from "@earendil-works/pi-ai";
import {
	AssistantEntry,
	type Conversation,
	createRegistry,
	Harness as DurableHarness,
	type EntryId,
	type Harness,
	type HarnessSettings,
	idFromNumber,
	LiveDoc,
	type Registry,
	type Storage,
	type UserInput,
} from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import type { McpServerConfig } from "../mcp/types.ts";
import type { ModelRegistry } from "../model-registry.ts";
import { createDurableApprovalGate, type DurableApprovalOptions, DurableApprovalSignal } from "./approvals.ts";
import { type DurableCodemodeOptions, installDurableCodemode } from "./codemode.ts";
import { createDurableExecutionEnv, type DurableEnvSpec } from "./env.ts";
import { type DurableMcpReport, type DurableMcpToolSourceFactory, installDurableMcpTools } from "./mcp-tools.ts";
import { createRegistryModels } from "./models.ts";
import { installDurableSubagent } from "./subagent.ts";
import { installDurableTasks } from "./tasks.ts";
import { installDurableTeams } from "./teams.ts";
import { type DurableWorkflowOptions, installDurableWorkflow } from "./workflow.ts";

const context: Context = BACKGROUND_CONTEXT;

export interface DurableSessionOptions {
	/** Pre-opened Durable storage (e.g. `StoreStorage`); the session owns it until `close()`. */
	readonly storage: Storage;
	/** Stable run id, used for env naming and reports. */
	readonly runId: string;
	/** pi-ai models; omit and pass `registry` to run through the engine registry. */
	readonly models?: Models;
	/** Engine registry: models, auth and request configs resolve per request. */
	readonly registry?: ModelRegistry;
	/** Provider and model the conversation is pinned to. */
	readonly model: { readonly provider: string; readonly id: string };
	/** Working directory the tools execute in. */
	readonly cwd: string;
	/** Extra instructions prepended to the durable agent prompt. */
	readonly instructions?: string;
	/** Where the session's tools execute: local (default), the local pi-env daemon, or SSH. */
	readonly env?: DurableEnvSpec;
	/** Park side-effecting tool calls until the host approves them. */
	readonly approvals?: DurableApprovalOptions;
	/**
	 * MCP servers whose tools are installed into the session's registry beside the coding tools (as
	 * `mcp__<server>__<tool>`). Their tool lists are discovered once, when the session opens; a server that cannot be
	 * reached is reported and contributes nothing.
	 */
	readonly mcpServers?: readonly McpServerConfig[];
	/** Test seam: how a server's tools are discovered and called; defaults to a live `McpClient`. */
	readonly createMcpToolSource?: DurableMcpToolSourceFactory;
	/**
	 * Install code mode beside the coding and MCP tools, so the model can write one JavaScript script that calls them.
	 * `true` uses the defaults (a Node `CodemodeSandbox`, `models.*` available to scripts); an object overrides them.
	 * Omitted or `false` installs nothing: code mode is opt-in.
	 */
	readonly codemode?: boolean | DurableCodemodeOptions;
	/** Fault report sink; defaults to the process log. */
	readonly onReport?: DurableMcpReport;
	/**
	 * Install the durable `subagent` tool beside the coding tools, so the model can delegate a task to a child
	 * conversation and get its answer back. Defaults to on; `false` leaves the tool out.
	 */
	readonly subagent?: boolean;
	/**
	 * Install the durable `workflow` tool beside the coding tools, so the model can run a workflow script whose
	 * `agent()` invocations each run on their own child conversation. Defaults to on; `false` leaves the tool out.
	 */
	readonly workflows?: boolean | DurableWorkflowOptions;
	/**
	 * Install the durable `task_create`/`task_get`/`task_list`/`task_update` tools beside the coding tools, storing
	 * the task graph as a rewindable per-conversation document that the system prompt renders before every request.
	 * Defaults to on; `false` leaves the tools out.
	 */
	readonly tasks?: boolean;
	/**
	 * Install the durable `team_create`/`send_message`/`team_delete` tools beside the coding tools, keeping the active
	 * team as a session document whose teammates are long-lived child conversations that report answers back.
	 * Defaults to on; `false` leaves the tools out.
	 */
	readonly teams?: boolean;
	/** Harness-wide run policy (compaction, steering/follow-up modes, retry, etc.). */
	readonly settings?: HarnessSettings;
}

export interface DurableEntryRow {
	readonly id: string;
	readonly kind: string;
	readonly text: string;
}

export interface DurableEntriesQuery {
	/** Oldest entry id the page may include (inclusive). */
	readonly minEntry?: number;
	/** Newest entry id the page may include (inclusive). */
	readonly maxEntry?: number;
	/** Scan order; `descending` (the default) walks back from the newest entry. */
	readonly order?: "ascending" | "descending";
	/** Most entries to return (default 50). */
	readonly limit?: number;
}

export interface DurableEntriesPage {
	/** Entries oldest first within the page. */
	readonly items: DurableEntryRow[];
	/** Whether entries exist past this page in the requested scan order. */
	readonly more: boolean;
}

/** One live compaction task on the conversation. */
export interface DurableCompactionRow {
	readonly taskId: string;
	readonly trigger: string;
	readonly blocking: boolean;
	readonly attempt: number;
	readonly retry?: { readonly from: number; readonly at: number; readonly error: string };
}

/** The newest compaction that failed since a compaction last produced a summary. */
export interface DurableCompactionFailure {
	readonly taskId: string;
	readonly trigger: string;
	readonly error: string;
}

export interface DurableCompactionState {
	readonly running: DurableCompactionRow[];
	readonly failure?: DurableCompactionFailure;
}

export interface DurableSubmission {
	readonly id: string;
	wait(): Promise<{ readonly status: string; readonly text?: string }>;
	abort(): Promise<boolean>;
}

export interface DurableSession {
	readonly runId: string;
	readonly harness: Harness;
	readonly root: Conversation;
	/** Submit a prompt; `whenBusy` steers, queues as a follow-up, or rejects while a run is active. */
	submit(
		prompt: UserInput,
		options?: { readonly whenBusy?: "steer" | "followUp" | "reject" },
	): Promise<DurableSubmission>;
	/** Wait until the conversation's ordinary ownership scope is idle. */
	idle(): Promise<void>;
	/** The last assistant text committed to the conversation, if any. */
	lastAnswer(): Promise<string | undefined>;
	/** Conversation entries, oldest first, as `{ id, kind, text }` rows. */
	entries(max?: number): Promise<DurableEntryRow[]>;
	/** One grow-only page of conversation entries bounded by id, oldest first within the page, with `more` past it. */
	entriesPage(query: DurableEntriesQuery): Promise<DurableEntriesPage>;
	/** The conversation's usage ledger (model and tool spend). */
	usage(): Promise<import("@earendil-works/pi-durable").UsageState>;
	/** Manually compact the conversation; resolves with the compaction outcome. */
	compact(
		instructions?: string,
	): Promise<{ readonly status: string; readonly entryId?: string; readonly submissionId?: string }>;
	/**
	 * Abort the conversation's running compaction, if there is one, and resolve `true`. Conversation-owned (manual or
	 * threshold) compactions cancel; a compaction a generation is waiting for (`blocking`) is left alone, so `false`
	 * means nothing was cancelled.
	 */
	cancelCompaction(): Promise<boolean>;
	/** Live compaction tasks and the newest compaction failure since the last summary. */
	compactionState(): Promise<DurableCompactionState>;
	/** Abort the conversation's ordinary ownership scope and wait until it is idle. */
	abort(): Promise<boolean>;
	/** Deliver an approval decision to a parked tool call. */
	respondApproval(id: string, allow: boolean, reason?: string): Promise<boolean>;
	/** Close the harness (and its remote env). The caller owns `storage` separately. */
	close(): Promise<void>;
}

function entryText(entry: { model?: readonly unknown[] } | undefined): string {
	const message = entry?.model?.[0];
	if (message === undefined) return "";
	const content = (message as { content?: unknown }).content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.flatMap((block) =>
			block !== null && typeof block === "object" && (block as { type?: unknown }).type === "text"
				? [(block as { text?: unknown }).text]
				: [],
		)
		.flatMap((text) => (typeof text === "string" ? [text] : []))
		.join("");
}

function shownEntry(entry: { id: unknown; kind: string; model?: readonly unknown[] }): DurableEntryRow {
	return { id: String(entry.id), kind: entry.kind, text: entryText(entry) };
}

function answerText(entry: { model?: readonly unknown[] } | undefined): string | undefined {
	const message = entry?.model?.[0] as AssistantMessage | undefined;
	if (message === undefined) return undefined;
	return message.content
		.flatMap((block) => (block.type === "text" ? [block.text] : []))
		.join("")
		.trim();
}

export async function openDurableSession(options: DurableSessionOptions): Promise<DurableSession> {
	const models = options.models ?? (options.registry ? createRegistryModels(options.registry) : undefined);
	if (models === undefined) throw new Error("Durable session needs `models` or `registry`");
	const gate = options.approvals === undefined ? undefined : createDurableApprovalGate(options.approvals);
	const report: DurableMcpReport =
		options.onReport ??
		((fault) => {
			console.error(`[durable:${fault.kind}]`, fault.error);
		});
	const registry: Registry = createRegistry();
	const coding = createCodingTools();
	registry.install({
		...coding,
		tools: (coding.tools ?? []).map((tool) => (tool.name === "read" ? { ...tool, replay: "safe" as const } : tool)),
	});
	if (gate !== undefined) registry.install(gate.extension);
	installDurableSubagent(registry, options.subagent !== false);
	installDurableWorkflow(registry, options.workflows ?? true);
	installDurableTasks(registry, options.tasks !== false);
	installDurableTeams(registry, options.teams !== false);
	// Code mode lists the conversation's callable tools, so it is installed beside them, before the harness opens.
	const codemode = installDurableCodemode(registry, options.codemode);
	const mcp = await installDurableMcpTools(registry, options.mcpServers ?? [], {
		...(options.createMcpToolSource === undefined ? {} : { createSource: options.createMcpToolSource }),
		workspaceRoots: [options.cwd],
		onReport: report,
	});
	let remoteEnv: ReturnType<typeof createDurableExecutionEnv>;
	const env =
		options.env && options.env.kind !== "local"
			? () => {
					remoteEnv ??= createDurableExecutionEnv(options.env, { id: options.runId, cwd: options.cwd });
					if (!remoteEnv) throw new Error(`No execution environment for durable session "${options.runId}"`);
					return remoteEnv.env;
				}
			: (target: { readonly cwd?: string }) => new NodeExecutionEnv({ cwd: target.cwd ?? options.cwd });
	const harness = await DurableHarness.open(
		options.storage,
		{
			models,
			registry,
			env,
			...(options.settings === undefined ? {} : { settings: options.settings }),
			onReport: report,
		},
		context,
	);
	const root = await harness.root(context, {
		agent: {
			model: { provider: options.model.provider, modelId: options.model.id },
			cwd: options.cwd,
			...(options.instructions === undefined ? {} : { instructions: options.instructions }),
		},
	});
	harness.resume();
	await harness.waitForIdle(context).catch(() => {});
	let closed = false;
	return {
		runId: options.runId,
		harness,
		root,
		async submit(prompt, submitOptions) {
			const submission = await root.submit(
				{
					type: "input",
					content: prompt,
					...(submitOptions?.whenBusy === undefined ? {} : { whenBusy: submitOptions.whenBusy }),
				},
				context,
			);
			return {
				id: String(submission.id),
				async wait() {
					const settled = await submission.wait(context);
					if (settled.status !== "done") return { status: settled.status };
					const entry =
						settled.answer === undefined
							? undefined
							: await root.commit((tx) => tx.entry(AssistantEntry, settled.answer!), context);
					return { status: "done", text: answerText(entry) };
				},
				async abort() {
					const result = await submission.abort(context);
					return result === "aborted" || result === "already_placed";
				},
			};
		},
		async idle() {
			await root.waitForIdle(context).catch(() => {});
		},
		async lastAnswer() {
			// `entries()` pages newest first.
			const page = await root.entries({}, 200, undefined, context);
			const last = page.items.find((entry) => entry.kind === "pi.assistant");
			return answerText(last);
		},
		async usage() {
			return harness.usage(context);
		},
		async compact(instructions) {
			const id = await root.compact(instructions, context);
			const record = await harness.waitForTask(id, context);
			const outcome = record.state.outcome;
			if (outcome.status !== "completed") return { status: outcome.status };
			const result = outcome.result;
			return {
				status: "completed",
				...(result.entryId === undefined ? {} : { entryId: String(result.entryId) }),
				...(result.submissionId === undefined ? {} : { submissionId: String(result.submissionId) }),
			};
		},
		async cancelCompaction() {
			// `pi.live` lists the conversation's live compaction tasks; only conversation-owned ones cancel without
			// cutting off the run that waits for a blocking summary.
			const live = await harness.snapshot(LiveDoc, root.id, context);
			const running = (live?.compactions ?? []).filter((status) => !status.blocking);
			if (running.length === 0) return false;
			let cancelled = false;
			for (const status of running) {
				const result = await harness.abortTask(status.taskId, context);
				cancelled = cancelled || result === "marked" || result === "terminal";
			}
			return cancelled;
		},
		async compactionState() {
			const live = await harness.snapshot(LiveDoc, root.id, context);
			const failure = live?.compactionFailure;
			return {
				running: (live?.compactions ?? []).map((status) => ({
					taskId: String(status.taskId),
					trigger: status.trigger,
					blocking: status.blocking,
					attempt: status.attempt,
					...(status.retry === undefined ? {} : { retry: { ...status.retry } }),
				})),
				...(failure === undefined
					? {}
					: { failure: { taskId: String(failure.taskId), trigger: failure.trigger, error: failure.error } }),
			};
		},
		async entries(max) {
			const page = await root.entries({}, max ?? 200, undefined, context);
			// `entries()` pages newest first; the contract exposes oldest first.
			return [...page.items].reverse().map(shownEntry);
		},
		async entriesPage(query) {
			const order = query.order ?? "descending";
			const page = await root.entries(
				{
					...(query.minEntry === undefined ? {} : { minEntryId: idFromNumber<EntryId>(query.minEntry) }),
					...(query.maxEntry === undefined ? {} : { maxEntryId: idFromNumber<EntryId>(query.maxEntry) }),
					order,
				},
				query.limit ?? 50,
				undefined,
				context,
			);
			// Pages arrive in scan order; each page is returned oldest first and `more` points past it in that order.
			const items = page.items.map(shownEntry);
			return { items: order === "descending" ? items.reverse() : items, more: page.next !== undefined };
		},
		async abort() {
			await root.abort(context);
			return true;
		},
		async respondApproval(id, allow, reason) {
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
		async close() {
			if (closed) return;
			closed = true;
			await harness.close(context).catch(() => {});
			await mcp.close();
			await codemode.close();
			await remoteEnv?.close().catch(() => {});
		},
	};
}
