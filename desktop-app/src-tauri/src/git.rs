use std::path::Path;

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum FileStatus {
	Modified,
	Added,
	Deleted,
	Renamed,
	Untracked,
}

#[derive(Debug, Clone, Serialize)]
pub struct GitFileChange {
	pub path: String,
	pub status: FileStatus,
	/// True when the change is staged in the index; false when only the working tree has it.
	pub staged: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct GitBranch {
	pub name: String,
	pub ahead: u32,
	pub behind: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct GitStatus {
	pub branch: Option<GitBranch>,
	pub staged: Vec<GitFileChange>,
	pub unstaged: Vec<GitFileChange>,
	pub untracked: Vec<GitFileChange>,
}

/// Run `git status --porcelain=v1 --branch` inside `cwd` and parse the result.
/// Errors with a string if git is missing or the directory is not a repo.
#[tauri::command]
pub fn git_status(cwd: String) -> Result<GitStatus, String> {
	let cwd_path = Path::new(&cwd);
	if !cwd_path.exists() {
		return Err(format!("Directory does not exist: {cwd}"));
	}

	let output = crate::deps::command_for(crate::deps::TOOL_GIT)
		.map_err(|e| e.to_string())?
		.args([
			"status",
			"--porcelain=v1",
			"--branch",
			"--untracked-files=normal",
		])
		.current_dir(cwd_path)
		.output()
		.map_err(|e| format!("Git could not be started: {e}"))?;

	if !output.status.success() {
		let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
		// An empty stderr with non-zero status usually means not a git repo.
		if stderr.is_empty() {
			return Err("This folder is not a git repository.".to_string());
		}
		return Err(stderr);
	}

	let stdout = String::from_utf8_lossy(&output.stdout);
	parse_git_status(&stdout)
}

/// Content of a path at a revision, for the IDE's diff view.
/// `rev` is "HEAD" (last commit) or "index" (staged snapshot). A missing blob
/// (new/deleted file) is `None`, which the viewer renders as an empty side.
#[tauri::command]
pub fn git_file_content(cwd: String, path: String, rev: String) -> Result<Option<String>, String> {
	let cwd_path = Path::new(&cwd);
	if !cwd_path.exists() {
		return Err(format!("Directory does not exist: {cwd}"));
	}
	let spec = if rev == "index" {
		format!(":{path}")
	} else {
		format!("HEAD:{path}")
	};
	let output = crate::deps::command_for(crate::deps::TOOL_GIT)
		.map_err(|e| e.to_string())?
		.args(["show", &spec])
		.current_dir(cwd_path)
		.output()
		.map_err(|e| format!("Git could not be started: {e}"))?;
	if !output.status.success() {
		// New file (index) or deleted file (HEAD): no blob, not an error.
		return Ok(None);
	}
	Ok(Some(String::from_utf8_lossy(&output.stdout).into_owned()))
}

/// Run `git diff [--staged] -- <path>` and return the unified diff text.
/// `staged` controls whether we look at the index or the working tree.
#[tauri::command]
pub fn git_diff(cwd: String, path: String, staged: bool) -> Result<String, String> {
	let cwd_path = Path::new(&cwd);
	if !cwd_path.exists() {
		return Err(format!("Directory does not exist: {cwd}"));
	}

	let mut args: Vec<&str> = vec!["diff"];
	if staged {
		args.push("--staged");
	}
	args.push("--no-color");
	args.push("--");
	args.push(&path);

	let output = crate::deps::command_for(crate::deps::TOOL_GIT)
		.map_err(|e| e.to_string())?
		.args(&args)
		.current_dir(cwd_path)
		.output()
		.map_err(|e| format!("Git could not be started: {e}"))?;

	if !output.status.success() {
		let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
		if !stderr.is_empty() {
			return Err(stderr);
		}
	}

	Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// Result of a branch-scope diff: the resolved base ref (None when the repo
/// has no upstream/base to compare against and HEAD was used) plus the
/// unified diff from that base's merge-base to the working tree.
#[derive(Debug, Clone, Serialize)]
pub struct GitBranchDiff {
	pub base: Option<String>,
	pub diff: String,
}

fn git_output(cwd: &Path, args: &[&str]) -> Result<std::process::Output, String> {
	crate::deps::command_for(crate::deps::TOOL_GIT)
		.map_err(|e| e.to_string())?
		.args(args)
		.current_dir(cwd)
		.output()
		.map_err(|e| format!("Git could not be started: {e}"))
}

/// Prefer the branch upstream; otherwise fall back to a local main/master or
/// its origin ref. Returns (rev to diff from, human label).
fn git_branch_base(cwd: &Path) -> Option<(String, String)> {
	if let Ok(out) = git_output(
		cwd,
		&["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"],
	) {
		if out.status.success() {
			let name = String::from_utf8_lossy(&out.stdout).trim().to_string();
			if !name.is_empty() {
				return Some((name.clone(), name));
			}
		}
	}
	for candidate in ["origin/HEAD", "origin/main", "origin/master", "main", "master"] {
		if let Ok(out) = git_output(cwd, &["rev-parse", "--verify", "--quiet", candidate]) {
			if out.status.success() {
				// origin/HEAD is a symbolic ref; show what it points at.
				let label = git_output(cwd, &["rev-parse", "--abbrev-ref", candidate])
					.ok()
					.filter(|o| o.status.success())
					.map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
					.filter(|s| !s.is_empty())
					.unwrap_or_else(|| candidate.to_string());
				return Some((candidate.to_string(), label));
			}
		}
	}
	None
}

/// Diff the branch from its merge-base with the base ref to the working tree
/// (committed branch changes plus tracked uncommitted edits).
#[tauri::command]
pub fn git_branch_diff(cwd: String) -> Result<GitBranchDiff, String> {
	let cwd_path = Path::new(&cwd);
	if !cwd_path.exists() {
		return Err(format!("Directory does not exist: {cwd}"));
	}

	let (base_ref, base_label) = match git_branch_base(cwd_path) {
		Some((reference, label)) => (reference, Some(label)),
		None => ("HEAD".to_string(), None),
	};

	let merge_base = git_output(cwd_path, &["merge-base", &base_ref, "HEAD"])
		.ok()
		.filter(|o| o.status.success())
		.map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
		.filter(|s| !s.is_empty())
		.unwrap_or_else(|| base_ref.clone());

	let output = git_output(cwd_path, &["diff", "--no-color", "--no-ext-diff", &merge_base])?;
	if !output.status.success() {
		let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
		if !stderr.is_empty() {
			return Err(stderr);
		}
	}
	Ok(GitBranchDiff {
		base: base_label,
		diff: String::from_utf8_lossy(&output.stdout).into_owned(),
	})
}

fn parse_git_status(raw: &str) -> Result<GitStatus, String> {
	let mut branch: Option<GitBranch> = None;
	let mut staged: Vec<GitFileChange> = Vec::new();
	let mut unstaged: Vec<GitFileChange> = Vec::new();
	let mut untracked: Vec<GitFileChange> = Vec::new();

	for line in raw.lines() {
		if line.is_empty() {
			continue;
		}

		// Porcelain v1 header: `## <branch>...<upstream> [ahead N, behind M]`.
		if let Some(rest) = line.strip_prefix("## ") {
			let (name, counts) = match rest.split_once('[') {
				Some((name, counts)) => (name.trim(), Some(counts.trim_end_matches(']'))),
				None => (rest.trim(), None),
			};
			let name = name
				.split_once("...")
				.map(|(local, _upstream)| local)
				.unwrap_or(name)
				.trim();
			let name = name
				.strip_prefix("No commits yet on ")
				.unwrap_or(name)
				.strip_suffix(" (no branch)")
				.unwrap_or(name)
				.trim();
			let (mut ahead, mut behind) = (0u32, 0u32);
			if let Some(counts) = counts {
				for part in counts.split(',') {
					let part = part.trim();
					if let Some(value) = part.strip_prefix("ahead ") {
						ahead = value.trim().parse().unwrap_or(0);
					} else if let Some(value) = part.strip_prefix("behind ") {
						behind = value.trim().parse().unwrap_or(0);
					}
				}
			}
			branch = Some(GitBranch {
				name: if name.is_empty() {
					"HEAD".to_string()
				} else {
					name.to_string()
				},
				ahead,
				behind,
			});
			continue;
		}

		// Ignored files are not part of the working tree.
		if line.starts_with("!! ") {
			continue;
		}

		// Untracked files use '??'.
		if let Some(rest) = line.strip_prefix("?? ") {
			untracked.push(GitFileChange {
				path: rest.to_string(),
				status: FileStatus::Untracked,
				staged: false,
			});
			continue;
		}

		// Porcelain v1 entries are exactly `XY path`: X is index status,
		// Y is working-tree status, and the path follows the first space.
		if line.len() < 4 {
			continue;
		}

		let bytes = line.as_bytes();
		let x = bytes[0] as char;
		let y = bytes[1] as char;
		let raw_path = line[3..].to_string();
		let path = raw_path
			.rsplit_once(" -> ")
			.map(|(_old, new)| new.to_string())
			.unwrap_or(raw_path);

		if x != ' ' && x != '?' {
			if let Some(status) = map_status(x) {
				staged.push(GitFileChange {
					path: path.clone(),
					status,
					staged: true,
				});
			}
		}
		if y != ' ' && y != '?' {
			if let Some(status) = map_status(y) {
				unstaged.push(GitFileChange {
					path,
					status,
					staged: false,
				});
			}
		}
	}

	Ok(GitStatus {
		branch,
		staged,
		unstaged,
		untracked,
	})
}

fn map_status(code: char) -> Option<FileStatus> {
	match code {
		'M' => Some(FileStatus::Modified),
		'A' => Some(FileStatus::Added),
		'D' => Some(FileStatus::Deleted),
		'R' => Some(FileStatus::Renamed),
		'C' => Some(FileStatus::Added),
		'T' => Some(FileStatus::Modified),
		// Unmerged entries (UU/AA/DU/...) still need to surface in the panel.
		'U' => Some(FileStatus::Modified),
		_ => None,
	}
}

fn run_git(cwd: &Path, args: &[&str]) -> Result<String, String> {
	let output = crate::deps::command_for(crate::deps::TOOL_GIT)
		.map_err(|e| e.to_string())?
		.args(args)
		.current_dir(cwd)
		.output()
		.map_err(|e| format!("Git could not be started: {e}"))?;
	if !output.status.success() {
		// Report both streams. Git hooks (pre-commit, commit-msg) write diagnostics to stdout,
		// so returning only stderr showed "husky - pre-commit script failed (code 1)" with no
		// list of the files that actually broke the build.
		let mut message = String::from_utf8_lossy(&output.stdout).trim().to_string();
		let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
		if !stderr.is_empty() {
			if !message.is_empty() {
				message.push('\n');
			}
			message.push_str(&stderr);
		}
		if message.is_empty() {
			return Err("git command failed".to_string());
		}
		return Err(message);
	}
	Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// Stage the given paths (git add --).
#[tauri::command]
pub fn git_stage(cwd: String, paths: Vec<String>) -> Result<(), String> {
	if paths.is_empty() {
		return Ok(());
	}
	let cwd_path = Path::new(&cwd);
	if !cwd_path.exists() {
		return Err(format!("Directory does not exist: {cwd}"));
	}
	let mut args: Vec<&str> = vec!["add", "--"];
	for path in &paths {
		args.push(path);
	}
	run_git(cwd_path, &args).map(|_out| ())
}

/// Unstage the given paths (git reset HEAD --). Works on empty-repo index too.
#[tauri::command]
pub fn git_unstage(cwd: String, paths: Vec<String>) -> Result<(), String> {
	if paths.is_empty() {
		return Ok(());
	}
	let cwd_path = Path::new(&cwd);
	if !cwd_path.exists() {
		return Err(format!("Directory does not exist: {cwd}"));
	}
	let mut args: Vec<&str> = vec!["reset", "HEAD", "--"];
	for path in &paths {
		args.push(path);
	}
	run_git(cwd_path, &args).map(|_out| ())
}

/// Discard working-tree changes to a tracked path (git checkout -- path).
#[tauri::command]
pub fn git_discard(cwd: String, path: String) -> Result<(), String> {
	let cwd_path = Path::new(&cwd);
	if !cwd_path.exists() {
		return Err(format!("Directory does not exist: {cwd}"));
	}
	run_git(cwd_path, &["checkout", "--", &path]).map(|_out| ())
}

/// Summary of what is staged: a stat line and the diff itself, capped so a huge
/// commit does not blow the prompt budget.
#[derive(Debug, Clone, Serialize)]
pub struct StagedDiff {
	pub stat: String,
	pub diff: String,
	/// True when the diff was truncated to `limit` bytes.
	pub truncated: bool,
}

const STAGED_DIFF_LIMIT: usize = 24_000;

/// Staged diff (`git diff --cached`) plus its stat, for the commit-message prompt.
#[tauri::command]
pub fn git_staged_diff(cwd: String, limit: Option<usize>) -> Result<StagedDiff, String> {
	let cwd_path = Path::new(&cwd);
	if !cwd_path.exists() {
		return Err(format!("Directory does not exist: {cwd}"));
	}
	let stat = run_git(cwd_path, &["diff", "--cached", "--stat"])?;
	let diff = run_git(cwd_path, &["diff", "--cached"])?;

	let cap = limit.unwrap_or(STAGED_DIFF_LIMIT);
	// Truncate on a char boundary; the diff is UTF-8 and slicing mid-char panics.
	let (diff, truncated) = if diff.len() > cap {
		let mut end = cap;
		while end > 0 && !diff.is_char_boundary(end) {
			end -= 1;
		}
		(format!("{}\n... [diff truncated]", &diff[..end]), true)
	} else {
		(diff, false)
	};

	Ok(StagedDiff { stat, diff, truncated })
}

/// Create a commit from the index with the given message.
/// Returns the short hash of the new commit.
#[tauri::command]
pub fn git_commit(cwd: String, message: String, amend: Option<bool>) -> Result<String, String> {
	let cwd_path = Path::new(&cwd);
	if !cwd_path.exists() {
		return Err(format!("Directory does not exist: {cwd}"));
	}
	let message = message.trim();
	if message.is_empty() {
		return Err("Commit message is empty".to_string());
	}
	let mut args: Vec<&str> = vec!["commit"];
	if amend.unwrap_or(false) {
		args.push("--amend");
	}
	args.push("-m");
	args.push(message);
	run_git(cwd_path, &args)?;
	Ok(run_git(cwd_path, &["rev-parse", "--short", "HEAD"])?
		.trim()
		.to_string())
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn parses_porcelain_v1_branch_and_tracked_changes() {
		let raw = concat!(
			"## feat/desktop-unified-release...origin/feat/desktop-unified-release [ahead 5, behind 97]\n",
			" M desktop-app/src/App.tsx\n",
			"M  desktop-app/src/main.ts\n",
			"?? desktop-app/src/launch.ts\n",
			"!! dist/generated.js\n",
		);
		let status = parse_git_status(raw).expect("parse status");
		let branch = status.branch.expect("branch");
		assert_eq!(branch.name, "feat/desktop-unified-release");
		assert_eq!(branch.ahead, 5);
		assert_eq!(branch.behind, 97);
		assert_eq!(status.unstaged.len(), 1);
		assert_eq!(status.unstaged[0].path, "desktop-app/src/App.tsx");
		assert_eq!(status.unstaged[0].status, FileStatus::Modified);
		assert_eq!(status.staged.len(), 1);
		assert_eq!(status.staged[0].path, "desktop-app/src/main.ts");
		assert_eq!(status.staged[0].status, FileStatus::Modified);
		assert_eq!(status.untracked.len(), 1);
		assert_eq!(status.untracked[0].path, "desktop-app/src/launch.ts");
	}

	#[test]
	fn parses_renames_and_detached_head() {
		let raw = concat!(
			"## HEAD (no branch)\n",
			"R  old/name.ts -> desktop-app/src/new-name.ts\n",
			"?? notes.md\n",
		);
		let status = parse_git_status(raw).expect("parse status");
		assert_eq!(status.branch.expect("branch").name, "HEAD");
		assert_eq!(status.staged.len(), 1);
		assert_eq!(status.staged[0].path, "desktop-app/src/new-name.ts");
		assert_eq!(status.staged[0].status, FileStatus::Renamed);
		assert_eq!(status.untracked[0].path, "notes.md");
	}

	#[test]
	fn parses_branch_without_upstream() {
		let status = parse_git_status("## main\n").expect("parse status");
		let branch = status.branch.expect("branch");
		assert_eq!(branch.name, "main");
		assert_eq!(branch.ahead, 0);
		assert_eq!(branch.behind, 0);
	}
}
