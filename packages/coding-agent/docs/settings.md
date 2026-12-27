# Settings

a-coder uses JSON settings files with project settings overriding global settings.

| Location | Scope |
|----------|-------|
| `~/.a-coder/cli/agent/settings.json` | Global (all projects) |
| `.a-coder-cli/settings.json` | Project (current directory) |

Edit directly or use `/settings` for common options.

## Project Trust

On interactive startup, a-coder asks before trusting a project folder that contains project-local settings, resources, or project `.agents/skills` and has no saved decision for the folder or a parent folder in `~/.a-coder/cli/agent/trust.json`. Trusting a project allows a-coder to load `.a-coder-cli/settings.json` and project resources, install missing project packages, and execute project extensions.

Non-interactive modes (`-p`, `--mode json`, and `--mode rpc`) do not show a trust prompt. Without an applicable saved trust decision, they use `defaultProjectTrust` from global settings: `ask` (default) and `never` ignore those project resources, while `always` trusts them. Pass `--approve`/`-a` or `--no-approve`/`-na` to override project trust for one run.

If no extension or saved decision applies, `defaultProjectTrust` controls the fallback behavior. Set it to `"ask"`, `"always"`, or `"never"` in `~/.a-coder/cli/agent/settings.json`, or change it with `/settings`.

`a-coder config` and package commands use the same project trust flow, except `a-coder update` never prompts. Pass `--approve` to trust project-local settings for one command or `--no-approve` to ignore them.

Use `/trust` in interactive mode to save a project trust decision for future sessions, including trust for the immediate parent folder. It writes `~/.a-coder/cli/agent/trust.json` only; the current session is not reloaded, so restart a-coder for changes to take effect.

## All Settings

### Model & Thinking

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `defaultProvider` | string | - | Default provider (e.g., `"anthropic"`, `"openai"`) |
| `defaultModel` | string | - | Default model ID |
| `subagentProvider` | string | - | Default provider for delegated subagents; blank inherits the session's provider |
| `subagentModel` | string | - | Default model for delegated subagents; blank inherits the session's model. An agent definition or `spawn_subagent` call can override it |
| `voiceTurnModel` | string | - | Model (`provider/id`) bound for voice-call turns only; typed turns and background work keep `defaultModel` |
| `defaultThinkingLevel` | string | - | `"off"`, `"minimal"`, `"low"`, `"medium"`, `"high"`, `"xhigh"` |
| `modelThinkingLevels` | object | - | Per-model default thinking levels keyed by `"provider/modelId"` (glob wildcards not supported; exact keys) |
| `hideThinkingBlock` | boolean | `false` | Hide thinking blocks in output |
| `thinkingBudgets` | object | - | Custom token budgets per thinking level |
| `cacheWarming` | string | `"streaming"` | Cache-warming preference (`"streaming"`, `"off"`); warming refreshes a provider's prompt cache near expiry (global only) |

#### thinkingBudgets

```json
{
  "thinkingBudgets": {
    "minimal": 1024,
    "low": 4096,
    "medium": 10240,
    "high": 32768
  }
}
```

### TUI Mode & Fullscreen

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `tuiMode` | string | `"fullscreen"` | Terminal UI mode: `"fullscreen"` (alternate screen) or `"regular"` (scrollback) |
| `fullscreenExitOutput` | string | `"transcript"` | What to print when leaving fullscreen mode: `"transcript"` reprints the transcript, `"resume-hint"` prints only the resume hint |
| `fullscreenScrollbar` | string | `"auto"` | Transcript scrollbar visibility in fullscreen mode: `"auto"`, `"always"`, `"hidden"` |
| `fullscreenCopyOnSelect` | boolean | - | Copy text selection immediately (via the host clipboard) when the selection is released |
| `fullscreenWheelScrollLines` | number or `"auto"` | `"auto"` | Mouse-wheel scroll speed in fullscreen mode: 1-100 lines, or `"auto"` |

### Permission Mode

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `permissionMode` | string | `"ask"` | Tool-call permission mode: `"ask"`, `"allow"`, `"read-only"`, or `"auto"` |
| `permissionPolicies` | object | - | Extra rules used by `"auto"` mode's classifier (see [extensions.md](extensions.md) and `A_CODER` policy docs) |
| `autoMode` | object | - | Opt-in classifier configuration for `"auto"` mode (`enabled`, `maxConsecutiveFailures`, `maxConsecutiveBlocks`) |
| `decisions` | object | - | System One decision-model target for the `decide` tool and the auto-mode classifier gate: `{provider, model}` (e.g. `{"ollama","clef-flash"}`). Unset: first reachable keyless local server, then OpenRouter when keyed. See [decision-models.md](decision-models.md) |
| `cron` | object | - | Scheduled-task policy. `cron.model` (`provider/model`) pins the model used for scheduled runs; blank uses `subagentModel`, then the default chat model. Scheduled runs never inherit a job session's pinned model implicitly. `cron.triage` (default `true`) classifies finished runs with a System One model and records an advisory action. |


### Computer Use

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `computerUse` | boolean | `false` | Enable the `computer` desktop-control tool (macOS/Windows/Linux via the external cua-driver). The `/settings` screen gates enabling behind a disclaimer. Env override: `A_CODER_CLI_COMPUTER_USE=1`. The TUI exposes `action: "doctor"` diagnostics once enabled. Requires the external [cua-driver](computer-use.md) binary |
| `taskRetentionDays` | number | `30` | Task-graph directories untouched for this many days are deleted once per process at startup (0 keeps them forever). Completed tasks inside a live list auto-archive to read-only history (`archive.jsonl`) past the 15 most recent |

### MCP Servers

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `mcpServers` | array | chrome-devtools + composio enabled, six app integrations disabled on fresh installs | MCP servers (stdio/http/sse) exposed as `mcp__<server>__<tool>` tools; each entry supports `timeoutMs`, `env`, `headers` (both support `${ENV_VAR}` placeholders), `disabled`, `oauth` (HTTP/SSE browser sign-in), `surfaces` (restrict to runtime surfaces such as `["desktop", "platform"]`; omitted means all surfaces; A-Coder Desktop provisions `desktop-browser` with those surfaces so terminal CLI/RPC sessions do not load it), `suppressStderrPatterns` (the chrome-devtools stderr noise is auto-suppressed when unset), and `forwardStderr` (default `false`; stdio server stderr is written to `~/.a-coder/cli/agent/logs/mcp/<server>.log` instead of the terminal). See [Built-in MCP servers](#built-in-mcp-servers) |

MCP server lists merge across scopes: the union of the global agent settings and the project `.a-coder-cli/settings.json` loads, keyed by name — a project entry with the same name fully replaces the global one (and vice versa: project servers never shadow globals they don't define). Every server is annotated with its `source` (`global` | `project`); `/mcp` shows project-defined servers with a `(project)` label. Untrusted projects contribute no servers.

MCP tool results and resource reads that carry image blocks keep them: the model sees the image on a vision provider, and the desktop renders it in the tool card. Text-only results are unchanged.

`/mcp` opens an interactive manager: connection state and tool counts per server, reconnect, OAuth sign-in/sign-out, enable/disable, the discovered `mcp__<server>__*` tools, add/edit (name, transport, command/URL, arguments, description, scope, enabled, OAuth), one-click entries from the app/business catalog, and a shortcut to open `settings.json` for args, env and headers. `connect`, `disconnect` and `reconnect` still work as subcommands.

### Memory

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `memory.enabled` | boolean | `true` | Inject the agent's `MEMORY.md` records into the system prompt |
| `memory.maxCharsPerScope` | number | `2000` | Max characters injected per memory scope |

### Status Line & Output Style

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `statusLine` | string | - | Shell command rendered as an extra footer row; receives JSON session context on stdin, uses the first stdout line |
| `outputStyle` | string | `"default"` | Active output style: built-in `default`, `Explanatory`, `Learning`, or a custom style; editable via `/output-style` |
| `mode` | string | `"default"` | Active agent mode: built-in `default` or `learn`, or a custom mode in `<agentDir>/modes/`; editable via `/mode` |
| `modeVariables` | object | - | Mode prompt variables, e.g. `{ "level": "beginner" }` for `learn` |

### Workflows

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `workflowMaxConcurrentAgents` | number | `16` | Max concurrent subagents in a workflow run (1-256) |
| `workflowKeywordTrigger` | boolean | `true` | Let the **ultracode** keyword prompt the model to author + run a workflow |
| `workflowPrefixStaggerMs` | number | `5000` | Hold matching fan-out agents before their first response begins (0 disables) |
| `workflows` | string[] | `[]` | Extra workflow script paths/directories |

### Local Model Servers

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `localProviders.ollamaBaseUrl` | string | `http://localhost:11434/v1` | Base URL for the built-in Ollama provider |
| `localProviders.lmStudioBaseUrl` | string | `http://localhost:1234/v1` | Base URL for the built-in LM Studio provider |
| `localProviders.llamaCppBaseUrl` | string | `http://localhost:8080/v1` | Base URL for the built-in llama.cpp provider |
| `localProviders.unslothBaseUrl` | string | `http://localhost:8888/v1` | Base URL for the built-in Unsloth provider; overridden by `UNSLOTH_BASE_URL` |
| `localProviders.vllmBaseUrl` | string | `http://localhost:8000/v1` | Base URL for the built-in vLLM provider; overridden by `VLLM_BASE_URL` |
| `localProviders.sglangBaseUrl` | string | `http://localhost:30000/v1` | Base URL for the built-in SGLang provider; overridden by `SGLANG_BASE_URL` |

Each keyless local provider ignores API keys: if a base URL is set in settings, it is exported for the session as the provider's `*_BASE_URL` environment variable before custom-provider resolution. See [providers.md](providers.md#keyless-local-model-servers).

For llama.cpp, the engine reads `/props` and enables the thinking controls only when the loaded chat template advertises reasoning support. Thinking levels then use llama-server's `reasoning_effort` (`none` disables) and `thinking_budget_tokens`. Sampling defaults and per-model overrides are stored in `models.json` under the `llama-cpp` provider rather than `settings.json`; the Desktop Local models panel edits them, and `/llama` shows the live state.

### Inline Autocomplete (FIM)

Fill-in-the-middle completion: prefix/suffix sent to a model that natively supports it, text back. **Off by default** — autocomplete's failure mode is a wrong answer rather than an error, so it has to be opted in and pointed at a model that actually speaks FIM.

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `prediction.enabled` | boolean | `false` | Turn inline completions on |
| `prediction.model` | string | session model | `"provider/modelId"` used for completions. Must be a provider that supports FIM; the request is refused otherwise |
| `prediction.debounceMs` | number | client-dependent | Idle time before a request is sent, so typing bursts do not queue many requests |
| `prediction.maxTokens` | number | `300` | Completion budget. Inline blocks are small; a long reply is never wanted here |
| `prediction.timeoutMs` | number | `3000` | Abandon a request rather than hanging on a half-awake local server |
| `prediction.suffixLimit` | number | `2000` | Maximum suffix sent to the server, so a large file does not blow the context window |

The desktop app exposes these under **Settings → Code editor → Inline completions**, with
a model picker filtered to FIM-capable providers. Changes are applied to the running
engine immediately (`set_prediction_settings`) and persisted to the chosen scope; the RPC
also returns the model that answered each completion so a client's cache key can follow it.

```json
{
  "prediction": {
    "enabled": true,
    "model": "ollama/qwen2.5-coder:7b",
    "debounceMs": 250,
    "maxTokens": 128,
    "timeoutMs": 2000
  }
}
```

### Open Terminal

| Setting | Type | Default | Meaning |
|---------|------|---------|---------|
| `openTerminal.enabled` | boolean | `false` | Expose the `sandbox_*` tools to the agent |
| `openTerminal.url` | string | — | Base URL of the Open Terminal server; `OPEN_TERMINAL_URL` overrides it |
| `openTerminal.workspace` | string | server default | Working directory inside the sandbox |

The API key is read from `OPEN_TERMINAL_API_KEY`, else from `<agentDir>/open-terminal.json` (mode 0600). It is deliberately not a settings value. See [Open Terminal](open-terminal.md).

Which providers support FIM, and how they want the request:

| Provider | Protocol |
|----------|----------|
| Mistral | `POST /v1/fim/completions` (dedicated endpoint; `codestral` is paid per token since late 2026) |
| DeepSeek | Beta only: `https://api.deepseek.com/beta`, legacy `/completions` + `suffix`, 4K max output |
| Ollama | `/api/generate` with `suffix` and `num_predict` |
| llama.cpp | `/infill` with `input_prefix` / `input_suffix`; also accepts repo-level `input_extra` |
| LM Studio, vLLM, LiteLLM, Unsloth, SGLang | OpenAI-compatible `/v1/completions` + `suffix` |

OpenAI, Anthropic and Google are deliberately absent: `/v1/completions` is deprecated on OpenAI and the other two have no FIM endpoint. Rather than completing with a chat model and degrading the text, autocomplete is refused for those providers.

Two caveats that cost time to discover:

- **Ollama support is per-model, not per-provider.** `/api/generate` accepts `suffix`, but only for models trained for it; anything else answers `400 … does not support insert`. That error is surfaced verbatim rather than swallowed. A model that refuses is a configuration problem, not a bug in autocomplete.
- **Base URLs ending in `/v1` are handled.** This repo stores OpenAI-compatible bases as `https://host/v1`, and native endpoints (`/api/generate`, `/infill`) live off the origin instead. Both spellings of every base work; naively joining them produced `/v1/v1/completions`.

To check whether a local server actually speaks FIM, run `packages/coding-agent/scripts/fim-live-smoke.ts` against it — unit tests cannot know that.

No completion is ever produced at a position where it would corrupt the file — inside a string literal or comment, opened on this line or an earlier one. The engine returns `rejected` with a reason instead of text.

### Updates

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `autoUpdateOnStartup` | string | `"auto"` | Check for a newer CLI release on startup and auto-run the one-shot self-installer: `"auto"` or `"off" |

### UI & Display

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `theme` | string | `"dark"` | Theme name (`"dark"`, `"light"`, or custom) |
| `externalEditor` | string | `$VISUAL`, then `$EDITOR`, then Notepad on Windows or `nano` elsewhere | Command for Ctrl+G external editor; takes precedence over environment variables |
| `quietStartup` | boolean | `false` | Hide startup header |
| `defaultProjectTrust` | string | `"ask"` | Fallback project trust behavior: `"ask"`, `"always"`, or `"never"`. Global setting only |
| `collapseChangelog` | boolean | `false` | Show condensed changelog after updates |
| `enableInstallTelemetry` | boolean | `true` | Send an anonymous install/update version ping after first install or changelog-detected updates. This does not control update checks |
| `enableAnalytics` | boolean | `false` | Opt-in anonymous usage analytics via PostHog: session lifecycle events with aggregate counters (mode, model, token/cost totals). Never includes prompt content, file paths, or personal information. Opt in during first-time setup or by setting the value directly |
| `trackingId` | string | - | Analytics tracking identifier, generated when `enableAnalytics` is turned on |
| `doubleEscapeAction` | string | `"tree"` | Action for double-escape: `"tree"`, `"fork"`, or `"none"` |
| `treeFilterMode` | string | `"default"` | Default filter for `/tree`: `"default"`, `"no-tools"`, `"user-only"`, `"labeled-only"`, `"all"` |
| `editorPaddingX` | number | `0` | Horizontal padding for input editor (0-3) |
| `outputPad` | number | `1` | Horizontal padding for user messages, assistant messages, and thinking (0 or 1) |
| `autocompleteMaxVisible` | number | `5` | Max visible items in autocomplete dropdown (3-20) |
| `showHardwareCursor` | boolean | `false` | Show the terminal cursor while TUI positions it for IME support |

For VS Code, include `--wait` so a-coder resumes after the editor exits:

```json
{
  "externalEditor": "code --wait"
}
```

### Telemetry and update checks

`enableInstallTelemetry` only controls the anonymous install/update ping to `https://a-coder-cli.dev/api/report-install`. Opting out of telemetry does not disable update checks; the CLI still queries the a-coder GitHub releases API for the latest version unless that too is disabled.

Set `A_CODER_CLI_SKIP_VERSION_CHECK=1` to disable the version update check. Use `--offline` or `A_CODER_CLI_OFFLINE=1` to disable all startup network operations described here, including update checks, package update checks, and install/update telemetry.

### Network

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `httpProxy` | string | - | HTTP proxy URL applied as `HTTP_PROXY` and `HTTPS_PROXY`. Global setting only. |

```json
{
  "httpProxy": "http://127.0.0.1:7890"
}
```

### Warnings

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `warnings.anthropicExtraUsage` | boolean | `true` | Show a warning when Anthropic subscription auth may use paid extra usage |

```json
{
  "warnings": {
    "anthropicExtraUsage": false
  }
}
```

### Compaction

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `compaction.enabled` | boolean | `true` | Enable auto-compaction |
| `compaction.reserveTokens` | number | `16384` | Tokens reserved for LLM response |
| `compaction.keepRecentTokens` | number | `20000` | Recent tokens to keep (not summarized) |
| `compaction.autoContinue` | boolean | `false` | Automatically continue after auto-compaction |

```json
{
  "compaction": {
    "enabled": true,
    "reserveTokens": 16384,
    "keepRecentTokens": 20000,
    "autoContinue": false
  }
}
```

### Smart auto-continue

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `autoContinue.mode` | `"off"` \| `"compaction"` \| `"smart"` | `"smart"` | Off, decision-gated after compaction only, or decision-gated after length stops, compaction, normal pauses, and empty post-tool stops. With no reachable decision model, smart degrades to the legacy deterministic behavior |
| `autoContinue.provider` | string | - | Decision provider override; defaults to `decisions.provider` |
| `autoContinue.model` | string | - | Decision model override; defaults to `decisions.model` |
| `autoContinue.minContinueProbability` | number | `0.70` | Minimum probability for the `continue` choice |
| `autoContinue.minProgressProbability` | number | `0.55` | Minimum probability that the last turns made progress |
| `autoContinue.maxConsecutive` | number | `2` | Maximum smart continuations per prompt that report no progress; continuations with a rising completion score do not consume the cap |

```json
{
  "autoContinue": {
    "mode": "smart",
    "minContinueProbability": 0.7,
    "minProgressProbability": 0.55,
    "maxConsecutive": 2
  }
}
```

Smart auto-continue needs a reachable System One model (see [decision-models.md](decision-models.md)). The model only gates the continuation; the main model still does the work. `compaction.autoContinue` remains as the legacy boolean for post-compaction continuation.

### Scheduled-task triage

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `cron.model` | string | - | Model for scheduled runs, as `provider/model`. Blank uses `subagentModel`, then `defaultProvider`/`defaultModel`. A job session's pinned model is not used implicitly. |
| `cron.triage` | boolean | `true` | After a scheduled task finishes, ask the decision model to classify the outcome and recommend notify, stay quiet, retry, or pause. |

Triage is local-first: without an explicit `decisions.provider/model`, it only uses a keyless local System One server. The recommendation is stored on the run and shown in the CLI and desktop; it never retries or pauses a schedule automatically.

### Branch Summary

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `branchSummary.reserveTokens` | number | `16384` | Tokens reserved for branch summarization |
| `branchSummary.skipPrompt` | boolean | `false` | Skip "Summarize branch?" prompt on `/tree` navigation (defaults to no summary) |

### Retry

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `retry.enabled` | boolean | `true` | Enable automatic agent-level retry on transient errors |
| `retry.maxRetries` | number | `3` | Maximum agent-level retry attempts |
| `retry.baseDelayMs` | number | `2000` | Base delay for agent-level exponential backoff (2s, 4s, 8s) |
| `retry.provider.timeoutMs` | number | SDK default | Provider/SDK request timeout in milliseconds |
| `retry.provider.maxRetries` | number | `0` | Provider/SDK retry attempts |
| `retry.provider.maxRetryDelayMs` | number | `60000` | Max server-requested delay before failing (60s) |

When a provider requests a retry delay longer than `retry.provider.maxRetryDelayMs` (e.g., Google's "quota will reset after 5h"), the request fails immediately with an informative error instead of waiting silently. Set to `0` to disable the cap.

Keep `retry.provider.maxRetries` at `0` unless provider-level retries are explicitly needed. Setting it above `0` can make SDK/provider retries handle out-of-usage-limit errors before the agent sees them, which may block the agent until the provider quota resets in some circumstances.

```json
{
  "retry": {
    "enabled": true,
    "maxRetries": 3,
    "baseDelayMs": 2000,
    "provider": {
      "timeoutMs": 3600000,
      "maxRetries": 0,
      "maxRetryDelayMs": 60000
    }
  }
}
```

### Message Delivery

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `steeringMode` | string | `"one-at-a-time"` | How steering messages are sent: `"all"` or `"one-at-a-time"` |
| `followUpMode` | string | `"one-at-a-time"` | How follow-up messages are sent: `"all"` or `"one-at-a-time"` |
| `transport` | string | `"auto"` | Preferred transport for providers that support multiple transports: `"sse"`, `"websocket"`, `"websocket-cached"`, or `"auto"` |
| `httpIdleTimeoutMs` | number | `300000` | HTTP header/body idle timeout in milliseconds, also used by providers with explicit stream idle timeouts. Set to `0` to disable. |
| `websocketConnectTimeoutMs` | number | `15000` | WebSocket connect/open handshake timeout in milliseconds for providers that support WebSocket transports. Set to `0` to disable. |

### Terminal & Images

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `terminal.showImages` | boolean | `true` | Show images in the terminal, using the graphics protocol when available and an ANSI block preview otherwise |
| `terminal.imageWidthCells` | number | `60` | Preferred inline image width in terminal cells |
| `terminal.clearOnShrink` | boolean | `false` | Clear empty rows when content shrinks (can cause flicker) |
| `terminal.showTerminalProgress` | boolean | `false` | Show OSC 9;4 progress indicators in the terminal tab bar |
| `terminal.turnCompleteBell` | boolean | `true` | Ring the terminal bell when a turn takes at least 5 seconds |
| `terminal.hyperlinks` | boolean | `"auto"` | Override OSC 8 hyperlink support (advanced, JSON-only) |
| `terminal.images` | string or boolean | `"auto"` | Override image protocol support with `"kitty"`, `"iterm2"`, `false`, or `"auto"` (advanced, JSON-only) |
| `terminal.trueColor` | boolean | `"auto"` | Override truecolor support (advanced, JSON-only) |
| `terminal.reducedMotion` | boolean | `false` | Disable motion-heavy TUI animations (hover/scroll shimmer, easing flourishes); `A_CODER_CLI_REDUCED_MOTION=1` env override |
| `images.autoResize` | boolean | `true` | Resize images to 2000x2000 max. Applies to `@file` attachments, `read`, and images returned by tools |
| `images.blockImages` | boolean | `false` | Block all images from being sent to LLM |

### Shell

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `shellPath` | string | - | Custom shell path (e.g., for Cygwin on Windows); supports a leading `~` for the home directory |
| `shellCommandPrefix` | string | - | Prefix for every bash command (e.g., `"shopt -s expand_aliases"`) |
| `npmCommand` | string[] | - | Command argv used for npm package lookup/install operations (e.g., `["mise", "exec", "node@20", "--", "npm"]`) |

```json
{
  "npmCommand": ["mise", "exec", "node@20", "--", "npm"]
}
```

`npmCommand` is used for all npm package-manager operations, including installs, uninstalls, and dependency installs inside git packages. User-scoped npm packages install under `~/.a-coder/cli/agent/npm/`; project-scoped npm packages install under `.a-coder-cli/npm/`. Use argv-style entries exactly as the process should be launched. When `npmCommand` is configured, git package dependency installs use plain `install` to avoid npm-specific flags in wrappers or alternate package managers.

### Sessions

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `sessionDir` | string | - | Directory where session files are stored. Accepts absolute or relative paths, plus `~`. |

```json
{ "sessionDir": ".a-coder-cli/sessions" }
```

When multiple sources specify a session directory, precedence is `--session-dir`, `A_CODER_CLI_CODING_AGENT_SESSION_DIR`, then `sessionDir` in settings.json.

### Model Cycling

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `enabledModels` | string[] | - | Model patterns for Ctrl+P cycling (same format as `--models` CLI flag) |

```json
{
  "enabledModels": ["claude-*", "gpt-4o", "gemini-2*"]
}
```

### Markdown

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `markdown.codeBlockIndent` | string | `"  "` | Indentation for code blocks |
| `markdown.mermaid` | `"off" \| "final" \| "streaming"` | `"streaming"` | Mermaid rendering mode: turn diagrams into unicode art off/only when finished/also while streaming |

### Resources

These settings define where to load extensions, skills, prompts, and themes from.

Paths in `~/.a-coder/cli/agent/settings.json` resolve relative to `~/.a-coder/cli/agent`. Paths in `.a-coder-cli/settings.json` resolve relative to `.a-coder-cli`. Absolute paths and `~` are supported.

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `packages` | array | `[]` | npm/git packages to load resources from |
| `extensions` | string[] | `[]` | Local extension file paths or directories |
| `skills` | string[] | `[]` | Local skill file paths or directories |
| `prompts` | string[] | `[]` | Local prompt template paths or directories |
| `themes` | string[] | `[]` | Local theme file paths or directories |
| `enableSkillCommands` | boolean | `true` | Register skills as `/skill:name` commands |

Arrays support glob patterns and exclusions. Use `!pattern` to exclude. Use `+path` to force-include an exact path and `-path` to force-exclude an exact path.

#### packages

String form loads all resources from a package:

```json
{
  "packages": ["pi-skills", "@org/my-extension"]
}
```

Object form filters which resources to load:

```json
{
  "packages": [
    {
      "source": "pi-skills",
      "skills": ["brave-search", "transcribe"],
      "extensions": []
    }
  ]
}
```

See [packages.md](packages.md) for package management details.

## Example

```json
{
  "defaultProvider": "anthropic",
  "defaultModel": "claude-sonnet-4-20250514",
  "defaultThinkingLevel": "medium",
  "theme": "dark",
  "compaction": {
    "enabled": true,
    "reserveTokens": 16384,
    "keepRecentTokens": 20000
  },
  "retry": {
    "enabled": true,
    "maxRetries": 3
  },
  "enabledModels": ["claude-*", "gpt-4o"],
  "warnings": {
    "anthropicExtraUsage": true
  },
  "packages": ["pi-skills"]
}
```

## Project Overrides

Project settings (`.a-coder-cli/settings.json`) override global settings. Nested objects are merged:

```json
// ~/.a-coder/cli/agent/settings.json (global)
{
  "theme": "dark",
  "compaction": { "enabled": true, "reserveTokens": 16384 }
}

// .a-coder-cli/settings.json (project)
{
  "compaction": { "reserveTokens": 8192 }
}

// Result
{
  "theme": "dark",
  "compaction": { "enabled": true, "reserveTokens": 8192 }
}
```

## Built-in MCP servers

Fresh installations (a global settings file that does not exist yet) are seeded with eight MCP servers:
chrome-devtools and Composio are enabled, while six app integrations are seeded **disabled**. Existing
settings files are not modified; the desktop MCP editor's **App integrations** catalog can add any of
the six to an existing install.

### Chrome DevTools

```json
{
  "name": "chrome-devtools",
  "transport": "stdio",
  "commandOrUrl": "npx",
  "args": ["-y", "chrome-devtools-mcp@latest", "--isolated", "--no-usage-statistics", "--no-performance-crux"]
}
```

- `--isolated` — every session gets a throwaway Chrome profile (no shared cache or lock files between runs).
- `--no-usage-statistics` — disables the server's Google Analytics usage reporting.
- `--no-performance-crux` — disables CrUX (real-user-metrics) API lookups.

(Windows installs spawn it as `cmd /c npx …`.)

### Composio

```json
{
  "name": "composio",
  "transport": "http",
  "commandOrUrl": "https://connect.composio.dev/mcp",
  "headers": { "x-consumer-api-key": "${COMPOSIO_API_KEY}" },
  "timeoutMs": 300000
}
```

Composio Connect exposes search/schema/execute/manage-connections meta tools covering 1,000+ app
integrations (GitHub, Gmail, Slack, Notion, …). Authentication needs a **consumer API key** created in
the Composio dashboard's AI-Clients setup (a dashboard project key `ak_…` is not accepted by this
endpoint): set `COMPOSIO_API_KEY` in the environment, or edit the entry's header value in the MCP
servers editor. Header values support exactly one `${ENV_VAR}` placeholder; a placeholder with no
matching environment variable is dropped (the connection then fails with the server's 401) and no
half-substituted value is ever sent.

### App integrations

These are third-party MCP servers; their code is not bundled. They are shipped disabled because each
needs the matching app (and often a plugin or token). Enable one only when the app is ready, then click
**Apply** in the MCP editor to reload the engine.

| Name | Transport | Launch | Prerequisites |
| --- | --- | --- | --- |
| `blender` | stdio | `uvx mcp-for-blender` | uv, Blender 4.x, MCP for Blender add-on enabled |
| `unity` | stdio | `uvx --from mcpforunityserver mcp-for-unity --transport stdio` | Unity Editor + MCP for Unity package, Python 3.10+ and uv |
| `unreal-engine` | http | `http://127.0.0.1:3000/mcp` | Unreal Engine 5 + EngineWire plugin; Native MCP Server on port 3000 |
| `figma` | stdio | `npx -y figma-developer-mcp --stdio` | `FIGMA_API_KEY` personal access token |
| `godot` | stdio | `npx -y @coding-solo/godot-mcp` | Node.js/npx; optional `GODOT_PATH` |
| `roblox-studio` | stdio | `npx -y robloxstudio-mcp@latest` | Roblox Studio plugin; Allow HTTP Requests enabled |

The Figma and Godot entries ship with `${ENV_VAR}` placeholders in `env`; a missing environment
variable is dropped, so the server sees its own default or reports the missing credential instead of
receiving the literal placeholder. You can also replace the value in the editor's Environment variables
section. Keep the Blender socket on localhost; it has no authentication.

The desktop editor also shows each entry's setup requirements and a link to its upstream guide.

The catalog also includes an optional `figma-oauth` entry for the official
`https://mcp.figma.com/mcp` server. Figma's dynamic client registration endpoint currently rejects
generic clients, so the default `figma` entry uses the token-based server; use `figma-oauth` only if
your Figma setup accepts a generic OAuth client or you supply `oauth.clientId` / `clientSecret`.

### OAuth MCP servers

HTTP and SSE servers can use the standard MCP OAuth 2.1 authorization-code flow with PKCE:

```json
{
  "name": "figma-oauth",
  "transport": "http",
  "commandOrUrl": "https://mcp.figma.com/mcp",
  "oauth": true
}
```

Set `oauth` to an object to add `scopes`, a pre-registered `clientId` / `clientSecret` (the secret may
be `${ENV_VAR}`), or a SEP-991 `clientMetadataUrl`. Without a pre-registered client the engine uses
dynamic client registration. The engine binds a loopback callback at
`http://127.0.0.1:45454/oauth/callback`; override the port with
`A_CODER_CLI_MCP_OAUTH_PORT` before starting the engine (changing it after registration may require
**Reset sign-in**). Tokens and client registration are stored in
`~/.a-coder/cli/agent/mcp-oauth/<server>.json` with owner-only permissions, never in settings.json.
Access tokens refresh automatically. Use **Connect** / **Reset sign-in** in the desktop MCP editor;
in the terminal, `a-coder mcp login <server>` / `mcp logout <server>` / `mcp status`, or
`/mcp connect <server>` / `/mcp disconnect <server>` inside the TUI. Machine clients use the
`mcp_oauth_start` and `mcp_oauth_disconnect` RPC commands.

The seed is written to `~/.a-coder/cli/agent/settings.json` on first run; from then on the entries are
ordinary — edit or remove them in the desktop app's MCP servers editor or in the file itself. Existing
settings files are never modified: a file that exists (even `{}`) disables seeding for that installation.
