#!/usr/bin/env node
/**
 * Bump every workspace manifest in lockstep without `npm version`.
 *
 * `npm version patch -ws --no-git-tag-version` re-resolves the lockfile while
 * sibling workspace packages still pin each other at the old exact version.
 * Those versions are never published to npm, so the lookup fails with ETARGET
 * before `sync-versions.js` can rewrite the pins. This script writes every
 * manifest first, syncs the dependency ranges, and only then refreshes the
 * lockfile, so npm never sees an unpublished sibling pin.
 *
 * Usage:
 *   node scripts/bump-versions.mjs [patch|minor|major]   (default: patch)
 */

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NPM = process.platform === "win32" ? "npm.cmd" : "npm";
const BUMP_TYPES = new Set(["patch", "minor", "major"]);
// The Rust crate under desktop-app. Its version is written into Cargo.toml and
// Cargo.lock together; scripts/verify-release.mjs checks both against the
// candidate version.
const DESKTOP_CARGO_PACKAGE = "a-coder-desktop";

function fail(message) {
	console.error(`\nERROR: ${message}`);
	process.exit(1);
}

// Preserve the indentation a file already uses so a version bump does not
// produce a whole-file whitespace diff. Mirrors scripts/sync-versions.js.
function serializeJson(data, previousContent) {
	const indent = previousContent.startsWith("{\n\t")
		? "\t"
		: (previousContent.match(/^\{\n( +)"/)?.[1] ?? "\t");
	return JSON.stringify(data, null, indent) + "\n";
}

function readJson(filePath) {
	return JSON.parse(readFileSync(filePath, "utf8"));
}

function updateJsonVersion(filePath, version) {
	const raw = readFileSync(filePath, "utf8");
	const data = JSON.parse(raw);
	if (data.version === version) return false;
	const previous = data.version;
	data.version = version;
	writeFileSync(filePath, serializeJson(data, raw));
	console.log(`  ${path.relative(REPO_ROOT, filePath)}: ${previous} → ${version}`);
	return true;
}

function nextVersion(version, bumpType) {
	const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
	if (!match) fail(`Unexpected version "${version}" in the workspace manifests; expected MAJOR.MINOR.PATCH.`);
	const [major, minor, patch] = match.slice(1).map(Number);
	if (bumpType === "major") return `${major + 1}.0.0`;
	if (bumpType === "minor") return `${major}.${minor + 1}.0`;
	return `${major}.${minor}.${patch + 1}`;
}

function workspaceDirs() {
	const root = readJson(path.join(REPO_ROOT, "package.json"));
	const dirs = new Set();
	for (const pattern of root.workspaces ?? []) {
		const absolute = path.join(REPO_ROOT, pattern);
		if (!pattern.endsWith("/*")) {
			dirs.add(absolute);
			continue;
		}
		const parent = path.dirname(absolute);
		for (const dirent of readdirSync(parent, { withFileTypes: true })) {
			if (dirent.isDirectory()) dirs.add(path.join(parent, dirent.name));
		}
	}
	// Test-fixture workspaces (for example packages/chord/test/examples/61-tutorial)
	// carry their own fixture versions and are never published; keep them out of
	// the release lockstep bump.
	return [...dirs].filter((dir) => {
		if (!existsSync(path.join(dir, "package.json"))) return false;
		return !path.relative(REPO_ROOT, dir).split(path.sep).includes("test");
	});
}

function workspaceManifests() {
	return workspaceDirs().map((dir) => path.join(dir, "package.json"));
}

function assertLockstep(manifests) {
	let reference = null;
	const mismatches = [];
	for (const pkgPath of manifests) {
		const pkg = readJson(pkgPath);
		if (reference === null) {
			reference = { version: pkg.version, file: pkgPath };
			continue;
		}
		if (pkg.version !== reference.version) {
			mismatches.push(`${path.relative(REPO_ROOT, pkgPath)} is ${pkg.version}`);
		}
	}
	if (reference === null) fail("No workspace package.json manifests found.");
	if (mismatches.length > 0) {
		fail(
			`Workspace packages are not in lockstep (expected ${reference.version} from ${path.relative(
				REPO_ROOT,
				reference.file,
			)}):\n  ${mismatches.join("\n  ")}\nNothing was written.`,
		);
	}
	return reference.version;
}

// A nested workspace lockfile (desktop-app, example extensions) records its own
// package version in two places; `npm version` used to refresh them, so keep
// them in lockstep without touching any resolved dependency entry.
function updateWorkspaceLockfileVersion(dir, version) {
	const lockPath = path.join(dir, "package-lock.json");
	if (!existsSync(lockPath)) return false;
	const raw = readFileSync(lockPath, "utf8");
	const data = JSON.parse(raw);
	let changed = false;
	if (data.version !== undefined && data.version !== version) {
		data.version = version;
		changed = true;
	}
	const rootEntry = data.packages?.[""];
	if (rootEntry?.version !== undefined && rootEntry.version !== version) {
		rootEntry.version = version;
		changed = true;
	}
	if (!changed) return false;
	writeFileSync(lockPath, serializeJson(data, raw));
	console.log(`  ${path.relative(REPO_ROOT, lockPath)}: version → ${version}`);
	return true;
}

function updateCargoToml(filePath, version) {
	const content = readFileSync(filePath, "utf8");
	// Match the [package] section (up to the next table header) so `version` is
	// found regardless of field ordering.
	const packageSection = content.match(/\[package\][^\[]*/)?.[0];
	if (!packageSection || !/^version\s*=/m.test(packageSection)) {
		fail(`Could not find a \`version\` field in the [package] section of ${path.relative(REPO_ROOT, filePath)}`);
	}
	const previous = packageSection.match(/^version\s*=\s*"([^"]*)"/m)?.[1];
	const updatedSection = packageSection.replace(/(^version\s*=\s*)"[^"]*"/m, `$1"${version}"`);
	if (updatedSection === packageSection) return false;
	writeFileSync(filePath, content.replace(packageSection, updatedSection));
	console.log(`  ${path.relative(REPO_ROOT, filePath)}: ${previous} → ${version}`);
	return true;
}

// Cargo.lock carries the root package's version too. Cargo would rewrite it on
// the next build, but a release cannot wait for that: `Release v0.81.0` tagged
// a lockfile that still said 0.80.237 while Cargo.toml said 0.81.0, so
// `cargo metadata --locked` failed on the release tip. Same targeted rewrite as
// updateCargoToml - one line inside one [[package]] table, no network and no
// dependency re-resolution.
export function updateCargoLockVersion(filePath, packageName, version) {
	if (!existsSync(filePath)) return false;
	const lines = readFileSync(filePath, "utf8").split("\n");
	// The table header directly above the name identifies the root package; a
	// resolved dependency never shares this crate's name.
	const nameIndex = lines.findIndex(
		(line, index) => line.trim() === `name = "${packageName}"` && lines[index - 1]?.trim() === "[[package]]",
	);
	if (nameIndex === -1) {
		fail(`Could not find a \`[[package]]\` named "${packageName}" in ${path.relative(REPO_ROOT, filePath)}`);
	}
	const match = lines[nameIndex + 1]?.match(/^version\s*=\s*"([^"]*)"/);
	if (!match) {
		fail(`Expected a \`version\` directly below \`name = "${packageName}"\` in ${path.relative(REPO_ROOT, filePath)}`);
	}
	if (match[1] === version) return false;
	lines[nameIndex + 1] = `version = "${version}"`;
	writeFileSync(filePath, lines.join("\n"));
	console.log(`  ${path.relative(REPO_ROOT, filePath)}: ${match[1]} → ${version}`);
	return true;
}

function updatePiAiVersion(filePath, version) {
	const content = readFileSync(filePath, "utf8");
	const updated = content.replace(/(export const PI_AI_VERSION = ")[^"]*(")/, `$1${version}$2`);
	if (updated === content) return false;
	writeFileSync(filePath, updated);
	console.log(`  ${path.relative(REPO_ROOT, filePath)}: PI_AI_VERSION → ${version}`);
	return true;
}

function runStep(label, command, args) {
	console.log(`\n$ ${[command, ...args].join(" ")}`);
	const result = spawnSync(command, args, { cwd: REPO_ROOT, stdio: "inherit" });
	if (result.status !== 0) fail(`${label} failed (exit ${result.status ?? "with a signal"}).`);
}

function main(argv) {
	const bumpType = argv[0] ?? "patch";
	if (!BUMP_TYPES.has(bumpType)) {
		fail(`Unknown bump type "${bumpType}". Use one of: ${[...BUMP_TYPES].join(", ")}.`);
	}

	// Validate everything before writing anything.
	const manifests = workspaceManifests();
	const currentVersion = assertLockstep(manifests);
	const version = nextVersion(currentVersion, bumpType);

	console.log(`\nBumping ${currentVersion} → ${version} (${bumpType})\n`);

	// 1. The root manifest and every workspace manifest first, so nothing pins an
	// old sibling version.
	updateJsonVersion(path.join(REPO_ROOT, "package.json"), version);
	for (const pkgPath of manifests) updateJsonVersion(pkgPath, version);

	// 2. Nested workspace lockfiles carry their own version (desktop-app and the
	// example extensions); `npm version -ws` used to refresh them.
	for (const dir of workspaceDirs()) updateWorkspaceLockfileVersion(dir, version);

	// 3. Tauri/Cargo manifests and the pi-ai identity version.
	updateJsonVersion(path.join(REPO_ROOT, "desktop-app", "src-tauri", "tauri.conf.json"), version);
	updateCargoToml(path.join(REPO_ROOT, "desktop-app", "src-tauri", "Cargo.toml"), version);
	updateCargoLockVersion(
		path.join(REPO_ROOT, "desktop-app", "src-tauri", "Cargo.lock"),
		DESKTOP_CARGO_PACKAGE,
		version,
	);
	updatePiAiVersion(path.join(REPO_ROOT, "packages", "ai", "src", "utils", "version.ts"), version);

	// 4. Rewrite sibling dependency ranges now that every version is written.
	runStep("sync-versions", process.execPath, [path.join(REPO_ROOT, "scripts", "sync-versions.js")]);

	// 5. Only now refresh the lockfile: every sibling pin already matches.
	runStep("lockfile refresh", NPM, ["install", "--package-lock-only", "--ignore-scripts"]);

	// 6. Regenerate the derived coding-agent lockfiles so the tree is consistent
	// immediately after `version:patch` (the quick-release steps re-run these and
	// find them already up to date).
	runStep("coding-agent shrinkwrap", process.execPath, [
		path.join(REPO_ROOT, "scripts", "generate-coding-agent-shrinkwrap.mjs"),
	]);
	runStep("coding-agent install lock", process.execPath, [
		path.join(REPO_ROOT, "scripts", "generate-coding-agent-install-lock.mjs"),
	]);

	console.log(`\n✅ Bumped to ${version}`);
	return 0;
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
	try {
		process.exitCode = main(process.argv.slice(2));
	} catch (error) {
		process.exitCode = 1;
		console.error(`\nERROR: ${error.message}`);
	}
}
