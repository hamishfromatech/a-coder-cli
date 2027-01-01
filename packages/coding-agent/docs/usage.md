# Usage

This page collects day-to-day usage details that do not fit on the quickstart page.

## Interactive Mode

<p align="center"><img src="images/interactive-mode.png" alt="Interactive Mode" width="600"></p>

The interface has four main areas:

- **Startup header** - shortcuts, loaded context files, prompt templates, skills, and extensions
- **Messages** - user messages, assistant responses, tool calls, tool results, notifications, errors, and extension UI
- **Editor** - where you type; border color indicates the current thinking level
- **Footer** - working directory, session name, token/cache usage, cost, context usage, and current model

The editor can be replaced temporarily by built-in UI such as `/settings` or by custom extension UI.

### Editor Features

| Feature | How |
|---------|-----|
| File reference | Type `@` to fuzzy-search project files |
| Path completion | Press Tab to complete paths |
| Multi-line input | Shift+Enter, or Ctrl+Enter on Windows Terminal |
| Images | Paste with Ctrl+V, Alt+V on Windows, or drag into the terminal |
| Shell command | `!command` runs and sends output to the model |
| Hidden shell command | `!!command` runs without sending output to the model |
| External editor | Ctrl+G opens `externalEditor`, `$VISUAL`, `$EDITOR`, Notepad on Windows, or `nano` elsewhere |
| Prompt history | Up/Down browses; Ctrl+R opens a searchable list and inserts the choice into the editor |
| Transcript | Ctrl+Shift+T opens the verbose scrollback; `/` searches it, `n`/`N` jump between matches |

See [Keybindings](keybindings.md) for all shortcuts and customization.

## Slash Commands

Type `/` in the editor to open command completion. Extensions can register custom commands, skills are available as `/skill:name`, and prompt templates expand via `/templatename`. `/help` opens a searchable command list; an unknown slash command is reported in the editor instead of being sent to the model.

| Command | Description |
|---------|-------------|
| `/help [filter]` | Browse and search every built-in, prompt, extension, and skill command |
| `/login`, `/logout` | Manage OAuth or API-key credentials, including provider base URLs for local servers |
| `/model` | Switch models |
| `/scoped-models` | Enable/disable models for Ctrl+P cycling |
| `/settings` | Full settings list: thinking level, theme, TUI mode, message delivery, transport, computer use, and more |
| `/resume` | Pick from previous sessions |
| `/search <text>` | Search stored sessions by transcript text, name, or folder; selecting a hit resumes it |
| `/sessions [archive\|compact]` | Session-store stats; `archive` moves one to `.trash`; `compact [apply]` drops redundant metadata entries |
| `/skills [conflicts [name]]` | Loaded skills and collisions; `/skills open <name> [skipped]`, `/skills disable <name>`, `/skills disabled`, `/skills enable <path>` |
| `/open [external\|<path>]` | Page the last full tool output; `external` or a path opens the system editor |
| `/image [open\|save [path]\|copy]` | Act on the last image: open the original, save it, or copy its path |
| `/new` | Start a new session |
| `/name <name>` | Set session display name |
| `/session` | Show session file, ID, messages, tokens, and cost |
| `/tree` | Jump to any point in the session and continue from there |
| `/trust` | Save project trust decision for future sessions |
| `/fork` | Create a new session from a previous user message |
| `/clone` | Duplicate the current active branch into a new session |
| `/compact [prompt]` | Manually compact context, optionally with custom instructions |
| `/copy` | Copy selection or the last assistant message to clipboard (ctrl+x) |
| `/export [file]` | Export session to HTML or JSONL |
| `/import <file>` | Import and resume a session from a JSONL file |
| `/share` | Upload as private GitHub gist with shareable HTML link |
| `/workflows` | List saved workflows and runs; drill into agents, stop/pause runs, save a run's script as a command |
| `/schedule [request]` | Schedule a task in plain English (`/schedule every weekday at 9am review CI`); no argument lists tasks |
| `/cron` | Scheduled tasks: `/cron` lists, `/cron add <name> every:30m\|daily:HH:MM\|weekly:mon,wed@HH:MM\|once:<ISO> <prompt>`, plus run/pause/resume/remove |
| `/mcp [reconnect [server]]` | Show connected MCP servers, tool counts, and errors; `reconnect` re-connects and re-discovers |
| `/llama` | Show llama.cpp server build, context, vision, thinking support, and loaded model controls |
| `/memory` | Open the persistent `MEMORY.md` notes file |
| `/office` | The virtual office: AI coworkers, errands, huddles (2D/3D) |
| `/output-style` | Set the assistant's output style |
| `/theme` | Browse themes with live preview; Enter saves, Esc restores |
| `/permission`, `/permissions` | Set the permission mode; manage allow/deny rules |
| `/plan` | Toggle plan mode |
| `/subagents` | List running and completed background subagents |
| `/tasks` | Open the persistent task graph: open work first, then the completed history tail (older completed tasks are auto-archived; `/tasks` shows them as a count) |
| `/think`, `/thinking` | Set the thinking level |
| `/todos` | Toggle the todo list display |
| `/context` | Show context-window usage |
| `/doctor` | Diagnose version, config, auth, MCP, and the session store |
| `/debug` | Show the current debug/status dump |
| `/clear` | Clear the conversation in place |
| `/diff` | Show working-tree changes the session made |
| `/reload` | Re-read settings, keybindings, extensions, skills, prompts, themes, and MCP servers; reports elapsed time and resource changes |
| `/hotkeys` | Show all keyboard shortcuts |
| `/changelog` | Display version history |
| `/quit` | Quit a-coder |

## Running Tasks

Down (with an empty editor), Shift+Down, or Ctrl+Shift+B opens the unified running-tasks viewer: background bash processes and background sub-agents in one list, running and finished (`h` toggles finished). Enter opens the live view — a sub-agent timeline or the process output tail — and `k` stops the selected task.

In the detail view: `c` copies the final result (or failure), `o` opens the event log in `$EDITOR`, `y` copies the log path, `d` shows a kept worktree's `git status` + `--stat`, and `r` re-runs a finished sub-agent with its original prompt, model, isolation, and teammate binding. Finished sub-agents lead with their final answer, so the timeline below is the audit trail rather than the outcome.

## Dynamic Workflows

A workflow is a saved JavaScript script (`.a-coder-cli/workflows/*.js`) that orchestrates many background subagents from code the model writes — built for work larger than one context window: codebase audits, batch migrations, cross-checked research. The script holds the loop, the branching, and the intermediate results; your session only receives the final answer. You never write the orchestration yourself; the model authors the script, saves it, and runs it.

Three ways to run one:

- Run a saved workflow as a slash command: `/<name>`.
- Include the keyword **ultracode** in a typed prompt — the model authors a workflow for the task and runs it instead of working turn by turn (disable with `workflowKeywordTrigger: false` in settings).
- On the fleet side: `a-coder cloud spawn <repo> [prompt...] --workflow <name>` drives a headless cloud task with a saved workflow.

While a run executes, a live per-phase progress block renders below the editor; `/workflows` lists runs, drills into per-agent status and live agents, stops runs or single agents, pauses/resumes, and saves a run's script as a command. Interrupted runs resume from persisted state (`run_workflow` with `resume: "<runId>"`) — completed agents whose prompts are unchanged replay from cache, everything from the first changed prompt onward reruns. See [SOPs & Workflows](sops.md) for the format and worked examples.

## Message Queue

You can submit messages while the agent is still working:

- **Enter** queues a steering message, delivered after the current assistant turn finishes executing its tool calls.
- **Alt+Enter** queues a follow-up message, delivered after the agent finishes all work.
- **Escape** aborts and restores queued messages to the editor.
- **Alt+Up** retrieves queued messages back to the editor.

On Windows Terminal, Alt+Enter is fullscreen by default. Remap it as described in [Terminal setup](terminal-setup.md) if you want a-coder to receive the shortcut.

Configure delivery in [Settings](settings.md) with `steeringMode` and `followUpMode`.

## Adjust the terminal

Fullscreen mode, the default, keeps the editor and status area fixed while the transcript scrolls within the terminal window. Regular mode uses the terminal's normal scrollback. Choose a mode through `/settings` or `--tui-mode`.

Terminals vary in mouse input, keyboard shortcuts, and inline image support. See [Keybindings](keybindings.md) for every configurable shortcut and run `/hotkeys` to inspect the shortcuts active in your current session.

The terminal tab title tracks activity: `◐` while the agent is running, `●` while it is waiting on you (approval, question, permission), and no glyph when idle — useful when the terminal is in the background.

## Scheduled Tasks

Scheduled tasks run a prompt on a schedule in a project, without you typing it. You do not need to learn cron syntax: ask the agent in plain English and it creates the task with the `schedule_task` tool.

```
Schedule a task every weekday at 9am to review overnight CI failures and summarize what needs attention.
Schedule a task every 30 minutes to run the test suite and report new failures.
Schedule a task on commit to summarize the latest commit and flag follow-ups.
Schedule a task tomorrow at 2pm to check the deploy.
```

From the terminal you can also use `/schedule <request>` as a shortcut, or create one from the desktop's **Scheduled** sidebar panel.

The agent parses common phrases such as "every 30 minutes", "daily at 6pm", "every weekday at 9am", "Monday and Friday at 10:00", "tomorrow at 2pm", "in 2 hours", "after each turn", and "when a commit lands". Times use the local timezone. If the timing is ambiguous, the agent asks rather than guessing.

The structured form remains available for scripts and power users:

```
/cron add "Morning CI triage" daily:09:00 Review overnight CI failures and summarize what needs attention.
/cron add "Test loop" every:30m Run the test suite; fix or report failures.
/cron add "Weekday review" weekly:mon,wed,fri@09:00 Review the previous day's changes.
/cron add "Commit watch" on:commit Summarize the latest commit and flag anything that needs a follow-up issue.
```

Schedules are `every:<n>m|h|d` (minimum 5 minutes), `daily:HH:MM` local time, `weekly:<days>@HH:MM` using `mon,wed,fri` or `1,3,5` (0 = Sunday), `once:<ISO date>` (one-shot; disables itself after firing), or an **event trigger**: `on:turn-end` (fires after the agent finishes a turn in the project — coalesced by a quiet period, default 30 minutes, so the task's own runs don't loop) or `on:commit` (fires once per new commit in the project; several commits between checks coalesce into one run). Jobs are scoped to the project (cwd) they were created in and persist in `~/.a-coder/cli/agent/cron/jobs.json`.

Each routine also has an overlap policy (`skip_if_active`, `coalesce_if_active`, or `always_enqueue`), a missed-window policy (`run_once` or `skip_missed`), optional non-secret inputs, and revision history. One engine process per machine owns the scheduler lease in `~/.a-coder/cli/agent/cron/scheduler.lock`; other tabs/desktop sessions do not fire scheduled windows and instead spool `turn_end` events for the owner. The lease is released on exit, and a dead owner's lease is taken over immediately. This is what prevents the same 08:00 window from firing once per open tab. Scheduled work uses `cron.model` when set, otherwise `subagentModel`, then the default chat model — never the job session's pinned model. The chosen model and its source are recorded on each run, and an explicitly configured model that is missing or unauthenticated fails the run instead of silently falling back. By default each fire runs in an **isolated background subagent**: its own context and turn budget, a live progress card in the session, and a final result returned to the chat. Turn the new-job **Run in an isolated subagent** option off to run a normal live-session turn instead. The terminal can view, set, or clear the scheduled-task model with `/cron model`, `/cron model <provider/model>`, and `/cron model clear`. Inputs are substituted into the task as `{{name}}`; `/cron run <name> key=value` overrides them for one manual run. `/cron history <name>` lists revisions and `/cron restore <name> <revision-id|vN>` restores a configuration snapshot. Runtime state (project, session pointer, run history) is not part of the snapshot.

When a job fires, the agent receives the task as an instruction to execute now, not a reminder to ask about. Its prompt is delivered to the project's active session — queued behind a running turn — so the work and its report land right in your conversation. If the project has no open session, the run executes in a background session for that project (continuity: repeat runs reuse the same session) and lands in the session tree. Fires are bounded (15-minute abort) and run unattended: the run binds the `allow` permission mode for its duration (inherited by its sub-agent, restored afterwards), so headless jobs can write files and run commands. A scheduled run never changes your global permission mode. PreToolUse hooks and plan mode still apply — only schedule work you trust the agent to do. Tasks fire while A-Coder is running; a missed time fires on the first tick after the app starts again.

A job can belong to a session instead of running somewhere of its own: `sessionId` (the `schedule_task` tool, or a job created through the platform's cron API) makes the schedule a **trigger on that session** — each fire goes to it, behind a turn it is in, rather than minting a `cron-<job>` session every time. That is how "remind me in this conversation every morning" works.

Manage: `/cron` or `/schedule` lists jobs; `/cron run|pause|resume|remove <name>` manages them; `/cron history <name>` and `/cron restore <name> <revision-id|vN>` inspect and roll back configuration. The agent can also list, edit, pause, resume, delete, run, inspect revisions, or restore a task through `schedule_task`. The engine pushes live `cron_update` snapshots to RPC clients (the desktop panel stays in sync automatically).

Every fire is recorded as a run (trigger, delivery, execution mode, status, error, parent session file, subagent id and output log, and a truncated result summary) in `~/.a-coder/cli/agent/cron/runs.json`. If a System One decision model is available, A-Coder also triages the finished run: outcome, whether to notify, whether a retry looks worthwhile, and whether the schedule should be paused. The recommendation is advisory — it is stored on the run and shown in `/cron` and the desktop; nothing retries or pauses automatically. Triage is local-first and falls back to a cloud decision model only when `settings.decisions` is explicitly configured. Set `cron.triage` to `false` to turn it off. In the desktop, each task opens a detail view with runs, activity, and configuration history, and **Continue** reopens a run's session to pick that conversation back up. Run outcomes, triage recommendations, and pending approvals surface in the desktop **Decisions** inbox, which badges anything that needs you. Use `j`/`k` to move, Enter to open, `x` to dismiss, `s` to snooze, `a` to resolve, and `u` to restore an item from History.

## Sessions

Sessions are saved automatically to `~/.a-coder/cli/agent/sessions/`, organized by working directory.

```bash
a-coder -c                    # Continue most recent session
a-coder -r                    # Browse and select a session
a-coder --no-session          # Ephemeral mode; do not save
a-coder --name "my task"      # Set session display name at startup
a-coder --session <path|id>   # Use a specific session file or session ID
a-coder --fork <path|id>      # Fork a session into a new session file
```

Useful session commands:

- `/session` shows the current session file and ID.
- `/tree` navigates the in-file session tree and can summarize abandoned branches.
- `/fork` creates a new session from an earlier user message.
- `/clone` duplicates the current active branch into a new session file.
- `/compact` summarizes older messages to free context.
- `/search <text>` finds sessions by what was said in them, not just the title.
- `/sessions` reports store size; `/sessions archive` moves a session into the recoverable `.trash` folder; `/sessions compact [apply]` rewrites oversized files while keeping branch/context entries.

See [Sessions](sessions.md) and [Compaction](compaction.md) for details.

## Context Files

a-coder loads `AGENTS.md` or `CLAUDE.md` at startup from:

- `~/.a-coder/cli/agent/AGENTS.md` for global instructions
- parent directories, walking up from the current working directory
- the current directory

Use context files for project conventions, commands, safety rules, and preferences. Disable loading with `--no-context-files` or `-nc`.

### System Prompt Files

Replace the default system prompt with:

- `.a-coder-cli/SYSTEM.md` for a project
- `~/.a-coder/cli/agent/SYSTEM.md` globally

Append to the default prompt without replacing it with `APPEND_SYSTEM.md` in either location.

### Project Trust

On interactive startup, a-coder asks before trusting a project folder that contains project-local settings, resources, or project `.agents/skills` and has no saved decision for the folder or a parent folder in `~/.a-coder/cli/agent/trust.json`. Trusting a project allows a-coder to load `.a-coder-cli/settings.json` and project resources, install missing project packages, and execute project extensions.

Before the trust decision, a-coder loads only context files, user/global extensions, and CLI `-e` extensions so they can handle the `project_trust` event. Project-local extensions, project package-managed extensions, and project settings are loaded only after the project is trusted. This split also applies when switching to a session from a different cwd whose trust has not been resolved in the current process.

Non-interactive modes (`-p`, `--mode json`, and `--mode rpc`) do not show a trust prompt. Without an applicable saved trust decision, they use `defaultProjectTrust` from global settings: `ask` (default) and `never` ignore those project resources, while `always` trusts them. Pass `--approve`/`-a` or `--no-approve`/`-na` to override project trust for one run.

If no extension or saved decision applies, `defaultProjectTrust` controls the fallback behavior. Set it to `"ask"`, `"always"`, or `"never"` in `~/.a-coder/cli/agent/settings.json`, or change it with `/settings`.

`a-coder config` and package commands use the same project trust flow, except `a-coder update` never prompts. Pass `--approve` to trust project-local settings for one command or `--no-approve` to ignore them.

Use `/trust` in interactive mode to save a project trust decision for future sessions, including trust for the immediate parent folder. It writes `~/.a-coder/cli/agent/trust.json` only; the current session is not reloaded, so restart a-coder for changes to take effect.


## Exporting and Sharing Sessions

Use `/export [file]` to write a session to HTML.

Use `/share` to upload a private GitHub gist with a shareable HTML link.

Exports redact recognizable credentials before writing — provider API keys, `Bearer` tokens, JWTs, PEM private keys, and `key: value` secret assignments become `[REDACTED]`. Review the file anyway if the transcript contains unusual secret formats.

If you use a-coder for open source work and want to publish sessions for model, prompt, tool, and evaluation research, see [`badlogic/pi-share-hf`](https://github.com/badlogic/pi-share-hf). It publishes sessions to Hugging Face datasets.

## CLI Reference

```bash
a-coder [options] [@files...] [messages...]
```

### Package Commands

```bash
a-coder install <source> [-l]     # Install package, -l for project-local
a-coder remove <source> [-l]      # Remove package
a-coder uninstall <source> [-l]   # Alias for remove
a-coder update [source|self]        # Update a-coder only, or one package source
a-coder update --all              # Update a-coder and packages; reconcile pinned git refs
a-coder update --extensions       # Update packages only; reconcile pinned git refs
a-coder update --self             # Update a-coder only
a-coder update --extension <src>  # Update one package
a-coder list                      # List installed packages
a-coder config                    # Enable/disable package resources
a-coder doctor [--json]           # Diagnose version, config, auth, MCP, and the session store
```

These commands manage packages; `a-coder update` can update the a-coder CLI installation. To uninstall a-coder itself, see [Quickstart](quickstart.md#uninstall). `a-coder config` and project package commands accept `--approve`/`--no-approve` to trust or ignore project-local settings for one command. `a-coder update` never prompts for project trust.

See [Packages](packages.md) for package sources and security notes.

### Modes

| Flag | Description |
|------|-------------|
| default | Interactive mode |
| `-p`, `--print` | Print response and exit |
| `--mode json` | Output all events as JSON lines; see [JSON mode](json.md) |
| `--mode rpc` | RPC mode over stdin/stdout; see [RPC mode](rpc.md) |
| `--rpc-log <path>` | Append a JSONL trace of RPC commands and events (RPC mode) |
| `--export <file>` | Export the current session to HTML and exit |

In print mode, a-coder also reads piped stdin and merges it into the initial prompt:

```bash
cat README.md | a-coder -p "Summarize this text"
```

### Model Options

| Option | Description |
|--------|-------------|
| `--provider <name>` | Provider, such as `anthropic`, `openai`, or `google` |
| `--model <pattern>` | Model pattern or ID; supports `provider/id` and optional `:<thinking>` |
| `--api-key <key>` | API key, overriding environment variables |
| `--thinking <level>` | `off`, `minimal`, `low`, `medium`, `high`, `xhigh` |
| `--models <patterns>` | Comma-separated patterns for Ctrl+P cycling |
| `--list-models [search]` | List available models |

### Session Options

| Option | Description |
|--------|-------------|
| `-c`, `--continue` | Continue the most recent session |
| `-r`, `--resume` | Browse and select a session |
| `--session <path\|id>` | Use a specific session file or partial UUID |
| `--fork <path\|id>` | Fork a session file or partial UUID into a new session |
| `--session-dir <dir>` | Custom session storage directory |
| `--no-session` | Ephemeral mode; do not save |
| `--name <name>`, `-n <name>` | Set session display name at startup |

### Tool Options

| Option | Description |
|--------|-------------|
| `--tools <list>`, `-t <list>` | Allowlist specific built-in, extension, and custom tools |
| `--exclude-tools <list>`, `-xt <list>` | Disable specific built-in, extension, and custom tools |
| `--no-builtin-tools`, `-nbt` | Disable built-in tools but keep extension/custom tools enabled |
| `--no-tools`, `-nt` | Disable all tools |

Built-in tools: `read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`, `todo`, `plan_mode`, `memory`, `schedule_task`, `watch_checks`, `pr_review`, `ask_user_question`, `task_create`, `task_get`, `task_list`, `task_update`, `team_create`, `team_delete`, `send_message`, `skill`, and the opt-in `computer`.

Default-enabled in a new session: `read`, `bash`, `edit`, `write`, `plan_mode`, `memory`, `schedule_task`, `watch_checks`, `ask_user_question`, the `task_*` set, and the `team_*`/`send_message` pair. Enable the rest via `--tools` or the `defaultTools` setting (and `computer` via `computerUse` or `A_CODER_CLI_COMPUTER_USE=1`).

## Pull request review

`pr_review` reviews a pull request from the checkout and leaves the verdict on it, through your own `gh` — no service in the middle.

- `action: "diff"` shows what the pull request changes. Pass `paths` (files or folders) to see part of it; anything past 60,000 characters is cut short, so ask for fewer files at a time.
- `action: "post"` leaves one comment on the pull request and one check on its newest commit: a `verdict` (`pass` or `fail`), a one-line `summary` and the detail in `comment`.
- `action: "pending"` lists the repository's open pull requests that have no verdict on their newest commit (drafts skipped unless `includeDrafts`), each marked never reviewed or with new commits since the last one. A verdict records the commit it went on, so a schedule can ask this repeatedly and review only what changed:

```
/cron add "review the pull requests that need it" --every 30m
```

(or `schedule_task` with the prompt "Use `pr_review` action='pending', then review each pull request it lists.")
- `action: "worktree"` checks the pull request out at its own newest commit (`.a-coder-cli/worktrees/pr-<n>`, fetched from the remote that names the repository), so a review reads the code as it will merge; `remove: true` tears it down.
- `action: "config"` and `action: "set_config"` read and set what this project's reviews are held to — a reviewer name, a few lines of instructions (which ride along with a diff), and the name the check is posted under — kept in `.a-coder-cli/pr-review/config.json`.
- `action: "list_learnings" | "save_learning" | "delete_learning"` manages what this project's reviews learned before — a convention the code follows, a false alarm to avoid — kept in `.a-coder-cli/pr-review/learnings.json`.

Without `pullRequest` it reviews this checkout's pull request for the current branch; `pullRequest` takes a number, a URL or a branch, and `repo` names `owner/name` explicitly. It is not enabled by default: add it with `--tools pr_review` or `defaultTools`.

### Resource Options

| Option | Description |
|--------|-------------|
| `-e`, `--extension <source>` | Load an extension from path, npm, or git; repeatable |
| `--no-extensions` | Disable extension discovery |
| `--skill <path>` | Load a skill; repeatable |
| `--no-skills` | Disable skill discovery |
| `--prompt-template <path>` | Load a prompt template; repeatable |
| `--no-prompt-templates` | Disable prompt template discovery |
| `--theme <path>` | Load a theme; repeatable |
| `--no-themes` | Disable theme discovery |
| `--no-context-files`, `-nc` | Disable `AGENTS.md` and `CLAUDE.md` discovery |

Combine `--no-*` with explicit flags to load exactly what you need, ignoring settings. Example:

```bash
a-coder --no-extensions -e ./my-extension.ts
```

### Other Options

| Option | Description |
|--------|-------------|
| `--system-prompt <text>` | Replace default prompt; context files and skills are still appended |
| `--append-system-prompt <text>` | Append to system prompt |
| `--tui-mode <mode>` | TUI rendering: `fullscreen` (default) or `regular` |
| `-d`, `--desktop` | Launch A-Coder Desktop in the current folder |
| `--acp-server [PORT]` | Start the ACP server so the A-Coder IDE can call this CLI as a tool |
| `--login-acoder [google\|github]` | Sign in to an A-Coder account (reuses IDE auth + backend models) |
| `--offline` | Disable startup network operations for this run |
| `--verbose` | Force verbose startup |
| `-a`, `--approve` | Trust project-local files for this run |
| `-na`, `--no-approve` | Ignore project-local files for this run |
| `-h`, `--help` | Show help |
| `-v`, `--version` | Show version |

### File Arguments

Prefix files with `@` to include them in the message:

```bash
a-coder @prompt.md "Answer this"
a-coder -p @screenshot.png "What's in this image?"
a-coder @code.ts @test.ts "Review these files"
```

### Examples

```bash
# Interactive with initial prompt
a-coder "List all .ts files in src/"

# Non-interactive
a-coder -p "Summarize this codebase"

# Non-interactive with piped stdin
cat README.md | a-coder -p "Summarize this text"

# Named one-shot session
a-coder --name "release audit" -p "Audit this repository"

# Different model
a-coder --provider openai --model gpt-4o "Help me refactor"

# Model with provider prefix
a-coder --model openai/gpt-4o "Help me refactor"

# Model with thinking level shorthand
a-coder --model sonnet:high "Solve this complex problem"

# Limit model cycling
a-coder --models "claude-*,gpt-4o"

# Read-only mode
a-coder --tools read,grep,find,ls -p "Review the code"

# Disable one extension or built-in tool while keeping the rest available
a-coder --exclude-tools ask_user_question
```

### Environment Variables

| Variable | Description |
|----------|-------------|
| `A_CODER_CLI_CODING_AGENT_DIR` | Override config directory; default is `~/.a-coder/cli/agent` |
| `A_CODER_CLI_CODING_AGENT_SESSION_DIR` | Override session storage directory; overridden by `--session-dir` |
| `A_CODER_CLI_PACKAGE_DIR` | Override package directory, useful for Nix/Guix store paths |
| `A_CODER_CLI_OFFLINE` | Disable startup network operations, including update checks, package update checks, and install/update telemetry |
| `A_CODER_CLI_SKIP_VERSION_CHECK` | Skip the a-coder version update check at startup. This prevents the GitHub releases latest-version request |
| `A_CODER_CLI_TELEMETRY` | Override install/update telemetry and provider attribution headers: `1`/`true`/`yes` or `0`/`false`/`no`. This does not disable update checks |
| `PI_HYPERLINKS` | Terminal-capability override (pi-tui library): OSC 8 hyperlink detection, `1`, `0`, or unset for auto |
| `PI_IMAGE_PROTOCOL` | Terminal-capability override (pi-tui library): `kitty`, `iterm2`, `none`, or unset for auto |
| `PI_TRUE_COLOR` | Terminal-capability override (pi-tui library): truecolor detection, `1`, `0`, or unset for auto |
| `VISUAL`, `EDITOR` | Fallback external editor for Ctrl+G when `externalEditor` is unset; defaults to Notepad on Windows and `nano` elsewhere |

## Design Principles

A-Coder keeps the core small and pushes workflow-specific behavior into extensions, skills, prompt templates, packages, and workflows.

By default it ships a strong-but-boring core: a durable default toolset (including a persistent task graph, cross-session memory, agent teams, plan mode, and MCP servers), permission modes with policy rules, and session management. Anything opinionated stays replaceable: run in `--permission-mode allow` or containerize for isolation, build your own confirmation flows and compaction with extensions, and drive multi-agent runs with workflows you author in JavaScript.


## First-run and tray (desktop)

The desktop app starts with the same engine settings as the CLI. The tray menu shows the active-session status (Idle / Working / Needs input), exposes **New Session** and **Toggle HUD**, and keeps the **Keep Running in Tray** check in sync with `minimizeToTray`. Tray actions work while the main window is hidden.

The composer attaches files and images with the paperclip (or by dropping them anywhere in the app). Images are sent as vision content; text and code files are inlined into the prompt; larger text and binary files are passed as absolute path references. Dropped images and files can also be dragged from the **Files** panel, or attached with its hover paperclip. Up to 8 files are allowed per message, and oversized images are downscaled to a 2048px long edge before sending.

Approvals queued from extensions render as one floating card stack with position, previous/next, and same-tool **Allow all / Deny all**; inline approval rows still anchor the current request to its tool call.

Call mode calibrates the microphone noise floor at call start. The **Mic sensitivity** slider lowers or raises the speech gate above that floor; quiet and loud microphones both open without the orb clipping (mic and TTS levels use square-root normalization). Huddle calls use the same calibration.

Settings → Voice supports local and custom providers for both directions. **Speech-to-text** is either **Local (pi-voice)**, using the Pi Voice transcribe.cpp engine with a downloaded, checksum-verified model (default Parakeet Unified EN 0.6B; ffmpeg is required to decode recorded audio) or **Custom endpoint** using any OpenAI-compatible `/v1/audio/transcriptions` server. **Text-to-speech** is either **Local (PTTS)**, running Phonon on this device via a small Python backend using the `ptts` package (`uv tool install ptts` or `pip install ptts`; the default model downloads and caches on first use), or **Custom endpoint** using any OpenAI-compatible `/v1/audio/speech` server.
