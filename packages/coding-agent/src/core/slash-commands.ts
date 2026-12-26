import { APP_NAME } from "../config.ts";
import type { SourceInfo } from "./source-info.ts";

export type SlashCommandSource = "extension" | "prompt" | "skill";

export interface SlashCommandInfo {
	name: string;
	description?: string;
	source: SlashCommandSource;
	sourceInfo: SourceInfo;
}

export interface BuiltinSlashCommand {
	name: string;
	description: string;
}

/**
 * How a command takes arguments. `none` commands only match the bare name (a
 * trailing argument falls through as an ordinary prompt, as before); `optional`
 * and `required` commands match both forms and receive the raw argument.
 */
export type SlashCommandArgSpec = "none" | "optional" | "required";

/**
 * Every interactive command handler, exactly once. The interactive mode's
 * dispatch table is typed `Record<SlashCommandHandler, ...>`, so a missing or
 * extra implementation is a compile error.
 */
export const SLASH_COMMAND_HANDLER_NAMES = [
	"help",
	"settings",
	"model",
	"permission",
	"plan",
	"permissions",
	"outputStyle",
	"mode",
	"theme",
	"thinking",
	"scopedModels",
	"export",
	"import",
	"share",
	"copy",
	"memory",
	"name",
	"session",
	"context",
	"usage",
	"diff",
	"office",
	"cron",
	"project",
	"schedule",
	"changelog",
	"hotkeys",
	"fork",
	"clone",
	"tree",
	"trust",
	"login",
	"logout",
	"new",
	"compact",
	"resume",
	"reload",
	"subagents",
	"mcp",
	"llama",
	"doctor",
	"debug",
	"search",
	"sessions",
	"skills",
	"open",
	"image",
	"todos",
	"tasks",
	"rewind",
	"clear",
	"quit",
	"arminSaysHi",
	"dementedElves",
] as const;

export type SlashCommandHandler = (typeof SLASH_COMMAND_HANDLER_NAMES)[number];

export interface SlashCommandDefinition {
	/** Canonical name, without the leading slash. */
	name: string;
	/** Extra spellings that resolve to the same command. */
	aliases?: readonly string[];
	args: SlashCommandArgSpec;
	description: string;
	handler: SlashCommandHandler;
	/** Handled, but not listed in /help or autocomplete (easter eggs). */
	hidden?: boolean;
}

/**
 * The single source of truth for built-in slash commands. Help, autocomplete,
 * typo suggestions and dispatch all derive from this table; adding a command
 * means adding a row here and a matching handler to the interactive dispatch
 * table.
 */
export const SLASH_COMMANDS: ReadonlyArray<SlashCommandDefinition> = [
	{ name: "help", args: "optional", handler: "help", description: "Browse and search commands (/help [filter])" },
	{ name: "settings", args: "none", handler: "settings", description: "Open settings menu" },
	{
		name: "model",
		aliases: ["models"],
		args: "optional",
		handler: "model",
		description: "Select model (opens selector UI)",
	},
	{ name: "permission", args: "none", handler: "permission", description: "Open permission mode selector" },
	{ name: "plan", args: "none", handler: "plan", description: "Toggle plan mode" },
	{
		name: "permissions",
		args: "none",
		handler: "permissions",
		description: "Manage permission policy rules (allow / soft-deny / hard-deny)",
	},
	{
		name: "output-style",
		args: "optional",
		handler: "outputStyle",
		description: "Switch output style (reshapes how the agent answers)",
	},
	{
		name: "mode",
		args: "optional",
		handler: "mode",
		description: "Switch agent mode, e.g. /mode learn [beginner|intermediate|advanced]",
	},
	{ name: "theme", args: "none", handler: "theme", description: "Preview and choose a theme (opens selector UI)" },
	{
		name: "thinking",
		args: "optional",
		handler: "thinking",
		description: "Set thinking level (opens selector UI, Ctrl+S saves as default)",
	},
	{
		name: "scoped-models",
		args: "none",
		handler: "scopedModels",
		description: "Enable/disable models for Ctrl+P cycling",
	},
	{
		name: "export",
		args: "optional",
		handler: "export",
		description: "Export session (HTML default, or specify path: .html/.jsonl)",
	},
	{
		name: "import",
		args: "optional",
		handler: "import",
		description: "Import and resume a session from a JSONL file",
	},
	{ name: "share", args: "none", handler: "share", description: "Share session as a secret GitHub gist" },
	{ name: "copy", args: "none", handler: "copy", description: "Copy last agent message to clipboard" },
	{
		name: "memory",
		args: "none",
		handler: "memory",
		description: "Open a memory file (global / project / session) in your editor",
	},
	{ name: "name", args: "required", handler: "name", description: "Set session display name" },
	{ name: "session", args: "none", handler: "session", description: "Show session info and stats" },
	{
		name: "context",
		args: "none",
		handler: "context",
		description: "Show context window breakdown (system prompt / tools / history / free)",
	},
	{
		name: "usage",
		args: "optional",
		handler: "usage",
		description: "Show Ollama Cloud usage and balance (/usage [24h|7d|30d] [models])",
	},
	{
		name: "diff",
		args: "optional",
		handler: "diff",
		description: "Show working-tree changes and last-turn file edits (/diff [n])",
	},
	{
		name: "office",
		args: "optional",
		handler: "office",
		description: "Your Office — coworkers, huddles, errands (/office hire Atlas | Scout)",
	},
	{
		name: "cron",
		args: "optional",
		handler: "cron",
		description: "Scheduled tasks — ask naturally, or /cron add <name> every:30m <prompt>",
	},
	{
		name: "project",
		args: "optional",
		handler: "project",
		description:
			"Durable projects — /project opens the live dashboard; start <goal>, run <id>, status, approve <key>",
	},
	{
		name: "schedule",
		args: "optional",
		handler: "schedule",
		description: "Schedule a task in plain English (/schedule every weekday at 9am review CI)",
	},
	{ name: "changelog", args: "none", handler: "changelog", description: "Show changelog entries" },
	{ name: "hotkeys", args: "none", handler: "hotkeys", description: "Show all keyboard shortcuts" },
	{ name: "fork", args: "none", handler: "fork", description: "Create a new fork from a previous user message" },
	{
		name: "clone",
		args: "none",
		handler: "clone",
		description: "Duplicate the current session at the current position",
	},
	{ name: "tree", args: "none", handler: "tree", description: "Navigate session tree (switch branches)" },
	{ name: "trust", args: "none", handler: "trust", description: "Save project trust decision for future sessions" },
	{ name: "login", args: "none", handler: "login", description: "Configure provider authentication" },
	{ name: "logout", args: "none", handler: "logout", description: "Remove provider authentication" },
	{ name: "new", args: "none", handler: "new", description: "Start a new session" },
	{ name: "compact", args: "optional", handler: "compact", description: "Manually compact the session context" },
	{ name: "resume", args: "none", handler: "resume", description: "Resume a different session" },
	{
		name: "reload",
		args: "none",
		handler: "reload",
		description: "Reload keybindings, extensions, skills, prompts, and themes",
	},
	{ name: "subagents", args: "optional", handler: "subagents", description: "Open subagent manager UI" },
	{
		name: "mcp",
		args: "optional",
		handler: "mcp",
		description: "Open the MCP menu: servers, tools, OAuth, add/remove",
	},
	{
		name: "llama",
		args: "none",
		handler: "llama",
		description: "Show llama.cpp server status, context, vision, and thinking capabilities",
	},
	{
		name: "doctor",
		args: "none",
		handler: "doctor",
		description: "Diagnose version, config, auth, MCP, and the session store",
	},
	{ name: "debug", args: "none", handler: "debug", description: "Show the current debug/status dump" },
	{
		name: "search",
		args: "optional",
		handler: "search",
		description: "Search stored sessions by transcript text, name, or folder",
	},
	{
		name: "sessions",
		args: "optional",
		handler: "sessions",
		description: "Session store stats; /sessions archive or /sessions compact [apply]",
	},
	{
		name: "skills",
		args: "optional",
		handler: "skills",
		description: "Loaded skills; /skills conflicts, open, disable, and enable duplicate paths",
	},
	{
		name: "open",
		args: "optional",
		handler: "open",
		description: "Page the last full tool output; /open external or /open <path> opens the editor",
	},
	{
		name: "image",
		args: "optional",
		handler: "image",
		description: "Act on the last image: /image open | save [path] | copy",
	},
	{ name: "todos", args: "none", handler: "todos", description: "Show the current task list (from the todo tool)" },
	{
		name: "tasks",
		args: "none",
		handler: "tasks",
		description: "Show the persistent task graph (from the task tools)",
	},
	{
		name: "rewind",
		args: "optional",
		handler: "rewind",
		description: "Restore tracked files to a previous turn (undo file edits)",
	},
	{
		name: "clear",
		args: "none",
		handler: "clear",
		description: "Clear the conversation (reset this session in place)",
	},
	{ name: "quit", args: "none", handler: "quit", description: `Quit ${APP_NAME}` },
	// Easter eggs: handled, but deliberately not advertised in help/autocomplete.
	{ name: "arminsayshi", args: "none", handler: "arminSaysHi", description: "Easter egg", hidden: true },
	{ name: "dementedelves", args: "none", handler: "dementedElves", description: "Easter egg", hidden: true },
];

/** Advertised commands — the list help, autocomplete and conflict diagnostics use. */
export const BUILTIN_SLASH_COMMANDS: ReadonlyArray<BuiltinSlashCommand> = SLASH_COMMANDS.filter(
	(command) => !command.hidden,
).map((command) => ({ name: command.name, description: command.description }));

export interface SlashCommandInvocation {
	command: SlashCommandDefinition;
	/** Raw text after the single separating space; undefined when no argument was given. */
	arg: string | undefined;
	/** The submitted line, for handlers that parse it directly. */
	rawText: string;
}

const commandsBySpelling = new Map<string, SlashCommandDefinition>();
for (const command of SLASH_COMMANDS) {
	commandsBySpelling.set(command.name, command);
	for (const alias of command.aliases ?? []) {
		commandsBySpelling.set(alias, command);
	}
}

/**
 * Resolve a submitted line to a command plus its raw argument.
 *
 * Matches the pre-registry branch ladder exactly: the command must be the whole
 * first token, separated from the argument by one space. A `none` command with
 * a trailing argument does not resolve, so it falls through as a prompt.
 */
export function resolveSlashCommand(text: string): SlashCommandInvocation | undefined {
	const match = /^\/([^\s/]+)(?: ([\s\S]*))?$/.exec(text);
	if (!match) return undefined;
	const command = commandsBySpelling.get(match[1]);
	if (!command) return undefined;
	const arg = match[2];
	if (command.args === "none" && arg !== undefined) return undefined;
	return { command, arg, rawText: text };
}
