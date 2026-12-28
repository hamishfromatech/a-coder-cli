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
import { buildControlIndex } from "./control-index.ts";
import { ActionGuard, type GuardElement, type GuardObservation, type GuardTarget } from "./guard.ts";
import { routeLocalTask } from "./local-task.ts";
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
	type PlannerElementInfo,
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
import { buildRecipeDraft, type RecipeDraftStep } from "./recipe-draft.ts";

export interface ComputerTaskParams {
	readonly task?: string;
	readonly max_steps?: number;
	readonly run_mode?: PlannerRunMode;
	readonly app?: string;
	readonly pid?: number;
	readonly window_id?: number;
	/**
	 * After a successful run, capture the actions into a sanitized recipe draft and ask
	 * to save it. Never auto-saves: the draft is shown for review and written only on
	 * explicit approval. Opt-in because learned recipes cut against the hand-authored
	 * recipe philosophy.
	 */
	readonly learn_recipe?: boolean;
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
	/** Driver capture binding (capture_id) for coordinate actions, when published. */
	readonly captureId?: string;
	/** Driver accessibility-tree revision, when published. */
	readonly treeRevision?: number;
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
	confirm(title: string, message: string, signal?: AbortSignal): Promise<"approved" | "declined" | "unavailable">;
	/**
	 * Sample user-activity signals (pointer position, front window) for takeover
	 * detection. Optional: when the driver exposes no such signals the probe is
	 * absent and the loop degrades to the abort signal + target admission checks.
	 */
	sampleTakeoverSignals?(): Promise<TakeoverSignals | undefined>;
	/**
	 * Write an approved recipe draft to the recipe store; returns the saved path, or
	 * undefined when the recipe could not be saved. Only called after the user approves
	 * the draft, and only when `learn_recipe` is set. Optional: when absent the loop
	 * reports the draft for manual saving instead.
	 */
	saveRecipe?(name: string, code: string): Promise<string | undefined>;
}

export type ComputerTaskStatus =
	| "done"
	| "planned"
	| "max_steps"
	| "needs_confirmation"
	| "cancelled"
	| "stuck"
	| "error"
	| "aborted"
	| "takeover";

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
	/** Sanitized recipe draft captured from a successful `learn_recipe` run, for review. */
	readonly recipeDraft?: string;
	/** Suggested kebab-case recipe name for the draft. */
	readonly recipeName?: string;
	/** Outcome of the save prompt: saved, declined, unavailable, save_failed, or no_draft. */
	readonly recipeSaveStatus?: "saved" | "declined" | "unavailable" | "save_failed" | "no_draft";
	/** Path the approved draft was saved to, when it was written. */
	readonly recipePath?: string;
}

const DECISION_TIMEOUT_MS = 8_000;
const PLANNER_MAX_TOKENS = 1200;
const SETTLE_INITIAL_MS = 200;
const SETTLE_POLL_MS = 150;
const MAX_SETTLE_POLLS = 6;
const SETTLE_DEADLINE_MS = 2_500;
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

/** Map a planner target onto the guard's window-identity shape. */
function toGuardTarget(target: ComputerTaskTarget | null): GuardTarget | null {
	if (target === null) return null;
	return { app: target.app, pid: target.pid, windowId: target.window_id };
}

/**
 * Build the guard element index from the capture's accessibility text. Tokens
 * are not parsed here (the driver's element_token check is the token gate); the
 * guard uses this map to refuse element indices the capture never listed.
 */
function buildGuardElements(screenText: string): Map<number, GuardElement> {
	const elements = new Map<number, GuardElement>();
	for (const [index, info] of parsePlannerElements(screenText)) {
		elements.set(index, { index, role: info.role, label: info.label, token: null });
	}
	return elements;
}

/** Whether two window identities differ enough to mean the target moved. */
function targetsDrifted(a: GuardTarget, b: GuardTarget): boolean {
	if (a.pid !== b.pid) return true;
	if (a.windowId !== null && b.windowId !== null && a.windowId !== b.windowId) return true;
	return false;
}

/** Human-readable window identity for approval prompts and drift messages. */
function describeTarget(target: GuardTarget | null): string {
	if (target === null) return "the current window";
	const window = target.windowId !== null ? `, window ${target.windowId}` : "";
	return `${target.app || "window"} (pid ${target.pid}${window})`;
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

/**
 * Poll the screen after an action until it stabilises or a bounded deadline
 * expires. Each poll asks the decision model's wait questions (loading /
 * opening / other-acting); while any says the UI is still moving, the loop
 * keeps waiting without counting toward stability. Once the UI is at rest, two
 * consecutive identical digests mean the screen has settled and the loop stops
 * early. Returns the settled capture and the last wait reason (if any).
 */
async function settleScreen(input: {
	readonly deps: ComputerTaskDeps;
	readonly target: ComputerTaskTarget | null;
	readonly decisions: PlannerDecisions;
	readonly decisionModelName: { value: string | undefined };
	readonly task: string;
	readonly action: PlannerAction;
	readonly expect: string;
	readonly signal: AbortSignal | undefined;
	readonly initialWaitSeconds: number;
}): Promise<{
	readonly screen: ComputerTaskCapture;
	readonly waitReason: string | undefined;
	readonly settled: boolean;
}> {
	const { deps, target, decisions, decisionModelName, task, action, expect, signal } = input;
	const captureInput = targetCaptureInput(target);
	await deps.wait(input.initialWaitSeconds, signal);
	let screen = await deps.capture(captureInput);
	let waitReason: string | undefined;
	let settled = false;
	const deadline = Date.now() + SETTLE_DEADLINE_MS;
	for (let poll = 0; poll < MAX_SETTLE_POLLS; poll++) {
		if (decisions.hasVision() && screen.image !== undefined) {
			const asked = await decisions.ask(
				JSON.stringify({
					task,
					lastAction: action,
					expectedEffect: expect,
					target: screen.target,
					screenSummary: screen.text.slice(0, 6000),
				}),
				plannerWaitQuestions(),
				screen.image,
				{ requireImage: true, ...(signal ? { signal } : {}) },
			);
			if (asked !== undefined) {
				decisionModelName.value = asked.model;
				waitReason = interpretWaitReason(asked.answers);
			}
		}
		if (waitReason !== undefined) {
			// Still loading / opening / another agent acting: keep waiting.
			if (Date.now() >= deadline || poll === MAX_SETTLE_POLLS - 1) break;
			await deps.wait(SETTLE_POLL_MS / 1000, signal);
			screen = await deps.capture(captureInput);
			continue;
		}
		// At rest: if the next capture matches this one, the screen has settled.
		if (Date.now() >= deadline) {
			settled = true;
			break;
		}
		await deps.wait(SETTLE_POLL_MS / 1000, signal);
		const next = await deps.capture(captureInput);
		if (next.digest === screen.digest) {
			settled = true;
			screen = next;
			break;
		}
		screen = next;
	}
	return { screen, waitReason, settled };
}

/** Structured post-action outcome classes (the verification model). */
export type ActionOutcomeClass = "done" | "changed_elsewhere" | "unchanged" | "unconfirmed" | "failed";

/**
 * Classify what happened after an action from the signals available: whether the
 * action succeeded, whether the whole-frame digest changed, whether a
 * postcondition (native control state or the decision model) confirmed the
 * planner's expected effect, and whether the UI is still settling.
 *
 * Region-level attribution (did the change happen *near* the target) is not
 * available without decoding pixels, so `changed_elsewhere` means "the screen
 * changed but the expected effect was not confirmed" rather than strictly "the
 * change was elsewhere on screen".
 */
export function classifyActionOutcome(input: {
	readonly outcomeOk: boolean;
	readonly screenChanged: boolean;
	readonly expectVerified: boolean | undefined;
	readonly waitReason: string | undefined;
}): ActionOutcomeClass {
	if (!input.outcomeOk) return "failed";
	if (input.expectVerified === true) return "done";
	if (input.expectVerified === false) return "unconfirmed";
	if (input.waitReason !== undefined) return "unconfirmed";
	if (input.screenChanged) return "changed_elsewhere";
	return "unchanged";
}

/**
 * The state a click should leave a control in, when its role makes the effect
 * predictable: checkboxes/switches toggle, tabs/radios become selected, submenu
 * items toggle expanded. Undefined when the role has no predictable post-state
 * or the driver did not report the control's current state.
 */
export function expectedStateAfter(
	action: PlannerAction,
	element: PlannerElementInfo | undefined,
): { readonly field: "checked" | "selected" | "expanded"; readonly expected: boolean } | undefined {
	if (element === undefined) return undefined;
	if (action.action !== "click" && action.action !== "double_click") return undefined;
	const role = element.role.toLowerCase();
	if (
		(role === "checkbox" || role === "switch" || role === "togglebutton" || role === "toggle") &&
		element.checked !== undefined
	) {
		return { field: "checked", expected: !element.checked };
	}
	if ((role === "tab" || role === "radio" || role === "radiobutton") && element.selected !== undefined) {
		return { field: "selected", expected: true };
	}
	if (role === "menuitem" && element.expanded !== undefined) {
		return { field: "expanded", expected: !element.expanded };
	}
	return undefined;
}

/**
 * Whether a toggle/tab/menu control reached the state the click should have
 * produced. Returns undefined (degrade to the decision model) when the control
 * is gone, the driver stopped reporting state, or the role has no predictable
 * post-state. Element identity is by index within the same window; a control
 * that moved to a different index is treated as "gone" and degrades.
 */
export function statePostconditionMet(
	before: PlannerElementInfo | undefined,
	after: PlannerElementInfo | undefined,
	action: PlannerAction,
): boolean | undefined {
	const expected = expectedStateAfter(action, before);
	if (expected === undefined || after === undefined) return undefined;
	const actual = after[expected.field];
	if (actual === undefined) return undefined;
	return actual === expected.expected;
}

/** User-activity signals sampled around planner work for takeover detection. */
export interface TakeoverSignals {
	readonly cursor?: { readonly x: number; readonly y: number };
	readonly frontWindow?: { readonly pid: number; readonly windowId: number | null };
}

/**
 * Decide whether the user took over while a plan was being made. During
 * planning the loop posts no input, so any pointer movement beyond the jitter
 * threshold, or a change of the front window, is the user acting. Returns
 * `{ takeover: false }` when either sample is unavailable (capability absent),
 * so callers degrade to the abort signal + admission checks.
 */
export function detectTakeover(
	baseline: TakeoverSignals | undefined,
	now: TakeoverSignals | undefined,
	cursorThresholdPx = 24,
): { readonly takeover: boolean; readonly reason?: string } {
	if (baseline === undefined || now === undefined) return { takeover: false };
	if (baseline.frontWindow !== undefined && now.frontWindow !== undefined) {
		const a = baseline.frontWindow;
		const b = now.frontWindow;
		if (a.pid !== b.pid || (a.windowId !== null && b.windowId !== null && a.windowId !== b.windowId)) {
			return { takeover: true, reason: "the front window changed while the plan was being made" };
		}
	}
	if (baseline.cursor !== undefined && now.cursor !== undefined) {
		const dx = now.cursor.x - baseline.cursor.x;
		const dy = now.cursor.y - baseline.cursor.y;
		if (Math.hypot(dx, dy) > cursorThresholdPx) {
			return { takeover: true, reason: "the pointer moved while the plan was being made" };
		}
	}
	return { takeover: false };
}

/** Mutable collector the planner loop fills with the semantic steps of successful actions. */
interface RecipeCollector {
	steps: RecipeDraftStep[];
	target: ComputerTaskTarget | null;
}

type LearnedRecipeResult = {
	readonly recipeDraft?: string;
	readonly recipeName?: string;
	readonly recipeSaveStatus?: "saved" | "declined" | "unavailable" | "save_failed" | "no_draft";
	readonly recipePath?: string;
};

function numberPair(value: unknown): value is readonly [number, number] {
	return Array.isArray(value) && value.length === 2 && typeof value[0] === "number" && typeof value[1] === "number";
}

/** Consecutive stale-plan re-plans before the loop fails closed (the screen keeps changing). */
const MAX_STALE_REPLANS = 3;

/**
 * Canonical accessibility-state signature of a capture: the listed controls
 * (index, role, label, native state) plus the target window. Used to tell whether
 * the screen a plan was made from still matches fresh state.
 */
function captureStateSignature(capture: ComputerTaskCapture): string {
	const target =
		capture.target === null ? "" : `${capture.target.app}|${capture.target.pid}|${capture.target.window_id ?? ""}`;
	const elements = [...parsePlannerElements(capture.text).values()]
		.map(
			(element) =>
				`${element.index}|${element.role}|${element.label}|${element.checked ?? ""}|${element.selected ?? ""}|${element.expanded ?? ""}`,
		)
		.sort()
		.join("\n");
	return `${target}\n${elements}`;
}

/**
 * True when a fresh capture no longer matches the capture a plan was made from —
 * a dialog appeared, a list re-rendered, a control changed state or the window
 * switched (Freefall's needs_replan / Opensky's freshness check before input).
 * Pixel-only changes (a blinking caret, a clock) do not count: the accessibility
 * state is the plan's basis.
 */
function isStalePlan(before: ComputerTaskCapture, after: ComputerTaskCapture): boolean {
	if (captureStateSignature(before) !== captureStateSignature(after)) return true;
	if (
		before.treeRevision !== undefined &&
		after.treeRevision !== undefined &&
		before.treeRevision !== after.treeRevision
	) {
		return true;
	}
	return false;
}

/**
 * Build a sanitized recipe draft from the collected steps, show it for review, and save
 * it only on explicit approval. Never auto-authors: a declined or unavailable prompt
 * leaves the draft in the result for manual saving.
 */
async function finalizeLearnedRecipe(
	deps: ComputerTaskDeps,
	task: string,
	target: ComputerTaskTarget | null,
	steps: readonly RecipeDraftStep[],
	signal: AbortSignal | undefined,
): Promise<LearnedRecipeResult> {
	if (steps.length === 0) return { recipeSaveStatus: "no_draft" };
	const draft = buildRecipeDraft({
		task,
		target: target === null ? null : { app: target.app, pid: target.pid, windowId: target.window_id },
		steps,
	});
	if (draft.code === "")
		return { recipeDraft: draft.code, recipeName: draft.suggestedName, recipeSaveStatus: "no_draft" };
	const placeholderList =
		draft.placeholders.length === 0 ? "(none)" : draft.placeholders.map((name) => `args.${name}`).join(", ");
	const review = [
		`Learned recipe draft "${draft.suggestedName}" (project scope).`,
		"",
		draft.code.trimEnd(),
		"",
		`Placeholders to fill when running: ${placeholderList}.`,
		...(draft.notes.length === 0 ? [] : [`Notes: ${draft.notes.join(" ")}`]),
		"",
		"Save this recipe? It is written to .a-coder-cli/recipes/ as a starting point to edit, not a finished recipe.",
	].join("\n");
	const decision = await deps.confirm(`Save recipe "${draft.suggestedName}"?`, review, signal);
	if (decision !== "approved") {
		return {
			recipeDraft: draft.code,
			recipeName: draft.suggestedName,
			recipeSaveStatus: decision === "unavailable" ? "unavailable" : "declined",
		};
	}
	if (deps.saveRecipe === undefined) {
		return { recipeDraft: draft.code, recipeName: draft.suggestedName, recipeSaveStatus: "unavailable" };
	}
	try {
		const path = await deps.saveRecipe(draft.suggestedName, draft.code);
		return path === undefined
			? { recipeDraft: draft.code, recipeName: draft.suggestedName, recipeSaveStatus: "save_failed" }
			: { recipeDraft: draft.code, recipeName: draft.suggestedName, recipeSaveStatus: "saved", recipePath: path };
	} catch {
		return { recipeDraft: draft.code, recipeName: draft.suggestedName, recipeSaveStatus: "save_failed" };
	}
}

export async function runComputerTask(
	deps: ComputerTaskDeps,
	params: ComputerTaskParams,
	ctx: ExtensionToolContext,
	signal: AbortSignal | undefined,
): Promise<ComputerTaskResult> {
	const collector: RecipeCollector = { steps: [], target: null };
	const result = await runPlannerLoop(deps, params, ctx, signal, collector);
	if (params.learn_recipe === true && result.ok && result.status === "done") {
		const recipe = await finalizeLearnedRecipe(deps, result.task, collector.target, collector.steps, signal);
		return { ...result, ...recipe };
	}
	return result;
}

async function runPlannerLoop(
	deps: ComputerTaskDeps,
	params: ComputerTaskParams,
	ctx: ExtensionToolContext,
	signal: AbortSignal | undefined,
	collector: RecipeCollector,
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
	if (signal?.aborted) {
		return {
			ok: false,
			action: "task",
			status: "aborted",
			task,
			runMode,
			summary: "computer task aborted",
			steps: 0,
			history: [],
			...resultImage(screen),
			...(decisionModelName.value ? { decisionModel: decisionModelName.value } : {}),
		};
	}

	// Action guard: every posted action is admitted against the exact capture it
	// was planned from, under the live execution epoch. Bumping the epoch (Stop,
	// takeover) invalidates the plan before any input is posted.
	const guard = new ActionGuard();
	let observation: GuardObservation = guard.capture({
		target: toGuardTarget(screen.target),
		elements: buildGuardElements(screen.text),
		captureId: screen.captureId ?? null,
		treeRevision: screen.treeRevision ?? null,
		digest: screen.digest,
	});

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

	// Deterministic fast path: an explicit single-action task ("scroll down", "press
	// enter", "click the Search button") can run without a planner call. Anything
	// ambiguous or unmatched falls through to the planner loop below.
	const localDecision = routeLocalTask(task, buildControlIndex(parsePlannerElements(screen.text).values()));
	const localStep: PlannerStep | undefined =
		localDecision.matched && localDecision.action !== undefined
			? {
					thought: localDecision.thought,
					action: localDecision.action,
					done: false,
					...(localDecision.expect !== undefined ? { expect: localDecision.expect } : {}),
				}
			: undefined;

	const history: PlannerHistoryEntry[] = [];
	let feedback: string | undefined;
	let lastTypedText: string | undefined;
	let lastTypedLabel: string | undefined;
	let lastAction: PlannerAction | undefined;
	let lastActionKey = "";
	let stallCount = 0;
	let staleReplans = 0;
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
		// Sample user-activity signals at the start of planner work so a later
		// takeover (pointer moved / front window changed) is caught before any
		// input is posted. Absent when the driver exposes no such signals.
		const takeoverBaseline =
			deps.sampleTakeoverSignals !== undefined ? await deps.sampleTakeoverSignals() : undefined;
		const elements = parsePlannerElements(screen.text);
		// Deterministic fast path on the first step; every later step (and any
		// unmatched task) goes to the planner. The local action still passes the
		// same takeover, admission, risk, settle and verification gates below.
		let stepData: PlannerStep;
		let usedLocal = false;
		if (step === 1 && localStep !== undefined) {
			stepData = localStep;
			usedLocal = true;
		} else {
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
			stepData = planned.step;
		}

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

		// Freshness gate (Freefall needs_replan / Opensky revalidate-before-input):
		// the planner reasoned from `screen` and the model call took time. Re-capture
		// and, if the accessibility state changed meanwhile, the plan is stale: post
		// nothing and re-plan from the fresh capture. Local fast-path steps come
		// straight from the capture just taken, so they skip this.
		if (!usedLocal) {
			let fresh: ComputerTaskCapture | undefined;
			try {
				fresh = await deps.capture(targetCaptureInput(target));
			} catch {
				fresh = undefined; // keep the old observation; the admission gate decides
			}
			if (fresh !== undefined && isStalePlan(screen, fresh)) {
				staleReplans += 1;
				history.push({
					step,
					thought: stepData.thought,
					action: plannerActionForHistory(action),
					ok: false,
					result: "screen changed while planning",
					verification: "stale_plan",
				});
				if (staleReplans > MAX_STALE_REPLANS) {
					guard.invalidate();
					return {
						ok: false,
						action: "task",
						status: "stuck",
						task,
						runMode,
						summary:
							"Stopped: the screen kept changing while the plan was being made. Nothing was posted; re-run when the screen is stable.",
						steps: step,
						history,
						...resultImage(fresh),
						...(decisionModelName.value ? { decisionModel: decisionModelName.value } : {}),
						error: "screen changed repeatedly while planning",
					};
				}
				feedback =
					"The screen changed while the plan was being made. Re-plan from the fresh capture; the previous action was not posted.";
				observation = guard.capture({
					target: toGuardTarget(fresh.target),
					elements: buildGuardElements(fresh.text),
					captureId: fresh.captureId ?? null,
					treeRevision: fresh.treeRevision ?? null,
					digest: fresh.digest,
				});
				lastScreenDigest = fresh.digest;
				screen = fresh;
				continue;
			}
		}

		// Takeover gate: the user moved the pointer or switched windows while the
		// plan was being made. Post nothing — the plan is stale.
		if (deps.sampleTakeoverSignals !== undefined) {
			const nowSignals = await deps.sampleTakeoverSignals();
			const takeover = detectTakeover(takeoverBaseline, nowSignals);
			if (takeover.takeover) {
				guard.invalidate();
				return {
					ok: false,
					action: "task",
					status: "takeover",
					task,
					runMode,
					summary: `Paused: ${takeover.reason ?? "the user took over"}. Nothing was posted and the plan is stale; re-run when you are ready.`,
					steps: step - 1,
					history,
					pendingAction: action,
					...resultImage(screen),
					...(decisionModelName.value ? { decisionModel: decisionModelName.value } : {}),
					error: "user takeover during planning",
				};
			}
		}

		// Admission gate: the action must still be valid against the capture it
		// was planned from. A refusal (stale element, retarget, takeover) means we
		// post nothing: re-capture fresh state and let the planner re-plan.
		const admission = guard.check(action, observation);
		if (!admission.ok) {
			feedback = `The planned action was not admitted: ${admission.message ?? admission.code}. Capture fresh state and choose a new action; do not repeat it.`;
			history.push({
				step,
				thought: stepData.thought,
				action: plannerActionForHistory(action),
				ok: false,
				result: admission.message ?? "action not admitted",
				verification: admission.code,
			});
			try {
				const fresh = await deps.capture(targetCaptureInput(target));
				observation = guard.capture({
					target: toGuardTarget(fresh.target),
					elements: buildGuardElements(fresh.text),
					captureId: fresh.captureId ?? null,
					treeRevision: fresh.treeRevision ?? null,
					digest: fresh.digest,
				});
				lastScreenDigest = fresh.digest;
				screen = fresh;
			} catch {
				// Keep the previous screen; the next iteration re-plans from it.
			}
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
				`Task: ${task}\nStep ${step}: ${plannerActionSummary(action)}\nTarget: ${describeTarget(observation.target)}\nReason: ${reasonText}\n\nProceed with this action?`,
				signal,
			);
			// The user may have stopped or taken over while the dialog was open:
			// bump the epoch and post nothing.
			if (signal?.aborted) {
				guard.invalidate();
				return {
					ok: false,
					action: "task",
					status: "aborted",
					task,
					runMode,
					summary: "computer task aborted",
					steps: step - 1,
					history,
					pendingAction: action,
					...resultImage(screen),
					...(decisionModelName.value ? { decisionModel: decisionModelName.value } : {}),
				};
			}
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
			// Approved: re-check that the target window and control are still
			// current. A window switch or control change while the dialog was open
			// fails closed — nothing is posted for an approval that no longer matches.
			let recheckScreen: ComputerTaskCapture;
			try {
				recheckScreen = await deps.capture(targetCaptureInput(target));
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return {
					ok: false,
					action: "task",
					status: "error",
					task,
					runMode,
					summary: `The action was not sent: the screen could not be re-checked after approval (${message}).`,
					steps: step - 1,
					history,
					pendingAction: action,
					...resultImage(screen),
					...(decisionModelName.value ? { decisionModel: decisionModelName.value } : {}),
					error: "recheck after approval failed",
				};
			}
			const recheckTarget = toGuardTarget(recheckScreen.target);
			if (
				observation.target !== null &&
				recheckTarget !== null &&
				targetsDrifted(observation.target, recheckTarget)
			) {
				return {
					ok: false,
					action: "task",
					status: "cancelled",
					task,
					runMode,
					summary: `The action was not sent: the window changed while the approval was open (${describeTarget(observation.target)} -> ${describeTarget(recheckTarget)}).`,
					steps: step - 1,
					history: [
						...history,
						{
							step,
							thought: stepData.thought,
							action: plannerActionForHistory(action),
							ok: false,
							result: "window changed during approval",
							verification: "target_drift",
						},
					],
					pendingAction: action,
					...resultImage(recheckScreen),
					...(decisionModelName.value ? { decisionModel: decisionModelName.value } : {}),
					error: "target changed after approval",
				};
			}
			const recheckObservation = guard.capture({
				target: recheckTarget,
				elements: buildGuardElements(recheckScreen.text),
				captureId: recheckScreen.captureId ?? null,
				treeRevision: recheckScreen.treeRevision ?? null,
				digest: recheckScreen.digest,
			});
			const recheckVerdict = guard.check(action, recheckObservation);
			if (!recheckVerdict.ok) {
				return {
					ok: false,
					action: "task",
					status: "cancelled",
					task,
					runMode,
					summary: `The action was not sent: ${recheckVerdict.message ?? recheckVerdict.code}. The control changed while the approval was open.`,
					steps: step - 1,
					history: [
						...history,
						{
							step,
							thought: stepData.thought,
							action: plannerActionForHistory(action),
							ok: false,
							result: recheckVerdict.message ?? "not admitted after approval",
							verification: recheckVerdict.code,
						},
					],
					pendingAction: action,
					...resultImage(recheckScreen),
					...(decisionModelName.value ? { decisionModel: decisionModelName.value } : {}),
					error: "control changed after approval",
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
		// A plan was posted: reset the consecutive stale-plan counter.
		staleReplans = 0;
		// A stop or takeover during the action itself: bump the epoch and halt
		// before settling or planning further. The action may already have landed.
		if (signal?.aborted) {
			guard.invalidate();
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

		// Settle: poll the screen until it stabilises or a bounded deadline
		// expires, asking the wait questions while the UI is still moving.
		try {
			const settle = await settleScreen({
				deps,
				target,
				decisions,
				decisionModelName,
				task,
				action,
				expect: stepData.expect ?? "",
				signal,
				initialWaitSeconds: action.action === "wait" ? 0.15 : SETTLE_INITIAL_MS / 1000,
			});
			const nextScreen = settle.screen;
			const waitReason = settle.waitReason;

			const screenChanged = nextScreen.digest !== lastScreenDigest && nextScreen.digest !== screen.digest;
			const elementIndex = typeof action.element === "number" ? action.element : null;
			const beforeElement = elementIndex === null ? undefined : elements.get(elementIndex);
			// Decision-model verification of the planner's expected effect.
			let expectVerified: boolean | undefined;
			let expectProbability: number | undefined;
			if (stepData.expect !== undefined && outcome.ok && decisions.hasVision() && nextScreen.image !== undefined) {
				const p = await verifyStepDone(
					decisions,
					decisionModelName,
					`Task: ${task}\nStep ${step}: ${stepData.expect}\nExpected effect: ${stepData.expect}`,
					nextScreen,
					signal,
				);
				if (p !== undefined) {
					expectProbability = p;
					expectVerified = p >= PLANNER_DONE_THRESHOLD;
				}
			}
			// Native control-state postcondition: definitive when the driver reports state.
			let nativeStateMet: boolean | undefined;
			if (elementIndex !== null && outcome.ok) {
				const afterElements = parsePlannerElements(nextScreen.text);
				nativeStateMet = statePostconditionMet(beforeElement, afterElements.get(elementIndex), action);
			}
			// Native state is definitive when available; otherwise the decision model.
			const effectiveVerified = nativeStateMet ?? expectVerified;
			const outcomeClass = classifyActionOutcome({
				outcomeOk: outcome.ok,
				screenChanged,
				expectVerified: effectiveVerified,
				waitReason,
			});
			let verificationText: string | undefined;
			let stepFeedback: string | undefined;
			const probabilityNote = expectProbability !== undefined ? ` (p=${expectProbability.toFixed(2)})` : "";
			switch (outcomeClass) {
				case "failed": {
					const errorText =
						typeof outcome.details.error === "string" ? outcome.details.error : outcome.text || "action failed";
					stepFeedback = `The action failed: ${errorText}. Inspect the screen and choose a different way to make progress.`;
					verificationText = "action failed";
					break;
				}
				case "done":
					verificationText =
						nativeStateMet === true
							? "native control state confirms the effect"
							: `expected effect confirmed${probabilityNote}`;
					break;
				case "unconfirmed":
					verificationText =
						waitReason !== undefined
							? `still waiting (${waitReason})`
							: nativeStateMet === false
								? "native control state did not change as expected"
								: `expected effect not confirmed${probabilityNote}`;
					stepFeedback =
						nativeStateMet === false
							? "The control did not change state as expected. Do not repeat the click; inspect the screen and adjust the plan."
							: expectVerified === false
								? `The expected effect ${JSON.stringify(stepData.expect ?? "")} was not confirmed on the new screenshot${probabilityNote}. Re-check the screen and adjust the plan; do not repeat a failed action blindly.`
								: `The result could not be confirmed${waitReason !== undefined ? ` (${waitReason})` : ""}. Inspect the new screen before continuing; do not repeat the input blindly.`;
					break;
				case "changed_elsewhere":
					verificationText =
						stepData.expect === undefined
							? "screen changed, no expected effect to confirm"
							: "screen changed, effect unconfirmed";
					stepFeedback =
						stepData.expect === undefined
							? "The screen changed, but no expected effect was provided to confirm what happened. Inspect the new screen before continuing."
							: "The screen changed but the expected effect was not confirmed. Inspect the new screen for what actually changed; do not assume the action worked or repeat it blindly.";
					break;
				case "unchanged":
					verificationText = "screen unchanged";
					stepFeedback =
						"The screen looks unchanged after that action. Verify the target and try a different approach instead of repeating it.";
					break;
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
				outcome: outcomeClass,
			});

			// Record the semantic step for recipe learning (successful actions only). The
			// control is captured by label/role, not the capture-specific element index, so
			// the draft stays replayable; sensitive fields are placeholdered by the builder.
			if (outcome.ok) {
				const elementInfo = typeof action.element === "number" ? elements.get(action.element) : undefined;
				collector.target = target;
				collector.steps.push({
					action: action.action,
					...(elementInfo?.label !== undefined && elementInfo.label !== "" ? { label: elementInfo.label } : {}),
					...(elementInfo?.role !== undefined && elementInfo.role !== "" ? { role: elementInfo.role } : {}),
					...(numberPair(action.coordinate) ? { coordinate: action.coordinate } : {}),
					...(numberPair(action.from_coordinate) ? { fromCoordinate: action.from_coordinate } : {}),
					...(numberPair(action.to_coordinate) ? { toCoordinate: action.to_coordinate } : {}),
					...(typeof action.text === "string" ? { text: action.text } : {}),
					...(typeof action.keys === "string" ? { key: action.keys } : {}),
					...(typeof action.direction === "string" ? { direction: action.direction } : {}),
					...(typeof action.amount === "number" ? { amount: action.amount } : {}),
					...(typeof action.seconds === "number" ? { seconds: action.seconds } : {}),
					...(typeof action.value === "string" ? { value: action.value } : {}),
					...(typeof action.app === "string" ? { app: action.app } : {}),
					...(typeof action.bundle_id === "string" ? { bundleId: action.bundle_id } : {}),
				});
			}

			if (usedLocal) {
				// A single deterministic action was the whole task: report whether it
				// posted successfully and stop, rather than re-planning or repeating.
				return {
					ok: outcome.ok,
					action: "task",
					status: outcome.ok ? "done" : "error",
					task,
					runMode,
					summary: outcome.ok
						? `Completed locally: ${stepData.thought}`
						: (stepFeedback ?? "The local action failed."),
					steps: step,
					history,
					...resultImage(nextScreen),
					...(decisionModelName.value ? { decisionModel: decisionModelName.value } : {}),
					...(!outcome.ok ? { error: "local action failed" } : {}),
				};
			}

			// Stall detection: repeating the same action (same click target, scroll
			// direction, or typed text) without a confirmed effect — no screen
			// change, or the expected effect explicitly not confirmed — must not be
			// tried blindly again.
			const noConfirmedEffect =
				outcomeClass === "unchanged" ||
				(outcomeClass === "unconfirmed" && effectiveVerified === false && waitReason === undefined);
			if (outcome.ok && actionKey === lastActionKey && noConfirmedEffect) {
				stallCount += 1;
				if (stallCount >= MAX_REPEATED_NO_CHANGE) {
					return {
						ok: false,
						action: "task",
						status: "stuck",
						task,
						runMode,
						summary: `Stopped after repeating the same action ${stallCount} times without a confirmed effect.`,
						steps: step,
						history,
						...resultImage(nextScreen),
						...(decisionModelName.value ? { decisionModel: decisionModelName.value } : {}),
						error: "repeated action without a confirmed effect",
					};
				}
				stepFeedback ??= `That action was repeated without a confirmed effect. Do not repeat it; inspect the new screen and try a different approach or explain what is blocking.`;
			} else {
				stallCount = 1;
			}
			lastActionKey = actionKey;
			feedback =
				stepFeedback ??
				(waitReason !== undefined
					? `The screen was still settling (${waitReason}); verify the result before continuing.`
					: undefined);
			lastScreenDigest = nextScreen.digest;
			observation = guard.capture({
				target: toGuardTarget(nextScreen.target),
				elements: buildGuardElements(nextScreen.text),
				captureId: nextScreen.captureId ?? null,
				treeRevision: nextScreen.treeRevision ?? null,
				digest: nextScreen.digest,
			});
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
