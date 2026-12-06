/**
 * Tool search — find and attach an MCP server's tools the prompt did not carry.
 *
 * Only the servers triage selected are advertised with full schemas, but the
 * system prompt lists every connected server by name and description, so a model
 * that needs something else can ask for it instead of improvising with bash or
 * claiming the capability does not exist. Loading a server is deliberate: it
 * registers the tools late, through the same gate `/mcp reconnect` uses.
 *
 * Ranking is BM25 over name and description — deterministic, and the same scorer
 * that builds the skill shortlist, so a search never needs a model to be reachable.
 */

import type { AgentTool } from "@earendil-works/pi-agent-core";
import { type Static, Type } from "typebox";
import type { ToolDefinition } from "../extensions/types.ts";
import { rankByQuery } from "../skills.ts";
import { wrapToolDefinition } from "./tool-definition-wrapper.ts";

const toolSearchSchema = Type.Object({
	query: Type.String({
		description:
			"What the task needs, as keywords naming the service and action (e.g. 'create github issue', 'post to tiktok'). Not a question.",
	}),
	load: Type.Optional(
		Type.Boolean({
			description: "Attach the best match's tools so they can be called. Default true.",
		}),
	),
	limit: Type.Optional(
		Type.Number({
			description: "Maximum matches to return. Default 3.",
			minimum: 1,
			maximum: 10,
		}),
	),
});

export type ToolSearchToolInput = Static<typeof toolSearchSchema>;

export interface McpServerSummary {
	name: string;
	description?: string;
	disabled?: boolean;
}

export interface ToolSearchToolOptions {
	/** Every configured server, so an unadvertised one can still be found. */
	getServers: () => McpServerSummary[];
	/** Attach one server's tools now; resolves with how many registered. */
	loadServer?: (serverName: string) => Promise<number | undefined>;
}

const DEFAULT_LIMIT = 3;

function describe(server: McpServerSummary): string {
	const description = server.description?.replace(/\s+/g, " ").trim();
	return description ? `${server.name}: ${description}` : server.name;
}

export function createToolSearchToolDefinition(
	options: ToolSearchToolOptions,
): ToolDefinition<typeof toolSearchSchema, { matches: string[]; loaded?: string }> {
	return {
		name: "tool_search",
		label: "tool_search",
		description:
			"Find an MCP server that is connected but whose tools are not in this request, and attach its tools so they can be called. Use it when the task needs a service you know is configured (GitHub, a social scheduler, a browser) but no mcp__ tool for it is available.",
		promptSnippet: "Attach MCP tools that are not in this request",
		promptGuidelines: [
			"If the task needs a service listed in mcp_servers but its tools are absent, call tool_search with that service's name before falling back to bash or curl.",
		],
		parameters: toolSearchSchema,
		async execute(_toolCallId, params: ToolSearchToolInput) {
			const servers = options.getServers().filter((server) => !server.disabled);
			const limit = params.limit ?? DEFAULT_LIMIT;
			const matches = rankByQuery(
				servers.map((server) => ({ name: server.name, description: server.description ?? "" })),
				params.query,
				limit,
				1,
			).filter((match) => match.score > 0);

			if (matches.length === 0) {
				const names = servers.map((server) => server.name).join(", ");
				return {
					content: [{ type: "text" as const, text: `No MCP server matched that query. Connected: ${names}` }],
					details: { matches: [] },
				};
			}

			const best = matches[0].item.name;
			const shouldLoad = params.load !== false;
			let loaded: string | undefined;
			if (shouldLoad && options.loadServer) {
				const count = await options.loadServer(best);
				if (count !== undefined) {
					loaded =
						count > 0
							? `Attached ${count} tool${count === 1 ? "" : "s"} from ${best}.`
							: `${best} has no tools available (its connection may have failed).`;
				}
			}

			const lines = matches.map((match) => `- ${describe(match.item)}`);
			const text = [
				loaded ?? `Matched ${matches.map((match) => match.item.name).join(", ")}.`,
				"",
				...lines,
				"",
				shouldLoad ? "" : "Pass load=true to attach the best match's tools.",
			]
				.filter(Boolean)
				.join("\n");
			return {
				content: [{ type: "text" as const, text }],
				details: { matches: matches.map((match) => match.item.name), ...(loaded ? { loaded: best } : {}) },
			};
		},
	};
}

export function createToolSearchTool(options: ToolSearchToolOptions): AgentTool<typeof toolSearchSchema> {
	return wrapToolDefinition(createToolSearchToolDefinition(options));
}
