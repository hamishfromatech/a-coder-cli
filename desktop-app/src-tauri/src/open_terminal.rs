//! Open Terminal container management for the Capabilities → Sandbox card.
//!
//! Two ways to get a sandbox: connect to a server the user already runs (that
//! path never touches this module), or let the app run the official image
//! locally. The local path is deliberately small: detect Docker, start/stop the
//! container, read its logs. Pulling the image (several GB for `latest`) happens
//! inside `docker run`; the UI polls `open_terminal_docker_status` and the
//! server's /health until it answers.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::Serialize;

const CONTAINER_NAME: &str = "a-coder-open-terminal";
const VOLUME_NAME: &str = "a-coder-open-terminal";
const DEFAULT_IMAGE: &str = "ghcr.io/open-webui/open-terminal:latest";
const CONTAINER_PORT: u16 = 8000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContainerInfo {
	pub name: String,
	pub image: String,
	pub running: bool,
	pub status: String,
	pub port: Option<u16>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerStatus {
	/// The docker CLI exists (it may still be unable to reach the daemon).
	pub docker_installed: bool,
	pub daemon_running: bool,
	pub version: Option<String>,
	pub container: Option<ContainerInfo>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupResult {
	pub name: String,
	pub image: String,
	pub port: u16,
}

/// Resolve the docker CLI. GUI-launched apps inherit a minimal PATH, and Docker
/// Desktop keeps its CLI inside the app bundle on macOS.
fn docker_program() -> PathBuf {
	if let Ok(custom) = std::env::var("A_CODER_DOCKER") {
		if !custom.trim().is_empty() {
			return PathBuf::from(custom);
		}
	}
	#[cfg(target_os = "macos")]
	{
		let bundled = Path::new("/Applications/Docker.app/Contents/Resources/bin/docker");
		if bundled.is_file() {
			return bundled.to_path_buf();
		}
	}
	#[cfg(windows)]
	{
		let program_files = std::env::var("ProgramFiles").unwrap_or_else(|_| "C:\\Program Files".into());
		let candidate = Path::new(&program_files)
			.join("Docker")
			.join("Docker")
			.join("resources")
			.join("bin")
			.join("docker.exe");
		if candidate.is_file() {
			return candidate;
		}
	}
	PathBuf::from("docker")
}

fn docker_command() -> Command {
	let mut cmd = Command::new(docker_program());
	cmd.env("PATH", crate::cli::reconstructed_path());
	cmd.env("DOCKER_CLI_HINTS", "false");
	cmd
}

fn run_docker(args: &[&str]) -> Result<String, String> {
	let output = docker_command()
		.args(args)
		.output()
		.map_err(|error| format!("docker {}: {error}", args.join(" ")))?;
	if !output.status.success() {
		let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
		let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
		return Err(if stderr.is_empty() { stdout } else { stderr });
	}
	Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

fn container_info(name: &str) -> Option<ContainerInfo> {
	// One formatted inspect line instead of parsing the full JSON document.
	let format = "{{.Name}}|{{.Config.Image}}|{{.State.Running}}|{{.State.Status}}";
	let raw = run_docker(&["inspect", "--format", format, name]).ok()?;
	let mut parts = raw.split('|');
	let name = parts.next()?.trim_start_matches('/').to_string();
	let image = parts.next()?.to_string();
	let running = parts.next()? == "true";
	let status = parts.next()?.to_string();
	let port = run_docker(&["port", name.as_str(), "8000/tcp"])
		.ok()
		.and_then(|mapping| {
			// "127.0.0.1:18000" or ":::18000"
			mapping
				.lines()
				.next()
				.and_then(|line| line.rsplit(':').next())
				.and_then(|value| value.trim().parse::<u16>().ok())
		});
	Some(ContainerInfo { name, image, running, status, port })
}

#[tauri::command]
pub fn open_terminal_docker_status(name: Option<String>) -> DockerStatus {
	let name = name.unwrap_or_else(|| CONTAINER_NAME.to_string());
	let version = run_docker(&["version", "--format", "{{.Server.Version}}"]).ok();
	let daemon_running = version.is_some();
	let docker_installed = match docker_command().arg("--version").output() {
		Ok(output) => output.status.success(),
		Err(error) => error.kind() != std::io::ErrorKind::NotFound,
	};
	DockerStatus {
		docker_installed,
		daemon_running,
		version: version.filter(|value| !value.is_empty()),
		container: if docker_installed && daemon_running { container_info(&name) } else { None },
	}
}

fn validate_name(name: &str) -> Result<(), String> {
	if name.is_empty() || name.len() > 63 || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.') {
		return Err("Container name must be 1-63 letters, digits, dots, dashes or underscores".into());
	}
	Ok(())
}

fn validate_image(image: &str) -> Result<(), String> {
	if image.is_empty() || image.starts_with('-') || image.len() > 200 {
		return Err("Invalid image reference".into());
	}
	if let Some(tag) = image.strip_prefix("ghcr.io/open-webui/open-terminal:") {
		if tag.is_empty() || !tag.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_') {
			return Err("Invalid Open Terminal image tag".into());
		}
	}
	Ok(())
}

fn validate_api_key(key: &str) -> Result<(), String> {
	if key.len() < 16 || key.len() > 128 || !key.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
		return Err("API key must be 16-128 letters, digits, dashes or underscores".into());
	}
	Ok(())
}

fn free_local_port() -> Result<u16, String> {
	let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).map_err(|e| format!("No free TCP port: {e}"))?;
	listener
		.local_addr()
		.map(|address| address.port())
		.map_err(|e| format!("No free TCP port: {e}"))
}

/// Pull (implicitly) and start the sandbox. Returns as soon as the container is
/// launched; the UI polls status and /health while the image downloads.
#[tauri::command]
pub fn open_terminal_docker_setup(
	name: Option<String>,
	image: Option<String>,
	api_key: String,
	port: Option<u16>,
) -> Result<SetupResult, String> {
	let name = name.unwrap_or_else(|| CONTAINER_NAME.to_string());
	let image = image.unwrap_or_else(|| DEFAULT_IMAGE.to_string());
	validate_name(&name)?;
	validate_image(&image)?;
	validate_api_key(&api_key)?;

	if container_info(&name).is_some() {
		return Err(format!(
			"A container named {name} already exists. Remove it first (that deletes the sandbox files) or connect to it."
		));
	}
	let host_port = match port {
		Some(0) | None => free_local_port()?,
		Some(value) => value,
	};

	let bind = format!("127.0.0.1:{host_port}:{CONTAINER_PORT}");
	let volume = format!("{VOLUME_NAME}:/home/user");
	let key_env = format!("OPEN_TERMINAL_API_KEY={api_key}");
	let mut cmd = docker_command();
	cmd.args([
		"run",
		"-d",
		"--name",
		name.as_str(),
		"--restart",
		"unless-stopped",
		"-p",
		bind.as_str(),
		"-v",
		volume.as_str(),
		"-e",
		key_env.as_str(),
		image.as_str(),
	])
	.stdin(Stdio::null())
	.stdout(Stdio::null())
	.stderr(Stdio::null());
	cmd.spawn().map_err(|error| format!("Could not start docker: {error}"))?;

	Ok(SetupResult { name, image, port: host_port })
}

#[tauri::command]
pub fn open_terminal_docker_action(action: String, name: Option<String>) -> Result<(), String> {
	let name = name.unwrap_or_else(|| CONTAINER_NAME.to_string());
	validate_name(&name)?;
	let args: Vec<&str> = match action.as_str() {
		"start" => vec!["start", name.as_str()],
		"stop" => vec!["stop", name.as_str()],
		"remove" => vec!["rm", "-f", name.as_str()],
		other => return Err(format!("Unknown action: {other}")),
	};
	run_docker(&args).map(|_| ())
}

#[tauri::command]
pub fn open_terminal_docker_logs(name: Option<String>, tail: Option<u32>) -> Result<String, String> {
	let name = name.unwrap_or_else(|| CONTAINER_NAME.to_string());
	validate_name(&name)?;
	let tail = tail.unwrap_or(30).clamp(1, 500).to_string();
	run_docker(&["logs", "--tail", tail.as_str(), name.as_str()])
}

/// Start a platform install, after the UI has asked the user. Returns a message
/// describing what was started; an unsupported platform returns the official
/// install URL in the error so the UI can open it.
#[tauri::command]
pub fn open_terminal_install_docker() -> Result<String, String> {
	#[cfg(target_os = "macos")]
	{
		let brew_installed = Command::new("brew")
			.arg("--version")
			.env("PATH", crate::cli::reconstructed_path())
			.output()
			.map(|out| out.status.success())
			.unwrap_or(false);
		if !brew_installed {
			return Err(
				"Homebrew is not installed, so Docker cannot be installed automatically. Install Docker Desktop from https://www.docker.com/products/docker-desktop/ and try again."
					.into(),
			);
		}
		Command::new("brew")
			.args(["install", "--cask", "docker"])
			.env("PATH", crate::cli::reconstructed_path())
			.stdin(Stdio::null())
			.stdout(Stdio::null())
			.stderr(Stdio::null())
			.spawn()
			.map_err(|error| format!("Could not start Homebrew: {error}"))?;
		// The daemon only starts once the app has been opened once.
		let _ = Command::new("open").args(["-a", "Docker"]).spawn();
		return Ok("Installing Docker Desktop with Homebrew. Approve any system prompt, then wait for Docker to start.".into());
	}
	#[cfg(target_os = "windows")]
	{
		Command::new("winget")
			.args([
				"install",
				"--id",
				"Docker.DockerDesktop",
				"-e",
				"--accept-source-agreements",
				"--accept-package-agreements",
			])
			.stdin(Stdio::null())
			.stdout(Stdio::null())
			.stderr(Stdio::null())
			.spawn()
			.map_err(|error| {
				format!(
					"Could not start winget ({error}). Install Docker Desktop from https://www.docker.com/products/docker-desktop/"
				)
			})?;
		return Ok("Installing Docker Desktop with winget. Approve any system prompt, then wait for Docker to start.".into());
	}
	#[cfg(not(any(target_os = "macos", target_os = "windows")))]
	{
		Err(
			"Automatic Docker installation is not offered on Linux. Install Docker Engine from https://docs.docker.com/engine/install/ and try again."
				.into(),
		)
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn container_name_is_restricted() {
		assert!(validate_name("a-coder-open-terminal").is_ok());
		assert!(validate_name("bad name").is_err());
		assert!(validate_name("").is_err());
	}

	#[test]
	fn image_and_key_are_restricted() {
		assert!(validate_image("ghcr.io/open-webui/open-terminal:latest").is_ok());
		assert!(validate_image("ghcr.io/open-webui/open-terminal:bad tag").is_err());
		assert!(validate_image("--privileged").is_err());
		assert!(validate_api_key("0123456789abcdef").is_ok());
		assert!(validate_api_key("short").is_err());
		assert!(validate_api_key("has space in it!!!!!!!!").is_err());
	}
}
