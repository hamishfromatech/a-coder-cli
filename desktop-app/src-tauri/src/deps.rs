//! Bundled runtime dependencies (git, the POSIX shell, the GitHub CLI, Python,
//! and uv).
//!
//! The desktop installer ships its own engine, but the engine shells out to
//! tools the machine may not have. On a fresh Windows machine there is no
//! `git` and no `bash`; on any machine there may be no `gh`. Rather than
//! telling a non-technical user to install Git for Windows, the app carries a
//! pinned bundle (see `scripts/vendor-desktop-deps.mjs`), stages it into
//! `~/.a-coder/cli/lib/deps/` on first launch, and resolves every lookup
//! **bundled first**, then the system PATH, then a friendly error.
//!
//! A user's broken Homebrew git must not break the app, so a bundled tool
//! always wins. The user's PATH is never mutated; instead every child process
//! gets a PATH with the bundled bin directories prepended (see
//! `cli::reconstructed_path`).

use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

pub const TOOL_GIT: &str = "git";
pub const TOOL_BASH: &str = "bash";
pub const TOOL_GH: &str = "gh";
pub const TOOL_PYTHON: &str = "python";
pub const TOOL_UV: &str = "uv";

/// What the user can do about a missing tool. Kept structured so the UI can
/// choose the right button instead of parsing prose.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum DepsFix {
	/// Re-stage the bundled archive (Windows bundle missing or corrupt).
	Restage,
	/// macOS: offer the one-click Command Line Tools install.
	XcodeCommandLineTools,
	/// Nothing the app can do automatically; show guidance only.
	Manual,
}

/// A missing tool, in user language. `Display` intentionally never mentions
/// PATH: a raw PATH error is not an acceptable primary message.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DependencyError {
	pub tool: String,
	pub title: String,
	pub summary: String,
	pub blocks: String,
	pub fix: DepsFix,
}

impl std::fmt::Display for DependencyError {
	fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
		write!(f, "{} {}", self.title, self.summary)
	}
}

impl std::error::Error for DependencyError {}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ToolSource {
	Bundled,
	System,
}

#[derive(Debug, Clone)]
pub struct ResolvedTool {
	pub program: PathBuf,
	pub source: ToolSource,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolStatus {
	pub id: String,
	pub label: String,
	/// Required for the feature set the user expects (git history, shell).
	pub required: bool,
	pub available: bool,
	pub source: Option<ToolSource>,
	pub version: Option<String>,
	/// True when this build carries a bundled copy for this platform.
	pub bundled: bool,
	/// User-facing description of what is unavailable without it.
	pub blocks: String,
	pub fix: Option<DepsFix>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DependencyReport {
	/// First launch: no prior state file. The one-time setup surface uses this.
	pub first_run: bool,
	pub staged: bool,
	pub tools: Vec<ToolStatus>,
}

pub fn deps_install_dir() -> PathBuf {
	crate::bootstrap::a_coder_dir()
		.join("cli")
		.join("lib")
		.join("deps")
}

/// Writable home for the vendored business MCP servers. They must live
/// outside the app bundle because each server persists JSON beside itself.
pub fn business_mcp_install_dir() -> PathBuf {
	crate::bootstrap::a_coder_dir()
		.join("cli")
		.join("lib")
		.join("business-mcp-servers")
}

fn deps_state_path() -> PathBuf {
	crate::bootstrap::a_coder_dir()
		.join("cli")
		.join("deps-state.json")
}

fn platform_key() -> String {
	let (platform, arch) = crate::bootstrap::platform_arch();
	format!("{platform}-{arch}")
}

/// The per-tool executable inside the staged bundle, if this build has one.
fn bundled_tool_path_in(root: &Path, tool: &str) -> Option<PathBuf> {
	let exe = if cfg!(windows) { ".exe" } else { "" };
	let candidate = match tool {
		TOOL_GIT => {
			if cfg!(windows) {
				root.join("git").join("cmd").join(format!("git{exe}"))
			} else {
				return None;
			}
		}
		TOOL_BASH => {
			if cfg!(windows) {
				root.join("git").join("usr").join("bin").join(format!("bash{exe}"))
			} else {
				return None;
			}
		}
		TOOL_GH => root.join("gh").join("bin").join(format!("gh{exe}")),
		TOOL_PYTHON => {
			if cfg!(windows) {
				let alias = root.join("python").join("python3.exe");
				if alias.is_file() {
					alias
				} else {
					root.join("python").join("python.exe")
				}
			} else {
				root.join("python").join("bin").join("python3")
			}
		}
		TOOL_UV => root.join("uv").join(format!("uv{exe}")),
		_ => return None,
	};
	candidate.is_file().then_some(candidate)
}

/// Directories to prepend to a child PATH so bundled tools win over the
/// user's own. Order matters: the first match on PATH wins.
pub fn bundled_path_dirs() -> Vec<PathBuf> {
	let root = deps_install_dir();
	let mut dirs = Vec::new();
	if cfg!(windows) {
		for rel in [
			"git/cmd",
			"git/usr/bin",
			"git/ucrt64/bin",
			"git/mingw64/bin",
		] {
			let dir = root.join(rel);
			if dir.is_dir() {
				dirs.push(dir);
			}
		}
	}
	let python_dir = if cfg!(windows) {
		root.join("python")
	} else {
		root.join("python").join("bin")
	};
	if python_dir.is_dir() {
		dirs.push(python_dir);
	}
	let uv_dir = root.join("uv");
	if uv_dir.is_dir() {
		dirs.push(uv_dir);
	}
	let gh_bin = root.join("gh").join("bin");
	if gh_bin.is_dir() {
		dirs.push(gh_bin);
	}
	dirs
}

/// Resolve a tool: bundled -> system -> actionable error.
///
/// `bundle_root` and `system_lookup` are parameters so the precedence rule can
/// be tested without a real install tree.
pub fn resolve_tool_in<F>(
	bundle_root: &Path,
	tool: &str,
	system_lookup: F,
) -> Result<ResolvedTool, DependencyError>
where
	F: Fn(&str) -> Option<PathBuf>,
{
	if let Some(program) = bundled_tool_path_in(bundle_root, tool) {
		return Ok(ResolvedTool {
			program,
			source: ToolSource::Bundled,
		});
	}
	if let Some(program) = system_lookup(tool) {
		return Ok(ResolvedTool {
			program,
			source: ToolSource::System,
		});
	}
	Err(missing_tool(tool))
}

fn system_lookup(tool: &str) -> Option<PathBuf> {
	// `bash` is `bash.exe` on Windows and `bash` elsewhere; `which` handles the
	// platform suffix when asked for the bare name.
	if tool == TOOL_BASH && cfg!(windows) {
		which::which("bash.exe").ok()
	} else {
		which::which(tool).ok()
	}
}

pub fn resolve_tool(tool: &str) -> Result<ResolvedTool, DependencyError> {
	resolve_tool_in(&deps_install_dir(), tool, system_lookup)
}

/// The bundled executable for `tool`, if this build staged one. Used to point
/// the engine at the bundled shell explicitly (its Windows lookup otherwise
/// prefers a system Git for Windows over PATH).
pub fn bundled_tool_path(tool: &str) -> Option<PathBuf> {
	bundled_tool_path_in(&deps_install_dir(), tool)
}

/// A `Command` for a resolved tool with the bundled PATH injected. Every
/// `Command::new("git")` / `Command::new("gh")` in `src-tauri` goes through
/// this so the bundle works without editing the user's shell profile.
pub fn command_for(tool: &str) -> Result<Command, DependencyError> {
	let resolved = resolve_tool(tool)?;
	let mut cmd = Command::new(&resolved.program);
	cmd.env("PATH", crate::cli::reconstructed_path());
	Ok(cmd)
}

fn missing_tool(tool: &str) -> DependencyError {
	match tool {
		TOOL_GIT => DependencyError {
			tool: TOOL_GIT.into(),
			title: "Git isn't available".into(),
			summary: "A-Coder needs Git to read and edit a project's history.".into(),
			blocks: "Editing a project's git history — viewing changes, committing, and switching branches.".into(),
			fix: if cfg!(target_os = "macos") {
				DepsFix::XcodeCommandLineTools
			} else if cfg!(windows) {
				DepsFix::Restage
			} else {
				DepsFix::Manual
			},
		},
		TOOL_BASH => DependencyError {
			tool: TOOL_BASH.into(),
			title: "The command shell isn't available".into(),
			summary: "A-Coder runs its commands through a small POSIX shell.".into(),
			blocks: "Running commands for you — builds, tests, and any task the assistant does in a terminal.".into(),
			fix: if cfg!(windows) {
				DepsFix::Restage
			} else {
				DepsFix::Manual
			},
		},
		TOOL_PYTHON => DependencyError {
			tool: TOOL_PYTHON.into(),
			title: "Python isn't available".into(),
			summary: "A-Coder uses a bundled Python runtime for app integrations that need it.".into(),
			blocks: "App integrations that need Python.".into(),
			fix: DepsFix::Restage,
		},
		TOOL_UV => DependencyError {
			tool: TOOL_UV.into(),
			title: "uv isn't available".into(),
			summary: "A-Coder uses uv to install Python packages for app integrations.".into(),
			blocks: "Installing Python packages for integrations.".into(),
			fix: DepsFix::Restage,
		},
		_ => DependencyError {
			tool: TOOL_GH.into(),
			title: "GitHub CLI isn't available".into(),
			summary: "Sharing a conversation as a GitHub gist needs the GitHub CLI.".into(),
			blocks: "Sharing a conversation as a GitHub gist.".into(),
			fix: DepsFix::Manual,
		},
	}
}

fn tool_label(tool: &str) -> &'static str {
	match tool {
		TOOL_GIT => "Git",
		TOOL_BASH => "Command shell",
		TOOL_PYTHON => "Python",
		TOOL_UV => "uv",
		_ => "GitHub CLI",
	}
}

fn tool_blocks(tool: &str) -> &'static str {
	match tool {
		TOOL_GIT => "Viewing changes, committing, and switching branches",
		TOOL_BASH => "Running commands for you",
		TOOL_PYTHON => "App integrations that need Python",
		TOOL_UV => "Installing Python packages for integrations",
		_ => "Sharing a conversation as a GitHub gist",
	}
}

fn is_required(tool: &str) -> bool {
	matches!(tool, TOOL_GIT | TOOL_BASH)
}

fn probe_version(path: &Path) -> Option<String> {
	let output = Command::new(path).arg("--version").output().ok()?;
	let text = String::from_utf8_lossy(&output.stdout);
	let line = text.lines().next()?.trim();
	if line.is_empty() {
		None
	} else {
		Some(line.chars().take(80).collect())
	}
}

fn tool_status(tool: &str, probe: bool) -> ToolStatus {
	let bundled = bundled_tool_path_in(&deps_install_dir(), tool).is_some();
	// Do not run `/usr/bin/git --version` on macOS when the Command Line Tools
	// are absent: the stub launches Apple's installer dialog. The missing-tool
	// path offers that install as an explicit click instead.
	let should_probe = probe && !(cfg!(target_os = "macos") && tool == TOOL_GIT);
	match resolve_tool(tool) {
		Ok(resolved) => ToolStatus {
			id: tool.into(),
			label: tool_label(tool).into(),
			required: is_required(tool),
			available: true,
			source: Some(resolved.source),
			version: should_probe
				.then(|| probe_version(&resolved.program))
				.flatten(),
			bundled,
			blocks: tool_blocks(tool).into(),
			fix: None,
		},
		Err(error) => ToolStatus {
			id: tool.into(),
			label: tool_label(tool).into(),
			required: is_required(tool),
			available: false,
			source: None,
			version: None,
			bundled,
			blocks: error.blocks,
			fix: Some(error.fix),
		},
	}
}

/// Tools this build is expected to provide for the current platform. macOS and
/// Linux rely on the OS/distro for git; Windows needs the bundle for both git
/// and the shell.
pub fn expected_tools() -> Vec<&'static str> {
	vec![TOOL_GIT, TOOL_BASH, TOOL_GH, TOOL_PYTHON, TOOL_UV]
}

fn state_exists() -> bool {
	deps_state_path().is_file()
}

fn write_state(report_staged: bool) {
	let path = deps_state_path();
	if let Some(parent) = path.parent() {
		let _ = std::fs::create_dir_all(parent);
	}
	let checked_at = std::time::SystemTime::now()
		.duration_since(std::time::UNIX_EPOCH)
		.map(|d| d.as_secs())
		.unwrap_or(0);
	let value = serde_json::json!({
		"checkedAt": checked_at,
		"staged": report_staged,
		"tools": expected_tools()
			.iter()
			.map(|tool| {
				let status = tool_status(tool, false);
				serde_json::json!({ "id": status.id, "available": status.available, "source": status.source })
			})
			.collect::<Vec<_>>(),
	});
	if let Ok(text) = serde_json::to_string_pretty(&value) {
		let _ = std::fs::write(path, text);
	}
}

pub fn bundled_deps_archive_in(resource_dir: &Path) -> Option<PathBuf> {
	let path = resource_dir
		.join("bundle")
		.join("deps")
		.join(platform_key())
		.join("deps.tar.gz");
	path.is_file().then_some(path)
}

fn expected_bundle_version_in(resource_dir: &Path) -> Option<String> {
	let path = resource_dir
		.join("bundle")
		.join("deps")
		.join(platform_key())
		.join("deps.version");
	std::fs::read_to_string(path).ok().map(|s| s.trim().to_string())
}

fn installed_bundle_version() -> Option<String> {
	std::fs::read_to_string(deps_install_dir().join(".version"))
		.ok()
		.map(|s| s.trim().to_string())
}

/// Extract the bundled dependency archive into `~/.a-coder/cli/lib/deps/` and
/// swap it in atomically. Returns true when it actually staged something.
pub fn stage_bundled_deps(app: &AppHandle, force: bool) -> Result<bool, String> {
	let resource_dir = app.path().resource_dir().map_err(|e| e.to_string())?;
	let Some(archive) = bundled_deps_archive_in(&resource_dir) else {
		// Source builds without a vendored bundle: nothing to stage. System
		// tools remain available; the boot surface reports what is missing.
		return Ok(false);
	};

	let expected = expected_bundle_version_in(&resource_dir);
	if !force {
		if let (Some(expected), Some(installed)) = (expected.as_deref(), installed_bundle_version()) {
			if expected == installed && deps_install_dir().is_dir() {
				return Ok(false);
			}
		}
	}

	let install_dir = deps_install_dir();
	let parent = install_dir
		.parent()
		.ok_or_else(|| "Invalid dependencies directory".to_string())?;
	std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;

	let staging = parent.join(format!(".deps.staging-{}", std::process::id()));
	let _ = std::fs::remove_dir_all(&staging);
	std::fs::create_dir_all(&staging).map_err(|e| e.to_string())?;

	emit_progress(app, "Checking what this app needs…");
	if let Err(error) = crate::bootstrap::extract_tar_gz(&archive, &staging, false) {
		let _ = std::fs::remove_dir_all(&staging);
		return Err(error);
	}

	// Clean stale backups, then swap the whole directory. The engine may still
	// hold a bundled bash/git open on Windows; the rename keeps the live tree
	// valid and the backup is removed on a later launch.
	if let Ok(entries) = std::fs::read_dir(parent) {
		for entry in entries.filter_map(|e| e.ok()) {
			let name = entry.file_name().to_string_lossy().into_owned();
			if name.starts_with(".deps.old-") {
				let _ = std::fs::remove_dir_all(entry.path());
			}
		}
	}

	let mut backup: Option<PathBuf> = None;
	if install_dir.exists() {
		let stamp = std::time::SystemTime::now()
			.duration_since(std::time::UNIX_EPOCH)
			.map(|d| d.as_millis())
			.unwrap_or(0);
		let backup_path = parent.join(format!(".deps.old-{}-{stamp}", std::process::id()));
		std::fs::rename(&install_dir, &backup_path).map_err(|e| {
			let _ = std::fs::remove_dir_all(&staging);
			format!("Could not update the bundled tools: {e}")
		})?;
		backup = Some(backup_path);
	}

	if let Err(error) = std::fs::rename(&staging, &install_dir) {
		if let Some(backup_path) = &backup {
			let _ = std::fs::rename(backup_path, &install_dir);
		}
		let _ = std::fs::remove_dir_all(&staging);
		return Err(format!("Could not put the bundled tools in place: {error}"));
	}
	if let Some(backup_path) = &backup {
		let _ = std::fs::remove_dir_all(backup_path);
	}

	if let Some(expected) = expected {
		let _ = std::fs::write(install_dir.join(".version"), expected);
	}
	Ok(true)
}

fn copy_dir_all(src: &Path, dest: &Path) -> Result<(), String> {
	std::fs::create_dir_all(dest).map_err(|e| e.to_string())?;
	for entry in std::fs::read_dir(src).map_err(|e| format!("read {}: {e}", src.display()))? {
		let entry = entry.map_err(|e| e.to_string())?;
		let from = entry.path();
		let to = dest.join(entry.file_name());
		if from.is_dir() {
			copy_dir_all(&from, &to)?;
		} else {
			std::fs::copy(&from, &to)
				.map_err(|e| format!("copy {} -> {}: {e}", from.display(), to.display()))?;
		}
	}
	Ok(())
}

/// Copy the vendored business MCP servers from the app resources into the
/// writable lib directory on first launch. They are small (Python sources),
/// so a direct tree copy is simpler than a platform archive.
pub fn stage_business_mcp_servers(app: &AppHandle, force: bool) -> Result<bool, String> {
	let resource_dir = app.path().resource_dir().map_err(|e| e.to_string())?;
	let src = resource_dir
		.join("bundle")
		.join("business-mcp-servers");
	if !src.is_dir() {
		return Ok(false);
	}
	let expected = std::fs::read_to_string(src.join(".version"))
		.map(|v| v.trim().to_string())
		.unwrap_or_default();
	let install_dir = business_mcp_install_dir();
	if !force && !expected.is_empty() && install_dir.is_dir() {
		let installed = std::fs::read_to_string(install_dir.join(".version"))
			.map(|v| v.trim().to_string())
			.unwrap_or_default();
		if installed == expected {
			return Ok(false);
		}
	}

	let parent = install_dir
		.parent()
		.ok_or_else(|| "Invalid business MCP directory".to_string())?;
	std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
	let staging = parent.join(format!(".business-mcp-servers.staging-{}", std::process::id()));
	let _ = std::fs::remove_dir_all(&staging);
	copy_dir_all(&src, &staging)?;

	if let Ok(entries) = std::fs::read_dir(parent) {
		for entry in entries.filter_map(|e| e.ok()) {
			let name = entry.file_name().to_string_lossy().into_owned();
			if name.starts_with(".business-mcp-servers.old-") {
				let _ = std::fs::remove_dir_all(entry.path());
			}
		}
	}
	let mut backup: Option<PathBuf> = None;
	if install_dir.exists() {
		let stamp = std::time::SystemTime::now()
			.duration_since(std::time::UNIX_EPOCH)
			.map(|d| d.as_millis())
			.unwrap_or(0);
		let backup_path = parent.join(format!(
			".business-mcp-servers.old-{}-{stamp}",
			std::process::id()
		));
		std::fs::rename(&install_dir, &backup_path).map_err(|e| {
			let _ = std::fs::remove_dir_all(&staging);
			format!("Could not update the business MCP servers: {e}")
		})?;
		backup = Some(backup_path);
	}
	if let Err(error) = std::fs::rename(&staging, &install_dir) {
		if let Some(backup_path) = &backup {
			let _ = std::fs::rename(backup_path, &install_dir);
		}
		let _ = std::fs::remove_dir_all(&staging);
		return Err(format!("Could not put the business MCP servers in place: {error}"));
	}
	if let Some(backup_path) = &backup {
		let _ = std::fs::remove_dir_all(backup_path);
	}
	Ok(true)
}

fn emit_progress(app: &AppHandle, message: &str) {
	let _ = app.emit(
		"deps://progress",
		serde_json::json!({ "message": message }),
	);
}

pub fn build_report(first_run: bool, staged: bool, probe: bool) -> DependencyReport {
	DependencyReport {
		first_run,
		staged,
		tools: expected_tools()
			.iter()
			.map(|tool| tool_status(tool, probe))
			.collect(),
	}
}

/// First-launch setup: stage the bundle (once per version), then report.
#[tauri::command]
pub async fn ensure_dependencies(app: AppHandle, force: Option<bool>) -> Result<DependencyReport, String> {
	let first_run = !state_exists();
	let force = force.unwrap_or(false);
	emit_progress(&app, "Checking what this app needs…");
	let staged_tools = stage_bundled_deps(&app, force)?;
	emit_progress(&app, "Preparing business integrations…");
	let staged_business = stage_business_mcp_servers(&app, force).unwrap_or_else(|error| {
		tracing::warn!("Could not stage business MCP servers: {}", error);
		false
	});
	let staged = staged_tools || staged_business;
	if staged {
		emit_progress(&app, "Bundled tools are ready.");
	}
	let probe = first_run || staged || force;
	let report = build_report(first_run, staged, probe);
	write_state(staged);
	Ok(report)
}

/// Read-only status, used by the boot-failure card and Settings.
#[tauri::command]
pub fn dependencies_status() -> DependencyReport {
	build_report(!state_exists(), false, true)
}

/// macOS recovery: start the Command Line Tools installer. The frontend polls
/// `dependencies_status` until git resolves, with a timeout and an escape.
#[tauri::command]
pub fn install_xcode_command_line_tools() -> Result<(), String> {
	#[cfg(target_os = "macos")]
	{
		Command::new("xcode-select")
			.arg("--install")
			.spawn()
			.map_err(|e| format!("Could not open the Command Line Tools installer: {e}"))?;
		Ok(())
	}
	#[cfg(not(target_os = "macos"))]
	{
		Err("Command Line Tools are only installable on macOS.".into())
	}
}

/// The bundled third-party notices (git GPLv2, gh MIT, Python PSF, uv
/// MIT/Apache-2.0). Read from the app resources so it always matches the
/// shipped bundle.
#[tauri::command]
pub fn dependencies_notices(app: AppHandle) -> Result<String, String> {
	let resource_dir = app.path().resource_dir().map_err(|e| e.to_string())?;
	let path = resource_dir
		.join("bundle")
		.join("deps")
		.join("THIRD_PARTY_NOTICES.md");
	std::fs::read_to_string(&path).map_err(|e| format!("Could not read third-party notices: {e}"))
}

/// Return the full licence text for a bundled tool. Tools with a dual licence
/// (uv is MIT OR Apache-2.0) carry more than one file; concatenate them so the
/// notices surface always shows everything that shipped.
#[tauri::command]
pub fn dependency_license(app: AppHandle, tool: String) -> Result<String, String> {
	let resource_dir = app.path().resource_dir().map_err(|e| e.to_string())?;
	let dir = resource_dir.join("bundle").join("deps").join("licenses").join(&tool);
	let mut files: Vec<PathBuf> = std::fs::read_dir(&dir)
		.map_err(|e| format!("No licence text is bundled for {tool}: {e}"))?
		.filter_map(|entry| entry.ok().map(|e| e.path()))
		.filter(|path| path.is_file())
		.collect();
	files.sort();
	if files.is_empty() {
		return Err(format!("No licence text is bundled for {tool}."));
	}
	let mut parts = Vec::new();
	for path in files {
		let text = std::fs::read_to_string(&path)
			.map_err(|e| format!("Could not read {}: {e}", path.display()))?;
		let name = path
			.file_name()
			.map(|name| name.to_string_lossy().into_owned())
			.unwrap_or_default();
		parts.push(format!("--- {name} ---\n\n{text}"));
	}
	Ok(parts.join("\n\n"))
}

#[cfg(test)]
mod tests {
	use super::*;
	use std::fs;
	use tempfile::tempdir;

	fn fake_bin(dir: &Path, name: &str) -> PathBuf {
		let path = dir.join(name);
		fs::write(&path, b"binary").unwrap();
		path
	}

	#[test]
	fn bundled_tool_wins_over_system_binary() {
		let bundle = tempdir().unwrap();
		let system = tempdir().unwrap();
		if cfg!(windows) {
			let cmd = bundle.path().join("git").join("cmd");
			fs::create_dir_all(&cmd).unwrap();
			fake_bin(&cmd, "git.exe");
		} else {
			let gh = bundle.path().join("gh").join("bin");
			fs::create_dir_all(&gh).unwrap();
			fake_bin(&gh, "gh");
		}
		let tool = if cfg!(windows) { TOOL_GIT } else { TOOL_GH };
		let system_bin = fake_bin(system.path(), if cfg!(windows) { "git.exe" } else { "gh" });

		let resolved = resolve_tool_in(bundle.path(), tool, |_| Some(system_bin.clone())).unwrap();
		assert_eq!(resolved.source, ToolSource::Bundled);
		assert!(resolved.program.starts_with(bundle.path()));
	}

	#[test]
	fn bundled_python_and_uv_win_over_system() {
		let bundle = tempdir().unwrap();
		let system = tempdir().unwrap();
		if cfg!(windows) {
			let python = bundle.path().join("python");
			fs::create_dir_all(&python).unwrap();
			fake_bin(&python, "python.exe");
			fake_bin(&python, "python3.exe");
			let uv = bundle.path().join("uv");
			fs::create_dir_all(&uv).unwrap();
			fake_bin(&uv, "uv.exe");
		} else {
			let python = bundle.path().join("python").join("bin");
			fs::create_dir_all(&python).unwrap();
			fake_bin(&python, "python3");
			let uv = bundle.path().join("uv");
			fs::create_dir_all(&uv).unwrap();
			fake_bin(&uv, "uv");
		}
		let system_bin = fake_bin(system.path(), if cfg!(windows) { "python.exe" } else { "python3" });
		for tool in [TOOL_PYTHON, TOOL_UV] {
			let resolved = resolve_tool_in(bundle.path(), tool, |_| Some(system_bin.clone())).unwrap();
			assert_eq!(resolved.source, ToolSource::Bundled);
			assert!(resolved.program.starts_with(bundle.path()));
		}
	}

	#[test]
	fn falls_back_to_system_tool() {
		let bundle = tempdir().unwrap();
		let system = tempdir().unwrap();
		let system_bin = fake_bin(system.path(), "git");
		let resolved = resolve_tool_in(bundle.path(), TOOL_GIT, |_| Some(system_bin.clone())).unwrap();
		assert_eq!(resolved.source, ToolSource::System);
		assert_eq!(resolved.program, system_bin);
	}

	#[test]
	fn missing_tool_is_actionable_not_a_path_error() {
		let bundle = tempdir().unwrap();
		let error = resolve_tool_in(bundle.path(), TOOL_GIT, |_| None).unwrap_err();
		assert_eq!(error.tool, TOOL_GIT);
		assert!(error.blocks.to_lowercase().contains("history"));
		let text = error.to_string();
		assert!(!text.contains("PATH"), "raw PATH leaked into message: {text}");
		// The fix matches the bundling matrix: macOS gets the Command Line Tools
		// installer, Windows restages its bundled MinGit, and Linux has neither a
		// bundle nor a one-click path (OS/distro git), so guidance-only Manual.
		if cfg!(target_os = "macos") {
			assert_eq!(error.fix, DepsFix::XcodeCommandLineTools);
		} else if cfg!(windows) {
			assert_eq!(error.fix, DepsFix::Restage);
		} else {
			assert_eq!(error.fix, DepsFix::Manual);
		}
	}

	#[test]
	fn missing_gh_is_optional_and_manual() {
		let bundle = tempdir().unwrap();
		let error = resolve_tool_in(bundle.path(), TOOL_GH, |_| None).unwrap_err();
		assert_eq!(error.fix, DepsFix::Manual);
		assert!(error.blocks.to_lowercase().contains("gist"));
	}

	#[test]
	fn business_mcp_install_dir_nests_under_lib() {
		let dir = business_mcp_install_dir();
		assert!(dir.ends_with(".a-coder/cli/lib/business-mcp-servers"));
	}

	#[test]
	fn copy_dir_all_preserves_nested_files() {
		let root = tempdir().unwrap();
		let src = root.path().join("src");
		fs::create_dir_all(src.join("crm")).unwrap();
		fs::write(src.join("crm/server.py"), b"print('hi')").unwrap();
		fs::write(src.join(".version"), b"abc").unwrap();
		let dest = root.path().join("dest");
		copy_dir_all(&src, &dest).unwrap();
		assert_eq!(std::fs::read_to_string(dest.join("crm/server.py")).unwrap(), "print('hi')");
		assert_eq!(std::fs::read_to_string(dest.join(".version")).unwrap(), "abc");
	}

	#[test]
	fn expected_tools_include_git_and_gh() {
		let tools = expected_tools();
		assert!(tools.contains(&TOOL_GIT));
		assert!(tools.contains(&TOOL_GH));
		assert!(tools.contains(&TOOL_PYTHON));
		assert!(tools.contains(&TOOL_UV));
	}
}
