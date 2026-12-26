#!/usr/bin/env node
/**
 * Verify an A-Coder release before the tag ships and after it publishes.
 *
 * Pre-tag checks read the local checkout and never touch the network except to
 * confirm the candidate is newer than the latest published release and to read
 * the tag state on `origin` (unused before a tag push; pointing at HEAD with
 * `--tag-pushed`, the CI tag-push context).
 *
 * Post-publish checks read the public GitHub release, the updater manifest, the
 * installer endpoint, and optionally download assets for checksum verification.
 *
 * Exits non-zero when any check fails. WARN, SKIP, and MANUAL lines do not fail.
 *
 * Usage:
 *   node scripts/verify-release.mjs pre-tag [options]
 *   node scripts/verify-release.mjs post-publish [options]
 *
 * Run `node scripts/verify-release.mjs --help` for the full option list.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const DEFAULT_REPO = "hamishfromatech/a-coder-cli";
// Every change and every release lands on this branch. `main` is upstream-only:
// it is kept in lockstep with earendil-works/pi so upstream can be fetched, and
// a local commit there breaks that fast-forward (see AGENTS.md § Git).
export const RELEASE_BRANCH = "feat/desktop-unified-release";
const UPSTREAM_BRANCH = "main";
const DEFAULT_INSTALL_REF = RELEASE_BRANCH;
const DEFAULT_BRANCH = RELEASE_BRANCH;
const USER_AGENT = "a-coder-release-verifier";

const PUBLISH_PACKAGES = [
	"packages/telemetry",
	"packages/ai",
	"packages/agent",
	"packages/tui",
	"packages/coding-agent",
];

const CLI_ASSETS = [
	"pi-darwin-arm64.tar.gz",
	"pi-darwin-x64.tar.gz",
	"pi-linux-x64.tar.gz",
	"pi-linux-arm64.tar.gz",
	"pi-windows-x64.zip",
	"pi-windows-arm64.zip",
	"pi-coding-agent-install-package.json",
	"pi-coding-agent-install-package-lock.json",
	"SHA256SUMS",
	"latest.json",
];

const DESKTOP_UPDATER_PLATFORMS = ["darwin-aarch64", "darwin-x86_64", "linux-x86_64", "windows-x86_64"];

// The Rust crate under desktop-app. scripts/bump-versions.mjs writes its version
// into Cargo.toml and Cargo.lock; both must agree with the candidate version or
// every `cargo --locked` gate fails on the release tip.
const DESKTOP_CARGO_PACKAGE = "a-coder-desktop";
const DESKTOP_CARGO_MANIFEST = "desktop-app/src-tauri/Cargo.toml";
const DESKTOP_CARGO_LOCK = "desktop-app/src-tauri/Cargo.lock";

const DESKTOP_ASSET_CHECKS = [
	{ id: "desktop-macos-dmg", test: (name) => /\.dmg$/i.test(name), required: true },
	{ id: "desktop-linux-deb", test: (name) => /\.deb$/i.test(name), required: true },
	{ id: "desktop-linux-appimage", test: (name) => /\.AppImage$/i.test(name), required: true },
	{ id: "desktop-linux-appimage-sig", test: (name) => /\.AppImage\.sig$/i.test(name), required: true },
	{ id: "desktop-windows-setup", test: (name) => /-setup\.exe$/i.test(name), required: true },
	{ id: "desktop-windows-setup-sig", test: (name) => /-setup\.exe\.sig$/i.test(name), required: true },
	{ id: "desktop-windows-msi", test: (name) => /\.msi$/i.test(name), required: true },
	{ id: "desktop-windows-msi-sig", test: (name) => /\.msi\.sig$/i.test(name), required: true },
	{ id: "desktop-linux-rpm", test: (name) => /\.rpm$/i.test(name), required: false },
];

const VALUE_FLAGS = new Set(["version", "tag", "approval", "report", "root", "repo", "install-ref", "since-tag"]);

// Only a plain release tag names a CLI version. Desktop-only tags
// ("desktop-v*") and anything non-semver are ignored when resolving the
// published version.
const CLI_RELEASE_TAG = /^v\d+\.\d+\.\d+$/;
const BOOLEAN_FLAGS = new Set(["run-checks", "drill", "install-smoke", "verify-checksums", "npm", "tag-pushed", "help"]);

const results = [];
let reportContext = {};

function printUsage() {
	console.log(`Usage:
  node scripts/verify-release.mjs pre-tag [options]
  node scripts/verify-release.mjs post-publish [options]

pre-tag options:
  --version <x.y.z>     Candidate version (default: packages/ai/package.json)
  --approval <ref>      Board approval comment URL or id (required unless --drill)
  --run-checks          Run npm run check and ./test.sh
  --since-tag <tag>     Diff base for changelog coverage (default: latest tag)
  --tag-pushed          Tag-push context: the tag is already on origin and must point at HEAD
  --drill               Downgrade release-only gates to warnings for a dry run
  --root <path>         Repo root (default: current directory)
  --report <path>       Write a Markdown report

post-publish options:
  --tag <vX.Y.Z>        Released tag (required)
  --repo <owner/repo>   GitHub repo (default: ${DEFAULT_REPO})
  --install-ref <ref>   Ref hosting install-a-coder.sh (default: ${DEFAULT_INSTALL_REF})
  --install-smoke       Download and run the installer into a temp directory
  --verify-checksums    Download CLI archives and compare SHA256SUMS
  --npm                 Check npm registry versions (only when npm publish was enabled)
  --report <path>       Write a Markdown report
`);
}

function parseArgs(argv) {
	const [command, ...rest] = argv;
	if (!command || command === "--help" || command === "help") {
		printUsage();
		return { command: "help" };
	}

	const options = { command };
	for (let i = 0; i < rest.length; i++) {
		const arg = rest[i];
		if (!arg.startsWith("--")) throw new Error(`Unexpected argument: ${arg}`);
		const key = arg.slice(2);
		if (VALUE_FLAGS.has(key)) {
			const value = rest[++i];
			if (value === undefined || value.startsWith("--")) throw new Error(`Missing value for ${arg}`);
			options[toCamel(key)] = value;
			continue;
		}
		if (BOOLEAN_FLAGS.has(key)) {
			options[toCamel(key)] = true;
			continue;
		}
		throw new Error(`Unknown option: ${arg}`);
	}
	return options;
}

function toCamel(value) {
	return value.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
}

function record(level, id, message) {
	const entry = { level, id, message };
	results.push(entry);
	console.log(`${level.padEnd(6)} ${id.padEnd(28)} ${message}`);
}

/**
 * The release-branch gate. Releases are cut from `feat/desktop-unified-release`
 * and push that branch; `main` is upstream-only and a detached HEAD has no
 * branch to push. Callers exit non-zero on `ok: false` before bumping anything.
 */
export function assertReleaseBranch(branch) {
	const name = typeof branch === "string" ? branch.trim() : "";
	if (name === RELEASE_BRANCH) {
		return { ok: true, message: `release branch ${RELEASE_BRANCH}` };
	}
	if (name === UPSTREAM_BRANCH) {
		return { ok: false, message: `main is upstream-only; releases are cut from ${RELEASE_BRANCH}` };
	}
	if (name === "") {
		return { ok: false, message: `detached HEAD; releases are cut from ${RELEASE_BRANCH}` };
	}
	return { ok: false, message: `${name} is not the release branch; releases are cut from ${RELEASE_BRANCH}` };
}

function readJson(file) {
	return JSON.parse(readFileSync(file, "utf8"));
}

function git(root, args, options = {}) {
	return spawnSync("git", args, { cwd: root, encoding: "utf8", ...options });
}

function normalizeVersion(value) {
	return String(value).replace(/^v/, "");
}

/** The GitHub token from the environment, if any. Never logged. */
export function githubToken(env = process.env) {
	return env.GH_TOKEN || env.GITHUB_TOKEN || "";
}

/**
 * Authorization header for a GitHub API request. Only api.github.com gets the
 * token: the npm registry and raw.githubusercontent.com must never see it.
 */
export function authHeaders(url, env = process.env) {
	const token = githubToken(env);
	if (!token) return {};
	let host;
	try {
		host = new URL(url).hostname;
	} catch {
		return {};
	}
	return host === "api.github.com" ? { Authorization: `Bearer ${token}` } : {};
}

export function compareVersions(a, b) {
	const left = normalizeVersion(a).split(".").map((part) => Number(part) || 0);
	const right = normalizeVersion(b).split(".").map((part) => Number(part) || 0);
	for (let i = 0; i < 3; i++) {
		const diff = (left[i] || 0) - (right[i] || 0);
		if (diff !== 0) return diff;
	}
	return 0;
}

/** Highest published CLI release tag (vX.Y.Z), ignoring desktop-only and non-semver tags. */
export function highestCliReleaseTag(releases) {
	let highest = null;
	for (const release of Array.isArray(releases) ? releases : []) {
		if (!release || release.draft === true) continue;
		const tag = typeof release.tag_name === "string" ? release.tag_name : "";
		if (!CLI_RELEASE_TAG.test(tag)) continue;
		if (highest === null || compareVersions(tag, highest) > 0) highest = tag;
	}
	return highest;
}

/** Result of the tag-naming gate: a desktop-v<version> release already claimed the number. */
export function evaluateTagNaming({ version, desktopReleaseExists, drill = false }) {
	if (!desktopReleaseExists) {
		return { level: "PASS", message: `no desktop-v${version} release; v${version} is unused` };
	}
	return {
		level: drill ? "WARN" : "FAIL",
		message: `desktop-v${version} already released that version; bump the version instead of tagging v${version}`,
	};
}

/** Result of the tag-pushed gate: origin carries the tag and it points at HEAD. */
export function evaluateTagPushed({ head, remoteTagSha, drill = false }) {
	if (!remoteTagSha) {
		return { level: drill ? "WARN" : "FAIL", message: `tag is not on origin (HEAD ${head.slice(0, 7)})` };
	}
	if (remoteTagSha !== head) {
		return {
			level: drill ? "WARN" : "FAIL",
			message: `origin tag points at ${remoteTagSha.slice(0, 7)}, HEAD is ${head.slice(0, 7)}`,
		};
	}
	return { level: "PASS", message: `origin tag points at HEAD (${head.slice(0, 7)})` };
}

function extractSection(markdown, heading) {
	const lines = markdown.split(/\r?\n/);
	const prefix = `## [${heading}]`;
	const start = lines.findIndex((line) => {
		const trimmed = line.trim();
		return trimmed === prefix || trimmed.startsWith(`${prefix} `);
	});
	if (start === -1) return null;
	const body = [];
	for (let i = start + 1; i < lines.length; i++) {
		if (/^##\s+\[/.test(lines[i])) break;
		body.push(lines[i]);
	}
	return body.join("\n");
}

function countEntryLines(section) {
	return section.split(/\r?\n/).filter((line) => /^\s*[-*]\s+\S/.test(line)).length;
}

export function parseUnreleased(markdown) {
	const section = extractSection(markdown, "Unreleased");
	return { present: section !== null, entries: section === null ? 0 : countEntryLines(section) };
}

export function parseReleaseSection(markdown, version) {
	const section = extractSection(markdown, version);
	return { present: section !== null, entries: section === null ? 0 : countEntryLines(section) };
}

export function changedSourcePackages(files) {
	const packages = new Set();
	for (const file of files) {
		const match = file.match(/^packages\/([^/]+)\/(.+)$/);
		if (match && match[2].startsWith("src/")) packages.add(`packages/${match[1]}`);
		if (file.startsWith("desktop-app/src/") || file.startsWith("desktop-app/src-tauri/src/")) packages.add("desktop-app");
	}
	return [...packages];
}

function signatureLooksValid(signature) {
	if (typeof signature !== "string" || signature.trim() === "") return false;
	try {
		const decoded = Buffer.from(signature, "base64").toString("utf8");
		return decoded.startsWith("untrusted comment:");
	} catch {
		return false;
	}
}

function assetNameFromUrl(url) {
	try {
		const pathname = new URL(url).pathname;
		return decodeURIComponent(pathname.slice(pathname.lastIndexOf("/") + 1));
	} catch {
		return null;
	}
}

export function validateLatestManifest(manifest, { version, tag, repo, assetNames }) {
	const errors = [];
	const warnings = [];

	if (!manifest || typeof manifest !== "object") {
		return { errors: ["latest.json is not an object"], warnings };
	}
	if (manifest.version !== version) {
		errors.push(`version is ${JSON.stringify(manifest.version)}, expected ${version}`);
	}
	if (typeof manifest.notes !== "string" || manifest.notes.trim() === `A-Coder Desktop ${version}`) {
		errors.push("notes is the placeholder one-liner");
	} else if (manifest.notes.trim().length < 40) {
		errors.push("notes is empty or shorter than 40 characters");
	} else if (manifest.notes.trim().length < 200) {
		warnings.push("notes is shorter than 200 characters; confirm it is the real release body");
	}
	if (Number.isNaN(Date.parse(manifest.pub_date))) {
		errors.push(`pub_date is not a valid date: ${JSON.stringify(manifest.pub_date)}`);
	}

	const platforms = manifest.platforms;
	if (!platforms || typeof platforms !== "object") {
		errors.push("platforms is missing");
		return { errors, warnings };
	}

	const base = `https://github.com/${repo}/releases/download/${tag}/`;
	for (const key of DESKTOP_UPDATER_PLATFORMS) {
		if (!platforms[key]) {
			errors.push(`platform ${key} is missing`);
			continue;
		}
		const entry = platforms[key];
		if (!signatureLooksValid(entry.signature)) {
			errors.push(`platform ${key} signature is not a base64 minisign signature`);
		}
		if (typeof entry.url !== "string" || !entry.url.startsWith(base)) {
			errors.push(`platform ${key} url does not point at ${tag}`);
			continue;
		}
		const asset = assetNameFromUrl(entry.url);
		if (!asset || !assetNames.has(asset)) {
			errors.push(`platform ${key} url names ${JSON.stringify(asset)}, which is not a release asset`);
		}
	}
	for (const key of Object.keys(platforms)) {
		if (!DESKTOP_UPDATER_PLATFORMS.includes(key)) warnings.push(`unexpected platform key ${key}`);
	}

	return { errors, warnings };
}

async function request(url, { method = "GET", headers = {} } = {}) {
	return fetch(url, {
		method,
		redirect: "follow",
		// Bearer auth for api.github.com only. Unauthenticated REST calls are
		// limited to 60/hour per IP, and a 403 there downgrades the tag-naming
		// and version-newer gates to WARN.
		headers: { "User-Agent": USER_AGENT, ...authHeaders(url), ...headers },
		signal: AbortSignal.timeout(30_000),
	});
}

function apiFailureDetail(message) {
	if (githubToken()) return message;
	return `${message} (no GH_TOKEN/GITHUB_TOKEN set; unauthenticated api.github.com calls are rate limited)`;
}

async function fetchJson(url) {
	const response = await request(url, { headers: { Accept: "application/vnd.github+json" } });
	if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
	return response.json();
}

async function fetchText(url) {
	const response = await request(url);
	if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
	return response.text();
}

/**
 * The `version` in a Cargo `[package]` table, or null when there is none.
 * Cargo writes Cargo.toml and Cargo.lock, but a release bump has to rewrite
 * both: v0.81.0 tagged a Cargo.lock that still said 0.80.237 while Cargo.toml
 * said 0.81.0, and `cargo metadata --locked` failed on the release tip.
 */
export function readCargoTomlPackageVersion(content) {
	const section = content.match(/\[package\][^\[]*/)?.[0];
	return section?.match(/^version\s*=\s*"([^"]*)"/m)?.[1] ?? null;
}

/**
 * The root package's `version` inside a Cargo.lock: the `[[package]]` table
 * whose `name` is `packageName`. Resolved dependencies are never consulted, so
 * a dependency version can never be mistaken for the crate's own.
 */
export function readCargoLockPackageVersion(content, packageName) {
	const lines = content.split("\n");
	for (let index = 0; index < lines.length; index += 1) {
		if (lines[index].trim() !== "[[package]]") continue;
		if (lines[index + 1]?.trim() !== `name = "${packageName}"`) continue;
		return lines[index + 2]?.match(/^version\s*=\s*"([^"]*)"/)?.[1] ?? null;
	}
	return null;
}

function readWorkspaceVersions(root) {
	const versions = [];
	const packagesDir = path.join(root, "packages");
	for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const file = path.join(packagesDir, entry.name, "package.json");
		if (!existsSync(file)) continue;
		versions.push({ path: `packages/${entry.name}/package.json`, version: readJson(file).version });
	}
	versions.push({ path: "desktop-app/package.json", version: readJson(path.join(root, "desktop-app/package.json")).version });
	versions.push({
		path: "desktop-app/src-tauri/tauri.conf.json",
		version: readJson(path.join(root, "desktop-app/src-tauri/tauri.conf.json")).version,
	});
	versions.push({
		path: "packages/coding-agent/install-lock/package.json",
		version: readJson(path.join(root, "packages/coding-agent/install-lock/package.json")).version,
	});
	// The Rust manifest and its lockfile. A missing file or entry reads as null and
	// fails the lockstep check below rather than passing silently: this is the drift
	// that shipped in v0.81.0.
	for (const [relativePath, read] of [
		[DESKTOP_CARGO_MANIFEST, (content) => readCargoTomlPackageVersion(content)],
		[DESKTOP_CARGO_LOCK, (content) => readCargoLockPackageVersion(content, DESKTOP_CARGO_PACKAGE)],
	]) {
		const file = path.join(root, relativePath);
		versions.push({ path: relativePath, version: existsSync(file) ? read(readFileSync(file, "utf8")) : null });
	}
	return versions;
}

function changelogPaths(root) {
	const paths = new Set([
		...PUBLISH_PACKAGES.map((directory) => `${directory}/CHANGELOG.md`),
		"packages/durable/CHANGELOG.md",
		"packages/cloud/CHANGELOG.md",
		"packages/orchestrator/CHANGELOG.md",
		"desktop-app/src/CHANGELOG.md",
	]);
	// Every workspace package with a changelog is checked, including new
	// packages added after PUBLISH_PACKAGES was written (chord, env, codemode,
	// mcp, schema, ...); otherwise a changed package is reported as missing
	// even when its [Unreleased] section has entries.
	const packagesDir = path.join(root, "packages");
	if (existsSync(packagesDir)) {
		for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
			if (!entry.isDirectory()) continue;
			const file = `packages/${entry.name}/CHANGELOG.md`;
			if (existsSync(path.join(root, file))) paths.add(file);
		}
	}
	return [...paths].filter((file) => existsSync(path.join(root, file)));
}

function latestTag(root) {
	const result = git(root, ["describe", "--tags", "--abbrev=0", "--match", "v*", "HEAD"]);
	return result.status === 0 ? result.stdout.trim() : null;
}

async function runCommand(root, command, args) {
	const started = Date.now();
	const result = spawnSync(command, args, { cwd: root, stdio: "inherit", env: process.env });
	const seconds = Math.round((Date.now() - started) / 1000);
	return { status: result.status, seconds };
}

async function preTag(options) {
	const root = path.resolve(options.root ?? ".");
	const drill = options.drill === true;
	const version = normalizeVersion(options.version ?? readJson(path.join(root, "packages/ai/package.json")).version);
	const tag = `v${version}`;
	const branch = git(root, ["branch", "--show-current"]).stdout.trim();
	const commit = git(root, ["rev-parse", "--short", "HEAD"]).stdout.trim();
	const subject = git(root, ["log", "-1", "--pretty=%s"]).stdout.trim();
	reportContext = { mode: "pre-tag", root, branch, commit, subject, version, tag, approval: options.approval ?? "", drill, report: options.report };

	console.log(`\nPre-tag verification for ${tag} at ${commit}\n`);

	if (branch === DEFAULT_BRANCH) {
		record("PASS", "branch", branch);
	} else if (branch === "") {
		// CI checks out a tag as a detached HEAD. The tag commit must be contained
		// in the release branch on origin; a later branch commit must not block a
		// correct release, but a tag the branch never carried must.
		const contained = git(root, ["merge-base", "--is-ancestor", "HEAD", `origin/${DEFAULT_BRANCH}`]);
		if (contained.status === 0) {
			record("PASS", "branch", `detached at ${commit}, contained in origin/${DEFAULT_BRANCH}`);
		} else if (contained.status === 1) {
			record(drill ? "WARN" : "FAIL", "branch", `detached at ${commit}, not contained in origin/${DEFAULT_BRANCH}`);
		} else {
			record(drill ? "WARN" : "FAIL", "branch", `detached; could not compare with origin/${DEFAULT_BRANCH}: ${contained.stderr.trim()}`);
		}
	} else {
		record(drill ? "WARN" : "FAIL", "branch", `${branch || "(detached)"} is not ${DEFAULT_BRANCH}`);
	}

	const status = git(root, ["status", "--porcelain"]).stdout.trim();
	if (status === "") {
		record("PASS", "clean-tree", "working tree clean");
	} else {
		const summary = status.split("\n").slice(0, 6).join("; ");
		record(drill ? "WARN" : "FAIL", "clean-tree", `uncommitted changes: ${summary}`);
	}

	if (typeof options.approval === "string" && options.approval.trim() !== "") {
		record("PASS", "board-approval", options.approval.trim());
	} else {
		record(drill ? "WARN" : "FAIL", "board-approval", "no board approval reference on the task");
	}

	const versions = readWorkspaceVersions(root);
	const mismatches = versions.filter((entry) => normalizeVersion(entry.version) !== version);
	if (mismatches.length === 0) {
		record("PASS", "version-lockstep", `${versions.length} manifests at ${version}`);
	} else {
		const detail = mismatches.map((entry) => (entry.version === null ? `${entry.path} has no ${DESKTOP_CARGO_PACKAGE} version` : `${entry.path}=${entry.version}`)).join(", ");
		record("FAIL", "version-lockstep", `candidate ${version}; ${detail}`);
	}

	const localTag = git(root, ["rev-parse", "-q", "--verify", `refs/tags/${tag}`]);
	if (options.tagPushed === true) {
		// Tag-push context: the tag was just pushed to origin, so it exists by
		// design and must point at the commit this workflow is building.
		const head = git(root, ["rev-parse", "HEAD"]).stdout.trim();
		const remoteTags = git(root, ["ls-remote", "--tags", "origin", `refs/tags/${tag}`, `refs/tags/${tag}^{}`]);
		if (remoteTags.status !== 0) {
			record(drill ? "WARN" : "FAIL", "tag-pushed", `could not query origin: ${remoteTags.stderr.trim()}`);
		} else {
			// An annotated tag advertises both the tag object and the peeled
			// commit; compare the commit, or every annotated tag would mismatch.
			const refs = new Map(
				remoteTags.stdout
					.split("\n")
					.map((line) => line.trim())
					.filter(Boolean)
					.map((line) => {
						const [sha, ref] = line.split(/\s+/);
						return [ref, sha];
					}),
			);
			const remoteTagSha = refs.get(`refs/tags/${tag}^{}`) ?? refs.get(`refs/tags/${tag}`);
			const pushed = evaluateTagPushed({ head, remoteTagSha, drill });
			record(pushed.level, "tag-pushed", pushed.message);
		}
	} else {
		const remoteTags = git(root, ["ls-remote", "--tags", "origin", `refs/tags/${tag}`]);
		const remoteExists = remoteTags.status === 0 && remoteTags.stdout.trim() !== "";
		if (localTag.status === 0 || remoteExists) {
			record(drill ? "WARN" : "FAIL", "tag-unused", `${tag} already exists${remoteExists ? " on origin" : " locally"}`);
		} else if (remoteTags.status !== 0) {
			record(drill ? "WARN" : "FAIL", "tag-unused", `could not query origin: ${remoteTags.stderr.trim()}`);
		} else {
			record("PASS", "tag-unused", `${tag} does not exist locally or on origin`);
		}
	}

	const desktopTag = `desktop-v${version}`;
	try {
		const response = await request(`https://api.github.com/repos/${DEFAULT_REPO}/releases/tags/${encodeURIComponent(desktopTag)}`, {
			headers: { Accept: "application/vnd.github+json" },
		});
		if (response.status === 404) {
			const naming = evaluateTagNaming({ version, desktopReleaseExists: false });
			record(naming.level, "tag-naming", naming.message);
		} else if (!response.ok) {
			record("WARN", "tag-naming", apiFailureDetail(`could not check ${desktopTag}: HTTP ${response.status}`));
		} else {
			const naming = evaluateTagNaming({ version, desktopReleaseExists: true, drill });
			record(naming.level, "tag-naming", naming.message);
		}
	} catch (error) {
		record("WARN", "tag-naming", apiFailureDetail(`could not check ${desktopTag}: ${error.message}`));
	}

	try {
		// releases/latest can point at a desktop-only release, which is not a CLI
		// version. Resolve the highest published vX.Y.Z instead; when there is
		// none yet, that is a skip, not a parse failure.
		const releases = await fetchJson(`https://api.github.com/repos/${DEFAULT_REPO}/releases?per_page=30`);
		const publishedTag = highestCliReleaseTag(releases);
		if (!publishedTag) {
			record("SKIP", "version-newer", "no CLI release yet; nothing to compare against");
		} else {
			const publishedVersion = normalizeVersion(publishedTag);
			if (compareVersions(version, publishedVersion) > 0) {
				record("PASS", "version-newer", `${version} > published ${publishedVersion}`);
			} else {
				record(drill ? "WARN" : "FAIL", "version-newer", `${version} is not newer than published ${publishedVersion}`);
			}
		}
	} catch (error) {
		record("WARN", "version-newer", apiFailureDetail(`could not read published GitHub releases: ${error.message}`));
	}

	let sinceTag = options.sinceTag ?? latestTag(root);
	if (!options.sinceTag && sinceTag === tag) {
		// A tag-push checkout already sits on the candidate tag; diff from the
		// previous v* tag so changelog coverage sees this release's changes.
		const previous = git(root, ["describe", "--tags", "--abbrev=0", "--match", "v*", `${tag}^`]);
		sinceTag = previous.status === 0 ? previous.stdout.trim() : null;
	}
	const changed = [];
	if (sinceTag) {
		const diff = git(root, ["diff", "--name-only", `${sinceTag}..HEAD`]);
		if (diff.status === 0) changed.push(...diff.stdout.split("\n").filter(Boolean));
	}
	const changedPackages = changedSourcePackages(changed);
	const changelogs = new Map();
	const unreleased = new Map();
	for (const file of changelogPaths(root)) {
		const markdown = readFileSync(path.join(root, file), "utf8");
		changelogs.set(file, markdown);
		unreleased.set(file, parseUnreleased(markdown));
	}

	const missingEntries = [];
	for (const directory of changedPackages) {
		const file = directory === "desktop-app" ? "desktop-app/src/CHANGELOG.md" : `${directory}/CHANGELOG.md`;
		const unreleasedEntry = unreleased.get(file);
		const releaseEntry = changelogs.has(file) ? parseReleaseSection(changelogs.get(file), version) : null;
		const entry = unreleasedEntry?.present ? unreleasedEntry : releaseEntry;
		if (!entry || !entry.present || entry.entries === 0) missingEntries.push(file);
	}
	const emptyChangelogs = [...changelogs.entries()]
		.filter(([file, markdown]) => {
			const unreleasedEntry = unreleased.get(file);
			if (unreleasedEntry && unreleasedEntry.entries > 0) return false;
			return parseReleaseSection(markdown, version).entries === 0;
		})
		.map(([file]) => file);
	if (missingEntries.length === 0) {
		record("PASS", "changelog-coverage", `${changedPackages.length} changed source packages have entries (since ${sinceTag ?? "no tag"})`);
	} else {
		record(drill ? "WARN" : "FAIL", "changelog-coverage", `missing [Unreleased] entries: ${[...new Set(missingEntries)].join(", ")}`);
	}
	if (emptyChangelogs.length > 0) {
		record("WARN", "changelog-empty", `[Unreleased] has no entries: ${emptyChangelogs.join(", ")}`);
	}

	const notesFile = path.join(tmpdir(), `a-coder-release-notes-${version}-${Date.now()}.md`);
	const notes = await runCommand(root, process.execPath, [
		"scripts/release-notes.mjs",
		"generate",
		"--version",
		version,
		"--tag",
		tag,
		"--no-ai",
		"--out",
		notesFile,
	]);
	if (notes.status === 0 && existsSync(notesFile)) {
		const text = readFileSync(notesFile, "utf8").trim();
		if (text.length >= 100) {
			record("PASS", "release-notes", `${text.length} chars generated without the LLM`);
		} else {
			record("FAIL", "release-notes", `generated notes are only ${text.length} chars`);
		}
		rmSync(notesFile, { force: true });
	} else {
		record("FAIL", "release-notes", `release-notes.mjs exited ${notes.status}`);
	}

	if (options.runChecks) {
		for (const [id, command, args] of [
			["npm-run-check", "npm", ["run", "check"]],
			["test-suite", "./test.sh", []],
		]) {
			console.log(`\nRunning ${id}...`);
			const run = await runCommand(root, command, args);
			record(run.status === 0 ? "PASS" : "FAIL", id, run.status === 0 ? `passed in ${run.seconds}s` : `exited ${run.status} after ${run.seconds}s`);
		}
	} else {
		record("SKIP", "npm-run-check", "run manually: npm run check (or pass --run-checks)");
		record("SKIP", "test-suite", "run manually: ./test.sh (or pass --run-checks)");
	}

	return finish();
}

async function checkInstallSmoke(tag, version, installRef, repo) {
	if (process.platform === "win32") {
		record("SKIP", "install-smoke", "install-a-coder.sh is a bash script; run this check on macOS or Linux");
		return;
	}
	const scratch = mkdtempSync(path.join(tmpdir(), "a-coder-install-check-"));
	const scriptPath = path.join(scratch, "install-a-coder.sh");
	const installDir = path.join(scratch, "install");
	try {
		const url = `https://raw.githubusercontent.com/${repo}/${installRef}/install-a-coder.sh`;
		writeFileSync(scriptPath, await fetchText(url));
		const install = spawnSync("bash", [scriptPath, tag, "--dir", installDir, "--force", "--quiet", "--no-desktop"], {
			encoding: "utf8",
			timeout: 300_000,
		});
		if (install.status !== 0) {
			record("FAIL", "install-smoke", `installer exited ${install.status}: ${(install.stderr || install.stdout || "").trim().slice(-300)}`);
			return;
		}
		const bin = path.join(installDir, "bin", "a-coder");
		if (!existsSync(bin)) {
			record("FAIL", "install-smoke", `installer finished but ${bin} does not exist`);
			return;
		}
		const reported = spawnSync(bin, ["--version"], { encoding: "utf8", timeout: 30_000 });
		const actual = (reported.stdout || "").trim();
		if (reported.status !== 0) {
			record("FAIL", "install-smoke", `a-coder --version exited ${reported.status}`);
		} else if (normalizeVersion(actual) !== version) {
			record("FAIL", "install-smoke", `installed binary reports ${actual}; expected ${version}`);
		} else {
			record("PASS", "install-smoke", `pinned install reports ${actual}`);
		}
	} catch (error) {
		record("FAIL", "install-smoke", error.message);
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}

async function verifyChecksums(tag, repo) {
	const scratch = mkdtempSync(path.join(tmpdir(), "a-coder-checksums-"));
	try {
		const base = `https://github.com/${repo}/releases/download/${tag}`;
		const sums = await fetchText(`${base}/SHA256SUMS`);
		const entries = new Map();
		for (const line of sums.split("\n")) {
			const match = line.trim().match(/^([a-f0-9]{64})\s+\*?(.+)$/i);
			if (match) entries.set(match[2], match[1].toLowerCase());
		}
		const archives = CLI_ASSETS.filter((name) => /\.(tar\.gz|zip)$/.test(name));
		const missing = archives.filter((name) => !entries.has(name));
		if (missing.length > 0) {
			record("FAIL", "checksums", `SHA256SUMS is missing ${missing.join(", ")}`);
			return;
		}
		const failures = [];
		for (const name of archives) {
			const file = path.join(scratch, name);
			const response = await request(`${base}/${name}`);
			if (!response.ok || !response.body) {
				failures.push(`${name}: HTTP ${response.status}`);
				continue;
			}
			await pipeline(Readable.fromWeb(response.body), createWriteStream(file));
			const hash = createHash("sha256");
			await pipeline(createReadStream(file), hash);
			const actual = hash.digest("hex");
			if (actual !== entries.get(name)) failures.push(`${name}: hash mismatch`);
			rmSync(file, { force: true });
		}
		if (failures.length === 0) {
			record("PASS", "checksums", `${archives.length} archives match SHA256SUMS`);
		} else {
			record("FAIL", "checksums", failures.join("; "));
		}
	} catch (error) {
		record("FAIL", "checksums", error.message);
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}

async function postPublish(options) {
	if (!options.tag) throw new Error("post-publish requires --tag vX.Y.Z");
	const repo = options.repo ?? DEFAULT_REPO;
	const installRef = options.installRef ?? DEFAULT_INSTALL_REF;
	const tag = options.tag.startsWith("v") ? options.tag : `v${options.tag}`;
	const version = normalizeVersion(tag);
	const root = path.resolve(options.root ?? ".");
	reportContext = { mode: "post-publish", root, repo, tag, version, installRef, report: options.report };

	console.log(`\nPost-publish verification for ${tag} in ${repo}\n`);

	let release;
	try {
		release = await fetchJson(`https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`);
	} catch (error) {
		record("FAIL", "release-exists", error.message);
		return finish();
	}

	record(release.draft === false ? "PASS" : "FAIL", "release-published", release.draft === false ? "not a draft" : "release is still a draft");
	record(release.prerelease === false ? "PASS" : "FAIL", "release-stable", release.prerelease === false ? "not a prerelease" : "release is a prerelease");
	record(release.tag_name === tag ? "PASS" : "FAIL", "release-tag", `tag_name=${release.tag_name}`);
	if (typeof release.body === "string" && release.body.trim().length > 0) {
		record("PASS", "release-notes-body", `${release.body.trim().length} chars`);
	} else {
		record("FAIL", "release-notes-body", "release body is empty");
	}

	const assetNames = new Set((release.assets ?? []).map((asset) => asset.name));
	const missingCli = CLI_ASSETS.filter((name) => !assetNames.has(name));
	if (missingCli.length === 0) {
		record("PASS", "cli-assets", `all ${CLI_ASSETS.length} CLI assets present`);
	} else {
		record("FAIL", "cli-assets", `missing: ${missingCli.join(", ")}`);
	}

	for (const check of DESKTOP_ASSET_CHECKS) {
		const matches = [...assetNames].filter(check.test);
		if (matches.length > 0) {
			record("PASS", check.id, `${matches.length} asset(s)`);
		} else {
			record(check.required ? "FAIL" : "WARN", check.id, "no matching asset");
		}
	}

	let manifest = null;
	try {
		const response = await request(`https://github.com/${repo}/releases/download/${tag}/latest.json`);
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		manifest = JSON.parse(await response.text());
		const { errors, warnings } = validateLatestManifest(manifest, { version, tag, repo, assetNames });
		if (errors.length === 0) {
			record("PASS", "latest-manifest", `version ${manifest.version}; ${Object.keys(manifest.platforms).length} platforms; notes ${manifest.notes.length} chars`);
		} else {
			record("FAIL", "latest-manifest", errors.join("; "));
		}
		for (const warning of warnings) record("WARN", "latest-manifest", warning);
		if (typeof release.body === "string" && typeof manifest.notes === "string") {
			const body = release.body.trim();
			const notes = manifest.notes.trim();
			if (body === notes || body.startsWith(notes.replace(/\n\n…$/, "").slice(0, 1000)) || notes.startsWith(body.slice(0, 1000))) {
				record("PASS", "latest-notes-match", "manifest notes match the release body");
			} else {
				record("WARN", "latest-notes-match", "manifest notes and release body start differently");
			}
		}
	} catch (error) {
		record("FAIL", "latest-manifest", error.message);
	}

	if (manifest?.platforms) {
		const urls = DESKTOP_UPDATER_PLATFORMS.filter((key) => manifest.platforms[key]?.url).map((key) => ({
			key,
			url: manifest.platforms[key].url,
		}));
		await Promise.all(
			urls.map(async ({ key, url }) => {
				try {
					const response = await request(url, { method: "HEAD" });
					const size = Number(response.headers.get("content-length") || 0);
					if (!response.ok) {
						record("FAIL", `updater-url:${key}`, `HTTP ${response.status}`);
					} else if (size === 0) {
						record("WARN", `updater-url:${key}`, "HTTP 200 but no content-length");
					} else {
						record("PASS", `updater-url:${key}`, `HTTP 200 (${size} bytes)`);
					}
				} catch (error) {
					record("FAIL", `updater-url:${key}`, error.message);
				}
			}),
		);
	}

	try {
		const latest = await fetchJson(`https://api.github.com/repos/${repo}/releases/latest`);
		if (latest.tag_name !== tag) {
			const latestTag = typeof latest.tag_name === "string" ? latest.tag_name : "(unknown)";
			const reason = CLI_RELEASE_TAG.test(latestTag)
				? `latest release is ${latestTag}, not ${tag}`
				: `latest release is ${latestTag}, not a CLI release`;
			record("SKIP", "updater-endpoint", reason);
		} else {
			const endpointManifest = JSON.parse(await fetchText(`https://github.com/${repo}/releases/latest/download/latest.json`));
			const same = JSON.stringify(endpointManifest) === JSON.stringify(manifest);
			record(same ? "PASS" : "FAIL", "updater-endpoint", same ? "latest/download/latest.json matches the tag asset" : "latest/download/latest.json differs from the tag asset");
		}
	} catch (error) {
		record("FAIL", "updater-endpoint", error.message);
	}

	const installUrl = `https://raw.githubusercontent.com/${repo}/${installRef}/install-a-coder.sh`;
	try {
		const response = await request(installUrl);
		const body = response.ok ? await response.text() : "";
		if (!response.ok) {
			record("FAIL", "install-endpoint", `${installRef}: HTTP ${response.status}`);
		} else if (!body.includes(`REPO="${repo}"`)) {
			record("FAIL", "install-endpoint", `${installRef}: script does not target ${repo}`);
		} else {
			record("PASS", "install-endpoint", `${installRef}: HTTP 200`);
		}
	} catch (error) {
		record("FAIL", "install-endpoint", error.message);
	}

	// The default branch is the upstream tracking branch (main). The installer
	// deliberately does not live there: pushing it would break the fast-forward
	// from earendil-works/pi. Its absence is expected, not a defect, so record a
	// SKIP and leave the real install gate to install-endpoint above.
	try {
		const repoInfo = await fetchJson(`https://api.github.com/repos/${repo}`);
		const upstream = repoInfo.default_branch || UPSTREAM_BRANCH;
		record("SKIP", "install-upstream-branch", `${upstream} is the upstream tracking branch; installs use ${installRef}`);
	} catch (error) {
		record(
			"SKIP",
			"install-upstream-branch",
			`${UPSTREAM_BRANCH} is the upstream tracking branch; installs use ${installRef} (${error.message})`,
		);
	}

	if (options.installSmoke) {
		await checkInstallSmoke(tag, version, installRef, repo);
	} else {
		record("SKIP", "install-smoke", "pass --install-smoke to run a pinned install");
	}

	if (options.verifyChecksums) {
		await verifyChecksums(tag, repo);
	} else {
		record("SKIP", "checksums", "pass --verify-checksums to download and compare archives");
	}

	if (options.npm) {
		for (const directory of PUBLISH_PACKAGES) {
			const name = readJson(path.join(root, directory, "package.json")).name;
			try {
				const response = await request(`https://registry.npmjs.org/${encodeURIComponent(name)}/${version}`);
				record(response.ok ? "PASS" : "FAIL", `npm:${name}`, `HTTP ${response.status}`);
			} catch (error) {
				record("FAIL", `npm:${name}`, error.message);
			}
		}
	} else {
		record("SKIP", "npm-registry", "only when ENABLE_NPM_PUBLISH=true; pass --npm to check");
	}

	record(
		"MANUAL",
		"desktop-updater-modal",
		`open a ${version} desktop build (previous version), run the update check, expect ${version} and the release notes, attach a screenshot`,
	);

	return finish();
}

function writeReport(reportPath) {
	if (!reportPath) return;
	const failed = results.filter((entry) => entry.level === "FAIL").length;
	const lines = [
		"# Release verification report",
		"",
		`- Mode: ${reportContext.mode}`,
		`- Repo: ${reportContext.repo ?? "local checkout"}`,
		`- Branch: ${reportContext.branch ?? "-"}`,
		`- Commit: ${reportContext.commit ?? "-"}`,
		`- Tag: ${reportContext.tag ?? "-"}`,
		`- Version: ${reportContext.version ?? "-"}`,
		`- Approval: ${reportContext.approval && reportContext.approval !== "" ? reportContext.approval : "-"}`,
		`- Generated: ${new Date().toISOString()}`,
		`- Result: ${failed === 0 ? "PASS" : `FAIL (${failed})`}`,
		"",
		"| Check | Result | Detail |",
		"| --- | --- | --- |",
		...results.map((entry) => `| ${entry.id} | ${entry.level} | ${entry.message.replaceAll("|", "\\|").replaceAll("\n", "<br>")} |`),
		"",
	];
	const absolute = path.resolve(reportPath);
	mkdirSync(path.dirname(absolute), { recursive: true });
	writeFileSync(absolute, lines.join("\n"));
	console.log(`\nReport: ${absolute}`);
}

function finish() {
	const failed = results.filter((entry) => entry.level === "FAIL").length;
	const warnings = results.filter((entry) => entry.level === "WARN").length;
	console.log(`\n${failed === 0 ? "PASS" : "FAIL"}: ${results.length} checks recorded, ${failed} failed, ${warnings} warnings\n`);
	writeReport(reportContext.report);
	return failed === 0 ? 0 : 1;
}

async function main() {
	const options = parseArgs(process.argv.slice(2));
	if (options.command === "help") return 0;
	if (options.help) {
		printUsage();
		return 0;
	}
	if (options.command === "pre-tag") return preTag(options);
	if (options.command === "post-publish") return postPublish(options);
	printUsage();
	return 2;
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
	main()
		.then((code) => {
			process.exitCode = code;
		})
		.catch((error) => {
			console.error(`ERROR: ${error.message}`);
			process.exitCode = 2;
		});
}
