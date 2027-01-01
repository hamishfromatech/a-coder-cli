/**
 * `pr_review` — review a pull request and leave the verdict on it.
 *
 * One tool where Void's PR bots have four tools (pr_diff, save_learning, delete_learning, finish_review): the
 * reviewer is one agent in one session here, not a cast of hosted bots, so the actions hang off one name. What it
 * posts goes out through the user's own `gh` — a comment on the pull request and a check on its newest commit.
 */

import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { Text } from "@earendil-works/pi-tui";
import { type Static, Type } from "typebox";
import type { ExtensionContext, ToolDefinition } from "../extensions/types.ts";
import {
	deleteLearning,
	filterDiffByPaths,
	type GhRunner,
	instructionsOf,
	listLearnings,
	markReviewed,
	pendingReviews,
	postReview,
	pullRequestDiff,
	readConfig,
	repoOf,
	resolvePullRequest,
	resolveRepo,
	runGh,
	runGit,
	saveLearning,
	type Verdict,
	worktreeAtPullRequest,
	writeConfig,
} from "../pr-review/index.ts";
import { wrapToolDefinition } from "./tool-definition-wrapper.ts";

/** How much of a pull request's changes one look gives: past it, ask for fewer files. */
const DIFF_SHOWN = 60_000;

export interface PrReviewOptions {
	/** Runs `gh` in `cwd`; tests inject a fake. */
	run?: GhRunner;
}

const prReviewSchema = Type.Object(
	{
		action: Type.Union(
			[
				Type.Literal("diff"),
				Type.Literal("post"),
				Type.Literal("list_learnings"),
				Type.Literal("save_learning"),
				Type.Literal("delete_learning"),
				Type.Literal("worktree"),
				Type.Literal("config"),
				Type.Literal("set_config"),
				Type.Literal("pending"),
			],
			{
				description:
					"What to do: see which pull requests still need a review, see the changes, check the code out at the pull request, leave the verdict, manage what this project's reviews learned, or read and set this project's review config.",
			},
		),
		pullRequest: Type.Optional(
			Type.String({
				description:
					"The pull request: its number, a URL, or a branch. Defaults to this checkout's pull request for the current branch.",
			}),
		),
		repo: Type.Optional(
			Type.String({ description: "Repository as owner/name or a GitHub URL. Defaults to this checkout's remote." }),
		),
		paths: Type.Optional(
			Type.Array(Type.String(), {
				description:
					"For `diff`: the files or folders to show. Leave it out for everything the pull request changes.",
			}),
		),
		verdict: Type.Optional(
			Type.Union([Type.Literal("pass"), Type.Literal("fail")], { description: "For `post`: does it pass or fail." }),
		),
		summary: Type.Optional(
			Type.String({ description: "For `post`: what you found, in one line — the first thing in the comment." }),
		),
		comment: Type.Optional(
			Type.String({
				description: "For `post`: the rest, in Markdown — what is wrong, where, and what to do about it.",
			}),
		),
		checkName: Type.Optional(
			Type.String({ description: 'For `post`: the check\'s name (default "A-Coder review").' }),
		),
		learning: Type.Optional(
			Type.String({ description: "For `save_learning`: what you learned, in a sentence or two." }),
		),
		replaces: Type.Optional(
			Type.String({ description: "For `save_learning`: the id of an earlier learning this corrects." }),
		),
		learningId: Type.Optional(Type.String({ description: "For `delete_learning`: the learning's id." })),
		remove: Type.Optional(
			Type.Boolean({ description: "For `worktree`: tear the pull request's worktree down instead of making it." }),
		),
		includeDrafts: Type.Optional(
			Type.Boolean({ description: "For `pending`: include draft pull requests, which are skipped by default." }),
		),
		name: Type.Optional(Type.String({ description: "For `set_config`: who reviews this project's pull requests." })),
		instructions: Type.Optional(
			Type.String({ description: "For `set_config`: what a review of this project checks, in a few lines." }),
		),
	},
	{ additionalProperties: false },
);

export type PrReviewInput = Static<typeof prReviewSchema>;

export function createPrReviewToolDefinition(
	options: PrReviewOptions = {},
): ToolDefinition<typeof prReviewSchema, unknown> {
	const run = options.run ?? runGh;

	/** A tool result: the text the model reads, and whatever else the caller may want (the pull request, a learning). */
	const result = (text: string, details?: object): AgentToolResult<unknown> => ({
		content: [{ type: "text", text }],
		details: details ?? undefined,
	});

	return {
		name: "pr_review",
		label: "Pull request review",
		description:
			"Review a pull request and leave the verdict on it. `diff` shows what it changes (optionally only some files); `post` leaves one comment on the pull request and one check on its newest commit, with a pass/fail verdict, a one-line summary and the detail; `list_learnings`, `save_learning` and `delete_learning` manage what this project's reviews learned before. Use it when asked to review a pull request, or to check one before merging. It posts through the user's own gh.",
		promptSnippet: "Review a pull request and leave the verdict on it",
		promptGuidelines: [
			"Use `pr_review` action='diff' to see a pull request's changes before judging it; ask for specific paths when the whole diff is too much to read at once.",
			"Finish with `pr_review` action='post': a one-line `summary`, the detail in `comment`, and an honest `verdict`. Do not post a pass you did not reach.",
			"Keep a `save_learning` for a convention this project follows or a false alarm to avoid, so later reviews of it do not repeat the mistake.",
		],
		parameters: prReviewSchema,
		async execute(_toolCallId, params: PrReviewInput, _signal?, _onUpdate?, rawContext?: ExtensionContext) {
			const cwd = rawContext?.cwd ?? process.cwd();
			const gh = options.run ?? run;

			if (params.action === "pending") {
				const repo = params.repo === undefined ? undefined : repoOf(params.repo);
				if (params.repo !== undefined && repo === undefined)
					throw new Error(`"${params.repo}" is not a repository (owner/name or a GitHub URL)`);
				const repository = repo ?? (await resolveRepo(cwd, gh));
				const pending = await pendingReviews(cwd, gh, repository, {
					...(params.includeDrafts === undefined ? {} : { includeDrafts: params.includeDrafts }),
				});
				if (pending.length === 0)
					return result(
						`Nothing to review in ${repository}: every open pull request has a verdict on its newest commit.`,
					);
				const config = await readConfig(cwd);
				const held = instructionsOf(config);
				return result(
					[
						`${pending.length} pull request${pending.length === 1 ? "" : "s"} in ${repository} need${pending.length === 1 ? "s" : ""} a review:`,
						...pending.map(
							(pullRequest) =>
								`- #${pullRequest.number} ${pullRequest.title} (${pullRequest.author}) — ${
									pullRequest.reason === "never"
										? "never reviewed"
										: `new commits since ${pullRequest.lastReviewedSha?.slice(0, 9)}`
								}`,
						),
						held === undefined ? "" : `\nThis project's review instructions:\n${held}`,
					]
						.filter((line) => line !== "")
						.join("\n"),
					{ pending },
				);
			}

			if (params.action === "config") {
				const config = await readConfig(cwd);
				const lines = [
					config.name === undefined ? "No reviewer name set for this project." : `Reviewer: ${config.name}`,
					config.instructions === undefined
						? "No review instructions set."
						: `Instructions:\n${config.instructions}`,
					`Check name: ${config.checkName ?? "A-Coder review"}`,
				];
				return result(lines.join("\n"));
			}
			if (params.action === "set_config") {
				const config = await writeConfig(cwd, {
					...(params.name === undefined ? {} : { name: params.name.trim() }),
					...(params.instructions === undefined ? {} : { instructions: params.instructions }),
					...(params.checkName === undefined ? {} : { checkName: params.checkName.trim() }),
				});
				return result(
					[
						config.name === undefined ? null : `Reviewer: ${config.name}`,
						config.instructions === undefined ? null : `Instructions: ${config.instructions.split("\n")[0]}`,
						`Check name: ${config.checkName ?? "A-Coder review"}`,
					]
						.filter((line): line is string => line !== null)
						.join("\n"),
					config,
				);
			}

			const target = await resolvePullRequest(cwd, gh, params.pullRequest, params.repo);
			const config = await readConfig(cwd);
			const held = instructionsOf(config);
			const heldLine = held === undefined ? "" : `\n\nThis project's review instructions:\n${held}`;

			if (params.action === "worktree") {
				const made = await worktreeAtPullRequest(cwd, runGit, target, {
					...(params.remove === undefined ? {} : { remove: params.remove }),
				});
				if ("removed" in made)
					return result(`Removed the worktree for pull request #${target.pullRequest.number}.`);
				return result(
					`Pull request #${target.pullRequest.number} is checked out at ${made.path} (${made.headSha.slice(0, 9)}). Read and search it there to review the code as it will merge.${heldLine}`,
					{ pullRequest: target.pullRequest, worktree: made.path },
				);
			}

			if (params.action === "list_learnings") {
				const learnings = await listLearnings(cwd);
				if (learnings.length === 0) return result("No learnings for this project yet.");
				return result(learnings.map((learning) => `- ${learning.id}: ${learning.text}`).join("\n"));
			}
			if (params.action === "save_learning") {
				const learning = await saveLearning(cwd, params.learning ?? "", params.replaces);
				return result(`Saved as ${learning.id}.`, { learning });
			}
			if (params.action === "delete_learning") {
				const id = params.learningId?.trim();
				if (!id) throw new Error("`delete_learning` needs the `learningId`.");
				const deleted = await deleteLearning(cwd, id);
				return result(deleted ? `Deleted ${id}.` : `No learning with id ${id}.`);
			}

			if (params.action === "diff") {
				const diff = filterDiffByPaths(
					await pullRequestDiff(cwd, gh, target.repo, target.pullRequest.number),
					params.paths ?? [],
				);
				if (diff.trim() === "") {
					return result(
						params.paths === undefined || params.paths.length === 0
							? `Pull request #${target.pullRequest.number} changes no file.`
							: `Pull request #${target.pullRequest.number} does not change those.`,
						{ pullRequest: target.pullRequest },
					);
				}
				const text =
					diff.length > DIFF_SHOWN
						? `${diff.slice(0, DIFF_SHOWN)}\n… (cut short: ask for fewer files at a time)`
						: diff;
				return result(`${text}${heldLine}`, { pullRequest: target.pullRequest });
			}

			const verdict: Verdict | undefined = params.verdict;
			if (verdict !== "pass" && verdict !== "fail") throw new Error("`post` needs a `verdict` of pass or fail.");
			const summary = params.summary?.trim();
			if (!summary) throw new Error("`post` needs a one-line `summary` of what you found.");
			const posted = await postReview(cwd, gh, target, {
				verdict,
				summary,
				...(params.comment === undefined ? {} : { comment: params.comment }),
				checkName: params.checkName ?? config.checkName,
			});
			await markReviewed(cwd, target.repo, target.pullRequest.number, target.pullRequest.headSha);
			return result(
				`Posted ${verdict === "pass" ? "a pass" : "a fail"} on pull request #${target.pullRequest.number} (${target.repo}).\nComment: ${posted.commentUrl}\nCheck: ${posted.checkUrl}`,
				{ pullRequest: target.pullRequest },
			);
		},
		renderCall(args, theme) {
			const text = new Text("", 0, 0);
			const target = args?.pullRequest ?? "this branch";
			text.setText(
				`${theme.fg("toolTitle", theme.bold("pr_review"))} ${theme.fg("accent", args?.action ?? "diff")} ${theme.fg("muted", `#${target}`)}`,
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

export function createPrReviewTool(options?: PrReviewOptions): AgentTool<typeof prReviewSchema> {
	return wrapToolDefinition(createPrReviewToolDefinition(options));
}
