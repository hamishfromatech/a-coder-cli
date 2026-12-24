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

import type { Context } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { AssistantMessage, Models } from "@earendil-works/pi-ai";
import {
	AssistantEntry,
	createRegistry,
	Harness as DurableHarness,
	type Harness,
	type Registry,
} from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { openNodeJsonlStorage } from "@earendil-works/pi-durable/storage/jsonl/node";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import type { ModelRegistry } from "../model-registry.ts";
import { createDurableExecutionEnv, type DurableEnvSpec } from "./env.ts";
import { createRegistryModels } from "./models.ts";

/** The harness context every call takes; background work is not bound to a UI request. */
const context: Context = BACKGROUND_CONTEXT;

export interface DurableRunOptions {
	/** Directory holding one storage file per run. */
	storageDir: string;
	/** Stable run id; the storage file name. Reopening the same id resumes that run. */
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
	/** Where the run's tools execute: local (default), the local pi-env daemon, or SSH. */
	env?: DurableEnvSpec;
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
function createDurableRegistry(): Registry {
	const registry = createRegistry();
	const coding = createCodingTools();
	registry.install({
		...coding,
		tools: (coding.tools ?? []).map((tool) =>
			REPLAY_SAFE_TOOLS.has(tool.name) ? { ...tool, replay: "safe" as const } : tool,
		),
	});
	return registry;
}

async function openHarness(
	options: DurableRunOptions,
): Promise<{ harness: Harness; registry: Registry; closeEnv: () => Promise<void> }> {
	const models = options.models ?? (options.registry ? createRegistryModels(options.registry) : undefined);
	if (models === undefined) throw new Error("Durable run needs `models` or `registry`");
	await mkdir(options.storageDir, { recursive: true });
	const registry = createDurableRegistry();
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
	const harness = await DurableHarness.open(
		await openNodeJsonlStorage(durableStoragePath(options.storageDir, options.runId), context),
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
	return {
		harness,
		registry,
		closeEnv: async () => {
			await remoteEnv?.close().catch(() => {});
		},
	};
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
	const { harness, closeEnv } = await openHarness(options);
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
		await harness.close(context).catch(() => {});
		await closeEnv();
	}
}

/**
 * Continue an existing durable run with a follow-up prompt: reopens the run's
 * storage, waits for any interrupted step to settle, then submits the prompt to
 * the same conversation. Creates the run when its storage does not exist yet.
 */
export async function continueDurableRun(options: DurableRunOptions): Promise<DurableRunResult> {
	const { harness, closeEnv } = await openHarness(options);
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
		await harness.close(context).catch(() => {});
		await closeEnv();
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
	const { harness, closeEnv } = await openHarness({ ...options, prompt: "" });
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
		await harness.close(context).catch(() => {});
		await closeEnv();
	}
}
