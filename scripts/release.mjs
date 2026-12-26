#!/usr/bin/env node
/**
 * Release script for pi-mono
 *
 * Usage:
 *   node scripts/release.mjs <major|minor|patch> --approval "<board approval reference>"
 *   node scripts/release.mjs <x.y.z> --approval "<board approval reference>"
 *
 * Steps:
 * 1. Check for uncommitted changes
 * 2. Bump version via npm run version:xxx or set an explicit version
 * 3. Update CHANGELOG.md files: [Unreleased] -> [version] - date
 * 4. Regenerate release artifacts
 * 5. Run checks
 * 6. Commit the release and run the pre-tag approval gate
 * 7. Tag the release
 * 8. Add new [Unreleased] section to changelogs
 * 9. Commit next-cycle changelog updates
 * 10. Push the release branch and the tag to trigger CI publishing
 *
 * Releases are cut from feat/desktop-unified-release. `main` is upstream-only
 * (see AGENTS.md § Git): the script refuses to run on it or on a detached HEAD.
 */

import { execSync } from "child_process";
import { readFileSync, writeFileSync, readdirSync, existsSync } from "fs";
import { join } from "path";

import { assertReleaseBranch } from "./verify-release.mjs";

const BUMP_TYPES = new Set(["major", "minor", "patch"]);
const SEMVER_RE = /^\d+\.\d+\.\d+$/;

const argv = process.argv.slice(2);
let RELEASE_TARGET = "";
let APPROVAL = "";
for (let i = 0; i < argv.length; i++) {
	const arg = argv[i];
	if (arg === "--approval") {
		const value = argv[++i];
		if (value === undefined || value.startsWith("--")) {
			console.error("Missing value for --approval");
			process.exit(1);
		}
		APPROVAL = value.trim();
	} else if (arg.startsWith("--")) {
		console.error(`Unknown option: ${arg}`);
		process.exit(1);
	} else if (RELEASE_TARGET) {
		console.error(`Unexpected argument: ${arg}`);
		process.exit(1);
	} else {
		RELEASE_TARGET = arg;
	}
}

if (!RELEASE_TARGET || (!BUMP_TYPES.has(RELEASE_TARGET) && !SEMVER_RE.test(RELEASE_TARGET))) {
	console.error('Usage: node scripts/release.mjs <major|minor|patch|x.y.z> --approval "<board approval reference>"');
	process.exit(1);
}
if (!APPROVAL) {
	console.error('Missing --approval "<board approval reference>". The release gate requires it.');
	process.exit(1);
}

function run(cmd, options = {}) {
	console.log(`$ ${cmd}`);
	try {
		return execSync(cmd, { encoding: "utf-8", stdio: options.silent ? "pipe" : "inherit", ...options });
	} catch (e) {
		if (!options.ignoreError) {
			console.error(`Command failed: ${cmd}`);
			process.exit(1);
		}
		return null;
	}
}

function getVersion() {
	const pkg = JSON.parse(readFileSync("packages/ai/package.json", "utf-8"));
	return pkg.version;
}

function compareVersions(a, b) {
	const aParts = a.split(".").map(Number);
	const bParts = b.split(".").map(Number);

	for (let i = 0; i < 3; i++) {
		const diff = (aParts[i] || 0) - (bParts[i] || 0);
		if (diff !== 0) {
			return diff;
		}
	}

	return 0;
}

function shellQuote(value) {
	return `'${value.replace(/'/g, `'\\''`)}'`;
}

function stageChangedFiles() {
	const output = run("git ls-files -m -o -d --exclude-standard", { silent: true });
	const paths = [...new Set((output || "").split("\n").map((line) => line.trim()).filter(Boolean))];
	if (paths.length === 0) {
		return;
	}

	run(`git add -- ${paths.map(shellQuote).join(" ")}`);
}

function bumpOrSetVersion(target) {
	const currentVersion = getVersion();

	if (BUMP_TYPES.has(target)) {
		console.log(`Bumping version (${target})...`);
		run(`npm run version:${target}`);
		return getVersion();
	}

	if (compareVersions(target, currentVersion) <= 0) {
		console.error(`Error: explicit version ${target} must be greater than current version ${currentVersion}.`);
		process.exit(1);
	}

	console.log(`Setting explicit version (${target})...`);
	run(`npm version ${target} -ws --no-git-tag-version && node scripts/sync-versions.js && npm install --package-lock-only --ignore-scripts`);
	return getVersion();
}

function getChangelogs() {
	const packagesDir = "packages";
	const packages = readdirSync(packagesDir)
		.map((pkg) => join(packagesDir, pkg, "CHANGELOG.md"))
		.filter((path) => existsSync(path));
	const desktopChangelog = join("desktop-app", "src", "CHANGELOG.md");
	if (existsSync(desktopChangelog)) packages.push(desktopChangelog);
	return [...new Set(packages)].sort();
}

function updateChangelogsForRelease(version) {
	const date = new Date().toISOString().split("T")[0];
	const changelogs = getChangelogs();

	for (const changelog of changelogs) {
		const content = readFileSync(changelog, "utf-8");

		if (!content.includes("## [Unreleased]")) {
			console.log(`  Skipping ${changelog}: no [Unreleased] section`);
			continue;
		}

		const updated = content.replace(
			"## [Unreleased]",
			`## [${version}] - ${date}`
		);
		writeFileSync(changelog, updated);
		console.log(`  Updated ${changelog}`);
	}
}

function addUnreleasedSection() {
	const changelogs = getChangelogs();
	const unreleasedSection = "## [Unreleased]\n\n";

	for (const changelog of changelogs) {
		const content = readFileSync(changelog, "utf-8");

		// Insert after "# Changelog\n\n"
		const updated = content.replace(
			/^(# Changelog\n\n)/,
			`$1${unreleasedSection}`
		);
		writeFileSync(changelog, updated);
		console.log(`  Added [Unreleased] to ${changelog}`);
	}
}

// Main flow
console.log("\n=== Release Script ===\n");

// 0. Branch gate. `main` is upstream-only (AGENTS.md § Git); a detached HEAD has
// no branch to push. Refuse before anything is bumped, committed, or pushed.
console.log("Checking the release branch...");
const branch = run("git branch --show-current", { silent: true }).trim();
const branchGate = assertReleaseBranch(branch);
if (!branchGate.ok) {
	console.error(`Error: ${branchGate.message}.`);
	console.error("Refusing to release; nothing was bumped, committed, or pushed.");
	process.exit(1);
}
console.log(`  ${branchGate.message}\n`);

// 1. Check for uncommitted changes
console.log("Checking for uncommitted changes...");
const status = run("git status --porcelain", { silent: true });
if (status && status.trim()) {
	console.error("Error: Uncommitted changes detected. Commit or stash first.");
	console.error(status);
	process.exit(1);
}
console.log("  Working directory clean\n");

// 2. Bump or set version
const version = bumpOrSetVersion(RELEASE_TARGET);
console.log(`  New version: ${version}\n`);

// 3. Update changelogs
console.log("Updating CHANGELOG.md files...");
updateChangelogsForRelease(version);
console.log();

// 4. Regenerate release artifacts
console.log("Regenerating release artifacts...");
run("npm --prefix packages/ai run generate-models");
run("npm --prefix packages/ai run generate-image-models");
run("npm run shrinkwrap:coding-agent");
run("npm run install-lock:coding-agent");
console.log();

// 5. Run checks
console.log("Running checks...");
run("npm run check");
console.log();

// 6. Commit, verify and tag
console.log("Committing release...");
stageChangedFiles();
run(`git commit -m "Release v${version}"`);
console.log();

console.log("Verifying pre-tag release gates...");
run(`node scripts/verify-release.mjs pre-tag --version ${version} --approval ${shellQuote(APPROVAL)}`);
console.log();

console.log("Tagging release...");
run(`git tag v${version}`);
console.log();

// 7. Add new [Unreleased] sections
console.log("Adding [Unreleased] sections for next cycle...");
addUnreleasedSection();
console.log();

// 8. Commit
console.log("Committing changelog updates...");
stageChangedFiles();
run(`git commit -m "Add [Unreleased] section for next cycle"`);
console.log();

// 9. Push
console.log("Pushing to remote...");
run(`git push origin ${branch}`);
run(`git push origin v${version}`);
console.log();

console.log(`=== Prepared release v${version}; CI publishing starts after the tag push ===`);
