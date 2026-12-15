/**
 * MCP server triage — ask a System One decision model which configured servers a
 * request actually needs.
 *
 * Sixteen servers fit one request (System One accepts 64 questions; this module
 * batches above that), each asked as a yes/no `noul` with the request as state.
 * Everything that can fail falls back to advertising every enabled server, so a
 * missing decision model can never cost a session a tool.
 */

import type { DecisionsContext, DecisionsModel } from "@earendil-works/pi-ai";
import type { DecisionsModels } from "@earendil-works/pi-ai/compat";
import type { McpServerConfig } from "./types.ts";

/** Wire limit for one System One request. */
const MAX_QUESTIONS_PER_REQUEST = 64;

const DEFAULTS = {
	minProbability: 0.5,
	maxServers: 8,
	maxStateChars: 4000,
} as const;

export interface McpTriageOptions {
	requestText: string;
	/** Every configured server, disabled ones included (they are never selected). */
	servers: McpServerConfig[];
	/**
	 * Skills already chosen for this session. Their descriptions name the tools
	 * the task actually runs through ("reply via Studio", "gh CLI"), which is the
	 * signal a server name alone cannot give the classifier.
	 */
	skills?: ReadonlyArray<{ name: string; description: string }>;
	minProbability?: number;
	maxServers?: number;
	alwaysInclude?: string[];
	maxStateChars?: number;
	signal?: AbortSignal;
}

export interface McpTriageResult {
	selected: McpServerConfig[];
	skipped: McpServerConfig[];
	probabilities: Record<string, number>;
	source: "decision" | "all" | "off";
	reason?: string;
	tokensIn?: number;
	tokensOut?: number;
}

/** Question keys allow letters, digits, `_`, `.`, `-`; servers may contain anything. */
function questionKey(server: McpServerConfig, index: number): string {
	const slug = server.name
		.replace(/[^A-Za-z0-9_.-]+/g, "_")
		.replace(/^_+|_+$/g, "")
		.slice(0, 40);
	return slug.length > 0 ? slug : `server_${index + 1}`;
}

/** One line describing what a server offers, for the classifier. */
function serverHint(server: McpServerConfig): string {
	const target =
		server.transport === "stdio"
			? (server.commandOrUrl.split("/").pop() ?? server.commandOrUrl)
			: server.commandOrUrl;
	const description = server.description?.trim();
	return description ? `${server.name}: ${description}` : `${server.name} (${server.transport}: ${target})`;
}

export function buildMcpTriageState(
	requestText: string,
	maxChars: number = DEFAULTS.maxStateChars,
	skills?: ReadonlyArray<{ name: string; description: string }>,
): string {
	const text = requestText.replace(/\r\n/g, "\n").trim();
	const trimmed =
		text.length <= maxChars
			? text
			: (() => {
					const head = text.slice(0, maxChars);
					const cut = head.lastIndexOf("\n");
					return `${cut > maxChars / 2 ? head.slice(0, cut) : head}\n\n[request truncated: ${text.length - maxChars} characters omitted]`;
				})();
	if (!skills || skills.length === 0) return trimmed;
	const lines = skills.map((skill) => {
		const description = skill.description.replace(/\s+/g, " ").trim();
		return `- ${skill.name}: ${description.length > 200 ? `${description.slice(0, 200)}…` : description}`;
	});
	return `Session context - skills already chosen for this task:\n${lines.join("\n")}\n\nRequest:\n${trimmed}`;
}

function allResult(options: McpTriageOptions, source: "all" | "off", reason: string | undefined): McpTriageResult {
	const enabled = options.servers.filter((server) => !server.disabled);
	return {
		selected: enabled,
		skipped: [],
		probabilities: {},
		source,
		...(reason ? { reason } : {}),
	};
}

/**
 * Choose the servers whose tools the session advertises.
 *
 * `models` and `model` come from `resolveDecideModel`, the same resolution the
 * `decide` tool and auto-continue use.
 */
export async function decideMcpTriage(
	options: McpTriageOptions,
	models: DecisionsModels,
	model: DecisionsModel<"systemone">,
): Promise<McpTriageResult> {
	const enabled = options.servers.filter((server) => !server.disabled);
	if (enabled.length === 0) return { selected: [], skipped: [], probabilities: {}, source: "off" };

	const minProbability = options.minProbability ?? DEFAULTS.minProbability;
	const maxServers = Math.max(1, options.maxServers ?? DEFAULTS.maxServers);
	const alwaysInclude = new Set(options.alwaysInclude ?? []);
	const state = buildMcpTriageState(options.requestText, options.maxStateChars, options.skills);

	const probabilities: Record<string, number> = {};
	const keys = new Map<string, McpServerConfig>();
	let tokensIn: number | undefined;
	let tokensOut: number | undefined;

	try {
		for (let offset = 0; offset < enabled.length; offset += MAX_QUESTIONS_PER_REQUEST) {
			const batch = enabled.slice(offset, offset + MAX_QUESTIONS_PER_REQUEST);
			const questions: DecisionsContext["questions"] = {};
			batch.forEach((server, index) => {
				const key = questionKey(server, offset + index);
				keys.set(key, server);
				questions[key] = {
					type: "noul",
					instructions: `Does this request need the ${serverHint(server)} tools?`,
				};
			});
			const result = await models.postDecisions(
				model,
				{ state, questions },
				options.signal ? { signal: options.signal } : {},
			);
			if (result.stopReason !== "stop") {
				return allResult(options, "all", result.errorMessage ?? "decision model failed");
			}
			for (const [key, answer] of Object.entries(result.answers)) {
				if (answer.type !== "noul") continue;
				const server = keys.get(key);
				if (server) probabilities[server.name] = answer.noul;
			}
			if (typeof result.usage?.inputTokens === "number") tokensIn = (tokensIn ?? 0) + result.usage.inputTokens;
			if (typeof result.usage?.outputTokens === "number") tokensOut = (tokensOut ?? 0) + result.usage.outputTokens;
		}
	} catch (error) {
		return allResult(options, "all", error instanceof Error ? error.message : String(error));
	}

	if (Object.keys(probabilities).length === 0) {
		return allResult(options, "all", "decision model returned no answers");
	}

	const ranked = [...enabled].sort(
		(left, right) =>
			(probabilities[right.name] ?? 0) - (probabilities[left.name] ?? 0) || left.name.localeCompare(right.name),
	);
	const selected: McpServerConfig[] = ranked.filter((server) => alwaysInclude.has(server.name));
	for (const server of ranked) {
		if (selected.length >= maxServers) break;
		if (selected.includes(server)) continue;
		if ((probabilities[server.name] ?? 0) < minProbability) continue;
		selected.push(server);
	}
	const selectedNames = new Set(selected.map((server) => server.name));
	return {
		selected,
		skipped: enabled.filter((server) => !selectedNames.has(server.name)),
		probabilities,
		source: "decision",
		...(tokensIn !== undefined ? { tokensIn } : {}),
		...(tokensOut !== undefined ? { tokensOut } : {}),
	};
}
