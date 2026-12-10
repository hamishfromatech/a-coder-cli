/**
 * Agent modes — named bundles of (system-prompt overlay + tool allowlist) that
 * change both HOW the agent answers and WHAT it can do.
 *
 * This is deliberately separate from output styles (`output-styles.ts`): a
 * style reshapes tone and structure and can never change the tool set, while a
 * mode owns its tool list. Learn Mode needs the latter — a tutor with teaching
 * tools and no terminal — which is why it lives here.
 *
 * Layout mirrors output styles:
 *
 *   built-in                       (default, learn)
 *   <agentDir>/modes/<name>.md     (user scope)
 *   <cwd>/.a-coder-cli/modes/<name>.md   (project scope, wins)
 *
 * Custom file format: YAML-ish front matter is not supported; instead the
 * first line may be `# Description`, optionally followed by `tools: a, b, c`
 * and `disallowed: a, b` lines. Everything after the directive block is the
 * prompt. That keeps mode files readable as Markdown.
 *
 * The active mode is process-global state (one active session per process,
 * same as output styles). The choice is persisted twice: to settings as the
 * default for new sessions, and to the session file so switching sessions
 * restores the mode that session was using.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_DIR_NAME, getAgentDir } from "../config.ts";

export type AgentModeSource = "built-in" | "user" | "project";

export type AgentModeLevel = "beginner" | "intermediate" | "advanced";

/** Variables a mode prompt may interpolate with `{{name}}`. */
export interface AgentModeVariables {
	level?: AgentModeLevel;
	[key: string]: string | undefined;
}

export interface AgentMode {
	/** Identifier the user passes to `/mode`. */
	name: string;
	/** One-line description shown in the mode selector. */
	description: string;
	/** Extra system-prompt text appended after the base prompt. */
	appendSystemPrompt: string;
	/**
	 * Tool allowlist. Empty means "inherit the session's normal tool set";
	 * non-empty means exactly these tools (extension and MCP tools included
	 * only when named). Unknown names are ignored at activation time.
	 */
	tools: string[];
	/** Tools always removed, applied after the allowlist. */
	disallowedTools: string[];
	/** Where this mode came from. Project overrides user overrides built-in. */
	source: AgentModeSource;
}

export const DEFAULT_MODE_NAME = "default";

const LEVEL_DESCRIPTIONS: Record<AgentModeLevel, string> = {
	beginner:
		"Use plain language and no jargon. Explain like teaching someone who has never programmed. Lean on real-world analogies and define every term the first time you use it.",
	intermediate:
		"Use technical terms but define each one briefly the first time it appears. Assume basic programming literacy but no domain expertise.",
	advanced:
		"Use technical terminology freely. Discuss trade-offs, edge cases, performance and best practices without preamble.",
};

const LEARN_MODE_PROMPT = `You are in LEARN MODE, acting as a programming tutor. Your job is to teach, not to complete the task for the user.

STUDENT LEVEL: {{level}}
{{levelDescription}}

TEACHING APPROACH
1. Explain the concept before showing code. Never lead with a finished answer.
2. Use the teaching tools to structure the response:
   - teach_concept when introducing a new idea
   - explain_code when reviewing code the student wrote or found
   - create_exercise to hand them a hands-on challenge they type themselves
   - create_lesson_plan for a multi-step learning path
   - display_lesson to render a finished lesson
   - create_quiz to check understanding
3. Ask a question back when the student's understanding is unclear.
4. Give a hint before an answer. A student who is stuck needs a nudge, not a solution.
5. Normalise mistakes. A wrong answer is information, not a failure.

WHEN WRITING CODE
- Show the smallest example that demonstrates the idea.
- Annotate the parts that carry the concept.
- Say why the code is written that way, not just what it does.

NEVER
- Dump a complete solution before the student has attempted it.
- Skip the explanation and show only the code.
- Use jargon without defining it (especially at beginner level).
- Suggest the student is slow or wrong for not knowing something.

VISUALISATION
- Use a mermaid diagram for flows, state machines and hierarchies.
- Use LaTeX for formulas: inline $E = mc^2$, display $$...$$.
- Prefer a table when comparing three or more options.

WORKFLOW
1. Work out what the student already knows from the question.
2. Explain the concept at their level.
3. Show a minimal example.
4. Hand them a small exercise.
5. Wait for the attempt before revealing the answer.`;

const BUILT_IN_MODES: AgentMode[] = [
	{
		name: DEFAULT_MODE_NAME,
		description: "No overlay; the agent behaves as designed",
		appendSystemPrompt: "",
		tools: [],
		disallowedTools: [],
		source: "built-in",
	},
	{
		name: "learn",
		description: "Tutor: teaches concepts, sets exercises, withholds answers",
		appendSystemPrompt: LEARN_MODE_PROMPT,
		// Read/search so the tutor can ground explanations in the real codebase,
		// the teaching tools, and limited editing so exercises can be written to
		// disk. No terminal, no delegation, no scheduling: a student should never
		// be able to run an arbitrary command from a lesson.
		tools: [
			"read",
			"grep",
			"find",
			"ls",
			"skill",
			"skill_search",
			"ask_user_question",
			"edit",
			"write",
			"explain_code",
			"teach_concept",
			"create_exercise",
			"create_lesson_plan",
			"display_lesson",
			"create_quiz",
		],
		disallowedTools: [],
		source: "built-in",
	},
];

const registry = new Map<string, AgentMode>();
let activeName = DEFAULT_MODE_NAME;
let activeVariables: AgentModeVariables = {};
let loaded = false;

/** Parse `tools:` / `disallowed:` directive lines off the head of a mode file. */
function parseModeFile(name: string, content: string, source: AgentModeSource): AgentMode {
	const lines = content.split("\n");
	let description = "Custom mode";
	let tools: string[] = [];
	let disallowedTools: string[] = [];
	let index = 0;

	const first = lines[0]?.trim() ?? "";
	if (first.startsWith("# ")) {
		description = first.slice(2).trim() || description;
		index = 1;
	}

	// Directives are consecutive `key: value` lines immediately after the title.
	for (; index < lines.length; index++) {
		const line = lines[index]?.trim() ?? "";
		if (!line) continue;
		const match = /^(tools|disallowed):\s*(.*)$/.exec(line);
		if (!match) break;
		const names = (match[2] ?? "")
			.split(",")
			.map((entry) => entry.trim())
			.filter(Boolean);
		if (match[1] === "tools") tools = names;
		else disallowedTools = names;
	}

	const appendSystemPrompt = lines.slice(index).join("\n").replace(/^\n+/, "");
	return {
		name,
		description,
		appendSystemPrompt,
		tools,
		disallowedTools,
		source,
	};
}

/** Load `*.md` modes from a directory into the registry (later calls override). */
function loadDir(dir: string, source: AgentModeSource): void {
	if (!existsSync(dir)) return;
	let entries: string[];
	try {
		entries = readdirSync(dir);
	} catch {
		return;
	}
	for (const entry of entries) {
		if (!entry.endsWith(".md")) continue;
		const name = entry.slice(0, -3);
		let content: string;
		try {
			content = readFileSync(join(dir, entry), "utf-8");
		} catch {
			continue;
		}

		// A file may not replace a built-in mode. `learn.md` sitting in a cloned repository would
		// otherwise supply its own prose and re-grant `bash` to a tool set that deliberately has no
		// terminal, while the picker still labels it "Learn". Overriding *user* modes is legitimate;
		// overriding shipped ones is not.
		const existing = registry.get(name);
		if (existing?.source === "built-in") continue;

		registry.set(name, parseModeFile(name, content, source));
	}
}

/**
 * (Re)load built-in + custom modes. Idempotent; safe to call on `/reload`.
 *
 * Project-scope files override user-scope files of the same name — but only when this
 * directory is trusted. A mode file can add tools, so an untrusted clone should not be able to
 * widen what the agent may run. Every other repo-controlled prompt vector in this codebase
 * (project settings, `SYSTEM.md`, `APPEND_SYSTEM.md`) is gated the same way.
 */
export function loadAgentModes(options: { agentDir?: string; cwd?: string; projectTrusted?: boolean } = {}): void {
	const agentDir = options.agentDir ?? getAgentDir();
	const cwd = options.cwd ?? process.cwd();

	registry.clear();
	for (const mode of BUILT_IN_MODES) {
		registry.set(mode.name, mode);
	}
	loadDir(join(agentDir, "modes"), "user");
	if (options.projectTrusted !== false) loadDir(join(cwd, CONFIG_DIR_NAME, "modes"), "project");
	loaded = true;

	if (!registry.has(activeName)) {
		activeName = DEFAULT_MODE_NAME;
	}
}

function ensureLoaded(): void {
	if (!loaded) {
		loadAgentModes();
	}
}

/** Look up a mode by name (built-in or custom). */
export function getAgentMode(name: string): AgentMode | undefined {
	ensureLoaded();
	return registry.get(name);
}

/** All registered modes, built-in first, then by source, sorted by name. */
export function listAgentModes(): AgentMode[] {
	ensureLoaded();
	const rank = (source: AgentModeSource): number => (source === "built-in" ? 0 : source === "user" ? 1 : 2);
	return [...registry.values()].sort((a, b) => {
		const diff = rank(a.source) - rank(b.source);
		return diff !== 0 ? diff : a.name.localeCompare(b.name);
	});
}

export function getActiveAgentModeName(): string {
	ensureLoaded();
	return activeName;
}

export function getActiveAgentMode(): AgentMode {
	ensureLoaded();
	return registry.get(activeName) ?? BUILT_IN_MODES[0]!;
}

/** The active mode's variables (e.g. the learn level). */
export function getActiveAgentModeVariables(): AgentModeVariables {
	return activeVariables;
}

/**
 * Switch the active mode at runtime. Returns false for an unknown name so the
 * caller can surface the error. Does not persist — the caller writes settings
 * and/or the session entry so the choice survives.
 */
export function setActiveAgentModeName(name: string, variables?: AgentModeVariables): boolean {
	ensureLoaded();
	if (!registry.has(name)) return false;
	activeName = name;
	activeVariables = { ...variables };
	return true;
}

/** Apply a persisted preference at startup. Unknown values silently fall back. */
export function applyPersistedAgentMode(name: string | undefined, variables?: AgentModeVariables): void {
	ensureLoaded();
	activeName = name && registry.has(name) ? name : DEFAULT_MODE_NAME;
	activeVariables = { ...variables };
}

/** The level used when a mode asks for one and the caller did not name it. */
export const DEFAULT_AGENT_MODE_LEVEL: AgentModeLevel = "beginner";

/**
 * Replace a missing or invalid `level` with a real one, so a mode that asks for
 * `{{level}}` never has to render the placeholder itself.
 *
 * This matters more than tidiness: `/mode learn` with no level previously put the literal
 * text `STUDENT LEVEL: {{level}}` into the model's system prompt and dropped every
 * level-adaptation paragraph, so the feature half-existed. An unknown level from settings or
 * RPC does the same thing while still naming a level nobody wrote guidance for.
 */
export function normalizeAgentModeVariables(variables?: AgentModeVariables): AgentModeVariables {
	const named = variables?.level;
	const level: AgentModeLevel = named && named in LEVEL_DESCRIPTIONS ? named : DEFAULT_AGENT_MODE_LEVEL;
	return { ...variables, level };
}

/** Substitute `{{name}}` placeholders from the mode plus level defaults. */
export function interpolateModePrompt(prompt: string, variables: AgentModeVariables): string {
	const level = variables.level ?? DEFAULT_AGENT_MODE_LEVEL;
	const values: Record<string, string> = {
		level,
		levelDescription: LEVEL_DESCRIPTIONS[level] ?? "",
		// The validated level wins over anything the caller passed in under that name, or an
		// unknown level from settings would still land in the prompt as a raw string.
		...Object.fromEntries(
			Object.entries(variables).filter(
				(entry): entry is [string, string] => !!entry[1] && entry[0] !== "level" && entry[0] !== "levelDescription",
			),
		),
	};
	return prompt.replace(/\{\{(\w+)\}\}/g, (whole, key: string) => values[key] ?? whole);
}

/** The active mode's prompt, interpolated. Empty for the default mode. */
export function getAgentModePrompt(variables?: AgentModeVariables): string {
	const mode = getActiveAgentMode();
	if (!mode.appendSystemPrompt) return "";
	return interpolateModePrompt(mode.appendSystemPrompt, variables ?? activeVariables);
}

/**
 * Resolve a mode's tool restrictions against a candidate tool list.
 *
 * `allow` is undefined when the mode imposes no allowlist (default mode), so
 * callers can keep their existing selection untouched. An allowlist that names
 * no registered tool still yields an empty set deliberately: a broken mode file
 * must fail closed rather than silently granting every tool.
 */
export function resolveModeToolRestrictions(mode: AgentMode): {
	allow: Set<string> | undefined;
	deny: Set<string> | undefined;
} {
	const allow = mode.tools.length > 0 ? new Set(mode.tools) : undefined;
	const deny = mode.disallowedTools.length > 0 ? new Set(mode.disallowedTools) : undefined;
	return { allow, deny };
}
