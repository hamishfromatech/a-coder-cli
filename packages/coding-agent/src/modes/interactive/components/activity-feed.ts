/**
 * ActivityFeed — one transient line for the tool call that is running now.
 *
 *   ┊ ⚡ bash      npm run test   ⠹
 *
 * The transcript tool cards remain the record; this row only answers "what is
 * happening right now" during a long batch. It renders zero lines when nothing
 * is running, so it costs nothing at rest. Long details truncate from the end
 * (never wrap, never overflow), and reduced motion renders no spinner.
 */

import { type Component, isReducedMotion, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { theme } from "../theme/theme.ts";

const MAX_TOOL_LABEL = 12;
const FRAME_INTERVAL_MS = 100;

export interface RunningToolCall {
	toolCallId: string;
	toolName: string;
	args: Record<string, unknown>;
}

function sanitize(text: string): string {
	return text
		.replace(/[\r\n\t]+/g, " ")
		.replace(/ +/g, " ")
		.trim();
}

function firstString(args: Record<string, unknown>, ...keys: string[]): string | undefined {
	for (const key of keys) {
		const value = args[key];
		if (typeof value === "string" && value.length > 0) return value;
	}
	return undefined;
}

/** The path/command/query a tool is acting on, for the feed's detail column. */
export function describeToolCall(toolName: string, args: Record<string, unknown>): string {
	switch (toolName) {
		case "bash":
			return firstString(args, "command") ?? "";
		case "read":
		case "write":
		case "edit":
			return firstString(args, "path", "file_path") ?? "";
		case "grep": {
			const pattern = firstString(args, "pattern");
			return pattern ? `"${pattern}"` : "";
		}
		case "ls":
			return firstString(args, "path", "file_path") ?? ".";
		case "task_create":
		case "task_update":
			return firstString(args, "subject", "description") ?? "";
		default:
			return (
				firstString(
					args,
					"path",
					"file_path",
					"command",
					"pattern",
					"query",
					"url",
					"name",
					"description",
					"subject",
				) ?? ""
			);
	}
}

export class ActivityFeedComponent implements Component {
	private readonly running = new Map<string, RunningToolCall>();
	/** Insertion order; the last entry is the tool shown in the row. */
	private readonly order: string[] = [];
	private readonly requestRender: () => void;
	private timer: ReturnType<typeof setInterval> | undefined;
	private frameIndex = 0;

	constructor(requestRender: () => void) {
		this.requestRender = requestRender;
	}

	start(toolCallId: string, toolName: string, args: Record<string, unknown>): void {
		if (!this.running.has(toolCallId)) this.order.push(toolCallId);
		this.running.set(toolCallId, { toolCallId, toolName, args });
		this.syncTimer();
		this.requestRender();
	}

	finish(toolCallId: string): void {
		if (!this.running.delete(toolCallId)) return;
		const index = this.order.indexOf(toolCallId);
		if (index >= 0) this.order.splice(index, 1);
		this.syncTimer();
		this.requestRender();
	}

	clear(): void {
		if (this.running.size === 0) return;
		this.running.clear();
		this.order.length = 0;
		this.syncTimer();
		this.requestRender();
	}

	dispose(): void {
		if (this.timer) {
			clearInterval(this.timer);
			this.timer = undefined;
		}
	}

	invalidate(): void {
		// No cached lines: the row is rebuilt from live theme data each render.
	}

	private syncTimer(): void {
		const frames = theme.spinner.thinkingFrames;
		const animate = this.order.length > 0 && frames.length > 1 && !isReducedMotion();
		if (animate && !this.timer) {
			this.timer = setInterval(() => {
				this.frameIndex++;
				this.requestRender();
			}, FRAME_INTERVAL_MS);
		} else if (!animate && this.timer) {
			clearInterval(this.timer);
			this.timer = undefined;
		}
	}

	private currentFrame(): string {
		if (isReducedMotion()) return "";
		const frames = theme.spinner.thinkingFrames;
		if (frames.length === 0) return "";
		return frames[this.frameIndex % frames.length];
	}

	render(width: number): string[] {
		const current = this.order.length > 0 ? this.running.get(this.order[this.order.length - 1]) : undefined;
		if (!current) return [];

		const prefix = theme.branding.toolPrefix;
		const glyph = theme.getToolGlyph(current.toolName);
		const label = truncateToWidth(current.toolName, MAX_TOOL_LABEL, "…");
		const frame = this.currentFrame();

		const headPlain = `${prefix} ${glyph} ${label}`;
		const tailWidth = frame ? visibleWidth(frame) + 1 : 0;
		const detailBudget = width - visibleWidth(headPlain) - tailWidth - 1;
		// Only the head is guaranteed to fit; the detail gives way first, from the end.
		const detail =
			detailBudget > 0
				? truncateToWidth(sanitize(describeToolCall(current.toolName, current.args)), detailBudget, "…")
				: "";

		let line = `${theme.fg("dim", prefix)} ${theme.fg("accent", glyph)} ${theme.fg("toolTitle", label)}`;
		if (detail) line += ` ${theme.fg("muted", detail)}`;
		if (frame) line += ` ${theme.fg("accent", frame)}`;
		return [truncateToWidth(line, width, "…")];
	}
}
