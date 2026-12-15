use serde::{Deserialize, Serialize};

/// Arguments for sharing a session file as a secret GitHub gist.
#[derive(Debug, Deserialize)]
pub struct ShareGistArgs {
	/// Absolute path to the JSONL file to share.
	pub path: String,
	/// Optional public flag (default: secret/private).
	pub public: Option<bool>,
}

#[derive(Debug, Serialize)]
pub struct ShareGistResult {
	pub url: String,
}

/// Share a file as a GitHub gist using the `gh` CLI. Resolves the bundled copy
/// first, then a system install; either way the account must be authenticated
/// (`gh auth login`).
#[tauri::command]
pub async fn share_session_gist(args: ShareGistArgs) -> Result<ShareGistResult, String> {
	// Resolve through the bundled-first helper so a vendored gh works without
	// the user installing it. A missing gh is an actionable, friendly error.
	let mut cmd = crate::deps::command_for(crate::deps::TOOL_GH).map_err(|e| {
		format!(
			"{e} Sharing sessions also needs a signed-in GitHub account — run `gh auth login` after installing it."
		)
	})?;
	cmd.arg("gist").arg("create").arg(&args.path);
	if args.public.unwrap_or(false) {
		cmd.arg("--public");
	} else {
		cmd.arg("--secret");
	}

	let output = cmd
		.output()
		.map_err(|e| format!("Failed to run `gh gist create`: {e}"))?;

	if !output.status.success() {
		let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
		let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
		let msg = if !stderr.is_empty() { stderr } else { stdout };
		return Err(if msg.is_empty() {
			"`gh gist create` failed".to_string()
		} else {
			msg
		});
	}

	// `gh gist create` prints the gist URL to stdout.
	let url = String::from_utf8_lossy(&output.stdout).trim().to_string();
	if url.is_empty() {
		return Err("`gh gist create` did not return a URL".to_string());
	}
	Ok(ShareGistResult { url })
}
