import type {
	Api,
	AssistantMessage,
	Context,
	DecisionAnswer,
	DecisionsApi,
	DecisionsContext,
	DecisionsModel,
	DecisionsModels,
	Model,
} from "@earendil-works/pi-ai";
import { describe, expect, it, vi } from "vitest";
import type { ExtensionToolContext } from "../../src/core/extensions/types.ts";
import {
	type ComputerTaskCapture,
	type ComputerTaskDeps,
	classifyActionOutcome,
	detectTakeover,
	expectedStateAfter,
	runComputerTask,
	statePostconditionMet,
	type TakeoverSignals,
} from "../../src/core/tools/computer-use/computer-task.ts";
import type { PlannerAction, PlannerElementInfo } from "../../src/core/tools/computer-use/planner.ts";

function assistantMessage(text: string, stopReason: AssistantMessage["stopReason"] = "stop"): AssistantMessage {
	return {
		role: "assistant",
		api: "openai-completions",
		provider: "test",
		model: "planner",
		content: [{ type: "text", text }],
		usage: {
			input: 1,
			output: 1,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 2,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason,
		timestamp: Date.now(),
	} as AssistantMessage;
}

type PlannerReply = string | ((context: Context, signal?: AbortSignal) => AssistantMessage | Promise<AssistantMessage>);

function makeCtx(options: {
	readonly replies: readonly PlannerReply[];
	readonly decisions?: DecisionsModels;
	readonly image?: boolean;
	readonly hasUI?: boolean;
	readonly confirmResult?: boolean;
}) {
	const model = {
		id: "planner",
		name: "Planner",
		provider: "test",
		api: "openai-completions",
		input: options.image === false ? ["text"] : ["text", "image"],
		contextWindow: 128000,
		maxTokens: 4096,
	} as unknown as Model<Api>;
	let call = 0;
	const streamSimple = vi.fn(
		async (_model: Model<Api>, context: Context, streamOptions?: { signal?: AbortSignal }) => {
			const reply = options.replies[Math.min(call, options.replies.length - 1)];
			call++;
			const result = async (): Promise<AssistantMessage> => {
				if (typeof reply === "function") return await reply(context, streamOptions?.signal);
				return assistantMessage(reply);
			};
			return { result };
		},
	);
	const confirm = vi.fn(async () => options.confirmResult ?? true);
	const ctx = {
		model,
		modelRegistry: { streamSimple },
		...(options.decisions ? { decisionModels: options.decisions } : {}),
		hasUI: options.hasUI ?? true,
		ui: { confirm },
	} as unknown as ExtensionToolContext;
	return { ctx, streamSimple, confirm };
}

function fakeDecisions(options: {
	readonly riskScore?: number;
	readonly irreversible?: number;
	readonly sensitive?: number;
	readonly done?: number | ((call: number) => number);
	readonly loading?: number;
}) {
	let doneCalls = 0;
	const postDecisions = vi.fn(
		async (_model: DecisionsModel<DecisionsApi>, context: DecisionsContext, _postOptions?: unknown) => {
			const names = Object.keys(context.questions);
			const answers: Record<string, DecisionAnswer> = {};
			if (names.includes("risk")) {
				answers.risk = { type: "score", score: options.riskScore ?? 0 };
				answers.irreversible = { type: "noul", noul: options.irreversible ?? 0 };
				answers.sensitive = { type: "noul", noul: options.sensitive ?? 0 };
			}
			if (names.includes("step_done")) {
				const value = typeof options.done === "function" ? options.done(doneCalls) : (options.done ?? 0.9);
				doneCalls++;
				answers.step_done = { type: "noul", noul: value };
			}
			if (names.includes("loading")) {
				answers.loading = { type: "noul", noul: options.loading ?? 0 };
				answers.opening = { type: "noul", noul: 0 };
				answers.other_acting = { type: "noul", noul: 0 };
			}
			return {
				api: "systemone",
				provider: "test-decider",
				model: "decider",
				answers,
				stopReason: "stop" as const,
				timestamp: Date.now(),
			};
		},
	);
	const model = {
		id: "decider",
		name: "Decider",
		provider: "test-decider",
		api: "systemone",
		input: ["text", "image"],
		contextWindow: 8192,
		maxTokens: 1024,
	} as unknown as DecisionsModel<DecisionsApi>;
	const decisions = {
		getProviders: () => [],
		getProvider: () => undefined,
		getModels: () => [model],
		getModel: (provider: string, id: string) => (provider === model.provider && id === model.id ? model : undefined),
		refresh: async () => undefined,
		getAuth: async () => ({}),
		postDecisions,
	} as unknown as DecisionsModels;
	return { decisions, postDecisions };
}

function makeDeps(options?: { readonly confirm?: "approved" | "declined" | "unavailable" }) {
	let captures = 0;
	let acted = 0;
	const capture = vi.fn(async (): Promise<ComputerTaskCapture> => {
		captures++;
		const text =
			acted === 0
				? [
						'capture mode=som app="Safari"',
						"4 interactable element(s):",
						'  #1 button "Continue" @ 10,20 80x24 px',
						'  #2 button "Delete" @ 10,50 80x24 px',
						'  #3 textfield "Password" @ 10,80 200x24 px',
						'  #4 button "Cancel" @ 10,110 80x24 px',
					].join("\n")
				: [
						'capture mode=som app="Safari"',
						"1 interactable element(s):",
						'  #1 button "Saved" @ 10,20 80x24 px',
					].join("\n");
		return {
			text,
			image: { data: "aGVsbG8=", mimeType: "image/png" },
			target: { app: "Safari", pid: 101, window_id: 11 },
			digest: `digest-${acted}-${captures}`,
		};
	});
	const act = vi.fn(async (action: PlannerAction) => {
		acted++;
		return {
			ok: true,
			text: JSON.stringify({ ok: true, action: action.action, message: `ran ${action.action}` }),
			details: {
				ok: true,
				action: action.action,
				message: `ran ${action.action}`,
				app: "Safari",
				pid: 101,
				windowId: 11,
			},
		};
	});
	const wait = vi.fn(async () => undefined);
	const confirm = vi.fn(async () => options?.confirm ?? "approved");
	const deps: ComputerTaskDeps = { capture, act, wait, confirm };
	return {
		deps,
		capture,
		act,
		wait,
		confirm,
		get acted() {
			return acted;
		},
	};
}

describe("computer planner loop", () => {
	it("plans an action, verifies completion with the decision model and returns a trace", async () => {
		const { decisions, postDecisions } = fakeDecisions({
			riskScore: 0,
			done: (call) => [0.9, 0.2, 0.92][call] ?? 0.92,
		});
		const { ctx, streamSimple, confirm } = makeCtx({
			replies: [
				JSON.stringify({
					thought: "Click continue",
					done: false,
					action: { action: "click", element: 1 },
					expect: "the next page appears",
				}),
				JSON.stringify({ thought: "done", done: true, action: null, summary: "The next page is visible" }),
			],
			decisions,
		});
		const harness = makeDeps();
		const result = await runComputerTask(
			harness.deps,
			{ task: "continue to the next page", max_steps: 5 },
			ctx,
			undefined,
		);
		expect(result.status).toBe("done");
		expect(result.verification).toMatchObject({ source: "decision", probability: 0.92 });
		expect(result.steps).toBe(2);
		expect(result.summary).toBe("The next page is visible");
		expect(harness.act).toHaveBeenCalledWith({ action: "click", element: 1 });
		expect(confirm).not.toHaveBeenCalled();
		expect(result.history[0]).toMatchObject({ step: 1, action: "click #1", ok: true });
		expect(result.history[1]).toMatchObject({ step: 2, action: "done", verification: "verified p=0.92" });
		expect(streamSimple).toHaveBeenCalledTimes(2);
		expect(postDecisions).toHaveBeenCalled();
		const firstContext = streamSimple.mock.calls[0]?.[1] as Context;
		const firstContent = firstContext.messages[0]?.content;
		expect(Array.isArray(firstContent) && firstContent.some((block) => block.type === "image")).toBe(true);
	});

	it("asks for confirmation on a locally risky control and stops when declined", async () => {
		const { decisions } = fakeDecisions({ riskScore: 0, done: 0.9 });
		const { ctx } = makeCtx({
			replies: [JSON.stringify({ thought: "Delete it", done: false, action: { action: "click", element: 2 } })],
			decisions,
		});
		const harness = makeDeps({ confirm: "declined" });
		const result = await runComputerTask(harness.deps, { task: "remove the item", max_steps: 3 }, ctx, undefined);
		expect(result.status).toBe("cancelled");
		expect(result.pendingAction).toEqual({ action: "click", element: 2 });
		const declinedCall = harness.confirm.mock.calls[0] as unknown as readonly [string, string, ...unknown[]];
		expect(declinedCall?.[0]).toBe("Confirm desktop action");
		expect(declinedCall?.[1]).toContain("Delete/Remove-style control");
		expect(harness.act).not.toHaveBeenCalled();
	});

	it("fails closed with needs_confirmation when no confirmation UI is available", async () => {
		const { decisions } = fakeDecisions({ riskScore: 4, irreversible: 0.9 });
		const { ctx } = makeCtx({
			replies: [JSON.stringify({ thought: "Proceed", done: false, action: { action: "click", element: 1 } })],
			decisions,
			hasUI: false,
		});
		const harness = makeDeps({ confirm: "unavailable" });
		const result = await runComputerTask(harness.deps, { task: "do something risky", max_steps: 3 }, ctx, undefined);
		expect(result.status).toBe("needs_confirmation");
		expect(result.ok).toBe(false);
		expect(harness.act).not.toHaveBeenCalled();
	});

	it("executes after the decision model's high risk score is confirmed by the user", async () => {
		const { decisions } = fakeDecisions({ riskScore: 4, irreversible: 0.9 });
		const { ctx } = makeCtx({
			replies: [
				JSON.stringify({ thought: "Click it", done: false, action: { action: "click", element: 1 } }),
				JSON.stringify({ thought: "done", done: true, action: null, summary: "Done" }),
			],
			decisions,
		});
		const harness = makeDeps({ confirm: "approved" });
		const result = await runComputerTask(harness.deps, { task: "continue", max_steps: 4 }, ctx, undefined);
		expect(harness.confirm).toHaveBeenCalledTimes(1);
		expect(harness.act).toHaveBeenCalledTimes(1);
		expect(result.status).toBe("done");
	});

	it("supports dry-run and guide modes without posting input", async () => {
		for (const mode of ["dry_run", "guide"] as const) {
			const { ctx } = makeCtx({
				replies: [
					JSON.stringify({
						thought: mode === "guide" ? "The Continue button is on screen." : "I would click Continue.",
						done: false,
						action: mode === "guide" ? null : { action: "click", element: 1 },
						summary: mode === "guide" ? "Click Continue to proceed." : undefined,
					}),
				],
			});
			const harness = makeDeps();
			const result = await runComputerTask(
				harness.deps,
				{ task: "what should I click?", run_mode: mode, max_steps: 3 },
				ctx,
				undefined,
			);
			expect(result.status).toBe("planned");
			expect(result.runMode).toBe(mode);
			expect(result.steps).toBe(0);
			expect(harness.act).not.toHaveBeenCalled();
			if (mode === "guide") expect(result.summary).toContain("Click Continue");
			else expect(result.plan?.action).toEqual({ action: "click", element: 1 });
		}
	});

	it("cancels the next planner call when the overlapped early-done check proves completion", async () => {
		const { decisions } = fakeDecisions({ riskScore: 0, done: 0.9 });
		const secondReply = (_context: Context, signal?: AbortSignal) =>
			new Promise<AssistantMessage>((resolve) => {
				if (signal?.aborted) {
					resolve(assistantMessage("", "aborted"));
					return;
				}
				signal?.addEventListener("abort", () => resolve(assistantMessage("", "aborted")), { once: true });
			});
		const { ctx } = makeCtx({
			replies: [
				JSON.stringify({ thought: "Click continue", done: false, action: { action: "click", element: 1 } }),
				secondReply,
			],
			decisions,
		});
		const harness = makeDeps();
		const result = await runComputerTask(harness.deps, { task: "continue", max_steps: 5 }, ctx, undefined);
		expect(result.status).toBe("done");
		expect(result.summary).toContain("verified complete early");
		expect(result.steps).toBe(1);
		expect(harness.act).toHaveBeenCalledTimes(1);
	});

	it("rejects an early done claim when the decision model says the task is not complete", async () => {
		const { decisions } = fakeDecisions({ riskScore: 0, done: (call) => (call === 2 ? 0.95 : 0.15) });
		const { ctx } = makeCtx({
			replies: [
				JSON.stringify({ thought: "Done?", done: true, action: null, summary: "Claimed done" }),
				JSON.stringify({ thought: "Click continue", done: false, action: { action: "click", element: 1 } }),
				JSON.stringify({ thought: "Done", done: true, action: null, summary: "Saved" }),
			],
			decisions,
		});
		const harness = makeDeps();
		const result = await runComputerTask(harness.deps, { task: "finish the flow", max_steps: 5 }, ctx, undefined);
		expect(result.status).toBe("done");
		expect(result.summary).toBe("Saved");
		expect(result.steps).toBe(3);
		expect(harness.act).toHaveBeenCalledTimes(1);
		expect(result.history[0]).toMatchObject({ action: "done", ok: false });
	});

	it("refuses a stale element index without posting input and re-plans", async () => {
		const { ctx } = makeCtx({
			replies: [
				JSON.stringify({ thought: "Click nine", done: false, action: { action: "click", element: 9 } }),
				JSON.stringify({ thought: "Done", done: true, action: null, summary: "Finished" }),
			],
		});
		const harness = makeDeps();
		const result = await runComputerTask(
			harness.deps,
			{ task: "click the ninth thing", max_steps: 4 },
			ctx,
			undefined,
		);
		expect(harness.act).not.toHaveBeenCalled();
		expect(result.status).toBe("done");
		expect(result.steps).toBe(2);
		expect(result.history[0]).toMatchObject({ ok: false, verification: "element_missing" });
		expect(result.history[0]?.result).toContain("not in observation");
	});

	it("refuses an action that retargets a different window without posting input", async () => {
		const { ctx } = makeCtx({
			replies: [
				JSON.stringify({
					thought: "Click in Mail",
					done: false,
					action: { action: "click", element: 1, app: "Mail" },
				}),
				JSON.stringify({ thought: "Done", done: true, action: null, summary: "Finished" }),
			],
		});
		const harness = makeDeps();
		const result = await runComputerTask(harness.deps, { task: "click", max_steps: 4 }, ctx, undefined);
		expect(harness.act).not.toHaveBeenCalled();
		expect(result.history[0]).toMatchObject({ ok: false, verification: "target_changed" });
	});

	it("re-captures fresh state after a refusal so the next plan sees the current screen", async () => {
		const { ctx } = makeCtx({
			replies: [
				JSON.stringify({ thought: "Click nine", done: false, action: { action: "click", element: 9 } }),
				JSON.stringify({ thought: "Done", done: true, action: null, summary: "Finished" }),
			],
		});
		const harness = makeDeps();
		await runComputerTask(harness.deps, { task: "click", max_steps: 4 }, ctx, undefined);
		// initial capture + freshness re-check before input + one fresh capture after the refusal
		expect(harness.capture).toHaveBeenCalledTimes(3);
	});

	it("binds the approval prompt to the target window identity", async () => {
		const { ctx } = makeCtx({
			replies: [JSON.stringify({ thought: "Delete", done: false, action: { action: "click", element: 2 } })],
		});
		const harness = makeDeps({ confirm: "approved" });
		await runComputerTask(harness.deps, { task: "delete the item", max_steps: 3 }, ctx, undefined);
		const promptCall = harness.confirm.mock.calls[0] as unknown as readonly [string, string, ...unknown[]];
		expect(promptCall?.[0]).toBe("Confirm desktop action");
		expect(promptCall?.[1]).toContain("Safari (pid 101, window 11)");
	});

	function captureSequence(
		texts: readonly string[],
		targets: readonly ComputerTaskCapture["target"][],
	): ComputerTaskDeps["capture"] {
		let call = 0;
		return vi.fn(async (): Promise<ComputerTaskCapture> => {
			const index = Math.min(call, texts.length - 1);
			call++;
			return {
				text: texts[index] as string,
				image: { data: "aGVsbG8=", mimeType: "image/png" },
				target: targets[index] ?? null,
				digest: `digest-${index}`,
			};
		});
	}

	it("fails closed when the control changes after approval", async () => {
		const { ctx } = makeCtx({
			replies: [JSON.stringify({ thought: "Delete it", done: false, action: { action: "click", element: 2 } })],
		});
		const capture = captureSequence(
			[
				[
					'capture mode=som app="Safari"',
					"2 interactable element(s):",
					'  #1 button "Continue" @ 10,20 80x24 px',
					'  #2 button "Delete" @ 10,50 80x24 px',
				].join("\n"),
				// freshness re-check before input: unchanged
				[
					'capture mode=som app="Safari"',
					"2 interactable element(s):",
					'  #1 button "Continue" @ 10,20 80x24 px',
					'  #2 button "Delete" @ 10,50 80x24 px',
				].join("\n"),
				// recheck: the Delete control is gone
				[
					'capture mode=som app="Safari"',
					"1 interactable element(s):",
					'  #1 button "Continue" @ 10,20 80x24 px',
				].join("\n"),
			],
			[
				{ app: "Safari", pid: 101, window_id: 11 },
				{ app: "Safari", pid: 101, window_id: 11 },
				{ app: "Safari", pid: 101, window_id: 11 },
			],
		);
		const act = vi.fn(async (action: PlannerAction) => ({
			ok: true,
			text: "{}",
			details: { ok: true, action: action.action },
		}));
		const deps: ComputerTaskDeps = { capture, act, wait: async () => undefined, confirm: async () => "approved" };
		const result = await runComputerTask(deps, { task: "delete the item", max_steps: 3 }, ctx, undefined);
		expect(act).not.toHaveBeenCalled();
		expect(result.status).toBe("cancelled");
		expect(result.error).toBe("control changed after approval");
		expect(result.history[0]).toMatchObject({ ok: false, verification: "element_missing" });
	});

	it("fails closed when the window changes after approval", async () => {
		const { ctx } = makeCtx({
			replies: [JSON.stringify({ thought: "Delete", done: false, action: { action: "click", element: 2 } })],
		});
		const capture = captureSequence(
			[
				[
					'capture mode=som app="Safari"',
					"2 interactable element(s):",
					'  #1 button "Continue" @ 10,20 80x24 px',
					'  #2 button "Delete" @ 10,50 80x24 px',
				].join("\n"),
				// freshness re-check before input: unchanged
				[
					'capture mode=som app="Safari"',
					"2 interactable element(s):",
					'  #1 button "Continue" @ 10,20 80x24 px',
					'  #2 button "Delete" @ 10,50 80x24 px',
				].join("\n"),
				'capture mode=som app="Mail"',
			],
			[
				{ app: "Safari", pid: 101, window_id: 11 },
				{ app: "Safari", pid: 101, window_id: 11 },
				{ app: "Mail", pid: 202, window_id: 22 },
			],
		);
		const act = vi.fn(async (action: PlannerAction) => ({
			ok: true,
			text: "{}",
			details: { ok: true, action: action.action },
		}));
		const deps: ComputerTaskDeps = { capture, act, wait: async () => undefined, confirm: async () => "approved" };
		const result = await runComputerTask(deps, { task: "delete the item", max_steps: 3 }, ctx, undefined);
		expect(act).not.toHaveBeenCalled();
		expect(result.status).toBe("cancelled");
		expect(result.error).toBe("target changed after approval");
		expect(result.history[0]).toMatchObject({ ok: false, verification: "target_drift" });
	});

	it("still acts when approval is granted and the target is unchanged", async () => {
		const { ctx } = makeCtx({
			replies: [
				JSON.stringify({ thought: "Delete", done: false, action: { action: "click", element: 2 } }),
				JSON.stringify({ thought: "Done", done: true, action: null, summary: "Deleted" }),
			],
		});
		const harness = makeDeps({ confirm: "approved" });
		const result = await runComputerTask(harness.deps, { task: "delete the item", max_steps: 4 }, ctx, undefined);
		expect(harness.act).toHaveBeenCalledTimes(1);
		expect(result.status).toBe("done");
	});

	function countingCapture(digest: (call: number) => string): {
		readonly capture: ComputerTaskDeps["capture"];
		readonly calls: () => number;
	} {
		let i = 0;
		const capture = vi.fn(async (): Promise<ComputerTaskCapture> => {
			const value: ComputerTaskCapture = {
				text: [
					'capture mode=som app="Safari"',
					"1 interactable element(s):",
					'  #1 button "Continue" @ 10,20 80x24 px',
				].join("\n"),
				image: { data: "aGVsbG8=", mimeType: "image/png" },
				target: { app: "Safari", pid: 101, window_id: 11 },
				digest: digest(i),
			};
			i++;
			return value;
		});
		return { capture, calls: () => i };
	}

	it("stops settle polling early once the screen stabilises", async () => {
		const { ctx } = makeCtx({
			replies: [
				JSON.stringify({ thought: "Click", done: false, action: { action: "click", element: 1 } }),
				JSON.stringify({ thought: "Done", done: true, action: null, summary: "Done" }),
			],
		});
		const { capture, calls } = countingCapture(() => "stable");
		const deps: ComputerTaskDeps = {
			capture,
			act: async () => ({ ok: true, text: "{}", details: { ok: true } }),
			wait: async () => undefined,
			confirm: async () => "approved",
		};
		const result = await runComputerTask(deps, { task: "click", max_steps: 4 }, ctx, undefined);
		expect(result.status).toBe("done");
		// task capture + freshness re-check + settle initial + one matching poll = 4; it does not run to the poll cap
		expect(calls()).toBe(4);
	});

	it("keeps polling while the decision model reports the UI is still loading, then stops at the cap", async () => {
		const { decisions } = fakeDecisions({ riskScore: 0, loading: 0.9, done: (call) => (call === 0 ? 0.1 : 0.9) });
		const { ctx } = makeCtx({
			replies: [
				JSON.stringify({ thought: "Click", done: false, action: { action: "click", element: 1 } }),
				JSON.stringify({ thought: "Done", done: true, action: null, summary: "Done" }),
			],
			decisions,
		});
		const { capture, calls } = countingCapture(() => "stable");
		const deps: ComputerTaskDeps = {
			capture,
			act: async () => ({ ok: true, text: "{}", details: { ok: true } }),
			wait: async () => undefined,
			confirm: async () => "approved",
		};
		const result = await runComputerTask(deps, { task: "click", max_steps: 4 }, ctx, undefined);
		expect(result.status).toBe("done");
		// loading keeps every poll alive up to MAX_SETTLE_POLLS: task + freshness + settle initial + 5 polling captures
		expect(calls()).toBe(8);
	});

	it("bounds settle polling when the screen keeps changing", async () => {
		let i = 0;
		const { ctx } = makeCtx({
			replies: [
				JSON.stringify({ thought: "Click", done: false, action: { action: "click", element: 1 } }),
				JSON.stringify({ thought: "Done", done: true, action: null, summary: "Done" }),
			],
		});
		const { capture, calls } = countingCapture(() => `chg-${i++}`);
		const deps: ComputerTaskDeps = {
			capture,
			act: async () => ({ ok: true, text: "{}", details: { ok: true } }),
			wait: async () => undefined,
			confirm: async () => "approved",
		};
		const result = await runComputerTask(deps, { task: "click", max_steps: 4 }, ctx, undefined);
		expect(result.status).toBe("done");
		// never stabilises: task + freshness + settle initial + MAX_SETTLE_POLLS(6) polling captures = 9, then it stops
		expect(calls()).toBe(9);
	});

	it("classifies a confirmed native control-state change as done", async () => {
		const { ctx } = makeCtx({
			replies: [
				JSON.stringify({
					thought: "Enable it",
					done: false,
					action: { action: "click", element: 1 },
					expect: "the checkbox becomes checked",
				}),
				JSON.stringify({ thought: "Done", done: true, action: null, summary: "Enabled" }),
			],
		});
		const capture = captureSequence(
			[
				'capture mode=som app="Safari"\n1 interactable element(s):\n  #1 checkbox "Enable" @ 10,20 80x24 px [unchecked]',
				'capture mode=som app="Safari"\n1 interactable element(s):\n  #1 checkbox "Enable" @ 10,20 80x24 px [unchecked]',
				'capture mode=som app="Safari"\n1 interactable element(s):\n  #1 checkbox "Enable" @ 10,20 80x24 px [checked]',
			],
			[
				{ app: "Safari", pid: 101, window_id: 11 },
				{ app: "Safari", pid: 101, window_id: 11 },
				{ app: "Safari", pid: 101, window_id: 11 },
			],
		);
		const deps: ComputerTaskDeps = {
			capture,
			act: async () => ({ ok: true, text: "{}", details: { ok: true } }),
			wait: async () => undefined,
			confirm: async () => "approved",
		};
		const result = await runComputerTask(deps, { task: "enable", max_steps: 4 }, ctx, undefined);
		expect(result.status).toBe("done");
		expect(result.history[0]).toMatchObject({
			ok: true,
			outcome: "done",
			verification: "native control state confirms the effect",
		});
	});

	it("classifies an unchanged native control state as unconfirmed", async () => {
		const { ctx } = makeCtx({
			replies: [
				JSON.stringify({
					thought: "Enable it",
					done: false,
					action: { action: "click", element: 1 },
					expect: "the checkbox becomes checked",
				}),
				JSON.stringify({ thought: "Done", done: true, action: null, summary: "Done" }),
			],
		});
		const capture = vi.fn(
			async (): Promise<ComputerTaskCapture> => ({
				text: 'capture mode=som app="Safari"\n1 interactable element(s):\n  #1 checkbox "Enable" @ 10,20 80x24 px [unchecked]',
				image: { data: "aGVsbG8=", mimeType: "image/png" },
				target: { app: "Safari", pid: 101, window_id: 11 },
				digest: "same",
			}),
		);
		const deps: ComputerTaskDeps = {
			capture,
			act: async () => ({ ok: true, text: "{}", details: { ok: true } }),
			wait: async () => undefined,
			confirm: async () => "approved",
		};
		const result = await runComputerTask(deps, { task: "enable", max_steps: 4 }, ctx, undefined);
		expect(result.status).toBe("done");
		expect(result.history[0]).toMatchObject({
			ok: true,
			outcome: "unconfirmed",
			verification: "native control state did not change as expected",
		});
	});

	it("stops as stuck when the same click has no confirmed effect", async () => {
		const reply = JSON.stringify({ thought: "click", done: false, action: { action: "click", element: 1 } });
		const { ctx } = makeCtx({ replies: [reply, reply, reply] });
		const { capture } = countingCapture(() => "same");
		const deps: ComputerTaskDeps = {
			capture,
			act: async () => ({ ok: true, text: "{}", details: { ok: true } }),
			wait: async () => undefined,
			confirm: async () => "approved",
		};
		const result = await runComputerTask(deps, { task: "click", max_steps: 6 }, ctx, undefined);
		expect(result.status).toBe("stuck");
		expect(result.error).toBe("repeated action without a confirmed effect");
		expect(result.steps).toBe(3);
	});

	it("stops as stuck when the same scroll has no confirmed effect", async () => {
		const reply = JSON.stringify({
			thought: "scroll",
			done: false,
			action: { action: "scroll", direction: "down", coordinate: [400, 300] },
		});
		const { ctx } = makeCtx({ replies: [reply, reply, reply] });
		const { capture } = countingCapture(() => "same");
		const deps: ComputerTaskDeps = {
			capture,
			act: async () => ({ ok: true, text: "{}", details: { ok: true } }),
			wait: async () => undefined,
			confirm: async () => "approved",
		};
		const result = await runComputerTask(deps, { task: "scroll", max_steps: 6 }, ctx, undefined);
		expect(result.status).toBe("stuck");
	});

	it("stops as stuck when the same typing has no confirmed effect", async () => {
		const reply = JSON.stringify({ thought: "type", done: false, action: { action: "type", text: "hello" } });
		const { ctx } = makeCtx({ replies: [reply, reply, reply] });
		const { capture } = countingCapture(() => "same");
		const deps: ComputerTaskDeps = {
			capture,
			act: async () => ({ ok: true, text: "{}", details: { ok: true } }),
			wait: async () => undefined,
			confirm: async () => "approved",
		};
		const result = await runComputerTask(deps, { task: "type", max_steps: 6 }, ctx, undefined);
		expect(result.status).toBe("stuck");
	});

	it("does not stall when the screen changes but the effect is unconfirmed", async () => {
		const { ctx } = makeCtx({
			replies: [
				JSON.stringify({ thought: "click", done: false, action: { action: "click", element: 1 } }),
				JSON.stringify({ thought: "done", done: true, action: null, summary: "Done" }),
			],
		});
		let i = 0;
		const { capture } = countingCapture(() => `chg-${i++}`);
		const deps: ComputerTaskDeps = {
			capture,
			act: async () => ({ ok: true, text: "{}", details: { ok: true } }),
			wait: async () => undefined,
			confirm: async () => "approved",
		};
		const result = await runComputerTask(deps, { task: "click", max_steps: 4 }, ctx, undefined);
		expect(result.status).toBe("done");
		expect(result.history[0]).toMatchObject({ outcome: "changed_elsewhere" });
	});

	it("aborts without acting when the run is stopped during confirmation", async () => {
		const controller = new AbortController();
		const { ctx } = makeCtx({
			replies: [JSON.stringify({ thought: "Delete", done: false, action: { action: "click", element: 2 } })],
		});
		const harness = makeDeps();
		const deps: ComputerTaskDeps = {
			...harness.deps,
			confirm: async () => {
				controller.abort();
				return "approved";
			},
		};
		const result = await runComputerTask(deps, { task: "delete", max_steps: 3 }, ctx, controller.signal);
		expect(result.status).toBe("aborted");
		expect(harness.act).not.toHaveBeenCalled();
	});

	it("aborts without acting when the run is stopped during planning", async () => {
		const controller = new AbortController();
		const stopDuringPlan = (): AssistantMessage => {
			controller.abort();
			return assistantMessage("", "aborted");
		};
		const { ctx } = makeCtx({ replies: [stopDuringPlan] });
		const harness = makeDeps();
		const result = await runComputerTask(harness.deps, { task: "x", max_steps: 3 }, ctx, controller.signal);
		expect(result.status).toBe("aborted");
		expect(harness.act).not.toHaveBeenCalled();
	});

	it("aborts after the action when the run is stopped during dispatch", async () => {
		const controller = new AbortController();
		const { ctx } = makeCtx({
			replies: [JSON.stringify({ thought: "click", done: false, action: { action: "click", element: 1 } })],
		});
		const deps: ComputerTaskDeps = {
			capture: async (): Promise<ComputerTaskCapture> => ({
				text: 'capture mode=som app="Safari"\n1 interactable element(s):\n  #1 button "Continue" @ 10,20 80x24 px',
				image: { data: "aGVsbG8=", mimeType: "image/png" },
				target: { app: "Safari", pid: 101, window_id: 11 },
				digest: "d",
			}),
			act: async () => {
				controller.abort();
				return { ok: true, text: "{}", details: { ok: true } };
			},
			wait: async () => undefined,
			confirm: async () => "approved",
		};
		const result = await runComputerTask(deps, { task: "click", max_steps: 3 }, ctx, controller.signal);
		expect(result.status).toBe("aborted");
	});

	it("aborts before acting when the run is stopped during the first capture", async () => {
		const controller = new AbortController();
		const { ctx } = makeCtx({ replies: [] });
		const deps: ComputerTaskDeps = {
			capture: async (): Promise<ComputerTaskCapture> => {
				controller.abort();
				return {
					text: 'capture mode=som app="Safari"\n1 interactable element(s):\n  #1 button "Continue" @ 10,20 80x24 px',
					image: { data: "aGVsbG8=", mimeType: "image/png" },
					target: { app: "Safari", pid: 101, window_id: 11 },
					digest: "d",
				};
			},
			act: async () => ({ ok: true, text: "{}", details: { ok: true } }),
			wait: async () => undefined,
			confirm: async () => "approved",
		};
		const result = await runComputerTask(deps, { task: "click", max_steps: 3 }, ctx, controller.signal);
		expect(result.status).toBe("aborted");
		expect(result.steps).toBe(0);
	});

	function takeoverSignals(
		...samples: Array<TakeoverSignals | undefined>
	): NonNullable<ComputerTaskDeps["sampleTakeoverSignals"]> {
		let i = 0;
		return async () => samples[Math.min(i++, samples.length - 1)];
	}

	it("pauses with a takeover when the front window changes during planning", async () => {
		const { ctx } = makeCtx({
			replies: [JSON.stringify({ thought: "click", done: false, action: { action: "click", element: 1 } })],
		});
		const harness = makeDeps();
		const deps: ComputerTaskDeps = {
			...harness.deps,
			sampleTakeoverSignals: takeoverSignals(
				{ frontWindow: { pid: 101, windowId: 11 } },
				{ frontWindow: { pid: 202, windowId: 22 } },
			),
		};
		const result = await runComputerTask(deps, { task: "click", max_steps: 3 }, ctx, undefined);
		expect(result.status).toBe("takeover");
		expect(harness.act).not.toHaveBeenCalled();
		expect(result.error).toBe("user takeover during planning");
	});

	it("pauses with a takeover when the pointer moves during planning", async () => {
		const { ctx } = makeCtx({
			replies: [JSON.stringify({ thought: "click", done: false, action: { action: "click", element: 1 } })],
		});
		const harness = makeDeps();
		const deps: ComputerTaskDeps = {
			...harness.deps,
			sampleTakeoverSignals: takeoverSignals({ cursor: { x: 0, y: 0 } }, { cursor: { x: 200, y: 0 } }),
		};
		const result = await runComputerTask(deps, { task: "click", max_steps: 3 }, ctx, undefined);
		expect(result.status).toBe("takeover");
		expect(harness.act).not.toHaveBeenCalled();
	});

	it("does not pause when the user signals are unchanged during planning", async () => {
		const { ctx } = makeCtx({
			replies: [
				JSON.stringify({ thought: "click", done: false, action: { action: "click", element: 1 } }),
				JSON.stringify({ thought: "done", done: true, action: null, summary: "Done" }),
			],
		});
		const harness = makeDeps();
		const deps: ComputerTaskDeps = {
			...harness.deps,
			sampleTakeoverSignals: takeoverSignals(
				{ frontWindow: { pid: 101, windowId: 11 }, cursor: { x: 5, y: 5 } },
				{ frontWindow: { pid: 101, windowId: 11 }, cursor: { x: 8, y: 6 } },
			),
		};
		const result = await runComputerTask(deps, { task: "click", max_steps: 4 }, ctx, undefined);
		expect(result.status).toBe("done");
		expect(harness.act).toHaveBeenCalledTimes(1);
	});

	it("proceeds when the driver exposes no takeover signals", async () => {
		const { ctx } = makeCtx({
			replies: [
				JSON.stringify({ thought: "click", done: false, action: { action: "click", element: 1 } }),
				JSON.stringify({ thought: "done", done: true, action: null, summary: "Done" }),
			],
		});
		const harness = makeDeps();
		const result = await runComputerTask(harness.deps, { task: "click", max_steps: 4 }, ctx, undefined);
		expect(result.status).toBe("done");
		expect(harness.act).toHaveBeenCalledTimes(1);
	});
});

describe("takeover detection", () => {
	it("detects a front-window change", () => {
		expect(
			detectTakeover({ frontWindow: { pid: 1, windowId: 1 } }, { frontWindow: { pid: 2, windowId: 1 } }).takeover,
		).toBe(true);
		expect(
			detectTakeover({ frontWindow: { pid: 1, windowId: 1 } }, { frontWindow: { pid: 1, windowId: 2 } }).takeover,
		).toBe(true);
		expect(
			detectTakeover({ frontWindow: { pid: 1, windowId: 1 } }, { frontWindow: { pid: 1, windowId: 1 } }).takeover,
		).toBe(false);
	});

	it("detects pointer movement beyond the jitter threshold", () => {
		expect(detectTakeover({ cursor: { x: 0, y: 0 } }, { cursor: { x: 100, y: 0 } }).takeover).toBe(true);
		expect(detectTakeover({ cursor: { x: 0, y: 0 } }, { cursor: { x: 10, y: 10 } }).takeover).toBe(false);
		expect(detectTakeover({ cursor: { x: 0, y: 0 } }, { cursor: { x: 0, y: 0 } }, 5).takeover).toBe(false);
	});

	it("degrades when either sample or signal is unavailable", () => {
		expect(detectTakeover(undefined, { cursor: { x: 0, y: 0 } }).takeover).toBe(false);
		expect(detectTakeover({ cursor: { x: 0, y: 0 } }, undefined).takeover).toBe(false);
		expect(detectTakeover({ frontWindow: { pid: 1, windowId: 1 } }, { cursor: { x: 100, y: 100 } }).takeover).toBe(
			false,
		);
	});
});

describe("outcome classification helpers", () => {
	it("classifies failed, done, unconfirmed, changed_elsewhere and unchanged", () => {
		expect(
			classifyActionOutcome({
				outcomeOk: false,
				screenChanged: true,
				expectVerified: undefined,
				waitReason: undefined,
			}),
		).toBe("failed");
		expect(
			classifyActionOutcome({ outcomeOk: true, screenChanged: true, expectVerified: true, waitReason: undefined }),
		).toBe("done");
		expect(
			classifyActionOutcome({ outcomeOk: true, screenChanged: true, expectVerified: false, waitReason: undefined }),
		).toBe("unconfirmed");
		expect(
			classifyActionOutcome({
				outcomeOk: true,
				screenChanged: false,
				expectVerified: undefined,
				waitReason: "loading",
			}),
		).toBe("unconfirmed");
		expect(
			classifyActionOutcome({
				outcomeOk: true,
				screenChanged: true,
				expectVerified: undefined,
				waitReason: undefined,
			}),
		).toBe("changed_elsewhere");
		expect(
			classifyActionOutcome({
				outcomeOk: true,
				screenChanged: false,
				expectVerified: undefined,
				waitReason: undefined,
			}),
		).toBe("unchanged");
	});

	it("derives the expected post-state for toggle, tab and menu controls", () => {
		const click: PlannerAction = { action: "click" };
		expect(expectedStateAfter(click, { index: 1, role: "checkbox", label: "x", checked: false })).toEqual({
			field: "checked",
			expected: true,
		});
		expect(expectedStateAfter(click, { index: 1, role: "switch", label: "x", checked: true })).toEqual({
			field: "checked",
			expected: false,
		});
		expect(expectedStateAfter(click, { index: 1, role: "tab", label: "x", selected: false })).toEqual({
			field: "selected",
			expected: true,
		});
		expect(expectedStateAfter(click, { index: 1, role: "menuitem", label: "x", expanded: false })).toEqual({
			field: "expanded",
			expected: true,
		});
		expect(expectedStateAfter(click, { index: 1, role: "button", label: "x" })).toBeUndefined();
		expect(
			expectedStateAfter({ action: "type", text: "x" }, { index: 1, role: "checkbox", label: "x", checked: false }),
		).toBeUndefined();
		expect(expectedStateAfter(click, undefined)).toBeUndefined();
		expect(expectedStateAfter(click, { index: 1, role: "checkbox", label: "x" })).toBeUndefined();
	});

	it("reports whether a control reached its expected state, degrading when state is absent", () => {
		const click: PlannerAction = { action: "click" };
		const before: PlannerElementInfo = { index: 1, role: "checkbox", label: "x", checked: false };
		expect(statePostconditionMet(before, { index: 1, role: "checkbox", label: "x", checked: true }, click)).toBe(
			true,
		);
		expect(statePostconditionMet(before, { index: 1, role: "checkbox", label: "x", checked: false }, click)).toBe(
			false,
		);
		expect(statePostconditionMet(before, undefined, click)).toBeUndefined();
		expect(statePostconditionMet(before, { index: 1, role: "checkbox", label: "x" }, click)).toBeUndefined();
		expect(
			statePostconditionMet(
				{ index: 1, role: "button", label: "x" },
				{ index: 1, role: "button", label: "x" },
				click,
			),
		).toBeUndefined();
	});
});

describe("local fast path integration", () => {
	it("runs a simple scroll task locally without calling the planner", async () => {
		const { ctx, streamSimple } = makeCtx({ replies: [] });
		const harness = makeDeps();
		const result = await runComputerTask(harness.deps, { task: "scroll down", max_steps: 3 }, ctx, undefined);
		expect(streamSimple).not.toHaveBeenCalled();
		expect(result.status).toBe("done");
		expect(result.steps).toBe(1);
		expect(harness.act).toHaveBeenCalledWith({ action: "scroll", direction: "down", amount: 3 });
	});

	it("runs a click on a uniquely-named control locally without calling the planner", async () => {
		const { ctx, streamSimple } = makeCtx({ replies: [] });
		const harness = makeDeps();
		const result = await runComputerTask(harness.deps, { task: "click continue", max_steps: 3 }, ctx, undefined);
		expect(streamSimple).not.toHaveBeenCalled();
		expect(result.status).toBe("done");
		expect(harness.act).toHaveBeenCalledWith({ action: "click", element: 1 });
	});

	it("runs a simple key press locally without calling the planner", async () => {
		const { ctx, streamSimple } = makeCtx({ replies: [] });
		const harness = makeDeps();
		const result = await runComputerTask(harness.deps, { task: "press enter", max_steps: 3 }, ctx, undefined);
		expect(streamSimple).not.toHaveBeenCalled();
		expect(result.status).toBe("done");
		expect(harness.act).toHaveBeenCalledWith({ action: "key", keys: "return" });
	});

	it("falls back to the planner for a conversational task", async () => {
		const { ctx, streamSimple } = makeCtx({
			replies: [JSON.stringify({ thought: "done", done: true, action: null, summary: "Nothing to do" })],
		});
		const harness = makeDeps();
		const result = await runComputerTask(
			harness.deps,
			{ task: "write a report about the screen", max_steps: 3 },
			ctx,
			undefined,
		);
		expect(streamSimple).toHaveBeenCalledTimes(1);
		expect(result.status).toBe("done");
	});

	it("falls back to the planner when the named control is ambiguous", async () => {
		const { ctx, streamSimple } = makeCtx({
			replies: [
				JSON.stringify({ thought: "click", done: false, action: { action: "click", element: 1 } }),
				JSON.stringify({ thought: "done", done: true, action: null, summary: "Done" }),
			],
		});
		let call = 0;
		const capture = vi.fn(async (): Promise<ComputerTaskCapture> => {
			call++;
			return {
				text: [
					'capture mode=som app="Safari"',
					"2 interactable element(s):",
					'  #1 button "Next" @ 10,20 80x24 px',
					'  #2 button "Next" @ 10,50 80x24 px',
				].join("\n"),
				image: { data: "aGVsbG8=", mimeType: "image/png" },
				target: { app: "Safari", pid: 101, window_id: 11 },
				digest: `d-${call}`,
			};
		});
		const deps: ComputerTaskDeps = {
			capture,
			act: async () => ({ ok: true, text: "{}", details: { ok: true } }),
			wait: async () => undefined,
			confirm: async () => "approved",
		};
		const result = await runComputerTask(deps, { task: "click next", max_steps: 3 }, ctx, undefined);
		expect(streamSimple).toHaveBeenCalled();
		expect(result.status).toBe("done");
	});
});

describe("learn_recipe capture", () => {
	const clickThenDone = [
		JSON.stringify({ thought: "click continue", done: false, action: { action: "click", element: 1 } }),
		JSON.stringify({ thought: "done", done: true, action: null, summary: "Done" }),
	];

	it("captures a successful run into a sanitized draft and saves it on approval", async () => {
		const { ctx } = makeCtx({ replies: clickThenDone });
		const harness = makeDeps();
		const saveRecipe = vi.fn(async () => "/proj/.a-coder-cli/recipes/proceed-to-the-next-page.js");
		const result = await runComputerTask(
			{ ...harness.deps, saveRecipe },
			{ task: "proceed to the next page", max_steps: 3, learn_recipe: true },
			ctx,
			undefined,
		);
		expect(result.status).toBe("done");
		expect(result.recipeSaveStatus).toBe("saved");
		expect(result.recipeName).toBe("proceed-to-the-next-page");
		expect(result.recipePath).toBe("/proj/.a-coder-cli/recipes/proceed-to-the-next-page.js");
		// The control is recorded by label, never the capture-specific element index.
		expect(result.recipeDraft).toContain('byLabel(snap, "Continue", "button")');
		expect(result.recipeDraft).not.toMatch(/element:\s*\d/);
		expect(result.recipeDraft).toContain('app: "Safari"');
		expect(saveRecipe).toHaveBeenCalledTimes(1);
		const [name, code] = saveRecipe.mock.calls[0] as unknown as readonly [string, string];
		expect(name).toBe("proceed-to-the-next-page");
		expect(code).toBe(result.recipeDraft);
	});

	it("leaves the draft in the result but does not save when the user declines", async () => {
		const { ctx } = makeCtx({ replies: clickThenDone });
		const harness = makeDeps({ confirm: "declined" });
		const saveRecipe = vi.fn(async () => "/path.js");
		const result = await runComputerTask(
			{ ...harness.deps, saveRecipe },
			{ task: "proceed to the next page", max_steps: 3, learn_recipe: true },
			ctx,
			undefined,
		);
		expect(result.status).toBe("done");
		expect(result.recipeSaveStatus).toBe("declined");
		expect(result.recipeDraft).toContain("byLabel");
		expect(saveRecipe).not.toHaveBeenCalled();
	});

	it("reports no_draft when the task completed without recording any action", async () => {
		const { ctx } = makeCtx({
			replies: [JSON.stringify({ thought: "already done", done: true, action: null, summary: "Nothing to do" })],
		});
		const harness = makeDeps();
		const saveRecipe = vi.fn(async () => "/path.js");
		const result = await runComputerTask(
			{ ...harness.deps, saveRecipe },
			{ task: "check the status", max_steps: 3, learn_recipe: true },
			ctx,
			undefined,
		);
		expect(result.status).toBe("done");
		expect(result.recipeSaveStatus).toBe("no_draft");
		expect(result.recipeDraft).toBeUndefined();
		expect(harness.confirm).not.toHaveBeenCalled();
		expect(saveRecipe).not.toHaveBeenCalled();
	});

	it("reports unavailable when there is no way to save the draft", async () => {
		const { ctx } = makeCtx({ replies: clickThenDone });
		const harness = makeDeps();
		// No saveRecipe dep: the draft is surfaced for manual saving, never auto-written.
		const result = await runComputerTask(
			harness.deps,
			{ task: "proceed to the next page", max_steps: 3, learn_recipe: true },
			ctx,
			undefined,
		);
		expect(result.recipeSaveStatus).toBe("unavailable");
		expect(result.recipeDraft).toContain("byLabel");
	});

	it("does not capture a draft when learn_recipe is not requested", async () => {
		const { ctx } = makeCtx({ replies: clickThenDone });
		const harness = makeDeps();
		const saveRecipe = vi.fn(async () => "/path.js");
		const result = await runComputerTask(
			{ ...harness.deps, saveRecipe },
			{ task: "proceed to the next page", max_steps: 3 },
			ctx,
			undefined,
		);
		expect(result.status).toBe("done");
		expect(result.recipeSaveStatus).toBeUndefined();
		expect(result.recipeDraft).toBeUndefined();
		expect(saveRecipe).not.toHaveBeenCalled();
	});
});

describe("stale-plan freshness gate", () => {
	const screenA = [
		'capture mode=som app="Safari"',
		"1 interactable element(s):",
		'  #1 button "Continue" @ 10,20 80x24 px',
	].join("\n");
	const screenB = [
		'capture mode=som app="Safari"',
		"1 interactable element(s):",
		'  #1 button "Allow" @ 10,20 80x24 px',
	].join("\n");

	function captureFrom(texts: readonly string[]) {
		let call = 0;
		const capture = vi.fn(async (): Promise<ComputerTaskCapture> => {
			const text = texts[Math.min(call, texts.length - 1)] ?? screenA;
			call++;
			return {
				text,
				image: { data: "aGVsbG8=", mimeType: "image/png" },
				target: { app: "Safari", pid: 101, window_id: 11 },
				digest: `digest-${call}`,
			};
		});
		const act = vi.fn(async (action: PlannerAction) => ({
			ok: true,
			text: JSON.stringify({ ok: true, action: action.action, message: `ran ${action.action}` }),
			details: { ok: true, action: action.action, message: `ran ${action.action}` },
		}));
		const deps: ComputerTaskDeps = {
			capture,
			act,
			wait: async () => undefined,
			confirm: async () => "approved",
		};
		return { capture, act, deps };
	}

	it("re-plans instead of posting when the screen changes while the planner is thinking", async () => {
		const { ctx, streamSimple } = makeCtx({
			replies: [
				JSON.stringify({ thought: "click continue", done: false, action: { action: "click", element: 1 } }),
				JSON.stringify({ thought: "done", done: true, action: null, summary: "Done" }),
			],
		});
		const harness = captureFrom([screenA, screenB]);
		const result = await runComputerTask(
			harness.deps,
			{ task: "proceed to the next page", max_steps: 4 },
			ctx,
			undefined,
		);
		expect(result.status).toBe("done");
		expect(harness.act).not.toHaveBeenCalled();
		expect(streamSimple).toHaveBeenCalledTimes(2);
		expect(result.history.some((entry) => entry.verification === "stale_plan" && entry.ok === false)).toBe(true);
	});

	it("fails closed as stuck when the screen keeps changing while planning", async () => {
		const { ctx } = makeCtx({
			replies: [JSON.stringify({ thought: "click continue", done: false, action: { action: "click", element: 1 } })],
		});
		let call = 0;
		const capture = vi.fn(async (): Promise<ComputerTaskCapture> => {
			call++;
			return {
				text: `capture mode=som app="Safari"\n  #1 button "Control ${call}" @ 10,20 80x24 px`,
				image: { data: "aGVsbG8=", mimeType: "image/png" },
				target: { app: "Safari", pid: 101, window_id: 11 },
				digest: `d-${call}`,
			};
		});
		const act = vi.fn(async () => ({ ok: true, text: "{}", details: { ok: true } }));
		const deps: ComputerTaskDeps = {
			capture,
			act,
			wait: async () => undefined,
			confirm: async () => "approved",
		};
		const result = await runComputerTask(deps, { task: "proceed to the next page", max_steps: 10 }, ctx, undefined);
		expect(result.ok).toBe(false);
		expect(result.status).toBe("stuck");
		expect(result.error).toBe("screen changed repeatedly while planning");
		expect(act).not.toHaveBeenCalled();
	});

	it("does not mark a plan stale when the screen is unchanged", async () => {
		const { ctx } = makeCtx({
			replies: [
				JSON.stringify({ thought: "click continue", done: false, action: { action: "click", element: 1 } }),
				JSON.stringify({ thought: "done", done: true, action: null, summary: "Done" }),
			],
		});
		const harness = captureFrom([screenA, screenA]);
		const result = await runComputerTask(
			harness.deps,
			{ task: "proceed to the next page", max_steps: 4 },
			ctx,
			undefined,
		);
		expect(result.status).toBe("done");
		expect(harness.act).toHaveBeenCalledTimes(1);
		expect(result.history.some((entry) => entry.verification === "stale_plan")).toBe(false);
	});
});
