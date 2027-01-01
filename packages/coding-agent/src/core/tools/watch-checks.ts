/**
 * `watch_checks` — wait for a pull request's CI checks to finish, and say how they stand.
 *
 * Adapted in shape from Void's `watch_checks` (MIT, Glass Devtools, Inc.): an agent that pushed
 * work or opened a pull request should be able to sit and wait for its CI rather than guessing,
 * and come back with the failures and their links. GitHub is asked through `gh`, which resolves
 * the repository from the checkout's remote and the pull request from the branch, so the common
 * call is `watch_checks` with nothing in it.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Text } from "@earendil-works/pi-tui";
import { type Static, Type } from "typebox";
import type { ExtensionContext, ToolDefinition } from "../extensions/types.ts";
import { wrapToolDefinition } from "./tool-definition-wrapper.ts";

const execFileAsync = promisify(execFile);

/** `gh pr checks --json name,bucket,link`: `bucket` is the state categorised (pass/fail/pending/skipping/cancel). */
type Bucket = "pass" | "fail" | "pending" | "skipping" | "cancel";

export interface CheckRun {
	readonly name: string;
	readonly bucket: Bucket;
	readonly link?: string;
}

export interface WatchChecksDetails {
	readonly checks?: readonly CheckRun[];
	readonly pullRequest?: number;
	readonly timedOut?: boolean;
}

export interface WatchChecksOptions {
	/** Runs `gh` in `cwd`; tests inject a fake. */
	run?: (
		args: readonly string[],
		cwd: string,
	) => Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }>;
	/** Waits between looks; tests inject a fake. */
	sleep?: (ms: number) => Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 600_000;
const MAX_TIMEOUT_MS = 1_800_000;
const DEFAULT_INTERVAL_MS = 15_000;
const MIN_INTERVAL_MS = 5_000;
/** Checks a summary lists by name; the rest are counted. */
const LISTED = 12;

async function runGh(
	args: readonly string[],
	cwd: string,
): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> {
	try {
		const { stdout } = await execFileAsync("gh", args as string[], {
			cwd,
			maxBuffer: 16 * 1024 * 1024,
			windowsHide: true,
		});
		return { code: 0, stdout, stderr: "" };
	} catch (error: unknown) {
		const e = error as NodeJS.ErrnoException & {
			readonly code?: number | string;
			readonly stdout?: string;
			readonly stderr?: string;
		};
		const code = typeof e?.code === "number" ? e.code : 127;
		return {
			code,
			stdout: e?.stdout ?? "",
			stderr: e?.stderr?.trim() || (error instanceof Error ? error.message : String(error)),
		};
	}
}

/** gh colours its JSON when it thinks a terminal is attached (or the environment forces colour); it has to parse either way. */
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;

const plain = (text: string): string => text.replace(ANSI, "");

const isBucket = (value: unknown): value is Bucket =>
	value === "pass" || value === "fail" || value === "pending" || value === "skipping" || value === "cancel";

/** The checks as JSON, or the reason GitHub could not be asked. `gh` exits 8 while checks are pending. */
function parseChecks(result: { readonly code: number; readonly stdout: string; readonly stderr: string }): CheckRun[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(plain(result.stdout));
	} catch {
		throw new Error(
			`Could not read the pull request's checks from gh: ${result.stderr || result.stdout.trim() || `gh exited ${result.code}`}`,
		);
	}
	if (!Array.isArray(parsed))
		throw new Error(`gh returned no check list (${result.stderr.trim() || `exit ${result.code}`}).`);
	return parsed.flatMap((entry): CheckRun[] => {
		if (typeof entry !== "object" || entry === null) return [];
		const { name, bucket, link } = entry as {
			readonly name?: unknown;
			readonly bucket?: unknown;
			readonly link?: unknown;
		};
		if (typeof name !== "string" || !isBucket(bucket)) return [];
		return [{ name, bucket, ...(typeof link === "string" ? { link } : {}) }];
	});
}

function countBy(checks: readonly CheckRun[], bucket: Bucket): number {
	return checks.filter((check) => check.bucket === bucket).length;
}

function counted(checks: readonly CheckRun[]): string {
	const words: readonly [Bucket, string][] = [
		["pass", "passed"],
		["fail", "failed"],
		["skipping", "skipped"],
		["cancel", "cancelled"],
		["pending", "still going"],
	];
	const parts = words.flatMap(([bucket, word]) => {
		const n = countBy(checks, bucket);
		return n > 0 ? [`${n} ${word}`] : [];
	});
	return parts.join(", ") || "no checks have reported yet";
}

function listed(checks: readonly CheckRun[], bucket: Bucket): string[] {
	const matching = checks.filter((check) => check.bucket === bucket);
	const shown = matching.slice(0, LISTED).map((check) => `- ${check.name}${check.link ? ` — ${check.link}` : ""}`);
	if (matching.length > LISTED) shown.push(`- and ${matching.length - LISTED} more`);
	return shown;
}

function duration(ms: number): string {
	const seconds = Math.round(ms / 1000);
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	return minutes < 60
		? `${minutes}m${seconds % 60 > 0 ? ` ${seconds % 60}s` : ""}`
		: `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

const watchChecksSchema = Type.Object(
	{
		pullRequest: Type.Optional(
			Type.String({
				description:
					"The pull request to wait for: its number, a URL, or a branch name. Defaults to this checkout's pull request for the current branch.",
			}),
		),
		repo: Type.Optional(
			Type.String({
				description:
					"Repository as owner/name or a GitHub URL. Defaults to the one this checkout's remote points at.",
			}),
		),
		timeoutMs: Type.Optional(
			Type.Number({
				minimum: MIN_INTERVAL_MS,
				maximum: MAX_TIMEOUT_MS,
				description: `How long to keep looking before reporting anyway (default ${DEFAULT_TIMEOUT_MS / 60_000} minutes, max ${MAX_TIMEOUT_MS / 60_000} minutes).`,
			}),
		),
		intervalMs: Type.Optional(
			Type.Number({
				minimum: MIN_INTERVAL_MS,
				maximum: 300_000,
				description: `How often to ask GitHub (default ${DEFAULT_INTERVAL_MS / 1000} seconds, minimum ${MIN_INTERVAL_MS / 1000} seconds).`,
			}),
		),
	},
	{ additionalProperties: false },
);

export type WatchChecksInput = Static<typeof watchChecksSchema>;

export function createWatchChecksToolDefinition(
	options: WatchChecksOptions = {},
): ToolDefinition<typeof watchChecksSchema, WatchChecksDetails | undefined> {
	const run = options.run ?? runGh;
	const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

	return {
		name: "watch_checks",
		label: "Watch checks",
		description:
			"Wait for a pull request's CI checks to finish and report how they stand: how many passed, failed, were skipped or are still going, the failures with their links, and whether the wait ran out of time. Use it after pushing work or opening a pull request when the next step depends on CI, instead of guessing or polling `gh` by hand. With no arguments it waits for this checkout's pull request for the current branch.",
		promptSnippet: "Wait for a pull request's CI checks to finish",
		promptGuidelines: [
			"Use `watch_checks` to wait for CI on a pull request you pushed or opened, rather than running `gh pr checks` repeatedly by hand.",
			"It returns as soon as every check has finished; if it runs out of its timeout it says so and lists what is still going, so raise `timeoutMs` before waiting again rather than looping.",
			"Report the failures with their links, and do not treat a skipped check as a pass.",
		],
		parameters: watchChecksSchema,
		async execute(_toolCallId, params: WatchChecksInput, signal?, _onUpdate?, rawContext?: ExtensionContext) {
			const cwd = rawContext?.cwd ?? process.cwd();
			const repoArgs = params.repo?.trim() ? ["--repo", params.repo.trim()] : [];
			const target = params.pullRequest?.trim();

			// What to wait for: what was named (a number, a branch, a URL), or this checkout's own pull request.
			let pullRequest: number | undefined;
			if (target === undefined) {
				const view = await run(["pr", "view", "--json", "number", ...repoArgs], cwd);
				if (view.code !== 0) {
					throw new Error(
						`No pull request to wait for here: ${view.stderr || `gh exited ${view.code}`}. Push the branch, open a pull request, or name one with \`pullRequest\`.`,
					);
				}
				try {
					const viewed = JSON.parse(plain(view.stdout)) as { readonly number?: unknown };
					pullRequest = typeof viewed.number === "number" ? viewed.number : undefined;
				} catch {
					pullRequest = undefined;
				}
				if (typeof pullRequest !== "number") {
					throw new Error(`gh returned no pull request number for this branch: ${view.stdout.trim()}`);
				}
			}

			const checksArgs = ["pr", "checks", target ?? String(pullRequest), "--json", "name,bucket,link", ...repoArgs];
			const timeoutMs = Math.min(params.timeoutMs ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS);
			const intervalMs = Math.max(params.intervalMs ?? DEFAULT_INTERVAL_MS, MIN_INTERVAL_MS);
			const startedAt = Date.now();

			let checks: CheckRun[] = [];
			let timedOut = false;
			for (;;) {
				if (signal?.aborted) break;
				const result = await run(checksArgs, cwd);
				const looked = parseChecks(result);
				// A pull request pushed moments ago may not have its checks registered yet: give it one more look.
				if (looked.length === 0 && Date.now() - startedAt < intervalMs) {
					await sleep(intervalMs);
					continue;
				}
				checks = looked;
				const going = checks.some((check) => check.bucket === "pending");
				const remaining = timeoutMs - (Date.now() - startedAt);
				if (!going || remaining <= 0) {
					timedOut = going;
					break;
				}
				await sleep(Math.min(intervalMs, remaining));
			}

			const waited = Date.now() - startedAt;
			const what = target ?? (pullRequest === undefined ? "this branch" : `#${pullRequest}`);
			const lines = [
				`Checks for ${what}${params.repo?.trim() ? ` in ${params.repo.trim()}` : ""}: ${counted(checks)}.`,
			];
			const failed = listed(checks, "fail");
			if (failed.length > 0) lines.push("Failed:", ...failed);
			const cancelled = listed(checks, "cancel");
			if (cancelled.length > 0) lines.push("Cancelled:", ...cancelled);
			const going = listed(checks, "pending");
			if (going.length > 0)
				lines.push(timedOut ? `Still going after ${duration(waited)}:` : "Still going:", ...going);
			if (timedOut)
				lines.push(
					`Ran out of its ${duration(timeoutMs)} wait; call again with a longer \`timeoutMs\` to keep waiting.`,
				);

			return {
				content: [{ type: "text" as const, text: lines.join("\n") }],
				details: {
					checks,
					...(pullRequest === undefined ? {} : { pullRequest }),
					...(timedOut ? { timedOut: true } : {}),
				},
			};
		},
		renderCall(args, theme) {
			const text = new Text("", 0, 0);
			const target = args?.pullRequest ?? "this branch";
			text.setText(
				`${theme.fg("toolTitle", theme.bold("watch_checks"))} ${theme.fg("accent", String(target))}${args?.repo ? theme.fg("muted", ` ${args.repo}`) : ""}`,
			);
			return text;
		},
		renderResult(result, _options, theme) {
			const text = new Text("", 0, 0);
			const output = result.content
				.filter((content): content is { type: "text"; text: string } => content.type === "text")
				.map((content) => content.text)
				.join("\n");
			text.setText(theme.fg("toolOutput", output));
			return text;
		},
	};
}

export function createWatchChecksTool(options?: WatchChecksOptions): AgentTool<typeof watchChecksSchema> {
	return wrapToolDefinition(createWatchChecksToolDefinition(options));
}
