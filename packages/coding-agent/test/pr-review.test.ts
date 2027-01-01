import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import {
	deleteLearning,
	filterDiffByPaths,
	type GhRunner,
	listLearnings,
	pullRequestOfUrl,
	repoOf,
	saveLearning,
} from "../src/core/pr-review/index.ts";
import { createPrReviewToolDefinition } from "../src/core/tools/pr-review.ts";

const DIFF = [
	"diff --git a/src/a.ts b/src/a.ts",
	"index 111..222 100644",
	"--- a/src/a.ts",
	"+++ b/src/a.ts",
	"@@ -1 +1 @@",
	"-old",
	"+new",
	"diff --git a/docs/b.md b/docs/b.md",
	"index 333..444 100644",
	"--- a/docs/b.md",
	"+++ b/docs/b.md",
	"@@ -1 +1 @@",
	"-one",
	"+two",
].join("\n");

/** A fake `gh`: records every call, answers the ones a review needs. */
function fakeGh(
	answers: { repo?: string; pr?: Record<string, unknown>; diff?: string; open?: Record<string, unknown>[] } = {},
): {
	run: GhRunner;
	calls: string[][];
	files: Map<string, string>;
} {
	const calls: string[][] = [];
	const files = new Map<string, string>();
	const pr = answers.pr ?? {
		number: 42,
		title: "Add a thing",
		url: "https://github.com/o/r/pull/42",
		headRefOid: "abc123def456",
		headRefName: "feat/thing",
		baseRefName: "main",
		author: { login: "author" },
	};
	const run: GhRunner = async (args, cwd) => {
		calls.push([...args]);
		const joined = args.join(" ");
		// The comment and the check body are passed as files: read them so a test can assert on them.
		if (joined.includes("--body-file") || joined.includes("--input")) {
			const path = args[args.length - 1];
			files.set(path, await readFile(path, "utf8").catch(() => ""));
		}
		if (args[0] === "repo")
			return { code: 0, stdout: JSON.stringify({ nameWithOwner: answers.repo ?? "o/r" }), stderr: "" };
		if (args[0] === "pr" && args[1] === "view") return { code: 0, stdout: JSON.stringify(pr), stderr: "" };
		if (args[0] === "pr" && args[1] === "list") {
			return {
				code: 0,
				stdout: JSON.stringify(
					answers.open ?? [
						{
							number: 42,
							title: "Add a thing",
							url: "https://github.com/o/r/pull/42",
							headRefOid: "abc123def456",
							author: { login: "author" },
							isDraft: false,
						},
						{
							number: 43,
							title: "WIP",
							url: "https://github.com/o/r/pull/43",
							headRefOid: "999",
							author: { login: "author" },
							isDraft: true,
						},
					],
				),
				stderr: "",
			};
		}
		if (args[0] === "pr" && args[1] === "diff") return { code: 0, stdout: answers.diff ?? DIFF, stderr: "" };
		if (args[0] === "pr" && args[1] === "comment") return { code: 0, stdout: "", stderr: "" };
		if (args[0] === "api")
			return { code: 0, stdout: JSON.stringify({ html_url: "https://github.com/o/r/checks/1" }), stderr: "" };
		return { code: 1, stdout: "", stderr: `unexpected gh call: ${joined} (cwd ${cwd})` };
	};
	return { run, calls, files };
}

const execFileAsync = promisify(execFile);

const text = (result: { content: readonly { type: string; text?: string }[] }): string =>
	result.content.map((part) => part.text ?? "").join("\n");

describe("pull request review", () => {
	it("reads the repository and the branch's pull request, and shows the changes", async () => {
		const { run, calls } = fakeGh();
		const definition = createPrReviewToolDefinition({ run });
		const result = await definition.execute("call-1", { action: "diff" }, undefined, undefined, {
			cwd: "/repo",
		} as never);

		expect(calls[0]?.slice(0, 2)).toEqual(["repo", "view"]);
		expect(calls.some((call) => call[0] === "pr" && call[1] === "view")).toBe(true);
		expect(text(result)).toContain("diff --git a/src/a.ts");
		expect(text(result)).toContain("diff --git a/docs/b.md");
	});

	it("shows only the files asked for", async () => {
		expect(filterDiffByPaths(DIFF, ["src"])).toContain("src/a.ts");
		expect(filterDiffByPaths(DIFF, ["src"])).not.toContain("docs/b.md");
		expect(filterDiffByPaths(DIFF, ["docs/b.md"])).toContain("docs/b.md");
		expect(filterDiffByPaths(DIFF, ["nothing"])).toBe("");
		expect(filterDiffByPaths(DIFF, [])).toBe(DIFF);
	});

	it("posts the verdict as a comment and a check on the newest commit", async () => {
		const { run, calls, files } = fakeGh();
		const dir = await mkdtemp(join(tmpdir(), "pr-review-post-"));
		const definition = createPrReviewToolDefinition({ run });
		const result = await definition.execute(
			"call-2",
			{
				action: "post",
				verdict: "fail",
				summary: "The rename misses a call site",
				comment: "src/a.ts:1 still calls the old name.",
			},
			undefined,
			undefined,
			{ cwd: dir } as never,
		);

		expect(calls.some((call) => call[0] === "pr" && call[1] === "comment")).toBe(true);
		expect(text(result)).toContain("Posted a fail on pull request #42");
		const commentBody = [...files.values()].find((content) => content.startsWith("**Fails review**"));
		expect(commentBody).toContain("The rename misses a call site");
		expect(commentBody).toContain("src/a.ts:1 still calls the old name.");

		await rm(dir, { recursive: true, force: true });
		await rm(dir, { recursive: true, force: true });
		const api = calls.find((call) => call[0] === "api");
		expect(api?.[1]).toBe("repos/o/r/checks");
		const check = JSON.parse([...files.values()].find((content) => content.includes("head_sha")) ?? "{}") as {
			name?: string;
			head_sha?: string;
			conclusion?: string;
		};
		expect(check).toMatchObject({ name: "A-Coder review", head_sha: "abc123def456", conclusion: "failure" });
	});

	it("names the pull request and repository it was given", async () => {
		const { run, calls } = fakeGh();
		const definition = createPrReviewToolDefinition({ run });
		await definition.execute(
			"call-3",
			{ action: "diff", pullRequest: "https://github.com/other/repo/pull/7", repo: "other/repo" },
			undefined,
			undefined,
			{ cwd: "/repo" } as never,
		);
		const view = calls.find((call) => call[0] === "pr" && call[1] === "view");
		expect(view).toContain("7");
		expect(view).toContain("--repo");
		expect(view).toContain("other/repo");
	});

	it("keeps, lists and deletes what this project's reviews learned", async () => {
		const dir = await mkdtemp(join(tmpdir(), "pr-review-learn-"));
		try {
			const saved = await saveLearning(dir, "This repo lints with biome, not eslint.", "l-older");
			expect(saved.text).toBe("This repo lints with biome, not eslint.");
			expect((await listLearnings(dir)).map((learning) => learning.text)).toContain(
				"This repo lints with biome, not eslint.",
			);

			const { run } = fakeGh();
			const definition = createPrReviewToolDefinition({ run });
			const listed = await definition.execute("call-4", { action: "list_learnings" }, undefined, undefined, {
				cwd: dir,
			} as never);
			expect(text(listed)).toContain("biome");

			const gone = await definition.execute(
				"call-5",
				{ action: "delete_learning", learningId: saved.id },
				undefined,
				undefined,
				{
					cwd: dir,
				} as never,
			);
			expect(text(gone)).toContain("Deleted");
			expect(await listLearnings(dir)).toEqual([]);
			expect(await deleteLearning(dir, "nope")).toBe(false);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("resolves a repository and a pull request from what it is given", () => {
		expect(repoOf("o/r")).toBe("o/r");
		expect(repoOf("https://github.com/o/r")).toBe("o/r");
		expect(repoOf("not a repo")).toBeUndefined();
		expect(pullRequestOfUrl("https://github.com/o/r/pull/12")).toEqual({ repo: "o/r", number: 12 });
		expect(pullRequestOfUrl("#12")).toBeUndefined();
	});
});

describe("pull request review: worktree and config", () => {
	/** A base checkout and a "remote" holding the pull request's head ref, as GitHub keeps it. */
	async function repos(): Promise<{ readonly base: string; readonly remote: string; cleanup: () => Promise<void> }> {
		const root = await mkdtemp(join(tmpdir(), "pr-review-repos-"));
		const base = join(root, "base");
		const remote = join(root, "remote.git");
		const git = async (args: string[], cwd: string) => execFileAsync("git", args, { cwd });
		await mkdir(remote, { recursive: true });
		await git(["init", "-q", "--bare", "--initial-branch=main"], remote);
		for (const dir of [base]) {
			await mkdir(dir, { recursive: true });
			await git(["init", "-q", "--initial-branch=main"], dir);
			await git(["config", "user.email", "t@t"], dir);
			await git(["config", "user.name", "t"], dir);
		}
		await writeFile(join(base, "a.txt"), "one\n");
		await git(["add", "."], base);
		await git(["-c", "commit.gpgsign=false", "commit", "-q", "-m", "init"], base);
		await git(["remote", "add", "origin", remote], base);
		await git(["push", "-q", "origin", "main"], base);
		// The remote holds the pull request's head: a commit the base has not seen.
		const clone = join(root, "clone");
		await git(["clone", "-q", remote, clone], root);
		await git(["config", "user.email", "t@t"], clone);
		await git(["config", "user.name", "t"], clone);
		await writeFile(join(clone, "b.txt"), "two\n");
		await git(["add", "."], clone);
		await git(["-c", "commit.gpgsign=false", "commit", "-q", "-m", "the pull request"], clone);
		// The head ref lands in the remote, as GitHub keeps every pull request's head there.
		await git(["push", "-q", "origin", "HEAD:refs/pull/7/head"], clone);
		return { base, remote, cleanup: () => rm(root, { recursive: true, force: true }) };
	}

	it("checks the pull request out at its own commit, and tears it down", async () => {
		const { base, cleanup } = await repos();
		try {
			const { run } = fakeGh({
				pr: {
					number: 7,
					title: "t",
					url: "u",
					headRefOid: "x",
					headRefName: "f",
					baseRefName: "main",
					author: "a",
				},
			});
			const definition = createPrReviewToolDefinition({ run });
			const made = await definition.execute(
				"call-wt",
				{ action: "worktree", pullRequest: "7", repo: "o/r" },
				undefined,
				undefined,
				{ cwd: base } as never,
			);
			const path = (made.details as { worktree?: string }).worktree;
			expect(path).toContain(join(".a-coder-cli", "worktrees", "pr-7"));
			expect(text(made)).toContain("checked out at");
			// The code there is the pull request's: its own file, on a detached head at its commit.
			expect(existsSync(join(path as string, "b.txt"))).toBe(true);
			const head = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: path as string });
			expect(head.stdout.trim()).toMatch(/^[0-9a-f]{40}$/);

			const gone = await definition.execute(
				"call-wt2",
				{ action: "worktree", pullRequest: "7", repo: "o/r", remove: true },
				undefined,
				undefined,
				{
					cwd: base,
				} as never,
			);
			expect(text(gone)).toContain("Removed the worktree");
			expect(existsSync(path as string)).toBe(false);
		} finally {
			await cleanup();
		}
	});

	it("reads and sets what this project's reviews are held to, and the check takes its name from it", async () => {
		const dir = await mkdtemp(join(tmpdir(), "pr-review-config-"));
		try {
			const { run, calls, files } = fakeGh();
			const definition = createPrReviewToolDefinition({ run });
			expect(
				text(
					await definition.execute("call-c1", { action: "config" }, undefined, undefined, { cwd: dir } as never),
				),
			).toContain("No reviewer name set");

			await definition.execute(
				"call-c2",
				{
					action: "set_config",
					name: "Repo reviewer",
					instructions: "Check that tests cover the change.",
					checkName: "A-Coder review (repo)",
				},
				undefined,
				undefined,
				{ cwd: dir } as never,
			);
			const shown = text(
				await definition.execute("call-c3", { action: "config" }, undefined, undefined, { cwd: dir } as never),
			);
			expect(shown).toContain("Repo reviewer");
			expect(shown).toContain("Check that tests cover the change.");
			expect(shown).toContain("A-Coder review (repo)");

			// The instructions ride along with a diff, and the check is posted under the configured name.
			const diff = await definition.execute("call-c4", { action: "diff" }, undefined, undefined, {
				cwd: dir,
			} as never);
			expect(text(diff)).toContain("This project's review instructions:");
			await definition.execute(
				"call-c5",
				{ action: "post", verdict: "pass", summary: "Looks fine" },
				undefined,
				undefined,
				{ cwd: dir } as never,
			);
			const check = JSON.parse([...files.values()].find((content) => content.includes("head_sha")) ?? "{}") as {
				name?: string;
			};
			expect(check.name).toBe("A-Coder review (repo)");
			expect(calls.some((call) => call[0] === "pr" && call[1] === "comment")).toBe(true);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});

describe("pull request review: what still needs a review", () => {
	it("lists the open pull requests without a verdict on their newest commit, and stops once one has it", async () => {
		const dir = await mkdtemp(join(tmpdir(), "pr-review-pending-"));
		try {
			const { run } = fakeGh({
				// The same commit the listing shows, so a verdict on #42 covers what the listing reports.
				pr: {
					number: 42,
					title: "Add a thing",
					url: "https://github.com/o/r/pull/42",
					headRefOid: "aaa111",
					headRefName: "feat/thing",
					baseRefName: "main",
					author: { login: "author" },
				},
				open: [
					{
						number: 42,
						title: "Add a thing",
						url: "https://github.com/o/r/pull/42",
						headRefOid: "aaa111",
						author: { login: "author" },
						isDraft: false,
					},
					{
						number: 43,
						title: "WIP",
						url: "https://github.com/o/r/pull/43",
						headRefOid: "bbb222",
						author: { login: "author" },
						isDraft: true,
					},
				],
			});
			const definition = createPrReviewToolDefinition({ run });
			const first = text(
				await definition.execute("call-p1", { action: "pending" }, undefined, undefined, { cwd: dir } as never),
			);
			// Drafts are skipped unless asked for.
			expect(first).toContain("1 pull request in o/r needs a review:");
			expect(first).toContain("#42 Add a thing (author) — never reviewed");
			expect(first).not.toContain("#43");

			const withDrafts = text(
				await definition.execute("call-p2", { action: "pending", includeDrafts: true }, undefined, undefined, {
					cwd: dir,
				} as never),
			);
			expect(withDrafts).toContain("#43 WIP");

			// A verdict on #42's newest commit takes it off the list; a newer commit puts it back.
			await definition.execute(
				"call-p3",
				{ action: "post", verdict: "pass", summary: "Looks fine" },
				undefined,
				undefined,
				{ cwd: dir } as never,
			);
			expect(
				text(
					await definition.execute("call-p4", { action: "pending" }, undefined, undefined, { cwd: dir } as never),
				),
			).toContain("Nothing to review in o/r");

			const moved = fakeGh({
				open: [
					{
						number: 42,
						title: "Add a thing",
						url: "https://github.com/o/r/pull/42",
						headRefOid: "ccc333",
						author: { login: "author" },
						isDraft: false,
					},
				],
			});
			const state = JSON.parse(await readFile(join(dir, ".a-coder-cli", "pr-review", "state.json"), "utf8")) as {
				reviewed: Record<string, { sha: string }>;
			};
			expect(state.reviewed["o/r#42"]?.sha).toBe("aaa111");
			expect(
				text(
					await createPrReviewToolDefinition({ run: moved.run }).execute(
						"call-p5",
						{ action: "pending" },
						undefined,
						undefined,
						{ cwd: dir } as never,
					),
				),
			).toContain("new commits since aaa111");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});
