import { describe, expect, it } from "vitest";
import {
	ActionGuard,
	type GuardAction,
	type GuardElement,
	GuardEpoch,
	type GuardObservation,
	isMutatingAction,
	verifyAction,
} from "../../src/core/tools/computer-use/guard.ts";

function element(index: number, token: string | null = `tok-${index}`): GuardElement {
	return { index, role: "button", label: `Button ${index}`, token };
}

function observation(overrides: Partial<GuardObservation> = {}): GuardObservation {
	return {
		id: 1,
		epoch: 0,
		target: { app: "Safari", pid: 101, windowId: 11 },
		elements: new Map<number, GuardElement>([
			[1, element(1)],
			[2, element(2, null)],
		]),
		captureId: "cap-1",
		treeRevision: 5,
		digest: "abc",
		...overrides,
	};
}

function guardWith(obs: GuardObservation): ActionGuard {
	const guard = new ActionGuard();
	// Force the recorded observation to match the fixture exactly.
	guard.capture({
		target: obs.target,
		elements: obs.elements,
		captureId: obs.captureId,
		treeRevision: obs.treeRevision,
		digest: obs.digest,
	});
	return guard;
}

describe("GuardEpoch", () => {
	it("starts at zero and bumps monotonically", () => {
		const epoch = new GuardEpoch();
		expect(epoch.current).toBe(0);
		expect(epoch.bump()).toBe(1);
		expect(epoch.bump()).toBe(2);
		expect(epoch.current).toBe(2);
	});

	it("tracks currency", () => {
		const epoch = new GuardEpoch();
		expect(epoch.isCurrent(0)).toBe(true);
		epoch.bump();
		expect(epoch.isCurrent(0)).toBe(false);
		expect(epoch.isCurrent(1)).toBe(true);
	});
});

describe("isMutatingAction", () => {
	it("classifies read-only vs mutating", () => {
		expect(isMutatingAction("capture")).toBe(false);
		expect(isMutatingAction("zoom")).toBe(false);
		expect(isMutatingAction("wait")).toBe(false);
		expect(isMutatingAction("list_apps")).toBe(false);
		expect(isMutatingAction("doctor")).toBe(false);
		expect(isMutatingAction("click")).toBe(true);
		expect(isMutatingAction("type")).toBe(true);
		expect(isMutatingAction("focus_app")).toBe(true);
		expect(isMutatingAction("run_steps")).toBe(true);
	});
});

describe("ActionGuard capture/invalidate", () => {
	it("assigns increasing generation ids and stamps the live epoch", () => {
		const guard = new ActionGuard();
		const first = guard.capture({
			target: null,
			elements: new Map(),
			captureId: null,
			treeRevision: null,
			digest: "a",
		});
		const second = guard.capture({
			target: null,
			elements: new Map(),
			captureId: null,
			treeRevision: null,
			digest: "b",
		});
		expect(first.id).toBe(1);
		expect(second.id).toBe(2);
		expect(first.epoch).toBe(0);
		expect(guard.current?.id).toBe(2);
	});

	it("invalidate bumps the epoch and drops the current observation", () => {
		const guard = guardWith(observation());
		expect(guard.current?.id).toBe(1);
		guard.invalidate();
		expect(guard.epoch.current).toBe(1);
		expect(guard.current).toBeNull();
	});
});

describe("verifyAction — read-only and schema", () => {
	it("admits read-only actions with no observation at all", () => {
		for (const name of ["capture", "zoom", "wait", "list_apps", "list_windows", "doctor"]) {
			const verdict = verifyAction({ observation: null, epoch: 0, action: { action: name } });
			expect(verdict.ok).toBe(true);
		}
	});

	it("refuses a missing or blank action name", () => {
		expect(verifyAction({ observation: null, epoch: 0, action: { action: "" } }).code).toBe("malformed_action");
		expect(verifyAction({ observation: null, epoch: 0, action: {} as GuardAction }).code).toBe("malformed_action");
	});

	it("refuses an unknown action name", () => {
		const verdict = verifyAction({ observation: observation(), epoch: 0, action: { action: "teleport" } });
		expect(verdict).toMatchObject({ ok: false, code: "unknown_action" });
	});

	it("refuses malformed positional fields", () => {
		const obs = observation();
		expect(verifyAction({ observation: obs, epoch: 0, action: { action: "click", element: 0 } }).code).toBe(
			"malformed_action",
		);
		expect(verifyAction({ observation: obs, epoch: 0, action: { action: "click", element: 1.5 } }).code).toBe(
			"malformed_action",
		);
		expect(verifyAction({ observation: obs, epoch: 0, action: { action: "click", coordinate: [1] } }).code).toBe(
			"malformed_action",
		);
		expect(verifyAction({ observation: obs, epoch: 0, action: { action: "click", coordinate: [1, "x"] } }).code).toBe(
			"malformed_action",
		);
		expect(verifyAction({ observation: obs, epoch: 0, action: { action: "click", pid: -3 } }).code).toBe(
			"malformed_action",
		);
	});
});

describe("verifyAction — observation binding", () => {
	it("refuses a mutating action with no observation", () => {
		const verdict = verifyAction({ observation: null, epoch: 0, action: { action: "click", element: 1 } });
		expect(verdict).toMatchObject({ ok: false, code: "no_observation" });
	});

	it("refuses when the observation epoch is stale", () => {
		const obs = observation({ epoch: 0 });
		const verdict = verifyAction({ observation: obs, epoch: 1, action: { action: "click", element: 1 } });
		expect(verdict).toMatchObject({ ok: false, code: "epoch_stale" });
	});

	it("refuses a bound observation superseded by a newer current one", () => {
		const bound = observation({ id: 1 });
		const current = observation({ id: 2 });
		const verdict = verifyAction({ observation: current, epoch: 0, action: { action: "click", element: 1 }, bound });
		expect(verdict).toMatchObject({ ok: false, code: "observation_superseded" });
	});

	it("admits a bound observation that is still current", () => {
		const current = observation({ id: 2 });
		const verdict = verifyAction({
			observation: current,
			epoch: 0,
			action: { action: "click", element: 1 },
			bound: current,
		});
		expect(verdict.ok).toBe(true);
	});
});

describe("verifyAction — target conflicts", () => {
	it("refuses an app name that does not match the captured window", () => {
		const verdict = verifyAction({
			observation: observation(),
			epoch: 0,
			action: { action: "type", app: "Mail", text: "hi" },
		});
		expect(verdict).toMatchObject({ ok: false, code: "target_changed" });
	});

	it("admits a matching or substring app name", () => {
		expect(
			verifyAction({ observation: observation(), epoch: 0, action: { action: "type", app: "safari", text: "hi" } })
				.ok,
		).toBe(true);
		expect(
			verifyAction({
				observation: observation(),
				epoch: 0,
				action: { action: "type", app: "Safari Web", text: "hi" },
			}).ok,
		).toBe(true);
	});

	it("refuses a conflicting pid or concrete window id", () => {
		expect(
			verifyAction({ observation: observation(), epoch: 0, action: { action: "key", keys: "return", pid: 202 } })
				.code,
		).toBe("target_changed");
		expect(
			verifyAction({
				observation: observation(),
				epoch: 0,
				action: { action: "key", keys: "return", window_id: 99 },
			}).code,
		).toBe("target_changed");
	});

	it("does not conflict on window id when the observation is pid-scoped", () => {
		const obs = observation({ target: { app: "Safari", pid: 101, windowId: null } });
		expect(
			verifyAction({ observation: obs, epoch: 0, action: { action: "key", keys: "return", window_id: 99 } }).ok,
		).toBe(true);
	});

	it("skips target checks for target-changing actions", () => {
		expect(
			verifyAction({ observation: observation(), epoch: 0, action: { action: "focus_app", app: "Mail" } }).ok,
		).toBe(true);
		expect(
			verifyAction({ observation: observation(), epoch: 0, action: { action: "launch_app", bundle_id: "com.x" } })
				.ok,
		).toBe(true);
	});

	it("still enforces the epoch on target-changing actions", () => {
		expect(
			verifyAction({
				observation: observation({ epoch: 0 }),
				epoch: 1,
				action: { action: "focus_app", app: "Mail" },
			}).code,
		).toBe("epoch_stale");
	});
});

describe("verifyAction — element binding", () => {
	it("admits an element present in the observation", () => {
		expect(verifyAction({ observation: observation(), epoch: 0, action: { action: "click", element: 1 } }).ok).toBe(
			true,
		);
	});

	it("refuses an element index missing from the observation", () => {
		const verdict = verifyAction({ observation: observation(), epoch: 0, action: { action: "click", element: 99 } });
		expect(verdict).toMatchObject({ ok: false, code: "element_missing" });
	});

	it("enforces the element token only when required", () => {
		// Element #2 has no token.
		expect(verifyAction({ observation: observation(), epoch: 0, action: { action: "click", element: 2 } }).ok).toBe(
			true,
		);
		expect(
			verifyAction({
				observation: observation(),
				epoch: 0,
				action: { action: "click", element: 2 },
				options: { requireElementToken: true },
			}).code,
		).toBe("element_token_missing");
		expect(
			verifyAction({
				observation: observation(),
				epoch: 0,
				action: { action: "click", element: 1 },
				options: { requireElementToken: true },
			}).ok,
		).toBe(true);
	});

	it("checks set_value and scroll element targets", () => {
		expect(
			verifyAction({ observation: observation(), epoch: 0, action: { action: "set_value", element: 1, value: "x" } })
				.ok,
		).toBe(true);
		expect(
			verifyAction({ observation: observation(), epoch: 0, action: { action: "set_value", element: 7, value: "x" } })
				.code,
		).toBe("element_missing");
		expect(
			verifyAction({
				observation: observation(),
				epoch: 0,
				action: { action: "scroll", element: 1, direction: "down" },
			}).ok,
		).toBe(true);
	});
});

describe("verifyAction — coordinate binding", () => {
	it("admits a coordinate click when a capture binding is present", () => {
		expect(
			verifyAction({ observation: observation(), epoch: 0, action: { action: "click", coordinate: [10, 20] } }).ok,
		).toBe(true);
	});

	it("refuses a coordinate click when a binding is required but absent", () => {
		const obs = observation({ captureId: null });
		expect(
			verifyAction({
				observation: obs,
				epoch: 0,
				action: { action: "click", coordinate: [10, 20] },
				options: { requireCaptureBinding: true },
			}).code,
		).toBe("capture_missing");
	});

	it("treats drag from/to as a coordinate action", () => {
		const obs = observation({ captureId: null });
		expect(
			verifyAction({
				observation: obs,
				epoch: 0,
				action: { action: "drag", from_coordinate: [1, 2], to_coordinate: [3, 4] },
				options: { requireCaptureBinding: true },
			}).code,
		).toBe("capture_missing");
		expect(
			verifyAction({
				observation: observation(),
				epoch: 0,
				action: { action: "drag", from_coordinate: [1, 2], to_coordinate: [3, 4] },
			}).ok,
		).toBe(true);
	});

	it("admits type into the focused field with no positional target", () => {
		expect(verifyAction({ observation: observation(), epoch: 0, action: { action: "type", text: "hi" } }).ok).toBe(
			true,
		);
		expect(verifyAction({ observation: observation(), epoch: 0, action: { action: "key", keys: "return" } }).ok).toBe(
			true,
		);
	});
});

describe("verifyAction — run_steps batches", () => {
	it("admits a batch whose every step is admitted", () => {
		const verdict = verifyAction({
			observation: observation(),
			epoch: 0,
			action: {
				action: "run_steps",
				steps: [
					{ action: "click", element: 1 },
					{ action: "type", text: "hi" },
					{ action: "key", keys: "return" },
				],
			},
		});
		expect(verdict.ok).toBe(true);
	});

	it("refuses the batch when any step is not admitted", () => {
		const verdict = verifyAction({
			observation: observation(),
			epoch: 0,
			action: {
				action: "run_steps",
				steps: [
					{ action: "click", element: 1 },
					{ action: "click", element: 99 },
				],
			},
		});
		expect(verdict).toMatchObject({ ok: false, code: "element_missing" });
	});

	it("refuses a malformed steps array and nested batches", () => {
		expect(verifyAction({ observation: observation(), epoch: 0, action: { action: "run_steps" } }).code).toBe(
			"malformed_action",
		);
		expect(
			verifyAction({
				observation: observation(),
				epoch: 0,
				action: { action: "run_steps", steps: [{ action: "run_steps", steps: [] }] },
			}).code,
		).toBe("malformed_action");
		expect(
			verifyAction({
				observation: observation(),
				epoch: 0,
				action: { action: "run_steps", steps: ["nope"] },
			}).code,
		).toBe("malformed_action");
	});
});

describe("ActionGuard.check integration", () => {
	it("admits against the current observation under the live epoch", () => {
		const guard = guardWith(observation());
		expect(guard.check({ action: "click", element: 1 }).ok).toBe(true);
	});

	it("refuses everything after invalidate until a new capture", () => {
		const guard = guardWith(observation());
		guard.invalidate();
		expect(guard.check({ action: "click", element: 1 })).toMatchObject({ ok: false, code: "no_observation" });
		guard.capture({
			target: { app: "Safari", pid: 101, windowId: 11 },
			elements: new Map([[1, element(1)]]),
			captureId: "cap-2",
			treeRevision: 6,
			digest: "z",
		});
		expect(guard.check({ action: "click", element: 1 }).ok).toBe(true);
	});

	it("refuses a bound observation from a previous epoch even when still current", () => {
		const guard = new ActionGuard();
		const old = guard.capture({
			target: null,
			elements: new Map([[1, element(1)]]),
			captureId: null,
			treeRevision: null,
			digest: "a",
		});
		guard.epoch.bump(); // takeover without clearing current (e.g. planner holds `old`)
		const verdict = guard.check({ action: "click", element: 1 }, old);
		expect(verdict).toMatchObject({ ok: false, code: "epoch_stale" });
	});
});
