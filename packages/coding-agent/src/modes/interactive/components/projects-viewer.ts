/**
 * ProjectsViewer — interactive dashboard for durable projects in the TUI.
 *
 *   list   — every project sorted with active/waiting first, live plan
 *            progress, pending-request badges and usage. Enter opens a project.
 *   detail — goal, status, plan checklist, parked approvals/questions with
 *            actions, and a live tail of the durable transcript.
 *
 * Polls the ProjectService while open so the view follows runs as they make
 * progress (new transcript entries, plan updates, parked requests). Keys are
 * shown in the footer; nothing here mutates state without an explicit key.
 */

import { Container, getKeybindings, Spacer, Text, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { ProjectService } from "../../../core/project/service.ts";
import {
	briefProjectSummary,
	type ProjectSummary,
	type ProjectTranscriptEntry,
} from "../../../core/project/summary.ts";
import type { ProjectPendingRequest, ProjectStatus } from "../../../core/project/types.ts";
import { theme } from "../theme/theme.ts";

interface TuiLike {
	requestRender: () => void;
	terminal: { rows: number };
}

export interface ProjectsViewerActions {
	/** Start/resume a project run in the background (prompt optional). */
	readonly run: (projectId: string, prompt?: string) => void | Promise<void>;
	/** Answer a parked approval (`allow`) or question (`text`). */
	readonly answer: (projectId: string, key: string, answer: { allow?: boolean; text?: string }) => Promise<unknown>;
	readonly stop: (projectId: string) => Promise<unknown>;
	readonly remove: (projectId: string) => Promise<unknown>;
	/** Create a project from a goal (using the session's plan and model) and start it. */
	readonly create: (goal: string) => Promise<{ id?: string; error?: string }>;
}

export interface ProjectsViewerOptions {
	readonly service: ProjectService;
	readonly cwd: string;
	readonly tui?: TuiLike;
	readonly onClose: () => void;
	readonly actions: ProjectsViewerActions;
}

const STATUS_LABEL: Record<ProjectStatus, string> = {
	idle: "idle",
	running: "running",
	waiting: "waiting for you",
	done: "done",
	paused: "paused",
	failed: "failed",
	stopped: "stopped",
};

const STATUS_TONE: Record<ProjectStatus, "accent" | "warning" | "success" | "error" | "muted" | "dim"> = {
	idle: "muted",
	running: "accent",
	waiting: "warning",
	done: "success",
	paused: "warning",
	failed: "error",
	stopped: "dim",
};

const STATUS_ORDER: Record<ProjectStatus, number> = {
	running: 0,
	waiting: 1,
	paused: 2,
	idle: 3,
	failed: 4,
	stopped: 5,
	done: 6,
};

const SPINNER_FRAMES = ["◐", "◓", "◑", "◒"];
const POLL_INTERVAL_MS = 700;

function statusGlyph(status: ProjectStatus): string {
	if (status === "running") {
		const frame = SPINNER_FRAMES[Math.floor(Date.now() / 150) % SPINNER_FRAMES.length]!;
		return theme.fg("accent", frame);
	}
	const glyph: Record<ProjectStatus, string> = {
		idle: "○",
		running: "◐",
		waiting: "⚑",
		done: "✓",
		paused: "‖",
		failed: "✗",
		stopped: "■",
	};
	return theme.fg(STATUS_TONE[status], glyph[status]);
}

function statusLabel(status: ProjectStatus): string {
	return theme.fg(STATUS_TONE[status], STATUS_LABEL[status]);
}

function relativeTime(ms: number): string {
	const delta = Math.max(0, Date.now() - ms);
	if (delta < 60_000) return "just now";
	if (delta < 3_600_000) return `${Math.floor(delta / 60_000)}m ago`;
	if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)}h ago`;
	return `${Math.floor(delta / 86_400_000)}d ago`;
}

function formatTokens(n: number): string {
	if (n < 1000) return `${n}`;
	if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
	return `${(n / 1_000_000).toFixed(1)}M`;
}

function truncateText(text: string, maxLen: number): string {
	if (maxLen <= 1) return "";
	return text.length <= maxLen ? text : `${text.slice(0, maxLen - 1)}…`;
}

function progressBar(done: number, total: number, width = 6): string {
	const filled = total <= 0 ? 0 : Math.max(0, Math.min(width, Math.round((done / total) * width)));
	return theme.fg("success", "▰".repeat(filled)) + theme.fg("dim", "▱".repeat(width - filled));
}

function sortProjects(projects: readonly ProjectSummary[]): ProjectSummary[] {
	return [...projects].sort((a, b) => {
		const order = STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
		return order !== 0 ? order : b.updatedAt - a.updatedAt;
	});
}

function entryLines(entry: ProjectTranscriptEntry, maxWidth: number): string[] {
	const text = entry.text.trim();
	const clip = (value: string) => truncateText(value.replace(/\s+/g, " ").trim(), Math.max(20, maxWidth));
	const lines: string[] = [];
	if (entry.role === "tool") {
		const mark = entry.isError ? theme.fg("error", "✗") : theme.fg("success", "✓");
		lines.push(`${mark} ${theme.fg("muted", entry.toolName ?? "tool")}`);
		const detail = clip(text);
		if (detail) lines.push(theme.fg("dim", `  ${detail}`));
		return lines;
	}
	if (entry.role === "user") {
		lines.push(theme.fg("accent", "You"));
		for (const line of text
			.split(/\r?\n/)
			.filter((l) => l.trim())
			.slice(0, 3)) {
			lines.push(theme.fg("text", `  ${clip(line)}`));
		}
		return lines;
	}
	lines.push(theme.fg("success", "Agent"));
	const body = text.split(/\r?\n/).filter((l) => l.trim());
	for (const line of body.slice(0, 4)) lines.push(theme.fg("text", `  ${clip(line)}`));
	if (body.length > 4) lines.push(theme.fg("dim", `  … ${body.length - 4} more lines`));
	return lines;
}

type InputKind = "new" | "prompt" | "answer";

interface ViewerInput {
	readonly kind: InputKind;
	readonly label: string;
	value: string;
	readonly key?: string;
}

export class ProjectsViewerComponent extends Container {
	/** Last render width; used for full-row selection and layout. */
	private width = 120;
	private mode: "list" | "detail" = "list";
	private projects: ProjectSummary[] = [];
	private selectedIndex = 0;
	private scrollOffset = 0;
	private detailId?: string;
	private detail?: ProjectSummary;
	private entries: ProjectTranscriptEntry[] = [];
	/** Transcript entries scrolled back from the live tail (0 = live). */
	private detailScroll = 0;
	private input?: ViewerInput;
	private notice?: string;
	private confirmRemoveId?: string;
	private readonly options: ProjectsViewerOptions;
	private readonly bodyContainer: Container;
	private readonly hint: Text;
	private readonly tui?: TuiLike;
	private pollTimer?: ReturnType<typeof setInterval>;
	private refreshing = false;
	private lastSignature = "";

	constructor(options: ProjectsViewerOptions) {
		super();
		this.options = options;
		this.tui = options.tui;
		this.projects = sortProjects(options.service.summaries());

		this.addChild(new Spacer(1));
		this.bodyContainer = new Container();
		this.addChild(this.bodyContainer);
		this.addChild(new Spacer(1));
		this.hint = new Text("", 1, 0);
		this.addChild(this.hint);

		this.rerender();
		void this.refresh(true);
		this.pollTimer = setInterval(() => {
			void this.refresh(false);
		}, POLL_INTERVAL_MS);
		this.pollTimer.unref?.();
	}

	/** Stop polling; call when the viewer is removed from the editor area. */
	dispose(): void {
		if (this.pollTimer) {
			clearInterval(this.pollTimer);
			this.pollTimer = undefined;
		}
	}

	private currentDetail(): ProjectSummary | undefined {
		if (!this.detailId) return undefined;
		return this.projects.find((project) => project.id === this.detailId);
	}

	private signature(): string {
		const projects = this.projects
			.map(
				(p) =>
					`${p.id}:${p.status}:${p.updatedAt}:${p.pending.length}:${p.plan?.done ?? 0}/${p.plan?.total ?? 0}:${p.usage.rounds}:${p.summary?.length ?? 0}`,
			)
			.join("|");
		const last = this.entries.at(-1);
		return `${projects}#${this.detailId ?? ""}#${this.entries.length}#${last?.id ?? ""}#${last?.text.length ?? 0}`;
	}

	private async refresh(force: boolean): Promise<void> {
		if (this.refreshing) return;
		this.refreshing = true;
		try {
			const service = this.options.service;
			this.projects = sortProjects(service.summaries());
			if (this.selectedIndex >= this.projects.length) {
				this.selectedIndex = Math.max(0, this.projects.length - 1);
			}
			if (this.detailId) {
				const detail = this.currentDetail();
				this.detail = detail;
				if (detail) {
					const entries = await service.getTranscript(detail.id, 120).catch(() => []);
					if (this.detailId === detail.id) this.entries = entries;
				} else {
					this.entries = [];
				}
			}
			const active =
				this.projects.some((p) => p.status === "running" || p.status === "waiting") ||
				this.detail?.status === "running" ||
				this.detail?.status === "waiting";
			const signature = this.signature();
			if (force || active || signature !== this.lastSignature) {
				this.lastSignature = signature;
				this.rerender();
				this.tui?.requestRender();
			}
		} finally {
			this.refreshing = false;
		}
	}

	private getListViewportRows(): number {
		const rows = this.tui?.terminal.rows ?? 24;
		// Two lines per row plus chrome; never tiny, never the whole screen.
		const usable = Math.floor((rows - 10) / 2);
		return Math.max(3, Math.min(9, usable));
	}

	private keepSelectionInWindow(): void {
		const viewRows = this.getListViewportRows();
		if (this.selectedIndex < this.scrollOffset) {
			this.scrollOffset = this.selectedIndex;
		} else if (this.selectedIndex >= this.scrollOffset + viewRows) {
			this.scrollOffset = this.selectedIndex - viewRows + 1;
		}
	}

	private async openSelected(): Promise<void> {
		const project = this.projects[this.selectedIndex];
		if (!project) return;
		this.mode = "detail";
		this.detailId = project.id;
		this.detail = project;
		this.entries = [];
		this.detailScroll = 0;
		this.notice = undefined;
		this.confirmRemoveId = undefined;
		this.rerender();
		this.tui?.requestRender();
		await this.refresh(true);
	}

	private backToList(): void {
		this.mode = "list";
		this.detailId = undefined;
		this.detail = undefined;
		this.entries = [];
		this.detailScroll = 0;
		this.input = undefined;
		this.notice = undefined;
		this.confirmRemoveId = undefined;
		this.rerender();
	}

	private async approveFirst(request: ProjectPendingRequest, allow: boolean): Promise<void> {
		if (!this.detail) return;
		try {
			await this.options.actions.answer(this.detail.id, request.key, { allow });
			this.notice = `${allow ? "Approved" : "Denied"} ${request.tool ?? "tool"} · ${request.key}`;
		} catch (error) {
			this.notice = error instanceof Error ? error.message : String(error);
		}
		this.confirmRemoveId = undefined;
		await this.refresh(true);
		this.rerender();
	}

	private askQuestion(request: ProjectPendingRequest): void {
		if (!this.detail) return;
		this.input = { kind: "answer", label: "Answer", value: "", key: request.key };
		this.notice = undefined;
		this.rerender();
	}

	private async stopCurrent(): Promise<void> {
		const project = this.detail ?? this.projects[this.selectedIndex];
		if (!project) return;
		try {
			await this.options.actions.stop(project.id);
			this.notice = `Stop requested for ${truncateText(project.title, 40)}`;
		} catch (error) {
			this.notice = error instanceof Error ? error.message : String(error);
		}
		this.confirmRemoveId = undefined;
		await this.refresh(true);
		this.rerender();
	}

	private removeCurrent(): void {
		const project = this.detail ?? this.projects[this.selectedIndex];
		if (!project) return;
		if (this.confirmRemoveId !== project.id) {
			this.confirmRemoveId = project.id;
			this.notice = `Press x again to remove "${truncateText(project.title, 40)}"`;
			this.rerender();
			return;
		}
		void (async () => {
			try {
				await this.options.actions.remove(project.id);
				this.notice = `Removed ${truncateText(project.title, 40)}`;
			} catch (error) {
				this.notice = error instanceof Error ? error.message : String(error);
			}
			this.confirmRemoveId = undefined;
			if (this.detailId === project.id) this.backToList();
			await this.refresh(true);
			this.rerender();
		})();
	}

	private startRun(prompt?: string): void {
		const project = this.detail ?? this.projects[this.selectedIndex];
		if (!project) return;
		if (project.status === "running") {
			this.notice = "Project is already running.";
			this.rerender();
			return;
		}
		void Promise.resolve(this.options.actions.run(project.id, prompt)).catch((error) => {
			this.notice = error instanceof Error ? error.message : String(error);
			this.rerender();
		});
		this.notice = project.status === "waiting" ? "Resuming…" : "Starting run…";
		this.rerender();
		void this.refresh(true);
	}

	private async submitInput(): Promise<void> {
		const input = this.input;
		if (!input) return;
		this.input = undefined;
		const value = input.value.trim();
		if (input.kind === "new") {
			if (!value) {
				this.notice = "A goal is required.";
				this.rerender();
				return;
			}
			this.notice = "Starting project…";
			this.rerender();
			try {
				const result = await this.options.actions.create(value);
				if (result.error) {
					this.notice = result.error;
				} else if (result.id) {
					this.notice = "Project started — following its progress.";
					this.mode = "detail";
					this.detailId = result.id;
					this.detail = undefined;
					this.entries = [];
					this.detailScroll = 0;
				}
			} catch (error) {
				this.notice = error instanceof Error ? error.message : String(error);
			}
		} else if (input.kind === "prompt") {
			if (!this.detail) return;
			try {
				await this.options.actions.run(this.detail.id, value || undefined);
				this.notice = value ? "Prompt sent." : "Resuming…";
			} catch (error) {
				this.notice = error instanceof Error ? error.message : String(error);
			}
		} else if (input.kind === "answer") {
			if (!this.detail || !input.key) return;
			if (!value) {
				this.notice = "Enter an answer.";
				this.input = input;
				this.rerender();
				return;
			}
			try {
				await this.options.actions.answer(this.detail.id, input.key, { text: value });
				this.notice = "Answer sent.";
			} catch (error) {
				this.notice = error instanceof Error ? error.message : String(error);
			}
		}
		await this.refresh(true);
		this.rerender();
	}

	handleInput(keyData: string): void {
		const kb = getKeybindings();
		const back = kb.matches(keyData, "tui.select.cancel") || keyData === "\x1b";
		const up = kb.matches(keyData, "tui.select.up");
		const down = kb.matches(keyData, "tui.select.down");
		const confirm = kb.matches(keyData, "tui.select.confirm") || keyData === "\r" || keyData === "\n";

		if (this.input) {
			if (back) {
				this.input = undefined;
				this.notice = undefined;
				this.rerender();
				return;
			}
			if (confirm) {
				void this.submitInput();
				return;
			}
			if (keyData === "\x7f" || keyData === "\b") {
				this.input.value = this.input.value.slice(0, -1);
				this.rerender();
				return;
			}
			// Ignore other escape sequences (arrows etc.) and control keys.
			const stripped = keyData.replace(/\x1b\[[0-9;?]*[A-Za-z~]/g, "").replace(/[\x00-\x1f\x7f]/g, "");
			if (stripped) {
				this.input.value += stripped;
				this.rerender();
			}
			return;
		}

		if (this.mode === "list") {
			if (back) {
				this.options.onClose();
				return;
			}
			if (up || keyData === "k") {
				this.selectedIndex = Math.max(0, this.selectedIndex - 1);
				this.keepSelectionInWindow();
				this.notice = undefined;
				this.confirmRemoveId = undefined;
				this.rerender();
				return;
			}
			if (down || keyData === "j") {
				this.selectedIndex = Math.min(Math.max(0, this.projects.length - 1), this.selectedIndex + 1);
				this.keepSelectionInWindow();
				this.notice = undefined;
				this.confirmRemoveId = undefined;
				this.rerender();
				return;
			}
			if (confirm || keyData === "l") {
				void this.openSelected();
				return;
			}
			if (keyData === "n") {
				this.input = { kind: "new", label: "New project goal", value: "" };
				this.notice = undefined;
				this.rerender();
				return;
			}
			if (keyData === "s") {
				const project = this.projects[this.selectedIndex];
				if (project && project.status !== "done" && project.status !== "stopped") void this.stopCurrent();
				else if (project) {
					this.notice = "Project is not running.";
					this.rerender();
				}
				return;
			}
			if (keyData === "x") {
				this.removeCurrent();
				return;
			}
			if (keyData === "r") {
				void this.refresh(true);
				return;
			}
			return;
		}

		// Detail mode.
		const detail = this.detail;
		if (back) {
			this.backToList();
			this.tui?.requestRender();
			return;
		}
		if (up || keyData === "k") {
			this.detailScroll = Math.min(Math.max(0, this.entries.length - 1), this.detailScroll + 2);
			this.rerender();
			return;
		}
		if (down || keyData === "j") {
			this.detailScroll = Math.max(0, this.detailScroll - 2);
			this.rerender();
			return;
		}
		if (!detail) return;
		if (keyData === "p") {
			this.input = { kind: "prompt", label: "Prompt (empty = continue)", value: "" };
			this.notice = undefined;
			this.rerender();
			return;
		}
		if (confirm || keyData === "r") {
			this.startRun();
			return;
		}
		if (keyData === "a" || keyData === "d") {
			const approval = detail.pending.find((request) => request.kind === "approval");
			if (approval) void this.approveFirst(approval, keyData === "a");
			else {
				this.notice = "No pending approval.";
				this.rerender();
			}
			return;
		}
		if (keyData === "q") {
			const question = detail.pending.find((request) => request.kind === "question");
			if (question) this.askQuestion(question);
			else {
				this.notice = "No pending question.";
				this.rerender();
			}
			return;
		}
		if (keyData === "s") {
			void this.stopCurrent();
			return;
		}
		if (keyData === "x") {
			this.removeCurrent();
			return;
		}
	}

	private rerender(): void {
		this.bodyContainer.clear();
		this.hint.setText(this.renderHint());
		if (this.mode === "list") this.renderList();
		else this.renderDetail();
	}

	private renderHint(): string {
		if (this.input) {
			const maxWidth = Math.max(20, this.width - this.input.label.length - 6);
			const value = this.input.value.length > maxWidth ? this.input.value.slice(-maxWidth) : this.input.value;
			return `${theme.fg("accent", `> ${this.input.label}: `)}${theme.fg("text", value)}${theme.fg(
				"accent",
				"▌",
			)}  ${theme.fg("dim", "Enter submit · Esc cancel")}`;
		}
		if (this.mode === "list") {
			return theme.fg("dim", "↑↓ select · Enter open · n new · s stop · x remove · r refresh · Esc close");
		}
		const detail = this.detail;
		const parts = ["Esc back", "p prompt", "r run/resume", "s stop", "x remove", "↑↓ scroll"];
		if (detail?.pending.some((request) => request.kind === "approval")) parts.splice(1, 0, "a approve", "d deny");
		if (detail?.pending.some((request) => request.kind === "question")) parts.splice(1, 0, "q answer");
		return theme.fg("dim", parts.join(" · "));
	}

	private renderList(): void {
		const contentWidth = Math.max(30, this.width - 2);
		const activeCount = this.projects.filter(
			(project) => project.status === "running" || project.status === "waiting",
		).length;
		const pendingCount = this.projects.reduce((count, project) => count + project.pending.length, 0);
		const summaryParts = [`${this.projects.length} total`];
		if (activeCount > 0) summaryParts.push(`${activeCount} active`);
		if (pendingCount > 0) summaryParts.push(`${pendingCount} waiting for you`);
		this.bodyContainer.addChild(
			new Text(
				`${theme.fg("accent", theme.bold("Durable projects"))}  ${theme.fg("muted", summaryParts.join(" · "))}`,
				1,
				0,
			),
		);

		if (this.projects.length === 0) {
			this.bodyContainer.addChild(new Spacer(1));
			this.bodyContainer.addChild(
				new Text(
					theme.fg(
						"muted",
						"No durable projects yet. Press n to start one from a goal (uses this session's plan and model).",
					),
					1,
					0,
				),
			);
			return;
		}

		const viewRows = this.getListViewportRows();
		this.scrollOffset = Math.max(0, Math.min(this.scrollOffset, this.projects.length - viewRows));
		const start = this.scrollOffset;
		const end = Math.min(this.projects.length, start + viewRows);
		if (start > 0) {
			this.bodyContainer.addChild(new Text(theme.fg("dim", `  … ${start} more above`), 0, 0));
		}
		for (let index = start; index < end; index++) {
			const project = this.projects[index]!;
			const selected = index === this.selectedIndex;
			const cursor = selected ? "▸" : " ";
			const pendingBadge =
				project.pending.length > 0 ? `  ${theme.fg("warning", theme.bold(`⚑ ${project.pending.length}`))}` : "";
			const title = truncateText(project.title, Math.max(16, contentWidth - 42));
			let head = `${cursor} ${statusGlyph(project.status)} ${selected ? theme.fg("text", theme.bold(title)) : theme.fg("text", title)}  ${statusLabel(project.status)}${pendingBadge}`;
			const meta: string[] = [];
			if (project.plan && project.plan.total > 0) {
				meta.push(
					`${progressBar(project.plan.done, project.plan.total)} ${project.plan.done}/${project.plan.total}`,
				);
			}
			const tokens = formatTokens(project.usage.inputTokens + project.usage.outputTokens);
			meta.push(`${project.usage.rounds}r · ${tokens} tok`);
			meta.push(relativeTime(project.updatedAt));
			const metaText = theme.fg("dim", meta.join("  "));
			const gap = Math.max(1, contentWidth - visibleWidth(head) - visibleWidth(metaText));
			head = `${head}${" ".repeat(gap)}${metaText}`;
			const padded = head + " ".repeat(Math.max(0, contentWidth - visibleWidth(head)));
			this.bodyContainer.addChild(new Text(selected ? theme.bg("selectedBg", padded) : padded, 0, 0));

			const secondParts: string[] = [];
			if (project.plan?.next && project.status !== "done") {
				secondParts.push(`Next: ${project.plan.next}`);
			} else if (project.waitingQuestion) {
				secondParts.push(`Question: ${project.waitingQuestion}`);
			} else if (project.summary) {
				secondParts.push(briefProjectSummary(project.summary, 1, 140) ?? "");
			} else {
				secondParts.push(project.goal);
			}
			const second = truncateText(
				`${selected ? " " : " "}   ${secondParts.filter(Boolean).join(" · ")}`,
				contentWidth,
			);
			this.bodyContainer.addChild(new Text(selected ? theme.fg("muted", second) : theme.fg("dim", second), 0, 0));
		}
		if (end < this.projects.length) {
			this.bodyContainer.addChild(new Text(theme.fg("dim", `  … ${this.projects.length - end} more below`), 0, 0));
		}
		if (this.notice) {
			this.bodyContainer.addChild(new Spacer(1));
			this.bodyContainer.addChild(new Text(theme.fg("muted", this.notice), 1, 0));
		}
	}

	private renderDetail(): void {
		const detail = this.detail;
		if (!detail) {
			this.bodyContainer.addChild(new Text(theme.fg("muted", "Project not found or was removed."), 1, 0));
			return;
		}
		const rows = this.tui?.terminal.rows ?? 24;
		// Keep the whole viewer (including spacers + hint) inside the terminal
		// so the footer and pending actions never get clipped on small windows.
		const maxBodyLines = Math.max(8, rows - 7);
		const contentWidth = Math.max(24, this.width - 4);
		const lines: string[] = [];
		const add = (text: string) => {
			lines.push(truncateToWidth(text, contentWidth));
		};
		const remaining = () => maxBodyLines - lines.length;

		const pendingBadge =
			detail.pending.length > 0 ? `  ${theme.fg("warning", theme.bold(`⚑ ${detail.pending.length} waiting`))}` : "";
		add(
			`${theme.fg("dim", "←")} ${theme.fg("accent", theme.bold(truncateText(detail.title, Math.max(12, contentWidth - 24))))}  ${statusLabel(detail.status)}${pendingBadge}`,
		);
		add(theme.fg("text", truncateText(detail.goal, contentWidth)));
		const meta: string[] = [
			`${detail.provider}/${detail.modelId}`,
			`rounds ${detail.usage.rounds}`,
			`${formatTokens(detail.usage.inputTokens + detail.usage.outputTokens)} tok`,
		];
		if (detail.usage.costUsd > 0) meta.push(`$${detail.usage.costUsd.toFixed(3)}`);
		if (detail.env && detail.env.kind !== "local") meta.push(`env ${detail.env.kind}`);
		if (detail.tools && detail.tools.length > 0) meta.push(`tools ${detail.tools.join(",")}`);
		meta.push(`updated ${relativeTime(detail.updatedAt)}`);
		add(theme.fg("dim", truncateText(meta.join(" · "), contentWidth)));
		add(theme.fg("dim", truncateText(detail.cwd, contentWidth)));

		if (detail.plan && detail.plan.total > 0) {
			add(
				`${theme.fg("dim", "Plan")}  ${progressBar(detail.plan.done, detail.plan.total)} ${theme.fg(
					"muted",
					`${detail.plan.done}/${detail.plan.total}`,
				)}`,
			);
			const items = detail.plan.items;
			const maxItems = Math.min(4, Math.max(1, remaining() - 8));
			for (const item of items.slice(0, maxItems)) {
				const glyph = item.done ? theme.fg("success", "✓") : theme.fg("dim", "○");
				const text = truncateText(item.text, contentWidth - 6);
				add(`${glyph} ${item.done ? theme.fg("dim", text) : theme.fg("text", text)}`);
			}
			if (items.length > maxItems) {
				add(theme.fg("dim", `  … ${items.length - maxItems} more items`));
			}
		} else if (detail.plan) {
			add(theme.fg("dim", "Plan · 0 items"));
		}

		const pendingShown = detail.pending.slice(0, 2);
		for (const request of pendingShown) {
			if (remaining() < 2) break;
			if (request.kind === "approval") {
				add(`${theme.fg("warning", theme.bold("Approval needed"))}  ${theme.fg("muted", request.tool ?? "tool")}`);
				if (request.argsPreview) {
					add(theme.fg("text", truncateText(request.argsPreview, contentWidth - 2)));
				} else if (request.reason) {
					add(theme.fg("dim", truncateText(request.reason, contentWidth - 2)));
				}
			} else {
				add(theme.fg("accent", theme.bold("Question")));
				add(theme.fg("text", truncateText(request.question ?? "The project asked a question.", contentWidth - 2)));
			}
		}
		if (detail.pending.length > pendingShown.length) {
			add(theme.fg("dim", `  … ${detail.pending.length - pendingShown.length} more pending`));
		}

		if (detail.waitingQuestion && detail.pending.length === 0) {
			add(theme.fg("muted", truncateText(`Waiting: ${detail.waitingQuestion}`, contentWidth)));
		}
		if (detail.summary && detail.status !== "running" && detail.pending.length === 0 && remaining() > 6) {
			add(
				theme.fg(
					"dim",
					truncateText(`Summary: ${briefProjectSummary(detail.summary, 1, 180) ?? ""}`, contentWidth),
				),
			);
		}

		const noticeReserve = this.notice ? 1 : 0;
		// Reserve the transcript header, hidden-entries line and running indicator.
		const transcriptBudget = Math.max(0, remaining() - 1 - noticeReserve - 1 - (detail.status === "running" ? 1 : 0));
		const live = detail.status === "running" ? `  ${theme.fg("accent", "● live")}` : "";
		if (remaining() > 1) {
			add(
				`${theme.fg("dim", "Transcript")}${this.entries.length > 0 ? theme.fg("dim", ` · ${this.entries.length}`) : ""}${live}`,
			);
		}
		if (this.entries.length === 0) {
			if (remaining() > 0) {
				add(
					theme.fg(
						"dim",
						detail.status === "running" ? "Waiting for the first durable entry…" : "No durable entries yet.",
					),
				);
			}
		} else {
			const clippedEntries = this.detailScroll > 0 ? Math.min(this.detailScroll, this.entries.length - 1) : 0;
			const end = Math.max(1, this.entries.length - clippedEntries);
			const blocks = this.entries.slice(0, end).map((entry) => entryLines(entry, contentWidth - 2));
			const selected: string[][] = [];
			let used = 0;
			let index = blocks.length - 1;
			// One line is kept for the "earlier hidden" note when we drop entries.
			const budget = Math.max(1, transcriptBudget - 1);
			while (index >= 0) {
				const block = blocks[index]!;
				if (used + block.length > budget) {
					if (selected.length === 0) {
						selected.unshift(block.slice(-budget));
						used = budget;
						index--;
					}
					break;
				}
				selected.unshift(block);
				used += block.length;
				index--;
			}
			const earlier = index + 1 + (this.entries.length - end);
			if (earlier > 0 && remaining() > 0) {
				add(theme.fg("dim", `  … ${earlier} earlier hidden (↑ scrolls back)`));
			}
			for (const block of selected) {
				for (const line of block) {
					if (remaining() <= 0) break;
					add(line);
				}
			}
			if (this.detailScroll > 0 && remaining() > 0) {
				add(theme.fg("dim", "  ↓ newer entries below"));
			}
		}
		if (detail.status === "running" && remaining() > 0) {
			add(theme.fg("accent", "  … working"));
		}
		if (this.notice && remaining() > 0) {
			if (remaining() > 1) add("");
			add(theme.fg("muted", truncateText(this.notice, contentWidth)));
		}
		this.bodyContainer.addChild(new Text(lines.join("\n"), 1, 0));
	}

	render(width: number): readonly string[] {
		const nextWidth = Math.max(24, width);
		if (nextWidth !== this.width) {
			this.width = nextWidth;
			this.rerender();
		}
		return super.render(width);
	}
}
