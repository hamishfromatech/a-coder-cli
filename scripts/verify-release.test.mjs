import assert from "node:assert/strict";
import test from "node:test";

import {
	assertReleaseBranch,
	authHeaders,
	changedSourcePackages,
	compareVersions,
	evaluateTagNaming,
	evaluateTagPushed,
	highestCliReleaseTag,
	parseReleaseSection,
	readCargoLockPackageVersion,
	readCargoTomlPackageVersion,
	parseUnreleased,
	RELEASE_BRANCH,
	validateLatestManifest,
} from "./verify-release.mjs";

const TAG = "v0.80.191";
const VERSION = "0.80.191";
const REPO = "hamishfromatech/a-coder-cli";

function manifest() {
	const signature = Buffer.from("untrusted comment: test signature\n").toString("base64");
	return {
		version: VERSION,
		notes: "A".repeat(240),
		pub_date: "2026-10-31T01:36:29.587Z",
		platforms: {
			"darwin-aarch64": { signature, url: `https://github.com/${REPO}/releases/download/${TAG}/A-Coder.Desktop.aarch64.app.tar.gz` },
			"darwin-x86_64": { signature, url: `https://github.com/${REPO}/releases/download/${TAG}/A-Coder.Desktop.x86_64.app.tar.gz` },
			"linux-x86_64": { signature, url: `https://github.com/${REPO}/releases/download/${TAG}/A-Coder.Desktop_0.80.191_amd64.AppImage` },
			"windows-x86_64": { signature, url: `https://github.com/${REPO}/releases/download/${TAG}/A-Coder.Desktop_0.80.191_x64-setup.exe` },
		},
	};
}

function assetNames() {
	return new Set([
		"A-Coder.Desktop.aarch64.app.tar.gz",
		"A-Coder.Desktop.x86_64.app.tar.gz",
		"A-Coder.Desktop_0.80.191_amd64.AppImage",
		"A-Coder.Desktop_0.80.191_x64-setup.exe",
	]);
}

test("assertReleaseBranch accepts the release branch only", () => {
	assert.equal(RELEASE_BRANCH, "feat/desktop-unified-release");
	const accepted = assertReleaseBranch(RELEASE_BRANCH);
	assert.equal(accepted.ok, true);
	assert.match(accepted.message, /feat\/desktop-unified-release/);
});

test("assertReleaseBranch refuses main as upstream-only", () => {
	const refused = assertReleaseBranch("main");
	assert.equal(refused.ok, false);
	assert.match(refused.message, /main is upstream-only/);
	assert.match(refused.message, /feat\/desktop-unified-release/);
});

test("assertReleaseBranch refuses a detached HEAD", () => {
	assert.equal(assertReleaseBranch("").ok, false);
	assert.match(assertReleaseBranch("").message, /detached HEAD/);
	assert.equal(assertReleaseBranch(undefined).ok, false);
});

test("assertReleaseBranch refuses any other working branch", () => {
	const refused = assertReleaseBranch("fix/release-main-guard");
	assert.equal(refused.ok, false);
	assert.match(refused.message, /fix\/release-main-guard is not the release branch/);
});

test("authHeaders sends a bearer token to api.github.com only", () => {
	const api = "https://api.github.com/repos/hamishfromatech/a-coder-cli/releases?per_page=30";
	assert.deepEqual(authHeaders(api, { GH_TOKEN: "ghs_example" }), { Authorization: "Bearer ghs_example" });
	assert.deepEqual(authHeaders(api, { GITHUB_TOKEN: "github_example" }), { Authorization: "Bearer github_example" });
	assert.deepEqual(authHeaders(api, { GH_TOKEN: "preferred", GITHUB_TOKEN: "fallback" }), { Authorization: "Bearer preferred" });
});

test("authHeaders omits Authorization without a token or for non-GitHub hosts", () => {
	const api = "https://api.github.com/repos/hamishfromatech/a-coder-cli/releases";
	assert.deepEqual(authHeaders(api, {}), {});
	assert.deepEqual(authHeaders(api, { GH_TOKEN: "", GITHUB_TOKEN: "" }), {});
	// The npm registry and release-asset hosts must never receive a GitHub token.
	assert.deepEqual(authHeaders("https://registry.npmjs.org/@mariozechner/pi", { GH_TOKEN: "ghs_example" }), {});
	assert.deepEqual(authHeaders("not a url", { GH_TOKEN: "ghs_example" }), {});
});

test("compareVersions orders release versions numerically", () => {
	assert.equal(compareVersions("0.80.191", "0.80.190"), 1);
	assert.equal(compareVersions("v0.80.190", "0.80.190"), 0);
	assert.equal(Math.sign(compareVersions("0.9.0", "0.80.0")), -1);
});

test("highestCliReleaseTag ignores desktop-only and non-semver tags", () => {
	const releases = [
		{ tag_name: "desktop-v0.80.217" },
		{ tag_name: "v0.80.216" },
		{ tag_name: "v0.80.214" },
		{ tag_name: "nightly" },
		{ tag_name: "v0.80.218-rc.1" },
		{ tag_name: "v0.80.210", draft: true },
	];
	assert.equal(highestCliReleaseTag(releases), "v0.80.216");
});

test("highestCliReleaseTag reports no CLI release when only desktop releases exist", () => {
	assert.equal(highestCliReleaseTag([{ tag_name: "desktop-v0.80.217" }]), null);
	assert.equal(highestCliReleaseTag([]), null);
});

test("evaluateTagNaming fails when a desktop release already claimed the version", () => {
	assert.equal(evaluateTagNaming({ version: "0.80.217", desktopReleaseExists: true }).level, "FAIL");
	assert.equal(evaluateTagNaming({ version: "0.80.217", desktopReleaseExists: true, drill: true }).level, "WARN");
	assert.equal(evaluateTagNaming({ version: "0.80.218", desktopReleaseExists: false }).level, "PASS");
});

test("evaluateTagPushed passes only when the origin tag points at HEAD", () => {
	const head = "a".repeat(40);
	assert.equal(evaluateTagPushed({ head, remoteTagSha: head }).level, "PASS");
	assert.equal(evaluateTagPushed({ head, remoteTagSha: "b".repeat(40) }).level, "FAIL");
	assert.equal(evaluateTagPushed({ head, remoteTagSha: undefined }).level, "FAIL");
	assert.equal(evaluateTagPushed({ head, remoteTagSha: "b".repeat(40), drill: true }).level, "WARN");
});

test("parseUnreleased counts only entries inside the Unreleased section", () => {
	const markdown = [
		"# Changelog",
		"",
		"## [Unreleased]",
		"",
		"### Fixed",
		"",
		"- one",
		"* two",
		"",
		"## [0.80.190] - 2026-10-31",
		"",
		"- released entry",
	].join("\n");
	assert.deepEqual(parseUnreleased(markdown), { present: true, entries: 2 });
});

test("parseUnreleased reports a missing section", () => {
	assert.deepEqual(parseUnreleased("# Changelog\n\n## [0.80.190]\n\n- done"), { present: false, entries: 0 });
});

test("parseReleaseSection accepts a dated release heading", () => {
	const markdown = [
		"# Changelog",
		"",
		"## [0.81.0] - 2026-12-26",
		"",
		"### Added",
		"",
		"- one",
		"- two",
		"",
		"## [0.80.190] - 2026-10-31",
		"",
		"- old",
	].join("\n");
	assert.deepEqual(parseReleaseSection(markdown, "0.81.0"), { present: true, entries: 2 });
	assert.deepEqual(parseReleaseSection(markdown, "0.82.0"), { present: false, entries: 0 });
});

test("changedSourcePackages maps source changes and ignores metadata", () => {
	const changed = changedSourcePackages([
		"packages/coding-agent/src/a.ts",
		"packages/coding-agent/package.json",
		"packages/coding-agent/CHANGELOG.md",
		"packages/ai/test/a.test.ts",
		"desktop-app/src/App.tsx",
		"desktop-app/src-tauri/src/lib.rs",
		"README.md",
	]);
	assert.deepEqual(changed.sort(), ["desktop-app", "packages/coding-agent"]);
});

// v0.81.0 shipped with Cargo.toml at 0.81.0 and Cargo.lock still at 0.80.237,
// so `cargo metadata --locked` failed on the release tip. These fixtures are the
// shape of that drift; the lockstep check has to read both sides.
const CARGO_TOML_DRIFTED = [
	"[package]",
	'name = "a-coder-desktop"',
	'version = "0.81.0"',
	'edition = "2021"',
	"",
	"[build-dependencies]",
	'tauri-build = { version = "2", features = [] }',
	"",
	"[dependencies.tauri]",
	'version = "2"',
	"",
].join("\n");

const CARGO_LOCK_DRIFTED = [
	"# This file is automatically @generated by Cargo.",
	"version = 3",
	"",
	'[[package]]',
	'name = "a-coder-desktop"',
	'version = "0.80.237"',
	"dependencies = [",
	' "base64 0.22.1",',
	"]",
	"",
	'[[package]]',
	'name = "base64"',
	'version = "0.22.1"',
	'source = "registry+https://github.com/rust-lang/crates.io-index"',
	"",
].join("\n");

test("readCargoTomlPackageVersion reads the [package] version, not a dependency's", () => {
	assert.equal(readCargoTomlPackageVersion(CARGO_TOML_DRIFTED), "0.81.0");
});

test("readCargoTomlPackageVersion returns null when no [package] version exists", () => {
	assert.equal(readCargoTomlPackageVersion('[dependencies]\nserde = "1"\n'), null);
	assert.equal(readCargoTomlPackageVersion(""), null);
});

test("readCargoLockPackageVersion reads the root package, not a dependency", () => {
	assert.equal(readCargoLockPackageVersion(CARGO_LOCK_DRIFTED, "a-coder-desktop"), "0.80.237");
	// The same name appearing on a registry dependency must not be mistaken for it.
	assert.equal(readCargoLockPackageVersion(CARGO_LOCK_DRIFTED, "base64"), "0.22.1");
});

test("readCargoLockPackageVersion returns null when the crate is absent", () => {
	assert.equal(readCargoLockPackageVersion(CARGO_LOCK_DRIFTED, "some-other-crate"), null);
	assert.equal(readCargoLockPackageVersion("", "a-coder-desktop"), null);
});

test("the v0.81.0 drift is visible to the lockstep check as two differing versions", () => {
	const manifest = readCargoTomlPackageVersion(CARGO_TOML_DRIFTED);
	const lock = readCargoLockPackageVersion(CARGO_LOCK_DRIFTED, "a-coder-desktop");
	assert.equal(manifest, "0.81.0");
	assert.equal(lock, "0.80.237");
	assert.notEqual(manifest, lock);
	// And a resynced lockfile agrees with the manifest.
	assert.equal(
		readCargoLockPackageVersion(CARGO_LOCK_DRIFTED.replace('version = "0.80.237"', 'version = "0.81.0"'), "a-coder-desktop"),
		manifest,
	);
});

test("validateLatestManifest accepts a complete manifest", () => {
	const result = validateLatestManifest(manifest(), { version: VERSION, tag: TAG, repo: REPO, assetNames: assetNames() });
	assert.deepEqual(result.errors, []);
	assert.deepEqual(result.warnings, []);
});

test("validateLatestManifest rejects a missing platform", () => {
	const value = manifest();
	delete value.platforms["linux-x86_64"];
	const result = validateLatestManifest(value, { version: VERSION, tag: TAG, repo: REPO, assetNames: assetNames() });
	assert.match(result.errors.join("; "), /platform linux-x86_64 is missing/);
});

test("validateLatestManifest rejects placeholder notes and wrong versions", () => {
	const value = manifest();
	value.version = "0.80.190";
	value.notes = `A-Coder Desktop ${VERSION}`;
	const result = validateLatestManifest(value, { version: VERSION, tag: TAG, repo: REPO, assetNames: assetNames() });
	assert.match(result.errors.join("; "), /version is "0.80.190"/);
	assert.match(result.errors.join("; "), /placeholder/);
});

test("validateLatestManifest rejects URLs whose asset is absent", () => {
	const value = manifest();
	value.platforms["darwin-aarch64"].url = `https://github.com/${REPO}/releases/download/${TAG}/missing.app.tar.gz`;
	const result = validateLatestManifest(value, { version: VERSION, tag: TAG, repo: REPO, assetNames: assetNames() });
	assert.match(result.errors.join("; "), /not a release asset/);
});

test("validateLatestManifest rejects a non-minisign signature", () => {
	const value = manifest();
	value.platforms["windows-x86_64"].signature = "not base64";
	const result = validateLatestManifest(value, { version: VERSION, tag: TAG, repo: REPO, assetNames: assetNames() });
	assert.match(result.errors.join("; "), /not a base64 minisign signature/);
});
