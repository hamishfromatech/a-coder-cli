/**
 * Welcome banner — the startup hero shown once at the top of the session.
 *
 * Mirrors easy-agent's WelcomeBanner layout, adapted to pi-mono's pi-tui:
 * - The A-Coder A, sampled to half blocks and revealed left-to-right on startup
 * - Subtitle line (tagline + version)
 * - Info block: model, permission mode, cwd
 * - Getting-started tips
 * - Wrapped in a rounded border
 */

import os from "node:os";
import path from "node:path";
import { type Component, isReducedMotion, type TUI } from "@earendil-works/pi-tui";
import type { PermissionMode } from "../../../core/settings-manager.ts";
import { theme } from "../theme/theme.ts";
import { A_LOGO_MASK } from "./ascii-logo.ts";

export interface WelcomeBannerOptions {
	version: string;
	modelId: string | undefined;
	permissionMode: PermissionMode;
	cwd: string;
	ui?: TUI;
}

/** Collapse the home prefix to `~` so the cwd line stays short. */
function prettyCwd(cwd: string): string {
	const home = os.homedir();
	if (cwd === home) return "~";
	if (cwd.startsWith(home + path.sep)) return `~${cwd.slice(home.length)}`;
	return cwd;
}

/** Permission mode display: symbol + label + theme color. */
function modeStyle(mode: PermissionMode): { label: string; color: string; symbol: string } {
	switch (mode) {
		case "ask":
			return { label: "ask", color: theme.getFgAnsi("muted"), symbol: "" };
		case "auto":
			return { label: "auto", color: theme.getFgAnsi("warning"), symbol: "\u23F5\u23F5" }; // ⏵⏵
		case "read-only":
			return { label: "read-only", color: theme.getFgAnsi("success"), symbol: "\u23F8" }; // ⏸
		case "allow":
			return { label: "allow", color: theme.getFgAnsi("warning"), symbol: "\u23F5\u23F5" }; // ⏵⏵
	}
}

export class WelcomeBannerComponent implements Component {
	private version: string;
	private modelId: string | undefined;
	private permissionMode: PermissionMode;
	private cwd: string;
	private ui: TUI | undefined;
	private revealProgress: number;
	private revealTimer: NodeJS.Timeout | undefined;

	constructor(opts: WelcomeBannerOptions) {
		this.version = opts.version;
		this.modelId = opts.modelId;
		this.permissionMode = opts.permissionMode;
		this.cwd = opts.cwd;
		this.ui = opts.ui;
		this.revealProgress = isReducedMotion() || !opts.ui ? 1 : 0;
		if (this.revealProgress < 1 && opts.ui) {
			this.revealTimer = setInterval(() => {
				this.revealProgress = Math.min(1, this.revealProgress + 0.032);
				opts.ui?.requestRender();
				if (this.revealProgress >= 1) this.stopReveal();
			}, 38);
		}
	}

	private stopReveal(): void {
		if (this.revealTimer) {
			clearInterval(this.revealTimer);
			this.revealTimer = undefined;
		}
	}

	dispose(): void {
		this.stopReveal();
	}

	invalidate(): void {
		// Stateless — nothing to invalidate.
	}

	/** Update the model shown in the startup info block after a model switch. */
	setModelId(modelId: string | undefined): void {
		this.modelId = modelId;
	}

	/** Reveal the A from a ragged left-to-right edge at startup. */
	private renderMark(innerWidth: number): string[] {
		const mask = A_LOGO_MASK;
		const cols = mask[0]?.length ?? 0;
		if (cols === 0) return [];
		const rows = Math.floor(mask.length / 2);
		const pad = " ".repeat(Math.max(0, Math.floor((innerWidth - cols) / 2)));
		const accent = theme.getFgAnsi("accent");
		const lines: string[] = [];
		const revealAt = (x: number, y: number): number => {
			const noise = (((x * 374761393 + y * 668265263) >>> 0) % 1000) / 1000;
			return (x / cols) * 0.68 + noise * 0.32;
		};
		for (let row = 0; row < rows; row++) {
			let line = "";
			for (let col = 0; col < cols; col++) {
				const top = mask[row * 2]?.[col] === "#" && revealAt(col, row * 2) <= this.revealProgress;
				const bottom = mask[row * 2 + 1]?.[col] === "#" && revealAt(col, row * 2 + 1) <= this.revealProgress;
				line += top && bottom ? "█" : top ? "▀" : bottom ? "▄" : " ";
			}
			lines.push(`${pad}${accent}${line}\x1b[39m`);
		}
		return lines;
	}

	render(width: number): string[] {
		const innerWidth = Math.max(1, width - 4); // border (2) + padding (2)
		const lines: string[] = [];

		// === The A ===
		// The desktop mark, sampled to half blocks and revealed left-to-right on
		// startup. The mask is two pixel rows per terminal row.
		const mark = this.renderMark(innerWidth);
		lines.push(...mark);
		lines.push("");

		// === Subtitle ===
		lines.push(`${theme.fg("muted", "Terminal-native coding agent  ")}${theme.fg("accent", `v${this.version}`)}`);

		// === Info block ===
		lines.push("");
		const mode = modeStyle(this.permissionMode);
		const modeChip = mode.symbol ? `${mode.symbol} ${mode.label}` : mode.label;
		const modelDisplay = this.modelId ?? "no model";
		lines.push(
			`${theme.fg("muted", "model  ")}${theme.fg("accent", modelDisplay)}` +
				`${theme.fg("muted", "   mode  ")}${mode.color}${theme.bold(`[ ${modeChip} ]`)}\x1b[39m`,
		);
		lines.push(`${theme.fg("muted", "cwd    ")}${prettyCwd(this.cwd)}`);

		// === Tips ===
		lines.push("");
		const tips = [
			"Type a message to start, or /help to list commands.",
			"/clear resets the conversation · /mode switches permissions.",
			"Ctrl+C interrupts a turn · Ctrl+D exits.",
		];
		for (const tip of tips) {
			lines.push(` ${theme.fg("accent", "•")} ${theme.fg("muted", tip)}`);
		}

		// === Wrap in a rounded border ===
		return wrapInBorder(lines, innerWidth, width);
	}
}

/** Wrap content lines in a rounded border box, padded and width-filled. */
function wrapInBorder(contentLines: string[], innerWidth: number, fullWidth: number): string[] {
	const borderColor = theme.getFgAnsi("borderAccent");
	const reset = "\x1b[39m";

	// Top border: ╭──...──╮
	const topBorder = `${borderColor}╭${"─".repeat(Math.max(1, fullWidth - 2))}╮${reset}`;
	// Bottom border: ╰──...──╯
	const bottomBorder = `${borderColor}╰${"─".repeat(Math.max(1, fullWidth - 2))}╯${reset}`;
	// Empty side: │  ...  │
	const emptySide = `${borderColor}│${" ".repeat(Math.max(1, fullWidth - 2))}│${reset}`;

	const result: string[] = [topBorder, emptySide];

	for (const line of contentLines) {
		// Strip ANSI for width measurement, pad to innerWidth, then re-add side borders.
		const stripped = stripAnsi(line);
		const padNeeded = Math.max(0, innerWidth - stripped.length);
		const padded = `${line}${" ".repeat(padNeeded)}`;
		// Truncate if too long (shouldn't happen, but safety)
		const truncated = stripped.length > innerWidth ? padded.slice(0, innerWidth) : padded;
		result.push(`${borderColor}│${reset} ${truncated} ${borderColor}│${reset}`);
	}

	result.push(emptySide, bottomBorder);
	return result;
}

const ANSI_RE = /\u001b\[[0-9;]*[A-Za-z]/g;

function stripAnsi(s: string): string {
	return s.replace(ANSI_RE, "");
}
