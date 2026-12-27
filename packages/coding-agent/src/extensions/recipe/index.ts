/**
 * Automation recipes: saved JavaScript scripts that run in the codemode sandbox
 * with the portable `browser.*` / `desktop.*` helpers and local model APIs.
 *
 * The intended workflow is: explore the first screen or two with the ordinary
 * browser/computer tools, then author a recipe that performs the repeatable
 * steps and delegates only visual or semantic judgments to local chat/decision
 * models. Scripts can be run inline or saved under `.a-coder-cli/recipes/`
 * (project) or `~/.a-coder/cli/agent/recipes/` (user).
 */

import { mkdir, readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import type { Static } from "typebox";
import { Type } from "typebox";
import { getDocsPath } from "../../config.ts";
import type {
	ExtensionAPI,
	ExtensionFactory,
	ExtensionToolContext,
	ToolDefinition,
} from "../../core/extensions/types.ts";
import { loadCodemodeExecutor } from "../codemode/execute.lazy.ts";
import type { CodemodeStoreEntryData, CodemodeToolDetails, CodemodeToolOptions } from "../codemode/tool.ts";

const RECIPE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export const RECIPE_DOCS_PATH = join(getDocsPath(), "recipes.md");

const recipeSchema = Type.Object({
	action: Type.Optional(
		Type.Union(
			[
				Type.Literal("run"),
				Type.Literal("save"),
				Type.Literal("list"),
				Type.Literal("show"),
				Type.Literal("delete"),
			],
			{
				description:
					"run (default when code or name is given) executes a script; save writes code under name; list/show/delete inspect saved recipes.",
			},
		),
	),
	name: Type.Optional(Type.String({ description: "Recipe name (letters, digits, - and _; no path separators)." })),
	code: Type.Optional(
		Type.String({
			description:
				"JavaScript source for run (inline) or save. Same sandbox and globals as codemode, plus `args`, `browser.*` and `desktop.*`.",
		}),
	),
	args: Type.Optional(
		Type.Record(Type.String(), Type.Unknown(), {
			description: "JSON arguments made available to the script as `args`.",
		}),
	),
	scope: Type.Optional(
		Type.Union([Type.Literal("project"), Type.Literal("user")], {
			description: "Recipe location for save/load/delete; project wins when omitted.",
		}),
	),
});

export type RecipeToolInput = Static<typeof recipeSchema>;

export interface RecipeToolDetails extends CodemodeToolDetails {
	recipe?: string;
	scope?: "project" | "user";
	path?: string;
	recipes?: Array<{ name: string; scope: "project" | "user"; path: string; modifiedAt: string }>;
}

function agentDir(): string {
	const env = process.env.A_CODER_CLI_CODING_AGENT_DIR;
	if (env !== undefined && env.trim() !== "") return env;
	return join(homedir(), ".a-coder", "cli", "agent");
}

function recipeName(raw: unknown): string {
	if (typeof raw !== "string" || raw.trim() === "") {
		throw new Error("recipe requires a name (letters, digits, - and _).");
	}
	const name = raw.trim().replace(/\.js$/i, "");
	if (!RECIPE_NAME_PATTERN.test(name)) {
		throw new Error(
			`Invalid recipe name ${JSON.stringify(raw)}. Use 1-64 letters, digits, hyphens or underscores, starting with a letter or digit.`,
		);
	}
	return name;
}

interface RecipeModelRef {
	provider: string;
	id: string;
}

function parseModelRef(ref: string | undefined): RecipeModelRef | undefined {
	const trimmed = ref?.trim();
	if (!trimmed) return undefined;
	const slash = trimmed.indexOf("/");
	if (slash <= 0 || slash === trimmed.length - 1) return undefined;
	return { provider: trimmed.slice(0, slash), id: trimmed.slice(slash + 1) };
}

function recipePath(cwd: string, name: string, scope: "project" | "user"): string {
	const root = scope === "user" ? join(agentDir(), "recipes") : join(cwd, ".a-coder-cli", "recipes");
	return join(root, `${name}.js`);
}

function argsLiteral(value: unknown): string {
	return JSON.stringify(value ?? {})
		.replace(/\u2028/g, "\\u2028")
		.replace(/\u2029/g, "\\u2029");
}

function withRecipeArgs(code: string, args: Record<string, unknown>): string {
	const prefix = `const args = ${argsLiteral(args)};`;
	const firstBreak = code.indexOf("\n");
	const firstLine = firstBreak === -1 ? code : code.slice(0, firstBreak);
	if (firstLine.trimStart().startsWith("// @options:")) {
		const rest = firstBreak === -1 ? "" : code.slice(firstBreak);
		return `${firstLine}\n${prefix}${rest}`;
	}
	return `${prefix}\n${code}`;
}

function textResult(text: string, details?: RecipeToolDetails): AgentToolResult<RecipeToolDetails | undefined> {
	return { content: [{ type: "text", text }], details };
}

async function readRecipe(path: string): Promise<string | undefined> {
	try {
		return await readFile(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

async function findRecipe(
	cwd: string,
	name: string,
	scope?: "project" | "user",
): Promise<{ path: string; scope: "project" | "user"; source: string } | undefined> {
	const scopes: Array<"project" | "user"> = scope ? [scope] : ["project", "user"];
	for (const candidate of scopes) {
		const path = recipePath(cwd, name, candidate);
		const source = await readRecipe(path);
		if (source !== undefined) return { path, scope: candidate, source };
	}
	return undefined;
}

async function listRecipes(
	cwd: string,
): Promise<Array<{ name: string; scope: "project" | "user"; path: string; modifiedAt: string }>> {
	const found = new Map<string, { name: string; scope: "project" | "user"; path: string; modifiedAt: string }>();
	for (const scope of ["project", "user"] as const) {
		const dir = scope === "user" ? join(agentDir(), "recipes") : join(cwd, ".a-coder-cli", "recipes");
		let entries: string[];
		try {
			entries = await readdir(dir);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
			throw error;
		}
		for (const entry of entries.sort()) {
			if (!entry.endsWith(".js")) continue;
			const name = entry.slice(0, -3);
			if (!RECIPE_NAME_PATTERN.test(name) || found.has(name)) continue;
			const path = join(dir, entry);
			const info = await stat(path);
			found.set(name, { name, scope, path, modifiedAt: info.mtime.toISOString() });
		}
	}
	return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function createRecipeToolDefinition(
	pi: ExtensionAPI,
	options: RecipeExtensionOptions = {},
): ToolDefinition<typeof recipeSchema, RecipeToolDetails | undefined> {
	return {
		name: "recipe",
		label: "Recipe",
		description:
			"Run or save a deterministic automation recipe: a saved JavaScript script in the codemode sandbox with portable browser.* (Chrome DevTools MCP or desktop-browser MCP), desktop.* (cua computer tool), tools.* and local model helpers models.chat/models.classify. Use recipes for repeatable, scheduled, shared or explicitly requested workflows; for interactive, exploratory or one-off screen/browser work prefer the normal tools or `computer` action='task' planner loop instead. Actions: run (default), save, list, show, delete.",
		promptSnippet: "Run or save a saved deterministic browser/desktop automation recipe",
		promptGuidelines: [
			"Use `recipe` only when the user asks to save/reuse a recipe or routine, when the workflow is clearly repeatable or scheduled, or when exact deterministic steps must be replayed. For interactive, visual or exploratory screen work use `computer` action='task' (observe → plan → act → verify planner loop) or the ordinary browser/computer tools; do not auto-author a recipe for a one-off task.",
			"Recipe scripts run in the codemode sandbox and can call `browser.*` across Chrome DevTools MCP or desktop-browser MCP, `desktop.*` over the cua `computer` tool, `tools.*`, and local models: `models.chat(prompt, options)` for small vision/LLM judgments and `models.classify(context)` for fast decision-model branches. Omitting the model uses the local chat and decision models selected in Capabilities → Recipes; pass an explicit model to override.",
			"Verify the outcome inside the recipe (fresh snapshot text, expected element, or a follow-up capture) before returning success; use `desktop.batch(steps, { capture_after: true })` or `browser.waitFor(...)` at checkpoints.",
		],
		parameters: recipeSchema,
		async execute(toolCallId, params, signal, onUpdate, ctx) {
			const settings = pi.getSettings();
			if (settings.recipe?.enabled === false) {
				throw new Error("Automation recipes are disabled in Capabilities → Recipes.");
			}
			const action = params.action ?? (params.code !== undefined || params.name !== undefined ? "run" : "list");
			const cwd = ctx?.cwd ?? process.cwd();

			if (action === "list") {
				const recipes = await listRecipes(cwd);
				if (recipes.length === 0) return textResult("No saved recipes.");
				return textResult(recipes.map((entry) => `${entry.name} [${entry.scope}] ${entry.path}`).join("\n"), {
					calls: [],
					recipes,
				});
			}

			if (action === "save") {
				const name = recipeName(params.name);
				if (typeof params.code !== "string" || params.code.trim() === "") {
					throw new Error("recipe save requires non-empty `code`.");
				}
				const scope =
					params.scope === "user" || params.scope === "project"
						? params.scope
						: settings.recipe?.defaultScope === "user"
							? "user"
							: "project";
				const path = recipePath(cwd, name, scope);
				await mkdir(dirname(path), { recursive: true });
				await writeFile(path, params.code, "utf8");
				return textResult(`Saved recipe ${name} [${scope}] to ${path}`, { calls: [], recipe: name, scope, path });
			}

			if (action === "show") {
				const name = recipeName(params.name);
				const found = await findRecipe(cwd, name, params.scope);
				if (!found) throw new Error(`Recipe "${name}" not found.`);
				return textResult(found.source, { calls: [], recipe: name, scope: found.scope, path: found.path });
			}

			if (action === "delete") {
				const name = recipeName(params.name);
				const found = await findRecipe(cwd, name, params.scope);
				if (!found) throw new Error(`Recipe "${name}" not found.`);
				await unlink(found.path);
				return textResult(`Deleted recipe ${name} [${found.scope}] (${found.path})`, {
					calls: [],
					recipe: name,
					scope: found.scope,
					path: found.path,
				});
			}

			if (action !== "run") throw new Error(`Unknown recipe action ${JSON.stringify(action)}`);

			let source: string;
			let name: string | undefined;
			let scope: "project" | "user" | undefined;
			let path: string | undefined;
			if (typeof params.code === "string" && params.code.trim() !== "") {
				source = params.code;
				if (params.name !== undefined) name = recipeName(params.name);
				scope = params.scope === "user" ? "user" : params.scope === "project" ? "project" : undefined;
			} else {
				name = recipeName(params.name);
				const found = await findRecipe(cwd, name, params.scope);
				if (!found) throw new Error(`Recipe "${name}" not found.`);
				source = found.source;
				scope = found.scope;
				path = found.path;
			}
			if (
				params.args !== undefined &&
				(params.args === null || typeof params.args !== "object" || Array.isArray(params.args))
			) {
				throw new Error("recipe args must be a JSON object.");
			}
			const args = (params.args ?? {}) as Record<string, unknown>;
			const executor = await loadCodemodeExecutor();
			const piTools = pi.getAllTools();
			const decisionSettings = settings.decisions;
			const defaultDecisionModel =
				parseModelRef(settings.recipe?.decisionModel) ??
				(decisionSettings?.provider && decisionSettings?.model
					? { provider: decisionSettings.provider, id: decisionSettings.model }
					: undefined);
			const codemodeOptions: CodemodeToolOptions = {
				models: (options.models ?? true) && settings.recipe?.models !== false,
				defaultChatModel: parseModelRef(settings.recipe?.chatModel),
				defaultDecisionModel,
				getPendingNamespaces: () => pi.getPendingNamespaces(),
				getToolNamespace: (toolName) => piTools.find((tool) => tool.name === toolName)?.namespace,
				getToolGuidelines: () => new Map(piTools.map((tool) => [tool.name, tool.promptGuidelines ?? []] as const)),
				appendEntry: (customType: string, data: CodemodeStoreEntryData) => pi.appendEntry(customType, data),
			};
			const result = await executor.executeCodemode(
				toolCallId,
				{ code: withRecipeArgs(source, args) },
				signal,
				onUpdate as Parameters<typeof executor.executeCodemode>[3],
				ctx as ExtensionToolContext | undefined,
				codemodeOptions,
			);
			return {
				...result,
				details: {
					...(result.details ?? { calls: [] }),
					...(name ? { recipe: name } : {}),
					...(scope ? { scope } : {}),
					...(path ? { path } : {}),
				},
			};
		},
	};
}

export interface RecipeExtensionOptions {
	/** Expose local model helpers as `models`; default true. */
	models?: boolean;
}

export function createRecipeExtension(options: RecipeExtensionOptions = {}): ExtensionFactory {
	return (pi) => {
		pi.registerTool(createRecipeToolDefinition(pi, options));
	};
}

export default createRecipeExtension();
