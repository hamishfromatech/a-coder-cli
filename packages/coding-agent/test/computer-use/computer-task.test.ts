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
	runComputerTask,
} from "../../src/core/tools/computer-use/computer-task.ts";
import type { PlannerAction } from "../../src/core/tools/computer-use/planner.ts";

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
		expect(harness.confirm).toHaveBeenCalledWith(
			"Confirm desktop action",
			expect.stringContaining("Delete/Remove-style control"),
		);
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
});
