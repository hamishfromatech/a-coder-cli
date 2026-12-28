/**
 * Action-admission guard for computer use.
 *
 * Pure logic shared by the planner loop (`computer-task.ts`) and direct tool
 * execution (`computer.ts`). Its job is one question, asked immediately before
 * any input is posted:
 *
 *   "Is this action still admitted against the exact capture it was planned
 *    from, under the execution epoch that is current right now?"
 *
 * The guard is a leaf module: it imports nothing from the computer-use tools so
 * it stays unit-testable and cannot form a cycle. It never posts input itself;
 * it only produces a verdict. The driver-side checks (element_token,
 * ui_tree_revision, capture_id) remain the last line of defense — the guard
 * catches the races the driver cannot see (user takeover, a newer capture, a
 * retarget between plan and act) before a single event is posted.
 *
 * Design notes
 * - An **observation** is what one capture produces: a generation id, the
 *   epoch it was taken under, the target window identity, the element index →
 *   element map (with driver tokens), and the capture/tree bindings a
 *   coordinate or element action needs.
 * - An **epoch** is a monotonic counter. Bumping it (Stop, user takeover, a
 *   window change) invalidates every pending action and observation.
 * - A **verdict** is `{ ok: true }` or `{ ok: false, code, message }`. Codes are
 *   stable strings so callers can map them to tool-result codes.
 */

/** Window identity an observation was captured against. */
export interface GuardTarget {
	readonly app: string;
	readonly pid: number;
	/** Null when the target is pid-scoped (no single native window). */
	readonly windowId: number | null;
}

/** One interactable element as the driver reported it in a capture. */
export interface GuardElement {
	readonly index: number;
	readonly role: string;
	readonly label: string;
	/** Driver element token; null on builds that do not publish one. */
	readonly token: string | null;
}

/** What one capture produces; the guard binds actions against this. */
export interface GuardObservation {
	/** Generation, monotonically increasing per capture within a guard. */
	readonly id: number;
	/** Execution epoch the capture was taken under. */
	readonly epoch: number;
	readonly target: GuardTarget | null;
	readonly elements: ReadonlyMap<number, GuardElement>;
	/** Driver capture binding (capture_id) for coordinate actions, if any. */
	readonly captureId: string | null;
	/** Driver accessibility-tree revision, if the driver publishes one. */
	readonly treeRevision: number | null;
	/** sha256 of the capture text + image, for change detection by callers. */
	readonly digest: string;
}

/** Fields a caller supplies when recording a capture; id/epoch are assigned. */
export type GuardObservationInput = Omit<GuardObservation, "id" | "epoch">;

/**
 * Structural action shape. Both the planner's `PlannerAction` and the direct
 * tool's `ComputerToolInput` satisfy this; the guard reads only the fields it
 * needs and treats everything as untrusted until narrowed.
 */
export interface GuardAction {
	readonly action: string;
	readonly element?: unknown;
	readonly coordinate?: unknown;
	readonly from_coordinate?: unknown;
	readonly to_coordinate?: unknown;
	readonly app?: unknown;
	readonly pid?: unknown;
	readonly window_id?: unknown;
	readonly bundle_id?: unknown;
	readonly steps?: unknown;
	readonly [key: string]: unknown;
}

/** Stable verdict codes; callers map these to tool-result `code` fields. */
export type GuardVerdictCode =
	| "malformed_action"
	| "unknown_action"
	| "no_observation"
	| "epoch_stale"
	| "observation_superseded"
	| "target_changed"
	| "element_missing"
	| "element_token_missing"
	| "capture_missing";

export interface GuardVerdict {
	readonly ok: boolean;
	readonly code?: GuardVerdictCode;
	readonly message?: string;
}

/** Options that tune how strictly the guard admits positional actions. */
export interface GuardCheckOptions {
	/**
	 * Fail element actions whose element has no driver token. Set when the
	 * connected driver identifies elements by token (current builds do); the
	 * guard then refuses rather than sending a bare index it cannot resolve.
	 */
	readonly requireElementToken?: boolean;
	/**
	 * Fail coordinate actions when the observation carries no capture binding.
	 * Set when the connected driver accepts `capture_id` and the caller wants
	 * coordinates admitted only against a known capture.
	 */
	readonly requireCaptureBinding?: boolean;
}

/** Actions that never post input; always admissible, even with no observation. */
export const GUARD_READ_ONLY_ACTIONS: ReadonlySet<string> = new Set([
	"capture",
	"zoom",
	"wait",
	"list_apps",
	"list_windows",
	"doctor",
]);

/** Actions that establish a new sticky target rather than acting on the current one. */
export const GUARD_TARGET_CHANGING_ACTIONS: ReadonlySet<string> = new Set(["focus_app", "launch_app"]);

/** Every action name the guard recognises (planner actions + direct tool actions). */
export const GUARD_ACTION_NAMES: ReadonlySet<string> = new Set([
	"capture",
	"click",
	"double_click",
	"right_click",
	"middle_click",
	"drag",
	"scroll",
	"type",
	"key",
	"set_value",
	"zoom",
	"wait",
	"run_steps",
	"list_apps",
	"list_windows",
	"focus_app",
	"launch_app",
	"doctor",
]);

/** Actions that post input and therefore need an admitted observation. */
export const GUARD_MUTATING_ACTIONS: ReadonlySet<string> = new Set(
	[...GUARD_ACTION_NAMES].filter((name) => !GUARD_READ_ONLY_ACTIONS.has(name)),
);

/** True when the action posts input and must be admitted against an observation. */
export function isMutatingAction(name: string): boolean {
	return GUARD_MUTATING_ACTIONS.has(name);
}

function ok(): GuardVerdict {
	return { ok: true };
}

function refuse(code: GuardVerdictCode, message: string): GuardVerdict {
	return { ok: false, code, message };
}

function positiveInt(value: unknown): number | null {
	return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}

function point(value: unknown): readonly [number, number] | null {
	if (!Array.isArray(value) || value.length !== 2) return null;
	const [x, y] = value;
	if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
	return [x, y];
}

/**
 * Whether the action names a target that conflicts with the observation's
 * target. Mirrors the sticky-target semantics in `computer.ts`: an app name
 * conflicts only when neither is a substring of the other; pid and a concrete
 * window_id must match exactly. A pid-scoped observation (null windowId) never
 * conflicts on window_id because there is nothing to prove a mismatch against.
 */
function targetConflicts(action: GuardAction, target: GuardTarget): boolean {
	const pid = positiveInt(action.pid);
	if (pid !== null && pid !== target.pid) return true;
	const windowId = positiveInt(action.window_id);
	if (windowId !== null && target.windowId !== null && windowId !== target.windowId) return true;
	if (typeof action.app === "string" && action.app.trim() !== "") {
		const wanted = action.app.trim().toLowerCase();
		const current = target.app.trim().toLowerCase();
		if (current !== "" && !current.includes(wanted) && !wanted.includes(current)) return true;
	}
	return false;
}

function hasPointFields(action: GuardAction): boolean {
	return (
		Array.isArray(action.coordinate) || Array.isArray(action.from_coordinate) || Array.isArray(action.to_coordinate)
	);
}

/** Validate one action's positional fields for well-formedness (not existence). */
function schemaVerdict(action: GuardAction): GuardVerdict | null {
	if (action.element !== undefined && positiveInt(action.element) === null) {
		return refuse("malformed_action", `"${action.action}" element must be a positive integer index`);
	}
	if (action.coordinate !== undefined && point(action.coordinate) === null) {
		return refuse("malformed_action", `"${action.action}" coordinate must be [x, y]`);
	}
	if (action.from_coordinate !== undefined && point(action.from_coordinate) === null) {
		return refuse("malformed_action", `"${action.action}" from_coordinate must be [x, y]`);
	}
	if (action.to_coordinate !== undefined && point(action.to_coordinate) === null) {
		return refuse("malformed_action", `"${action.action}" to_coordinate must be [x, y]`);
	}
	if (action.pid !== undefined && positiveInt(action.pid) === null) {
		return refuse("malformed_action", `"${action.action}" pid must be a positive integer`);
	}
	if (action.window_id !== undefined && positiveInt(action.window_id) === null) {
		return refuse("malformed_action", `"${action.action}" window_id must be a positive integer`);
	}
	return null;
}

/**
 * The core pure check. Decides whether `action` may be posted against
 * `observation` (or the guard's current observation when none is bound) under
 * live `epoch`. Never posts input.
 */
export function verifyAction(input: {
	readonly observation: GuardObservation | null;
	readonly epoch: number;
	readonly action: GuardAction;
	/** The observation the action was planned from, when the caller holds one. */
	readonly bound?: GuardObservation;
	readonly options?: GuardCheckOptions;
}): GuardVerdict {
	const { action, epoch, options } = input;
	if (typeof action.action !== "string" || action.action.trim() === "") {
		return refuse("malformed_action", "action is missing a name");
	}
	const name = action.action;
	if (GUARD_READ_ONLY_ACTIONS.has(name)) return ok();
	if (!GUARD_ACTION_NAMES.has(name)) {
		return refuse("unknown_action", `"${name}" is not a computer action this guard admits`);
	}

	// run_steps is a batch: every step must be admitted against the same
	// observation. Batches do not nest.
	if (name === "run_steps") {
		if (!Array.isArray(action.steps)) {
			return refuse("malformed_action", '"run_steps" requires a steps array');
		}
		for (const step of action.steps) {
			if (step === null || typeof step !== "object" || Array.isArray(step)) {
				return refuse("malformed_action", '"run_steps" steps must be action objects');
			}
			const inner = step as GuardAction;
			if (inner.action === "run_steps" || inner.action === "task") {
				return refuse("malformed_action", '"run_steps" steps cannot nest batches or tasks');
			}
			const verdict = verifyAction({ ...input, action: inner });
			if (!verdict.ok) return verdict;
		}
		return ok();
	}

	// Resolve the observation this action is judged against.
	const current = input.observation;
	const bound = input.bound;
	const observation = bound ?? current;
	if (bound !== undefined && current !== null && bound.id !== current.id) {
		return refuse(
			"observation_superseded",
			`action was planned from observation #${bound.id} but observation #${current.id} is current — re-capture and re-plan`,
		);
	}
	if (observation === null) {
		return refuse("no_observation", "no capture has been taken; capture state before acting");
	}
	if (observation.epoch !== epoch) {
		return refuse(
			"epoch_stale",
			`observation #${observation.id} was captured under epoch ${observation.epoch} but the execution epoch is now ${epoch} — the user took over or stopped; re-capture before acting`,
		);
	}

	// Target-changing actions establish a new sticky target; they are not
	// subject to target/element/coordinate binding against the old one.
	if (GUARD_TARGET_CHANGING_ACTIONS.has(name)) return ok();

	const schema = schemaVerdict(action);
	if (schema !== null) return schema;

	if (observation.target !== null && targetConflicts(action, observation.target)) {
		return refuse(
			"target_changed",
			`"${name}" names a target that differs from the captured window ${JSON.stringify(observation.target.app)} — capture the requested target first`,
		);
	}

	// Element path: the index must still exist in this observation.
	if (action.element !== undefined) {
		const index = action.element as number;
		const element = observation.elements.get(index);
		if (element === undefined) {
			return refuse(
				"element_missing",
				`element #${index} is not in observation #${observation.id} — the tree changed; re-capture and use the new index`,
			);
		}
		if (options?.requireElementToken === true && element.token === null) {
			return refuse(
				"element_token_missing",
				`element #${index} has no driver token — a newer snapshot retired it; re-capture without a diff before clicking`,
			);
		}
		return ok();
	}

	// Coordinate path: drag always uses points; click/scroll/type may too.
	if (hasPointFields(action)) {
		if (options?.requireCaptureBinding === true && observation.captureId === null) {
			return refuse(
				"capture_missing",
				`observation #${observation.id} carries no capture binding — coordinates cannot be admitted against it; re-capture`,
			);
		}
		return ok();
	}

	// No positional target (e.g. `key`, or `type` into the focused field):
	// nothing further to bind.
	return ok();
}

/**
 * Monotonic execution epoch. Bump it on Stop, user takeover, or a window
 * change; every observation and pending action captured under an older epoch
 * is then stale.
 */
export class GuardEpoch {
	#epoch = 0;

	get current(): number {
		return this.#epoch;
	}

	/** Advance the epoch; returns the new value. */
	bump(): number {
		this.#epoch += 1;
		return this.#epoch;
	}

	isCurrent(epoch: number): boolean {
		return epoch === this.#epoch;
	}
}

/**
 * Stateful guard: holds the execution epoch and the current observation, and
 * hands out verdicts. One guard per computer-use run; the planner loop and the
 * direct tool share it so a takeover during planning invalidates the plan.
 */
export class ActionGuard {
	readonly epoch = new GuardEpoch();
	#current: GuardObservation | null = null;
	#generations = 0;

	get current(): GuardObservation | null {
		return this.#current;
	}

	/**
	 * Record a fresh capture as the current observation. Assigns the next
	 * generation id and stamps the live epoch. Returns the observation so the
	 * caller can bind the action it is about to plan against it.
	 */
	capture(input: GuardObservationInput): GuardObservation {
		this.#generations += 1;
		const observation: GuardObservation = {
			...input,
			id: this.#generations,
			epoch: this.epoch.current,
		};
		this.#current = observation;
		return observation;
	}

	/**
	 * Invalidate everything: bump the epoch and drop the current observation.
	 * Call on Stop, user takeover, or a target window change. Any action bound
	 * to a prior observation is then refused with `epoch_stale`.
	 */
	invalidate(): void {
		this.epoch.bump();
		this.#current = null;
	}

	/**
	 * Admit `action` against the current observation (or `bound` when the
	 * caller holds the observation it planned from). Pure: posts nothing.
	 */
	check(action: GuardAction, bound?: GuardObservation, options?: GuardCheckOptions): GuardVerdict {
		return verifyAction({
			observation: this.#current,
			epoch: this.epoch.current,
			action,
			...(bound !== undefined ? { bound } : {}),
			...(options !== undefined ? { options } : {}),
		});
	}
}
