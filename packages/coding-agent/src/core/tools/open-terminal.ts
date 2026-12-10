/**
 * Open Terminal sandbox tools.
 *
 * A separate tool family, not a replacement for the host tools: an Open Terminal
 * server has its own filesystem (`/home/user`), so routing `read`/`bash` there
 * while the IDE and approvals look at the local project would make the two
 * disagree about what "src/app.ts" means. These tools are explicit about being a
 * different computer, and the model is told so in their descriptions.
 *
 * They are registered with every session but only activated when
 * `openTerminal.enabled` has a URL (see AgentSession.syncOpenTerminalTools).
 */

import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Text } from "@earendil-works/pi-tui";
import { type Static, Type } from "typebox";
import type { Theme } from "../../modes/interactive/theme/theme.ts";
import type { ToolDefinition, ToolRenderResultOptions } from "../extensions/types.ts";
import { type OpenTerminalClient, OpenTerminalError } from "../open-terminal/client.ts";
import { applyEditsToNormalizedContent, generateDiffString, normalizeToLF, stripBom } from "./edit-diff.ts";
import { getTextOutput } from "./render-utils.ts";
import { diffStats } from "./result-headline.ts";
import { wrapToolDefinition } from "./tool-definition-wrapper.ts";
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, truncateTail } from "./truncate.ts";

export const SANDBOX_TOOL_NAMES = [
	"sandbox_command",
	"sandbox_process",
	"sandbox_read",
	"sandbox_write",
	"sandbox_edit",
	"sandbox_files",
	"sandbox_browser",
	"sandbox_desktop",
] as const;

export type SandboxToolName = (typeof SANDBOX_TOOL_NAMES)[number];

export interface OpenTerminalToolOptions {
	/** Resolved per call so connecting or disconnecting takes effect without a restart. */
	getClient: () => OpenTerminalClient | undefined;
}

function requireClient(options: OpenTerminalToolOptions): OpenTerminalClient {
	const client = options.getClient();
	if (!client) {
		throw new Error(
			"Open Terminal is not connected. Connect a server in Settings → Capabilities → Sandbox, or set openTerminal.url in settings.json and OPEN_TERMINAL_API_KEY.",
		);
	}
	return client;
}

type SandboxResult = {
	content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }>;
	details: any;
};

function textResult(text: string, details?: any): SandboxResult {
	return { content: [{ type: "text", text }], details };
}

function imageResult(text: string, data: Buffer, mimeType: string, details?: any): SandboxResult {
	return {
		content: [
			{ type: "text", text },
			{ type: "image", data: data.toString("base64"), mimeType },
		],
		details,
	};
}

function formatError(error: unknown): string {
	if (error instanceof OpenTerminalError && error.status) return `${error.message} (HTTP ${error.status})`;
	return error instanceof Error ? error.message : String(error);
}

/** Join the log entries a status/execute call returned. */
function joinOutput(entries: Array<{ type: string; data: string }> | undefined): string {
	if (!entries?.length) return "";
	return entries
		.filter((entry) => entry.type === "stdout" || entry.type === "stderr" || entry.type === "output")
		.map((entry) => entry.data)
		.join("");
}

function cap(text: string): { text: string; truncated: boolean } {
	const result = truncateTail(text, { maxLines: DEFAULT_MAX_LINES, maxBytes: DEFAULT_MAX_BYTES });
	return { text: result.content, truncated: result.truncated };
}

function lineCount(text: string): number {
	if (!text) return 0;
	return text.split("\n").length;
}

// ============================================================================
// Render helpers
// ============================================================================

function sandboxCallText(title: string, summary: string, theme: Theme): Text {
	return new Text(`${theme.fg("toolTitle", theme.bold(title))} ${theme.fg("toolOutput", summary)}`, 0, 0);
}

function sandboxResultText(preview: string, options: ToolRenderResultOptions, theme: Theme): Text {
	const lines = preview.trim().split("\n");
	const shown = options.expanded ? lines : lines.slice(0, 6);
	let text = shown.map((line) => `\n  ${theme.fg("toolOutput", line)}`).join("");
	if (!options.expanded && lines.length > shown.length) {
		text += `\n  ${theme.fg("toolOutput", `… ${lines.length - shown.length} more lines`)}`;
	}
	return new Text(text, 0, 0);
}

function compactPath(path: string | undefined): string {
	return path?.trim() ? path : ".";
}

// ============================================================================
// sandbox_command
// ============================================================================

const commandSchema = Type.Object(
	{
		command: Type.String({ minLength: 1, description: "Shell command to run inside the sandbox." }),
		cwd: Type.Optional(
			Type.String({ description: "Working directory inside the sandbox (default: the sandbox workspace)." }),
		),
		timeout: Type.Optional(
			Type.Number({
				minimum: 1,
				maximum: 300,
				description: "Seconds to wait for the command before returning its process id (default 30, max 300).",
			}),
		),
		background: Type.Optional(
			Type.Boolean({ description: "Start the command and return immediately; poll it with sandbox_process." }),
		),
	},
	{ additionalProperties: false },
);

export type SandboxCommandInput = Static<typeof commandSchema>;

interface SandboxCommandDetails {
	processId: string;
	status: string;
	exitCode: number | null;
	truncated?: boolean;
}

function createSandboxCommandDefinition(
	options: OpenTerminalToolOptions,
): ToolDefinition<typeof commandSchema, SandboxCommandDetails> {
	return {
		name: "sandbox_command",
		label: "sandbox",
		description:
			"Run a shell command inside the connected Open Terminal sandbox (a separate Linux computer, not this machine). " +
			"Returns stdout/stderr and the exit code. Long commands keep running: the result then carries a process id to poll or kill with sandbox_process. " +
			"Paths are sandbox paths; the local project is not visible unless the server mounts it.",
		promptSnippet: "Run a command in the Open Terminal sandbox",
		promptGuidelines: [
			"Use sandbox_command (not bash) when the task belongs in the sandbox: untrusted code, a disposable environment, or files the user keeps in Open Terminal.",
			"Sandbox paths are not local paths. Use sandbox_files to discover them; do not pass /Users/... or C:... paths.",
			"Set background: true for servers and watchers, then use sandbox_process status to read output.",
		],
		parameters: commandSchema,
		async execute(
			_toolCallId,
			{ command, cwd, timeout, background },
			signal?: AbortSignal,
			onUpdate?: (result: SandboxResult) => void,
		) {
			const client = requireClient(options);
			if (signal?.aborted) throw new Error("aborted");
			const timeoutSeconds = Math.min(300, Math.max(1, timeout ?? 30));

			try {
				const started = await client.execute({ command, cwd, waitSeconds: 0 });
				if (background) {
					return textResult(
						`Started process ${started.id} in the sandbox (${started.cwd}).\nPoll it with sandbox_process { action: "status", processId: "${started.id}" }.`,
						{ processId: started.id, status: started.status, exitCode: started.exit_code },
					);
				}

				let result = started;
				let output = joinOutput(started.output);
				let offset = started.next_offset;
				const deadline = Date.now() + timeoutSeconds * 1_000;
				while (result.status === "running" && Date.now() < deadline && !signal?.aborted) {
					const wait = Math.max(1, Math.min(5, Math.ceil((deadline - Date.now()) / 1_000)));
					result = await client.processStatus(result.id, { waitSeconds: wait, offset });
					output += joinOutput(result.output);
					offset = result.next_offset;
					if (output) {
						const capped = cap(output);
						onUpdate?.(
							textResult(capped.text, {
								processId: result.id,
								status: result.status,
								exitCode: result.exit_code,
								...(capped.truncated ? { truncated: true } : {}),
							}),
						);
					}
				}

				if (signal?.aborted) {
					await client.killProcess(result.id, true).catch(() => {});
					throw new Error("aborted");
				}

				const capped = cap(output);
				let text = capped.text || "(no output)";
				if (result.status === "running") {
					text += `\n\n[still running after ${timeoutSeconds}s; process ${result.id}. Use sandbox_process to read more or kill it.]`;
				} else if (result.exit_code !== null && result.exit_code !== 0) {
					text += `\n\n[exit code: ${result.exit_code}]`;
				}
				if (capped.truncated) {
					text += `\n[output truncated to the last ${DEFAULT_MAX_LINES} lines / ${Math.round(DEFAULT_MAX_BYTES / 1024)} KB]`;
				}
				return textResult(text, {
					processId: result.id,
					status: result.status,
					exitCode: result.exit_code,
					...(capped.truncated ? { truncated: true } : {}),
				});
			} catch (error) {
				throw new Error(formatError(error));
			}
		},
		renderCall(args, theme) {
			return sandboxCallText("sandbox", `$ ${args.command}`, theme);
		},
		renderResult(result, options, theme) {
			return sandboxResultText(getTextOutput(result, false), options, theme);
		},
	};
}

// ============================================================================
// sandbox_process
// ============================================================================

const processSchema = Type.Object(
	{
		action: Type.Union([Type.Literal("list"), Type.Literal("status"), Type.Literal("input"), Type.Literal("kill")], {
			description: "list processes, read one, write to one, or stop one.",
		}),
		processId: Type.Optional(Type.String({ description: "Process id returned by sandbox_command." })),
		offset: Type.Optional(
			Type.Number({
				minimum: 0,
				description: "Skip this many output entries (use next_offset from the last read).",
			}),
		),
		wait: Type.Optional(
			Type.Number({
				minimum: 0,
				maximum: 300,
				description: "Seconds to wait for the process to finish before returning.",
			}),
		),
		input: Type.Optional(
			Type.String({ description: "Text to write to the process's stdin (literal \\n is decoded by the server)." }),
		),
		force: Type.Optional(Type.Boolean({ description: "Send SIGKILL instead of SIGTERM when killing." })),
	},
	{ additionalProperties: false },
);

export type SandboxProcessInput = Static<typeof processSchema>;

function createSandboxProcessDefinition(
	options: OpenTerminalToolOptions,
): ToolDefinition<typeof processSchema, undefined> {
	return {
		name: "sandbox_process",
		label: "sandbox",
		description:
			"Manage commands running in the Open Terminal sandbox: list processes, read new output since an offset, send input, or kill one. " +
			"Output reads do not consume it; pass next_offset from the previous read to get only new lines.",
		promptSnippet: "Check, feed or kill an Open Terminal sandbox process",
		parameters: processSchema,
		async execute(_toolCallId, { action, processId, offset, wait, input, force }) {
			const client = requireClient(options);
			try {
				if (action === "list") {
					const { processes } = await client.listProcesses();
					if (!processes.length) return textResult("No sandbox processes.");
					const lines = processes.map(
						(entry) =>
							`${entry.id}  ${entry.status}${entry.exit_code !== null ? ` (exit ${entry.exit_code})` : ""}  ${entry.command}`,
					);
					return textResult(lines.join("\n"));
				}
				if (!processId) throw new Error(`processId is required for ${action}`);
				if (action === "status") {
					const result = await client.processStatus(processId, { waitSeconds: wait ?? 0, offset: offset ?? 0 });
					const output = joinOutput(result.output);
					const capped = cap(output);
					const text =
						`${result.status}${result.exit_code !== null ? ` (exit ${result.exit_code})` : ""} · next_offset ${result.next_offset}\n\n` +
						(capped.text || "(no new output)");
					return textResult(text);
				}
				if (action === "input") {
					if (input === undefined) throw new Error("input is required for the input action");
					await client.processInput(processId, input);
					return textResult(`Sent ${input.length} characters to ${processId}.`);
				}
				await client.killProcess(processId, force === true);
				return textResult(`Stopped ${processId}.`);
			} catch (error) {
				throw new Error(formatError(error));
			}
		},
		renderCall(args, theme) {
			return sandboxCallText(
				"sandbox",
				`process ${args.action}${args.processId ? ` ${args.processId}` : ""}`,
				theme,
			);
		},
		renderResult(result, options, theme) {
			return sandboxResultText(getTextOutput(result, false), options, theme);
		},
	};
}

// ============================================================================
// sandbox_read
// ============================================================================

const readSchema = Type.Object(
	{
		path: Type.String({ minLength: 1, description: "File path inside the sandbox." }),
		start_line: Type.Optional(Type.Number({ minimum: 1, description: "First line to return (1-indexed)." })),
		end_line: Type.Optional(Type.Number({ minimum: 1, description: "Last line to return (inclusive)." })),
	},
	{ additionalProperties: false },
);

export type SandboxReadInput = Static<typeof readSchema>;

function createSandboxReadDefinition(options: OpenTerminalToolOptions): ToolDefinition<typeof readSchema, undefined> {
	return {
		name: "sandbox_read",
		label: "sandbox",
		description:
			"Read a file from the Open Terminal sandbox. Text comes back as-is; images come back as an image you can see. " +
			"Use start_line/end_line for a large file. This reads the sandbox filesystem, not the local project.",
		promptSnippet: "Read a file in the Open Terminal sandbox",
		parameters: readSchema,
		async execute(_toolCallId, { path, start_line, end_line }) {
			const client = requireClient(options);
			try {
				const result = await client.readFile(path, { startLine: start_line, endLine: end_line });
				if (result.kind === "image") {
					return imageResult(
						`${path} (${result.mimeType}, ${result.data.length} bytes)`,
						result.data,
						result.mimeType,
					);
				}
				const text = stripBom(result.text).text;
				if (text.length === 0) return textResult(`(empty file: ${path})`);
				const lines = lineCount(text);
				const range = start_line || end_line ? ` (lines ${start_line ?? 1}-${end_line ?? lines})` : "";
				return textResult(`${text}${range ? `\n\n[showing${range}]` : ""}`);
			} catch (error) {
				throw new Error(formatError(error));
			}
		},
		renderCall(args, theme) {
			return sandboxCallText("sandbox", `read ${args.path}`, theme);
		},
		renderResult(result, options, theme) {
			return sandboxResultText(getTextOutput(result, false), options, theme);
		},
	};
}

// ============================================================================
// sandbox_write
// ============================================================================

const writeSchema = Type.Object(
	{
		path: Type.String({ minLength: 1, description: "File path inside the sandbox. Parent directories are created." }),
		content: Type.String({ description: "Full text content to write." }),
	},
	{ additionalProperties: false },
);

export type SandboxWriteInput = Static<typeof writeSchema>;

function createSandboxWriteDefinition(options: OpenTerminalToolOptions): ToolDefinition<typeof writeSchema, undefined> {
	return {
		name: "sandbox_write",
		label: "sandbox",
		description:
			"Write a file inside the Open Terminal sandbox, creating parent directories. This writes the sandbox filesystem, not the local project.",
		promptSnippet: "Write a file in the Open Terminal sandbox",
		parameters: writeSchema,
		async execute(_toolCallId, { path, content }) {
			const client = requireClient(options);
			try {
				await client.writeFile(path, content);
				const bytes = Buffer.byteLength(content, "utf-8");
				return textResult(`Wrote ${bytes} bytes to ${path} in the sandbox.`);
			} catch (error) {
				throw new Error(formatError(error));
			}
		},
		renderCall(args, theme) {
			return sandboxCallText("sandbox", `write ${args.path}`, theme);
		},
		renderResult(result, options, theme) {
			return sandboxResultText(getTextOutput(result, false), options, theme);
		},
	};
}

// ============================================================================
// sandbox_edit
// ============================================================================

const editSchema = Type.Object(
	{
		path: Type.String({ minLength: 1, description: "File path inside the sandbox." }),
		edits: Type.Array(
			Type.Object(
				{
					oldText: Type.String({ description: "Exact text to replace, including whitespace." }),
					newText: Type.String({ description: "Replacement text." }),
					replaceAll: Type.Optional(
						Type.Boolean({ description: "Replace every occurrence instead of requiring one." }),
					),
				},
				{ additionalProperties: false },
			),
			{ minItems: 1 },
		),
	},
	{ additionalProperties: false },
);

export type SandboxEditInput = Static<typeof editSchema>;

interface SandboxEditDetails {
	diff: string;
	added: number;
	removed: number;
}

function createSandboxEditDefinition(
	options: OpenTerminalToolOptions,
): ToolDefinition<typeof editSchema, SandboxEditDetails> {
	return {
		name: "sandbox_edit",
		label: "sandbox",
		description:
			"Replace exact text in a file inside the Open Terminal sandbox. Every edit is applied in order; a missing or ambiguous target fails the call before anything is written. " +
			"This edits the sandbox filesystem, not the local project.",
		promptSnippet: "Edit a file in the Open Terminal sandbox",
		parameters: editSchema,
		async execute(_toolCallId, { path, edits }) {
			const client = requireClient(options);
			try {
				const read = await client.readFile(path);
				if (read.kind !== "text") throw new Error(`${path} is a binary file; read it with sandbox_read instead.`);
				const normalized = normalizeToLF(stripBom(read.text).text);
				let running = normalized;
				for (const edit of edits) {
					const applied = applyEditsToNormalizedContent(running, [edit], path);
					running = applied.newContent;
				}
				if (running === normalized) return textResult(`No changes: the replacements produced identical content.`);
				await client.writeFile(path, running);
				const diff = generateDiffString(normalized, running);
				const counts = diffStats(diff.diff);
				return textResult(
					`Edited ${path} in the sandbox (${edits.length} edit${edits.length === 1 ? "" : "s"}).\n\n${diff.diff}`,
					{ diff: diff.diff, added: counts.added, removed: counts.removed },
				);
			} catch (error) {
				throw new Error(formatError(error));
			}
		},
		renderCall(args, theme) {
			return sandboxCallText("sandbox", `edit ${args.path}`, theme);
		},
		renderResult(result, options, theme) {
			return sandboxResultText(getTextOutput(result, false), options, theme);
		},
	};
}

// ============================================================================
// sandbox_files
// ============================================================================

const filesSchema = Type.Object(
	{
		action: Type.Union(
			[
				Type.Literal("list"),
				Type.Literal("glob"),
				Type.Literal("grep"),
				Type.Literal("search"),
				Type.Literal("matches"),
			],
			{
				description:
					"list a directory, glob paths, grep contents, search file names, or rank name+content matches.",
			},
		),
		path: Type.Optional(
			Type.String({ description: "Directory or file to inspect (default: the sandbox workspace)." }),
		),
		pattern: Type.Optional(
			Type.String({ description: "Glob pattern (glob) or text/regex (grep, search, matches)." }),
		),
		include: Type.Optional(Type.Array(Type.String(), { description: 'Glob filters for grep (e.g. ["*.ts"]).' })),
		regex: Type.Optional(Type.Boolean({ description: "Treat the grep pattern as a regex (default true)." })),
		case_insensitive: Type.Optional(Type.Boolean({ description: "Case-insensitive grep (default false)." })),
		limit: Type.Optional(
			Type.Number({
				minimum: 1,
				maximum: 500,
				description: "Maximum results (default 100 for glob/grep, 20 for search).",
			}),
		),
	},
	{ additionalProperties: false },
);

export type SandboxFilesInput = Static<typeof filesSchema>;

function createSandboxFilesDefinition(options: OpenTerminalToolOptions): ToolDefinition<typeof filesSchema, undefined> {
	return {
		name: "sandbox_files",
		label: "sandbox",
		description:
			"Inspect the Open Terminal sandbox filesystem: list a directory, find by glob, grep contents, or search names. " +
			"Paths are sandbox paths. Use this before reading or editing sandbox files.",
		promptSnippet: "List, find or search files in the Open Terminal sandbox",
		parameters: filesSchema,
		async execute(_toolCallId, { action, path, pattern, include, regex, case_insensitive, limit }) {
			const client = requireClient(options);
			const target = path?.trim() ? path : ".";
			try {
				if (action === "list") {
					const result = await client.listFiles(target);
					const entries = result.entries.slice(0, limit ?? 500);
					const lines = entries.map((entry) => {
						const suffix = entry.type === "directory" ? "/" : "";
						return `${entry.name}${suffix}${entry.type === "file" ? `  (${entry.size} B)` : ""}`;
					});
					const more =
						result.entries.length > entries.length
							? `\n… ${result.entries.length - entries.length} more entries`
							: "";
					return textResult(`${result.dir}\n${lines.join("\n") || "(empty)"}${more}`);
				}
				if (!pattern?.trim()) throw new Error(`pattern is required for ${action}`);
				if (action === "glob") {
					const result = await client.glob(pattern, target, { maxResults: limit ?? 100 });
					const lines = result.matches.map((match) => `${match.path}${match.type === "directory" ? "/" : ""}`);
					return textResult(
						`${result.matches.length} match${result.matches.length === 1 ? "" : "es"} in ${result.path}\n${lines.join("\n")}` +
							(result.truncated ? `\n… results truncated` : ""),
					);
				}
				if (action === "grep") {
					const result = await client.grep(pattern, target, {
						regex: regex ?? true,
						caseInsensitive: case_insensitive ?? false,
						include,
						maxResults: limit ?? 100,
					});
					const prefix = result.path.endsWith("/") ? result.path : `${result.path}/`;
					const lines = result.matches.map((match) => {
						const file = match.file.startsWith(prefix) ? match.file.slice(prefix.length) : match.file;
						return `${file}:${match.line}: ${match.content}`;
					});
					return textResult(
						`${result.matches.length} match${result.matches.length === 1 ? "" : "es"} in ${result.path}\n${lines.join("\n")}` +
							(result.truncated ? `\n… results truncated` : ""),
					);
				}
				if (action === "search") {
					const result = (await client.searchFiles(pattern, target, {
						limit: limit ?? 20,
					})) as {
						matches?: Array<{ path?: string; relative_path?: string; name?: string; type?: string }>;
						truncated?: boolean;
					};
					const lines = (result.matches ?? []).map(
						(match) =>
							`${match.relative_path ?? match.path ?? match.name ?? "?"}${match.type === "directory" ? "/" : ""}`,
					);
					return textResult(
						`${lines.length} result${lines.length === 1 ? "" : "s"} in ${target}\n${lines.join("\n")}`,
					);
				}
				const result = (await client.matchFiles(pattern, target, { limit: limit ?? 20 })) as {
					matches?: Array<{ relative_path?: string; path?: string; name?: string; type?: string }>;
					truncated?: boolean;
				};
				const lines = (result.matches ?? []).map(
					(match) =>
						`${match.relative_path ?? match.path ?? match.name ?? "?"}${match.type === "directory" ? "/" : ""}`,
				);
				return textResult(
					`${lines.length} result${lines.length === 1 ? "" : "s"} in ${target}\n${lines.join("\n")}`,
				);
			} catch (error) {
				throw new Error(formatError(error));
			}
		},
		renderCall(args, theme) {
			return sandboxCallText("sandbox", `${args.action} ${args.pattern ?? compactPath(args.path)}`, theme);
		},
		renderResult(result, options, theme) {
			return sandboxResultText(getTextOutput(result, false), options, theme);
		},
	};
}

// ============================================================================
// sandbox_browser
// ============================================================================

const browserActionSchema = Type.Object(
	{
		action: Type.Union([
			Type.Literal("navigate"),
			Type.Literal("back"),
			Type.Literal("forward"),
			Type.Literal("reload"),
			Type.Literal("click"),
			Type.Literal("double_click"),
			Type.Literal("move"),
			Type.Literal("drag"),
			Type.Literal("scroll"),
			Type.Literal("type"),
			Type.Literal("key"),
		]),
		url: Type.Optional(Type.String()),
		ref: Type.Optional(Type.String({ description: "Element ref from sandbox_browser snapshot, e.g. @e1." })),
		x: Type.Optional(Type.Number()),
		y: Type.Optional(Type.Number()),
		to_x: Type.Optional(Type.Number()),
		to_y: Type.Optional(Type.Number()),
		text: Type.Optional(Type.String()),
		key: Type.Optional(Type.String()),
		direction: Type.Optional(
			Type.Union([Type.Literal("up"), Type.Literal("down"), Type.Literal("left"), Type.Literal("right")]),
		),
		amount: Type.Optional(Type.Number()),
		button: Type.Optional(Type.Union([Type.Literal("left"), Type.Literal("middle"), Type.Literal("right")])),
	},
	{ additionalProperties: true },
);

const browserSchema = Type.Object(
	{
		action: Type.Union([
			Type.Literal("tabs"),
			Type.Literal("snapshot"),
			Type.Literal("screenshot"),
			Type.Literal("act"),
		]),
		session_id: Type.Optional(Type.String({ description: "Browser tab id from the tabs action." })),
		actions: Type.Optional(Type.Array(browserActionSchema, { description: "Batch for action=act (1-50 steps)." })),
	},
	{ additionalProperties: false },
);

export type SandboxBrowserInput = Static<typeof browserSchema>;

function createSandboxBrowserDefinition(
	options: OpenTerminalToolOptions,
): ToolDefinition<typeof browserSchema, undefined> {
	return {
		name: "sandbox_browser",
		label: "sandbox",
		description:
			"Drive the browser inside the Open Terminal sandbox. Get tabs, an accessibility snapshot, a screenshot, or run a batch of actions. " +
			"Use a snapshot's @e refs for elements, or screenshot pixel coordinates. Batch actions stop at the first failure, so inspect state before retrying.",
		promptSnippet: "Use the browser inside the Open Terminal sandbox",
		parameters: browserSchema,
		async execute(_toolCallId, { action, session_id, actions }) {
			const client = requireClient(options);
			try {
				if (action === "tabs") {
					const tabs = await client.browserTabs();
					return textResult(cap(JSON.stringify(tabs, null, 2)).text);
				}
				if (action === "snapshot") {
					const snapshot = await client.browserSnapshot(session_id);
					return textResult(cap(JSON.stringify(snapshot, null, 2)).text);
				}
				if (action === "screenshot") {
					const png = await client.browserScreenshot(session_id);
					return imageResult("Sandbox browser screenshot", png, "image/png");
				}
				if (!actions?.length) throw new Error("actions is required for action=act");
				const result = await client.browserAction(actions, session_id);
				return textResult(cap(JSON.stringify(result, null, 2)).text);
			} catch (error) {
				throw new Error(formatError(error));
			}
		},
		renderCall(args, theme) {
			return sandboxCallText("sandbox", `browser ${args.action}`, theme);
		},
		renderResult(result, options, theme) {
			return sandboxResultText(getTextOutput(result, false), options, theme);
		},
	};
}

// ============================================================================
// sandbox_desktop
// ============================================================================

const desktopActionSchema = Type.Object(
	{
		action: Type.Union([
			Type.Literal("click"),
			Type.Literal("double_click"),
			Type.Literal("move"),
			Type.Literal("drag"),
			Type.Literal("scroll"),
			Type.Literal("type"),
			Type.Literal("key"),
		]),
		x: Type.Optional(Type.Number()),
		y: Type.Optional(Type.Number()),
		to_x: Type.Optional(Type.Number()),
		to_y: Type.Optional(Type.Number()),
		button: Type.Optional(Type.Union([Type.Literal("left"), Type.Literal("middle"), Type.Literal("right")])),
		direction: Type.Optional(
			Type.Union([Type.Literal("up"), Type.Literal("down"), Type.Literal("left"), Type.Literal("right")]),
		),
		amount: Type.Optional(Type.Number()),
		text: Type.Optional(Type.String()),
		key: Type.Optional(Type.String()),
	},
	{ additionalProperties: true },
);

const desktopSchema = Type.Object(
	{
		action: Type.Union([Type.Literal("screenshot"), Type.Literal("act")]),
		actions: Type.Optional(
			Type.Array(desktopActionSchema, {
				description: "Batch for action=act (1-50 steps); returns the final screenshot.",
			}),
		),
	},
	{ additionalProperties: false },
);

export type SandboxDesktopInput = Static<typeof desktopSchema>;

function createSandboxDesktopDefinition(
	options: OpenTerminalToolOptions,
): ToolDefinition<typeof desktopSchema, undefined> {
	return {
		name: "sandbox_desktop",
		label: "sandbox",
		description:
			"See and control the desktop inside the Open Terminal sandbox. Screenshot first and use pixel coordinates. " +
			"A batch of actions returns the final screenshot; it stops at the first failure without rolling back.",
		promptSnippet: "See and control the Open Terminal sandbox desktop",
		parameters: desktopSchema,
		async execute(_toolCallId, { action, actions }) {
			const client = requireClient(options);
			try {
				if (action === "screenshot") {
					const png = await client.desktopScreenshot();
					return imageResult("Sandbox desktop screenshot", png, "image/png");
				}
				if (!actions?.length) throw new Error("actions is required for action=act");
				const png = await client.desktopAction(actions);
				return imageResult("Sandbox desktop after the actions", png, "image/png");
			} catch (error) {
				throw new Error(formatError(error));
			}
		},
		renderCall(args, theme) {
			return sandboxCallText("sandbox", `desktop ${args.action}`, theme);
		},
		renderResult(result, options, theme) {
			return sandboxResultText(getTextOutput(result, false), options, theme);
		},
	};
}

// ============================================================================
// Assembly
// ============================================================================

export function createSandboxToolDefinitions(
	options: OpenTerminalToolOptions,
): Record<SandboxToolName, ToolDefinition<any, any>> {
	return {
		sandbox_command: createSandboxCommandDefinition(options),
		sandbox_process: createSandboxProcessDefinition(options),
		sandbox_read: createSandboxReadDefinition(options),
		sandbox_write: createSandboxWriteDefinition(options),
		sandbox_edit: createSandboxEditDefinition(options),
		sandbox_files: createSandboxFilesDefinition(options),
		sandbox_browser: createSandboxBrowserDefinition(options),
		sandbox_desktop: createSandboxDesktopDefinition(options),
	};
}

export function createSandboxTool(name: SandboxToolName, options: OpenTerminalToolOptions): AgentTool<any> {
	const definitions = createSandboxToolDefinitions(options);
	return wrapToolDefinition(definitions[name]);
}
