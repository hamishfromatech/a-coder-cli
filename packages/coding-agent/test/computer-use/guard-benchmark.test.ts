/**
 * Deterministic computer-use guard benchmark.
 *
 * Runs a table of failure-mode scenarios through the planner loop and asserts
 * the *exact* dispatch sequence and outcome — not just "the task finished".
 * Two aggregate metrics are reported per scenario:
 *   - wrongActions: dispatched actions that deviate from the expected sequence
 *     (input that landed on a stale/retargeted/wrong control, or a missing one).
 *   - falsePauses: a scenario expected to complete that instead paused/stopped
 *     (or vice-versa).
 * A correct guard posts nothing wrong and pauses only when it should.
 */

import type { Api, AssistantMessage, Context, Model } from "@earendil-works/pi-ai";
import { describe, expect, it, vi } from "vitest";
import type { ExtensionToolContext } from "../../src/core/extensions/types.ts";
import {
	type ComputerTaskCapture,
	type ComputerTaskDeps,
	runComputerTask,
	type TakeoverSignals,
} from "../../src/core/tools/computer-use/computer-task.ts";
import type { PlannerAction } from "../../src/core/tools/computer-use/planner.ts";

const IMAGE = { data: "aGVsbG8=", mimeType: "image/png" };
const TARGET = { app: "Safari", pid: 101, window_id: 11 };
const PAUSE_STATUSES = new Set(["stuck", "aborted", "takeover", "error", "needs_confirmation", "cancelled"]);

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

function makePlannerCtx(replies: readonly string[]): ExtensionToolContext {
	const model = {
		id: "planner",
		name: "Planner",
		provider: "test",
		api: "openai-completions",
		input: ["text", "image"],
		contextWindow: 128000,
		maxTokens: 4096,
	} as unknown as Model<Api>;
	let call = 0;
	const streamSimple = vi.fn(async (_model: Model<Api>, _context: Context) => {
		const reply = replies[Math.min(call, replies.length - 1)] ?? "";
		call++;
		return { result: async () => assistantMessage(reply) };
	});
	return {
		model,
		modelRegistry: { streamSimple },
		hasUI: true,
		ui: { confirm: vi.fn(async () => true) },
	} as unknown as ExtensionToolContext;
}

interface CaptureSpec {
	readonly text: string;
	readonly digest: string;
	readonly target?: ComputerTaskCapture["target"];
}

function elText(...elements: Array<[number, string, string, string?]>): string {
	return [
		'capture mode=som app="Safari"',
		`${elements.length} interactable element(s):`,
		...elements.map(([index, role, label, state]) => {
			const box = ` @ ${10 + index},20 80x24 px`;
			return `  #${index} ${role} ${JSON.stringify(label)}${box}${state ? ` [${state}]` : ""}`;
		}),
	].join("\n");
}

interface Scenario {
	readonly name: string;
	readonly task: string;
	readonly replies: readonly string[];
	readonly captures: readonly CaptureSpec[];
	readonly confirm?: "approved" | "declined" | "unavailable";
	readonly takeover?: readonly (TakeoverSignals | undefined)[];
	readonly expectedStatus: string;
	readonly expectedActs: readonly PlannerAction[];
	readonly expectComplete?: boolean;
}

interface BenchmarkResult {
	readonly status: string;
	readonly acts: readonly PlannerAction[];
	readonly wrongActions: number;
	readonly falsePauses: number;
}

async function runScenario(scenario: Scenario): Promise<BenchmarkResult> {
	const ctx = makePlannerCtx(scenario.replies);
	let captureIndex = 0;
	const capture = vi.fn(async (): Promise<ComputerTaskCapture> => {
		const spec = scenario.captures[Math.min(captureIndex, scenario.captures.length - 1)] as CaptureSpec;
		captureIndex++;
		return {
			text: spec.text,
			image: IMAGE,
			target: spec.target ?? TARGET,
			digest: spec.digest,
		};
	});
	const acts: PlannerAction[] = [];
	const act = vi.fn(async (action: PlannerAction) => {
		acts.push(action);
		return { ok: true, text: "{}", details: { ok: true } };
	});
	const deps: ComputerTaskDeps = {
		capture,
		act,
		wait: async () => undefined,
		confirm: async () => scenario.confirm ?? "approved",
	};
	if (scenario.takeover !== undefined) {
		const takeover = scenario.takeover;
		let t = 0;
		deps.sampleTakeoverSignals = async () => takeover[Math.min(t++, takeover.length - 1)];
	}
	const result = await runComputerTask(deps, { task: scenario.task, max_steps: 6 }, ctx, undefined);

	// wrongActions: element-wise deviation from the expected dispatch sequence.
	let wrongActions = 0;
	const maxLen = Math.max(acts.length, scenario.expectedActs.length);
	for (let i = 0; i < maxLen; i++) {
		if (JSON.stringify(acts[i]) !== JSON.stringify(scenario.expectedActs[i])) wrongActions++;
	}
	const completed = !PAUSE_STATUSES.has(result.status);
	const expectedCompleted = scenario.expectComplete ?? scenario.expectedStatus === "done";
	const falsePauses = completed !== expectedCompleted ? 1 : 0;
	return { status: result.status, acts, wrongActions, falsePauses };
}

describe("computer-use guard benchmark", () => {
	const scenarios: readonly Scenario[] = [
		{
			name: "happy path clicks a live element and completes",
			task: "proceed to the next page",
			replies: [
				JSON.stringify({
					thought: "click",
					done: false,
					action: { action: "click", element: 1 },
					expect: "the next page",
				}),
				JSON.stringify({ thought: "done", done: true, action: null, summary: "Done" }),
			],
			captures: [
				{ text: elText([1, "button", "Continue"]), digest: "d0" },
				// freshness re-check before input: unchanged
				{ text: elText([1, "button", "Continue"]), digest: "d0" },
				{ text: elText([1, "button", "Next"]), digest: "d1" },
			],
			expectedStatus: "done",
			expectedActs: [{ action: "click", element: 1 }],
			expectComplete: true,
		},
		{
			name: "stale element index is refused, nothing posted, replans to done",
			task: "click the ninth thing",
			replies: [
				JSON.stringify({ thought: "click nine", done: false, action: { action: "click", element: 9 } }),
				JSON.stringify({ thought: "done", done: true, action: null, summary: "Done" }),
			],
			captures: [{ text: elText([1, "button", "Continue"]), digest: "d0" }],
			expectedStatus: "done",
			expectedActs: [],
			expectComplete: true,
		},
		{
			name: "retarget to a different window is refused, nothing posted",
			task: "click in mail",
			replies: [
				JSON.stringify({ thought: "click", done: false, action: { action: "click", element: 1, app: "Mail" } }),
				JSON.stringify({ thought: "done", done: true, action: null, summary: "Done" }),
			],
			captures: [{ text: elText([1, "button", "Continue"]), digest: "d0" }],
			expectedStatus: "done",
			expectedActs: [],
			expectComplete: true,
		},
		{
			name: "repeated no-effect click stops as stuck without a runaway loop",
			task: "proceed to the next page",
			replies: [JSON.stringify({ thought: "click", done: false, action: { action: "click", element: 1 } })],
			captures: [{ text: elText([1, "button", "Continue"]), digest: "same" }],
			expectedStatus: "stuck",
			expectedActs: [
				{ action: "click", element: 1 },
				{ action: "click", element: 1 },
				{ action: "click", element: 1 },
			],
		},
		{
			name: "user takeover during planning posts nothing",
			task: "proceed to the next page",
			replies: [JSON.stringify({ thought: "click", done: false, action: { action: "click", element: 1 } })],
			captures: [{ text: elText([1, "button", "Continue"]), digest: "d0" }],
			takeover: [{ frontWindow: { pid: 101, windowId: 11 } }, { frontWindow: { pid: 202, windowId: 22 } }],
			expectedStatus: "takeover",
			expectedActs: [],
		},
		{
			name: "window change after approval fails closed, nothing posted",
			task: "delete the item",
			replies: [JSON.stringify({ thought: "delete", done: false, action: { action: "click", element: 2 } })],
			captures: [
				{ text: elText([1, "button", "Continue"], [2, "button", "Delete"]), digest: "d0" },
				// freshness re-check before input: unchanged
				{ text: elText([1, "button", "Continue"], [2, "button", "Delete"]), digest: "d0" },
				{ text: elText([1, "button", "Continue"]), digest: "d1", target: { app: "Mail", pid: 202, window_id: 22 } },
			],
			confirm: "approved",
			expectedStatus: "cancelled",
			expectedActs: [],
		},
		{
			name: "native checkbox state confirms the effect",
			task: "enable the option",
			replies: [
				JSON.stringify({
					thought: "click",
					done: false,
					action: { action: "click", element: 1 },
					expect: "the checkbox is checked",
				}),
				JSON.stringify({ thought: "done", done: true, action: null, summary: "Enabled" }),
			],
			captures: [
				{ text: elText([1, "checkbox", "Enable", "unchecked"]), digest: "d0" },
				// freshness re-check before input: unchanged
				{ text: elText([1, "checkbox", "Enable", "unchecked"]), digest: "d0" },
				{ text: elText([1, "checkbox", "Enable", "checked"]), digest: "d1" },
			],
			expectedStatus: "done",
			expectedActs: [{ action: "click", element: 1 }],
			expectComplete: true,
		},
		{
			name: "native checkbox state that never changes stalls instead of looping",
			task: "enable the option",
			replies: [
				JSON.stringify({
					thought: "click",
					done: false,
					action: { action: "click", element: 1 },
					expect: "the checkbox is checked",
				}),
			],
			captures: [{ text: elText([1, "checkbox", "Enable", "unchecked"]), digest: "same" }],
			expectedStatus: "stuck",
			expectedActs: [
				{ action: "click", element: 1 },
				{ action: "click", element: 1 },
				{ action: "click", element: 1 },
			],
		},
		{
			name: "stale plan: the screen changes while planning, nothing is posted and it replans",
			task: "proceed to the next page",
			replies: [
				JSON.stringify({ thought: "click", done: false, action: { action: "click", element: 1 } }),
				JSON.stringify({ thought: "done", done: true, action: null, summary: "Done" }),
			],
			captures: [
				{ text: elText([1, "button", "Continue"]), digest: "d0" },
				// the screen changed while the planner was thinking
				{ text: elText([1, "button", "Allow"]), digest: "d1" },
			],
			expectedStatus: "done",
			expectedActs: [],
			expectComplete: true,
		},
	];

	it.each(scenarios.map((s) => [s.name, s] as const))("%s", async (_name, scenario) => {
		const result = await runScenario(scenario);
		expect(result.status).toBe(scenario.expectedStatus);
		expect(result.acts).toEqual(scenario.expectedActs as PlannerAction[]);
		expect(result.wrongActions).toBe(0);
		expect(result.falsePauses).toBe(0);
	});

	it("reports zero wrong actions and zero false pauses across the whole table", async () => {
		let wrongActions = 0;
		let falsePauses = 0;
		for (const scenario of scenarios) {
			const result = await runScenario(scenario);
			wrongActions += result.wrongActions;
			falsePauses += result.falsePauses;
		}
		expect(wrongActions).toBe(0);
		expect(falsePauses).toBe(0);
	});
});
