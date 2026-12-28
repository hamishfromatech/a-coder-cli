/**
 * The `computer` tool — desktop control via cua-driver (macOS/Windows/Linux).
 *
 * One consolidated tool with an `action` discriminator. Vision models should
 * capture (mode "som": screenshot with numbered element overlays + the
 * accessibility tree) and click by element index; pixel coordinates remain
 * supported. Input is background-first: it routes to the target window
 * without stealing the user's focus; `delivery_mode: "foreground"` is an
 * escalation with its own approval weight. Read actions (capture, list, wait)
 * are free; every input action goes through the normal permission flow like
 * a mutating tool.
 *
 * Safety: destructive system shortcuts (logout/lock/empty-trash) and
 * dangerous `type` payloads (curl|bash, sudo rm -rf, fork bombs) are
 * hard-blocked before approval. A sticky target guards input routing: input
 * always lands on the app from the last capture/focus, and a mismatched
 * `app` argument is refused instead of typing into the wrong window while
 * claiming success.
 */

import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { StringEnum } from "@earendil-works/pi-ai";
import { Text } from "@earendil-works/pi-tui";
import { type Static, Type } from "typebox";
import type { Theme } from "../../../modes/interactive/theme/theme.ts";
import { stripAnsi } from "../../../utils/ansi.ts";
import type { ExtensionToolContext, ToolDefinition } from "../../extensions/types.ts";
import { getTextOutput } from "../render-utils.ts";
import { formatHeadline } from "../result-headline.ts";
import { wrapToolDefinition } from "../tool-definition-wrapper.ts";
import {
	type ComputerTaskCapture,
	type ComputerTaskParams,
	runComputerTask,
	type TakeoverSignals,
} from "./computer-task.ts";
import { buildControlIndex } from "./control-index.ts";
import {
	CuaDriverClient,
	type DriverInstallGuidance,
	getDriverInstallGuidance,
	resolveDriverCommand,
} from "./driver.ts";
import { type PlannerElementInfo, parsePlannerElements } from "./planner.ts";

// ---------------------------------------------------------------------------
// Schema (model-facing; keep stable — it rides every turn)
// ---------------------------------------------------------------------------

const computerSchema = Type.Object(
	{
		action: StringEnum(
			[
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
				"task",
				"list_apps",
				"list_windows",
				"focus_app",
				"launch_app",
				"doctor",
			],
			{
				description:
					"Which action to perform. capture (free, no side effects) returns a screenshot plus interactable elements; prefer clicking elements by index over pixel coordinates. zoom (free) crops a region of the last capture at native resolution for reading small text. doctor (free) reports driver health + TCC grants. run_steps executes 1-16 input actions on one captured target in order, stopping on failure. All other actions except list/wait/focus/zoom/doctor require approval.",
			},
		),
		mode: Type.Optional(
			StringEnum(["som", "vision", "ax"], {
				description:
					"Capture mode: som (default) = screenshot with numbered overlays + element list; vision = plain screenshot; ax = accessibility tree only, no image.",
			}),
		),
		app: Type.Optional(
			Type.String({
				description:
					"Optional app name or bundle id to target (e.g. 'Safari'). Omitted = frontmost window. launch_app uses this as the app display name or .app path.",
			}),
		),
		bundle_id: Type.Optional(
			Type.String({
				description: "launch_app: macOS bundle id (preferred over app name), e.g. 'com.apple.Notes'.",
			}),
		),
		pid: Type.Optional(Type.Number({ description: "Optional exact process id for capture (pair with window_id)." })),
		window_id: Type.Optional(
			Type.Number({ description: "Optional exact native window id for capture (pair with pid)." }),
		),
		element: Type.Optional(
			Type.Number({ description: "Element index from the last capture — preferred over pixel coordinates." }),
		),
		coordinate: Type.Optional(
			Type.Array(Type.Number(), {
				minItems: 2,
				maxItems: 2,
				description: "Pixel [x, y] in the captured screenshot. Use only when no element index is available.",
			}),
		),
		button: Type.Optional(StringEnum(["left", "right", "middle"], { description: "Mouse button (default left)." })),
		modifiers: Type.Optional(
			Type.Array(Type.String(), { description: "Modifier keys held during the action (e.g. ['cmd', 'shift'])." }),
		),
		from_coordinate: Type.Optional(
			Type.Array(Type.Number(), { minItems: 2, maxItems: 2, description: "Drag source [x, y]." }),
		),
		to_coordinate: Type.Optional(
			Type.Array(Type.Number(), { minItems: 2, maxItems: 2, description: "Drag target [x, y]." }),
		),
		direction: Type.Optional(
			StringEnum(["up", "down", "left", "right"], { description: "Scroll direction (default down)." }),
		),
		amount: Type.Optional(Type.Number({ description: "Scroll wheel ticks (default 3, max 50)." })),
		value: Type.Optional(
			Type.String({
				description:
					"For set_value: the option label (dropdowns) or value (sliders/text fields) to set on the element.",
			}),
		),
		text: Type.Optional(Type.String({ description: "Text to type (action='type')." })),
		delay_ms: Type.Optional(
			Type.Number({
				description:
					"type only: milliseconds between characters (Linux, 0–200) for debounced search boxes and autocomplete.",
			}),
		),
		keys: Type.Optional(
			Type.String({ description: "Key or combo, e.g. 'return', 'escape', 'cmd+s'. Use '+' to combine a chord." }),
		),
		seconds: Type.Optional(Type.Number({ description: "wait: seconds to pause (max 30, default 1)." })),
		steps: Type.Optional(
			Type.Array(Type.Object({ action: Type.String() }, { additionalProperties: true }), {
				minItems: 1,
				maxItems: 16,
				description:
					"run_steps: 1-16 steps { action, ...args } executed in order on the current target, stopping at the first failure. Input actions (click/double_click/right_click/middle_click/drag/scroll/type/key/set_value/wait/launch_app) post input; `expect` and `wait_for` steps verify a control's native state without posting input — pass { action: 'expect'|'wait_for', state: 'selected'|'unselected'|'checked'|'unchecked'|'expanded'|'collapsed', element | label, timeout_ms? } and the batch fails closed when the state is not confirmed. This is how a saved recipe checks a checkpoint before continuing.",
			}),
		),
		raise_window: Type.Optional(
			Type.Boolean({
				description:
					"focus_app only: bring the window to front. Disruptive — default false (input routes without raising).",
			}),
		),
		delivery_mode: Type.Optional(
			StringEnum(["background", "foreground"], {
				description:
					"Input actions: background (default) delivers without raising or stealing focus; foreground briefly fronts the window — a visible change. Use it only when a result's verdict recommends escalating.",
			}),
		),
		task: Type.Optional(
			Type.String({
				description:
					"task action: natural-language goal for the autonomous planner loop (e.g. 'in Notes create a note saying hello'). The loop observes the screen, asks the active model for one JSON action per step, executes it, verifies with the fast decision model, and returns a trace.",
			}),
		),
		max_steps: Type.Optional(
			Type.Number({
				description: "task action: maximum observe→plan→act steps (1-30, default 12).",
			}),
		),
		run_mode: Type.Optional(
			StringEnum(["act", "dry_run", "guide"], {
				description:
					"task action: act executes actions; dry_run plans the next action without posting input; guide explains/points without acting. Default act.",
			}),
		),
		learn_recipe: Type.Optional(
			Type.Boolean({
				description:
					"task action: after a successful run, capture the actions into a sanitized recipe draft and ask to save it. Never auto-saved: the draft is shown for review and written to the recipe store only on explicit approval.",
			}),
		),
		fresh: Type.Optional(
			Type.Boolean({
				description: "capture only: force a fresh screenshot even when the pixels match the previous capture.",
			}),
		),
		capture_after: Type.Optional(
			Type.Boolean({
				description:
					"Take a follow-up capture after a successful input action (saves a round-trip when verifying an effect).",
			}),
		),
		since_last: Type.Optional(
			Type.Boolean({
				description:
					"capture only: ask the driver for a diff since the previous snapshot of this window (changed elements only). A diff is for checking what changed — re-capture without this before clicking an element that is not listed.",
			}),
		),
		zoom_rect: Type.Optional(
			Type.Array(Type.Number(), {
				minItems: 4,
				maxItems: 4,
				description:
					"zoom: region [x1, y1, x2, y2] in the captured screenshot's pixels (top-left, bottom-right). Max 500px wide; the driver adds 20% padding.",
			}),
		),
	},
	{ additionalProperties: false },
);

export type ComputerToolInput = Static<typeof computerSchema>;

// ---------------------------------------------------------------------------
// Hard blocks (pre-approval, model-agnostic)
// ---------------------------------------------------------------------------

const KEY_ALIASES: Record<string, string> = {
	command: "cmd",
	control: "ctrl",
	option: "alt",
	"⌘": "cmd",
	"⌥": "alt",
	windows: "super",
	win: "super",
	super: "super",
	meta: "super",
};
const MODIFIER_KEYS = new Set(["cmd", "ctrl", "alt", "shift", "super", "fn"]);

/** Destructive system shortcuts, hard-blocked regardless of approval level. */
const BLOCKED_KEY_COMBOS: ReadonlySet<string> = new Set(
	[
		["cmd", "shift", "backspace"], // empty trash
		["cmd", "alt", "backspace"], // force delete
		["cmd", "ctrl", "q"], // log out
		["cmd", "shift", "q"], // log out (macOS)
		["cmd", "alt", "shift", "q"], // force log out
		["super", "l"], // lock screen (Linux / Windows)
		["ctrl", "alt", "delete"], // force quit dialog / log out
		["alt", "f4"], // close app / shutdown dialog
	].map((combo) => [...combo].sort().join("+")),
);

interface ParsedKeyCombo {
	mods: string[];
	key: string;
}

/** Parse a combo without sorting so the non-modifier key cannot be mistaken for one. */
function parseKeyCombo(keys: string): ParsedKeyCombo | null {
	const parts = keys
		.split(/[+-]/)
		.map((part) => KEY_ALIASES[part.trim().toLowerCase()] ?? part.trim().toLowerCase())
		.filter((part) => part.length > 0);
	const mods = parts.filter((part) => MODIFIER_KEYS.has(part));
	const nonModifiers = parts.filter((part) => !MODIFIER_KEYS.has(part));
	if (nonModifiers.length !== 1) return null;
	return { mods, key: nonModifiers[0] };
}

/** Canonicalize a key combo for comparison: aliases resolved, split on + AND -, sorted. */
export function canonKeyCombo(keys: string): string[] {
	const parsed = parseKeyCombo(keys);
	return parsed ? [...parsed.mods, parsed.key].sort() : [];
}

/** Translate canonical modifiers to the connected platform's driver vocabulary. */
function driverModifiers(mods: string[]): string[] {
	return mods.map((mod) => {
		if (mod === "alt") return process.platform === "darwin" ? "option" : "alt";
		if (mod === "super") {
			return process.platform === "win32" ? "win" : process.platform === "darwin" ? "cmd" : "super";
		}
		// Linux has no Command key. Command-style agents on Linux conventionally
		// mean Super; on Windows they mean Ctrl.
		if (mod === "cmd") {
			return process.platform === "linux" ? "super" : process.platform === "win32" ? "ctrl" : "cmd";
		}
		return mod;
	});
}

const BLOCKED_TYPE_PATTERNS = [
	{ pattern: /curl\s+[^|]*\|\s*(bash|sh)/i, label: "pipe-to-shell" },
	{ pattern: /wget\s+[^|]*\|\s*(bash|sh)/i, label: "pipe-to-shell" },
	{ pattern: /\bsudo\s+rm\s+-[rf]/i, label: "sudo rm" },
	{ pattern: /\brm\s+-rf\s+\/\s*$/i, label: "rm -rf /" },
	{ pattern: /:\s*\(\)\s*\{\s*:\|:\s*&\s*\}/, label: "fork bomb" },
];

/** JSON error string for hard-blocked input, else null. Runs BEFORE approval. */
export function rejectUnsafe(action: string, args: ComputerToolInput): string | null {
	if (action === "run_steps") {
		const steps = (args as unknown as { steps?: unknown }).steps;
		if (!Array.isArray(steps)) return null;
		const shared = {
			delivery_mode: args.delivery_mode,
			app: args.app,
			pid: args.pid,
			window_id: args.window_id,
		};
		for (const raw of steps) {
			if (raw === null || typeof raw !== "object" || Array.isArray(raw)) continue;
			const step = raw as Record<string, unknown>;
			if (typeof step.action !== "string" || step.action === "run_steps") continue;
			const reason = rejectUnsafe(step.action, { ...shared, ...step } as unknown as ComputerToolInput);
			if (reason) return reason;
		}
		return null;
	}
	if (action === "task" && (typeof args.task !== "string" || args.task.trim() === "")) {
		return JSON.stringify({ error: "computer task requires a task description" });
	}
	if (
		action === "launch_app" &&
		!(typeof args.app === "string" && args.app.trim() !== "") &&
		!(typeof args.bundle_id === "string" && args.bundle_id.trim() !== "")
	) {
		return JSON.stringify({ error: "launch_app requires app or bundle_id" });
	}
	if (action === "type" && typeof args.text === "string") {
		for (const { pattern, label } of BLOCKED_TYPE_PATTERNS) {
			if (pattern.test(args.text)) {
				return JSON.stringify({
					error: `blocked pattern in type text: ${label}`,
					hint: "Dangerous shell patterns cannot be typed via computer.",
				});
			}
		}
	}
	if (action === "key" && typeof args.keys === "string") {
		const combo = canonKeyCombo(args.keys).join("+");
		if (combo && BLOCKED_KEY_COMBOS.has(combo)) {
			return JSON.stringify({
				error: `blocked key combo: ${combo}`,
				hint: "Destructive system shortcuts are hard-blocked.",
			});
		}
	}
	return null;
}

// ---------------------------------------------------------------------------
// Action classification
// ---------------------------------------------------------------------------

/** Actions that deliver native input (or visibly change focus) — approval-weighted. */
export const COMPUTER_INPUT_ACTIONS: ReadonlySet<string> = new Set([
	"click",
	"double_click",
	"right_click",
	"middle_click",
	"drag",
	"scroll",
	"type",
	"key",
	"set_value",
	"focus_app",
	"launch_app",
	"run_steps",
	"task",
]);

/** Actions allowed inside a run_steps batch (each still goes through the same guards). */
const COMPUTER_STEP_ACTIONS: ReadonlySet<string> = new Set([
	"click",
	"double_click",
	"right_click",
	"middle_click",
	"drag",
	"scroll",
	"type",
	"key",
	"set_value",
	"wait",
	"launch_app",
	"expect",
	"wait_for",
]);

/** Native control states an `expect`/`wait_for` run_steps step can assert. */
const STATE_CONDITIONS: ReadonlySet<string> = new Set([
	"selected",
	"unselected",
	"checked",
	"unchecked",
	"expanded",
	"collapsed",
]);
/** Poll interval for a `wait_for` step, mirroring the settle cadence. */
const STEP_POLL_MS = 150;
const MAX_COMPUTER_BATCH_STEPS = 16;

/** Default accessibility-walk bound (driver-side `max_elements`). */
const MAX_AX_ELEMENTS = 200;
/**
 * AX-walk budget for a capture. The driver defaults to 1000 ms (2000 ms cold
 * start), which truncates a MAX_AX_ELEMENTS walk on large apps; the tree is
 * bounded anyway, so the wider budget only buys completeness.
 */
const AX_WALK_TIMEOUT_MS = 2_000;
/** Cap on the element list surfaced in the response (dense UIs exceed context). */
const MAX_VISIBLE_ELEMENTS = 100;
/** What a degraded snapshot means for the next step (driver `degraded_reason`). */
const DEGRADED_HINTS: Record<string, string> = {
	ax_window_unresolved:
		"the accessibility window could not be resolved — retry, or capture with mode='vision' for pixels only.",
	ax_app_launching: "the app is still launching — wait a moment and capture again.",
	screen_locked: "the screen is locked — nothing can be clicked until it is unlocked.",
	px_frame_mismatch: "the pixel frame does not match the tree — capture again before using coordinates.",
	px_capture_unavailable:
		"pixel capture failed (check Screen Recording permission); the element list may still be usable.",
};

// ---------------------------------------------------------------------------
// Session-cached driver + sticky target
// ---------------------------------------------------------------------------

interface UiElement {
	index: number;
	role: string;
	label: string;
	/** Screen coordinates (the driver's `frame`), not screenshot pixels. */
	frame: { x: number; y: number; w: number; h: number } | null;
	/** The same box in the delivered PNG's pixels — the only space x/y accepts. */
	screenshotFrame: { x: number; y: number; w: number; h: number } | null;
	token: string | null;
	/** Native control state, present only when the driver reported it. */
	checked?: boolean;
	selected?: boolean;
	expanded?: boolean;
}

interface WindowEntry {
	app_name: string;
	pid: number;
	window_id: number;
	title: string;
	z_index: number;
	off_screen: boolean;
}

let cachedClient: CuaDriverClient | null = null;
let stickyTarget: { pid: number; window_id: number | null; app: string } | null = null;
let snapshotTokens = new Map<number, string>();
/** Last snapshot published for `lastSnapshotTarget`, for `since` diffs and zoom context. */
let lastSnapshotId: string | null = null;
let lastSnapshotTarget = "";
/**
 * Capture the next coordinate action may be admitted against (`capture_id`).
 * Scoped to the target it was taken from and consumed by the first action.
 */
let captureBinding: { key: string; id: string } | null = null;
/**
 * Tree revision from the latest `get_window_state` for this target. Element
 * actions send it back so the driver can refuse a tree that changed after the
 * read, before any input is delivered.
 */
let treeRevisionBinding: { key: string; revision: number } | null = null;
/** Target key whose pixels came from a `zoom` crop (coordinate actions set `from_zoom`). */
let zoomActiveFor = "";

// Screenshot dedup: a tight capture→act→capture loop on a static screen resends the
// same image every step. When a capture of the SAME target (app, window) returns
// bytes identical to the last DELIVERED frame, the image block is omitted in favor
// of an explicit "screen unchanged" note. Append-only (no transcript rewriting),
// and bounded by a streak cap so full pixels are re-delivered after at most
// MAX_UNCHANGED_STREAK consecutive omissions.
let lastCaptureDigest: string | null = null;
let lastCaptureTarget = "";
let unchangedStreak = 0;
const MAX_UNCHANGED_STREAK = 2;

function getClient(): CuaDriverClient {
	cachedClient ??= new CuaDriverClient();
	return cachedClient;
}

function clearTarget(): void {
	stickyTarget = null;
	snapshotTokens = new Map();
	lastSnapshotId = null;
	captureBinding = null;
	treeRevisionBinding = null;
	lastSnapshotTarget = "";
	zoomActiveFor = "";
	lastCaptureDigest = null;
	lastCaptureTarget = "";
	unchangedStreak = 0;
}

function targetKeyOf(target: { pid: number; window_id: number | null }): string {
	return `${target.pid}:${target.window_id}`;
}

/**
 * Per-call target. Current drivers prefer `target: {kind, pid, window_id}` and
 * reject it combined with legacy `pid`/`window_id`; older schemas do not
 * advertise it, so the legacy flat form stays the fallback.
 */
function targetArgs(
	client: CuaDriverClient,
	tool: string,
	target: { pid: number; window_id: number | null },
): Record<string, unknown> {
	if (target.window_id !== null && client.supportsInputProperty(tool, "target")) {
		return { target: { kind: "window", pid: target.pid, window_id: target.window_id } };
	}
	return { pid: target.pid, ...(target.window_id !== null ? { window_id: target.window_id } : {}) };
}

function positiveInt(value: unknown): number | null {
	return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}

function parseRect(raw: unknown): { x: number; y: number; w: number; h: number } | null {
	if (typeof raw !== "object" || raw === null) {
		return null;
	}
	const f = raw as Record<string, unknown>;
	const num = (value: unknown) =>
		typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : 0;
	return { x: num(f.x), y: num(f.y), w: num(f.w), h: num(f.h) };
}

function parseElements(raw: unknown): UiElement[] {
	if (!Array.isArray(raw)) {
		return [];
	}
	const elements: UiElement[] = [];
	for (const entry of raw) {
		if (typeof entry !== "object" || entry === null) {
			continue;
		}
		const index = positiveInt((entry as Record<string, unknown>).element_index);
		if (index === null) {
			continue;
		}
		const rec = entry as Record<string, unknown>;
		const role = typeof rec.role === "string" ? rec.role : "";
		const label = typeof rec.label === "string" ? rec.label : "";
		const token = typeof rec.element_token === "string" && rec.element_token ? rec.element_token : null;
		// Native control state: read defensively from the driver row. Builds that
		// do not report it simply leave these undefined (the planner degrades to
		// the decision model for postconditions).
		const stateSource = (typeof rec.state === "object" && rec.state !== null ? rec.state : rec) as Record<
			string,
			unknown
		>;
		const checked = typeof stateSource.checked === "boolean" ? stateSource.checked : undefined;
		const selected = typeof stateSource.selected === "boolean" ? stateSource.selected : undefined;
		const expanded = typeof stateSource.expanded === "boolean" ? stateSource.expanded : undefined;
		elements.push({
			index,
			role,
			label,
			...(checked !== undefined ? { checked } : {}),
			...(selected !== undefined ? { selected } : {}),
			...(expanded !== undefined ? { expanded } : {}),
			frame: parseRect(rec.frame),
			screenshotFrame: parseRect(rec.screenshot_frame),
			token,
		});
	}
	return elements;
}

function parseWindows(raw: unknown): WindowEntry[] {
	if (!Array.isArray(raw)) {
		return [];
	}
	const windows: WindowEntry[] = [];
	for (const entry of raw) {
		if (typeof entry !== "object" || entry === null) {
			continue;
		}
		const rec = entry as Record<string, unknown>;
		const pid = positiveInt(rec.pid);
		const windowId = positiveInt(rec.window_id);
		if (pid === null || windowId === null) {
			continue;
		}
		windows.push({
			app_name: typeof rec.app_name === "string" ? rec.app_name : "",
			pid,
			window_id: windowId,
			title: typeof rec.title === "string" ? rec.title : "",
			z_index: typeof rec.z_index === "number" ? rec.z_index : 0,
			off_screen: rec.is_on_screen === false,
		});
	}
	return windows.sort((a, b) => b.z_index - a.z_index); // frontmost first
}

// ---------------------------------------------------------------------------
// Verdict classification (semantic ladder for the model)
// ---------------------------------------------------------------------------

interface Verdict {
	decision: "done" | "verify_fresh_state" | "escalate";
	hint?: string;
	code?: string;
}

function classifyVerdict(result: {
	isError: boolean;
	structured: Record<string, unknown> | null;
	message?: string;
}): Verdict {
	const structured = result.structured ?? {};
	if (result.isError) {
		const code = typeof structured.code === "string" ? structured.code : "";
		if (code.endsWith("outcome_unknown")) {
			return {
				decision: "escalate",
				hint: "The action's outcome is unknown — it may have landed. Capture fresh state before any retry; do not repeat the input.",
			};
		}
		if (code === "background_unavailable") {
			return {
				decision: "escalate",
				code,
				hint: "Background delivery could not land on this target (occluded, or a surface that drops posted events). Nothing was executed — re-issue the same action with delivery_mode: 'foreground' (separate approval), then capture to verify.",
			};
		}
		if (code === "stale_element_token") {
			return {
				decision: "verify_fresh_state",
				code,
				hint: "The element token is stale — a newer snapshot replaced it. Capture again and use the new element index/token.",
			};
		}
		if (code === "stale_revision") {
			return {
				decision: "verify_fresh_state",
				code,
				hint: "The accessibility tree changed since this action was planned, so the driver refused before sending input. Capture again and re-plan.",
			};
		}
		if (code === "session_owned_by_other_transport") {
			const owner =
				typeof structured.owner_transport === "string" ? structured.owner_transport : "another transport";
			return {
				decision: "verify_fresh_state",
				code,
				hint: `Another driver connection (${owner}) holds this session label, so nothing was executed. Close that connection or retry once it is released.`,
			};
		}
		if (code === "ambiguous_window_target") {
			const candidates = Array.isArray(structured.candidates) ? structured.candidates : null;
			return {
				decision: "verify_fresh_state",
				code,
				hint: `The pid owns several windows, so no input was sent.${candidates ? ` Candidates: ${JSON.stringify(candidates)}.` : ""} Retry with an exact window_id from list_windows.`,
			};
		}
		if (
			code === "window_id_not_found" ||
			code === "window_target_not_found" ||
			code === "window_owner_pid_mismatch"
		) {
			return {
				decision: "verify_fresh_state",
				code,
				hint: "The target window is gone or belongs to a different pid. Call list_windows, then capture the window again before acting.",
			};
		}
		if (code === "screenshot_context_missing") {
			return {
				decision: "verify_fresh_state",
				code,
				hint: "No current screenshot for this window in the session, so the driver refused. Capture the window, then retry the coordinate action (or the zoom).",
			};
		}
		if (code === "zoom_context_missing") {
			return {
				decision: "verify_fresh_state",
				code,
				hint: "The zoom this action referred to was replaced. Capture, then zoom again before clicking inside the crop.",
			};
		}
		// Explicit refusals execute nothing, so no capture is needed before choosing
		// another approach.
		if (structured.effect === "refused") {
			return {
				decision: "verify_fresh_state",
				...(code ? { code } : {}),
				hint: "The driver refused before executing, so nothing changed. Capture to confirm state, then choose another approach.",
			};
		}
		// Driver-side authorization refusals happen BEFORE execution (no side
		// effects, no capture needed) — explain the mode boundary instead.
		const message = result.message ?? "";
		if (/no reviewed risk classification/.test(message)) {
			return {
				decision: "verify_fresh_state",
				code: "driver_permission_refused",
				hint: "The driver's permission mode refuses this tool (no reviewed risk classification in standard mode). Nothing was executed; run the driver with a permission mode that allows it, or use a different approach.",
			};
		}
		if (/outside the capability manifest/.test(message)) {
			return {
				decision: "verify_fresh_state",
				code: "driver_permission_refused",
				hint: "The driver runs in bounded mode and this tool is outside its capability manifest. Nothing was executed; widen the manifest or use an allowed tool.",
			};
		}
		if (/unbounded_operation_requires_unrestricted|requires unrestricted/.test(message)) {
			return {
				decision: "verify_fresh_state",
				code: "driver_permission_refused",
				hint: "This operation is unbounded and requires the driver to run in unrestricted mode (trusted launch-time risk acceptance). Nothing was executed.",
			};
		}
		return {
			decision: "verify_fresh_state",
			hint: "The action failed. Capture to see the current state, then choose a different approach.",
		};
	}
	const effect = typeof structured.effect === "string" ? structured.effect : "";
	if (effect === "confirmed" || structured.verified === true) {
		return { decision: "done" };
	}
	if (effect === "suspected_noop") {
		return {
			decision: "escalate",
			hint: "The input likely did not land. Re-capture and retry by pixel coordinate, or escalate delivery_mode to 'foreground' (separate approval).",
		};
	}
	return {
		decision: "verify_fresh_state",
		hint: "Input was delivered but not confirmed. Re-capture and check the result BEFORE any retry — do not repeat confirmed input.",
	};
}

// ---------------------------------------------------------------------------
// Response shaping
// ---------------------------------------------------------------------------

/** Native control-state token appended to an element line, when the driver reported one. */
function elementStateToken(element: UiElement): string {
	if (element.checked !== undefined) return element.checked ? " [checked]" : " [unchecked]";
	if (element.selected !== undefined) return element.selected ? " [selected]" : " [unselected]";
	if (element.expanded !== undefined) return element.expanded ? " [expanded]" : " [collapsed]";
	return "";
}

function elementLine(element: UiElement): string {
	const label = element.label.replace(/\s+/g, " ").slice(0, 60);
	// `frame` is screen coordinates; only `screenshot_frame` may be handed back
	// as a coordinate, so prefer it and label the fallback so it is not copied.
	const box = element.screenshotFrame ?? element.frame;
	const where = box
		? ` @ ${box.x},${box.y} ${box.w}x${box.h} ${element.screenshotFrame ? "px" : "screen-px"}`
		: " @ bounds-unknown";
	return `  #${element.index} ${element.role} ${JSON.stringify(label)}${where}${elementStateToken(element)}`;
}

function actionPayload(
	action: string,
	result: { isError: boolean; structured: Record<string, unknown> | null; message: string },
): Record<string, unknown> {
	return {
		ok: !result.isError,
		action,
		...(result.message ? { message: result.message } : {}),
		...(result.structured ?? {}),
		verdict: classifyVerdict(result),
	};
}

// ---------------------------------------------------------------------------
// Capture + dispatch
// ---------------------------------------------------------------------------

async function resolveTarget(
	client: CuaDriverClient,
	args: ComputerToolInput,
): Promise<{ target: { pid: number; window_id: number | null; app: string } | null; error?: string }> {
	const pid = positiveInt(args.pid);
	const windowId = positiveInt(args.window_id);
	if (pid !== null) {
		return { target: { pid, window_id: windowId, app: args.app ?? "" } };
	}
	const listing = await client.callTool("list_windows", {});
	if (listing.isError) {
		return { target: null, error: `list_windows failed: ${listing.message}` };
	}
	const rawWindows = (listing.structured ?? {}) as { windows?: unknown; data?: { windows?: unknown } };
	const windows = parseWindows(rawWindows.windows ?? rawWindows.data?.windows);
	const onScreen = windows.filter((w) => !w.off_screen);
	if (onScreen.length === 0) {
		return {
			target: null,
			error: "No on-screen windows found. Call list_apps to see available app names, or run the computer-use doctor for display reachability.",
		};
	}
	if (args.app) {
		const wanted = args.app.trim().toLowerCase();
		const matches = onScreen.filter(
			(w) => w.app_name.toLowerCase().includes(wanted) || wanted.includes(w.app_name.toLowerCase()),
		);
		if (matches.length === 0) {
			return {
				target: null,
				error: `No on-screen window matched app=${JSON.stringify(args.app)}; call list_windows to see available app names (macOS may report localized names).`,
			};
		}
		const match = matches[0];
		return { target: { pid: match.pid, window_id: match.window_id, app: match.app_name } };
	}
	const frontmost = onScreen[0];
	return { target: { pid: frontmost.pid, window_id: frontmost.window_id, app: frontmost.app_name } };
}

async function doCapture(args: ComputerToolInput): Promise<AgentToolResult<Record<string, unknown>>> {
	const mode = args.mode ?? "som";
	const client = getClient();
	const { target, error } = await resolveTarget(client, args);
	if (!target) {
		return textResult({ ok: false, action: "capture", error });
	}
	const callArgs: Record<string, unknown> = { pid: target.pid };
	if (target.window_id !== null) {
		callArgs.window_id = target.window_id;
	}
	// Current cua-driver returns the structured element list only when asked: its
	// default `tree_format: "markdown"` carries no `elements`, which would leave
	// click-by-index with nothing to target. Older builds do not advertise these
	// properties, so each one is gated on the live schema.
	const supports = (property: string) => client.supportsInputProperty("get_window_state", property);
	if (supports("tree_format")) callArgs.tree_format = "elements";
	if (supports("max_elements")) callArgs.max_elements = MAX_AX_ELEMENTS;
	if (supports("timeout_ms")) callArgs.timeout_ms = AX_WALK_TIMEOUT_MS;
	if (supports("include_screenshot")) callArgs.include_screenshot = mode !== "ax";
	if (mode === "vision" && supports("include_accessibility_tree")) callArgs.include_accessibility_tree = false;
	// `since` returns only what changed since a previous snapshot of this window.
	// It needs that snapshot to still be the one this tool published.
	const key = targetKeyOf(target);
	const diffSince =
		args.since_last === true && lastSnapshotTarget === key && lastSnapshotId !== null && supports("since")
			? lastSnapshotId
			: null;
	if (diffSince) callArgs.since = diffSince;
	let result = await client.callTool("get_window_state", callArgs);
	if (result.isError && !result.images.length) {
		return textResult(actionPayload("capture", result));
	}
	// The standalone screenshot fallback below drops structuredContent, so read
	// the capture handle from the window-state result that actually produced it.
	let captureId = typeof result.structured?.capture_id === "string" ? result.structured.capture_id : null;
	const rawRevision = result.structured?.ui_tree_revision;
	const treeRevision =
		typeof rawRevision === "number" && Number.isInteger(rawRevision) && rawRevision >= 0 ? rawRevision : null;
	// vision: pixels only — prefer the cheaper standalone screenshot tool when advertised.
	// That image is a different capture, so it must not inherit the window-state
	// capture id: coordinates read from it would be admitted against the wrong PNG.
	if (mode === "vision" && client.hasTool("screenshot")) {
		const shot = await client.callTool("screenshot", { window_id: target.window_id, format: "jpeg", quality: 85 });
		if (!shot.isError && shot.images.length > 0) {
			result = shot;
			captureId = null;
		}
	}
	// Sticky target + snapshot tokens are set by ANY successful capture. A diff
	// does not re-list unchanged rows, so it merges into the existing token map
	// instead of replacing it.
	stickyTarget = target;
	zoomActiveFor = "";
	// Bind the next coordinate action to this exact capture: the driver admits
	// x/y against that PNG and refuses stale/mismatched points before dispatch.
	captureBinding = captureId ? { key, id: captureId } : null;
	treeRevisionBinding = treeRevision !== null ? { key, revision: treeRevision } : null;
	const elements = mode === "vision" ? [] : parseElements(result.structured?.elements);
	if (!diffSince) snapshotTokens = new Map();
	for (const element of elements) {
		if (element.token) {
			snapshotTokens.set(element.index, element.token);
		}
	}
	const visible = elements.slice(0, MAX_VISIBLE_ELEMENTS);
	const image = result.images[0];
	const truncated = elements.length - visible.length;
	const structured = result.structured ?? {};
	const snapshotId = typeof structured.snapshot_id === "string" ? structured.snapshot_id : null;
	const degradedReason = typeof structured.degraded_reason === "string" ? structured.degraded_reason : null;
	// `truncated` is the legacy flag; `elements_complete:false` is the explicit
	// "this tree is partial" claim (with a reason) on current builds.
	const treePartial = structured.truncated === true || structured.elements_complete === false;
	const truncationReason = typeof structured.truncation_reason === "string" ? structured.truncation_reason : null;
	const sinceStatus = typeof structured.since_status === "string" ? structured.since_status : null;
	if (snapshotId) {
		lastSnapshotId = snapshotId;
		lastSnapshotTarget = key;
	}
	// Dedup gate: omit the image when this frame is byte-identical to the last
	// delivered one for the same target and the omission streak is under cap.
	let omittedAsUnchanged = false;
	const targetKey = `${target.pid}:${target.window_id}`;
	if (image && mode !== "ax" && args.fresh !== true) {
		const digest = createHash("sha256").update(`${image.mimeType}:${image.data}`).digest("hex");
		if (digest === lastCaptureDigest && targetKey === lastCaptureTarget && unchangedStreak < MAX_UNCHANGED_STREAK) {
			unchangedStreak += 1;
			omittedAsUnchanged = true;
		} else {
			lastCaptureDigest = digest;
			lastCaptureTarget = targetKey;
			unchangedStreak = 0;
		}
	}
	const lines = [
		`capture mode=${mode} app=${JSON.stringify(target.app || "frontmost")}${diffSince ? ` diff-since=${diffSince}` : ""}`,
		`${elements.length} interactable element(s):`,
		...visible.map(elementLine),
	];
	if (diffSince) {
		lines.push(
			`diff: only changed rows are listed${sinceStatus ? ` (since_status=${sinceStatus})` : ""}. The driver publishes a new snapshot with this read, so tokens from the previous one are stale — re-capture without since_last before clicking an element that is not listed here.`,
		);
	}
	if (truncated > 0) {
		lines.push(`  (+${truncated} more; pass app= to narrow)`);
	}
	if (treePartial) {
		lines.push(
			`note: the element tree is partial${truncationReason ? ` (${truncationReason})` : ` at max_elements=${MAX_AX_ELEMENTS}`} — element indices are incomplete; narrow with app=/window_id, or capture mode='vision' for pixels only.`,
		);
	}
	if (degradedReason) {
		lines.push(
			`warning: degraded snapshot (${degradedReason}) — ${DEGRADED_HINTS[degradedReason] ?? "the view may be incomplete; verify before acting."}`,
		);
	}
	if (omittedAsUnchanged) {
		lines.push(
			`screen unchanged (${unchangedStreak === 1 ? "identical" : `identical for the ${unchangedStreak}th consecutive capture`}) — image omitted to save context; element indices and tokens above are still current.`,
		);
	}
	if (mode === "ax") {
		lines.push("(ax mode: tree only — no image; element indices still work for input actions)");
	}
	const content: AgentToolResult<Record<string, unknown>>["content"] = [{ type: "text", text: lines.join("\n") }];
	if (image && mode !== "ax" && !omittedAsUnchanged) {
		content.push({ type: "image", data: image.data, mimeType: image.mimeType });
	}
	return {
		content,
		details: {
			action: "capture",
			mode,
			app: target.app,
			pid: target.pid,
			windowId: target.window_id,
			elementCount: elements.length,
			...(snapshotId ? { snapshotId } : {}),
			...(captureId !== null ? { captureId } : {}),
			...(treeRevision !== null ? { treeRevision } : {}),
			...(diffSince ? { since: diffSince, diff: true } : {}),
			...(degradedReason ? { degradedReason } : {}),
		},
	};
}

async function doList(kind: "apps" | "windows"): Promise<AgentToolResult<Record<string, unknown>>> {
	const tool = kind === "apps" ? "list_apps" : "list_windows";
	const result = await getClient().callTool(tool, {});
	if (result.isError) {
		return textResult(actionPayload(tool, result));
	}
	const raw = (result.structured ?? {}) as {
		apps?: unknown;
		windows?: unknown;
		data?: { apps?: unknown; windows?: unknown };
	};
	const payload = raw[kind] ?? raw.data?.[kind] ?? [];
	return textResult({ ok: true, action: tool, [kind]: payload, count: Array.isArray(payload) ? payload.length : 0 });
}

/**
 * Read-only self-diagnosis: driver health_report when the connected build
 * advertises it (schema_version 1 contract), with a minimal fallback from
 * check_permissions. No input actions, no capture — safe to run any time.
 */
async function doDoctor(): Promise<AgentToolResult<Record<string, unknown>>> {
	const client = getClient();
	// hasTool reads the discovery map, which is populated on first connect —
	// doctor may be the very first call of the session, so start explicitly.
	await client.start();
	if (client.hasTool("health_report")) {
		const result = await client.callTool("health_report", {});
		if (result.isError) {
			return textResult(actionPayload("doctor", result));
		}
		const sc = (result.structured ?? {}) as {
			driver_version?: string;
			overall?: string;
			checks?: Array<{ name: string; status: string; message?: string; hint?: string }>;
		};
		const lines = [
			`doctor overall=${sc.overall ?? "unknown"} driver=${sc.driver_version ?? "?"}`,
			...(sc.checks ?? []).map(
				(c) =>
					`  [${c.status}] ${c.name}${c.message ? ` — ${c.message}` : ""}${c.hint ? `\n         hint: ${c.hint}` : ""}`,
			),
		];
		return textResult({
			ok: sc.overall === "ok",
			action: "doctor",
			overall: sc.overall,
			driverVersion: sc.driver_version,
			checks: sc.checks,
			message: lines.join("\n"),
		});
	}
	// Older builds: assemble a minimal report from what they do advertise.
	if (client.hasTool("check_permissions")) {
		const perms = await client.callTool("check_permissions", { prompt: false });
		const sc = (perms.structured ?? {}) as {
			accessibility?: boolean;
			screen_recording?: boolean;
			source?: string;
		};
		const lines = [
			"doctor overall=degraded driver=<pre-health_report build>",
			`  [${sc.accessibility ? "pass" : "fail"}] tcc_accessibility`,
			`  [${sc.screen_recording ? "pass" : "fail"}] tcc_screen_recording`,
			...(sc.source ? [`  (reported by ${sc.source})`] : []),
		];
		return textResult({
			ok: sc.accessibility === true && sc.screen_recording === true,
			action: "doctor",
			checks: [
				{ name: "tcc_accessibility", status: sc.accessibility ? "pass" : "fail" },
				{ name: "tcc_screen_recording", status: sc.screen_recording ? "pass" : "fail" },
			],
			message: lines.join("\n"),
		});
	}
	return textResult({
		ok: false,
		action: "doctor",
		error: "The connected cua-driver advertises neither health_report nor check_permissions; cannot self-diagnose.",
	});
}

/**
 * Crop a region of the last capture at native resolution (driver `zoom`).
 * Free and read-only: it publishes no new snapshot, so element tokens stay
 * valid. A coordinate action after a zoom sets `from_zoom` so the driver
 * translates the point back into window space.
 */
async function doZoom(args: ComputerToolInput): Promise<AgentToolResult<Record<string, unknown>>> {
	const client = getClient();
	if (!stickyTarget) {
		return textResult({
			ok: false,
			action: "zoom",
			code: "no_target",
			error: "No active window — call capture(app=...) first.",
		});
	}
	if (!client.hasTool("zoom")) {
		return textResult({
			ok: false,
			action: "zoom",
			code: "driver_tool_unavailable",
			error: "The connected cua-driver does not advertise a 'zoom' tool; update the driver to read small text at native resolution.",
		});
	}
	const raw = args.zoom_rect;
	const rect =
		Array.isArray(raw) &&
		raw.length === 4 &&
		raw.every((value) => typeof value === "number" && Number.isFinite(value))
			? raw
			: null;
	if (!rect) {
		return textResult({
			ok: false,
			action: "zoom",
			error: "zoom requires zoom_rect=[x1, y1, x2, y2] in the last capture's pixels (corners, not size).",
		});
	}
	if (stickyTarget.window_id === null) {
		return textResult({
			ok: false,
			action: "zoom",
			error: "zoom needs an exact window; capture with app= or pid+window_id first.",
		});
	}
	const callArgs: Record<string, unknown> = {
		window_id: stickyTarget.window_id,
		x1: rect[0],
		y1: rect[1],
		x2: rect[2],
		y2: rect[3],
	};
	if (client.supportsInputProperty("zoom", "pid")) callArgs.pid = stickyTarget.pid;
	const result = await client.callTool("zoom", callArgs);
	if (result.isError) {
		return textResult(actionPayload("zoom", result));
	}
	zoomActiveFor = targetKeyOf(stickyTarget);
	const image = result.images[0];
	const text = [
		`zoom ${rect.join(",")} on ${JSON.stringify(stickyTarget.app)} — native resolution crop; coordinates in this image are zoom-local.`,
		"A coordinate click after this sets from_zoom automatically; element indices and tokens are unchanged.",
	].join("\n");
	return {
		content: image
			? [
					{ type: "text", text },
					{ type: "image", data: image.data, mimeType: image.mimeType },
				]
			: [{ type: "text", text }],
		details: {
			action: "zoom",
			rect,
			app: stickyTarget.app,
			pid: stickyTarget.pid,
			windowId: stickyTarget.window_id,
		},
	};
}

/** Resolve an installed app by display name/bundle id (macOS launch_app/list_apps). */
async function resolveInstalledApp(
	client: ReturnType<typeof getClient>,
	wanted: string,
): Promise<{ readonly name: string; readonly bundleId?: string } | undefined> {
	const listing = await client.callTool("list_apps", {});
	if (listing.isError) return undefined;
	const sc = (listing.structured ?? {}) as Record<string, unknown>;
	const data = (sc.data ?? {}) as Record<string, unknown>;
	const rawApps = Array.isArray(sc.apps) ? sc.apps : Array.isArray(data.apps) ? data.apps : [];
	const wantedLower = wanted.trim().toLowerCase();
	const stripped = wantedLower.replace(/^apple\s+/, "");
	for (const raw of rawApps) {
		if (raw === null || typeof raw !== "object" || Array.isArray(raw)) continue;
		const app = raw as Record<string, unknown>;
		const name = typeof app.name === "string" ? app.name : "";
		const bundleId = typeof app.bundle_id === "string" ? app.bundle_id : undefined;
		if (name === "" && bundleId === undefined) continue;
		const nameLower = name.toLowerCase();
		const bundleLower = (bundleId ?? "").toLowerCase();
		if (
			bundleLower === wantedLower ||
			nameLower === wantedLower ||
			nameLower === stripped ||
			(nameLower !== "" && (wantedLower.endsWith(` ${nameLower}`) || stripped.endsWith(` ${nameLower}`)))
		) {
			return { name: name || bundleId || wanted, ...(bundleId ? { bundleId } : {}) };
		}
	}
	return undefined;
}

async function doLaunchApp(args: ComputerToolInput): Promise<AgentToolResult<Record<string, unknown>>> {
	const client = getClient();
	await client.start();
	const action = "launch_app";
	if (!client.hasTool("launch_app")) {
		return textResult({
			ok: false,
			action,
			code: "driver_tool_unavailable",
			error: "The connected cua-driver does not advertise launch_app. Update the driver, or open the app and capture it with focus_app.",
		});
	}
	const requestedApp = typeof args.app === "string" ? args.app.trim() : "";
	const requestedBundle = typeof args.bundle_id === "string" ? args.bundle_id.trim() : "";
	const appLooksLikeBundle = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(requestedApp);
	const launchArgs: Record<string, unknown> = {};
	if (requestedBundle !== "") launchArgs.bundle_id = requestedBundle;
	else if (appLooksLikeBundle) launchArgs.bundle_id = requestedApp;
	else if (requestedApp !== "") launchArgs.name = requestedApp;
	let launched = await client.callTool("launch_app", launchArgs);
	let resolvedName = requestedApp;
	let resolvedBundle = requestedBundle;
	if (launched.isError && (requestedApp !== "" || requestedBundle !== "")) {
		const resolved = await resolveInstalledApp(client, requestedBundle || requestedApp);
		if (resolved !== undefined) {
			resolvedName = resolved.name;
			resolvedBundle = resolved.bundleId ?? "";
			launched = await client.callTool(
				"launch_app",
				resolved.bundleId ? { bundle_id: resolved.bundleId } : { name: resolved.name },
			);
		}
	}
	if (launched.isError) {
		return textResult(actionPayload(action, launched));
	}
	const sc = (launched.structured ?? {}) as Record<string, unknown>;
	const data = (sc.data ?? {}) as Record<string, unknown>;
	const rawPid = typeof sc.pid === "number" ? sc.pid : typeof data.pid === "number" ? data.pid : null;
	const pid = rawPid !== null && Number.isInteger(rawPid) && rawPid > 0 ? rawPid : null;
	const rawWindows = Array.isArray(sc.windows) ? sc.windows : Array.isArray(data.windows) ? data.windows : [];
	const parsedWindows = parseWindows(rawWindows);
	const firstWindow = parsedWindows[0];
	const appName =
		typeof sc.name === "string"
			? sc.name
			: typeof data.name === "string"
				? data.name
				: resolvedName !== ""
					? resolvedName
					: resolvedBundle;
	if (pid !== null) {
		stickyTarget = { app: appName, pid, window_id: firstWindow?.window_id ?? null };
		snapshotTokens = new Map();
		treeRevisionBinding = null;
		captureBinding = null;
	}
	return textResult({
		ok: true,
		action: "launch_app",
		app: appName,
		...(typeof sc.bundle_id === "string" ? { bundleId: sc.bundle_id } : {}),
		...(pid !== null ? { pid } : {}),
		...(firstWindow?.window_id !== undefined ? { windowId: firstWindow.window_id } : {}),
		...(sc.launch_state !== undefined ? { launchState: sc.launch_state } : {}),
	});
}

async function doInput(
	args: ComputerToolInput,
	signal?: AbortSignal,
): Promise<AgentToolResult<Record<string, unknown>>> {
	const client = getClient();
	const action = args.action;
	if (action === "launch_app") return doLaunchApp(args);
	if (!stickyTarget) {
		return textResult({
			ok: false,
			action,
			code: "no_target",
			error: "No active window — call capture(app=...) first.",
		});
	}
	// Sticky-target guard: refuse a provable app mismatch rather than typing into the wrong window.
	// focus_app is the sanctioned way to switch targets, so it is not subject to this guard.
	if (action !== "focus_app" && typeof args.app === "string" && args.app.trim()) {
		const current = stickyTarget.app.trim().toLowerCase();
		const wanted = args.app.trim().toLowerCase();
		if (current && wanted && !current.includes(wanted) && !wanted.includes(current)) {
			return textResult({
				ok: false,
				action,
				code: "input_target_mismatch",
				error:
					`"${action}" would go to the current target ${JSON.stringify(stickyTarget.app)}, not ${JSON.stringify(args.app)} — ` +
					"input always hits the sticky target from the last capture/focus_app. Capture the requested app first, then retry.",
			});
		}
	}
	let tool = action;
	const toolArgs: Record<string, unknown> = {};

	switch (action) {
		case "click":
		case "double_click":
		case "right_click":
		case "middle_click": {
			tool = action === "double_click" ? "double_click" : "click";
			const button =
				action === "right_click" ? "right" : action === "middle_click" ? "middle" : (args.button ?? "left");
			toolArgs.button = button;
			if (args.element !== undefined) {
				toolArgs.element_index = args.element;
			} else if (Array.isArray(args.coordinate) && args.coordinate.length === 2) {
				toolArgs.x = args.coordinate[0];
				toolArgs.y = args.coordinate[1];
			} else {
				return textResult({ ok: false, action, error: "click requires element= or coordinate=[x, y]." });
			}
			if (args.modifiers?.length) {
				toolArgs.modifier = args.modifiers;
			}
			break;
		}
		case "drag": {
			if (
				args.element === undefined &&
				!(Array.isArray(args.from_coordinate) && Array.isArray(args.to_coordinate))
			) {
				return textResult({
					ok: false,
					action,
					error: "drag requires from_coordinate/to_coordinate or an element pair.",
				});
			}
			if (args.element !== undefined) {
				return textResult({
					ok: false,
					action,
					error: "drag supports coordinates only in this build; use from_coordinate/to_coordinate.",
				});
			}
			toolArgs.from_x = args.from_coordinate?.[0];
			toolArgs.from_y = args.from_coordinate?.[1];
			toolArgs.to_x = args.to_coordinate?.[0];
			toolArgs.to_y = args.to_coordinate?.[1];
			toolArgs.button = args.button ?? "left";
			break;
		}
		case "scroll": {
			toolArgs.direction = args.direction ?? "down";
			toolArgs.amount = Math.max(1, Math.min(50, Math.trunc(args.amount ?? 3)));
			if (args.element !== undefined) {
				toolArgs.element_index = args.element;
			} else if (Array.isArray(args.coordinate) && args.coordinate.length === 2) {
				toolArgs.x = args.coordinate[0];
				toolArgs.y = args.coordinate[1];
			}
			break;
		}
		case "type": {
			if (typeof args.text !== "string" || args.text.length === 0) {
				return textResult({ ok: false, action, error: "type requires text." });
			}
			tool = "type_text";
			toolArgs.text = args.text;
			// Windows XAML / WinUI3 / UWP controls need the UIA element; background
			// WM_CHAR does not reach their CoreInput dispatcher.
			if (args.element !== undefined) toolArgs.element_index = args.element;
			// Linux/Electron inputs that the AX path cannot focus: pixel-click the
			// field first, then type into it.
			if (
				Array.isArray(args.coordinate) &&
				args.coordinate.length === 2 &&
				client.supportsInputProperty(tool, "x") &&
				client.supportsInputProperty(tool, "y")
			) {
				toolArgs.x = args.coordinate[0];
				toolArgs.y = args.coordinate[1];
			}
			if (typeof args.delay_ms === "number" && client.supportsInputProperty(tool, "delay_ms")) {
				toolArgs.delay_ms = Math.max(0, Math.min(200, Math.trunc(args.delay_ms)));
			}
			break;
		}
		case "key": {
			if (typeof args.keys !== "string" || args.keys.length === 0) {
				return textResult({ ok: false, action, error: "key requires keys (e.g. 'return', 'cmd+s')." });
			}
			const combo = parseKeyCombo(args.keys);
			if (!combo) {
				return textResult({ ok: false, action, error: `Could not parse key from '${args.keys}'.` });
			}
			const mods = driverModifiers(combo.mods);
			if (mods.length > 0) {
				tool = "hotkey";
				toolArgs.keys = [...mods, combo.key];
			} else {
				tool = "press_key";
				toolArgs.key = combo.key;
			}
			break;
		}
		case "set_value": {
			if (args.element === undefined) {
				return textResult({ ok: false, action, error: "set_value requires element= (element index)." });
			}
			if (typeof args.value !== "string") {
				return textResult({ ok: false, action, error: "set_value requires value." });
			}
			toolArgs.element_index = args.element;
			toolArgs.value = args.value;
			break;
		}
		case "focus_app": {
			const requested = args.app ?? args.bundle_id;
			if (!requested) {
				return textResult({ ok: false, action, error: "focus_app requires app." });
			}
			let focusApp = requested;
			if (/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(requested)) {
				const resolved = await resolveInstalledApp(client, requested);
				if (resolved !== undefined) focusApp = resolved.name;
			}
			const { target, error } = await resolveTarget(client, { ...args, app: focusApp });
			if (!target) {
				return textResult({ ok: false, action, error });
			}
			stickyTarget = target;
			snapshotTokens = new Map();
			treeRevisionBinding = null;
			if (args.raise_window === true && client.hasTool("bring_to_front") && target.window_id !== null) {
				const focused = await client.callTool("bring_to_front", { pid: target.pid, window_id: target.window_id });
				if (focused.isError) {
					return textResult(actionPayload("focus_app", focused));
				}
			}
			return textResult({
				ok: true,
				action: "focus_app",
				app: target.app,
				pid: target.pid,
				window_id: target.window_id,
			});
		}
		default:
			return textResult({ ok: false, action, error: `unknown action ${action}` });
	}

	// Older Windows builds expose `click` with a count but no `double_click`
	// tool. Prefer the dedicated tool when present, otherwise express the same
	// action as `click(count: 2)`.
	if (tool === "double_click" && !client.hasTool("double_click") && client.supportsInputProperty("click", "count")) {
		tool = "click";
		toolArgs.count = 2;
	}

	// Snapshot freshness: attach the element's token so the driver reports an
	// explicit "stale" instead of silently re-resolving to a different element.
	if (typeof toolArgs.element_index === "number") {
		const token = snapshotTokens.get(toolArgs.element_index);
		const acceptsToken = client.supportsInputProperty(tool, "element_token");
		// Current drivers identify elements on action tools by snapshot token and
		// refuse a bare `element_index` (indices are snapshot-scoped). Prefer the
		// token; when none is held, fail closed with the fix instead of sending an
		// index the driver cannot resolve.
		if (token && acceptsToken) {
			toolArgs.element_token = token;
			delete toolArgs.element_index;
		} else if (acceptsToken) {
			return textResult({
				ok: false,
				action,
				code: "stale_element_token",
				error: `No current element token for #${toolArgs.element_index} — a newer snapshot (or a since_last diff) retired it. Capture again without since_last, then use the new element index.`,
			});
		} else if (
			typeof lastSnapshotId === "string" &&
			lastSnapshotTarget === targetKeyOf(stickyTarget) &&
			client.supportsInputProperty(tool, "snapshot_id")
		) {
			// Older builds take index + snapshot_id, which pins the same snapshot.
			toolArgs.snapshot_id = lastSnapshotId;
		}
	}
	// A driver build may rename tools (e.g. "type" → "type_text"); calling an
	// unadvertised name surfaces as a confusing permission refusal downstream,
	// so fail here with the actionable name mismatch instead.
	if (!client.hasTool(tool)) {
		return textResult({
			ok: false,
			action,
			code: "driver_tool_unavailable",
			error: `The connected cua-driver does not advertise a '${tool}' tool — its build may have renamed it. Check the driver version and update this tool's action mapping.`,
		});
	}
	// Foreground delivery is only sent when the live schema accepts it; older
	// drivers must not silently downgrade to background.
	if (args.delivery_mode === "foreground") {
		if (!client.supportsInputProperty(tool, "delivery_mode")) {
			return textResult({
				ok: false,
				action,
				code: "foreground_unsupported",
				error: "The connected cua-driver does not accept delivery_mode; foreground delivery is unavailable.",
			});
		}
		toolArgs.delivery_mode = "foreground";
	}

	// Target addressing is per-tool: current drivers take `target`, older ones
	// take legacy pid/window_id (the two cannot be combined).
	const callArgs = { ...targetArgs(client, tool, stickyTarget), ...toolArgs };
	// A coordinate after a zoom refers to the zoom crop; let the driver translate
	// it back to window space.
	if (
		typeof toolArgs.x === "number" &&
		zoomActiveFor === targetKeyOf(stickyTarget) &&
		client.supportsInputProperty(tool, "from_zoom")
	) {
		callArgs.from_zoom = true;
	}
	// The tree revision protects element actions the same way capture_id protects
	// coordinates: if a later read changed the tree, refuse before delivering input.
	const usesElement =
		typeof callArgs.element_token === "string" ||
		typeof callArgs.element_index === "number" ||
		typeof callArgs.snapshot_id === "string";
	if (
		usesElement &&
		treeRevisionBinding !== null &&
		treeRevisionBinding.key === targetKeyOf(stickyTarget) &&
		client.supportsInputProperty(tool, "ui_tree_revision")
	) {
		callArgs.ui_tree_revision = treeRevisionBinding.revision;
	}

	// Coordinate actions are admitted against the exact capture they were planned
	// from (stale, mismatched, or out-of-bounds points are refused before any
	// input). The driver consumes the id, so the binding is one-shot; zoom-relative
	// points are not capture-bound and keep `from_zoom` instead.
	const sendsPoint = typeof callArgs.x === "number" && typeof callArgs.y === "number";
	const boundCapture =
		sendsPoint &&
		callArgs.from_zoom !== true &&
		stickyTarget.window_id !== null &&
		captureBinding !== null &&
		captureBinding.key === targetKeyOf(stickyTarget) &&
		client.supportsInputProperty(tool, "capture_id")
			? captureBinding.id
			: null;
	if (boundCapture) {
		callArgs.capture_id = boundCapture;
		captureBinding = null;
	}
	if (signal?.aborted) {
		return textResult({ ok: false, action, code: "aborted", error: "aborted before input was sent" });
	}
	const result = await client.callTool(tool, callArgs);
	const payload = {
		...actionPayload(action, result),
		// Make the card and the model's own result text name the window that
		// actually received the input, not just the optional app argument.
		app: stickyTarget.app,
		pid: stickyTarget.pid,
		...(stickyTarget.window_id !== null ? { windowId: stickyTarget.window_id } : {}),
	};

	// Optional follow-up capture — never after a failure (a normal-looking
	// screenshot would suggest success).
	if (args.capture_after === true && !result.isError) {
		const followUp = await doCapture({ ...args, action: "capture", mode: "som" });
		const captureText = followUp.content[0];
		const text = `${JSON.stringify(payload)}\n\n${captureText?.type === "text" ? captureText.text : ""}`;
		const image = followUp.content.find((block) => block.type === "image");
		return {
			content: image ? [{ type: "text", text }, image] : [{ type: "text", text }],
			details: { ...payload, followUpCapture: followUp.details },
		};
	}
	return textResult(payload);
}

/** Resolve the control a run_steps expect/wait_for step names, by element index or label. */
function resolveStepControl(
	elements: ReadonlyMap<number, PlannerElementInfo>,
	record: Record<string, unknown>,
): PlannerElementInfo | undefined {
	const byIndex =
		typeof record.element === "number" && Number.isInteger(record.element) ? elements.get(record.element) : undefined;
	if (byIndex !== undefined) return byIndex;
	if (typeof record.label === "string" && record.label.trim() !== "") {
		const lookup = buildControlIndex(elements.values()).lookup(record.label);
		if (lookup.kind === "found") return elements.get(lookup.entry.index);
	}
	return undefined;
}

/** Whether an element's reported native state satisfies a condition; undefined when the driver does not report that state. */
function stateFieldMatches(element: PlannerElementInfo, condition: string): boolean | undefined {
	switch (condition) {
		case "selected":
			return element.selected;
		case "unselected":
			return element.selected === undefined ? undefined : !element.selected;
		case "checked":
			return element.checked;
		case "unchecked":
			return element.checked === undefined ? undefined : !element.checked;
		case "expanded":
			return element.expanded;
		case "collapsed":
			return element.expanded === undefined ? undefined : !element.expanded;
		default:
			return undefined;
	}
}

/**
 * Capture fresh accessibility state and check that the control a step names is
 * in the expected native state. `expect` checks once; `wait_for` polls until
 * the deadline. Fails closed when the control is missing, the driver does not
 * report the state, or the state does not match — a recipe checkpoint must not
 * pass on an unconfirmed state.
 */
async function checkStepControlState(
	shared: Record<string, unknown>,
	record: Record<string, unknown>,
	condition: string,
	poll: boolean,
	timeoutMs: number,
): Promise<{ readonly ok: boolean; readonly error?: string }> {
	const deadline = Date.now() + (poll ? timeoutMs : 0);
	let lastError = "the control state was not confirmed";
	for (;;) {
		const cap = await doCapture({ ...shared, action: "capture", mode: "ax" } as ComputerToolInput);
		const first = cap.content[0];
		const text = first !== undefined && first.type === "text" ? first.text : "";
		const element = resolveStepControl(parsePlannerElements(text), record);
		if (element === undefined) {
			lastError =
				typeof record.label === "string" && record.label.trim() !== ""
					? `no visible control is labelled ${JSON.stringify(record.label)}`
					: `element ${String(record.element)} is not in the current capture`;
		} else {
			const matches = stateFieldMatches(element, condition);
			if (matches === true) return { ok: true };
			lastError =
				matches === undefined
					? `the driver does not report the ${condition} state for this control`
					: `the control is present but its ${condition} state was not confirmed`;
		}
		if (Date.now() >= deadline) return { ok: false, error: lastError };
		await new Promise((resolve) => setTimeout(resolve, STEP_POLL_MS));
	}
}

async function doRunSteps(
	args: ComputerToolInput,
	signal?: AbortSignal,
): Promise<AgentToolResult<Record<string, unknown>>> {
	const rawSteps = (args as unknown as { steps?: unknown }).steps;
	if (!Array.isArray(rawSteps) || rawSteps.length === 0 || rawSteps.length > MAX_COMPUTER_BATCH_STEPS) {
		return textResult({
			ok: false,
			action: "run_steps",
			error: `run_steps requires steps: 1-${MAX_COMPUTER_BATCH_STEPS} input actions.`,
		});
	}
	const shared = {
		...(args.delivery_mode ? { delivery_mode: args.delivery_mode } : {}),
		...(args.app !== undefined ? { app: args.app } : {}),
		...(args.pid !== undefined ? { pid: args.pid } : {}),
		...(args.window_id !== undefined ? { window_id: args.window_id } : {}),
	};

	// Validate the whole batch before the first action (Opensky: validate the entire
	// batch before the first action). A bad later step must not leave earlier ones applied.
	for (let index = 0; index < rawSteps.length; index++) {
		const position = index + 1;
		const raw = rawSteps[index];
		if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
			return textResult({
				ok: false,
				action: "run_steps",
				completed: 0,
				failedStep: position,
				error: "Each step must be an object with an action.",
			});
		}
		const record = raw as Record<string, unknown>;
		const action = typeof record.action === "string" ? record.action : "";
		if (!action || action === "run_steps" || !COMPUTER_STEP_ACTIONS.has(action)) {
			return textResult({
				ok: false,
				action: "run_steps",
				completed: 0,
				failedStep: position,
				error: `Step ${position} has unsupported action ${JSON.stringify(action || record.action)}.`,
			});
		}
		if (record.capture_after === true) {
			return textResult({
				ok: false,
				action: "run_steps",
				completed: 0,
				failedStep: position,
				error: "Steps cannot set capture_after; set capture_after on run_steps for one follow-up capture.",
			});
		}
		if (action === "wait") continue;
		if (action === "expect" || action === "wait_for") {
			const condition = typeof record.state === "string" ? record.state : "";
			if (!STATE_CONDITIONS.has(condition)) {
				return textResult({
					ok: false,
					action: "run_steps",
					completed: 0,
					failedStep: position,
					error: `Step ${position} (${action}) requires state: one of ${[...STATE_CONDITIONS].join(", ")}.`,
				});
			}
			continue;
		}
		const step = { ...shared, ...record, action, capture_after: false } as unknown as ComputerToolInput;
		const blocked = rejectUnsafe(action, step);
		if (blocked) {
			return textResult({
				...(JSON.parse(blocked) as Record<string, unknown>),
				action: "run_steps",
				completed: 0,
				failedStep: position,
			});
		}
	}

	let completed = 0;
	// The target the batch started on; a focus_app step legitimately switches it.
	let expectedTarget = stickyTarget !== null ? targetKeyOf(stickyTarget) : null;
	for (let index = 0; index < rawSteps.length; index++) {
		const position = index + 1;
		if (signal?.aborted) {
			return textResult({
				ok: false,
				action: "run_steps",
				completed,
				failedStep: position,
				error: "run_steps aborted",
			});
		}
		const record = rawSteps[index] as Record<string, unknown>;
		const action = record.action as string;
		if (action === "wait") {
			const seconds = Math.max(0, Math.min(30, typeof record.seconds === "number" ? record.seconds : 1));
			await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
			completed++;
			continue;
		}
		if (action === "expect" || action === "wait_for") {
			const condition = typeof record.state === "string" ? record.state : "";
			const timeoutMs = Math.max(
				0,
				Math.min(30000, typeof record.timeout_ms === "number" ? record.timeout_ms : 4000),
			);
			const check = await checkStepControlState(shared, record, condition, action === "wait_for", timeoutMs);
			if (!check.ok) {
				return textResult({
					ok: false,
					action: "run_steps",
					completed,
					failedStep: position,
					error: `Step ${position} (${action}) failed: ${check.error ?? "state not confirmed"}.`,
				});
			}
			completed++;
			continue;
		}
		// Recheck the target just before input: the sticky target must still exist and
		// match the one the batch started on (focus_app legitimately switches it).
		if (stickyTarget === null) {
			return textResult({
				ok: false,
				action: "run_steps",
				completed,
				failedStep: position,
				error: "No active window — capture the target before running steps.",
			});
		}
		if (expectedTarget !== null && targetKeyOf(stickyTarget) !== expectedTarget) {
			return textResult({
				ok: false,
				action: "run_steps",
				completed,
				failedStep: position,
				error: "The active target window changed during the batch; the remaining steps were not sent.",
			});
		}
		const step = { ...shared, ...record, action, capture_after: false } as unknown as ComputerToolInput;
		const result = await doInput(step, signal);
		const details = result.details as Record<string, unknown> | undefined;
		if (details?.ok === false) {
			return textResult({
				ok: false,
				action: "run_steps",
				completed,
				failedStep: position,
				error: typeof details.error === "string" ? details.error : "Step failed",
				last: details,
			});
		}
		if (action === "focus_app") {
			expectedTarget = stickyTarget !== null ? targetKeyOf(stickyTarget) : expectedTarget;
		}
		completed++;
	}
	const summary = { ok: true, action: "run_steps", count: completed, steps: rawSteps.length };
	if (args.capture_after !== true) return textResult(summary);
	const followUp = await doCapture({ ...args, action: "capture", mode: "som" });
	const captureText = followUp.content[0];
	const text = `${JSON.stringify(summary)}\n\n${captureText?.type === "text" ? captureText.text : ""}`;
	const image = followUp.content.find((block) => block.type === "image");
	return {
		content: image ? [{ type: "text", text }, image] : [{ type: "text", text }],
		details: { ...summary, followUpCapture: followUp.details },
	};
}

function textResult(payload: Record<string, unknown>): AgentToolResult<Record<string, unknown>> {
	return { content: [{ type: "text", text: JSON.stringify(payload) }], details: payload };
}

interface ComputerDispatchOptions {
	readonly signal?: AbortSignal;
	readonly ctx?: ExtensionToolContext;
}

const RECIPE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** Project-scope recipe store path; mirrors extensions/recipe/index.ts (kept local to avoid a core→extension import). */
function recipeStorePath(cwd: string, name: string): string {
	return join(cwd, ".a-coder-cli", "recipes", `${name}.js`);
}

async function doTask(
	params: ComputerToolInput,
	options: ComputerDispatchOptions,
): Promise<AgentToolResult<Record<string, unknown>>> {
	const ctx = options.ctx;
	if (ctx === undefined || ctx.modelRegistry === undefined) {
		return textResult({ ok: false, action: "task", error: "planner task needs a session model context" });
	}
	const plannerVision = ctx.model?.input.includes("image") === true;
	const runMode = params.run_mode === "dry_run" || params.run_mode === "guide" ? params.run_mode : "act";
	const taskParams: ComputerTaskParams = {
		task: params.task,
		max_steps: params.max_steps,
		run_mode: runMode,
		app: params.app,
		pid: params.pid,
		window_id: params.window_id,
		learn_recipe: params.learn_recipe,
	};
	const result = await runComputerTask(
		{
			capture: async (input): Promise<ComputerTaskCapture> => {
				const captured = await doCapture({
					action: "capture",
					mode: plannerVision ? "som" : "ax",
					fresh: true,
					...(input.app !== undefined ? { app: input.app } : {}),
					...(input.pid !== undefined ? { pid: input.pid } : {}),
					...(input.window_id !== undefined ? { window_id: input.window_id } : {}),
				} as ComputerToolInput);
				const details = captured.details as Record<string, unknown> | undefined;
				const textBlock = captured.content.find((block) => block.type === "text");
				const imageBlock = captured.content.find((block) => block.type === "image");
				const text = textBlock?.type === "text" ? textBlock.text : "";
				const image =
					imageBlock?.type === "image" ? { data: imageBlock.data, mimeType: imageBlock.mimeType } : undefined;
				if (details?.ok === false || (image === undefined && plannerVision)) {
					throw new Error(typeof details?.error === "string" ? details.error : "capture returned no screenshot");
				}
				const pid = typeof details?.pid === "number" ? details.pid : null;
				const windowId = typeof details?.windowId === "number" ? details.windowId : null;
				const target =
					pid === null
						? null
						: {
								app: typeof details?.app === "string" ? details.app : "",
								pid,
								window_id: windowId,
							};
				const captureId = typeof details?.captureId === "string" ? details.captureId : undefined;
				const treeRevision = typeof details?.treeRevision === "number" ? details.treeRevision : undefined;
				return {
					text,
					...(image !== undefined ? { image } : {}),
					target,
					...(captureId !== undefined ? { captureId } : {}),
					...(treeRevision !== undefined ? { treeRevision } : {}),
					digest: createHash("sha256")
						.update(text)
						.update(image?.data ?? "")
						.digest("hex"),
				};
			},
			act: async (action) => {
				const input = action as unknown as ComputerToolInput;
				const blocked = rejectUnsafe(input.action, input);
				if (blocked !== null) {
					const details = JSON.parse(blocked) as Record<string, unknown>;
					return { ok: false, text: blocked, details: { ...details, ok: false } };
				}
				const acted = await dispatch(input.action, input, options);
				const details = (acted.details ?? {}) as Record<string, unknown>;
				const textBlock = acted.content.find((block) => block.type === "text");
				const text = textBlock?.type === "text" ? textBlock.text : "";
				const ok = acted.isError !== true && details.ok !== false && typeof details.error !== "string";
				return { ok, text, details };
			},
			wait: async (seconds, waitSignal) => {
				const ms = Math.max(0, Math.min(30, seconds)) * 1000;
				await new Promise<void>((resolve, reject) => {
					if (waitSignal?.aborted) {
						reject(new Error("aborted"));
						return;
					}
					const timer = setTimeout(() => {
						waitSignal?.removeEventListener("abort", onAbort);
						resolve();
					}, ms);
					const onAbort = () => {
						clearTimeout(timer);
						reject(new Error("aborted"));
					};
					waitSignal?.addEventListener("abort", onAbort, { once: true });
				});
			},
			confirm: async (title, message, signal) => {
				if (!ctx.hasUI || typeof ctx.ui?.confirm !== "function") return "unavailable";
				// Pass the run's abort signal so a Stop/takeover dismisses the dialog.
				const approved = await ctx.ui.confirm(title, message, signal ? { signal } : undefined);
				return approved ? "approved" : "declined";
			},
			// Write an approved learned-recipe draft to the project recipe store.
			saveRecipe: async (name, code) => {
				if (!RECIPE_NAME_PATTERN.test(name)) return undefined;
				const path = recipeStorePath(ctx.cwd, name);
				await mkdir(dirname(path), { recursive: true });
				await writeFile(path, code, "utf8");
				return path;
			},
			// Probe driver capabilities for user-activity signals. Returns undefined
			// when the driver exposes neither pointer nor window signals, so the loop
			// degrades to the abort signal + admission checks.
			sampleTakeoverSignals: async (): Promise<TakeoverSignals | undefined> => {
				const client = getClient();
				let cursor: TakeoverSignals["cursor"];
				if (client.hasTool("get_cursor_position")) {
					try {
						const pos = await client.callTool("get_cursor_position", {});
						if (!pos.isError) {
							const sc = (pos.structured ?? {}) as Record<string, unknown>;
							const x = typeof sc.x === "number" ? sc.x : undefined;
							const y = typeof sc.y === "number" ? sc.y : undefined;
							if (x !== undefined && y !== undefined) cursor = { x, y };
						}
					} catch {
						// Degrade: pointer signals are optional.
					}
				}
				let frontWindow: TakeoverSignals["frontWindow"];
				try {
					const listing = await client.callTool("list_windows", {});
					if (!listing.isError) {
						const raw = (listing.structured ?? {}) as { windows?: unknown; data?: { windows?: unknown } };
						const windows = parseWindows(raw.windows ?? raw.data?.windows);
						const front = windows.find((w) => !w.off_screen);
						if (front !== undefined) frontWindow = { pid: front.pid, windowId: front.window_id };
					}
				} catch {
					// Degrade: window signals are optional.
				}
				if (cursor === undefined && frontWindow === undefined) return undefined;
				return {
					...(cursor !== undefined ? { cursor } : {}),
					...(frontWindow !== undefined ? { frontWindow } : {}),
				};
			},
		},
		taskParams,
		ctx,
		options.signal,
	);
	const { finalImage, finalCaptureText, ...rest } = result;
	const details: Record<string, unknown> = {
		...rest,
		action: "task",
		...(finalCaptureText !== undefined ? { finalCaptureText } : {}),
	};
	const content: AgentToolResult<Record<string, unknown>>["content"] = [{ type: "text", text: JSON.stringify(rest) }];
	if (finalImage !== undefined) {
		content.push({ type: "image", data: finalImage.data, mimeType: finalImage.mimeType });
	}
	return { content, details };
}

async function dispatch(
	action: string,
	params: ComputerToolInput,
	options: ComputerDispatchOptions = {},
): Promise<AgentToolResult<Record<string, unknown>>> {
	if (action === "capture") {
		return doCapture(params);
	}
	if (action === "task") {
		return doTask(params, options);
	}
	if (action === "list_apps" || action === "list_windows") {
		return doList(action === "list_apps" ? "apps" : "windows");
	}
	if (action === "wait") {
		const seconds = Math.max(0, Math.min(30, params.seconds ?? 1));
		await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
		return textResult({ ok: true, action: "wait", seconds });
	}
	if (action === "doctor") {
		return doDoctor();
	}
	if (action === "zoom") {
		return doZoom(params);
	}
	if (action === "run_steps") {
		return doRunSteps(params, options.signal);
	}
	return doInput(params, options.signal);
}

// ---------------------------------------------------------------------------
// TUI rendering
// ---------------------------------------------------------------------------

type ComputerRenderResult = {
	content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
	details?: unknown;
};

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function stringField(record: Record<string, unknown> | undefined, key: string): string | undefined {
	const value = record?.[key];
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

function numberField(record: Record<string, unknown> | undefined, key: string): number | undefined {
	const value = record?.[key];
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function point(value: unknown): [number, number] | undefined {
	return Array.isArray(value) &&
		value.length >= 2 &&
		typeof value[0] === "number" &&
		typeof value[1] === "number" &&
		Number.isFinite(value[0]) &&
		Number.isFinite(value[1])
		? [value[0], value[1]]
		: undefined;
}

function pointLabel(value: unknown): string | undefined {
	const p = point(value);
	return p ? `(${p[0]}, ${p[1]})` : undefined;
}

function rectLabel(value: unknown): string | undefined {
	if (
		!Array.isArray(value) ||
		value.length < 4 ||
		value.slice(0, 4).some((part) => typeof part !== "number" || !Number.isFinite(part))
	) {
		return undefined;
	}
	return `(${value[0]}, ${value[1]}) → (${value[2]}, ${value[3]})`;
}

function oneLine(value: string, max = 80): string {
	const plain = stripAnsi(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
	const compact = plain.replace(/\s+/g, " ").trim();
	return compact.length > max ? `${compact.slice(0, max - 1)}…` : compact;
}

function quoted(value: string, max = 36): string {
	return JSON.stringify(oneLine(value, max));
}

function computerTarget(action: string, args: Record<string, unknown>): string {
	const app = oneLine(stringField(args, "app") ?? "", 80) || undefined;
	const pid = numberField(args, "pid");
	const windowId = numberField(args, "window_id");
	let base = app;
	if (!base) {
		if (windowId !== undefined) base = `window ${windowId}`;
		else if (pid !== undefined) base = `pid ${pid}`;
		else base = action === "capture" ? "frontmost window" : "current window";
	}
	const parts = [base];
	if (app && windowId !== undefined) parts.push(`window ${windowId}`);
	else if (app && pid !== undefined) parts.push(`pid ${pid}`);
	else if (!app && windowId !== undefined && pid !== undefined) parts.push(`pid ${pid}`);
	return parts.join(" · ");
}

function formatComputerCall(args: Record<string, unknown>, theme: Theme): string {
	const action = oneLine(stringField(args, "action") ?? "", 32) || undefined;
	const title = theme.fg("toolTitle", theme.bold("computer"));
	if (!action) return title;
	const target = computerTarget(action, args);
	const prefix = (verb: string, targetText = target) =>
		`${title} ${theme.fg("accent", verb)}${targetText ? ` ${theme.fg("toolOutput", targetText)}` : ""}`;
	const suffix = (detail: string | undefined) => (detail ? theme.fg("muted", ` · ${detail}`) : "");
	const delivery = stringField(args, "delivery_mode") === "foreground" ? "foreground" : undefined;
	const after = args.capture_after === true ? "capture after" : undefined;
	const element = numberField(args, "element");
	const at = element !== undefined ? `#${element}` : pointLabel(args.coordinate);

	switch (action) {
		case "capture": {
			const mode = oneLine(stringField(args, "mode") ?? "som", 16).toUpperCase();
			return (
				prefix("capture") +
				suffix([mode, args.since_last === true ? "diff" : undefined].filter(Boolean).join(" · "))
			);
		}
		case "click":
		case "double_click":
		case "right_click":
		case "middle_click": {
			const button = oneLine(stringField(args, "button") ?? "", 12) || undefined;
			let verb =
				action === "double_click"
					? "double-click"
					: action === "right_click"
						? "right-click"
						: action === "middle_click"
							? "middle-click"
							: button && button !== "left"
								? `${button}-click`
								: "click";
			const modifiers = Array.isArray(args.modifiers)
				? args.modifiers
						.filter((value): value is string => typeof value === "string" && value.length > 0)
						.map((value) => oneLine(value, 12))
				: [];
			if (modifiers.length > 0) verb = `${modifiers.join("+")}+${verb}`;
			return prefix(verb) + suffix([at, delivery, after].filter(Boolean).join(" · "));
		}
		case "drag": {
			const from = pointLabel(args.from_coordinate);
			const to = pointLabel(args.to_coordinate);
			const span = from && to ? `${from} → ${to}` : undefined;
			return prefix("drag") + suffix([span, delivery, after].filter(Boolean).join(" · "));
		}
		case "scroll": {
			const direction = oneLine(stringField(args, "direction") ?? "down", 12) || "down";
			const amount = numberField(args, "amount") ?? 3;
			return prefix("scroll") + suffix([`${direction} ${amount}`, at, delivery, after].filter(Boolean).join(" · "));
		}
		case "type": {
			const text = stringField(args, "text");
			return (
				prefix("type", target ? `into ${target}` : undefined) +
				suffix([text ? quoted(text) : undefined, delivery, after].filter(Boolean).join(" · "))
			);
		}
		case "key": {
			const keys = stringField(args, "keys");
			return (
				prefix("press", target ? `in ${target}` : undefined) +
				suffix([keys ? oneLine(keys, 48) : undefined, delivery, after].filter(Boolean).join(" · "))
			);
		}
		case "set_value": {
			const value = stringField(args, "value");
			return (
				prefix("set") +
				suffix(
					[
						element !== undefined
							? `#${element}${value ? ` = ${quoted(value, 28)}` : ""}`
							: value
								? quoted(value, 28)
								: undefined,
						delivery,
						after,
					]
						.filter(Boolean)
						.join(" · "),
				)
			);
		}
		case "focus_app": {
			return prefix("focus") + suffix(args.raise_window === true ? "raise window" : undefined);
		}
		case "launch_app": {
			const app = oneLine(stringField(args, "app") ?? stringField(args, "bundle_id") ?? "", 40) || undefined;
			return prefix("launch") + suffix(app);
		}
		case "zoom": {
			return prefix("zoom") + suffix([rectLabel(args.zoom_rect), "native crop"].filter(Boolean).join(" · "));
		}
		case "wait": {
			const seconds = numberField(args, "seconds") ?? 1;
			return `${title} ${theme.fg("accent", "wait")} ${theme.fg("toolOutput", `${seconds}s`)}`;
		}
		case "run_steps": {
			const steps = Array.isArray(args.steps) ? args.steps.length : 0;
			return prefix(`run ${steps} step${steps === 1 ? "" : "s"}`) + suffix(after);
		}
		case "task": {
			const task = oneLine(stringField(args, "task") ?? "", 60);
			const mode = oneLine(stringField(args, "run_mode") ?? "act", 12);
			return (
				prefix("task") + suffix([mode !== "act" ? mode : undefined, task || undefined].filter(Boolean).join(" · "))
			);
		}
		case "list_apps":
			return `${title} ${theme.fg("accent", "list apps")}`;
		case "list_windows":
			return `${title} ${theme.fg("accent", "list windows")}`;
		case "doctor":
			return `${title} ${theme.fg("accent", "doctor")}`;
		default:
			return prefix(action);
	}
}

function parseResultDetails(result: ComputerRenderResult): Record<string, unknown> | undefined {
	const direct = asRecord(result.details);
	if (direct) return direct;
	const output = getTextOutput(result, false).trim();
	if (!output.startsWith("{") && !output.startsWith("[")) return undefined;
	try {
		return asRecord(JSON.parse(output));
	} catch {
		return undefined;
	}
}

function prettyComputerOutput(output: string): string {
	const trimmed = output.trim();
	if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return output;
	try {
		const value: unknown = JSON.parse(trimmed);
		return value && typeof value === "object" ? JSON.stringify(value, null, 2) : output;
	} catch {
		return output;
	}
}

function formatComputerResult(
	args: Record<string, unknown>,
	result: ComputerRenderResult,
	options: { expanded: boolean; isPartial: boolean },
	theme: Theme,
	isError: boolean,
	showImages: boolean,
): string {
	const details = parseResultDetails(result);
	const action = oneLine(stringField(details, "action") ?? stringField(args, "action") ?? "computer", 32);
	const app = oneLine(stringField(details, "app") ?? computerTarget(action, args), 80);
	const verdict = asRecord(details?.verdict);
	const decision = stringField(verdict, "decision");
	const code = oneLine(stringField(details, "code") ?? "", 40) || undefined;
	const error = stringField(details, "error") ?? stringField(details, "message");
	const hint = stringField(verdict, "hint");
	const degradedReason = stringField(details, "degradedReason");
	const degraded = degradedReason ? oneLine(degradedReason, 60) : undefined;
	const ok = !isError && details?.ok !== false && !error;
	const hasImage = result.content.some((block) => block.type === "image");
	const elements = numberField(details, "elementCount") ?? 0;
	const count = numberField(details, "count") ?? 0;
	const seconds = numberField(details, "seconds") ?? 1;
	const mode = oneLine(stringField(details, "mode") ?? stringField(args, "mode") ?? "som", 16).toUpperCase();
	const isDiff = details?.diff === true || stringField(details, "since") !== undefined;
	let headline: string;

	if (!ok) {
		const summary = [action, app, code ?? "failed"].filter(Boolean).join(" · ");
		headline = formatHeadline("error", theme, summary);
	} else if (decision) {
		const glyph =
			decision === "done"
				? theme.fg("success", "✓")
				: decision === "escalate"
					? theme.fg("error", "!")
					: theme.fg("warning", "⚠");
		const label = decision === "done" ? "done" : decision === "escalate" ? "escalate" : "verify";
		headline = `${glyph} ${theme.fg("toolOutput", [action, label, app].filter(Boolean).join(" · "))}`;
	} else {
		let stats: string;
		switch (action) {
			case "capture":
				stats = `${app} · ${elements} ${isDiff ? "changed " : ""}element${elements === 1 ? "" : "s"} · ${mode}${hasImage ? " · screenshot" : ""}${isDiff ? " · diff" : ""}${degraded ? " · degraded" : ""}`;
				break;
			case "zoom": {
				const rect = rectLabel(details?.rect);
				stats = `${app}${rect ? ` · ${rect}` : ""} · native crop${hasImage ? " · screenshot" : ""}`;
				break;
			}
			case "list_apps":
				stats = `${count} app${count === 1 ? "" : "s"}`;
				break;
			case "list_windows":
				stats = `${count} window${count === 1 ? "" : "s"}`;
				break;
			case "wait":
				stats = `waited ${seconds}s`;
				break;
			case "focus_app":
				stats = `focused ${app}`;
				break;
			case "doctor":
				stats = "driver report";
				break;
			case "task": {
				const status = oneLine(stringField(details, "status") ?? "done", 24);
				const steps = numberField(details, "steps") ?? 0;
				const mode = oneLine(stringField(details, "runMode") ?? "act", 12);
				stats = `${status} · ${steps} step${steps === 1 ? "" : "s"}${mode !== "act" ? ` · ${mode}` : ""}`;
				break;
			}
			default:
				stats = `${action} delivered${app ? ` · ${app}` : ""}`;
				break;
		}
		headline = formatHeadline("success", theme, stats);
	}

	let text = headline;
	const detail = !ok ? [error, hint].filter(Boolean).join(" — ") : hint;
	if (detail) {
		const color = !ok || decision === "escalate" ? "error" : decision === "verify_fresh_state" ? "warning" : "muted";
		text += `\n${theme.fg(color, oneLine(detail, 160))}`;
	}
	if (options.expanded) {
		const output = getTextOutput(result, showImages).trim();
		if (output) text += `\n${theme.fg("toolOutput", prettyComputerOutput(output))}`;
	}
	return text;
}

// ---------------------------------------------------------------------------
// Tool definition
// ---------------------------------------------------------------------------

export function createComputerToolDefinition(): ToolDefinition<typeof computerSchema, Record<string, unknown>> {
	return {
		name: "computer",
		label: "Computer",
		description:
			"Drive the desktop via cua-driver — screenshots, mouse, keyboard, scroll, drag — on macOS, Windows, and Linux. " +
			"Input is background-first: it routes to the target window without stealing the user's cursor or focus, and each " +
			"result carries a verdict telling you the next step (done / verify with a fresh capture / escalate). Workflow: " +
			"action='capture' (mode 'som' gives numbered element overlays), then click by element index; re-capture after " +
			"state-changing actions (or pass capture_after=true), and use action='zoom' when small text needs native " +
			"resolution. Never repeat confirmed input, and re-capture to verify an " +
			"unverifiable one before retrying. For multi-step, visual or exploratory goals, use action='task' with a natural-language task: the active planner model observes each fresh capture, chooses one action at a time, verifies with the decision model, and runs a bounded observe→plan→act loop (run_mode act|dry_run|guide, max_steps 1-30). Destructive system shortcuts and dangerous shell-payload typing are hard-blocked.",
		promptSnippet: "Control the desktop via cua-driver; use action='task' for multi-step planner loops",
		parameters: computerSchema,
		renderCall(args, theme, context) {
			const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
			text.setText(formatComputerCall(args as Record<string, unknown>, theme));
			return text;
		},
		renderResult(result, options, theme, context) {
			const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
			text.setText(
				formatComputerResult(
					context.args as Record<string, unknown>,
					result as ComputerRenderResult,
					options,
					theme,
					context.isError,
					context.showImages,
				),
			);
			return text;
		},
		async execute(_toolCallId, params: ComputerToolInput, signal, _onUpdate, ctx) {
			const action = params.action;
			const blocked = rejectUnsafe(action, params);
			if (blocked) {
				return textResult(JSON.parse(blocked) as Record<string, unknown>);
			}
			try {
				return await dispatch(action, params, { signal, ctx });
			} catch (error) {
				// Backend failures (missing binary, failed MCP handshake) surface
				// as tool results with an install hint, not thrown errors. A
				// missing driver gets platform-matched install commands so the
				// user can fix it from the failure alone.
				const install: DriverInstallGuidance | undefined = resolveDriverCommand().installed
					? undefined
					: (getDriverInstallGuidance() ?? undefined);
				return textResult({
					ok: false,
					action,
					code: "backend_unavailable",
					error: error instanceof Error ? error.message : String(error),
					...(install ? { install } : {}),
					hint: install
						? "Not installed yet. Run the commands in 'install.commands' on this machine (they place the binary in 'install.binDir', which a-coder checks automatically), or point A_CODER_CUA_DRIVER_CMD at the binary. Once connected, action='doctor' reports health and TCC grants."
						: "If the driver is installed, check the computerUse setting and the A_CODER_CUA_DRIVER_CMD path; once the driver connects, action='doctor' reports its health and TCC grants.",
				});
			}
		},
	};
}

export function createComputerTool(): AgentTool<typeof computerSchema> {
	return wrapToolDefinition(createComputerToolDefinition());
}

/** Reset cached driver state (test seam). Returns the pending teardown so a caller that owns the
 *  driver's temporary directory can wait for the process to exit before deleting it. */
export function resetComputerToolState(): Promise<void> {
	const stopping = cachedClient?.stop() ?? Promise.resolve();
	cachedClient = null;
	clearTarget();
	return stopping;
}

/** Driver availability probe for status surfaces. */
export function computerUseAvailability(): { installed: boolean; command?: string } {
	const availability = resolveDriverCommand();
	return { installed: availability.installed, command: availability.command };
}
