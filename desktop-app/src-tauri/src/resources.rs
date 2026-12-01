use serde::Deserialize;
use serde_json::Value;

use crate::cli::{build_cli_command, reconstructed_path, resolve_cli_path};

#[derive(Debug, Deserialize)]
pub struct CwdArgs {
	pub cwd: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct InstallPackageArgs {
	pub source: String,
	pub local: bool,
	pub cwd: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RemovePackageArgs {
	pub source: String,
	pub local: bool,
	pub cwd: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdatePackageArgs {
	pub source: Option<String>,
	pub cwd: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ToggleResourceArgs {
	pub resource_type: String,
	pub path: String,
	pub enabled: bool,
	pub scope: String,
	pub origin: String,
	pub source: Option<String>,
	pub base_dir: Option<String>,
	pub cwd: Option<String>,
}

fn run_resources_command(cwd: Option<String>, subcommand: Vec<String>) -> Result<Value, String> {
	let cli_path = resolve_cli_path(None)?;
	let mut args: Vec<String> = vec!["resources".into()];
	args.extend(subcommand.iter().cloned());
	args.push("--json".into());
	if let Some(c) = cwd.as_ref().filter(|s| !s.is_empty()) {
		args.push("--cwd".into());
		args.push(c.clone());
	}

	let output = build_cli_command(&cli_path, &args)?
		.current_dir(cwd.as_deref().unwrap_or("."))
		.env("PATH", reconstructed_path())
		.output()
		.map_err(|e| format!("Failed to run resources command: {e}"))?;

	if !output.stderr.is_empty() {
		let err = String::from_utf8_lossy(&output.stderr);
		if !err.trim().is_empty() {
			tracing::warn!("resources command stderr: {}", err);
		}
	}

	let stdout = String::from_utf8_lossy(&output.stdout);
	let trimmed = stdout.trim();
	if trimmed.is_empty() {
		return Err("resources command produced no output".into());
	}

	if let Ok(value) = serde_json::from_str::<Value>(trimmed) {
		return Ok(value);
	}
	// The CLI may print a log line before the payload; fall back to the first
	// complete JSON object in the output.
	if let (Some(start), Some(end)) = (trimmed.find('{'), trimmed.rfind('}')) {
		let slice = &trimmed[start..=end];
		if let Ok(value) = serde_json::from_str::<Value>(slice) {
			return Ok(value);
		}
	}
	Err(format!("Failed to parse resources output: {}", &trimmed[..trimmed.len().min(400)]))
}

#[tauri::command]
pub fn resolve_resources(args: CwdArgs) -> Result<Value, String> {
	run_resources_command(args.cwd, vec!["resolve".into()])
}

#[tauri::command]
pub fn list_packages(args: CwdArgs) -> Result<Value, String> {
	run_resources_command(args.cwd, vec!["list".into()])
}

#[tauri::command]
pub fn install_package(args: InstallPackageArgs) -> Result<Value, String> {
	let mut cmd = vec!["install".into(), "--source".into(), args.source];
	if args.local {
		cmd.push("--local".into());
	}
	run_resources_command(args.cwd, cmd)
}

#[tauri::command]
pub fn remove_package(args: RemovePackageArgs) -> Result<Value, String> {
	let mut cmd = vec!["remove".into(), "--source".into(), args.source];
	if args.local {
		cmd.push("--local".into());
	}
	run_resources_command(args.cwd, cmd)
}

#[tauri::command]
pub fn update_package(args: UpdatePackageArgs) -> Result<Value, String> {
	let mut cmd = vec!["update".into()];
	if let Some(source) = args.source {
		cmd.push("--source".into());
		cmd.push(source);
	}
	run_resources_command(args.cwd, cmd)
}

#[tauri::command]
pub fn toggle_resource(args: ToggleResourceArgs) -> Result<Value, String> {
	let mut cmd = vec![
		"toggle".into(),
		"--type".into(),
		args.resource_type,
		"--path".into(),
		args.path,
		"--enabled".into(),
		if args.enabled {
			"true".into()
		} else {
			"false".into()
		},
		"--scope".into(),
		args.scope,
		"--origin".into(),
		args.origin,
	];
	if let Some(source) = args.source {
		cmd.push("--source".into());
		cmd.push(source);
	}
	if let Some(base_dir) = args.base_dir {
		cmd.push("--baseDir".into());
		cmd.push(base_dir);
	}
	run_resources_command(args.cwd, cmd)
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillDetail {
	pub path: String,
	pub enabled: bool,
	pub name: String,
	pub description: String,
	pub source: String,
	pub scope: String,
	pub origin: String,
}

/// Read the SKILL.md frontmatter for a skill directory. Falls back to the
/// directory name when the file is missing or has no frontmatter.
fn read_skill_header(dir: &std::path::Path) -> (String, String) {
	let candidate = if dir.is_dir() { dir.join("SKILL.md") } else { dir.to_path_buf() };
	let fallback = dir
		.file_stem()
		.map(|s| s.to_string_lossy().to_string())
		.unwrap_or_default();
	let text = match std::fs::read_to_string(&candidate) {
		Ok(text) => text,
		Err(_) => return (fallback, String::new()),
	};
	let body = text.strip_prefix('\u{feff}').unwrap_or(&text);
	let mut lines = body.lines();
	if lines.next().map(str::trim) != Some("---") {
		return (fallback, String::new());
	}
	let mut name: Option<String> = None;
	let mut description: Option<String> = None;
	let mut block: Option<String> = None;
	let mut buffer: Vec<String> = Vec::new();
	for line in lines {
		if line.trim() == "---" {
			break;
		}
		if let Some(key) = block.as_deref() {
			// Folded (`> `) or literal (`| `) continuation lines.
			let trimmed = line.trim();
			if !line.starts_with(' ') && !line.starts_with('\t') && trimmed.contains(':') {
				let joined = buffer.join(" ").trim().to_string();
				if key == "name" {
					name = Some(joined);
				} else {
					description = Some(joined);
				}
				block = None;
				buffer.clear();
			} else {
				if !trimmed.is_empty() {
					buffer.push(trimmed.to_string());
				}
				continue;
			}
		}
		let Some((raw_key, raw_value)) = line.split_once(':') else {
			continue;
		};
		let key = raw_key.trim();
		if key != "name" && key != "description" {
			continue;
		}
		let value = raw_value.trim();
		if value == ">" || value == "|" || value == ">-" || value == "|-" {
			block = Some(key.to_string());
			buffer.clear();
			continue;
		}
		let cleaned = value
			.trim_matches('"')
			.trim_matches('\'')
			.trim()
			.to_string();
		if key == "name" {
			name = Some(cleaned);
		} else {
			description = Some(cleaned);
		}
	}
	if let Some(key) = block {
		let joined = buffer.join(" ").trim().to_string();
		if key == "name" {
			name = Some(joined);
		} else {
			description = Some(joined);
		}
	}
	(
		name.filter(|n| !n.is_empty()).unwrap_or(fallback),
		description.unwrap_or_default(),
	)
}

/// Skills with their display metadata, for the desktop Capabilities surface.
///
/// `resources resolve` already knows every skill directory and whether it is
/// enabled; this reads each SKILL.md header so the list can show a real name
/// and description instead of a folder slug.
#[tauri::command]
pub fn list_skill_details(args: CwdArgs) -> Result<Vec<SkillDetail>, String> {
	// Scan the skill directories directly: `resources resolve --json` prints a
	// 130KB+ payload and truncates when its stdout is a pipe, so the desktop
	// reads the same folders the resolver walks instead of parsing that blob.
	let mut roots: Vec<(std::path::PathBuf, &str)> = Vec::new();
	if let Some(home) = std::env::var_os("HOME").map(std::path::PathBuf::from) {
		roots.push((home.join(".a-coder/cli/agent/skills"), "user"));
		roots.push((home.join(".agents/skills"), "user"));
	}
	if let Some(cwd) = args.cwd.as_deref().filter(|c| !c.is_empty()) {
		let dir = std::path::PathBuf::from(cwd);
		roots.push((dir.join(".a-coder-cli/skills"), "project"));
		roots.push((dir.join(".agents/skills"), "project"));
	}

	let mut out: Vec<SkillDetail> = Vec::new();
	let mut seen = std::collections::HashSet::new();
	for (root, scope) in roots {
		let Ok(entries) = std::fs::read_dir(&root) else {
			continue;
		};
		for entry in entries.flatten() {
			let path = entry.path();
			if !path.is_dir() {
				continue;
			}
			let canonical = std::fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
			if !seen.insert(canonical.clone()) {
				continue;
			}
			let header = canonical.join("SKILL.md");
			if !header.is_file() {
				continue;
			}
			let (name, description) = read_skill_header(&header);
			out.push(SkillDetail {
				path: canonical.to_string_lossy().to_string(),
				enabled: true,
				name,
				description,
				source: String::new(),
				scope: scope.to_string(),
				origin: "top-level".to_string(),
			});
		}
	}
	out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
	Ok(out)
}
