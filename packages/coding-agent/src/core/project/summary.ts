/**
 * Projections of durable projects shared by the CLI, TUI and RPC layers: a
 * compact summary with plan progress and pending requests, and normalized
 * transcript entries read from the durable conversation.
 */

import type { EntryRecord } from "@earendil-works/pi-durable";
import { parsePlanItems } from "./plan.ts";
import type {
	ProjectBudget,
	ProjectEnv,
	ProjectFitAssessment,
	ProjectPendingRequest,
	ProjectPlanItem,
	ProjectRecord,
	ProjectStatus,
	ProjectUsage,
} from "./types.ts";

/** One-line preview of a project's final summary for CLI/TUI status views. */
export function briefProjectSummary(summary: string | undefined, maxLines = 2, maxChars = 280): string | undefined {
	if (!summary) return undefined;
	const lines = summary
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean);
	if (lines.length === 0) return undefined;
	let text = lines.slice(0, maxLines).join(" ");
	if (lines.length > maxLines || text.length > maxChars) {
		text = `${text.slice(0, maxChars).trimEnd()}\u2026`;
	}
	return text;
}

/** Plan progress for a project summary. */
export interface ProjectPlanProgress {
	readonly total: number;
	readonly done: number;
	readonly next?: string;
	readonly items: readonly ProjectPlanItem[];
}

/** Compact view of a project record. */
export interface ProjectSummary {
	readonly id: string;
	readonly title: string;
	readonly goal: string;
	readonly cwd: string;
	readonly provider: string;
	readonly modelId: string;
	readonly thinkingLevel?: string;
	readonly status: ProjectStatus;
	readonly summary?: string;
	readonly waitingQuestion?: string;
	readonly createdAt: number;
	readonly updatedAt: number;
	readonly budget: ProjectBudget;
	readonly usage: ProjectUsage;
	readonly env?: ProjectEnv;
	readonly tools?: readonly string[];
	readonly fit?: ProjectFitAssessment;
	readonly plan?: ProjectPlanProgress;
	readonly pending: readonly ProjectPendingRequest[];
}

export function summarizeProject(record: ProjectRecord): ProjectSummary {
	const items = parsePlanItems(record.plan);
	const open = items.filter((item) => !item.done);
	const plan: ProjectPlanProgress | undefined =
		items.length > 0
			? {
					total: items.length,
					done: items.length - open.length,
					...(open[0] ? { next: open[0].text } : {}),
					items,
				}
			: undefined;
	return {
		id: record.id,
		title: record.title,
		goal: record.goal,
		cwd: record.cwd,
		provider: record.provider,
		modelId: record.modelId,
		...(record.thinkingLevel ? { thinkingLevel: record.thinkingLevel } : {}),
		status: record.status,
		...(record.summary !== undefined ? { summary: record.summary } : {}),
		...(record.waitingQuestion !== undefined ? { waitingQuestion: record.waitingQuestion } : {}),
		createdAt: record.createdAt,
		updatedAt: record.updatedAt,
		budget: record.budget,
		usage: record.usage,
		...(record.env ? { env: record.env } : {}),
		...(record.tools && record.tools.length > 0 ? { tools: record.tools } : {}),
		...(record.fit ? { fit: record.fit } : {}),
		...(plan ? { plan } : {}),
		pending: record.pending,
	};
}

export function summarizeProjects(records: readonly ProjectRecord[]): ProjectSummary[] {
	return records.map(summarizeProject);
}

/** A durable project transcript entry for display. */
export interface ProjectTranscriptEntry {
	readonly id: string;
	readonly role: "user" | "assistant" | "tool";
	readonly text: string;
	readonly toolName?: string;
	readonly toolCallId?: string;
	readonly isError?: boolean;
	readonly timestamp?: number;
}

function contentText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const part of content) {
		if (!part || typeof part !== "object") continue;
		const record = part as { type?: string; text?: string };
		if (record.type === "text" && typeof record.text === "string") parts.push(record.text);
	}
	return parts.join("\n");
}

interface StoredMessage {
	readonly role?: string;
	readonly content?: unknown;
	readonly timestamp?: number;
	readonly toolName?: string;
	readonly toolCallId?: string;
	readonly isError?: boolean;
}

/** Map one durable entry to a transcript entry, or undefined when it carries no displayable message. */
export function transcriptEntryFromRecord(entry: EntryRecord): ProjectTranscriptEntry | undefined {
	const message = entry.model?.[0] as StoredMessage | undefined;
	if (!message) return undefined;
	const timestamp = typeof message.timestamp === "number" ? message.timestamp : undefined;
	if (entry.kind === "pi.user" || message.role === "user") {
		const text = contentText(message.content).trim();
		if (!text) return undefined;
		return { id: String(entry.id), role: "user", text, ...(timestamp !== undefined ? { timestamp } : {}) };
	}
	if (entry.kind === "pi.assistant" || message.role === "assistant") {
		const text = contentText(message.content).trim();
		if (!text) return undefined;
		return { id: String(entry.id), role: "assistant", text, ...(timestamp !== undefined ? { timestamp } : {}) };
	}
	if (entry.kind === "pi.tool-result" || message.role === "toolResult") {
		return {
			id: String(entry.id),
			role: "tool",
			text: contentText(message.content),
			...(message.toolName ? { toolName: message.toolName } : {}),
			...(message.toolCallId ? { toolCallId: message.toolCallId } : {}),
			...(message.isError ? { isError: true } : {}),
			...(timestamp !== undefined ? { timestamp } : {}),
		};
	}
	return undefined;
}

/** Map durable entries in order to transcript entries, dropping non-displayable ones. */
export function mapTranscriptEntries(entries: readonly EntryRecord[]): ProjectTranscriptEntry[] {
	const result: ProjectTranscriptEntry[] = [];
	for (const entry of entries) {
		const mapped = transcriptEntryFromRecord(entry);
		if (mapped) result.push(mapped);
	}
	return result;
}
