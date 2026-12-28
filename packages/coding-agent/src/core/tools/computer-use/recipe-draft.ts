/**
 * Builds a sanitized, editable recipe draft from the semantic steps of a successful
 * computer-task planner run.
 *
 * A learned draft cuts against the documented hand-authored-recipe philosophy, so it is
 * only produced on an explicit request and is a *starting point*, never a finished recipe:
 * the caller shows it for review and saves it only on explicit approval. This module is
 * pure — it turns recorded steps into draft text and does no I/O.
 *
 * Sanitization rules (nothing sensitive is ever emitted as a literal):
 *  - typed text and set values become named `args.*` placeholders
 *  - pixel coordinates become `args.*` placeholders (fragile, and labels are preferred)
 *  - screenshots are never embedded
 *  - control labels/roles/apps/keys are recorded as JSON-escaped string literals, so an
 *    adversarial label or typed value cannot break out of the generated source
 *  - runtime secrets are never recorded: every typed value is placeholdered regardless of
 *    content, so a password or token typed into a field never appears in the draft
 *
 * Replayability: element indices from the original capture are capture-specific, so the
 * draft re-finds each control by label (and role) in a fresh capture via a `byLabel`
 * helper instead of baking in the index.
 */

/** One recorded planner action, reduced to the fields a recipe draft can use. */
export interface RecipeDraftStep {
	readonly action: string;
	/** Control label resolved from the element index, when the action targeted one. */
	readonly label?: string;
	/** Control role resolved from the element index, when the action targeted one. */
	readonly role?: string;
	/** Pixel coordinate, when the action targeted coordinates rather than a labelled control. */
	readonly coordinate?: readonly [number, number];
	/** Drag source pixel coordinate. */
	readonly fromCoordinate?: readonly [number, number];
	/** Drag target pixel coordinate. */
	readonly toCoordinate?: readonly [number, number];
	/** Typed text; always placeholdered, never emitted literally. */
	readonly text?: string;
	/** Key or combo, e.g. "return" or "cmd+s". */
	readonly key?: string;
	/** Scroll direction. */
	readonly direction?: string;
	/** Scroll wheel ticks. */
	readonly amount?: number;
	/** Wait seconds. */
	readonly seconds?: number;
	/** set_value option label/value; placeholdered like typed text. */
	readonly value?: string;
	/** focus_app / launch_app display name. */
	readonly app?: string;
	/** launch_app bundle id. */
	readonly bundleId?: string;
}

export interface RecipeDraftRequest {
	/** The natural-language task the planner ran; recorded as a one-line comment. */
	readonly task: string;
	/** The capture target the steps ran against, when known. */
	readonly target?: {
		readonly app?: string;
		readonly pid?: number;
		readonly windowId?: number | null;
	} | null;
	readonly steps: readonly RecipeDraftStep[];
}

export interface RecipeDraft {
	/** The generated JavaScript recipe source. */
	readonly code: string;
	/** A kebab-case recipe name suggested from the task. */
	readonly suggestedName: string;
	/** The `args.*` placeholder names the draft expects the runner to fill. */
	readonly placeholders: readonly string[];
	/** Human-readable notes about what was sanitized or could not be captured. */
	readonly notes: readonly string[];
	readonly stepCount: number;
}

const MAX_NAME_LENGTH = 64;

/** Lowercase, collapse separators to hyphens, and cap the length. */
function slugify(raw: string): string {
	const slug = raw
		.toLowerCase()
		.normalize("NFKD")
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, MAX_NAME_LENGTH)
		.replace(/-+$/g, "");
	return slug === "" ? "learned-recipe" : slug;
}

/** A JSON string literal: valid, escaped JavaScript source that cannot break out of quotes. */
function literal(value: string): string {
	return JSON.stringify(value);
}

/** Collapse a task or label to a single printable line for use in a `//` comment. */
function commentLine(raw: string): string {
	return (
		raw
			.replace(/[\r\n]+/g, " ")
			// eslint-disable-next-line no-control-regex
			.replace(/[\u0000-\u001f\u007f]/g, "")
			.trim()
	);
}

/** Turn a control label into a camelCase placeholder base, e.g. "Search Field" -> "searchField". */
function labelToIdentifier(label: string | undefined, fallback: string): string {
	if (label === undefined) return fallback;
	const words = label
		.toLowerCase()
		.normalize("NFKD")
		.replace(/[^a-z0-9]+/g, " ")
		.trim()
		.split(" ")
		.filter((word) => word !== "");
	if (words.length === 0) return fallback;
	const [first, ...rest] = words;
	const head = first.replace(/[^a-z0-9]/g, "");
	const camel =
		head + rest.map((word) => word.charAt(0).toUpperCase() + word.slice(1).replace(/[^A-Za-z0-9]/g, "")).join("");
	const safe = camel.replace(/^[^a-z]/i, "");
	return safe === "" ? fallback : safe;
}

/** Mints unique, meaningful `args.*` placeholder names, de-duplicating with a numeric suffix. */
class PlaceholderMinter {
	private readonly used = new Map<string, number>();
	private readonly minted: string[] = [];

	mint(base: string): string {
		const clean = base.replace(/[^A-Za-z0-9]/g, "") || "value";
		const identifier = (clean.charAt(0).toLowerCase() + clean.slice(1)).replace(/^[^a-z]/i, "") || "value";
		const seen = this.used.get(identifier) ?? 0;
		this.used.set(identifier, seen + 1);
		const name = seen === 0 ? identifier : `${identifier}${seen + 1}`;
		if (!this.minted.includes(name)) this.minted.push(name);
		return name;
	}

	get names(): readonly string[] {
		return [...this.minted];
	}
}

function isFinitePair(coordinate: readonly [number, number] | undefined): coordinate is readonly [number, number] {
	return coordinate !== undefined && Number.isFinite(coordinate[0]) && Number.isFinite(coordinate[1]);
}

interface BuiltStep {
	/** Source for the `desktop.act(action, options)` options object, or "" to skip the step. */
	readonly options: string;
	/** One-line description for the step comment. */
	readonly description: string;
	/** True when the step resolves a control by label and so needs a fresh capture. */
	readonly needsCapture: boolean;
}

function buildStep(step: RecipeDraftStep, index: number, minter: PlaceholderMinter, notes: string[]): BuiltStep {
	const quotedLabel = step.label !== undefined && step.label !== "" ? literal(step.label) : undefined;
	const roleArg = step.role !== undefined ? literal(step.role) : undefined;
	const labelCall =
		quotedLabel !== undefined
			? `byLabel(snap, ${quotedLabel}${roleArg !== undefined ? `, ${roleArg}` : ""})`
			: undefined;
	const describeTarget = quotedLabel !== undefined ? ` "${commentLine(step.label ?? "")}"` : "";

	const elementOrPlaceholder = (): { source: string; needsCapture: boolean } => {
		if (labelCall !== undefined) return { source: `element: ${labelCall}`, needsCapture: true };
		if (isFinitePair(step.coordinate)) {
			const name = minter.mint("coordinate");
			notes.push(
				`Step ${index}: pixel coordinate replaced with placeholder args.${name} (fragile; prefer a labelled control).`,
			);
			return { source: `coordinate: args.${name}`, needsCapture: false };
		}
		return { source: "", needsCapture: false };
	};

	switch (step.action) {
		case "click":
		case "double_click":
		case "right_click":
		case "middle_click": {
			const target = elementOrPlaceholder();
			if (target.source === "") notes.push(`Step ${index}: ${step.action} had no recorded target.`);
			return {
				options: target.source === "" ? "{}" : `{ ${target.source} }`,
				description: `${step.action}${describeTarget}`.trim(),
				needsCapture: target.needsCapture,
			};
		}
		case "drag": {
			const parts: string[] = [];
			if (labelCall !== undefined) parts.push(`element: ${labelCall}`);
			if (isFinitePair(step.fromCoordinate) || isFinitePair(step.toCoordinate)) {
				parts.push(
					`from_coordinate: args.${minter.mint("dragStart")}`,
					`to_coordinate: args.${minter.mint("dragEnd")}`,
				);
			}
			if (parts.length === 0) notes.push(`Step ${index}: drag had no recorded target.`);
			return {
				options: parts.length === 0 ? "{}" : `{ ${parts.join(", ")} }`,
				description: `drag${describeTarget}`.trim(),
				needsCapture: labelCall !== undefined,
			};
		}
		case "type": {
			const target = elementOrPlaceholder();
			const name = minter.mint(labelToIdentifier(step.label, "text"));
			notes.push(`Step ${index}: typed value replaced with placeholder args.${name}.`);
			const parts = [target.source, `text: args.${name}`].filter((part) => part !== "");
			return {
				options: `{ ${parts.join(", ")} }`,
				description: `type into${describeTarget || " (coordinate)"} (value placeholdered)`,
				needsCapture: target.needsCapture,
			};
		}
		case "set_value": {
			const target = elementOrPlaceholder();
			const name = minter.mint(labelToIdentifier(step.label, "value"));
			const parts = [target.source, `value: args.${name}`].filter((part) => part !== "");
			return {
				options: `{ ${parts.join(", ")} }`,
				description: `set value${describeTarget} (placeholdered)`,
				needsCapture: target.needsCapture,
			};
		}
		case "key": {
			if (step.key === undefined) {
				notes.push(`Step ${index}: key action had no key recorded.`);
				return { options: "{}", description: "key", needsCapture: false };
			}
			return {
				options: `{ key: ${literal(step.key)} }`,
				description: `key ${literal(step.key)}`,
				needsCapture: false,
			};
		}
		case "scroll": {
			const parts: string[] = [];
			if (step.direction !== undefined) parts.push(`direction: ${literal(step.direction)}`);
			if (step.amount !== undefined && Number.isFinite(step.amount))
				parts.push(`amount: ${Math.trunc(step.amount)}`);
			if (isFinitePair(step.coordinate)) {
				const name = minter.mint("coordinate");
				parts.push(`coordinate: args.${name}`);
			}
			return {
				options: parts.length === 0 ? "{}" : `{ ${parts.join(", ")} }`,
				description: `scroll${step.direction !== undefined ? ` ${step.direction}` : ""}`.trim(),
				needsCapture: false,
			};
		}
		case "wait": {
			const seconds =
				step.seconds !== undefined && Number.isFinite(step.seconds) ? Math.max(0, Math.min(30, step.seconds)) : 1;
			return { options: `{ seconds: ${seconds} }`, description: `wait ${seconds}s`, needsCapture: false };
		}
		case "focus_app":
		case "launch_app": {
			const parts: string[] = [];
			if (step.app !== undefined) parts.push(`app: ${literal(step.app)}`);
			if (step.bundleId !== undefined) parts.push(`bundle_id: ${literal(step.bundleId)}`);
			if (parts.length === 0) notes.push(`Step ${index}: ${step.action} had no app or bundle_id recorded.`);
			return {
				options: parts.length === 0 ? "{}" : `{ ${parts.join(", ")} }`,
				description: `${step.action}${step.app !== undefined ? ` ${literal(step.app)}` : ""}`.trim(),
				needsCapture: false,
			};
		}
		default:
			notes.push(`Step ${index}: unsupported action ${JSON.stringify(step.action)} was skipped.`);
			return { options: "", description: step.action, needsCapture: false };
	}
}

/** Build the `const TARGET = ...` source for the capture target. */
function targetSource(target: RecipeDraftRequest["target"]): string {
	if (target === undefined || target === null) return "{}";
	const parts: string[] = [];
	if (target.app !== undefined && target.app !== "") parts.push(`app: ${literal(target.app)}`);
	if (typeof target.pid === "number") parts.push(`pid: ${target.pid}`);
	if (typeof target.windowId === "number") parts.push(`window_id: ${target.windowId}`);
	return parts.length === 0 ? "{}" : `{ ${parts.join(", ")} }`;
}

/**
 * Turn recorded planner steps into a sanitized, editable recipe draft. Returns an empty
 * draft (no code) when there are no usable steps, so the caller can skip the save prompt.
 */
export function buildRecipeDraft(request: RecipeDraftRequest): RecipeDraft {
	const notes: string[] = [];
	const minter = new PlaceholderMinter();
	const steps = request.steps.filter((step) => step.action !== undefined && step.action !== "");
	const suggestedName = slugify(request.task);

	if (steps.length === 0) {
		return { code: "", suggestedName, placeholders: [], notes: ["No recorded actions to learn from."], stepCount: 0 };
	}

	const lines: string[] = [];
	lines.push("// Learned recipe draft — captured automatically from a computer task.");
	lines.push("// Review and edit before trusting it. Typed values, credentials and coordinates were");
	lines.push("// replaced with args.* placeholders, and controls are re-found by label in a fresh");
	lines.push("// capture so element indices from the original run are not baked in.");
	const taskComment = commentLine(request.task);
	if (taskComment !== "") lines.push(`// Source task: ${taskComment}`);
	lines.push("");
	lines.push(`const TARGET = ${targetSource(request.target)};`);
	lines.push("");
	lines.push("function byLabel(snap, label, role) {");
	lines.push("\tconst want = String(label).toLowerCase();");
	lines.push("\tconst roleOk = (element) => role === undefined || element.role === role;");
	lines.push(
		"\tconst exact = snap.elements.find((element) => element.name.toLowerCase() === want && roleOk(element));",
	);
	lines.push(
		"\tconst partial = snap.elements.find((element) => element.name.toLowerCase().includes(want) && roleOk(element));",
	);
	lines.push("\tconst hit = exact ?? partial;");
	lines.push("\tif (!hit) throw new Error('Control not found in capture: ' + label);");
	lines.push("\treturn Number(hit.ref);");
	lines.push("}");
	lines.push("");
	lines.push("// Establish the target window/app before the first action.");
	lines.push("await desktop.capture(TARGET);");

	for (const [position, step] of steps.entries()) {
		const built = buildStep(step, position + 1, minter, notes);
		if (built.options === "") continue;
		lines.push("");
		lines.push(`// ${position + 1}. ${built.description}`);
		if (built.needsCapture) {
			lines.push("{");
			lines.push("\tconst snap = await desktop.capture(TARGET);");
			lines.push(`\tawait desktop.act(${literal(step.action)}, ${built.options});`);
			lines.push("}");
		} else {
			lines.push(`await desktop.act(${literal(step.action)}, ${built.options});`);
		}
	}

	const code = `${lines.join("\n")}\n`;
	return { code, suggestedName, placeholders: minter.names, notes, stepCount: steps.length };
}
