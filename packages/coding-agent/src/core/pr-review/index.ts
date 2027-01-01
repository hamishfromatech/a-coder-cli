/**
 * Reviewing a pull request from the checkout: what it changes, what we learned about it before, and the verdict we
 * leave on it.
 *
 * Shape adapted from Void's PR reviewers (MIT, Glass Devtools, Inc.): a reviewer sees one pull request's changes,
 * keeps what it learns about that project for its later reviews, and ends with one verdict. The difference is where
 * the verdict goes. Void's reviewers post through a hosted GitHub App; ours posts through the user's own `gh`, as a
 * comment on the pull request and a check on its newest commit — no service of ours in the middle.
 */

import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { ghJson } from "../../utils/gh-output.ts";

const execFileAsync = promisify(execFile);

/** Runs `gh` in `cwd`; tests inject a fake. */
export type GhRunner = (
	args: readonly string[],
	cwd: string,
) => Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }>;

export async function runGh(
	args: readonly string[],
	cwd: string,
): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> {
	try {
		const { stdout } = await execFileAsync("gh", args as string[], {
			cwd,
			maxBuffer: 32 * 1024 * 1024,
			windowsHide: true,
		});
		return { code: 0, stdout, stderr: "" };
	} catch (error: unknown) {
		const e = error as NodeJS.ErrnoException & { readonly stderr?: string; readonly stdout?: string };
		return {
			code: typeof e?.code === "number" ? e.code : 127,
			stdout: e?.stdout ?? "",
			stderr: e?.stderr?.trim() || (error instanceof Error ? error.message : String(error)),
		};
	}
}

export type PullRequest = {
	readonly number: number;
	readonly title: string;
	readonly url: string;
	/** The commit the check is posted on. */
	readonly headSha: string;
	readonly headRef: string;
	readonly baseRef: string;
	readonly author: string;
};

/** `owner/name`, from a URL, or as given. */
export function repoOf(spec: string): string | undefined {
	const trimmed = spec.trim();
	const fromUrl = /github\.(?:com|enterprise)[^/]*\/([^/\s]+)\/([^/\s]+)/i.exec(trimmed);
	if (fromUrl?.[1] && fromUrl[2]) return `${fromUrl[1]}/${fromUrl[2]}`;
	return /^[\w.-]+\/[\w.-]+$/.test(trimmed) ? trimmed : undefined;
}

/** The pull request a URL names, or undefined when it is not one. */
export function pullRequestOfUrl(spec: string): { readonly repo: string; readonly number: number } | undefined {
	const match = /github\.[^/]*\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)/i.exec(spec.trim());
	if (!match?.[1] || !match[2] || !match[3]) return undefined;
	return { repo: `${match[1]}/${match[2]}`, number: Number(match[3]) };
}

const PR_FIELDS = ["number", "title", "url", "headRefOid", "headRefName", "baseRefName", "author"] as const;

type PrJson = {
	readonly number?: unknown;
	readonly title?: unknown;
	readonly url?: unknown;
	readonly headRefOid?: unknown;
	readonly headRefName?: unknown;
	readonly baseRefName?: unknown;
	readonly author?: unknown;
};

function toPullRequest(parsed: PrJson): PullRequest | undefined {
	const author = parsed.author;
	const login =
		typeof author === "object" && author !== null ? (author as { readonly login?: unknown }).login : author;
	if (typeof parsed.number !== "number" || typeof parsed.headRefOid !== "string") return undefined;
	return {
		number: parsed.number,
		title: typeof parsed.title === "string" ? parsed.title : "",
		url: typeof parsed.url === "string" ? parsed.url : "",
		headSha: parsed.headRefOid,
		headRef: typeof parsed.headRefName === "string" ? parsed.headRefName : "",
		baseRef: typeof parsed.baseRefName === "string" ? parsed.baseRefName : "",
		author: typeof login === "string" ? login : "",
	};
}

/** The repository this checkout points at, as `owner/name`. */
export async function resolveRepo(cwd: string, run: GhRunner): Promise<string> {
	const result = await run(["repo", "view", "--json", "nameWithOwner"], cwd);
	if (result.code !== 0)
		throw new Error(`This checkout is not on GitHub: ${result.stderr || `gh exited ${result.code}`}`);
	const parsed = ghJson(result.stdout) as { readonly nameWithOwner?: unknown } | undefined;
	if (typeof parsed?.nameWithOwner === "string") return parsed.nameWithOwner;
	throw new Error(`gh returned no repository for this checkout: ${result.stdout.trim()}`);
}

/**
 * The pull request to review: the one named (a number, a URL, or a branch), else this checkout's own for its
 * current branch.
 */
export async function resolvePullRequest(
	cwd: string,
	run: GhRunner,
	target: string | undefined,
	repo: string | undefined,
): Promise<{ readonly repo: string; readonly pullRequest: PullRequest }> {
	const named = target === undefined ? undefined : pullRequestOfUrl(target);
	const owner = repo === undefined ? undefined : repoOf(repo);
	if (repo !== undefined && owner === undefined)
		throw new Error(`"${repo}" is not a repository (owner/name or a GitHub URL)`);
	const repository = named?.repo ?? owner ?? (await resolveRepo(cwd, run));
	const args = ["--repo", repository];
	// A URL was unpacked into its number; anything else named goes to gh as it is (a number or a branch).
	const number = named !== undefined ? String(named.number) : (target?.trim() ?? "");

	if (number === "") {
		const view = await run(["pr", "view", "--json", PR_FIELDS.join(","), ...args], cwd);
		if (view.code !== 0) {
			throw new Error(
				`No pull request for this branch: ${view.stderr || `gh exited ${view.code}`}. Push it, open a pull request, or name one with \`pullRequest\`.`,
			);
		}
		const parsed = ghJson(view.stdout) as PrJson | undefined;
		if (parsed === undefined) throw new Error(`gh returned no pull request for this branch: ${view.stdout.trim()}`);
		const pullRequest = toPullRequest(parsed);
		if (pullRequest === undefined)
			throw new Error(`gh returned no pull request for this branch: ${view.stdout.trim()}`);
		return { repo: repository, pullRequest };
	}

	const view = await run(["pr", "view", number, "--json", PR_FIELDS.join(","), ...args], cwd);
	if (view.code !== 0)
		throw new Error(`gh could not read pull request ${number}: ${view.stderr || `gh exited ${view.code}`}`);
	const parsed = ghJson(view.stdout) as PrJson | undefined;
	if (parsed === undefined) throw new Error(`gh returned nothing for pull request ${number}: ${view.stdout.trim()}`);
	const pullRequest = toPullRequest(parsed);
	if (pullRequest === undefined)
		throw new Error(`gh returned nothing for pull request ${number}: ${view.stdout.trim()}`);
	return { repo: repository, pullRequest };
}

/** What the pull request changes, as a unified diff. */
export async function pullRequestDiff(cwd: string, run: GhRunner, repo: string, number: number): Promise<string> {
	const result = await run(["pr", "diff", String(number), "--repo", repo, "--color", "never"], cwd);
	if (result.code !== 0)
		throw new Error(`gh could not read the pull request's changes: ${result.stderr || `gh exited ${result.code}`}`);
	return result.stdout;
}

/**
 * The hunks of `diff` that touch `paths` (files or folders), each file's section kept whole. An empty `paths` keeps
 * everything. A path that matches nothing simply is not in the answer.
 */
export function filterDiffByPaths(diff: string, paths: readonly string[]): string {
	if (paths.length === 0) return diff;
	const wanted = paths
		.map((path) => path.trim().replace(/^\.\//, "").replace(/\/+$/, ""))
		.filter((path) => path !== "");
	if (wanted.length === 0) return diff;
	const sections = diff.split(/(?=^diff --git )/m);
	return sections
		.filter((section) => {
			if (!section.startsWith("diff --git ")) return false;
			const header = /^diff --git a\/(.*?) b\//m.exec(section);
			const path = header?.[1];
			if (path === undefined) return false;
			return wanted.some((wantedPath) => path === wantedPath || path.startsWith(`${wantedPath}/`));
		})
		.join("");
}

export type Verdict = "pass" | "fail";

const CONCLUSION: Record<Verdict, string> = { pass: "success", fail: "failure" };

/**
 * Leave the verdict on the pull request: one comment on it, and one check on its newest commit. Both go through the
 * user's own `gh`; neither needs a service of ours.
 */
export async function postReview(
	cwd: string,
	run: GhRunner,
	target: { readonly repo: string; readonly pullRequest: PullRequest },
	review: {
		readonly verdict: Verdict;
		readonly summary: string;
		readonly comment?: string;
		readonly checkName?: string;
	},
): Promise<{ readonly commentUrl: string; readonly checkUrl: string }> {
	const { repo, pullRequest } = target;
	const summary = review.summary.trim();
	const body = [
		`**${review.verdict === "pass" ? "Passes" : "Fails"} review** — ${summary}`,
		review.comment?.trim() ?? "",
	]
		.filter((part) => part !== "")
		.join("\n\n");

	const dir = await mkdtemp(join(tmpdir(), "pr-review-"));
	try {
		// The comment and the check body are long: they go as files, not arguments.
		const bodyFile = join(dir, "review.md");
		await writeFile(bodyFile, `${body}\n`, "utf8");
		const comment = await run(
			["pr", "comment", String(pullRequest.number), "--repo", repo, "--body-file", bodyFile],
			cwd,
		);
		if (comment.code !== 0)
			throw new Error(`gh could not comment on the pull request: ${comment.stderr || `gh exited ${comment.code}`}`);

		const checkName = review.checkName?.trim() || "A-Coder review";
		const checkFile = join(dir, "check.json");
		await writeFile(
			checkFile,
			`${JSON.stringify({
				name: checkName,
				head_sha: pullRequest.headSha,
				conclusion: CONCLUSION[review.verdict],
				output: { title: summary.slice(0, 200), summary: body.slice(0, 60_000) },
			})}\n`,
			"utf8",
		);
		const check = await run(["api", `repos/${repo}/checks`, "--method", "POST", "--input", checkFile], cwd);
		if (check.code !== 0)
			throw new Error(`gh could not post the check on the commit: ${check.stderr || `gh exited ${check.code}`}`);

		return {
			commentUrl: pullRequest.url,
			checkUrl: checkUrlOf(check.stdout) ?? `https://github.com/${repo}/commits/${pullRequest.headSha}/checks`,
		};
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

/** The check's own page, when the API answer names it. */
function checkUrlOf(stdout: string): string | undefined {
	const parsed = ghJson(stdout) as { readonly html_url?: unknown } | undefined;
	return typeof parsed?.html_url === "string" ? parsed.html_url : undefined;
}

export type Learning = {
	readonly id: string;
	readonly text: string;
	readonly createdAt: number;
};

type LearningFile = { readonly learnings?: readonly Learning[] };

function learningPath(cwd: string): string {
	return join(cwd, ".a-coder-cli", "pr-review", "learnings.json");
}

async function readLearnings(cwd: string): Promise<Learning[]> {
	try {
		const parsed = JSON.parse(await readFile(learningPath(cwd), "utf8")) as LearningFile;
		return Array.isArray(parsed.learnings) ? parsed.learnings : [];
	} catch {
		return [];
	}
}

async function writeLearnings(cwd: string, learnings: readonly Learning[]): Promise<void> {
	const file = learningPath(cwd);
	await mkdir(join(file, ".."), { recursive: true });
	await writeFile(file, `${JSON.stringify({ learnings }, null, 2)}\n`, "utf8");
}

/** What this project's reviews learned before, newest last. */
export async function listLearnings(cwd: string): Promise<Learning[]> {
	return (await readLearnings(cwd)).slice().sort((a, b) => a.createdAt - b.createdAt);
}

/** Keep something for later reviews of this project. `replaces` retires an earlier learning this one corrects. */
export async function saveLearning(cwd: string, text: string, replaces?: string): Promise<Learning> {
	const trimmed = text.trim();
	if (trimmed === "") throw new Error("A learning has to say something");
	const learnings = await readLearnings(cwd);
	const kept = replaces === undefined ? learnings : learnings.filter((learning) => learning.id !== replaces);
	const learning: Learning = {
		id: `l-${Date.now().toString(36)}-${kept.length + 1}`,
		text: trimmed,
		createdAt: Date.now(),
	};
	await writeLearnings(cwd, [...kept, learning]);
	return learning;
}

/** Drop a learning that turned out to be wrong or out of date. */
export async function deleteLearning(cwd: string, id: string): Promise<boolean> {
	const learnings = await readLearnings(cwd);
	const kept = learnings.filter((learning) => learning.id !== id);
	if (kept.length === learnings.length) return false;
	await writeLearnings(cwd, kept);
	return true;
}

/** Runs `git` in `cwd`; tests use a real repository. */
export type GitRunner = (
	args: readonly string[],
	cwd: string,
) => Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }>;

export async function runGit(
	args: readonly string[],
	cwd: string,
): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> {
	try {
		const { stdout } = await execFileAsync("git", args as string[], {
			cwd,
			maxBuffer: 16 * 1024 * 1024,
			windowsHide: true,
		});
		return { code: 0, stdout, stderr: "" };
	} catch (error: unknown) {
		const e = error as NodeJS.ErrnoException & { readonly stderr?: string };
		return {
			code: typeof e?.code === "number" ? e.code : 127,
			stdout: "",
			stderr: e?.stderr?.trim() || (error instanceof Error ? error.message : String(error)),
		};
	}
}

/** The remote whose URL names `repo` (owner/name), else `origin`. A fork's PR head ref lives in the base repository. */
export async function remoteFor(cwd: string, repo: string, git: GitRunner): Promise<string> {
	const listed = await git(["remote", "-v"], cwd);
	if (listed.code === 0) {
		for (const line of listed.stdout.split("\n")) {
			const [name, url] = line.split(/\s+/);
			if (name !== undefined && url?.includes(repo)) return name;
		}
	}
	return "origin";
}

/** Where a pull request's worktree lives: beside the other agent worktrees, named for the pull request. */
function pullRequestWorktreePath(gitRoot: string, number: number): string {
	return join(gitRoot, ".a-coder-cli", "worktrees", `pr-${number}`);
}

export type PullRequestWorktree = {
	readonly path: string;
	/** The commit checked out there. */
	readonly headSha: string;
};

/**
 * A worktree checked out at the pull request's newest commit, so a review reads the code as it will merge rather
 * than as the checkout happens to be. `remove` tears it down instead.
 */
export async function worktreeAtPullRequest(
	cwd: string,
	git: GitRunner,
	target: { readonly repo: string; readonly pullRequest: PullRequest },
	options: { readonly remove?: boolean } = {},
): Promise<PullRequestWorktree | { readonly removed: true }> {
	const root = await git(["rev-parse", "--show-toplevel"], cwd);
	if (root.code !== 0) throw new Error(`This is not a git checkout: ${root.stderr || `git exited ${root.code}`}`);
	const gitRoot = root.stdout.trim();
	const number = target.pullRequest.number;
	const path = pullRequestWorktreePath(gitRoot, number);

	if (options.remove === true) {
		const remove = await git(["worktree", "remove", "--force", path], gitRoot);
		if (remove.code !== 0) {
			const missing = await git(["worktree", "list", "--porcelain"], gitRoot);
			if (!missing.stdout.includes(path)) return { removed: true };
			throw new Error(`git could not remove ${path}: ${remove.stderr.trim() || `git exited ${remove.code}`}`);
		}
		return { removed: true };
	}

	const remote = await remoteFor(gitRoot, target.repo, git);
	// GitHub keeps every pull request's head in the base repository, whatever fork it came from.
	const fetch = await git(["fetch", "--quiet", remote, `+refs/pull/${number}/head`], gitRoot);
	if (fetch.code !== 0) {
		throw new Error(
			`git could not fetch pull request #${number} from ${remote}: ${fetch.stderr.trim() || `git exited ${fetch.code}`}. Has it been pushed?`,
		);
	}
	const add = await git(["worktree", "add", "--detach", path, "FETCH_HEAD"], gitRoot);
	if (add.code !== 0)
		throw new Error(
			`git could not check out pull request #${number}: ${add.stderr.trim() || `git exited ${add.code}`}`,
		);

	const head = await git(["rev-parse", "HEAD"], path);
	return { path, headSha: head.code === 0 ? head.stdout.trim() : target.pullRequest.headSha };
}

/** What a project's reviews are told: who reviews, what they check, and what the check is called. */
export type ReviewConfig = {
	readonly name?: string;
	readonly instructions?: string;
	readonly checkName?: string;
};

function configPath(cwd: string): string {
	return join(cwd, ".a-coder-cli", "pr-review", "config.json");
}

export async function readConfig(cwd: string): Promise<ReviewConfig> {
	try {
		const parsed = JSON.parse(await readFile(configPath(cwd), "utf8")) as Record<string, unknown>;
		return {
			...(typeof parsed.name === "string" && parsed.name !== "" ? { name: parsed.name } : {}),
			...(typeof parsed.instructions === "string" && parsed.instructions !== ""
				? { instructions: parsed.instructions }
				: {}),
			...(typeof parsed.checkName === "string" && parsed.checkName !== "" ? { checkName: parsed.checkName } : {}),
		};
	} catch {
		return {};
	}
}

/** Set what this project's reviews are told; fields left out are kept as they were. */
export async function writeConfig(cwd: string, patch: ReviewConfig): Promise<ReviewConfig> {
	const current = await readConfig(cwd);
	const merged: ReviewConfig = {
		name: patch.name ?? current.name,
		instructions: patch.instructions ?? current.instructions,
		checkName: patch.checkName ?? current.checkName,
	};
	const stored = Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== undefined));
	await mkdir(join(configPath(cwd), ".."), { recursive: true });
	await writeFile(configPath(cwd), `${JSON.stringify(stored, null, 2)}\n`, "utf8");
	return merged;
}

/** The instructions a review is held to, when this project sets any. */
export function instructionsOf(config: ReviewConfig): string | undefined {
	return config.instructions?.trim() === "" ? undefined : config.instructions?.trim();
}

/** An open pull request, as `gh pr list` reports it. */
export type OpenPullRequest = {
	readonly number: number;
	readonly title: string;
	readonly url: string;
	readonly headSha: string;
	readonly author: string;
	readonly isDraft: boolean;
};

type PrListJson = readonly {
	readonly number?: unknown;
	readonly title?: unknown;
	readonly url?: unknown;
	readonly headRefOid?: unknown;
	readonly author?: unknown;
	readonly isDraft?: unknown;
}[];

/** The repository's open pull requests, oldest first. */
export async function openPullRequests(cwd: string, run: GhRunner, repo: string): Promise<OpenPullRequest[]> {
	const result = await run(
		[
			"pr",
			"list",
			"--repo",
			repo,
			"--state",
			"open",
			"--limit",
			"100",
			"--json",
			"number,title,url,headRefOid,author,isDraft",
		],
		cwd,
	);
	if (result.code !== 0)
		throw new Error(`gh could not list the pull requests: ${result.stderr || `gh exited ${result.code}`}`);
	const parsed = ghJson(result.stdout) as PrListJson | undefined;
	if (!Array.isArray(parsed)) throw new Error(`gh returned no pull request list: ${result.stdout.trim()}`);
	return parsed.flatMap((entry): OpenPullRequest[] => {
		const author = entry.author;
		const login =
			typeof author === "object" && author !== null ? (author as { readonly login?: unknown }).login : author;
		if (typeof entry.number !== "number" || typeof entry.headRefOid !== "string") return [];
		return [
			{
				number: entry.number,
				title: typeof entry.title === "string" ? entry.title : "",
				url: typeof entry.url === "string" ? entry.url : "",
				headSha: entry.headRefOid,
				author: typeof login === "string" ? login : "",
				isDraft: entry.isDraft === true,
			},
		];
	});
}

/** What we have already reviewed: the commit each verdict was left on. */
export type ReviewState = {
	readonly reviewed: Readonly<Record<string, { readonly sha: string; readonly at: number }>>;
};

function statePath(cwd: string): string {
	return join(cwd, ".a-coder-cli", "pr-review", "state.json");
}

/** The key a verdict is remembered under: the repository and the pull request. */
export function reviewKey(repo: string, number: number): string {
	return `${repo}#${number}`;
}

export async function readState(cwd: string): Promise<ReviewState> {
	try {
		const parsed = JSON.parse(await readFile(statePath(cwd), "utf8")) as { readonly reviewed?: unknown };
		const reviewed = parsed.reviewed;
		if (reviewed === null || typeof reviewed !== "object" || Array.isArray(reviewed)) return { reviewed: {} };
		return { reviewed: reviewed as ReviewState["reviewed"] };
	} catch {
		return { reviewed: {} };
	}
}

/** Remember that a verdict was left on `sha`, so a later look does not review the same commit twice. */
export async function markReviewed(cwd: string, repo: string, number: number, sha: string): Promise<void> {
	const state = await readState(cwd);
	const reviewed = { ...state.reviewed, [reviewKey(repo, number)]: { sha, at: Date.now() } };
	await mkdir(join(statePath(cwd), ".."), { recursive: true });
	await writeFile(statePath(cwd), `${JSON.stringify({ reviewed }, null, 2)}\n`, "utf8");
}

export type PendingReview = OpenPullRequest & {
	/** Why it is waiting: never reviewed, or new commits since the verdict. */
	readonly reason: "never" | "new_commits";
	readonly lastReviewedSha?: string;
};

/**
 * The pull requests worth reviewing now: the open ones whose newest commit has no verdict yet. A schedule can ask
 * this and review what comes back, so repeated runs do not review the same commit twice.
 */
export async function pendingReviews(
	cwd: string,
	run: GhRunner,
	repo: string,
	options: { readonly includeDrafts?: boolean } = {},
): Promise<PendingReview[]> {
	const state = await readState(cwd);
	const open = await openPullRequests(cwd, run, repo);
	return open.flatMap((pullRequest): PendingReview[] => {
		if (pullRequest.isDraft && options.includeDrafts !== true) return [];
		const last = state.reviewed[reviewKey(repo, pullRequest.number)];
		if (last === undefined) return [{ ...pullRequest, reason: "never" }];
		if (last.sha === pullRequest.headSha) return [];
		return [{ ...pullRequest, reason: "new_commits", lastReviewedSha: last.sha }];
	});
}
