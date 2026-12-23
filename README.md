<p align="center">
  <a href="https://github.com/hamishfromatech/a-coder-cli">
    <img alt="A-Coder" src="website/assets/logo-trans.png" width="128">
  </a>
</p>
<p align="center">
  <a href="https://discord.com/invite/3cU7Bz4UPx"><img alt="Discord" src="https://img.shields.io/badge/discord-community-5865F2?style=flat-square&logo=discord&logoColor=white" /></a>
</p>
<p align="center">
  <img alt="A-Coder CLI — the self-extensible coding agent: workflows, your office, scheduled tasks, activity inbox, and cloud runs" src="website/assets/readme-hero.gif" width="100%">
</p>

> New issues and PRs from new contributors are auto-closed by default. Maintainers review auto-closed issues daily. See [CONTRIBUTING.md](CONTRIBUTING.md).

# A-Coder CLI & Desktop

A self-extensible AI coding agent by [The A-Tech Corporation PTY LTD](https://github.com/hamishfromatech), available two ways:

- **A-Coder CLI** (`a-coder-cli`) — the terminal coding agent. Release installers ship a self-contained Bun engine; npm/source installs need Node 22+ or Bun.
- **A-Coder Desktop** — a native Tauri desktop app (macOS, Windows, Linux) with project workspaces, a session tree, a model picker, a virtual-office team view, scheduled tasks with run history, an activity inbox, and voice mode (speech-to-text / text-to-speech).

Both share the same engine — the agent runtime, tools, and unified multi-provider LLM API — so providers, models, and sessions work identically across the CLI and the desktop app.

### Highlights

- **Multi-provider** — OpenAI (API key and Sign in with ChatGPT), Anthropic, Google, OpenRouter, Kimi, xAI, and custom OpenAI-compatible providers; switch models per session or hotkey cycle.
- **Local model servers** — keyless OpenAI-compatible servers: Ollama, LM Studio, llama.cpp, Unsloth, vLLM, and SGLang. Models are discovered live from the server with real context windows; `/login <provider>` or Settings sets the address.
- **Desktop control** — an opt-in `computer` tool (macOS, Windows, Linux) that the agent can capture screens, click, type, and scroll with, permission-aware and with destructive actions hard-blocked.
- **Browser automation** — a pre-configured chrome-devtools MCP server on fresh installs: navigate, inspect, screenshot, and drive Chrome with an isolated per-session profile and telemetry disabled, zero setup.
- **Sessions** — automatic persistence, resume, tree navigation, forking, sharing, and compaction; a persistent `MEMORY.md` carries notes across sessions.
- **Extensions, skills, and prompt templates** — TypeScript extensions that register tools, commands, markdown transformers, and request-header hooks; skills as loadable playbooks; reusable prompt templates.
- **Workflows** — saved multi-agent JavaScript scripts that orchestrate background subagents; trigger by including the keyword **ultracode** in a prompt, authoring with the `run_workflow` tool, or running a saved workflow as its own slash command. Interrupted runs resume from persisted state.
- **Your Office** — a virtual office where you hire AI coworkers that take errands, join huddles, and are visible working in 2D or 3D.
- **Scheduled tasks (cron)** — run prompts on a schedule (`every:30m`, `daily:09:00`, one-shot) or on events (`on:turn-end`, `on:commit`); every run is recorded, inspectable, and one click to continue. Unattended runs land in continuity sessions with automatic tool permissions.
- **Activity inbox** (desktop) — pending approvals, run outcomes, and failures in one place with an unread badge.
- **Headless + RPC** — `a-coder-cli -p "prompt"` for scripting, `--mode rpc` (JSON over stdio) drives the same engine programmatically — it's what the desktop app speaks.
- **A-Coder Cloud** (optional) — a self-hosted daemon that clones a repo, runs the agent headlessly against a task, checkpoints to a branch, and returns a report and resumable session.

<p align="center">
  <img alt="A-Coder Desktop chat backdrop — cyanotype duotone engraving of a lone engineer with a glowing staff before a colossal broken arch" src="desktop-app/public/ds-assets/filler-bg0.jpg" width="640">
</p>

To learn more:

* Browse the repository on [GitHub](https://github.com/hamishfromatech/a-coder-cli)
* Read the [documentation](packages/coding-agent/docs/index.md), or just ask the agent to explain itself

## All Packages

| Package | Description |
|---------|-------------|
| **[coding-agent](packages/coding-agent)** | Interactive coding agent CLI (`a-coder-cli`) |
| **[desktop-app](desktop-app)** | Native Tauri desktop app (A-Coder Desktop) |
| **[agent](packages/agent)** | Agent runtime with tool calling and state management |
| **[ai](packages/ai)** | Unified multi-provider LLM API (OpenAI, Anthropic, Google, etc.) |
| **[tui](packages/tui)** | Terminal UI library with differential rendering |
| **[cloud](packages/cloud)** | A-Coder Cloud daemon — self-hosted headless agent fleet on a repo |
| **[orchestrator](packages/orchestrator)** | Experimental orchestration package (unstable) |

## Install

### A-Coder CLI

One-line install (downloads the self-contained binary for your platform):

```bash
# macOS / Linux
curl -sSf https://raw.githubusercontent.com/hamishfromatech/a-coder-cli/feat/desktop-unified-release/install-a-coder.sh | bash

# Windows (PowerShell)
powershell -ExecutionPolicy Bypass -c "irm https://raw.githubusercontent.com/hamishfromatech/a-coder-cli/feat/desktop-unified-release/Install-A-Coder.ps1 | iex"
```

This installs the `a-coder-cli` command (symlinked onto your `PATH`). Run `a-coder-cli` in any project folder to start chatting; `a-coder-cli --help` lists all flags.

The release archive is self-contained: it carries the Bun-compiled engine plus a private Node runtime used by `npx`/`node`/`npm`-based MCP servers. You do not need a system Node install.

> **Launch the desktop app from the terminal:** `a-coder-cli --desktop` (or `-d`) opens A-Coder Desktop in the current folder, so you can start the GUI right where you're working. Set `A_CODER_DESKTOP_BINARY` to point at a custom build, or `A_CODER_DESKTOP_DEV=1` to run it via `npm run tauri:dev` from a monorepo checkout.

### A-Coder Desktop

**Option A — Download an installer** from the [GitHub Releases](https://github.com/hamishfromatech/a-coder-cli/releases):

| Platform | Installer |
|----------|-----------|
| macOS (Apple Silicon / Intel) | `A-Coder Desktop_<version>_aarch64.dmg` / `..._x64.dmg` |
| Windows | `A-Coder Desktop_<version>_x64-setup.exe` (NSIS) or `..._x64_en-US.msi` |
| Linux | `A-Coder Desktop_<version>_amd64.deb`, `..._x64.AppImage`, or `..._amd64.rpm` |

Drag the `.app` to `/Applications` (macOS), run the `.exe`/`.msi` (Windows), or install the `.deb`/`.AppImage` (Linux). Each installer bundles the matching engine and its Node runtime, so first launch works offline; the app asks you to pick a workspace folder.

On macOS, builds are ad-hoc signed unless the Developer ID signing secrets are configured, so Gatekeeper may block the first launch: use System Settings → Privacy & Security → Open Anyway (or right-click the app → Open). A "damaged and can't be opened" message means the bundle signature is invalid; update to the latest release, or after copying the app to `/Applications` run `xattr -dr com.apple.quarantine "/Applications/A-Coder Desktop.app"` and `codesign --force --deep --sign - "/Applications/A-Coder Desktop.app"` once.

**Option B — Build from source** (needs Node 22+, Rust, and the [Tauri v2 prerequisites](https://v2.tauri.app/start/prerequisites/)):

```bash
git clone https://github.com/hamishfromatech/a-coder-cli.git
cd a-coder-cli
npm install --ignore-scripts        # monorepo deps
cd desktop-app
npm install --ignore-scripts        # desktop-app deps
npm run tauri:build                 # -> src-tauri/target/release/bundle/ (dmg/exe/deb/...)
# or, for a live dev window:
npm run tauri:dev
```

### Voice mode (desktop)

A-Coder Desktop supports voice I/O through your own OpenAI-compatible endpoints. Open **Settings → Voice**, enter your speech-to-text and text-to-speech base URLs (STT uses `/v1/audio/transcriptions`, TTS uses `/v1/audio/speech`), enable voice mode, and use the mic button in the composer. Any OpenAI-compatible provider works.

During a call, **Share screen** attaches the current display or window to spoken turns. The desktop captures locally at ~2 Hz, ignores unchanged frames via a small luma signature, and sends one downscaled JPEG only when the screen materially changed (plus a slow refresh). The model gets a still image, not a video stream, so any image-capable model works. macOS asks for Screen Recording permission the first time; sharing stops when the call ends.

## Composio integration

A-Coder ships an optional [Composio](https://composio.dev) integration that gives the agent access to ~1,000 external apps (GitHub, Gmail, Slack, Linear, Notion, …) via the native `PiProvider` from `@composio/experimental` — built against this package's own `createAgentSession`, so the tools are first-class `ToolDefinition`s, not MCP-proxied.

When enabled, the agent gets five tools:

| Tool | Purpose |
|------|---------|
| `composio_search_tools` | Discover exact Composio tool slugs + input schemas from a natural-language query |
| `composio_manage_connections` | Check which toolkits are connected and initiate OAuth for missing ones |
| `composio_execute_tool` | Execute an exact Composio tool slug with arguments |
| `composio_remote_workbench` | Run Python in Composio's hosted sandbox (opt-in) |
| `composio_remote_bash` | Run short bash commands in the sandbox filesystem (opt-in) |

plus a Composio system-prompt section that teaches the model the discover → connect → execute loop. Auth links come back as tool results in the chat, so the user authorizes accounts inline.

### Enabling it

Composio is opt-in. Provide a Composio API key (create one at [composio.dev](https://composio.dev)) any of these ways:

- **Environment variable** (takes precedence): `export COMPOSIO_API_KEY=...`
- **CLI settings** — `~/.a-coder/cli/agent/settings.json` (project-scope alternative: `<project>/.a-coder-cli/settings.json`):

  ```json
  { "composio": { "enabled": true, "apiKey": "ck_..." } }
  ```

  Optional fields: `toolkits` (restrict to e.g. `["github","gmail"]`; accepts a comma-separated string too), `sandbox` / `includeWorkbenchTools` (enable the remote Python/bash helpers), `userId`, `callbackUrl`.

- **A-Coder Desktop** — Settings → **Composio** → toggle Enable and paste the key.

The integration degrades gracefully: with no key, or if the session can't be created, the agent runs normally without Composio. The Composio session is cached per process, so project switches and `--continue` resumes reuse it.

### Example

```
> Find my open GitHub issues and summarize the blockers.
```

The agent calls `composio_search_tools` to resolve the right GitHub slugs, `composio_manage_connections` if your GitHub account isn't connected yet (it'll hand you an OAuth link), then `composio_execute_tool` with `GITHUB_LIST_ISSUES` and summarizes the results.

## Permissions & Containerization

The agent ships a tool-permission layer: permission modes (`ask`, `allow`, `read-only`, and `auto`, which classifies tool calls against policy rules), a `/permissions` command to manage allow / soft-deny / hard-deny rules, session-scoped "Always allow" rules from the desktop approval bar, and approval cards for workflow runs. The desktop renders inline approval bars for tools, ask questions, and workflow phases.

These approvals govern *the agent's tools*, not OS-level boundaries — for stronger isolation of filesystem, process, network, or credential access, containerize or sandbox the CLI. See [packages/coding-agent/docs/containerization.md](packages/coding-agent/docs/containerization.md) for three patterns:

- **Gondolin extension**: keep `a-coder-cli` and provider auth on the host while routing built-in tools and `!` commands into a local Linux micro-VM.
- **Plain Docker**: run the whole `a-coder-cli` process in a local container for simple isolation.
- **OpenShell**: run the whole `a-coder-cli` process in a policy-controlled sandbox.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for contribution guidelines and [AGENTS.md](AGENTS.md) for project-specific rules (for both humans and agents).

## Development

```bash
npm install --ignore-scripts  # Install all dependencies without lifecycle scripts
npm run build                 # Build all packages
npm run check                 # Lint, format, and type check
./test.sh                     # Run tests (skips LLM-dependent tests without API keys)
./pi-test.sh                  # Run a-coder-cli from sources (can be run from any directory)
```

Desktop development lives in [`desktop-app/`](desktop-app) — see its [README](desktop-app/README.md) for Tauri build/run details.

## Supply-chain hardening

We treat npm dependency changes as reviewed code changes.

- Direct external dependencies are pinned to exact versions. Internal workspace packages remain version-ranged.
- `.npmrc` sets `save-exact=true` and `min-release-age=2` to avoid same-day dependency releases during npm resolution.
- `package-lock.json` is the dependency ground truth. Pre-commit blocks accidental lockfile commits unless `A_CODER_CLI_ALLOW_LOCKFILE_CHANGE=1` is set.
- `npm run check` verifies pinned direct deps, native TypeScript import compatibility, and the generated coding-agent shrinkwrap.
- The published CLI package includes `packages/coding-agent/npm-shrinkwrap.json`, generated from the root lockfile, to pin transitive deps for npm users.
- Release smoke tests use `npm run release:local` to build, pack, and create isolated npm and Bun installs outside the repo before tagging a release.
- Local release installs, documented npm installs, and `a-coder-cli update --self` use `--ignore-scripts` where supported.
- CI installs with `npm ci --ignore-scripts` from the committed lockfiles (npm's publish-date window is disabled in CI because the lockfile — not fresh resolution — is the vetted artifact), and a scheduled GitHub workflow runs `npm audit --omit=dev` plus `npm audit signatures --omit=dev`.
- Shrinkwrap generation has an explicit allowlist for dependency lifecycle scripts; new lifecycle-script deps fail checks until reviewed.

## Join the community

Building with local AI? Join the **Open Source AI Builders Club** - courses, builds
and support for people running open models on their own hardware:
[skool.com/open-source-ai-builders-club](https://www.skool.com/open-source-ai-builders-club/about)


## License

Dual-licensed by The A-Tech Corporation PTY LTD:

- **MIT + No Claude License (MITNC-1.0)** &mdash; free for individuals, solo founders, and businesses with less than USD $10M in total annual revenue. MIT-style permissive terms for everyone except **Anthropic, PBC** and its affiliates, who receive no license or rights of any kind &mdash; including no training, evaluation, or distillation. See [MITNC-1.0](https://github.com/the-shop/mitnc).
- **The A-Tech Corporation License** required for organizations with USD $10M or more in annual revenue deploying A-Coder across departments and users. Contact [The A-Tech Corporation](https://theatechcorporation.com).

See [LICENSE](LICENSE) for full terms.