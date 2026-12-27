/**
 * Freefall-style planner loop adapted to A-Coder's computer tool.
 *
 * The current model is the planner: it sees one fresh screen capture at a time
 * and returns one structured action (or done) as JSON. A fast System One
 * decision model (the same `ctx.decisionModels` layer used by auto-mode and
 * permission checks) answers bounded typed questions:
 *   - risk before each action (score + irreversible + credential predicates),
 *   - page-loading / dialog-opening / agent-acting while settling,
 *   - step_done to verify the planner's claim or detect completion early.
 * Local deterministic rules form the safety floor and take over when no
 * decision model is configured or reachable.
 */

import type {
	Api,
	AssistantMessage,
	Context,
	DecisionAnswer,
	DecisionQuestion,
	DecisionsApi,
	DecisionsModel,
	DecisionsModels,
	ImageContent,
	Model,
	TextContent,
} from "@earendil-works/pi-ai";
import type { ExtensionToolContext } from "../../extensions/types.ts";
import {
	buildPlannerRequestText,
	decisionModelSupportsImages,
	interpretDecisionRisk,
	interpretWaitReason,
	localRiskAssessment,
	PLANNER_DEFAULT_MAX_STEPS,
	PLANNER_DONE_THRESHOLD,
	PLANNER_EARLY_DONE_THRESHOLD,
	PLANNER_MAX_STEPS,
	PLANNER_RISK_SCORE_CRITERIA,
	PLANNER_SYSTEM_PROMPT,
	type PlannerAction,
	type PlannerHistoryEntry,
	type PlannerRiskAssessment,
	type PlannerRunMode,
	type PlannerStep,
	parsePlannerElements,
	parsePlannerStep,
	plannerActionForHistory,
	plannerActionSummary,
	plannerRiskQuestions,
	plannerStepDoneQuestion,
	plannerWaitQuestions,
} from "./planner.ts";

export interface ComputerTaskParams {
	readonly task?: string;
	readonly max_steps?: number;
	readonly run_mode?: PlannerRunMode;
	readonly app?: string;
	readonly pid?: number;
	readonly window_id?: number;
}

export interface ComputerTaskImage {
	readonly data: string;
	readonly mimeType: string;
}

export interface ComputerTaskTarget {
	readonly app: string;
	readonly pid: number;
	readonly window_id: number | null;
}

export interface ComputerTaskCapture {
	readonly text: string;
	readonly image?: ComputerTaskImage;
	readonly target: ComputerTaskTarget | null;
	readonly digest: string;
}

export interface ComputerTaskActionOutcome {
	readonly ok: boolean;
	readonly text: string;
	readonly details: Record<string, unknown>;
}

export interface ComputerTaskDeps {
	capture(input: {
		readonly app?: string;
		readonly pid?: number;
		readonly window_id?: number;
	}): Promise<ComputerTaskCapture>;
	act(action: PlannerAction): Promise<ComputerTaskActionOutcome>;
	wait(seconds: number, signal?: AbortSignal): Promise<void>;
	confirm(title: string, message: string): Promise<"approved" | "declined" | "unavailable">;
}

export type ComputerTaskStatus =
	| "done"
	| "planned"
	| "max_steps"
	| "needs_confirmation"
	| "cancelled"
	| "stuck"
	| "error"
	| "aborted";

export interface ComputerTaskResult {
	readonly ok: boolean;
	readonly action: "task";
	readonly status: ComputerTaskStatus;
	readonly task: string;
	readonly runMode: PlannerRunMode;
	readonly summary: string;
	readonly steps: number;
	readonly history: readonly PlannerHistoryEntry[];
	readonly finalImage?: ComputerTaskImage;
	readonly finalCaptureText?: string;
	readonly plan?: PlannerStep;
	readonly pendingAction?: PlannerAction;
	readonly verification?: {
		readonly probability?: number;
		readonly source: "decision" | "planner";
		readonly model?: string;
	};
	readonly decisionModel?: string;
	readonly error?: string;
}

const DECISION_TIMEOUT_MS = 8_000;
const PLANNER_MAX_TOKENS = 1200;
const SETTLE_AFTER_ACTION_MS = 350;
const WAIT_RECHECK_MS = 650;
const MAX_WAIT_RECHECKS = 2;
const MAX_REPEATED_NO_CHANGE = 3;

function timeoutSignal(
	parent: AbortSignal | undefined,
	ms: number,
): { readonly signal: AbortSignal; readonly dispose: () => void } {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(new Error(`timed out after ${ms}ms`)), ms);
	const onAbort = () => controller.abort(parent?.reason);
	if (parent?.aborted) controller.abort(parent.reason);
	else parent?.addEventListener("abort", onAbort, { once: true });
	return {
		signal: controller.signal,
		dispose: () => {
			clearTimeout(timer);
			parent?.removeEventListener("abort", onAbort);
		},
	};
}

/** System One decision-model runner: candidate discovery, chunking, timeout and preferred-model cache. */
class PlannerDecisions {
	private readonly decisions: DecisionsModels | undefined;
	private readonly entries: Array<{ readonly model: DecisionsModel<DecisionsApi>; readonly vision: boolean }> = [];
	private preferred: DecisionsModel<DecisionsApi> | undefined;

	constructor(decisions: DecisionsModels | undefined) {
		this.decisions = decisions;
	}

	async init(): Promise<void> {
		if (!this.decisions) return;
		await this.decisions.refresh().catch(() => undefined);
		const seen = new Set<string>();
		for (const model of this.decisions.getModels()) {
			const key = `${model.provider}/${model.id}`;
			if (seen.has(key)) continue;
			seen.add(key);
			try {
				const auth = await this.decisions.getAuth(model);
				if (!auth) continue;
			} catch {
				continue;
			}
			this.entries.push({ model, vision: decisionModelSupportsImages(model) });
		}
	}

	hasAny(): boolean {
		return this.entries.length > 0;
	}

	hasVision(): boolean {
		return this.entries.some((entry) => entry.vision);
	}

	private ordered(): Array<{ readonly model: DecisionsModel<DecisionsApi>; readonly vision: boolean }> {
		return [...this.entries].sort((a, b) => {
			if (a.model === this.preferred && b.model !== this.preferred) return -1;
			if (b.model === this.preferred && a.model !== this.preferred) return 1;
			return Number(b.vision) - Number(a.vision);
		});
	}

	async ask(
		state: string,
		questions: Readonly<Record<string, DecisionQuestion>>,
		image?: ComputerTaskImage,
		options?: {
			readonly requireImage?: boolean;
			readonly allowTextFallback?: boolean;
			readonly signal?: AbortSignal;
		},
	): Promise<{ readonly answers: Readonly<Record<string, DecisionAnswer>>; readonly model: string } | undefined> {
		if (!this.decisions || this.entries.length === 0) return undefined;
		const ordered = this.ordered();
		const attempts: Array<{
			readonly entry: { readonly model: DecisionsModel<DecisionsApi>; readonly vision: boolean };
			readonly withImage: boolean;
		}> = [];
		if (image !== undefined) {
			for (const entry of ordered) {
				if (entry.vision) attempts.push({ entry, withImage: true });
			}
			if (options?.allowTextFallback === true) {
				for (const entry of ordered) attempts.push({ entry, withImage: false });
			}
		} else {
			for (const entry of ordered) {
				if (options?.requireImage !== true) attempts.push({ entry, withImage: false });
			}
		}
		const entries = Object.entries(questions);
		for (const attempt of attempts) {
			if (options?.requireImage === true && !attempt.entry.vision) continue;
			const maxQuestions =
				attempt.entry.model.maxQuestions !== undefined && attempt.entry.model.maxQuestions > 0
					? attempt.entry.model.maxQuestions
					: entries.length;
			const chunks: Array<Array<[string, (typeof entries)[number][1]]>> = [];
			for (let index = 0; index < entries.length; index += maxQuestions) {
				chunks.push(entries.slice(index, index + maxQuestions));
			}
			const merged: Record<string, DecisionAnswer> = {};
			let ok = true;
			let servedModel = `${attempt.entry.model.provider}/${attempt.entry.model.id}`;
			for (const chunk of chunks) {
				const chunkQuestions = Object.fromEntries(chunk);
				const timeout = timeoutSignal(options?.signal, DECISION_TIMEOUT_MS);
				try {
					const result = await this.decisions.postDecisions(
						attempt.entry.model,
						{
							state,
							questions: chunkQuestions,
							...(attempt.withImage && image !== undefined ? { images: [image.data] } : {}),
						},
						{ signal: timeout.signal },
					);
					if (result.stopReason !== "stop") {
						ok = false;
						break;
					}
					for (const [name, answer] of Object.entries(result.answers)) merged[name] = answer;
					servedModel = result.servedModel ?? result.model ?? servedModel;
				} catch {
					ok = false;
					break;
				} finally {
					timeout.dispose();
				}
			}
			if (ok && Object.keys(merged).length === entries.length) {
				this.preferred = attempt.entry.model;
				return { answers: merged, model: servedModel };
			}
		}
		return undefined;
	}
}

async function plannerRetryDelay(attempt: number, signal?: AbortSignal): Promise<void> {
	const ms = 400 * (attempt + 1);
	await new Promise<void>((resolve) => {
		if (signal?.aborted) {
			resolve();
			return;
		}
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		const onAbort = () => {
			clearTimeout(timer);
			resolve();
		};
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

async function callPlannerModel(
	ctx: ExtensionToolContext,
	baseRequest: string,
	screen: ComputerTaskCapture,
	signal?: AbortSignal,
): Promise<
	| { readonly ok: true; readonly step: PlannerStep }
	| { readonly ok: false; readonly error: string; readonly aborted?: boolean }
> {
	const model = ctx.model;
	if (model === undefined) return { ok: false, error: "planner task needs an active chat model" };
	const acceptsImages = model.input.includes("image");
	let request = baseRequest;
	let lastError = "";
	const maxAttempts = 4;
	for (let attempt = 0; attempt < maxAttempts; attempt++) {
		const content: Array<TextContent | ImageContent> = [{ type: "text", text: request }];
		if (acceptsImages && screen.image !== undefined) {
			content.push({ type: "image", data: screen.image.data, mimeType: screen.image.mimeType });
		}
		const context: Context = {
			systemPrompt: PLANNER_SYSTEM_PROMPT,
			messages: [{ role: "user", content, timestamp: Date.now() }],
		};
		let message: AssistantMessage;
		try {
			const stream = await ctx.modelRegistry.streamSimple(model as Model<Api>, context, {
				...(signal ? { signal } : {}),
				maxTokens: PLANNER_MAX_TOKENS,
			});
			message = await stream.result();
		} catch (error) {
			if (signal?.aborted) return { ok: false, error: "planner task aborted", aborted: true };
			lastError = error instanceof Error ? error.message : String(error);
			if (attempt + 1 < maxAttempts) await plannerRetryDelay(attempt, signal);
			continue;
		}
		if (message.stopReason === "aborted" || signal?.aborted) {
			return { ok: false, error: "planner task aborted", aborted: true };
		}
		if (message.stopReason === "error") {
			lastError = message.errorMessage ?? "planner model request failed";
			if (attempt + 1 < maxAttempts) await plannerRetryDelay(attempt, signal);
			continue;
		}
		const text = message.content
			.filter((block): block is TextContent => block.type === "text")
			.map((block) => block.text)
			.join("\n");
		const parsed = parsePlannerStep(text);
		if (parsed.ok) return { ok: true, step: parsed.step };
		lastError = parsed.error;
		request = `${baseRequest}\n\nYour previous reply was invalid: ${parsed.error}. Return exactly one valid JSON object with thought, done, action, expect and summary.`;
	}
	return { ok: false, error: lastError || "planner model did not return a valid step" };
}

function targetCaptureInput(target: ComputerTaskTarget | null): {
	readonly app?: string;
	readonly pid?: number;
	readonly window_id?: number;
} {
	if (target === null) return {};
	return {
		...(target.app ? { app: target.app } : {}),
		pid: target.pid,
		...(target.window_id !== null ? { window_id: target.window_id } : {}),
	};
}

function resultImage(screen: ComputerTaskCapture): {
	readonly finalImage?: ComputerTaskImage;
	readonly finalCaptureText: string;
} {
	return {
		finalCaptureText: screen.text,
		...(screen.image ? { finalImage: screen.image } : {}),
	};
}

function riskState(input: {
	readonly task: string;
	readonly step: number;
	readonly stepData: PlannerStep;
	readonly action: PlannerAction;
	readonly screen: ComputerTaskCapture;
	readonly elements: ReturnType<typeof parsePlannerElements>;
	readonly lastTypedText?: string;
	readonly lastTypedLabel?: string;
}): string {
	const elementIndex = typeof input.action.element === "number" ? input.action.element : null;
	const element = elementIndex === null ? undefined : input.elements.get(elementIndex);
	return JSON.stringify({
		task: input.task,
		step: input.step,
		thought: input.stepData.thought,
		proposedAction: input.action,
		expectedEffect: input.stepData.expect ?? "",
		target: input.screen.target,
		targetElement: element ?? null,
		lastTypedText: input.lastTypedText ?? null,
		lastTypedLabel: input.lastTypedLabel ?? null,
		screenSummary: input.screen.text.slice(0, 6000),
	});
}

async function verifyStepDone(
	decisions: PlannerDecisions,
	modelName: { value: string | undefined },
	state: string,
	screen: ComputerTaskCapture,
	signal?: AbortSignal,
): Promise<number | undefined> {
	if (!decisions.hasVision() || screen.image === undefined) return undefined;
	const asked = await decisions.ask(state, { step_done: plannerStepDoneQuestion() }, screen.image, {
		requireImage: true,
		...(signal ? { signal } : {}),
	});
	if (asked === undefined) return undefined;
	modelName.value = asked.model;
	const answer = asked.answers.step_done;
	if (!answer || answer.type !== "noul" || !Number.isFinite(answer.noul)) return undefined;
	return Math.min(1, Math.max(0, answer.noul));
}

export async function runComputerTask(
	deps: ComputerTaskDeps,
	params: ComputerTaskParams,
	ctx: ExtensionToolContext,
	signal: AbortSignal | undefined,
): Promise<ComputerTaskResult> {
	const task = typeof params.task === "string" ? params.task.trim() : "";
	if (task === "") {
		return {
			ok: false,
			action: "task",
			status: "error",
			task: "",
			runMode: params.run_mode ?? "act",
			summary: "computer task requires a non-empty task description",
			steps: 0,
			history: [],
			error: "computer task requires `task`",
		};
	}
	const runMode: PlannerRunMode = params.run_mode ?? "act";
	const maxSteps = Math.max(1, Math.min(PLANNER_MAX_STEPS, Math.trunc(params.max_steps ?? PLANNER_DEFAULT_MAX_STEPS)));
	const plannerModel = ctx.model;
	if (plannerModel === undefined) {
		return {
			ok: false,
			action: "task",
			status: "error",
			task,
			runMode,
			summary: "computer task needs an active chat model",
			steps: 0,
			history: [],
			error: "planner model unavailable",
		};
	}
	const plannerVision = plannerModel.input.includes("image");

	const decisions = new PlannerDecisions(ctx.decisionModels);
	await decisions.init().catch(() => undefined);
	const decisionModelName: { value: string | undefined } = { value: undefined };
	const decisionVision = decisions.hasVision() && plannerVision;

	let target: ComputerTaskTarget | null = null;
	let screen: ComputerTaskCapture;
	try {
		screen = await deps.capture({
			...(params.app ? { app: params.app } : {}),
			...(params.pid !== undefined ? { pid: params.pid } : {}),
			...(params.window_id !== undefined ? { window_id: params.window_id } : {}),
		});
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return {
			ok: false,
			action: "task",
			status: "error",
			task,
			runMode,
			summary: `could not capture the screen: ${message}`,
			steps: 0,
			history: [],
			error: message,
		};
	}
	if (screen.target !== null) target = screen.target;

	// Dry-run / guide: one planning turn on the current screen; no input is posted.
	if (runMode !== "act") {
		const request = buildPlannerRequestText({
			task,
			mode: runMode,
			step: 1,
			maxSteps: 1,
			...(target !== null ? { target: { app: target.app, pid: target.pid, windowId: target.window_id } } : {}),
			screenText: screen.text,
			history: [],
		});
		const planned = await callPlannerModel(ctx, request, screen, signal);
		if (!planned.ok) {
			return {
				ok: false,
				action: "task",
				status: planned.aborted ? "aborted" : "error",
				task,
				runMode,
				summary: planned.error,
				steps: 0,
				history: [],
				...resultImage(screen),
				error: planned.error,
			};
		}
		const summary =
			runMode === "guide"
				? (planned.step.summary ?? planned.step.thought ?? "Guide mode: no action executed.")
				: planned.step.done
					? (planned.step.summary ?? "Planner marked the task done.")
					: `${planned.step.thought || "Planned next action"} ${plannerActionSummary(planned.step.action)}`.trim();
		return {
			ok: true,
			action: "task",
			status: "planned",
			task,
			runMode,
			summary,
			steps: 0,
			history: [],
			plan: planned.step,
			...resultImage(screen),
			...(decisionModelName.value ? { decisionModel: decisionModelName.value } : {}),
		};
	}

	const history: PlannerHistoryEntry[] = [];
	let feedback: string | undefined;
	let lastTypedText: string | undefined;
	let lastTypedLabel: string | undefined;
	let lastAction: PlannerAction | undefined;
	let lastActionKey = "";
	let repeatNoChange = 0;
	let lastScreenDigest = screen.digest;

	for (let step = 1; step <= maxSteps; step++) {
		if (signal?.aborted) {
			return {
				ok: false,
				action: "task",
				status: "aborted",
				task,
				runMode,
				summary: "computer task aborted",
				steps: step - 1,
				history,
				...resultImage(screen),
				...(decisionModelName.value ? { decisionModel: decisionModelName.value } : {}),
			};
		}
		const elements = parsePlannerElements(screen.text);
		const request = buildPlannerRequestText({
			task,
			mode: "act",
			step,
			maxSteps,
			...(target !== null ? { target: { app: target.app, pid: target.pid, windowId: target.window_id } } : {}),
			screenText: screen.text,
			history,
			...(feedback ? { feedback } : {}),
		});

		const plannerAbort = new AbortController();
		const onParentAbort = () => plannerAbort.abort();
		if (signal?.aborted) plannerAbort.abort(signal.reason);
		else signal?.addEventListener("abort", onParentAbort, { once: true });
		const plannerPromise = callPlannerModel(ctx, request, screen, plannerAbort.signal);

		// Overlap an early completion check with the planner call on the same
		// frame (Freefall's early-done race): a finished task skips the turn.
		let earlyDoneP: number | undefined;
		if (step > 1 && decisionVision && history.some((entry) => entry.ok === true)) {
			earlyDoneP = await verifyStepDone(
				decisions,
				decisionModelName,
				`Task: ${task}\nExpected effect: everything the task asks for is complete.`,
				screen,
				signal,
			);
			if (earlyDoneP !== undefined && earlyDoneP >= PLANNER_EARLY_DONE_THRESHOLD) {
				plannerAbort.abort();
				await plannerPromise.catch(() => undefined);
				signal?.removeEventListener("abort", onParentAbort);
				return {
					ok: true,
					action: "task",
					status: "done",
					task,
					runMode,
					summary: `Task verified complete early by the decision model (p=${earlyDoneP.toFixed(2)}) without another planner call.`,
					steps: step - 1,
					history,
					...resultImage(screen),
					verification: {
						probability: earlyDoneP,
						source: "decision",
						...(decisionModelName.value ? { model: decisionModelName.value } : {}),
					},
					...(decisionModelName.value ? { decisionModel: decisionModelName.value } : {}),
				};
			}
		}

		const planned = await plannerPromise;
		signal?.removeEventListener("abort", onParentAbort);
		if (!planned.ok) {
			return {
				ok: false,
				action: "task",
				status: planned.aborted ? "aborted" : "error",
				task,
				runMode,
				summary: planned.error,
				steps: step - 1,
				history,
				...resultImage(screen),
				...(decisionModelName.value ? { decisionModel: decisionModelName.value } : {}),
				error: planned.error,
			};
		}
		const stepData = planned.step;

		if (stepData.done) {
			const summary = stepData.summary ?? stepData.thought ?? "Task complete.";
			if (decisionVision) {
				const p = await verifyStepDone(
					decisions,
					decisionModelName,
					`Task: ${task}\nExpected effect: ${summary}`,
					screen,
					signal,
				);
				if (p !== undefined && p < PLANNER_DONE_THRESHOLD) {
					feedback = `You marked the task done, but the decision model did not confirm the screen shows it (p=${p.toFixed(2)}). Inspect the screen and continue, or explain what is blocking progress.`;
					history.push({
						step,
						thought: stepData.thought,
						action: "done",
						ok: false,
						result: summary,
						verification: `done rejected by decision model p=${p.toFixed(2)}`,
					});
					continue;
				}
				if (p !== undefined) {
					return {
						ok: true,
						action: "task",
						status: "done",
						task,
						runMode,
						summary,
						steps: step,
						history: [
							...history,
							{
								step,
								thought: stepData.thought,
								action: "done",
								ok: true,
								result: summary,
								verification: `verified p=${p.toFixed(2)}`,
							},
						],
						...resultImage(screen),
						verification: {
							probability: p,
							source: "decision",
							...(decisionModelName.value ? { model: decisionModelName.value } : {}),
						},
						...(decisionModelName.value ? { decisionModel: decisionModelName.value } : {}),
					};
				}
				// Decision model unavailable: keep the planner's claim but report it as unverified.
				return {
					ok: true,
					action: "task",
					status: "done",
					task,
					runMode,
					summary: `${summary} (not independently verified: the decision model returned no verdict)`,
					steps: step,
					history: [
						...history,
						{
							step,
							thought: stepData.thought,
							action: "done",
							ok: true,
							result: summary,
							verification: "unverified (decision model unavailable)",
						},
					],
					...resultImage(screen),
					verification: { source: "planner" },
					...(decisionModelName.value ? { decisionModel: decisionModelName.value } : {}),
				};
			}
			return {
				ok: true,
				action: "task",
				status: "done",
				task,
				runMode,
				summary,
				steps: step,
				history: [...history, { step, thought: stepData.thought, action: "done", ok: true, result: summary }],
				...resultImage(screen),
				verification: { source: "planner" },
				...(decisionModelName.value ? { decisionModel: decisionModelName.value } : {}),
			};
		}

		const action = stepData.action;
		if (action === null) {
			feedback =
				"The planner returned neither an action nor done=true. Choose one concrete action or finish with done=true.";
			history.push({ step, thought: stepData.thought, ok: false, result: "no action" });
			continue;
		}

		// Safety gate: local floor + fast decision model, then confirmation if needed.
		const localRisk = localRiskAssessment(action, {
			task,
			elements,
			...(lastTypedText !== undefined ? { lastTypedText } : {}),
			...(lastTypedLabel !== undefined ? { lastTypedLabel } : {}),
			...(lastAction ? { lastAction } : {}),
		});
		let risk: PlannerRiskAssessment = localRisk;
		if (decisions.hasAny()) {
			const asked = await decisions.ask(
				riskState({ task, step, stepData, action, screen, elements, lastTypedText, lastTypedLabel }),
				plannerRiskQuestions(),
				screen.image !== undefined ? screen.image : undefined,
				{
					allowTextFallback: true,
					...(signal ? { signal } : {}),
				},
			);
			if (asked !== undefined) {
				decisionModelName.value = asked.model;
				risk = interpretDecisionRisk(asked.answers, localRisk);
			}
		}
		if (risk.action === "confirm") {
			const reasonText = risk.reasons.join("; ");
			const confirmation = await deps.confirm(
				"Confirm desktop action",
				`Task: ${task}\nStep ${step}: ${plannerActionSummary(action)}\nReason: ${reasonText}\n\nProceed with this action?`,
			);
			if (confirmation === "unavailable") {
				return {
					ok: false,
					action: "task",
					status: "needs_confirmation",
					task,
					runMode,
					summary: `Paused before step ${step}: ${plannerActionSummary(action)} requires confirmation (${reasonText}).`,
					steps: step - 1,
					history,
					pendingAction: action,
					...resultImage(screen),
					...(decisionModelName.value ? { decisionModel: decisionModelName.value } : {}),
					error: "confirmation UI unavailable; fail closed",
				};
			}
			if (confirmation === "declined") {
				return {
					ok: false,
					action: "task",
					status: "cancelled",
					task,
					runMode,
					summary: `Cancelled before step ${step}: user declined ${plannerActionSummary(action)} (${reasonText}).`,
					steps: step - 1,
					history,
					pendingAction: action,
					...resultImage(screen),
					...(decisionModelName.value ? { decisionModel: decisionModelName.value } : {}),
				};
			}
		}

		const actionKey = JSON.stringify(action);
		let outcome: ComputerTaskActionOutcome;
		if (action.action === "wait") {
			const seconds = Math.max(0, Math.min(30, typeof action.seconds === "number" ? action.seconds : 1));
			try {
				await deps.wait(seconds, signal);
				outcome = { ok: true, text: `waited ${seconds}s`, details: { ok: true, action: "wait", seconds } };
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				outcome = { ok: false, text: message, details: { ok: false, action: "wait", error: message } };
			}
		} else {
			outcome = await deps.act(action);
		}

		// Track typed text for the local Return/send risk floor.
		if (action.action === "type" && typeof action.text === "string") {
			lastTypedText = action.text;
			const elementIndex = typeof action.element === "number" ? action.element : null;
			lastTypedLabel = elementIndex === null ? undefined : elements.get(elementIndex)?.label;
		} else if (
			action.action === "click" ||
			action.action === "double_click" ||
			action.action === "right_click" ||
			action.action === "focus_app"
		) {
			lastTypedText = undefined;
			lastTypedLabel = undefined;
		}
		lastAction = action;

		if (outcome.ok && (action.action === "focus_app" || action.action === "launch_app")) {
			const details = outcome.details;
			const pid = typeof details.pid === "number" ? details.pid : undefined;
			const windowId = typeof details.windowId === "number" ? details.windowId : null;
			if (pid !== undefined) {
				target = {
					app: typeof details.app === "string" ? details.app : typeof action.app === "string" ? action.app : "",
					pid,
					window_id: windowId,
				};
			}
		}

		// Settle: give the UI a moment, then capture a fresh frame for verification and the next turn.
		try {
			await deps.wait(action.action === "wait" ? 0.15 : SETTLE_AFTER_ACTION_MS / 1000, signal);
			let nextScreen = await deps.capture(targetCaptureInput(target));
			let waitReason: string | undefined;
			if (decisions.hasVision() && nextScreen.image !== undefined) {
				for (let recheck = 0; recheck <= MAX_WAIT_RECHECKS; recheck++) {
					const asked = await decisions.ask(
						JSON.stringify({
							task,
							lastAction: action,
							expectedEffect: stepData.expect ?? "",
							target: nextScreen.target,
							screenSummary: nextScreen.text.slice(0, 6000),
						}),
						plannerWaitQuestions(),
						nextScreen.image,
						{ requireImage: true, ...(signal ? { signal } : {}) },
					);
					if (asked === undefined) break;
					decisionModelName.value = asked.model;
					waitReason = interpretWaitReason(asked.answers);
					if (waitReason === undefined || recheck === MAX_WAIT_RECHECKS) break;
					await deps.wait(WAIT_RECHECK_MS / 1000, signal);
					nextScreen = await deps.capture(targetCaptureInput(target));
				}
			}

			const screenChanged = nextScreen.digest !== lastScreenDigest && nextScreen.digest !== screen.digest;
			let verificationText: string | undefined;
			let stepFeedback: string | undefined;
			if (stepData.expect !== undefined && outcome.ok) {
				if (decisions.hasVision() && nextScreen.image !== undefined) {
					const p = await verifyStepDone(
						decisions,
						decisionModelName,
						`Task: ${task}\nStep ${step}: ${stepData.expect}\nExpected effect: ${stepData.expect}`,
						nextScreen,
						signal,
					);
					if (p !== undefined) {
						verificationText = `expected effect ${p >= PLANNER_DONE_THRESHOLD ? "confirmed" : "not confirmed"} (p=${p.toFixed(2)})`;
						if (p < PLANNER_DONE_THRESHOLD) {
							stepFeedback = `The expected effect ${JSON.stringify(stepData.expect)} was not confirmed on the new screenshot (p=${p.toFixed(2)}). Re-check the screen and adjust the plan; do not repeat a failed action blindly.`;
						}
					}
				} else if (!screenChanged) {
					verificationText = "screen unchanged";
					stepFeedback =
						"The screen looks unchanged after that action. Verify the target and try a different approach instead of repeating it.";
				}
			}
			if (!outcome.ok) {
				const errorText =
					typeof outcome.details.error === "string" ? outcome.details.error : outcome.text || "action failed";
				stepFeedback = `The action failed: ${errorText}. Inspect the screen and choose a different way to make progress.`;
				verificationText = "action failed";
			} else if (waitReason !== undefined) {
				verificationText = `${verificationText ? `${verificationText}; ` : ""}still waiting (${waitReason})`;
			}
			const resultSummary =
				typeof outcome.details.message === "string"
					? outcome.details.message
					: outcome.text || JSON.stringify(outcome.details).slice(0, 500);
			history.push({
				step,
				thought: stepData.thought,
				action: plannerActionForHistory(action),
				...(stepData.expect !== undefined ? { expectation: stepData.expect } : {}),
				ok: outcome.ok,
				result: resultSummary.slice(0, 600),
				...(verificationText !== undefined ? { verification: verificationText } : {}),
				...(outcome.ok ? { screenChanged } : {}),
			});

			if (outcome.ok && actionKey === lastActionKey && !screenChanged) {
				repeatNoChange += 1;
				if (repeatNoChange >= MAX_REPEATED_NO_CHANGE) {
					return {
						ok: false,
						action: "task",
						status: "stuck",
						task,
						runMode,
						summary: `Stopped after repeating the same action ${repeatNoChange} times with no screen change.`,
						steps: step,
						history,
						...resultImage(nextScreen),
						...(decisionModelName.value ? { decisionModel: decisionModelName.value } : {}),
						error: "repeated action with no screen change",
					};
				}
				stepFeedback ??= `That action was repeated and the screen still looks unchanged. Try something different or explain what is blocking.`;
			} else {
				repeatNoChange = 1;
			}
			lastActionKey = actionKey;
			feedback =
				stepFeedback ??
				(waitReason !== undefined
					? `The screen was still settling (${waitReason}); verify the result before continuing.`
					: undefined);
			lastScreenDigest = nextScreen.digest;
			screen = nextScreen;
		} catch (error) {
			if (signal?.aborted) {
				return {
					ok: false,
					action: "task",
					status: "aborted",
					task,
					runMode,
					summary: "computer task aborted",
					steps: step,
					history,
					...resultImage(screen),
					...(decisionModelName.value ? { decisionModel: decisionModelName.value } : {}),
				};
			}
			const message = error instanceof Error ? error.message : String(error);
			return {
				ok: false,
				action: "task",
				status: "error",
				task,
				runMode,
				summary: `Could not capture the screen after step ${step}: ${message}`,
				steps: step,
				history,
				...resultImage(screen),
				...(decisionModelName.value ? { decisionModel: decisionModelName.value } : {}),
				error: message,
			};
		}
	}

	return {
		ok: false,
		action: "task",
		status: "max_steps",
		task,
		runMode,
		summary: `Reached the ${maxSteps}-step limit before the task was verified complete.`,
		steps: maxSteps,
		history,
		...resultImage(screen),
		...(decisionModelName.value ? { decisionModel: decisionModelName.value } : {}),
		error: "max steps reached",
	};
}

export { PLANNER_RISK_SCORE_CRITERIA };
