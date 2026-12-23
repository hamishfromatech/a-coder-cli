/**
 * WorkLog grouping: merge consecutive tool calls of the same category so a
 * turn reads as Read / Searched / Edited / Ran instead of one row per call.
 */

import type { ToolResultMessage } from "@earendil-works/pi-ai";
import type { AssistantTimelineItem } from "./reasoning";
import { diffStats } from "../components/tool-renderers/EditDiff";

export type ToolItem = Extract<AssistantTimelineItem, { kind: "tool" }>;
type ToolCategory = "read" | "search" | "edit" | "run" | "other";

const EDIT_TOOLS = new Set(["edit", "write", "multi_edit", "str_replace_based_edit_tool"]);
const READ_TOOLS = new Set(["read", "ls"]);
const SEARCH_TOOLS = new Set(["grep", "find", "glob", "web_search", "web_fetch"]);
const RUN_TOOLS = new Set(["bash", "run", "terminal"]);

function toolCategory(name: string): ToolCategory {
	const normalized = name.toLowerCase();
	if (EDIT_TOOLS.has(normalized)) return "edit";
	if (READ_TOOLS.has(normalized)) return "read";
	if (SEARCH_TOOLS.has(normalized)) return "search";
	if (RUN_TOOLS.has(normalized)) return "run";
	return "other";
}

function toolPath(item: ToolItem): string {
	const args = item.toolCall.arguments ?? {};
	const value = args.file_path ?? args.path;
	return typeof value === "string" ? value : "";
}

function baseName(path: string): string {
	return path.split(/[/\\]/).filter(Boolean).pop() ?? path;
}

function shortText(value: string, max = 48): string {
	const clean = value.replace(/\s+/g, " ").trim();
	return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

type LogRow =
	| { kind: "reasoning"; item: Extract<AssistantTimelineItem, { kind: "reasoning" }> }
	| { kind: "toolGroup"; items: ToolItem[] };

/** Merge consecutive tool calls of the same category so a turn reads as
 *  Read / Searched / Edited / Ran instead of one row per call. */
export function groupTimeline(items: AssistantTimelineItem[]): LogRow[] {
	const rows: LogRow[] = [];
	for (const item of items) {
		if (item.kind === "reasoning") {
			rows.push({ kind: "reasoning", item });
			continue;
		}
		if (item.kind !== "tool") continue;
		const category = toolCategory(item.toolCall.name);
		const last = rows.at(-1);
		if (
			last &&
			last.kind === "toolGroup" &&
			category !== "other" &&
			toolCategory(last.items[0]!.toolCall.name) === category
		) {
			last.items.push(item);
		} else {
			rows.push({ kind: "toolGroup", items: [item] });
		}
	}
	return rows;
}

interface GroupSummary {
	verb: string;
	detail: string;
	added?: number;
	removed?: number;
	note?: string;
	noteTone?: "ok" | "error" | "muted";
}

export function summarizeToolGroup(
	items: ToolItem[],
	toolResults: Map<string, ToolResultMessage>,
): GroupSummary {
	const category = toolCategory(items[0]!.toolCall.name);
	const results = items.map((item) => (item.toolCall.id ? toolResults.get(item.toolCall.id) : undefined));
	const errorCount = results.filter((result) => result?.isError).length;

	if (category === "edit") {
		const paths = new Set<string>();
		let added = 0;
		let removed = 0;
		for (let index = 0; index < items.length; index++) {
			const item = items[index]!;
			const path = toolPath(item);
			if (path) paths.add(path);
			const details = results[index]?.details as { diff?: unknown } | undefined;
			if (typeof details?.diff === "string") {
				const stats = diffStats(details.diff);
				added += stats.added;
				removed += stats.removed;
			} else if (item.toolCall.name === "write") {
				const content = item.toolCall.arguments.content;
				if (typeof content === "string") {
					const rows = content.split("\n");
					if (rows.length > 1 && rows.at(-1) === "") rows.pop();
					added += rows.length;
				}
			}
		}
		return {
			verb: "Edited",
			detail: paths.size > 0 ? `${paths.size} ${paths.size === 1 ? "file" : "files"}` : `${items.length} edits`,
			added,
			removed,
		};
	}

	if (category === "read") {
		const paths = new Set<string>();
		for (const item of items) {
			const path = toolPath(item);
			if (path) paths.add(path);
		}
		return {
			verb: "Read",
			detail:
				paths.size === 1
					? baseName([...paths][0]!)
					: paths.size > 1
						? `${paths.size} files`
						: `${items.length} calls`,
		};
	}

	if (category === "search") {
		const patterns = items
			.map((item) => {
				const args = item.toolCall.arguments ?? {};
				const pattern = args.pattern ?? args.query;
				return typeof pattern === "string" ? pattern : "";
			})
			.filter(Boolean);
		return {
			verb: "Searched",
			detail: patterns.length === 1 ? `"${shortText(patterns[0]!, 36)}"` : `${items.length} searches`,
		};
	}

	if (category === "run") {
		const commands = items
			.map((item) => {
				const args = item.toolCall.arguments ?? {};
				const command = args.command ?? args.c;
				return typeof command === "string" ? command : "";
			})
			.filter(Boolean);
		return {
			verb: "Ran",
			detail: commands.length === 1 ? shortText(commands[0]!, 40) : `${items.length} commands`,
			note: errorCount > 0 ? `${errorCount} failed` : "passed",
			noteTone: errorCount > 0 ? "error" : "ok",
		};
	}

	return {
		verb: items[0]!.toolCall.name,
		detail: `${items.length} calls`,
		note: errorCount > 0 ? `${errorCount} failed` : undefined,
		noteTone: errorCount > 0 ? "error" : undefined,
	};
}


