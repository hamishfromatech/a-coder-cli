//! First-launch CLI bootstrap.
//!
//! When the desktop app can't find `a-coder-cli` on PATH (a fresh install with
//! only the desktop app, not the CLI), this extracts the engine archive
//! bundled in the app into `~/.a-coder/cli/lib/a-coder-cli/` and writes an
//! `a-coder-cli` command in `~/.a-coder/cli/bin/`, mirroring
//! `install-a-coder.sh`. If the app has no bundled archive (a source build
//! without one), it downloads the matching `pi-<platform>-<arch>` archive from
//! the GitHub release instead. A shim is also kept in the legacy
//! `~/.a-coder/bin/` (when it exists) so older PATH entries keep working. The
//! frontend boot-failure card exposes a one-click "Install the A-Coder CLI
//! engine" button that calls this command and retries the connect.

use std::path::{Path, PathBuf};

use serde::Deserialize;
use tauri::{AppHandle, Manager};

const REPO: &str = "hamishfromatech/a-coder-cli";

#[derive(Deserialize)]
struct Release {
	tag_name: String,
}

/// Verify that the resolved CLI is usable against this desktop build.
///
/// Policy: the CLI must never be OLDER than the desktop (resumed sessions
/// would run against a stale engine), so that case re-bootstraps the matching
/// release. A NEWER CLI is kept as-is — silently downgrading an engine the
/// user deliberately installed is hostile; the skew is reported to the caller
/// instead. Unparseable versions fall back to the conservative re-install.
pub struct CliResolution {
	pub path: PathBuf,
	/// Some(cli_version) when the installed CLI is newer than this desktop build.
	pub newer_engine: Option<String>,
}

pub async fn ensure_cli_version_matches(app: &AppHandle) -> Result<CliResolution, String> {
	let desktop_version = strip_v_prefix(env!("CARGO_PKG_VERSION"));
	let bundled_archive = bundled_engine_archive(app);

	// A current or newer user-managed install always wins. This preserves the
	// existing skew policy and avoids overwriting an engine the user chose.
	if let Ok(installed) = crate::cli::resolve_cli_path(None) {
		match get_cli_version(&installed).await {
			Ok(version) if version == desktop_version => {
				return Ok(CliResolution {
					path: installed,
					newer_engine: None,
				});
			}
			Ok(version)
				if compare_dotted_versions(&version, &desktop_version)
					== Some(std::cmp::Ordering::Greater) =>
			{
				tracing::info!(
					"CLI {} is newer than desktop {}; using it as-is",
					version,
					desktop_version
				);
				return Ok(CliResolution {
					path: installed,
					newer_engine: Some(version),
				});
			}
			_ => {
				// Older or unreadable: fall through to the engine carried by
				// this app, then to the network.
			}
		}
	}

	// Fresh desktop-only install (or an older engine): extract the archive
	// bundled in the app. This is the offline-first path.
	if bundled_archive.is_some() {
		match install_bundled_engine(app, &desktop_version) {
			Ok(path) => {
				let version = get_cli_version(&path).await?;
				if version == desktop_version {
					tracing::info!("Using bundled engine at {}", path.display());
					return Ok(CliResolution {
						path,
						newer_engine: None,
					});
				}
				// A desktop-only build may carry the latest CLI engine, which can
				// be newer; keep it and report the skew.
				if compare_dotted_versions(&version, &desktop_version)
					== Some(std::cmp::Ordering::Greater)
				{
					tracing::info!(
						"Bundled engine {} is newer than desktop {}; using it",
						version,
						desktop_version
					);
					return Ok(CliResolution {
						path,
						newer_engine: Some(version),
					});
				}
				tracing::warn!(
					"Bundled engine reports {}, expected {}; falling back to download",
					version,
					desktop_version
				);
			}
			Err(error) => {
				tracing::warn!("Could not install bundled engine: {}", error);
			}
		}
	}

	// Older (or missing) installed engine: download the release matching the
	// desktop version. We can't use `latest` because the GitHub pointer may
	// have moved ahead of this build.
	let tag = format!("v{}", desktop_version);
	let updated_path = install_cli_release(&tag).await?;

	// Double-check the new binary reports the expected version.
	let updated_version = get_cli_version(&updated_path).await?;
	if updated_version != desktop_version {
		return Err(format!(
			"CLI bootstrap version mismatch after update: expected {}, got {}",
			desktop_version, updated_version
		));
	}

	Ok(CliResolution {
		path: updated_path,
		newer_engine: None,
	})
}

/// Locate the engine archive bundled into the app's resources (staged by
/// scripts/stage-desktop-engine.mjs). The resource map in tauri.conf.json
/// places it at `$RESOURCE/bundle/engine.tar.gz`. An archive is used instead of
/// an extracted tree so the app bundle carries no unsigned nested executables.
pub fn bundled_engine_archive(app: &AppHandle) -> Option<PathBuf> {
	let resource_dir = app.path().resource_dir().ok()?;
	bundled_engine_archive_in(&resource_dir)
}

fn bundled_engine_archive_in(resource_dir: &Path) -> Option<PathBuf> {
	let path = resource_dir.join("bundle").join("engine.tar.gz");
	if path.is_file() { Some(path) } else { None }
}

/// Extract the app's engine archive into the writable CLI install directory,
/// then write the usual command shims. The installed copy is what runs, so
/// npx/npm caches and MCP server global installs land under the user's home.
fn install_bundled_engine(app: &AppHandle, desktop_version: &str) -> Result<PathBuf, String> {
	let archive =
		bundled_engine_archive(app).ok_or_else(|| "No bundled engine archive".to_string())?;
	let install_dir = cli_install_dir();
	let lib_dir = install_dir.join("lib").join("a-coder-cli");
	let bin_dir = install_dir.join("bin");

	stage_and_swap_archive(&archive, &lib_dir, false)?;

	let (platform, _arch) = platform_arch();
	let bin_name = if platform == "windows" { "pi.exe" } else { "pi" };
	let binary = lib_dir.join(bin_name);
	if !binary.is_file() {
		return Err(format!(
			"Bundled engine archive did not contain {}",
			binary.display()
		));
	}
	#[cfg(unix)]
	{
		use std::os::unix::fs::PermissionsExt;
		let _ = std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o755));
	}
	write_command_shims(&bin_dir, Some(&a_coder_dir().join("bin")), &platform)?;
	let _ = std::fs::write(install_dir.join("VERSION"), format!("v{}", desktop_version));
	Ok(binary)
}

/// Compare two dotted numeric versions ("0.80.113"). Returns None when either
/// side can't be parsed as dot-separated integers (pre-release suffixes etc.),
/// in which case the caller falls back to the conservative re-install path.
fn compare_dotted_versions(a: &str, b: &str) -> Option<std::cmp::Ordering> {
	let parse =
		|v: &str| -> Option<Vec<u64>> { v.split('.').map(|p| p.parse::<u64>().ok()).collect() };
	let (a, b) = (parse(a)?, parse(b)?);
	let len = a.len().max(b.len());
	for i in 0..len {
		let x = a.get(i).copied().unwrap_or(0);
		let y = b.get(i).copied().unwrap_or(0);
		match x.cmp(&y) {
			std::cmp::Ordering::Equal => continue,
			other => return Some(other),
		}
	}
	Some(std::cmp::Ordering::Equal)
}

async fn get_cli_version(path: &Path) -> Result<String, String> {
	let out = std::process::Command::new(path)
		.arg("--version")
		.output()
		.map_err(|e| format!("Failed to run {} --version: {}", path.display(), e))?;
	if !out.status.success() {
		// The bundled engine is a Bun-compiled executable; bun >= 1.3.9 crashes
		// at startup on CPUs/VMs without SSE4.2/POPCNT/AVX2 (upstream WebKit
		// -march=nehalem regression, oven-sh/bun#30613). Recognize that failure
		// mode so the user gets a fix path instead of a bare exit status.
		// 0xC0000005 (access violation) as i32 is -1073741819.
		#[cfg(unix)]
		let crashed_on_cpu_check = {
			use std::os::unix::process::ExitStatusExt;
			out.status.signal() == Some(4) // SIGILL: illegal instruction
		};
		#[cfg(not(unix))]
		let crashed_on_cpu_check = out.status.code() == Some(0xC000_0005u32 as i32);
		if crashed_on_cpu_check {
			return Err(format!(
				"{} --version crashed at startup (status {}). The bundled engine is compiled with the Bun runtime, which since bun v1.3.9 crashes on CPUs/VMs without the SSE4.2/POPCNT/AVX2 instructions it requires (upstream bug oven-sh/bun#30613). Updating the desktop app installs a compatible engine build (pinned to bun 1.3.8) — click Retry after updating. If this persists, file a report with this machine's CPU model. (exit: 0x{:08X})",
				path.display(),
				out.status,
				out.status.code().map(|c| c as u32).unwrap_or(0),
			));
		}
		return Err(format!(
			"{} --version exited with status {:?}: {}",
			path.display(),
			out.status,
			String::from_utf8_lossy(&out.stderr)
		));
	}
	let raw = String::from_utf8_lossy(&out.stdout).trim().to_string();
	Ok(strip_v_prefix(&raw))
}

fn strip_v_prefix(v: &str) -> String {
	v.trim().strip_prefix('v').unwrap_or(v.trim()).to_string()
}

/// Create the `a-coder-cli` command shim(s) next to the installed engine.
/// `bin_dir` gets the canonical shim (`../lib/a-coder-cli/pi`). When the
/// legacy `~/.a-coder/bin` directory exists (pre product-nesting installs put
/// the command there and users' PATH already references it), it also gets a
/// shim pointing at `../cli/lib/a-coder-cli/pi`.
fn write_command_shims(
	bin_dir: &Path,
	legacy_bin_dir: Option<&Path>,
	platform: &str,
) -> Result<(), String> {
	std::fs::create_dir_all(bin_dir).map_err(|e| e.to_string())?;
	let name = if platform == "windows" {
		"a-coder-cli.cmd"
	} else {
		"a-coder-cli"
	};
	let command = bin_dir.join(name);
	if platform == "windows" {
		let rel = "@\"%~dp0..\\lib\\a-coder-cli\\pi.exe\" %*\r\n";
		std::fs::write(&command, rel).map_err(|e| e.to_string())?;
	} else {
		let _ = std::fs::remove_file(&command);
		#[cfg(unix)]
		{
			use std::os::unix::fs::symlink;
			symlink("../lib/a-coder-cli/pi", &command)
				.map_err(|e| format!("Failed to symlink a-coder-cli: {}", e))?;
		}
	}

	if let Some(legacy_dir) = legacy_bin_dir {
		if legacy_dir != bin_dir && legacy_dir.exists() {
			let legacy = legacy_dir.join(name);
			let _ = std::fs::remove_file(&legacy);
			if platform == "windows" {
				let rel = "@\"%~dp0..\\cli\\lib\\a-coder-cli\\pi.exe\" %*\r\n";
				let _ = std::fs::write(&legacy, rel);
			} else {
				#[cfg(unix)]
				{
					use std::os::unix::fs::symlink;
					let _ = symlink("../cli/lib/a-coder-cli/pi", &legacy);
				}
			}
		}
	}
	Ok(())
}

/// Download + install a specific a-coder-cli release tag into `~/.a-coder/cli`.
/// Mirrors `bootstrap_cli` but pins the tag to the desktop version.
async fn install_cli_release(tag: &str) -> Result<PathBuf, String> {
	let install_dir = cli_install_dir();
	let lib_dir = install_dir.join("lib").join("a-coder-cli");
	let bin_dir = install_dir.join("bin");

	let (platform, arch) = platform_arch();
	let archive_ext = if platform == "windows" {
		"zip"
	} else {
		"tar.gz"
	};
	let asset = format!("pi-{}-{}.{}", platform, arch, archive_ext);
	let url = format!(
		"https://github.com/{}/releases/download/{}/{}",
		REPO, tag, asset
	);

	let tmp = std::env::temp_dir().join(format!("ac-cli-update-{}-{}", tag, asset));
	tracing::info!("Updating a-coder-cli from {} to {}", tag, url);
	download(&url, &tmp).await?;

	stage_and_swap_archive(&tmp, &lib_dir, archive_ext == "zip")?;
	let _ = std::fs::remove_file(&tmp);

	let bin_name = if platform == "windows" {
		"pi.exe"
	} else {
		"pi"
	};
	let binary = lib_dir.join(bin_name);
	if !binary.is_file() {
		return Err(format!(
			"Binary not found after extraction: {}. Archive contents: {:?}",
			binary.display(),
			std::fs::read_dir(&lib_dir)
				.map(|d| d
					.filter_map(|e| e.ok().map(|e| e.file_name().to_string_lossy().into_owned()))
					.collect::<Vec<_>>())
				.unwrap_or_default()
		));
	}

	#[cfg(unix)]
	{
		use std::os::unix::fs::PermissionsExt;
		let _ = std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o755));
	}

	write_command_shims(&bin_dir, Some(&a_coder_dir().join("bin")), &platform)?;

	let _ = std::fs::write(install_dir.join("VERSION"), tag);

	Ok(binary)
}

/// Download + install the a-coder-cli engine into `~/.a-coder/cli` when the
/// desktop app can't find it on PATH. Returns the resolved path to the `pi`
/// binary so the frontend can immediately retry the connect with it.
#[tauri::command]
pub async fn bootstrap_cli(app: AppHandle) -> Result<String, String> {
	// Already resolvable? Nothing to do — return the existing path.
	if let Ok(p) = crate::cli::resolve_cli_path(None) {
		return Ok(p.display().to_string());
	}

	// Fresh desktop-only install with no network: extract the matching engine
	// carried by the app instead of downloading it.
	if bundled_engine_archive(&app).is_some() {
		let desktop_version = strip_v_prefix(env!("CARGO_PKG_VERSION"));
		match install_bundled_engine(&app, &desktop_version) {
			Ok(path) => return Ok(path.display().to_string()),
			Err(error) => tracing::warn!("Could not install bundled engine: {}", error),
		}
	}

	let install_dir = cli_install_dir();
	let lib_dir = install_dir.join("lib").join("a-coder-cli");
	let bin_dir = install_dir.join("bin");

	// Resolve the "latest" release tag via the GitHub API.
	let tag = resolve_latest_tag().await?;

	let (platform, arch) = platform_arch();
	let archive_ext = if platform == "windows" {
		"zip"
	} else {
		"tar.gz"
	};
	let asset = format!("pi-{}-{}.{}", platform, arch, archive_ext);
	let url = format!(
		"https://github.com/{}/releases/download/{}/{}",
		REPO, tag, asset
	);

	// Download to a temp file.
	let tmp = std::env::temp_dir().join(format!("ac-bootstrap-{}-{}", tag, asset));
	download(&url, &tmp).await?;

	stage_and_swap_archive(&tmp, &lib_dir, archive_ext == "zip")?;
	let _ = std::fs::remove_file(&tmp);

	// Locate the compiled binary.
	let bin_name = if platform == "windows" {
		"pi.exe"
	} else {
		"pi"
	};
	let binary = lib_dir.join(bin_name);
	if !binary.is_file() {
		return Err(format!(
			"Binary not found after extraction: {}. Archive contents: {:?}",
			binary.display(),
			std::fs::read_dir(&lib_dir)
				.map(|d| d
					.filter_map(|e| e.ok().map(|e| e.file_name().to_string_lossy().into_owned()))
					.collect::<Vec<_>>())
				.unwrap_or_default()
		));
	}

	#[cfg(unix)]
	{
		use std::os::unix::fs::PermissionsExt;
		let _ = std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o755));
	}

	// Create the command shim/symlink in bin_dir so future PATH lookups find it
	// (plus the legacy ~/.a-coder/bin shim when that dir exists).
	write_command_shims(&bin_dir, Some(&a_coder_dir().join("bin")), &platform)?;

	// Persist a version marker (matches install-a-coder.sh).
	let _ = std::fs::write(install_dir.join("VERSION"), &tag);

	Ok(binary.display().to_string())
}

async fn resolve_latest_tag() -> Result<String, String> {
	let url = format!("https://api.github.com/repos/{}/releases/latest", REPO);
	let client = reqwest::Client::builder()
		.user_agent("a-coder-desktop")
		.build()
		.map_err(|e| e.to_string())?;
	let resp = client.get(&url).send().await.map_err(|e| e.to_string())?;
	if !resp.status().is_success() {
		return Err(format!("GitHub API returned status {}", resp.status()));
	}
	let rel: Release = resp.json().await.map_err(|e| e.to_string())?;
	Ok(rel.tag_name)
}

async fn download(url: &str, out: &Path) -> Result<(), String> {
	let client = reqwest::Client::builder()
		.user_agent("a-coder-desktop")
		.build()
		.map_err(|e| e.to_string())?;
	let resp = client.get(url).send().await.map_err(|e| e.to_string())?;
	if !resp.status().is_success() {
		return Err(format!("Download failed (status {})", resp.status()));
	}
	let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
	std::fs::write(out, &bytes).map_err(|e| e.to_string())?;
	Ok(())
}

/// Extract an archive beside the live install and swap it in via renames.
///
/// Windows locks running executables (and native addons they have loaded), so
/// extracting over a live install fails with "Can't unlink already-existing
/// object" the moment an engine is running — and the previous
/// remove-then-extract approach could leave the install half-replaced. Instead:
/// extract into a staging sibling, rename the live dir to a backup (rename
/// works even while the binary is running), rename staging into place, then
/// best-effort clean up the backup. A failed extraction never touches the live
/// install, and leftover backups (still held by a running engine) are removed
/// on a later update.
fn stage_and_swap_archive(archive: &Path, lib_dir: &Path, is_zip: bool) -> Result<(), String> {
	let parent = lib_dir
		.parent()
		.ok_or_else(|| format!("Invalid install dir: {}", lib_dir.display()))?;
	let dir_name = lib_dir
		.file_name()
		.and_then(|n| n.to_str())
		.ok_or_else(|| format!("Invalid install dir: {}", lib_dir.display()))?;

	let staging = parent.join(format!(".{dir_name}.staging-{}", std::process::id()));
	let _ = std::fs::remove_dir_all(&staging);
	std::fs::create_dir_all(&staging)
		.map_err(|e| format!("Failed to create staging dir {}: {}", staging.display(), e))?;

	// Shell out to `tar` (cross-platform — Windows 10 1803+ ships tar.exe and
	// can read both tarballs and zips). The tarball wraps its contents in a
	// top-level `pi/` dir; strip it so the binary + assets land directly in
	// the staging dir.
	let extraction = if is_zip {
		extract_zip(archive, &staging, true)
	} else {
		extract_tar_gz(archive, &staging, true)
	};
	if let Err(e) = extraction {
		let _ = std::fs::remove_dir_all(&staging);
		return Err(e);
	}

	// Clean stale backups from previous updates (best-effort). A backup held
	// open by a still-running engine can't be removed; it is retried on the
	// next update.
	let backup_prefix = format!(".{dir_name}.old-");
	if let Ok(entries) = std::fs::read_dir(parent) {
		for entry in entries.filter_map(|e| e.ok()) {
			let name = entry.file_name().to_string_lossy().into_owned();
			if name.starts_with(&backup_prefix) {
				let _ = std::fs::remove_dir_all(entry.path());
			}
		}
	}

	// Move the live dir out of the way first so the swap stays atomic from
	// the shim's point of view (lib_dir either holds the old or the new
	// engine, never a mix).
	let mut backup: Option<PathBuf> = None;
	if lib_dir.exists() {
		let stamp = std::time::SystemTime::now()
			.duration_since(std::time::UNIX_EPOCH)
			.map(|d| d.as_millis())
			.unwrap_or(0);
		let backup_path = parent.join(format!("{backup_prefix}{}-{stamp}", std::process::id()));
		std::fs::rename(lib_dir, &backup_path).map_err(|e| {
			let _ = std::fs::remove_dir_all(&staging);
			format!(
				"Failed to move the current install aside ({}): {}. Close running a-coder-cli sessions and retry the update.",
				lib_dir.display(),
				e
			)
		})?;
		backup = Some(backup_path);
	}

	if let Err(e) = std::fs::rename(&staging, lib_dir) {
		// Put the old install back so the shim keeps working.
		if let Some(backup_path) = &backup {
			let _ = std::fs::rename(backup_path, lib_dir);
		}
		let _ = std::fs::remove_dir_all(&staging);
		return Err(format!(
			"Failed to move the new install into place ({}): {}",
			lib_dir.display(),
			e
		));
	}

	// Best-effort: the old dir may still be held open by a running engine.
	if let Some(backup_path) = &backup {
		let _ = std::fs::remove_dir_all(backup_path);
	}

	Ok(())
}

/// Extract a gzipped tarball without shelling out to `tar`.
///
/// `strip_top` drops the archive's single top-level directory (the release
/// artifacts wrap their contents in `pi/`; the dependency bundle does not).
pub(crate) fn extract_tar_gz(archive: &Path, dest: &Path, strip_top: bool) -> Result<(), String> {
	let file = std::fs::File::open(archive)
		.map_err(|e| format!("failed to open {}: {}", archive.display(), e))?;
	let reader = flate2::read::GzDecoder::new(file);
	let mut archive = tar::Archive::new(reader);
	let entries = archive
		.entries()
		.map_err(|e| format!("failed to read tarball: {}", e))?;
	for entry in entries {
		let mut entry = entry.map_err(|e| format!("failed to read tar entry: {}", e))?;
		let raw = entry
			.path()
			.map_err(|e| format!("invalid tar path: {}", e))?
			.into_owned();
		let Some(relative) = safe_relative(&raw, strip_top) else {
			continue;
		};
		let target = dest.join(&relative);
		if let Some(parent) = target.parent() {
			std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
		}
		entry
			.unpack(&target)
			.map_err(|e| format!("failed to extract {}: {}", relative.display(), e))?;
	}
	Ok(())
}

/// Extract a zip without shelling out to `unzip` or `tar`.
fn extract_zip(archive: &Path, dest: &Path, strip_top: bool) -> Result<(), String> {
	let file = std::fs::File::open(archive)
		.map_err(|e| format!("failed to open {}: {}", archive.display(), e))?;
	let mut zip =
		zip::ZipArchive::new(file).map_err(|e| format!("failed to read zip: {}", e))?;
	for index in 0..zip.len() {
		let mut entry = zip
			.by_index(index)
			.map_err(|e| format!("failed to read zip entry: {}", e))?;
		let Some(name) = entry.enclosed_name() else {
			continue;
		};
		let Some(relative) = safe_relative(&name, strip_top) else {
			continue;
		};
		let target = dest.join(&relative);
		if entry.is_dir() {
			std::fs::create_dir_all(&target).map_err(|e| e.to_string())?;
			continue;
		}
		if let Some(parent) = target.parent() {
			std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
		}
		let mut out = std::fs::File::create(&target)
			.map_err(|e| format!("failed to create {}: {}", target.display(), e))?;
		std::io::copy(&mut entry, &mut out)
			.map_err(|e| format!("failed to extract {}: {}", relative.display(), e))?;
		#[cfg(unix)]
		if let Some(mode) = entry.unix_mode() {
			use std::os::unix::fs::PermissionsExt;
			let _ = std::fs::set_permissions(&target, std::fs::Permissions::from_mode(mode));
		}
	}
	Ok(())
}

/// Reject absolute paths and `..` traversal; optionally drop one leading
/// component. Returns None for entries that sanitise to nothing.
fn safe_relative(path: &Path, strip_top: bool) -> Option<PathBuf> {
	let mut components = path.components();
	if strip_top {
		components.next();
	}
	let mut out = PathBuf::new();
	for component in components {
		match component {
			std::path::Component::Normal(part) => out.push(part),
			std::path::Component::CurDir => {}
			_ => return None,
		}
	}
	(!out.as_os_str().is_empty()).then_some(out)
}

/// The shared `~/.a-coder` product root (cli/, ide/, desktop/).
pub(crate) fn a_coder_dir() -> PathBuf {
	let home = if cfg!(windows) {
		std::env::var("USERPROFILE").unwrap_or_default()
	} else {
		std::env::var("HOME").unwrap_or_default()
	};
	PathBuf::from(home).join(".a-coder")
}

/// The CLI product install dir: `~/.a-coder/cli` (lib + bin + VERSION,
/// alongside its config: agent/, teams/, tasks/, MEMORY.md).
fn cli_install_dir() -> PathBuf {
	a_coder_dir().join("cli")
}

pub(crate) fn platform_arch() -> (String, String) {
	let platform = if cfg!(target_os = "macos") {
		"darwin"
	} else if cfg!(target_os = "windows") {
		"windows"
	} else if cfg!(target_os = "linux") {
		"linux"
	} else {
		std::env::consts::OS
	};
	let arch = if cfg!(target_arch = "x86_64") {
		"x64"
	} else if cfg!(target_arch = "aarch64") {
		"arm64"
	} else {
		std::env::consts::ARCH
	};
	(platform.to_string(), arch.to_string())
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn platform_arch_matches_release_naming() {
		let (p, _a) = platform_arch();
		assert!(matches!(p.as_str(), "darwin" | "linux" | "windows"));
	}

	#[test]
	fn a_coder_dir_under_home() {
		let dir = a_coder_dir();
		assert!(dir.ends_with(".a-coder"));
	}

	#[test]
	fn cli_install_dir_nests_under_shared_root() {
		let dir = cli_install_dir();
		assert!(dir.ends_with(".a-coder/cli"));
	}

	#[test]
	fn stage_and_swap_replaces_install_and_leaves_no_residue() {
		let root =
			std::env::temp_dir().join(format!("ac-bootstrap-swap-test-{}", std::process::id()));
		let _ = std::fs::remove_dir_all(&root);
		let lib_dir = root.join("lib").join("a-coder-cli");
		std::fs::create_dir_all(&lib_dir).unwrap();
		std::fs::write(lib_dir.join("stale.txt"), b"old").unwrap();

		// Build a tarball wrapping `pi/` the way release artifacts do.
		let payload = root.join("payload").join("pi");
		std::fs::create_dir_all(&payload).unwrap();
		std::fs::write(payload.join("pi"), b"new engine").unwrap();
		let archive = root.join("pi.tar.gz");
		let status = std::process::Command::new("tar")
			.arg("-czf")
			.arg(&archive)
			.arg("-C")
			.arg(root.join("payload"))
			.arg("pi")
			.status()
			.expect("tar available on test host");
		assert!(status.success());

		stage_and_swap_archive(&archive, &lib_dir, false).unwrap();
		assert_eq!(
			std::fs::read_to_string(lib_dir.join("pi")).unwrap(),
			"new engine"
		);
		assert!(!lib_dir.join("stale.txt").exists());

		// No staging dirs or leftover backups beside the install.
		let residue: Vec<String> = std::fs::read_dir(lib_dir.parent().unwrap())
			.unwrap()
			.filter_map(|e| e.ok())
			.map(|e| e.file_name().to_string_lossy().into_owned())
			.filter(|n| n.starts_with(".a-coder-cli."))
			.collect();
		assert!(residue.is_empty(), "residue: {:?}", residue);

		// A second update swaps again without error (stale-cleanup path).
		std::fs::write(payload.join("pi"), b"newer engine").unwrap();
		assert!(std::process::Command::new("tar")
			.arg("-czf")
			.arg(&archive)
			.arg("-C")
			.arg(root.join("payload"))
			.arg("pi")
			.status()
			.unwrap()
			.success());
		stage_and_swap_archive(&archive, &lib_dir, false).unwrap();
		assert_eq!(
			std::fs::read_to_string(lib_dir.join("pi")).unwrap(),
			"newer engine"
		);

		let _ = std::fs::remove_dir_all(&root);
	}

	#[test]
	fn bundled_engine_archive_uses_resource_engine_archive() {
		let root =
			std::env::temp_dir().join(format!("ac-bundled-engine-{}", std::process::id()));
		let _ = std::fs::remove_dir_all(&root);
		std::fs::create_dir_all(&root).unwrap();
		std::fs::create_dir_all(root.join("bundle")).unwrap();
		let archive = root.join("bundle").join("engine.tar.gz");
		std::fs::write(&archive, b"archive").unwrap();
		assert_eq!(bundled_engine_archive_in(&root), Some(archive));
		let _ = std::fs::remove_dir_all(&root);
	}

	#[test]
	fn bundled_engine_archive_missing_returns_none() {
		let root =
			std::env::temp_dir().join(format!("ac-bundled-engine-missing-{}", std::process::id()));
		let _ = std::fs::remove_dir_all(&root);
		std::fs::create_dir_all(&root).unwrap();
		assert_eq!(bundled_engine_archive_in(&root), None);
		let _ = std::fs::remove_dir_all(&root);
	}

	#[test]
	fn compare_dotted_versions_orders_semantically() {
		use std::cmp::Ordering;
		assert_eq!(
			compare_dotted_versions("0.80.113", "0.80.113"),
			Some(Ordering::Equal)
		);
		assert_eq!(
			compare_dotted_versions("0.80.114", "0.80.113"),
			Some(Ordering::Greater)
		);
		assert_eq!(
			compare_dotted_versions("0.80.9", "0.80.113"),
			Some(Ordering::Less)
		);
		assert_eq!(
			compare_dotted_versions("0.81", "0.80.113"),
			Some(Ordering::Greater)
		);
		assert_eq!(
			compare_dotted_versions("1.0", "0.99.99"),
			Some(Ordering::Greater)
		);
	}

	#[test]
	fn compare_dotted_versions_rejects_unparseable() {
		assert_eq!(compare_dotted_versions("0.81.0-beta.1", "0.81.0"), None);
		assert_eq!(compare_dotted_versions("dev", "0.80.113"), None);
		assert_eq!(compare_dotted_versions("", "0.80.113"), None);
	}

	#[test]
	fn extract_zip_handles_wrapped_and_plain_archives() {
		use std::io::Write;
		let root = std::env::temp_dir().join(format!("ac-extract-zip-{}", std::process::id()));
		let _ = std::fs::remove_dir_all(&root);
		std::fs::create_dir_all(&root).unwrap();
		let archive = root.join("wrapped.zip");
		{
			let mut zip = zip::ZipWriter::new(std::fs::File::create(&archive).unwrap());
			zip.start_file("pi/hello.txt", zip::write::SimpleFileOptions::default())
				.unwrap();
			zip.write_all(b"wrapped").unwrap();
			zip.start_file("pi/nested/deep.txt", zip::write::SimpleFileOptions::default())
				.unwrap();
			zip.write_all(b"deep").unwrap();
			zip.finish().unwrap();
		}

		let stripped = root.join("stripped");
		extract_zip(&archive, &stripped, true).unwrap();
		assert_eq!(std::fs::read_to_string(stripped.join("hello.txt")).unwrap(), "wrapped");
		assert_eq!(
			std::fs::read_to_string(stripped.join("nested/deep.txt")).unwrap(),
			"deep"
		);

		let plain = root.join("plain");
		extract_zip(&archive, &plain, false).unwrap();
		assert_eq!(
			std::fs::read_to_string(plain.join("pi/hello.txt")).unwrap(),
			"wrapped"
		);

		let _ = std::fs::remove_dir_all(&root);
	}

	#[test]
	fn extract_tar_gz_handles_wrapped_and_plain_archives() {
		use std::io::Write;
		let root = std::env::temp_dir().join(format!("ac-extract-tar-{}", std::process::id()));
		let _ = std::fs::remove_dir_all(&root);
		std::fs::create_dir_all(&root).unwrap();
		let archive = root.join("wrapped.tar.gz");
		{
			let file = std::fs::File::create(&archive).unwrap();
			let encoder = flate2::write::GzEncoder::new(file, flate2::Compression::default());
			let mut builder = tar::Builder::new(encoder);
			let mut header = tar::Header::new_gnu();
			header.set_size(7);
			header.set_mode(0o644);
			header.set_cksum();
			builder
				.append_data(&mut header, "pi/hello.txt", &b"wrapped"[..])
				.unwrap();
			builder.finish().unwrap();
		}

		let stripped = root.join("stripped");
		extract_tar_gz(&archive, &stripped, true).unwrap();
		assert_eq!(std::fs::read_to_string(stripped.join("hello.txt")).unwrap(), "wrapped");

		let plain = root.join("plain");
		extract_tar_gz(&archive, &plain, false).unwrap();
		assert_eq!(
			std::fs::read_to_string(plain.join("pi/hello.txt")).unwrap(),
			"wrapped"
		);

		let _ = std::fs::remove_dir_all(&root);
	}

	#[test]
	fn safe_relative_blocks_traversal() {
		assert_eq!(safe_relative(Path::new("pi/file.txt"), true), Some(PathBuf::from("file.txt")));
		assert_eq!(safe_relative(Path::new("../escape.txt"), false), None);
		assert_eq!(safe_relative(Path::new("/absolute.txt"), false), None);
		assert_eq!(safe_relative(Path::new("pi"), true), None);
	}
}
