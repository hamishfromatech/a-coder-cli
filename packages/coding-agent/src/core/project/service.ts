/**
 * Durable project service: create project records from plans, assess whether a
 * plan needs a long-running durable agent, and run project turns on the durable
 * harness (harness v2) with checkpointing, supervisor decisions, a permission
 * gate, human park requests and budget caps.
 */

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import type { AssistantMessage, Models, ModelThinkingLevel, ToolResultMessage } from "@earendil-works/pi-ai";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import {
	type Conversation,
	ConversationBusy,
	createRegistry,
	Harness as DurableHarness,
	type Extension,
	type Harness,
	type Registry,
	ROOT_CONVERSATION_ID,
	type TaskId,
} from "@earendil-works/pi-durable";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { openNodeJsonlStorage } from "@earendil-works/pi-durable/storage/jsonl/node";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import type { DecisionGate } from "../decision-gate.ts";
import {
	type AutoContinueDecision,
	type AutoContinueHistoryEntry,
	type AutoContinueState,
	decideAutoContinue,
	recordAutoContinueDecision,
} from "../decision-policy.ts";
import type { PermissionPolicyConfig, ResolvedAutoContinueSettings } from "../settings-manager.ts";
import { createProjectExecutionEnv } from "./env.ts";
import { budgetForTier, decideProjectFit, localProjectFit, type ProjectFitInput } from "./fit.ts";
import { createProjectPermissionGate, ProjectToolApproval } from "./gate.ts";
import { markPlanItem, parsePlanItems, rewritePlanItems, summarizePlanText } from "./plan.ts";
import { ProjectStore, sanitizeProjectId } from "./store.ts";
import {
	mapTranscriptEntries,
	type ProjectSummary,
	type ProjectTranscriptEntry,
	summarizeProject,
	summarizeProjects,
} from "./summary.ts";
import { createProjectControlTools, type ProjectPlanItemUpdate, ProjectQuestion } from "./tools.ts";
import type {
	ProjectBudget,
	ProjectEnv,
	ProjectFitAssessment,
	ProjectPendingRequest,
	ProjectRecord,
	ProjectStatus,
	ProjectUsage,
} from "./types.ts";

/** A change a ProjectService reports to its host (RPC events, UI refresh). */
export type ProjectServiceEvent =
	| { readonly type: "updated"; readonly record: ProjectRecord }
	| { readonly type: "pending"; readonly record: ProjectRecord; readonly request: ProjectPendingRequest }
	| { readonly type: "resolved"; readonly record: ProjectRecord; readonly key: string }
	| { readonly type: "removed"; readonly id: string };

export interface ProjectServiceOptions {
	/** Directory holding project folders; typically `<agentDir>/projects`. */
	readonly projectsDir: string;
	/** pi-ai models used by the durable run and the project supervisor. */
	readonly models: Models | (() => Models);
	/** Decision gate for project-fit, permission checks and supervisor decisions. */
	readonly decisions?: DecisionGate;
	/** Static auto-mode permission policy for the durable gate; default `{ softDeny: ["$defaults"] }`. */
	readonly policies?: PermissionPolicyConfig;
	/** Default supervisor settings (mode smart, thresholds); merged over the defaults. */
	readonly autoContinue?: Partial<ResolvedAutoContinueSettings>;
	/** Build the durable run's ExecutionEnv; defaults to NodeExecutionEnv (or pi-env daemon/ssh for remote envs). */
	readonly createExecutionEnv?: (record: ProjectRecord) => ExecutionEnv | Promise<ExecutionEnv>;
	/** Extra durable extensions installed for a project (host hook for opt-in tools such as MCP servers). */
	readonly extraExtensions?: (record: ProjectRecord) => readonly Extension[];
	/** Called on every project state change: create, save, pending park/resolve, remove. */
	readonly onEvent?: (event: ProjectServiceEvent) => void;
	readonly context?: Context;
	readonly now?: () => number;
}

export interface CreateProjectInput {
	readonly title?: string;
	readonly goal: string;
	readonly plan?: string;
	readonly planFile?: string;
	readonly cwd: string;
	readonly provider: string;
	readonly modelId: string;
	readonly thinkingLevel?: ModelThinkingLevel;
	readonly budget?: ProjectBudget;
	readonly fit?: ProjectFitAssessment;
	/** Execution environment: local checkout, isolated git worktree, local pi-env daemon, or SSH remote env. */
	readonly env?: ProjectEnv | { readonly kind: "worktree"; readonly base?: string };
	/** Extra opt-in tool packs (e.g. "codemode"). */
	readonly tools?: readonly string[];
}

export interface StartProjectFromPlanInput {
	readonly goal: string;
	readonly plan?: string;
	readonly planFile?: string;
	readonly cwd: string;
	readonly provider: string;
	readonly modelId: string;
	readonly thinkingLevel?: ModelThinkingLevel;
	readonly title?: string;
	readonly budget?: ProjectBudget;
	/** Run tools in an isolated git worktree instead of the checkout. */
	readonly worktree?: boolean;
	/** Run tools through a remote execution env: the local pi-env daemon, or SSH. */
	readonly env?: ProjectEnv;
	/** Extra opt-in tool packs (e.g. "codemode"). */
	readonly tools?: readonly string[];
	/** Precomputed fit assessment; otherwise assessed from the plan. */
	readonly fit?: ProjectFitAssessment;
}

export interface ProjectRunOptions {
	/** Input to submit (first run's initial prompt, or a follow-up message). */
	readonly prompt?: string;
	/** Max supervisor continuations in this call; defaults to the project budget's maxRounds. */
	readonly maxRounds?: number;
	/** Called whenever a new human request (approval or question) is parked. */
	readonly onPending?: (request: ProjectPendingRequest) => void;
	/**
	 * Return as soon as a tool call parks for human input instead of waiting for
	 * the answer (daemon / resume-on-boot). The parked state stays durable.
	 */
	readonly stopWhenParked?: boolean;
	/** Re-announce pending requests from a previous process to onPending. Default true. */
	readonly announcePending?: boolean;
}

export interface ProjectRunResult {
	readonly status: ProjectStatus;
	readonly summary?: string;
	readonly usage: ProjectUsage;
	readonly rounds: number;
	/** True when the agent called `project_finish`. */
	readonly finished: boolean;
	readonly pending: readonly ProjectPendingRequest[];
	readonly error?: unknown;
}

type OpenHarness = Harness;

export class ProjectService {
	readonly store: ProjectStore;
	private readonly options: ProjectServiceOptions;
	private active:
		| { readonly id: string; readonly harness: OpenHarness; readonly root: Conversation; readonly context: Context }
		| undefined;
	private readonly supervisorHistory = new Map<string, AutoContinueHistoryEntry[]>();

	constructor(options: ProjectServiceOptions) {
		this.options = options;
		this.store = new ProjectStore(options.projectsDir);
	}

	private now(): number {
		return this.options.now?.() ?? Date.now();
	}

	/** Whether a plan needs a durable project (decision model when reachable, else local heuristic). */
	async assessFit(input: ProjectFitInput, signal?: AbortSignal): Promise<ProjectFitAssessment> {
		if (!this.options.decisions) return localProjectFit(input);
		return decideProjectFit(this.options.decisions, input, signal);
	}

	/** Create and persist a project record (does not start a run). */
	async create(input: CreateProjectInput): Promise<ProjectRecord> {
		const fit = input.fit ?? (await this.assessFit({ goal: input.goal, plan: input.plan, cwd: input.cwd }));
		const title = input.title?.trim() || input.goal.trim().slice(0, 80) || "project";
		const slug = sanitizeProjectId(input.title ?? input.goal).slice(0, 32);
		const id = `${slug}-${randomUUID().slice(0, 8)}`;
		const timestamp = this.now();
		let env: ProjectEnv | undefined;
		if (input.env?.kind === "worktree") {
			env = this.createWorktree({ id, cwd: input.cwd, base: input.env.base });
		} else if (input.env !== undefined) {
			env = input.env;
		}
		const record: ProjectRecord = {
			id,
			title,
			goal: input.goal,
			cwd: input.cwd,
			provider: input.provider,
			modelId: input.modelId,
			...(input.thinkingLevel ? { thinkingLevel: input.thinkingLevel } : {}),
			...(input.planFile ? { planFile: input.planFile } : {}),
			...(input.plan !== undefined ? { plan: input.plan } : {}),
			createdAt: timestamp,
			updatedAt: timestamp,
			status: "idle",
			budget: input.budget ?? budgetForTier(fit.budgetTier),
			usage: { rounds: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 },
			...(env ? { env } : {}),
			...(input.tools && input.tools.length > 0 ? { tools: [...new Set(input.tools)] } : {}),
			fit,
			pending: [],
		};
		const created = this.store.create(record, input.plan);
		this.emit({ type: "updated", record: created });
		return created;
	}

	/** Create the project's isolated git worktree under the project directory. */
	private createWorktree(input: { id: string; cwd: string; base?: string }): ProjectEnv {
		const path = join(this.store.projectDir(input.id), "worktree");
		const branch = `acoder/project-${input.id}`;
		mkdirSync(this.store.projectDir(input.id), { recursive: true });
		try {
			const args = ["worktree", "add", "-b", branch, path, ...(input.base ? [input.base] : [])];
			execFileSync("git", args, { cwd: input.cwd, stdio: "pipe" });
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error);
			throw new Error(
				`Could not create a git worktree for project "${input.id}" in ${input.cwd}: ${detail}. Start projects with --worktree only inside a git repository.`,
			);
		}
		return { kind: "worktree", path, branch, ...(input.base ? { base: input.base } : {}) };
	}

	/** Assess a plan (or its file) and create the project record from it. */
	async startFromPlan(
		input: StartProjectFromPlanInput,
		signal?: AbortSignal,
	): Promise<{ record: ProjectRecord; fit: ProjectFitAssessment }> {
		let plan = input.plan;
		if (plan === undefined && input.planFile && existsSync(input.planFile)) {
			plan = readFileSync(input.planFile, "utf8");
		}
		const fit = input.fit ?? (await this.assessFit({ goal: input.goal, plan, cwd: input.cwd }, signal));
		const record = await this.create({
			...(input.title ? { title: input.title } : {}),
			goal: input.goal,
			...(plan !== undefined ? { plan } : {}),
			...(input.planFile ? { planFile: input.planFile } : {}),
			cwd: input.cwd,
			provider: input.provider,
			modelId: input.modelId,
			...(input.thinkingLevel ? { thinkingLevel: input.thinkingLevel } : {}),
			...(input.budget ? { budget: input.budget } : {}),
			...(input.worktree ? { env: { kind: "worktree" as const } } : {}),
			...(input.env ? { env: input.env } : {}),
			...(input.tools && input.tools.length > 0 ? { tools: input.tools } : {}),
			fit,
		});
		return { record, fit };
	}

	get(id: string): ProjectRecord | undefined {
		return this.store.get(id);
	}

	list(): ProjectRecord[] {
		return this.store.list();
	}

	remove(id: string): boolean {
		const removed = this.store.remove(id);
		if (removed) this.emit({ type: "removed", id });
		return removed;
	}

	/** Compact summaries of every project, newest first. */
	summaries(): ProjectSummary[] {
		return summarizeProjects(this.store.list());
	}

	summary(id: string): ProjectSummary | undefined {
		const record = this.store.get(id);
		return record ? summarizeProject(record) : undefined;
	}

	/**
	 * Recent displayable entries of the project's durable conversation, oldest
	 * first. Reads the durable storage read-only, so it works while no harness
	 * is open (attached UI, inbox) and never resumes the run.
	 */
	async getTranscript(id: string, limit = 100): Promise<ProjectTranscriptEntry[]> {
		const context = this.options.context ?? BACKGROUND_CONTEXT;
		const max = Math.max(1, Math.min(limit, 500));
		let storage: Awaited<ReturnType<typeof openNodeJsonlStorage>>;
		try {
			storage = await openNodeJsonlStorage(this.store.durableDir(id), context, { readOnly: true });
		} catch {
			return [];
		}
		try {
			const page = await storage.scanEntries(
				{ conversationId: ROOT_CONVERSATION_ID, order: "descending" },
				max,
				undefined,
				context,
			);
			return mapTranscriptEntries([...page.items].reverse());
		} catch {
			return [];
		} finally {
			await storage.close(context).catch(() => {});
		}
	}

	/** Recent decision-model decisions from the shared gate, when configured. */
	getDecisionTrace() {
		return this.options.decisions?.getTrace() ?? [];
	}

	private buildRegistry(
		record: ProjectRecord,
		onPending: (request: ProjectPendingRequest) => void,
		onResolved: (key: string) => void,
	): Registry {
		const registry = createRegistry();
		const coding = createCodingTools();
		registry.install({
			...coding,
			tools: (coding.tools ?? []).map((tool) =>
				tool.name === "read" ? { ...tool, replay: "safe" as const } : tool,
			),
		});
		const control = createProjectControlTools({
			onPending,
			onResolved,
			onPlanItemUpdate: (change) => this.applyPlanItemUpdate(record, change),
		});
		registry.install(control.extension);
		if (record.tools?.includes("codemode")) {
			registry.install(createCodemodeExtension({ sandbox: new CodemodeSandbox() }));
		}
		for (const extension of this.options.extraExtensions?.(record) ?? []) registry.install(extension);
		registry.install(
			createProjectPermissionGate({
				...(this.options.decisions ? { gate: this.options.decisions } : {}),
				cwd: record.cwd,
				...(this.options.policies ? { policies: this.options.policies } : {}),
				goal: record.goal,
				...(record.plan ? { plan: record.plan } : {}),
				onPending,
				onResolved,
			}),
		);
		return registry;
	}

	private async openHarness(
		record: ProjectRecord,
		context: Context,
		onPending: (request: ProjectPendingRequest) => void,
		onResolved: (key: string) => void,
		reports?: unknown[],
	): Promise<{ harness: OpenHarness; closeEnv: () => Promise<void> }> {
		const storage = await openNodeJsonlStorage(this.store.durableDir(record.id), context);
		const registry = this.buildRegistry(record, onPending, onResolved);
		// Remote execution envs (daemon / ssh) are created lazily on first use and closed with the harness.
		let remoteEnv: ReturnType<typeof createProjectExecutionEnv>;
		const env = this.options.createExecutionEnv
			? () => this.options.createExecutionEnv!(record)
			: record.env?.kind === "daemon" || record.env?.kind === "ssh"
				? () => {
						remoteEnv ??= createProjectExecutionEnv(record);
						if (!remoteEnv) throw new Error(`No remote execution environment for project "${record.id}"`);
						return remoteEnv.env;
					}
				: (target: { readonly cwd?: string }) => new NodeExecutionEnv({ cwd: target.cwd ?? effectiveCwd(record) });
		const harness = await DurableHarness.open(
			storage,
			{
				models: this.options.models,
				registry,
				env,
				...(this.options.now ? { now: this.options.now } : {}),
				onReport: (report) => {
					reports?.push(report);
				},
			},
			context,
		);
		return {
			harness,
			closeEnv: async () => {
				await remoteEnv?.close().catch(() => {});
			},
		};
	}

	/**
	 * Run the project on the durable harness until it finishes, parks for human
	 * input, hits a budget cap, or the supervisor stops it.
	 */
	async run(id: string, options: ProjectRunOptions = {}): Promise<ProjectRunResult> {
		const record = this.store.get(id);
		if (!record) throw new Error(`Unknown project "${id}"`);
		const context = this.options.context ?? BACKGROUND_CONTEXT;
		const reports: unknown[] = [];
		let releaseParked: (() => void) | undefined;
		const parkedPromise = new Promise<"parked">((resolve) => {
			releaseParked = () => resolve("parked");
		});
		const addPending = (request: ProjectPendingRequest): void => {
			if (record.pending.some((pending) => pending.key === request.key)) return;
			record.pending = [...record.pending, request];
			this.save(record);
			this.emit({ type: "pending", record, request });
			options.onPending?.(request);
			releaseParked?.();
		};
		const removePending = (key: string): void => {
			const next = record.pending.filter((pending) => pending.key !== key);
			if (next.length !== record.pending.length) {
				record.pending = next;
				this.save(record);
				this.emit({ type: "resolved", record, key });
			}
		};

		const { harness, closeEnv } = await this.openHarness(record, context, addPending, removePending, reports);
		let root: Conversation | undefined;
		let rounds = 0;
		try {
			root = await harness.root(context, {
				agent: {
					model: { provider: record.provider, modelId: record.modelId },
					cwd: effectiveCwd(record),
					instructions: buildProjectInstructions(record),
					...(record.thinkingLevel ? { thinkingLevel: record.thinkingLevel } : {}),
				},
			});
			harness.resume();
			this.active = { id, harness, root, context };
			record.status = "running";
			record.waitingQuestion = undefined;
			this.save(record);

			const entries = await root.entries({}, 1, undefined, context);
			const started = entries.items.length > 0;
			const submit = async (content: string) => root!.submit({ type: "input", content }, context);
			type Submission = Awaited<ReturnType<typeof submit>>;
			type Settled = Awaited<ReturnType<Submission["wait"]>>;
			let stoppedForPark = false;
			const waitSettled = async (submission: Submission): Promise<Settled | undefined> => {
				const wait = submission.wait(context);
				if (!options.stopWhenParked) return await wait;
				const outcome = await Promise.race([
					wait.then((value) => ({ kind: "settled" as const, value })),
					parkedPromise.then(() => ({ kind: "parked" as const })),
				]);
				if (outcome.kind === "parked") {
					void wait.catch(() => {});
					stoppedForPark = true;
					return undefined;
				}
				return outcome.value;
			};
			// Re-announce human requests a previous process parked on (approvals/questions).
			if (options.announcePending !== false) {
				for (const pending of record.pending) options.onPending?.(pending);
			}
			let settled: Settled | undefined;
			try {
				if (!started) {
					settled = await waitSettled(await submit(options.prompt ?? buildInitialPrompt(record)));
				} else if (options.prompt !== undefined) {
					settled = await waitSettled(await submit(options.prompt));
				} else if (record.pending.length === 0) {
					settled = await waitSettled(await root.submit({ type: "continue" }, context));
				}
				// With pending requests (or a busy run) do not submit: the run is still live
				// or parked. Answers arrive through resolvePending and the run settles when idle.
			} catch (error) {
				if (!(error instanceof ConversationBusy)) throw error;
			}
			if (settled === undefined && !stoppedForPark) {
				if (options.stopWhenParked) {
					const outcome = await Promise.race([
						harness.waitForIdle(context).then(() => "idle" as const),
						parkedPromise.then(() => "parked" as const),
					]);
					if (outcome === "parked") stoppedForPark = true;
				} else {
					await harness.waitForIdle(context);
				}
			}

			const maxRounds = Math.max(1, options.maxRounds ?? record.budget.maxRounds ?? 1);
			let finished = false;
			for (;;) {
				rounds++;
				const usage = await readUsage(harness, context);
				record.usage = { rounds: record.usage.rounds + 1, ...usage };
				this.save(record);

				const budgetStop = budgetExceeded(record, this.now());
				if (budgetStop !== undefined) {
					record.status = "paused";
					record.summary = budgetStop;
					break;
				}

				const finishSummary = await finishedToolSummary(root, context);
				if (finishSummary !== undefined) {
					this.completePlan(record);
					record.status = "done";
					record.summary = finishSummary;
					finished = true;
					break;
				}

				const lastText = await lastAssistantText(root, context);
				if (stoppedForPark) {
					record.status = "waiting";
					record.summary = lastText || record.summary;
					break;
				}
				if (settled !== undefined && settled.status !== "done") {
					record.status = "paused";
					const reason = (settled as { reason?: string }).reason;
					record.summary = `run ended ${settled.status}${reason ? `: ${reason}` : ""}`;
					break;
				}
				const decision = await this.supervise(record, lastText, context);
				if (!decision) {
					record.status = "done";
					record.summary = lastText || record.summary;
					break;
				}
				if (decision.action === "continue") {
					if (rounds >= maxRounds) {
						record.status = "paused";
						record.summary = lastText
							? `round budget reached (${rounds}); last answer: ${lastText}`
							: `round budget reached (${rounds})`;
						break;
					}
					settled = await waitSettled(await submit(buildContinuationPrompt(record)));
					continue;
				}
				if (decision.action === "ask_user") {
					record.status = "waiting";
					record.waitingQuestion = decision.blocker
						? `The agent needs input (${decision.blocker.replace(/_/g, " ")}). ${lastText}`.trim()
						: lastText;
					record.summary = lastText;
					break;
				}
				record.status = "done";
				record.summary = lastText;
				break;
			}
			this.save(record);
			return {
				status: record.status,
				...(record.summary !== undefined ? { summary: record.summary } : {}),
				usage: record.usage,
				rounds,
				finished,
				pending: [...record.pending],
			};
		} catch (error) {
			record.status = "failed";
			record.summary = error instanceof Error ? error.message : String(error);
			this.save(record);
			return {
				status: "failed",
				summary: record.summary,
				usage: record.usage,
				rounds,
				finished: false,
				pending: [...record.pending],
				error,
			};
		} finally {
			this.active = undefined;
			await harness.close(context).catch(() => {});
			await closeEnv();
		}
	}

	private emit(event: ProjectServiceEvent): void {
		try {
			this.options.onEvent?.(event);
		} catch {
			// A listener failure must not fail the project run.
		}
	}

	/** Persist the record and tell listeners. */
	private save(record: ProjectRecord): void {
		this.store.save(record);
		this.emit({ type: "updated", record });
	}

	/** Check off (or reopen) a plan item on an existing project, by index or text snippet. */
	updatePlanItem(
		id: string,
		change: { readonly item: string; readonly done: boolean },
	): ProjectPlanItemUpdate | undefined {
		const record = this.store.get(id);
		if (!record) throw new Error(`Unknown project "${id}"`);
		return this.applyPlanItemUpdate(record, change);
	}

	/** Sync a plan checkbox change into the record and plan files. */
	private applyPlanItemUpdate(
		record: ProjectRecord,
		change: { readonly item: string; readonly done: boolean },
	): ProjectPlanItemUpdate | undefined {
		const updated = markPlanItem(record.plan, change.item, change.done);
		if (!updated) return undefined;
		record.plan = updated.plan;
		this.save(record);
		this.writePlanFile(record, updated.plan);
		return { index: updated.index, text: updated.text, done: updated.done };
	}

	/** Called when the project finishes: check off every remaining plan item. */
	private completePlan(record: ProjectRecord): void {
		const plan = record.plan;
		if (!plan) return;
		const open = parsePlanItems(plan).filter((item) => !item.done);
		if (open.length === 0) return;
		const next = rewritePlanItems(plan, new Map(open.map((item) => [item.index, true])));
		record.plan = next;
		this.save(record);
		this.writePlanFile(record, next);
	}

	/** Write an updated plan to the project's plan.md and to the source plan file, when it still exists. */
	private writePlanFile(record: ProjectRecord, plan: string): void {
		try {
			writeFileSync(this.store.planPath(record.id), plan, "utf8");
			if (record.planFile && existsSync(record.planFile)) writeFileSync(record.planFile, plan, "utf8");
		} catch {
			// A read-only plan file must not fail the run; the record's plan text still has the change.
		}
	}

	private async supervise(
		record: ProjectRecord,
		lastText: string,
		context: Context,
	): Promise<AutoContinueDecision | undefined> {
		const gate = this.options.decisions;
		if (!gate) return undefined;
		const model = await gate.resolve();
		if (!model) return undefined;
		const settings: ResolvedAutoContinueSettings = {
			mode: "smart",
			minContinueProbability: 0.7,
			minProgressProbability: 0.55,
			maxConsecutive: Math.max(1, record.budget.maxRounds ?? 1),
			...this.options.autoContinue,
		};
		const items = parsePlanItems(record.plan);
		const openItems = items.filter((item) => !item.done);
		const history = this.supervisorHistory.get(record.id) ?? [];
		const state: AutoContinueState = {
			checkpoint: "agent_end",
			goal: record.goal,
			lastAssistant: lastText.slice(0, 6000),
			recent: [],
			consecutive: 0,
			...(items.length > 0 ? { plan: { total: items.length, done: items.length - openItems.length } } : {}),
			...(openItems.length > 0
				? {
						openPlanItems: openItems.slice(0, 6).map((item) => item.text.slice(0, 120)),
						nextPlanItem: openItems[0]?.text,
					}
				: {}),
			...(history.length > 0 ? { history: history.slice(-3) } : {}),
		};
		const decision = await decideAutoContinue(gate.models, model, state, settings, context.abortSignal).catch(
			() => undefined,
		);
		if (decision) {
			recordAutoContinueDecision(history, decision);
			this.supervisorHistory.set(record.id, history);
			gate.record({
				use: "auto-continue",
				engine: "decision",
				...(decision.model ? { model: decision.model } : {}),
				action: decision.action,
				latencyMs: decision.latencyMs,
				reason: decision.reason,
				...(decision.diagnostic !== undefined ? { detail: decision.diagnostic } : {}),
			});
		}
		return decision;
	}

	/**
	 * Answer a parked human request (approval or question) for a project. Uses
	 * the live harness when this service is running the project, otherwise
	 * reopens the durable storage to deliver the signal.
	 */
	async resolvePending(id: string, key: string, answer: { allow?: boolean; text?: string }): Promise<boolean> {
		const record = this.store.get(id);
		if (!record) throw new Error(`Unknown project "${id}"`);
		const request = record.pending.find((pending) => pending.key === key);
		if (!request) return false;
		const context = this.options.context ?? BACKGROUND_CONTEXT;
		const active = this.active;
		let finalized: { status: ProjectStatus; summary?: string } | undefined;
		try {
			if (active && active.id === id) {
				await deliverSignal(active.harness, request, answer, context);
			} else {
				// No harness is open for this project (another process parked it or answered
				// after a restart): reopen the durable storage, deliver the signal and let the
				// resumed run settle, then record where it ended.
				const { harness, closeEnv } = await this.openHarness(
					record,
					context,
					() => {},
					() => {},
				);
				try {
					harness.resume();
					await deliverSignal(harness, request, answer, context);
					await harness.waitForIdle(context).catch(() => {});
					const root = await harness.root(context).catch(() => undefined);
					if (root) {
						const usage = await readUsage(harness, context);
						record.usage = { rounds: record.usage.rounds + 1, ...usage };
						const finishSummary = await finishedToolSummary(root, context);
						const lastText = await lastAssistantText(root, context);
						if (finishSummary !== undefined) {
							this.completePlan(record);
							finalized = { status: "done", summary: finishSummary };
						} else if (lastText.length > 0) finalized = { status: "done", summary: lastText };
					}
				} finally {
					await harness.close(context).catch(() => {});
					await closeEnv();
				}
			}
		} finally {
			record.pending = record.pending.filter((pending) => pending.key !== key);
			if (finalized && record.pending.length === 0 && record.status === "waiting") {
				record.status = finalized.status;
				record.waitingQuestion = undefined;
				if (finalized.summary !== undefined) record.summary = finalized.summary;
			}
			this.save(record);
			this.emit({ type: "resolved", record, key });
		}
		return true;
	}

	/** Kill switch: abort a live run and mark the project stopped. */
	async stop(id: string): Promise<boolean> {
		const record = this.store.get(id);
		if (!record) return false;
		const active = this.active;
		if (active && active.id === id) {
			await active.root.abort(active.context).catch(() => {});
		}
		record.status = "stopped";
		record.summary = record.summary ?? "stopped by user";
		this.save(record);
		return true;
	}
}

/** Directory the project's tools execute in: the worktree when isolated, else its cwd. */
export function effectiveCwd(record: ProjectRecord): string {
	return record.env?.kind === "worktree" && record.env.path ? record.env.path : record.cwd;
}

function buildProjectInstructions(record: ProjectRecord): string {
	const items = parsePlanItems(record.plan);
	const openItems = items.filter((item) => !item.done);
	const plan = summarizePlanText(record.plan, 6000);
	const isolated =
		record.env?.kind === "worktree" && record.env.path
			? ` Execution is isolated in a git worktree at ${record.env.path}${record.env.branch ? ` (branch ${record.env.branch})` : ""}.`
			: "";
	return [
		"You are executing a multi-step project as a durable agent. Work through the plan step by step, verify your changes, and keep going until it is complete.",
		`Project goal: ${record.goal}`,
		plan
			? `Approved plan${items.length > 0 ? ` (${items.length - openItems.length}/${items.length} items done)` : ""}:\n${plan}`
			: "No written plan was provided; derive a small plan, then execute it.",
		"Rules:",
		`- Stay inside the project directory.${isolated} Prefer small, verified steps; run tests or builds when you change code.`,
		"- When blocked on a decision, missing information, credentials, or approval, call ask_user and wait instead of guessing.",
		"- As you complete each plan item, call project_update_plan with its item index or a distinctive phrase from its text so the plan checkboxes stay in sync.",
		"- When the project is complete, call project_finish with a concise summary.",
	].join("\n");
}

function buildInitialPrompt(record: ProjectRecord): string {
	const open = parsePlanItems(record.plan).filter((item) => !item.done);
	if (open.length > 0) {
		const first = open
			.slice(0, 5)
			.map((item) => `- ${item.text}`)
			.join("\n");
		return `Start working on the project. Begin with these open plan items:\n${first}`;
	}
	return "Start working on the project goal.";
}

function buildContinuationPrompt(record: ProjectRecord): string {
	const open = parsePlanItems(record.plan).filter((item) => !item.done);
	const parts = ["Continue working on the project plan. Do not repeat completed work."];
	if (open[0]) parts.push(`Next open plan item: ${open[0].text}`);
	return parts.join(" ");
}

async function readUsage(
	harness: OpenHarness,
	context: Context,
): Promise<{ inputTokens: number; outputTokens: number; costUsd: number }> {
	let inputTokens = 0;
	let outputTokens = 0;
	let costUsd = 0;
	const state = await harness.usage(context).catch(() => undefined);
	if (state) {
		const buckets = [...Object.values(state.models ?? {}), ...Object.values(state.tools ?? {})] as Array<{
			input?: number;
			output?: number;
			cost?: { total?: number };
		}>;
		for (const usage of buckets) {
			inputTokens += Number(usage?.input ?? 0);
			outputTokens += Number(usage?.output ?? 0);
			costUsd += Number(usage?.cost?.total ?? 0);
		}
	}
	return { inputTokens, outputTokens, costUsd };
}

function budgetExceeded(record: ProjectRecord, now: number): string | undefined {
	const budget = record.budget;
	const tokens = record.usage.inputTokens + record.usage.outputTokens;
	if (budget.maxTokens !== undefined && tokens > budget.maxTokens) {
		return `token budget exceeded (${tokens} > ${budget.maxTokens})`;
	}
	if (budget.maxCostUsd !== undefined && record.usage.costUsd > budget.maxCostUsd) {
		return `cost budget exceeded ($${record.usage.costUsd.toFixed(4)} > $${budget.maxCostUsd})`;
	}
	if (budget.deadline !== undefined && now > budget.deadline) {
		return `deadline passed (${new Date(budget.deadline).toISOString()})`;
	}
	return undefined;
}

async function lastAssistantText(root: Conversation, context: Context): Promise<string> {
	const page = await root.entries({}, 50, undefined, context);
	for (const entry of page.items) {
		if (entry.kind !== "pi.assistant" || !entry.model) continue;
		const message = entry.model[0] as AssistantMessage | undefined;
		if (!message || message.role !== "assistant") continue;
		const text = message.content
			.flatMap((block) => (block.type === "text" ? [block.text] : []))
			.join("")
			.trim();
		if (text.length > 0) return text;
	}
	return "";
}

/** Summary of a `project_finish` tool result in the current turn, if any. */
async function finishedToolSummary(root: Conversation, context: Context): Promise<string | undefined> {
	const page = await root.entries({}, 50, undefined, context);
	for (const entry of page.items) {
		if (entry.kind === "pi.user") return undefined;
		if (entry.kind !== "pi.tool-result" || !entry.model) continue;
		const message = entry.model[0] as ToolResultMessage | undefined;
		if (!message || message.role !== "toolResult" || message.toolName !== "project_finish") continue;
		const text = message.content
			.flatMap((block) => (block.type === "text" ? [block.text] : []))
			.join("")
			.trim();
		return text.replace(/^Project marked complete:\s*/i, "") || text || "completed";
	}
	return undefined;
}

async function deliverSignal(
	harness: OpenHarness,
	request: ProjectPendingRequest,
	answer: { allow?: boolean; text?: string },
	context: Context,
): Promise<void> {
	const taskId = request.taskId as unknown as TaskId;
	if (request.kind === "approval") {
		await harness.signal(taskId, ProjectToolApproval, request.key, { allow: answer.allow === true }, context);
		return;
	}
	await harness.signal(taskId, ProjectQuestion, request.key, { text: answer.text ?? "" }, context);
}
