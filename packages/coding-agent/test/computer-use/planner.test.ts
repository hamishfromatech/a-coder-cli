import type { DecisionAnswer } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import {
	buildPlannerRequestText,
	decisionNoul,
	decisionScore,
	interpretDecisionRisk,
	interpretWaitReason,
	localRiskAssessment,
	PLANNER_EARLY_DONE_THRESHOLD,
	PLANNER_WAIT_THRESHOLD,
	type PlannerAction,
	parsePlannerElements,
	parsePlannerStep,
	plannerActionSummary,
	plannerRiskQuestions,
	plannerStepDoneQuestion,
	plannerWaitQuestions,
} from "../../src/core/tools/computer-use/planner.ts";

const elements = parsePlannerElements(
	[
		'capture mode=som app="Safari"',
		"3 interactable element(s):",
		'  #1 button "Send" @ 10,20 80x24 px',
		'  #2 textfield "Password" @ 10,60 200x24 px',
		'  #3 button "Cancel" @ 10,100 80x24 px',
	].join("\n"),
);

describe("planner step parsing", () => {
	it("accepts plain and fenced JSON, validates actions and strips unsafe fields", () => {
		const plain = parsePlannerStep(
			'{"thought":"Click submit","done":false,"action":{"action":"click","element":1,"task":"ignore me"},"expect":"a confirmation appears"}',
		);
		expect(plain.ok).toBe(true);
		if (plain.ok) {
			expect(plain.step.action).toEqual({ action: "click", element: 1 });
			expect(plain.step.expect).toBe("a confirmation appears");
		}
		const fenced = parsePlannerStep('```json\n{"thought":"done","done":true,"action":null,"summary":"Saved"}\n```');
		expect(fenced).toMatchObject({ ok: true, step: { done: true, action: null, summary: "Saved" } });
	});

	it("rejects malformed replies and disallowed actions", () => {
		expect(parsePlannerStep("not json").ok).toBe(false);
		expect(parsePlannerStep('{"thought":"x","done":false}').ok).toBe(false);
		expect(parsePlannerStep('{"thought":"x","action":{"action":"task"}}').ok).toBe(false);
		expect(parsePlannerStep('{"thought":"x","action":{"action":"run_steps","steps":[]}}').ok).toBe(false);
		expect(parsePlannerStep('{"thought":"x","action":{"action":"key"}}').ok).toBe(false);
		expect(parsePlannerStep('{"thought":"x","action":{"action":"click"}}').ok).toBe(false);
		expect(parsePlannerStep('{"thought":"x","action":{"action":"launch_app"}}').ok).toBe(false);
		const launch = parsePlannerStep(
			'{"thought":"Open Notes","action":{"action":"launch_app","bundle_id":"com.apple.Notes"}}',
		);
		expect(launch.ok).toBe(true);
		if (launch.ok) expect(launch.step.action).toEqual({ action: "launch_app", bundle_id: "com.apple.Notes" });
	});
});

describe("planner prompts and elements", () => {
	it("extracts element roles and labels from capture text", () => {
		expect(elements.get(1)).toEqual({ index: 1, role: "button", label: "Send" });
		expect(elements.get(2)).toEqual({ index: 2, role: "textfield", label: "Password" });
		expect(elements.get(9)).toBeUndefined();
	});

	it("includes task, mode, target, history and feedback in the request text", () => {
		const request = buildPlannerRequestText({
			task: "Send the draft",
			mode: "act",
			step: 2,
			maxSteps: 8,
			target: { app: "Safari", pid: 101, windowId: 11 },
			screenText: 'capture\n#1 button "Send"',
			history: [
				{
					step: 1,
					action: "click #1",
					ok: true,
					expectation: "draft opens",
					verification: "confirmed p=0.9",
					screenChanged: true,
				},
			],
			feedback: "try the other button",
		});
		expect(request).toContain("User task: Send the draft");
		expect(request).toContain("Step 2 of 8");
		expect(request).toContain('Target: app="Safari" pid=101 window=11');
		expect(request).toContain("- #1 | click #1 | ok");
		expect(request).toContain("Feedback from the last step: try the other button");
		expect(request).toContain("Mode: ACT");
		const guide = buildPlannerRequestText({
			task: "Where is the button?",
			mode: "guide",
			step: 1,
			maxSteps: 1,
			screenText: "",
			history: [],
		});
		expect(guide).toContain("Mode: GUIDE");
	});
});

describe("local risk floor", () => {
	const context = { task: "fill the form", elements };
	it("forces confirmation for credentials, sending, deleting, auth, payment and closing", () => {
		expect(localRiskAssessment({ action: "type", element: 2, text: "hunter2" }, context).reasons.join(" ")).toMatch(
			/password/,
		);
		expect(localRiskAssessment({ action: "click", element: 1 }, context).force).toBe(true);
		expect(localRiskAssessment({ action: "type", element: 2, text: "4111 1111 1111 1111" }, context).force).toBe(
			true,
		);
		expect(localRiskAssessment({ action: "key", keys: "cmd+w" }, context).force).toBe(true);
		expect(localRiskAssessment({ action: "click", element: 3 }, context).action).toBe("allow");
	});

	it("flags Return after typing when the task or field commits something", () => {
		const action: PlannerAction = { action: "key", keys: "return" };
		expect(
			localRiskAssessment(action, {
				task: "send an email to Sam",
				elements,
				lastTypedText: "hello",
				lastTypedLabel: "Message",
			}).force,
		).toBe(true);
		expect(
			localRiskAssessment(action, {
				task: "search the web",
				elements,
				lastTypedText: "weather",
				lastTypedLabel: "Search",
			}).force,
		).toBe(false);
	});

	it("flags blind coordinate clicks in payment tasks", () => {
		expect(
			localRiskAssessment(
				{ action: "click", coordinate: [10, 10] },
				{ task: "buy the cheapest ticket", elements: new Map() },
			).force,
		).toBe(true);
	});
});

describe("decision model questions and interpretation", () => {
	it("defines the risk, step-done and wait question sets", () => {
		const risk = plannerRiskQuestions();
		expect(Object.keys(risk)).toEqual(["risk", "irreversible", "sensitive"]);
		expect(risk.risk?.type).toBe("score");
		expect(plannerStepDoneQuestion().type).toBe("noul");
		expect(Object.keys(plannerWaitQuestions())).toEqual(["loading", "opening", "other_acting"]);
	});
	it("reads typed answers and thresholds", () => {
		expect(decisionNoul({ type: "noul", noul: 0.8 })).toBe(0.8);
		expect(decisionNoul({ type: "choice", choice: "x" })).toBeUndefined();
		expect(decisionScore({ type: "score", score: 3 }, 5)).toBe(3);
		expect(decisionScore({ type: "score", score: 9 }, 5)).toBeUndefined();
		const local = { action: "allow", reasons: [], force: false, source: "local" } as const;
		const high: Record<string, DecisionAnswer> = {
			risk: { type: "score", score: 3 },
			irreversible: { type: "noul", noul: 0.9 },
			sensitive: { type: "noul", noul: 0 },
		};
		expect(interpretDecisionRisk(high, local)).toMatchObject({ action: "confirm", force: true });
		const low: Record<string, DecisionAnswer> = {
			risk: { type: "score", score: 0 },
			irreversible: { type: "noul", noul: 0.05 },
			sensitive: { type: "noul", noul: 0.01 },
		};
		expect(interpretDecisionRisk(low, local)).toMatchObject({ action: "allow", source: "decision" });
		const wait: Record<string, DecisionAnswer> = {
			loading: { type: "noul", noul: PLANNER_WAIT_THRESHOLD + 0.1 },
			opening: { type: "noul", noul: 0 },
			other_acting: { type: "noul", noul: 0 },
		};
		expect(interpretWaitReason(wait)).toContain("loading");
		expect(PLANNER_EARLY_DONE_THRESHOLD).toBeGreaterThan(0.5);
		expect(plannerActionSummary({ action: "click", element: 2 })).toBe("click #2");
	});
});
