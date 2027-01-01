import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
function fakeGh(answers: { repo?: string; pr?: Record<string, unknown>; diff?: string } = {}): {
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
		if (args[0] === "pr" && args[1] === "diff") return { code: 0, stdout: answers.diff ?? DIFF, stderr: "" };
		if (args[0] === "pr" && args[1] === "comment") return { code: 0, stdout: "", stderr: "" };
		if (args[0] === "api")
			return { code: 0, stdout: JSON.stringify({ html_url: "https://github.com/o/r/checks/1" }), stderr: "" };
		return { code: 1, stdout: "", stderr: `unexpected gh call: ${joined} (cwd ${cwd})` };
	};
	return { run, calls, files };
}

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
			{ cwd: "/repo" } as never,
		);

		expect(calls.some((call) => call[0] === "pr" && call[1] === "comment")).toBe(true);
		expect(text(result)).toContain("Posted a fail on pull request #42");
		const commentBody = [...files.values()].find((content) => content.startsWith("**Fails review**"));
		expect(commentBody).toContain("The rename misses a call site");
		expect(commentBody).toContain("src/a.ts:1 still calls the old name.");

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
