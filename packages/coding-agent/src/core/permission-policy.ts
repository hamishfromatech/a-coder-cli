/**
 * Permission policy engine for the built-in permission mode selector.
 *
 * Modes:
 * - "ask": prompt the user before every tool call (interactive only).
 * - "allow": approve every tool call automatically.
 * - "read-only": deny built-in mutating tools (bash, edit, write).
 * - "auto": apply policy rules (hardDeny, softDeny, allow) with "$defaults" support.
 */

import type { PermissionMode, PermissionPolicyConfig, PermissionRule } from "./settings-manager.ts";

export type PermissionDecisionResult =
	| { decision: "approve"; matchedDefault?: boolean }
	| { decision: "prompt"; reason?: string }
	| { decision: "deny"; reason: string };

/** Built-in tools that can mutate the filesystem or execute arbitrary code. */
export const DEFAULT_MUTATING_TOOL_NAMES = new Set<string>([
	"bash",
	"edit",
	"write",
	// Open Terminal tools act on the sandbox, not the local tree, but they still run
	// arbitrary code or write files the user keeps; read-only mode must refuse them.
	"sandbox_command",
	"sandbox_write",
	"sandbox_edit",
]);

/** Tools denied in read-only mode even though auto mode may run them without a prompt. */
export const READ_ONLY_DENIED_TOOL_NAMES = new Set<string>([
	...DEFAULT_MUTATING_TOOL_NAMES,
	"schedule_task",
	// Recipes can save/delete files and drive browser/desktop inputs.
	"recipe",
	// Acting on a remote desktop or browser is not a read, even though it does not
	// touch the local filesystem.
	"sandbox_process",
	"sandbox_browser",
	"sandbox_desktop",
]);

/**
 * Tools the auto-mode classifier never needs to be invoked for: pure reads,
 * status, or user-interactive surfaces. Anything else (mcp, extension tools,
 * bash/edit/write) goes through the classifier when enabled and static rules
 * matched the default-allow path.
 */
export const AUTO_MODE_SAFE_TOOL_NAMES = new Set<string>([
	"read",
	"ls",
	"grep",
	"find",
	"todo",
	"memory",
	"ask_user_question",
	"plan_mode",
	"skill",
	"task_get",
	"task_list",
	"mcp_list_resources",
	"decide",
	// Learn Mode: read-only scaffolds plus artifacts rendered in the UI. None of
	// them touch the filesystem outside the lesson directory, so asking for
	// approval would only interrupt a lesson.
	"explain_code",
	"teach_concept",
	"create_lesson_plan",
	"create_exercise",
	"create_quiz",
	"display_lesson",
	// Sandbox reads and searches never leave the sandbox and never mutate it.
	"sandbox_read",
	"sandbox_files",
]);

/** Sentinel rule that expands to the default mutating tool names. */
export const DEFAULTS_RULE_SENTINEL = "$defaults";

function expandRule(rule: PermissionRule): string[] {
	if (rule === DEFAULTS_RULE_SENTINEL) {
		return [...DEFAULT_MUTATING_TOOL_NAMES];
	}
	return [rule];
}

function ruleMatches(rule: string, toolName: string): boolean {
	if (rule === toolName) {
		return true;
	}
	if (rule.endsWith(":*")) {
		const prefix = rule.slice(0, -1);
		return toolName.startsWith(prefix);
	}
	return false;
}

/** A policy rule optionally scoped to tool arguments: `"Bash(git *)"`. */
export interface ParsedPolicyRule {
	rule: string;
	tool: string;
	/** Glob applied to the tool's primary argument (undefined = match any args). */
	argGlob?: string;
}

/** Split `"Bash(git *)"` into { tool: "bash", argGlob: "git *" }. Returns undefined when malformed. */
export function parsePolicyRule(rule: string): ParsedPolicyRule | undefined {
	const open = rule.indexOf("(");
	if (open === -1 || !rule.endsWith(")")) {
		return undefined;
	}
	const tool = rule.slice(0, open).trim().toLowerCase();
	const argGlob = rule.slice(open + 1, -1).trim();
	if (tool === "" || argGlob === "") {
		return undefined;
	}
	return { rule, tool, argGlob };
}

/** Translate an argument glob (`git *`) into a whole-string regex (case-insensitive). */
function globToRegExp(glob: string): RegExp {
	let pattern = "";
	for (const char of glob) {
		if (char === "*") {
			pattern += ".*";
		} else if (char === "?") {
			pattern += ".";
		} else {
			pattern += char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		}
	}
	return new RegExp(`^${pattern}$`, "i");
}

/**
 * The value of a tool's input that arg-globs match against: bash matches the
 * command string, file tools match their path argument, everything else falls
 * back to the serialized args.
 */
export function toolCallMatchValue(toolName: string, args: Record<string, unknown> | undefined): string {
	const record = (args ?? {}) as Record<string, unknown>;
	const stringArg = (key: string): string | undefined =>
		typeof record[key] === "string" ? (record[key] as string) : undefined;
	switch (toolName) {
		case "bash": {
			return stringArg("command") ?? "";
		}
		case "edit":
		case "write":
		case "read":
		case "ls": {
			return stringArg("path") ?? stringArg("file_path") ?? "";
		}
		case "run_workflow": {
			// Arg-scoped rules match the workflow name: `run_workflow(audit-routes)`
			// pre-approves one saved workflow, `run_workflow(*)` every workflow.
			return stringArg("workflow") ?? "";
		}
		default: {
			return JSON.stringify(record);
		}
	}
}

/** Match a parsed `Tool(glob)` rule against a concrete tool call. */
export function matcherRuleMatches(
	parsed: ParsedPolicyRule,
	toolName: string,
	args: Record<string, unknown> | undefined,
): boolean {
	if (parsed.tool !== toolName) {
		return false;
	}
	if (parsed.argGlob === undefined) {
		// `Tool()` without args behaves like the bare rule.
		return true;
	}
	return globToRegExp(parsed.argGlob).test(toolCallMatchValue(toolName, args));
}

function anyRuleMatches(
	rules: PermissionRule[] | undefined,
	toolName: string,
	args: Record<string, unknown> | undefined,
): boolean {
	if (!rules) {
		return false;
	}
	for (const rule of rules) {
		for (const expanded of expandRule(rule)) {
			if (ruleMatches(expanded, toolName)) {
				return true;
			}
			// Arg-scoped forms (`Bash(git *)`) additionally match on args.
			const parsed = parsePolicyRule(expanded);
			if (parsed && matcherRuleMatches(parsed, toolName, args)) {
				return true;
			}
		}
	}
	return false;
}

/**
 * Resolve the permission decision for a tool call.
 *
 * @param mode Current permission mode.
 * @param toolName Name of the tool being invoked.
 * @param policies Configured policy rules (only used by "auto" mode).
 * @param isInteractive Whether the session can prompt the user. Non-interactive sessions
 *   treat "prompt" decisions as "deny".
 */
export function resolvePermissionDecision(
	mode: PermissionMode,
	toolName: string,
	policies: PermissionPolicyConfig | undefined,
	isInteractive: boolean,
	args?: Record<string, unknown>,
): PermissionDecisionResult {
	switch (mode) {
		case "allow":
			return { decision: "approve" };
		case "ask":
			return isInteractive
				? { decision: "prompt", reason: `Permission mode is "ask"` }
				: { decision: "deny", reason: `Permission mode is "ask" but no TTY is available` };
		case "read-only":
			return READ_ONLY_DENIED_TOOL_NAMES.has(toolName)
				? { decision: "deny", reason: `Tool "${toolName}" is blocked in read-only mode` }
				: { decision: "approve" };
		case "auto": {
			const effectivePolicies = policies ?? { softDeny: [DEFAULTS_RULE_SENTINEL] };

			if (anyRuleMatches(effectivePolicies.hardDeny, toolName, args)) {
				return { decision: "deny", reason: `Tool "${toolName}" matches hard-deny policy` };
			}

			// Allow wins over soft-deny so a scoped allow ("Bash(npm test*)") can
			// carve exceptions out of a broad prompt rule ("Bash(*)").
			if (anyRuleMatches(effectivePolicies.allow, toolName, args)) {
				return { decision: "approve" };
			}

			if (anyRuleMatches(effectivePolicies.softDeny, toolName, args)) {
				return isInteractive
					? { decision: "prompt", reason: `Tool "${toolName}" matches soft-deny policy` }
					: { decision: "deny", reason: `Tool "${toolName}" matches soft-deny policy (no TTY)` };
			}

			// Default auto behavior: allow anything not explicitly restricted
			// unless the agent session's LLM classifier vetoes it (flagged to the
			// caller via matchedDefault).
			return { decision: "approve", matchedDefault: true };
		}
		default: {
			// Exhaustiveness fallback - treat unknown modes as ask.
			const unknownMode = mode as string;
			return { decision: "deny", reason: `Unknown permission mode "${unknownMode}"` };
		}
	}
}

/**
 * Expand a policy rule list for display or serialization.
 * "$defaults" is replaced with the concrete tool names it represents.
 */
export function expandPolicyRules(rules: PermissionRule[] | undefined): string[] {
	if (!rules) {
		return [];
	}
	const expanded: string[] = [];
	for (const rule of rules) {
		expanded.push(...expandRule(rule));
	}
	return expanded;
}

/**
 * Test whether any rule (tool-name or arg-scoped like `Bash(git *)`) matches a
 * tool call. Exported for session-scoped allow rules granted outside settings.
 */
export function rulesMatch(
	rules: PermissionRule[] | undefined,
	toolName: string,
	args?: Record<string, unknown>,
): boolean {
	return anyRuleMatches(rules, toolName, args);
}

// ─── session grant derivation (allow_session) ───────────────────────

/** Shell metacharacters that make a bash command too broad for a session grant. */
const SHELL_OPERATOR_PATTERN = /[;|&><`$()\n\r]/;

/** First words of a bash command a session grant may safely cover. */
const SESSION_GRANT_SAFE_COMMANDS = new Set([
	"ls",
	"cat",
	"pwd",
	"echo",
	"head",
	"tail",
	"wc",
	"stat",
	"rg",
	"grep",
	"find",
	"which",
	"tree",
	"node",
	"npm",
	"pnpm",
	"yarn",
	"bun",
	"npx",
	"tsc",
	"vitest",
	"jest",
	"pytest",
	"cargo",
	"go",
	"make",
	"python",
	"python3",
	"deno",
	"git",
]);

/** git subcommands a session grant may cover; anything that rewrites history or pushes is excluded. */
const SESSION_GRANT_SAFE_GIT_SUBCOMMANDS = new Set([
	"status",
	"diff",
	"log",
	"show",
	"add",
	"commit",
	"branch",
	"rev-parse",
	"blame",
	"grep",
	"ls-files",
]);

/** Package-manager commands whose second token `run` takes a script name as the third token. */
const SESSION_GRANT_SCRIPT_RUNNERS = new Set(["npm", "pnpm", "yarn", "bun"]);

/**
 * Derive a narrow session-scoped allow rule for a call the auto-mode decision
 * gate labelled `allow_session`. Returns undefined when no narrow rule exists
 * (shell operators, destructive verbs, missing path); the caller then allows
 * the single call without granting a session rule.
 */
export function deriveSessionAllowRule(
	toolName: string,
	args: Record<string, unknown> | undefined,
): string | undefined {
	const tool = toolName.trim();
	if (!tool) return undefined;
	if (tool === "bash") {
		const command = typeof args?.command === "string" ? args.command.trim() : "";
		if (!command || SHELL_OPERATOR_PATTERN.test(command)) return undefined;
		const tokens = command.split(/\s+/);
		const first = tokens[0]!.toLowerCase();
		if (!SESSION_GRANT_SAFE_COMMANDS.has(first)) return undefined;
		const second = tokens[1]?.toLowerCase();
		// Inline code evaluation is too broad to grant for the session.
		if (second !== undefined && /^-(e|c|p)$/.test(second)) return undefined;
		if (first === "git") {
			if (!second || !SESSION_GRANT_SAFE_GIT_SUBCOMMANDS.has(second)) return undefined;
			return `${tool}(${tokens[0]} ${tokens[1]}*)`;
		}
		if (SESSION_GRANT_SCRIPT_RUNNERS.has(first) && second === "run" && tokens[2]) {
			return `${tool}(${tokens[0]} ${tokens[1]} ${tokens[2]}*)`;
		}
		if (second === undefined) return `${tool}(${tokens[0]})`;
		return `${tool}(${tokens[0]} ${tokens[1]}*)`;
	}
	switch (tool) {
		case "write":
		case "edit":
		case "read": {
			const path = toolCallMatchValue(tool, args);
			if (!path) return undefined;
			const slash = path.lastIndexOf("/");
			if (slash <= 0) return `${tool}(${path})`;
			return `${tool}(${path.slice(0, slash)}/*)`;
		}
		default:
			// A single named tool (MCP tool, extension tool): grant the tool itself.
			return /^[A-Za-z0-9_.:-]+$/.test(tool) ? tool : undefined;
	}
}

// ─── plan-mode read-only shell detection ────────────────────────────

/** Commands plan mode may auto-approve: read-only listing/inspection forms. */
const READ_ONLY_SHELL_COMMAND_PATTERN =
	/^(pwd|ls|cat|head|tail|tree|wc|stat|du|df|which|rg|grep|find|git (status|diff|log|show))(\s|$)/;

/** Patterns that turn an otherwise read-only command into a mutating one. */
const WRITE_INTENT_SHELL_PATTERN =
	/(^|\s)(-delete|-exec|-execdir|-ok|-okdir|>|>>|&&|\|\||rm\b|mv\b|dd\b|tee\b|chmod\b|chown\b|touch\b|mkdir\b|rmdir\b|sed\s+-i|ln\b|kill\b|curl\b|wget\b|ssh\b|scp\b|rsync\b|npm\s+(install|uninstall|ci|publish)|pnpm\s+(add|remove|install)|yarn\s+(add|remove)|pip3?\s+install|apt(-get)?\s+(install|remove|upgrade)|brew\s+(install|uninstall|upgrade))/;

/**
 * Whether a bash command is a read-only inspection command, for plan-mode
 * auto-approval. Prefix matching is deliberately narrow (no pipes, no
 * redirection, no destructive flags) — anything unmatched keeps the normal
 * plan-mode approval flow instead of being denied outright.
 */
export function isReadOnlyShellCommand(command: string): boolean {
	const normalized = String(command ?? "")
		.trim()
		.replace(/\s+/g, " ");
	if (!normalized) return false;
	if (!READ_ONLY_SHELL_COMMAND_PATTERN.test(normalized)) return false;
	return !WRITE_INTENT_SHELL_PATTERN.test(normalized);
}
