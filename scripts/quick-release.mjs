#!/usr/bin/env node
/**
 * Cut a quick release on feat/desktop-unified-release the only sanctioned way:
 * bump the version, verify the release gates, commit, push the branch, then
 * push exactly one new `v<version>` tag.
 *
 * Ordered and fail-fast. It never deletes, moves, or re-pushes a tag. It
 * refuses to start on a dirty tree, the wrong branch, a local HEAD that is not
 * the origin branch tip, without --approval, or when the tag already exists.
 *
 * Usage:
 *   npm run release:quick -- --approval "<board approval reference>" [--dry-run]
 */

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RELEASE_BRANCH = "feat/desktop-unified-release";
const NPM = process.platform === "win32" ? "npm.cmd" : "npm";

// Track how far the bump got so a failure can print the exact recovery. Nothing
// here reverts anything.
let bumpStage = "idle"; // idle | bumping | committed
let currentStep = null;
let bumpedVersion = null;

// The pre-tag gates call api.github.com, which rate limits unauthenticated
// callers; without a token tag-naming and version-newer only WARN.
function noteMissingGithubToken(env = process.env) {
	if (env.GH_TOKEN || env.GITHUB_TOKEN) return;
	console.log(
		"\nNote: no GH_TOKEN or GITHUB_TOKEN set; the tag-naming and version-newer pre-tag gates call api.github.com unauthenticated and will only WARN.",
	);
}

function printUsage() {
	console.log(`Usage:
  npm run release:quick -- --approval "<board approval reference>" [--dry-run]

Refuses a dirty tree, a branch other than ${RELEASE_BRANCH}, a local HEAD that
differs from origin/${RELEASE_BRANCH}, a missing --approval, or an existing
v<version> tag. Never deletes, moves, or re-pushes a tag.

  --approval <text>  Board approval comment URL or id (required)
  --dry-run          Print the exact commands and make no changes
`);
}

function parseArgs(argv) {
	const options = { approval: "", dryRun: false, help: false };
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--approval") {
			const value = argv[++i];
			if (value === undefined || value.startsWith("--")) throw new Error("Missing value for --approval");
			options.approval = value.trim();
		} else if (arg === "--dry-run") {
			options.dryRun = true;
		} else if (arg === "--help" || arg === "-h") {
			options.help = true;
		} else {
			throw new Error(`Unknown option: ${arg}`);
		}
	}
	return options;
}

function shellQuote(value) {
	return /^[A-Za-z0-9_./:@%+=,-]+$/.test(value) ? value : `"${value.replace(/(["\\$`])/g, "\\$1")}"`;
}

function git(args, options = {}) {
	const result = spawnSync("git", args, { cwd: REPO_ROOT, encoding: "utf8", ...options });
	if (result.status !== 0) {
		throw new Error(`git ${args.join(" ")} failed: ${(result.stderr || result.stdout || "").trim()}`);
	}
	return (result.stdout || "").trim();
}

function readVersion() {
	return JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")).version;
}

function nextPatchVersion(version) {
	const [major, minor, patch] = version.split(".").map(Number);
	if (![major, minor, patch].every(Number.isInteger)) throw new Error(`Unexpected version in package.json: ${version}`);
	return `${major}.${minor}.${patch + 1}`;
}

function run(command, args, options = {}) {
	const env = { ...process.env, ...(options.env ?? {}) };
	const prefix = Object.entries(options.env ?? {})
		.map(([key, value]) => `${key}=${shellQuote(value)}`)
		.join(" ");
	const display = `${prefix ? `${prefix} ` : ""}${[command, ...args].map(shellQuote).join(" ")}`;
	console.log(`\n$ ${display}`);
	if (options.dryRun) return;
	const result = spawnSync(command, args, { cwd: REPO_ROOT, stdio: "inherit", env });
	if (result.status !== 0) {
		const step = options.step ? `${options.step}: ` : "";
		throw new Error(`${step}${command} ${args.join(" ")} exited ${result.status ?? "with a signal"}`);
	}
}

/** Refuse a tag that already exists. A tag is never reused, moved, or re-pushed. */
function assertTagUnused(tag, options) {
	const local = spawnSync("git", ["rev-parse", "-q", "--verify", `refs/tags/${tag}`], {
		cwd: REPO_ROOT,
		encoding: "utf8",
	});
	if (local.status === 0) {
		throw new Error(`Tag ${tag} already exists locally. Refusing to reuse, move, or re-push it; bump the version instead.`);
	}
	const remote = git(["ls-remote", "--tags", "origin", `refs/tags/${tag}`]);
	if (remote !== "") {
		throw new Error(`Tag ${tag} already exists on origin. Refusing to reuse, move, or re-push it; bump the version instead.`);
	}
	if (!options.dryRun) console.log(`\nTag ${tag} is unused locally and on origin.`);
}

function validate(options) {
	if (!options.approval) {
		throw new Error('Missing --approval "<board approval reference>". The release gate requires it.');
	}
	const status = git(["status", "--porcelain"]);
	if (status !== "") {
		throw new Error(`Working tree is dirty; commit or remove these first:\n${status}`);
	}
	const branch = git(["branch", "--show-current"]);
	if (branch !== RELEASE_BRANCH) {
		throw new Error(`Quick releases run on ${RELEASE_BRANCH}; current branch is ${branch || "(detached HEAD)"}.`);
	}
	const head = git(["rev-parse", "HEAD"]);
	const remoteHead = git(["ls-remote", "--heads", "origin", `refs/heads/${RELEASE_BRANCH}`]).split(/\s+/)[0];
	if (!remoteHead) throw new Error(`origin has no ${RELEASE_BRANCH} branch.`);
	if (head !== remoteHead) {
		throw new Error(
			`Local HEAD ${head.slice(0, 7)} is not origin/${RELEASE_BRANCH} ${remoteHead.slice(0, 7)}; push or pull first.`,
		);
	}
	return head;
}

function printChecklist(tag) {
	console.log(`
Release checklist:
  1. Watch the tag workflow: gh run list --workflow build-binaries.yml --limit 1
  2. After it publishes:   node scripts/verify-release.mjs post-publish --tag ${tag}
  3. Install and smoke test the release, then confirm releases/latest resolves to ${tag}.
`);
}

function main() {
	const options = parseArgs(process.argv.slice(2));
	if (options.help) {
		printUsage();
		return 0;
	}

	const head = validate(options);
	const currentVersion = readVersion();
	const version = nextPatchVersion(currentVersion);
	const tag = `v${version}`;

	if (options.dryRun) {
		console.log(`\nDry run: ${currentVersion} -> ${version} on ${RELEASE_BRANCH} at ${head.slice(0, 7)}\n`);
		assertTagUnused(tag, options);
		run(NPM, ["run", "version:patch"], { dryRun: true });
		run(NPM, ["run", "shrinkwrap:coding-agent"], { dryRun: true });
		run(NPM, ["run", "install-lock:coding-agent"], { dryRun: true });
		run("git", ["add", "-u"], { dryRun: true });
		run("git", ["commit", "-m", `chore: version bump to ${version}`], {
			dryRun: true,
			env: { A_CODER_CLI_ALLOW_LOCKFILE_CHANGE: "1" },
		});
		noteMissingGithubToken();
		run(process.execPath, ["scripts/verify-release.mjs", "pre-tag", "--version", version, "--approval", options.approval], {
			dryRun: true,
		});
		run("git", ["push", "origin", "HEAD"], { dryRun: true });
		run("git", ["tag", "-a", tag, "-m", `A-Coder CLI ${version}`], { dryRun: true });
		run("git", ["push", "origin", `refs/tags/${tag}`], { dryRun: true });
		printChecklist(tag);
		return 0;
	}

	console.log(`\nQuick release ${currentVersion} -> ${version} on ${RELEASE_BRANCH} at ${head.slice(0, 7)}\n`);
	assertTagUnused(tag, options);

	currentStep = "version bump (npm run version:patch)";
	bumpStage = "bumping";
	run(NPM, ["run", "version:patch"], { step: currentStep });
	const bumped = readVersion();
	bumpedVersion = bumped;
	if (bumped !== version) throw new Error(`version:patch produced ${bumped}; expected ${version}.`);
	assertTagUnused(tag, options);
	currentStep = "shrinkwrap (npm run shrinkwrap:coding-agent)";
	run(NPM, ["run", "shrinkwrap:coding-agent"], { step: currentStep });
	currentStep = "install lock (npm run install-lock:coding-agent)";
	run(NPM, ["run", "install-lock:coding-agent"], { step: currentStep });
	currentStep = "stage bumped files (git add -u)";
	run("git", ["add", "-u"], { step: currentStep });
	currentStep = "commit version bump";
	run("git", ["commit", "-m", `chore: version bump to ${bumped}`], {
		step: currentStep,
		env: { A_CODER_CLI_ALLOW_LOCKFILE_CHANGE: "1" },
	});
	bumpStage = "committed";
	// Verify after the bump is committed: the pre-tag clean-tree gate must see a
	// clean checkout.
	currentStep = "pre-tag verification (scripts/verify-release.mjs)";
	noteMissingGithubToken();
	run(process.execPath, ["scripts/verify-release.mjs", "pre-tag", "--version", bumped, "--approval", options.approval], {
		step: currentStep,
	});
	currentStep = "push release branch";
	run("git", ["push", "origin", "HEAD"], { step: currentStep });
	assertTagUnused(tag, options);
	currentStep = `create tag ${tag}`;
	run("git", ["tag", "-a", tag, "-m", `A-Coder CLI ${bumped}`], { step: currentStep });
	currentStep = `push tag ${tag}`;
	run("git", ["push", "origin", `refs/tags/${tag}`], { step: currentStep });
	printChecklist(tag);
	return 0;
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
	try {
		process.exitCode = main();
	} catch (error) {
		console.error(`\nERROR: ${error.message}`);
		if (bumpStage === "bumping") {
			console.error(
				`\nThe tree is mid-bump (failed step: ${currentStep ?? "unknown"}); restore with: git restore -- . && git clean -fd`,
			);
		} else if (bumpStage === "committed") {
			console.error(
				`\nThe bump to ${bumpedVersion} is committed; the release did not finish. Fix the failing step before retrying.`,
			);
		}
		process.exitCode = 1;
	}
}
