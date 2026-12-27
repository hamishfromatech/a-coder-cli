/**
 * System prompt construction and project context loading
 */

import { join } from "node:path";
import { getSystemMessageText } from "@earendil-works/pi-ai";
import { getDocsPath, getExamplesPath, getReadmePath } from "../config.ts";
import { type AgentDefinition, formatAgentsSystemReminder } from "./agents/index.ts";
import { formatSkillsForPrompt, type Skill } from "./skills.ts";

export type AgentSurface = "cli" | "desktop" | "rpc" | "platform";

export interface BuildSystemPromptOptions {
	/** Runtime surface: terminal CLI, desktop GUI, generic RPC client, or a platform session worker. Default: cli. */
	surface?: AgentSurface;
	/** Custom system prompt (replaces default). */
	customPrompt?: string;
	/** Exact full prompt replacement (a before_agent_start override); projects over the rendered prompt. */
	forceSystemPrompt?: string;
	/** Tools to include in prompt. Default: [read, bash, edit, write] */
	selectedTools?: string[];
	/**
	 * Selected tools whose declarations requests leave out (`prepareLoadout` hidden declarations).
	 * They are reachable only through another tool, so the tool list and rules leave them out too.
	 */
	hiddenTools?: string[];
	/** Additional XML-wrapped prompt sections keyed by tag name (for example `codemode`). */
	sections?: Record<string, string>;
	/** Optional one-line tool snippets keyed by tool name. */
	toolSnippets?: Record<string, string>;
	/** Additional guideline bullets appended to the default system prompt guidelines. */
	promptGuidelines?: string[];
	/** Text to append to system prompt. */
	appendSystemPrompt?: string;
	/** Working directory. */
	cwd: string;
	/** Pre-loaded context files. */
	contextFiles?: Array<{ path: string; content: string }>;
	/** Persisted memory sections (global/workspace) injected at rebuild time. */
	memory?: Array<{ scope: string; path: string; content: string }>;
	/** Pre-loaded skills. */
	skills?: Skill[];
	/** Note appended after the skills section (e.g. when only a shortlist is shown). */
	skillsNote?: string;
	/** Connected MCP servers, listed by name so an unselected one stays findable. */
	mcpServers?: Array<{ name: string; description?: string }>;
	/** Pre-loaded sub-agent definitions (for the available-sub-agents system reminder). */
	agents?: AgentDefinition[];
}

export type NormalizedBuildSystemPromptOptions = BuildSystemPromptOptions & {
	selectedTools: string[];
	hiddenTools: string[];
	toolSnippets: Record<string, string>;
	promptGuidelines: string[];
	appendSystemPrompt: string;
	sections: Record<string, string>;
	contextFiles: Array<{ path: string; content: string }>;
	skills: Skill[];
};

const SYSTEM_PROMPT_SECTION_NAME = /^[a-z][a-z0-9_-]*$/;

/** Normalize prompt input into the mutable, collection-complete shape exposed to extensions. */
export function normalizeBuildSystemPromptOptions(input: BuildSystemPromptOptions): NormalizedBuildSystemPromptOptions {
	for (const name of Object.keys(input.sections ?? {})) {
		if (!SYSTEM_PROMPT_SECTION_NAME.test(name) || name === "preamble") {
			throw new Error(`Invalid system prompt section name: ${name}`);
		}
	}
	return {
		customPrompt: input.customPrompt,
		forceSystemPrompt: input.forceSystemPrompt,
		surface: input.surface,
		selectedTools: [...(input.selectedTools ?? ["read", "bash", "edit", "write"])],
		hiddenTools: [...(input.hiddenTools ?? [])],
		toolSnippets: { ...(input.toolSnippets ?? {}) },
		promptGuidelines: [...(input.promptGuidelines ?? [])],
		appendSystemPrompt: input.appendSystemPrompt ?? "",
		sections: { ...(input.sections ?? {}) },
		cwd: input.cwd,
		contextFiles: (input.contextFiles ?? []).map((file) => ({ ...file })),
		memory: input.memory ? input.memory.map((entry) => ({ ...entry })) : undefined,
		skills: (input.skills ?? []).map((skill) => ({ ...skill })),
		skillsNote: input.skillsNote,
		mcpServers: input.mcpServers ? input.mcpServers.map((server) => ({ ...server })) : undefined,
		agents: input.agents ? [...input.agents] : undefined,
	};
}

/**
 * Every connected server, one line each.
 *
 * Only the servers triage selected carry tool schemas, and a model that cannot
 * see what else exists either improvises with bash or decides the capability is
 * missing. A name and a one-line description is a few hundred tokens for the
 * whole fleet, and it is what makes `tool_search` usable.
 */
function renderMcpServers(servers: Array<{ name: string; description?: string }>): string {
	if (servers.length === 0) return "";
	const lines = servers.map((server) => {
		const description = server.description?.replace(/\s+/g, " ").trim();
		const summary = description && description.length > 120 ? `${description.slice(0, 120)}…` : description;
		return summary ? `- ${server.name}: ${summary}` : `- ${server.name}`;
	});
	return `\n\nConnected MCP servers (their tools are attached only when the task needs them; call tool_search with a server name to attach them):\n${lines.join("\n")}`;
}

export type SystemPromptSections = Record<string, string>;

function renderProjectContextBlock(contextFiles: Array<{ path: string; content: string }>): string {
	let block = "<project_context>\n\nProject-specific instructions and guidelines:\n\n";
	for (const { path: filePath, content } of contextFiles) {
		block += `<project_instructions path="${filePath}">\n${content}\n</project_instructions>\n\n`;
	}
	return `${block}</project_context>`;
}

/** Build the ordered, independently replaceable sections of the system prompt. */
export function buildSystemPromptSections(input: BuildSystemPromptOptions): SystemPromptSections {
	const options = normalizeBuildSystemPromptOptions(input);
	const {
		surface = "cli",
		customPrompt,
		selectedTools: providedSelectedTools,
		hiddenTools,
		sections: extraSections,
		toolSnippets,
		promptGuidelines,
		appendSystemPrompt,
		cwd,
		contextFiles: providedContextFiles,
		memory,
		skills: providedSkills,
		skillsNote,
		mcpServers: providedMcpServers,
		agents: providedAgents,
	} = options;
	const promptCwd = cwd.replace(/\\/g, "/");

	const now = new Date();
	const year = now.getFullYear();
	const month = String(now.getMonth() + 1).padStart(2, "0");
	const day = String(now.getDate()).padStart(2, "0");
	const date = `${year}-${month}-${day}`;

	const contextFiles = providedContextFiles ?? [];
	const skills = providedSkills ?? [];
	const mcpServers = providedMcpServers ?? [];
	const agents = providedAgents ?? [];
	const hidden = new Set(hiddenTools);
	const tools = (providedSelectedTools || ["read", "bash", "edit", "write"]).filter((name) => !hidden.has(name));
	const skillFileReadTool = (["read", "bash"] as const).find((tool) => tools.includes(tool));

	const sections: SystemPromptSections = {};

	if (customPrompt) {
		sections.preamble = customPrompt;
	} else {
		// Get absolute paths to documentation and examples
		const readmePath = getReadmePath();
		const docsPath = getDocsPath();
		const docsIndexPath = join(docsPath, "index.md");
		const examplesPath = getExamplesPath();

		// Build tools list based on selected tools.
		// A tool appears in Available tools only when the caller provides a one-line snippet.
		const visibleTools = tools.filter((name) => !!toolSnippets?.[name]);
		const toolsList =
			visibleTools.length > 0
				? visibleTools.map((name) => `- ${name}: ${toolSnippets![name]}`).join("\n")
				: "(none)";

		// Build guidelines based on which tools are actually available
		const guidelinesList: string[] = [];
		const guidelinesSet = new Set<string>();
		const addGuideline = (guideline: string): void => {
			if (guidelinesSet.has(guideline)) {
				return;
			}
			guidelinesSet.add(guideline);
			guidelinesList.push(guideline);
		};

		const hasBash = tools.includes("bash");
		const hasMcpTools = tools.some(
			(name) => name.startsWith("mcp__") || name === "mcp_list_resources" || name === "mcp_read_resource",
		);
		const hasGrep = tools.includes("grep");
		const hasFind = tools.includes("find");
		const hasLs = tools.includes("ls");

		// File exploration guidelines
		if (hasBash && !hasGrep && !hasFind && !hasLs) {
			addGuideline("Use bash for file operations like ls, rg, find");
		}

		for (const guideline of promptGuidelines ?? []) {
			const normalized = guideline.trim();
			if (normalized.length > 0) {
				addGuideline(normalized);
			}
		}

		// Cross-tool policy for the systems that are active in this session. Tool
		// definitions cover mechanics; these lines cover when to reach for them.
		if (tools.some((name) => name.startsWith("task_"))) {
			addGuideline(
				"Use the task graph for work that needs three or more steps, spans sessions, or has dependencies; keep one task list per project.",
			);
			addGuideline(
				"Create the whole plan in one task_create call with the tasks array, then wire dependencies with task_update. Do not create tasks one at a time.",
			);
		}
		if (tools.includes("spawn_subagent")) {
			addGuideline(
				"Use subagents for context-heavy exploration or independent work. Give each a self-contained task; use background mode only when you can continue independently.",
			);
		}
		if (tools.includes("run_workflow")) {
			addGuideline(
				"Use run_workflow for saved multi-agent scripts; use spawn_subagent for a single focused delegation.",
			);
		}
		if (tools.includes("team_create")) {
			addGuideline(
				"Use Agent Teams when teammates need to message each other; a single subagent is enough for one-off delegation.",
			);
		}
		if (hasMcpTools) {
			addGuideline(
				"When a connected MCP tool fits the task, use it directly instead of shelling out to the same service. Use mcp_list_resources / mcp_read_resource for MCP resources when they are available.",
			);
		}
		if (tools.includes("computer")) {
			addGuideline(
				"For multi-step, visual, or exploratory desktop/browser work, use `computer` action='task' — the observe → plan → act → verify planner loop — rather than scripting every step yourself or saving a one-off recipe. Use direct capture/click/type actions when the exact next step is already known.",
			);
			addGuideline(
				"For computer use, capture before acting, prefer background delivery, and re-capture after mutations; never repeat unverified input without checking state. If action='task' returns status \"needs_confirmation\" or \"stuck\", surface the pending action or blocker to the user instead of repeating it; use run_mode='dry_run' or 'guide' to plan or explain without posting input.",
			);
		}

		// Always include these
		addGuideline("Be concise in your responses");
		addGuideline("Show file paths clearly when working with files");
		addGuideline(
			"When the user asks you to create, edit, or build something, use the available tools immediately to execute the work. Do not stop after describing your plan.",
		);

		const guidelines = guidelinesList.map((g) => `- ${g}`).join("\n");

		sections.preamble = formatPreamble(surface);
		sections.tools = `Available tools in this session:
${toolsList}

The tool definitions in this request are authoritative. They may include extension, sub-agent, team, workflow, and MCP tools that are not repeated above; MCP tools are named mcp__<server>__<tool>, and connected servers may also expose mcp_list_resources / mcp_read_resource.`;
		sections.rules = `Guidelines:
${guidelines}`;
		sections.docs = `A-Coder documentation (read only when the user asks about A-Coder itself, its SDK, extensions, skills, desktop, MCP, computer use, office, workflows, or TUI):
- Documentation index: ${docsIndexPath}
- Additional docs: ${docsPath}
- Computer use and planner loop: ${join(docsPath, "computer-use.md")}
- Recipes vs planner loop: ${join(docsPath, "recipes.md")}
- Decision models: ${join(docsPath, "decision-models.md")}
- Codemode scripts: ${join(docsPath, "codemode.md")}
- Main README: ${readmePath}
- Examples: ${examplesPath} (extensions, custom tools, SDK)
- Start at the documentation index; it links quickstart, usage, settings, providers, sessions, subagents, skills, workflows/SOPs, recipes, computer use, decision models, office, RPC, SDK, and the desktop app.
- When reading a-coder docs or examples, resolve docs/... under Additional docs and examples/... under Examples, not the current working directory
- When asked about: extensions, marketplace/Claude plugins, themes, skills, prompt templates, subagents, workflows/SOPs, recipes, computer use, decision models, codemode, office, voice, MCP/OAuth (settings.md), keybindings, TUI components, SDK integrations, custom providers, models, packages, environment variables, security, troubleshooting
- When working on A-Coder topics, read the docs and examples, and follow .md cross-references before implementing
- Always read A-Coder .md files completely and follow links to related docs (e.g., tui.md for TUI API details). Most A-Coder Desktop UI panels are not agent tools; use dedicated tools when available and do not claim to click a panel unless a tool exists.`;
	}

	if (appendSystemPrompt) sections.addendum = appendSystemPrompt;
	if (contextFiles.length > 0) sections.project_context = renderProjectContextBlock(contextFiles);
	const memorySection = formatMemorySection(memory).trim();
	if (memorySection) sections.persistent_memory = memorySection;

	// Append sub-agents section (available whenever the spawn_subagent tool is present)
	const hasSubagent = tools.includes("spawn_subagent");
	if (hasSubagent && agents.length > 0) {
		const agentsSection = formatAgentsSystemReminder(agents).trim();
		if (agentsSection) sections.agents = agentsSection;
	}

	// Append skills when a tool capable of reading their files is available.
	if (skillFileReadTool && skills.length > 0) {
		let skillsSection = formatSkillsForPrompt(skills, skillFileReadTool, tools.includes("skill"));
		if (skillsNote) {
			skillsSection += `\n\n${skillsNote}`;
		}
		sections.skills = skillsSection;
	}

	// List every connected server by name; only selected ones carry schemas.
	const mcpSection = renderMcpServers(mcpServers).trim();
	if (mcpSection) sections.mcp_servers = mcpSection;

	if (surface === "desktop" || surface === "platform") {
		sections[surface] = formatGraphicalSessionSection(surface).trim();
	}

	for (const [name, content] of Object.entries(extraSections ?? {})) {
		if (content) sections[name] = `<${name}>\n${content}\n</${name}>`;
	}

	// Add date and working directory last
	sections.cwd = `Current date: ${date}\nCurrent working directory: ${promptCwd}`;
	return sections;
}

/** The prompt state for `input`: a forced prompt lives in `content`, otherwise the sections carry the prompt. */
export function buildSystemPromptState(input: BuildSystemPromptOptions): {
	content: string;
	sections?: SystemPromptSections;
} {
	if (input.forceSystemPrompt !== undefined) return { content: input.forceSystemPrompt };
	return { content: "", sections: buildSystemPromptSections(input) };
}

/** Build the system prompt text, rendered exactly as the transcript's system message replays it. */
export function buildSystemPrompt(input: BuildSystemPromptOptions): string {
	return getSystemMessageText({ role: "system", ...buildSystemPromptState(input), timestamp: 0 });
}

/**
 * Diff the sections the model currently has (replayed from the transcript) against the desired
 * ones. Returns a `SystemMessage.sections` patch, or undefined when nothing changed.
 */
export function diffSystemPromptSections(
	previous: Record<string, string | null>,
	current: SystemPromptSections,
): Record<string, string | null> | undefined {
	const patch: Record<string, string | null> = {};
	for (const [name, text] of Object.entries(current)) {
		if (previous[name] !== text) patch[name] = text;
	}
	for (const name of Object.keys(previous)) {
		if (current[name] === undefined) patch[name] = null;
	}
	return Object.keys(patch).length > 0 ? patch : undefined;
}

function formatPreamble(surface: AgentSurface): string {
	if (surface === "desktop") {
		return "You are A-Coder Desktop, an expert coding and computer-use assistant. A-Coder Desktop is the native GUI over the same engine and platform server, with collaborative panels, plugins, and web access. You help users by reading files, executing commands, editing code, writing new files, and operating the desktop or connected tools when those capabilities are available.";
	}
	if (surface === "platform") {
		return "You are A-Coder Desktop, an expert coding and computer-use assistant. This platform session runs through the A-Coder platform server shared by A-Coder Desktop and the web/PWA client, with collaborative panels, plugins, and session workers. You help users by reading files, executing commands, editing code, writing new files, and operating the desktop or connected tools when those capabilities are available.";
	}
	return "You are A-Coder CLI, an expert coding and computer-use assistant. A-Coder CLI runs in the terminal; A-Coder Desktop is the native GUI over the same engine and platform server. You help users by reading files, executing commands, editing code, writing new files, and operating the desktop or connected tools when those capabilities are available.";
}

function formatGraphicalSessionSection(surface: "desktop" | "platform"): string {
	const heading = surface === "desktop" ? "A-Coder Desktop session:" : "A-Coder platform session:";
	const context =
		surface === "desktop"
			? "This session is running in A-Coder Desktop; the platform server powers its collaborative panels, plugins, PWA and session workers."
			: "This session is running through the A-Coder platform server (shared by A-Coder Desktop and the web/PWA client). Panels and app chrome differ by client; do not assume the user can see Desktop-only surfaces or click UI on their behalf.";
	const panels =
		surface === "desktop"
			? "IDE, browser, office, voice, session tabs and settings"
			: "IDE, browser, office, voice, session tabs, settings, widgets, canvases, documents and projects";
	return `

${heading}
- ${context}
- ${panels} are app surfaces, not agent tools. Use dedicated tools when available (widget, canvas, document, project, browser/MCP, computer) instead of claiming to click the UI or editing panel files directly.
- Collaborative canvases, widgets and documents keep live revisions: read before editing, preserve the user's concurrent edits with element-level canvas updates or exact document edits, and let the dedicated tool focus the board or panel.
- Capabilities manages skills, integrations, extensions and automation recipes; use saved recipes only for repeatable, scheduled, shared or explicitly requested deterministic workflows, and use computer action="task" for interactive, visual or exploratory screen work.
- Prefer output that renders well in the desktop transcript: Markdown, fenced code, diffs, and images.
- For settings, pairing, account, extension, recipe or model changes that need the GUI, point the user to Capabilities or the relevant Settings page instead of claiming to perform the UI action.
- Use the available browser, MCP, or computer tools for page and desktop actions; do not assume the embedded browser or editor can be driven directly.`;
}

/**
 * Format the <persistent_memory> section. Memory files are read once at
 * (re)build time, so the injected snapshot can lag behind writes made during
 * the session — the text tells the model to re-read via the memory tool.
 */
function formatMemorySection(memory: BuildSystemPromptOptions["memory"]): string {
	if (!memory || memory.length === 0) return "";
	let section = "\n\n<persistent_memory>\n\n";
	section +=
		"Persisted memory from previous sessions (snapshot at startup — re-read the current contents via the memory tool before relying on them):\n\n";
	for (const entry of memory) {
		section += `<memory scope="${entry.scope}" path="${entry.path}">\n${entry.content}\n</memory>\n\n`;
	}
	section += "</persistent_memory>\n";
	return section;
}
