// Desktop connection to a local A-Coder platform server.
//
// The webview cannot fetch the loopback server directly (CORS and Chord's
// origin checks), so these commands read `<dataDir>/server.json` and the owner
// token in Rust and proxy authenticated JSON requests. `ACODER_SERVER_URL`
// overrides the discovered URL (still restricted to loopback); the owner token
// stays in Rust and is never handed to the page.

use std::fs;
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::Duration;

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::Mutex;

use crate::settings::home_dir;

fn data_dir() -> Result<PathBuf, String> {
	if let Ok(dir) = std::env::var("ACODER_DATA_DIR") {
		if !dir.trim().is_empty() {
			return Ok(PathBuf::from(dir));
		}
	}
	Ok(home_dir()?.join(".local").join("share").join("a-coder"))
}

fn read_json_file(path: &PathBuf) -> Option<Value> {
	let text = fs::read_to_string(path).ok()?;
	serde_json::from_str(&text).ok()
}

fn validate_base_url(raw: &str) -> Result<String, String> {
	let parsed = reqwest::Url::parse(raw.trim()).map_err(|error| format!("invalid server URL: {error}"))?;
	if parsed.scheme() != "http" && parsed.scheme() != "https" {
		return Err("platform server URL must use http or https".to_string());
	}
	if !parsed.username().is_empty() || parsed.password().is_some() {
		return Err("platform server URL must not contain credentials".to_string());
	}
	let host = parsed.host_str().unwrap_or("");
	if host != "127.0.0.1" && host != "localhost" && host != "::1" {
		return Err(format!("platform server URL must be loopback, got host {host:?}"));
	}
	if parsed.path() != "/" && !parsed.path().is_empty() {
		return Err("platform server URL must not have a path".to_string());
	}
	Ok(raw.trim().trim_end_matches('/').to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformInfo {
	found: bool,
	data_dir: String,
	url: Option<String>,
	healthy: bool,
	error: Option<String>,
	last_apply: Option<Value>,
}

#[derive(Deserialize)]
struct ServerFile {
	url: String,
	#[serde(rename = "ownerTokenFile")]
	owner_token_file: Option<String>,
}

struct Connection {
	url: String,
	token: String,
	found: bool,
}

fn resolve_connection(data_dir: &PathBuf) -> Result<Connection, String> {
	let explicit = std::env::var("ACODER_SERVER_URL")
		.ok()
		.map(|value| value.trim().to_string())
		.filter(|value| !value.is_empty());
	let server_path = data_dir.join("server.json");
	let server_file: Option<ServerFile> = match fs::read_to_string(&server_path) {
		Ok(text) => match serde_json::from_str::<ServerFile>(&text) {
			Ok(parsed) => Some(parsed),
			Err(error) => return Err(format!("{} is invalid: {error}", server_path.display())),
		},
		Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
		Err(error) => return Err(format!("could not read {}: {error}", server_path.display())),
	};
	let raw_url = match (explicit, server_file.as_ref()) {
		(Some(url), _) => url,
		(None, Some(server)) => server.url.clone(),
		(None, None) => {
			return Err(format!(
				"no platform server found (no {}; start one with `a-coder server`)",
				server_path.display()
			));
		}
	};
	let url = validate_base_url(&raw_url)?;
	let token_path = server_file
		.as_ref()
		.and_then(|server| server.owner_token_file.as_ref())
		.map(PathBuf::from)
		.unwrap_or_else(|| data_dir.join("owner-token"));
	let token = fs::read_to_string(&token_path)
		.map_err(|error| format!("could not read owner token {}: {error}", token_path.display()))?
		.trim()
		.to_string();
	if token.is_empty() {
		return Err(format!("owner token {} is empty", token_path.display()));
	}
	Ok(Connection { url, token, found: true })
}

#[tauri::command]
pub async fn platform_info() -> Result<PlatformInfo, String> {
	let data_dir = data_dir()?;
	let data_dir_text = data_dir.to_string_lossy().to_string();
	let last_apply = read_json_file(&data_dir.join("server").join("last-apply.json"));
	match resolve_connection(&data_dir) {
		Err(error) => Ok(PlatformInfo {
			found: false,
			data_dir: data_dir_text,
			url: None,
			healthy: false,
			error: Some(error),
			last_apply,
		}),
		Ok(connection) => {
			let client = reqwest::Client::builder()
				.user_agent("a-coder-desktop")
				.timeout(Duration::from_secs(3))
				.build()
				.map_err(|error| error.to_string())?;
			let response = client
				.get(format!("{}/health", connection.url))
				.bearer_auth(&connection.token)
				.send()
				.await;
			let (healthy, error) = match response {
				Ok(reply) if reply.status().is_success() => (true, None),
				Ok(reply) => (
					false,
					Some(format!(
						"platform health check answered {}",
						reply.status().as_u16()
					)),
				),
				Err(error) => (false, Some(format!("platform server is not answering: {error}"))),
			};
			Ok(PlatformInfo {
				found: connection.found,
				data_dir: data_dir_text,
				url: Some(connection.url),
				healthy,
				error,
				last_apply,
			})
		}
	}
}

#[derive(Deserialize)]
pub struct PlatformRequestArgs {
	pub method: String,
	pub path: String,
	pub body: Option<Value>,
}

#[derive(Serialize)]
pub struct PlatformResponse {
	pub status: u16,
	pub body: Value,
}

async fn send_platform_request(args: &PlatformRequestArgs) -> Result<reqwest::Response, String> {
	let method = args.method.trim().to_uppercase();
	if !matches!(method.as_str(), "GET" | "POST" | "PUT" | "PATCH" | "DELETE") {
		return Err(format!("unsupported method: {}", args.method));
	}
	let path = args.path.trim();
	if !path.starts_with('/') || path.starts_with("//") || path.contains("://") || path.contains('\r') || path.contains('\n') {
		return Err("platform path must be an absolute path on the server".to_string());
	}
	let data_dir = data_dir()?;
	let connection = resolve_connection(&data_dir)?;
	let client = reqwest::Client::builder()
		.user_agent("a-coder-desktop")
		.timeout(Duration::from_secs(180))
		.build()
		.map_err(|error| error.to_string())?;
	let url = format!("{}{}", connection.url, path);
	let request = match method.as_str() {
		"GET" => client.get(&url),
		"POST" => client.post(&url),
		"PUT" => client.put(&url),
		"PATCH" => client.patch(&url),
		"DELETE" => client.delete(&url),
		_ => unreachable!(),
	};
	let request = if let Some(body) = &args.body {
		request.json(body)
	} else {
		request
	};
	request
		.bearer_auth(&connection.token)
		.header(reqwest::header::ACCEPT, "application/json")
		.send()
		.await
		.map_err(|error| format!("platform request failed: {error}"))
}

#[tauri::command]
pub async fn platform_request(args: PlatformRequestArgs) -> Result<PlatformResponse, String> {
	let response = send_platform_request(&args).await?;
	let status = response.status().as_u16();
	let text = response.text().await.unwrap_or_default();
	let body = if text.trim().is_empty() {
		Value::Null
	} else {
		serde_json::from_str(&text).unwrap_or(Value::String(text))
	};
	Ok(PlatformResponse { status, body })
}

#[derive(Serialize)]
pub struct PlatformBytesResponse {
	pub status: u16,
	pub mime: String,
	pub data: Option<String>,
	pub text: Option<String>,
}

#[tauri::command]
pub async fn platform_request_bytes(args: PlatformRequestArgs) -> Result<PlatformBytesResponse, String> {
	let response = send_platform_request(&args).await?;
	let status = response.status().as_u16();
	let mime = response
		.headers()
		.get(reqwest::header::CONTENT_TYPE)
		.and_then(|value| value.to_str().ok())
		.unwrap_or("application/octet-stream")
		.to_string();
	if status >= 200 && status < 300 {
		let bytes = response
			.bytes()
			.await
			.map_err(|error| format!("platform request failed: {error}"))?;
		return Ok(PlatformBytesResponse {
			status,
			mime,
			data: Some(base64::engine::general_purpose::STANDARD.encode(&bytes)),
			text: None,
		});
	}
	Ok(PlatformBytesResponse {
		status,
		mime,
		data: None,
		text: Some(response.text().await.unwrap_or_default()),
	})
}

// ---------------------------------------------------------------------------
// Auto-start
// ---------------------------------------------------------------------------
// The desktop app owns the platform server for its own lifetime: on startup it
// spawns `<engine> server --data-dir <dir>` when no healthy server is already
// answering (one started by hand, or left over from a previous launch, is left
// alone), restarts it if it exits unexpectedly, and stops it when the app
// quits. The engine binary is the same `a-coder` the CLI installs; the server
// writes `server.json` + the owner token into the data dir, which the commands
// above then read.

static STARTED: OnceLock<()> = OnceLock::new();
static CHILD: Mutex<Option<tokio::process::Child>> = Mutex::const_new(None);
static STOPPING: Mutex<bool> = Mutex::const_new(false);

const ENGINE_WAIT: Duration = Duration::from_secs(2);
const HEALTH_WAIT: Duration = Duration::from_millis(500);
const RESTART_BACKOFF_MS: u64 = 1500;

/// Spawn the platform server on app start if one is not already running.
/// Called once from `setup`; cheap and never blocks the UI.
pub fn ensure_started() {
	if STARTED.set(()).is_err() {
		return;
	}
	tauri::async_runtime::spawn(supervise());
}

/// Stop a server this app started. Called once the app is exiting.
pub async fn shutdown() {
	*STOPPING.lock().await = true;
	if let Some(mut child) = CHILD.lock().await.take() {
		let _ = child.start_kill();
		let _ = tokio::time::timeout(Duration::from_secs(3), child.wait()).await;
	}
}

async fn supervise() {
	// The engine can be installed by the desktop bootstrap a moment after the
	// app starts (fresh install); keep looking instead of giving up once.
	let engine = loop {
		if *STOPPING.lock().await {
			return;
		}
		match crate::cli::resolve_cli_path(None) {
			Ok(path) if path.is_file() => break path,
			_ => tokio::time::sleep(ENGINE_WAIT).await,
		}
	};
	// An already-running server (started by hand, or still alive from a
	// previous launch) is reused rather than duplicated.
	if server_healthy().await {
		log::info!("platform server already running; not starting another");
		return;
	}
	let mut backoff = 0u64;
	loop {
		if *STOPPING.lock().await {
			return;
		}
		if backoff > 0 {
			tokio::time::sleep(Duration::from_millis(backoff)).await;
		}
		let mut command = tokio::process::Command::new(&engine);
		command.arg("server");
		match data_dir() {
			Ok(dir) => {
				command.arg("--data-dir").arg(&dir);
			}
			Err(error) => {
				log::error!("platform server not started: {error}");
				return;
			}
		}
		// The server must outlive the webview's process group and must not
		// inherit stdin; its log goes to the platform data dir's log folder.
		command.stdin(std::process::Stdio::null());
		command.kill_on_drop(true);
		match command.spawn() {
			Ok(child) => {
				let started = tokio::time::Instant::now();
				log::info!("platform server started: {} server", engine.display());
				backoff = RESTART_BACKOFF_MS;
				let status = {
					let mut guard = CHILD.lock().await;
					*guard = Some(child);
					// Hold no lock while awaiting: wait on the child from a
					// temporary borrow of the guard's slot.
					let slot = guard.as_mut().expect("child just stored");
					slot.wait().await
				};
				*CHILD.lock().await = None;
				if *STOPPING.lock().await {
						return;
				}
				let ran = started.elapsed();
				match status {
					Ok(status) if !status.success() => {
						log::warn!("platform server exited {status} after {ran:?}; restarting");
					}
					Ok(_) => {
						log::info!("platform server exited cleanly after {ran:?}; restarting");
					}
					Err(error) => {
						log::warn!("platform server wait failed: {error}; restarting");
					}
				}
			}
			Err(error) => {
				// A missing/unexecutable engine is not fixed by retrying forever.
				log::error!("platform server could not be spawned: {error}");
				return;
			}
		}
	}
}

/// True when a server is answering `/health` with the discovered owner token.
async fn server_healthy() -> bool {
	let Ok(dir) = data_dir() else {
		return false;
	};
	let Ok(connection) = resolve_connection(&dir) else {
		return false;
	};
	let Ok(client) = reqwest::Client::builder()
		.user_agent("a-coder-desktop")
		.timeout(Duration::from_secs(2))
		.build()
	else {
		return false;
	};
	// A server that just started may still be binding; give it a moment.
	for _ in 0..4 {
		if *STOPPING.lock().await {
			return false;
		}
		match client
			.get(format!("{}/health", connection.url))
			.bearer_auth(&connection.token)
			.send()
			.await
		{
			Ok(reply) if reply.status().is_success() => return true,
			_ => tokio::time::sleep(HEALTH_WAIT).await,
		}
	}
	false
}

#[cfg(test)]
mod tests {
	use super::validate_base_url;

	#[test]
	fn accepts_loopback_and_rejects_remote_urls() {
		assert_eq!(
			validate_base_url("http://127.0.0.1:4931/").unwrap(),
			"http://127.0.0.1:4931"
		);
		assert_eq!(
			validate_base_url("http://localhost:4931").unwrap(),
			"http://localhost:4931"
		);
		assert!(validate_base_url("http://example.com:4931").is_err());
		assert!(validate_base_url("http://127.0.0.1:4931/path").is_err());
		assert!(validate_base_url("file:///etc/passwd").is_err());
	}
}
