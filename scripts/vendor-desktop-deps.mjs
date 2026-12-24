#!/usr/bin/env node
/**
 * Stage the pinned runtime tools the desktop app shells out to.
 *
 * The engine is bundled separately (see stage-desktop-engine.mjs). What this
 * script adds is the non-Node toolchain the app assumes exists:
 *
 *   - git   Windows only, via MinGit. MinGit also carries the POSIX shell and
 *           coreutils the engine's bash tool needs, which is why it is one
 *           bundle instead of two downloads. macOS ships git with the Command
 *           Line Tools and Linux distros ship it in the base image, so neither
 *           is vendored (documented in AGENTS.md).
 *   - gh    every platform (single static binary), for the GitHub features.
 *   - python 3.12 (python-build-standalone, install_only) and uv everywhere, for
 *           app integrations and Python package management.
 *   - pi-env every platform: the remote execution daemon (built from
 *           `packages/env/daemon` at the manifest's pinned target triple) used
 *           by durable project runs with `daemon`/`ssh` environments. It lands
 *           under `deps/pi-env/bin/pi-env-<platform>-<arch>/pi-env`; the engine
 *           also finds the daemon staged inside the engine archive.
 *
 * Versions, URLs and SHA-256 digests live in
 * `desktop-app/src-tauri/deps-manifest.json`. Bump them deliberately, together
 * with the licence file under `resources/deps-licenses/`. A checksum mismatch
 * fails the build: never ship an artefact we did not pin.
 *
 * Output ($RESOURCE/bundle/deps/<platform>-<arch>/deps.tar.gz) is extracted by
 * src-tauri/src/deps.rs on first launch into ~/.a-coder/cli/lib/deps/.
 *
 * Usage:
 *   node scripts/vendor-desktop-deps.mjs [--platform darwin] [--arch arm64]
 *     [--source <dir>] [--dest <file>] [--no-download] [--require]
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const manifestPath = join(root, "desktop-app/src-tauri/deps-manifest.json");
const bundleDir = join(root, "desktop-app/src-tauri/resources/bundle");
const licensesSourceDir = join(root, "desktop-app/src-tauri/resources/deps-licenses");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));

// Business MCP servers are Python FastMCP servers vendored from a pinned
// commit. They are catalogue-only (seed: false): a fresh install pays nothing
// until the user adds one from App integrations.
const BUSINESS_MCP_REPO = "hamishfromatech/business-mcp-servers";
const BUSINESS_MCP_SHA = "7f282f5f0a0ee020933e14e05c2167c4498ae87e";
const businessDir = join(bundleDir, "business-mcp-servers");
const businessVersionFile = join(bundleDir, "business-mcp-servers.version");
// Directories that are not standalone `server.py` + `requirements.txt`
// catalogue servers. Reported on every run so they cannot disappear silently.
const BUSINESS_MCP_EXCLUDES = new Map([
	["career-manager", "pyproject package, no server.py or requirements.txt"],
	["kanban-mcp", "kanban_server.py + pyproject, no server.py or requirements.txt"],
	["document-signatures", "server.py but no requirements.txt"],
]);

function arg(name, fallback) {
	const index = process.argv.indexOf(name);
	return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const defaultPlatform =
	process.platform === "darwin" ? "darwin" : process.platform === "win32" ? "windows" : "linux";
const platform = arg("--platform", defaultPlatform);
const arch = arg("--arch", process.arch === "x64" ? "x64" : process.arch);
const key = `${platform}-${arch}`;
const dest = resolve(arg("--dest", join(bundleDir, "deps", key, "deps.tar.gz")));
const versionFile = resolve(dest, "..", "deps.version");
const explicitSource = arg("--source");
const allowDownload = !process.argv.includes("--no-download");
// CI must never publish a desktop installer without the vendored bundle;
// local source builds may fall back to system tools.
const required = process.argv.includes("--require") || process.env.CI === "true";
const tarCommand = process.platform === "win32" ? "C:\\Windows\\System32\\tar.exe" : "tar";

function log(message) {
	console.log(`[deps] ${message}`);
}

/** Always fatal: a bad pin must never produce a silently unverified bundle. */
function fatal(message) {
	rmSync(dest, { force: true });
	rmSync(versionFile, { force: true });
	console.error(`[deps] ${message}`);
	process.exit(1);
}

function fail(message) {
	rmSync(dest, { force: true });
	rmSync(versionFile, { force: true });
	if (required) fatal(message);
	console.warn(`[deps] ${message} (desktop will fall back to system PATH)`);
	process.exit(0);
}

/** Tools to vendor for this platform. Git is Windows-only by design. */
function toolsForPlatform() {
	const tools = [];
	if (platform === "windows") tools.push("git");
	tools.push("gh", "python", "uv", "pi-env");
	return tools;
}

/**
 * Stage the pi-env execution daemon for this platform: reuse a matching cargo
 * build or build it from `packages/env/daemon` at the manifest's target triple.
 * `--pi-env-daemon <path>` supplies a prebuilt binary (e.g. for tests or a
 * cross-compiled daemon).
 */
function stagePiEnvDaemon(staging, entry) {
	if (!entry?.target) throw new Error(`manifest has no pi-env target for ${key}`);
	const exe = platform === "windows" ? "pi-env.exe" : "pi-env";
	const dest = join(staging, "pi-env", "bin", `pi-env-${platform}-${arch}`, exe);
	mkdirSync(join(dest, ".."), { recursive: true });
	const supplied = arg("--pi-env-daemon");
	let binary = supplied ? resolve(supplied) : join(root, "packages/env/daemon/target", entry.target, "release", exe);
	if (!supplied && !existsSync(binary)) {
		const env = { ...process.env };
		if (platform === "windows") env.RUSTFLAGS = `${env.RUSTFLAGS ?? ""} -C target-feature=+crt-static`.trim();
		log(`building pi-env daemon (${entry.target})…`);
		const cargo = spawnSync("cargo", ["build", "--release", "--locked", "--target", entry.target], {
			cwd: join(root, "packages/env/daemon"),
			stdio: "inherit",
			env,
			shell: process.platform === "win32",
		});
		if (cargo.error?.code === "ENOENT") {
			throw new Error("cargo is required to build the pi-env daemon (https://rustup.rs)");
		}
		if (cargo.error) throw cargo.error;
		if (cargo.status !== 0) throw new Error(`cargo build failed with status ${cargo.status}`);
	}
	if (!existsSync(binary)) throw new Error(`pi-env daemon binary not found: ${binary}`);
	copyFileSync(binary, dest);
	if (platform !== "windows") chmodSync(dest, 0o755);
	if (platform === "darwin") {
		// Guard against macOS arm64 refusing an unsigned binary after extraction.
		const sign = spawnSync("codesign", ["--force", "--sign", "-", dest], { stdio: "pipe" });
		if (sign.status !== 0) log(`codesign for the staged pi-env daemon failed; leaving it unsigned`);
	}
	log(`staged pi-env daemon (${entry.target}) -> pi-env/bin/pi-env-${platform}-${arch}/${exe}`);
}

function platformEntry(tool, name) {
	return manifest.tools?.[name]?.platforms?.[tool];
}

function sha256(file) {
	return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function extract(archive, target, format) {
	mkdirSync(target, { recursive: true });
	if (format === "tar.gz") {
		execFileSync(tarCommand, ["-xzf", archive, "-C", target, "--strip-components=1"], {
			stdio: "inherit",
		});
		return;
	}
	if (process.platform === "win32") {
		// Git Bash's GNU tar misreads D:\ paths and cannot read zips; Windows
		// ships bsdtar at System32\tar.exe.
		execFileSync(tarCommand, ["-xf", archive, "-C", target], { stdio: "inherit" });
	} else {
		execFileSync("unzip", ["-q", archive, "-d", target], { stdio: "inherit" });
	}
}

function flattenSingleDir(dir) {
	const entries = readdirSync(dir);
	if (entries.length !== 1) return;
	const wrapped = join(dir, entries[0]);
	if (!statSync(wrapped).isDirectory()) return;
	for (const entry of readdirSync(wrapped)) {
		renameSync(join(wrapped, entry), join(dir, entry));
	}
	rmSync(wrapped, { recursive: true, force: true });
}

/**
 * MinGit ships bash as `usr/bin/sh.exe`; it has no `bash.exe`. The engine looks
 * for `bash.exe` explicitly (utils/shell.ts), so create one from the same
 * binary. bash decides its personality from argv[0], so this is bash in bash
 * mode, not POSIX sh mode.
 */
function ensureMinGitBash(gitDir) {
	const sh = join(gitDir, "usr", "bin", "sh.exe");
	const bash = join(gitDir, "usr", "bin", "bash.exe");
	if (!existsSync(sh)) fatal("MinGit bundle has no usr/bin/sh.exe; cannot provide bash.exe");
	if (!existsSync(bash)) {
		copyFileSync(sh, bash);
		log("created usr/bin/bash.exe from MinGit's sh.exe (bash in bash mode)");
	}
}

/**
 * The standalone Python archive must land whole. A half-extracted build has
 * python.exe but no Lib/ or DLLs/, and the failure looks like a code bug
 * (`ModuleNotFoundError: encodings`) rather than a packaging error.
 */
function ensurePythonLayout(pythonDir) {
	if (platform === "windows") {
		const exe = join(pythonDir, "python.exe");
		if (!existsSync(exe)) fatal("Python bundle has no python.exe");
		for (const required of ["Lib", "DLLs"]) {
			if (!existsSync(join(pythonDir, required))) {
				fatal(`Python bundle is missing ${required}/; the archive did not extract intact`);
			}
		}
		// The engine asks for python3 on every platform; the Windows standalone
		// build only ships python.exe. A same-directory copy keeps sys.prefix
		// resolution intact.
		const alias = join(pythonDir, "python3.exe");
		if (!existsSync(alias)) copyFileSync(exe, alias);
		return;
	}
	if (!existsSync(join(pythonDir, "bin", "python3"))) {
		fatal("Python bundle has no bin/python3; the archive did not extract intact");
	}
}

function ensureUvLayout(uvDir) {
	const exe = platform === "windows" ? "uv.exe" : "uv";
	if (!existsSync(join(uvDir, exe))) fatal(`uv bundle has no ${exe}`);
}

/** Windows standalone archives carry compiler PDBs (83 MB of a 153 MB
 *  python tree). Symbols are not needed at runtime; pruning them keeps the
 *  installer from shipping debug data. Everything the interpreter loads stays. */
function pruneWindowsDebugSymbols(dir) {
	if (platform !== "windows") return;
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) pruneWindowsDebugSymbols(path);
		else if (entry.name.toLowerCase().endsWith(".pdb")) rmSync(path, { force: true });
	}
}

function stageTool(name, stagingDir, entry, archivePath) {
	const toolDir = join(stagingDir, name);
	mkdirSync(toolDir, { recursive: true });
	if (name === "git") {
		extract(archivePath, toolDir, entry.format);
		ensureMinGitBash(toolDir);
		return;
	}
	if (name === "python") {
		// install_only wraps everything in `python/`; strip it so the runtime
		// lives at deps/python/{bin,python.exe} rather than deps/python/python/.
		extract(archivePath, toolDir, entry.format);
		pruneWindowsDebugSymbols(toolDir);
		ensurePythonLayout(toolDir);
		return;
	}
	if (name === "uv") {
		extract(archivePath, toolDir, entry.format);
		flattenSingleDir(toolDir);
		pruneWindowsDebugSymbols(toolDir);
		ensureUvLayout(toolDir);
		return;
	}
	// gh archives wrap `gh_<version>_<os>_<arch>/`; keep only bin/ so the
	// runtime path is deps/gh/bin/gh.
	const temp = mkdtempSync(join(tmpdir(), "a-coder-gh-"));
	try {
		extract(archivePath, temp, entry.format);
		flattenSingleDir(temp);
		cpSync(join(temp, "bin"), join(toolDir, "bin"), { recursive: true });
		const license = join(temp, "LICENSE");
		if (existsSync(license)) copyFileSync(license, join(toolDir, "LICENSE"));
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
}

function stageLicenses(tools, business) {
	const licenseDir = join(bundleDir, "deps", "licenses");
	rmSync(licenseDir, { recursive: true, force: true });
	const lines = [
		"# Third-party notices",
		"",
		"A-Coder Desktop bundles the following tools so it works on a machine",
		"without git, a POSIX shell, the GitHub CLI, Python, or uv preinstalled.",
		"",
	];
	for (const name of tools) {
		const tool = manifest.tools[name];
		const sources = [tool.license.file, ...(tool.license.additionalFiles ?? [])];
		const relative = [];
		for (const file of sources) {
			if (!existsSync(join(root, file))) fatal(`missing licence file for ${name}: ${file}`);
			const base = file.split("/").pop();
			const target = join(licenseDir, name, base);
			mkdirSync(join(licenseDir, name), { recursive: true });
			copyFileSync(join(root, file), target);
			relative.push(`licenses/${name}/${base}`);
		}
		lines.push(`## ${name} ${tool.version} (${tool.license.spdx})`);
		lines.push("");
		lines.push(`Full text: ${relative.join(", ")}`);
		lines.push("");
	}
	lines.push("## business-mcp-servers");
	lines.push("");
	if (business) {
		lines.push(`Pinned commit: ${business.sha}`);
		lines.push("");
		if (business.licence) {
			lines.push(
				`Full text: ../business-mcp-servers/${basename(business.licence)}`,
			);
		} else {
			lines.push("The upstream repository has no licence file at this commit.");
		}
	} else {
		lines.push("Not vendored in this build.");
	}
	lines.push("");
	writeFileSync(join(bundleDir, "deps", "THIRD_PARTY_NOTICES.md"), `${lines.join("\n")}\n`);
}

function expectedVersions(tools) {
	return tools
		.map((name) => `${name} ${manifest.tools[name]?.version ?? "?"}`)
		.join(", ");
}

function logBusiness(message) {
	console.log(`[business-mcp] ${message}`);
}

/** Local builds degrade to an empty catalogue; CI must fail rather than ship
 *  a catalogue whose paths do not exist. */
function businessUnavailable(message) {
	if (required) {
		console.error(`[business-mcp] ${message}`);
		process.exit(1);
	}
	console.warn(`[business-mcp] ${message} (business MCP catalogue will be empty at runtime)`);
	return null;
}

function isExcludedBusinessPath(name, isDirectory) {
	if (isDirectory && ["node_modules", "__pycache__", ".venv", ".git", "data"].includes(name)) {
		return true;
	}
	if (!isDirectory) {
		if (name.endsWith(".pyc")) return true;
		// Persisted server state must not ship. Today only kanban_data.json is
		// committed upstream, but the pattern covers the other servers' writes.
		if (/_data\.json$/i.test(name)) return true;
		if (/^(gatekeeper|security_scans|supplychain)\.json$/i.test(name)) return true;
		if (/\.(db|sqlite|sqlite3)$/i.test(name)) return true;
	}
	return false;
}

function copyBusinessServer(src, dest) {
	mkdirSync(dest, { recursive: true });
	for (const entry of readdirSync(src, { withFileTypes: true })) {
		if (isExcludedBusinessPath(entry.name, entry.isDirectory())) continue;
		const from = join(src, entry.name);
		const to = join(dest, entry.name);
		if (entry.isDirectory()) copyBusinessServer(from, to);
		else copyFileSync(from, to);
	}
}

/** Upstream requirements files are inconsistent: 17 say `pip install fastmcp`
 *  instead of a PEP 508 requirement, which `uv --with-requirements` rejects.
 *  Normalise only that obvious command form in the vendored copy. */
function normalizeRequirements(file) {
	const lines = readFileSync(file, "utf8").split(/\r?\n/);
	const normalized = lines.map((line) => {
		const match = /^(\s*)pip\s+install\s+(.+?)\s*$/i.exec(line);
		return match ? `${match[1]}${match[2]}` : line;
	});
	writeFileSync(file, normalized.join("\n"));
}

async function ensureBusinessServers() {
	const currentSha = existsSync(businessVersionFile)
		? readFileSync(businessVersionFile, "utf8").trim()
		: "";
	if (currentSha === BUSINESS_MCP_SHA && existsSync(businessDir)) {
		const count = readdirSync(businessDir, { withFileTypes: true }).filter((e) => e.isDirectory()).length;
		const licence = readdirSync(businessDir).find((name) => /^LICEN[CS]E/i.test(name));
		logBusiness(`already vendored ${BUSINESS_MCP_SHA.slice(0, 12)} (${count} servers)`);
		return { sha: BUSINESS_MCP_SHA, count, licence: licence ? join(businessDir, licence) : null };
	}

	const temp = mkdtempSync(join(tmpdir(), "a-coder-business-mcp-"));
	try {
		const archive = join(temp, "repo.tar.gz");
		const url = `https://codeload.github.com/${BUSINESS_MCP_REPO}/tar.gz/${BUSINESS_MCP_SHA}`;
		try {
			await download(url, archive);
		} catch (error) {
			return businessUnavailable(`could not download ${url}: ${error.message}`);
		}
		const extract = join(temp, "repo");
		mkdirSync(extract, { recursive: true });
		execFileSync(tarCommand, ["-xzf", archive, "-C", extract], { stdio: "inherit" });
		const roots = readdirSync(extract).filter((name) => !name.startsWith("."));
		if (roots.length !== 1) return businessUnavailable(`unexpected archive layout: ${roots.join(", ")}`);
		const repoRoot = join(extract, roots[0]);
		if (!roots[0].toLowerCase().includes(BUSINESS_MCP_SHA.slice(0, 7))) {
			logBusiness(`warning: archive root ${roots[0]} does not name the pinned commit`);
		}
		const serversRoot = join(repoRoot, "mcp-servers");
		if (!existsSync(serversRoot)) return businessUnavailable("archive has no mcp-servers/ directory");

		const names = readdirSync(serversRoot, { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.map((entry) => entry.name)
			.sort();
		const included = [];
		for (const name of names) {
			if (BUSINESS_MCP_EXCLUDES.has(name)) {
				logBusiness(`excluding ${name} (${BUSINESS_MCP_EXCLUDES.get(name)})`);
				continue;
			}
			const src = join(serversRoot, name);
			for (const requiredFile of ["server.py", "requirements.txt"]) {
				if (!existsSync(join(src, requiredFile))) {
					return businessUnavailable(
						`${name} has no ${requiredFile}; add it to BUSINESS_MCP_EXCLUDES if it is not a standalone server`,
					);
				}
			}
			included.push(name);
		}
		if (included.length === 0) return businessUnavailable("no standalone servers found");

		const staging = join(bundleDir, ".business-mcp-servers.staging");
		rmSync(staging, { recursive: true, force: true });
		mkdirSync(staging, { recursive: true });
		for (const name of included) {
			const target = join(staging, name);
			copyBusinessServer(join(serversRoot, name), target);
			normalizeRequirements(join(target, "requirements.txt"));
		}
		writeFileSync(join(staging, ".version"), `${BUSINESS_MCP_SHA}\n`);

		const licenceName = readdirSync(repoRoot).find((name) => /^LICEN[CS]E/i.test(name));
		if (licenceName) copyFileSync(join(repoRoot, licenceName), join(staging, licenceName));
		else {
			writeFileSync(
				join(staging, "NOTICE.md"),
				`# business-mcp-servers\n\nPinned commit: ${BUSINESS_MCP_SHA}\n\nThe upstream repository has no licence file at this commit.\n`,
			);
		}

		rmSync(businessDir, { recursive: true, force: true });
		renameSync(staging, businessDir);
		writeFileSync(businessVersionFile, `${BUSINESS_MCP_SHA}\n`);
		logBusiness(
			`vendored ${included.length} servers from ${BUSINESS_MCP_SHA.slice(0, 12)}` +
				(licenceName ? "" : " (no upstream licence file)"),
		);
		return {
			sha: BUSINESS_MCP_SHA,
			count: included.length,
			licence: licenceName ? join(businessDir, licenceName) : null,
		};
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
}

async function download(url, out) {
	log(`downloading ${url}`);
	const response = await fetch(url);
	if (!response.ok) throw new Error(`HTTP ${response.status}`);
	writeFileSync(out, Buffer.from(await response.arrayBuffer()));
}

async function main() {
	const tools = toolsForPlatform();
	const expected = expectedVersions(tools);
	const business = await ensureBusinessServers();
	if (
		!explicitSource &&
		existsSync(dest) &&
		existsSync(versionFile) &&
		readFileSync(versionFile, "utf8").trim() === expected
	) {
		stageLicenses(tools, business);
		log(`already staged ${expected} -> ${dest}`);
		return;
	}

	for (const name of tools) {
		if (!manifest.tools?.[name]) fatal(`manifest has no entry for ${name}`);
	}

	const staging = mkdtempSync(join(tmpdir(), "a-coder-deps-"));
	try {
		for (const name of tools) {
			if (!explicitSource && name === "pi-env") {
				try {
					stagePiEnvDaemon(staging, platformEntry(key, name));
				} catch (error) {
					fail(`could not vendor pi-env: ${error.message}`);
				}
				continue;
			}
			const entry = platformEntry(key, name);
			if (explicitSource) {
				const prepared = join(resolve(explicitSource), name);
				if (!existsSync(prepared)) fail(`${prepared} is missing`);
				cpSync(prepared, join(staging, name), { recursive: true });
				if (name === "git") ensureMinGitBash(join(staging, name));
				if (name === "python") {
					pruneWindowsDebugSymbols(join(staging, name));
					ensurePythonLayout(join(staging, name));
				}
				if (name === "uv") {
					pruneWindowsDebugSymbols(join(staging, name));
					ensureUvLayout(join(staging, name));
				}
				continue;
			}
			if (!entry) {
				fail(`no pinned ${name} artefact for ${key}`);
				continue;
			}
			const archive = join(staging, `.download-${name}-${entry.stage}`);
			try {
				if (!allowDownload) fail(`no local ${name} and downloads are disabled`);
				await download(entry.url, archive);
				const actual = sha256(archive);
				if (actual !== entry.sha256) {
					fatal(
						`checksum mismatch for ${name} ${key}\n  expected ${entry.sha256}\n  actual   ${actual}`,
					);
				}
				log(`verified ${name} ${manifest.tools[name].version} (${actual.slice(0, 12)}…)`);
				stageTool(name, staging, entry, archive);
				rmSync(archive, { force: true });
			} catch (error) {
				// Network/extraction trouble is recoverable for a local build:
				// fall back to system tools. CI passes --require (via CI=true) and
				// fails instead of shipping an incomplete installer.
				fail(`could not vendor ${name}: ${error.message}`);
			}
		}

		mkdirSync(resolve(dest, ".."), { recursive: true });
		rmSync(dest, { force: true });
		execFileSync(tarCommand, ["-czf", dest, "-C", staging, ...tools], { stdio: "inherit" });
		writeFileSync(versionFile, `${expected}\n`);
		stageLicenses(tools, business);
		log(`staged ${expected} -> ${dest}`);
		log(`size ${(statSync(dest).size / 1024 / 1024).toFixed(1)} MB`);
	} finally {
		rmSync(staging, { recursive: true, force: true });
	}
}

main().catch((error) => fatal(error.stack ?? String(error)));
