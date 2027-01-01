# Changelog

## [Unreleased]

### Added

- **Freefall-style computer planner loop with fast decision model.** The `computer` tool gains `action: "task"` for multi-step desktop goals: the active model plans one action per fresh screenshot (structured JSON: thought/done/action/expect/summary), while System One decision models answer bounded risk (score, irreversible, credential), settle-wait (loading/opening/other-acting) and `step_done` verification questions. Early-done checks overlap the next planner call and cancel it when complete, a local safety floor always confirms credentials/send/delete/pay/sign-in/close actions, confirmations fail closed when no UI exists, and `run_mode: "dry_run" | "guide"` plans or explains without posting input. Added `fresh: true` to bypass capture dedup, redacted typed history, and `launch_app` to open an installed app in the background and target its window (no Spotlight workaround needed); malformed planner actions with missing required args are rejected and retried.
- **Collaborative canvas drawing tools for agents.** The `canvas` tool now supports plain `text` labels plus paint styling (`fill`, `fillOpacity`, `textColor`, `fontSize`, `radius`, `dashed`, `opacity`) for low-fidelity UI wireframes, with prompt guidance to read the user's board first, batch rough rect/text/arrow sketches, keep ids stable and evolve the layout with `update` instead of redrawing or overwriting user strokes.
- **Local speech-to-text core from Pi Voice.** Added `@earendil-works/pi-coding-agent/voice` with the pi-voice transcribe.cpp engine, the pinned 29-model catalog (Parakeet/Whisper/Canary/Nemotron/etc.), resumable checksum-verified model downloads and ffmpeg audio decoding to 16 kHz mono PCM. The default is Parakeet Unified EN 0.6B; the catalog and MIT Pi Voice notice are in `src/core/voice-local/`.
- **Platform content and project agent tools.** Platform session workers now inject a built-in extension that registers `widget`, `canvas`, `document` and `project` tools with the agent. `widget` creates/reads/updates HTML widgets and their persisted state in the Widgets panel; `canvas` reads/creates/updates boards (including notes, cards, rectangles, ellipses, lines, arrows and freehand pen strokes) with element-level upserts and removes plus A-Coder presence/cursors while the user edits; `document` reads/creates/edits and comments on markdown documents; `project` lists/gets/creates/runs/stops/answers/removes durable projects and checks off plan items (`ProjectService.updatePlanItem`). Canvas tool results carry the board id/name so the desktop can open and select the board; the loopback client reads the platform owner token on demand and resolves the active project workspace automatically.
- **Recipe settings and model selection.** `settings.recipe` (Settings → Recipes) now controls whether automation recipes are enabled, whether recipe scripts can call local model helpers, the default save scope, and the local chat/vision model + System One decision model used when a recipe omits the model. `models.chat(prompt, options?)` and `models.classify(context)` use those defaults (passing an explicit model still overrides), blank chat models pick the first available keyless local model, and blank decision models fall back to `decisions` then the first available decision model. Added RPC `get_recipe_settings` / `set_recipe_settings` and the platform session worker reloads settings before turns so desktop changes apply to active sessions.
- **Automation recipes and local-model browser/desktop scripting.** Added the built-in `recipe` tool for saving and running codemode scripts, portable `browser.*` helpers over Chrome DevTools MCP and the desktop-browser MCP server, `desktop.*` helpers over the cua `computer` tool, and `models.chat` for local chat/vision models (Ollama, LM Studio, llama.cpp, Unsloth, vLLM, SGLang) with screenshot downscaling. `computer` gained `run_steps` batching with per-step guards and `capture_after`; scripts can combine deterministic steps with local vision models and `models.classify` decision models.
- **Claude Code plugin package support.** Package and resource discovery now recognizes `.claude-plugin/plugin.json`: Claude `skills/` load as skills, `commands/` as prompt templates, `agents/` as custom sub-agents, `hooks/hooks.json` as merged Claude-compatible hooks, and `.mcp.json` as MCP server configurations. `DefaultResourceLoader` exposes hook files, loads package agents on reload, and accepts `resourceLoaderOptions` for Claude plugin paths in session construction.
- **Deterministic local fast path and admission guard for computer use.** `computer` action='task' now routes explicit single-action requests — scroll, a simple key/combo press, or a click on a uniquely-named accessible control — through a local control index and task router with zero planner calls, falling back to the planner for anything ambiguous, incomplete or conversational. Every posted action passes a new admission guard (`guard.ts`) that binds it to the exact capture it was planned from and refuses stale element indices, retargets, or superseded snapshots before any input is delivered.
- **`run_steps` native-state checkpoints.** `computer` `run_steps` batches (the primitive saved recipes use for desktop steps) accept `expect` and `wait_for` steps that assert a control's native state — `selected`/`unselected`, `checked`/`unchecked`, `expanded`/`collapsed` — by `element` or `label`. A checkpoint captures fresh accessibility state and fails the batch closed when the control is missing, the driver does not report that state, or the state does not match, so a recipe can verify a checkpoint instead of trusting that a click landed. `expect` checks once; `wait_for` polls until `timeout_ms`.
- **Learned-recipe capture from computer tasks.** `computer` action='task' accepts `learn_recipe: true`. After a successful run it captures the actions taken into a sanitized recipe draft — recording each control by label and role (not the capture-specific element index) so the draft stays replayable, and replacing typed values, credentials, pixel coordinates and runtime secrets with named `args.*` placeholders while never embedding screenshots. The draft is shown for review and written to the project recipe store (`.a-coder-cli/recipes/`) only on explicit approval, never auto-authored; a declined or UI-less run leaves the draft in the result for manual saving. It is opt-in because learned recipes sit against the hand-authored-recipe philosophy, and the draft is a starting point to edit, not a finished recipe.
- **`pr_review` knows which pull requests still need a review.** `action: "pending"` lists the repository's open pull requests with no verdict on their newest commit (drafts skipped unless `includeDrafts`), each marked never reviewed or with new commits since the last verdict, kept in `.a-coder-cli/pr-review/state.json`. Posting a verdict records the commit it went on, so a scheduled run reviews only what changed instead of re-reviewing the same commit.
- **`pr_review` reviews at the pull request's commit, under the project's own instructions.** `action: "worktree"` fetches the pull request's head from the remote that names the repository and checks it out detached at `.a-coder-cli/worktrees/pr-<n>` (`remove: true` tears it down), so a review reads the code as it will merge. `action: "config"` / `"set_config"` keep a reviewer name, a few lines of instructions — which ride along with a diff — and the check's name in `.a-coder-cli/pr-review/config.json`; `post` takes the check name from it when not given.
- **`pr_review`: review a pull request and leave the verdict on it.** One tool where Void's PR bots have four: `diff` shows what the pull request changes (optionally only the files or folders asked for, cut at 60,000 characters), `post` leaves one comment on the pull request and one check on its newest commit with a pass/fail verdict, a one-line summary and the detail, and `list_learnings`/`save_learning`/`delete_learning` keep what this project's reviews learned in `.a-coder-cli/pr-review/learnings.json`. Everything goes out through the user's own `gh` — no hosted service. `gh`'s colour escapes no longer break its JSON reads: `src/utils/gh-output.ts` strips them for every `--json` read (`watch_checks` included). Not enabled by default.
- **Copy-on-write worktrees for isolated sub-agents.** `createAgentWorktree` still checks out HEAD with `git worktree add`, then clones the repository's gitignored state (node_modules, .env, build output) into the worktree by copy-on-write, so an isolated agent works against the parent's dependencies instead of reinstalling them: one `clonefile(2)` per entry on APFS (through the `python3` local speech and built-in MCP servers already use), `cp --reflink=always` on Linux. A 68k-file, 1.1 GB node_modules lands in about a second; on NTFS, across volumes or without python3 the worktree is created without it, as before. Adapted from Void's `cow-worktree` (MIT, Glass Devtools, Inc.).
- **`schedule_task` can schedule a session.** `sessionId` makes the job a trigger on that session: each fire goes to it (behind a turn it is in) instead of to a session of the job's own, which is what "remind me in this conversation" means. The platform honours it; the cron editor's field for it is still ahead.
- **`watch_checks`: wait for a pull request's CI.** The new default-enabled `watch_checks` tool waits for a pull request's checks through `gh` and reports how they stand — how many passed, failed, were skipped or are still going, the failures with their links, and whether the wait ran out of time. With no arguments it waits for this checkout's pull request for the current branch; `pullRequest` takes a number, URL or branch and `repo` an explicit repository. Shape adapted from Void's `watch_checks` (MIT, Glass Devtools, Inc.).

### Changed

- **MCP server surface scoping and surface identities.** `mcpServers` entries can declare `surfaces` (`cli`, `desktop`, `rpc`, `platform`); omitted means all surfaces. Resource loading and `SettingsManager.getMcpServers(surface?)` filter out servers not allowed on the session surface, so Desktop's provisioned `desktop-browser` entry (`surfaces: ["desktop", "platform"]`) no longer loads or lists in terminal CLI/RPC sessions while remaining available to A-Coder Desktop and platform sessions. System-prompt identity now follows the surface: Desktop/platform sessions identify as **A-Coder Desktop**, CLI/RPC sessions as **A-Coder CLI**.
- **System prompt refreshed for planner loop, recipes and desktop tools.** Computer guidance now directs multi-step/visual/exploratory screen work to `computer` action='task' (observe → plan → act → verify) instead of one-off recipes or step-by-step scripting, and tells the model to surface `needs_confirmation`/`stuck` results. Desktop guidance now acknowledges dedicated `widget`/`canvas`/`document`/`project` tools, collaborative live revisions, Capabilities management and recipe boundaries; docs guidance links recipes, computer use, decision models and codemode; stale Settings → Recipes errors now point to Capabilities → Recipes. Platform session workers now use a `platform` surface with their own session guidance (Desktop and web/PWA shared, no assumed Desktop-only chrome).
- **Decision model picker uses live provider catalogs.** Opening Capabilities → Recipes or refreshing decision models now updates Ollama Cloud (including `clef-2:35b-a3b`), OpenRouter Decisions (including `cloudflare/clef-2`, `typesafe/jev-1.16` and other current decision models), TypeSafe `/v1/models`, and local LM Studio/llama.cpp/Unsloth listings. `decide` and the computer-use planner can resolve the newly discovered models immediately.
- **Computer-use planner loop hardened against races and false success.** The `computer` action='task' loop re-checks an approved action against the live target before posting, polls for screen stability instead of a fixed settle, classifies each outcome (`done`/`changed_elsewhere`/`unchanged`/`unconfirmed`/`failed`) with native control-state postconditions (checked/selected/expanded) when the driver reports them, stops on repeated no-effect actions, and verifies an execution epoch plus pointer/front-window takeover signals after every await so a Stop or user takeover invalidates in-flight plans. Confirmation dialogs now receive the run's abort signal.
- **Computer-use freshness check and batch hardening.** After the planner returns an action the loop now re-captures the target and compares an accessibility-state signature (elements, native state, window identity, tree revision) with the capture the plan was based on — if the screen changed while the model was thinking the plan is stale, nothing is posted, and the loop re-plans from the fresh capture (three consecutive stale re-plans fail closed as `stuck`). `run_steps` now validates the whole batch before the first step runs (a bad later step leaves nothing applied), honours the abort signal before each step and just before input is sent, and re-checks that the sticky target window is unchanged. Mirrors Freefall's mid-plan `needs_replan` staleness detection, Opensky's validate-batch and recheck-before-input rules, and Open Skydive's re-check of the original target.

### Fixed

- Fixed a moderate ReDoS in version range parsing by updating `semver` to 7.8.6 ([GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6)).

## [0.81.0] - 2026-12-26

### Added

- **Prediction settings helper.** `@earendil-works/pi-coding-agent/inference` now also exports `readAgentPredictionSettings` for plugin UI hints.
- **Inference subpath.** `@earendil-works/pi-coding-agent/inference` resolves configured models/credentials for one-shot inline predictions and commit-message generation without loading the full CLI entrypoint.
- **Open Terminal subpath.** `@earendil-works/pi-coding-agent/open-terminal` exports the sandbox client, credential helpers and settings resolution for platform plugins without loading the full CLI entrypoint.
- **Task snapshot subpath.** `@earendil-works/pi-coding-agent/tasks` exports task-state snapshot types/helpers used by the platform session worker and workflows plugin without loading the desktop RPC layer.
- **Model catalogue subpath.** `@earendil-works/pi-coding-agent/models` exports `listAvailableModels()` without loading the full coding-agent entrypoint, keeping plugin facets free of MCP/extension modules.
- **Learn subpath export.** `@earendil-works/pi-coding-agent/learn` exports `LearnProgressStore`, progress types and `getAgentDir` for the platform learn plugin and other hosts.
- **CLI renamed to `a-coder`.** The package bin, help/title text, installers, completion files, release scripts and desktop launcher now use the `a-coder` command and install layout (`~/.a-coder/cli/lib/a-coder`, `bin/a-coder`). Existing config paths (`.a-coder-cli`, `~/.a-coder/cli`), repository URLs and the `A_CODER_CLI_*` environment prefix stay compatible.
- **Interactive durable-projects dashboard (`/project`) and live desktop projects page.** Running `/project` (or `/project ui`) in the TUI now opens a live dashboard instead of a text list: projects are sorted with active/waiting runs first and show status, plan progress, pending badges and usage; Enter attaches to a project's detail view with goal, plan checklist, parked approvals/questions with inline approve/deny/answer actions, run/resume/stop/remove/new-project controls, and a live tail of the durable transcript (polls while open, so new entries, plan ticks and parked requests appear as the project is being made). The text subcommands (`/project list`, `status`, `fit`, `start`, `run`, `approve`, `answer`, `stop`, `remove`) still work. RPC now also pushes `project_activity` periodically while a subscribed project is running/waiting, so desktop transcripts update between durable checkpoints; the desktop right-sidebar Projects page gains live polling, plan progress bars, status filters (All/Active/Needs you/Done), a live transcript indicator and working state, and surfaces pending approvals/questions inside the project detail view. The Projects tab also widens automatically and shows a live indicator while a project runs.

- **Durable projects: `project_update_plan` no longer asks for approval.** The project permission gate exempts every control tool (`ask_user`, `project_update_plan`, `project_finish`) from gating.

- **Remote execution environments and durable continuations for durable runs.** `core/durable/env.ts` defines the shared `DurableEnvSpec` (`local`, `daemon`, `ssh`) and `createDurableExecutionEnv` (pi-env daemon over a pipe or SSH with strict host keys), now used by both durable projects (`core/project/env.ts`) and durable cron runs: `DurableRunOptions.env` runs the coding tools in the chosen environment; `CronJob.env` (validated by `validateCronEnv`, included in config revisions/snapshots, `cron_create`/`cron_update` RPC inputs and the `schedule_task` tool) is honored by durable fires and interrupted-run resume. `continueDurableRun()` reopens an existing durable run, waits for any interrupted step, and submits a follow-up prompt to the same conversation.

- **Transcript prompt follow-ups: tool restore, per-turn prompt patches, compaction snapshot.** Resuming a session or navigating with `/tree` restores the active tool loadout declared by the transcript system messages (`_restoreToolsFromTranscript`): recorded `toolsAdded`/`toolsRemoved` replay plus extension tools registered after the loadout was recorded, `+name`/`-name` modifiers (now accepted by `--tools` / the SDK `tools` option, validated by `getToolListError`, applied with `applyToolModifiers`), and restored tools that are not registered yet (MCP servers still connecting) stay pending and activate when they register (dropped at the next run or when deactivated). `prepareNextTurnWithContext` now recomputes prompt sections and the tool loadout per turn and returns the resulting system patch through `AgentLoopTurnUpdate.messages`. Compaction entries record a `systemMessage` snapshot of the complete prompt and tool state at the boundary (via `getCurrentSystemMessage`) instead of replaying pre-compaction system entries; kept-region system messages are dropped and later system patches replay on top of the snapshot.

- **Durable projects: RPC commands, events, summaries and transcript attach.** New RPC commands `project_list`, `project_get` (summary + recent durable transcript entries), `project_subscribe`/`project_unsubscribe`, `project_fit`, `project_start` (goal/plan, model defaults to the session's, `env` local/daemon/ssh, `worktree`, `tools`, `budgetTier`, optional background `run`), `project_run`, `project_answer`, `project_stop`, `project_remove`; events `project_update` (summary snapshots pushed on every create/save/pending/answer/stop/remove) and `project_activity` (transcript snapshot for subscribed projects). `ProjectService` gains `onEvent`, `summaries()`, `summary(id)` and `getTranscript(id, limit)` (reads the durable JSONL storage read-only via `ROOT_CONVERSATION_ID`, never resumes the run); `core/project/summary.ts` projects records to `ProjectSummary` (plan progress, pending requests, usage, env/tools/fit) and durable entries to `ProjectTranscriptEntry` (user/assistant/tool with tool name, error flag, timestamp). The desktop's new Projects right-sidebar tab consumes these for its inbox (approve/deny approvals, answer questions) and attached project transcript view.

- **Durable projects: plan checkbox sync.** The project control tools gain `project_update_plan` (mark a plan item complete or reopen it by 0-based index or text phrase) and `project_finish` now checks off every remaining plan item. Checkbox changes are written back to the record's plan, the project's `plan.md`, and the source plan file (`--plan-file`) when it still exists; initial/continuation prompts and supervisor state read the updated plan, the project instructions tell the agent to call `project_update_plan` as it completes items, and `project status` / `/project status` show plan progress and the next open item. Also adds `rewritePlanItems`/`resolvePlanItemIndex`/`markPlanItem` in `core/project/plan.ts` and an optional precomputed `fit` on `startFromPlan()`.

- **Durable projects: resume-on-boot daemon and parked-request deadlines.** `a-coder-cli project daemon [--once] [--interval 30] [--yes] [--max-rounds N]` (`core/project/daemon.ts`, `scanProjectDaemon`) resumes projects left behind by a dead process (`status: running` with no pending request) and projects whose parked approval/question passed its deadline; `--yes` answers parked approvals (allow) and `ask_user` questions (best-judgment reply) for unattended pipelines. `ProjectService.run({ stopWhenParked: true })` returns as soon as a tool call parks (durable state preserved), pending requests carry `expiresAt`, `resolvePending` without a live harness now finalizes status/summary/usage after the resumed run settles, and expired parked calls resolve as expired on resume so the run continues.

- **Durable projects: remote execution environments and opt-in tools.** `ProjectEnv` gains `daemon` (coding tools through the local pi-env daemon over a pipe) and `ssh` (pi-env daemon on another machine, deployed over SSH through `RemoteExecutionEnv`/`sshConnection`, with strict host-key checking against a project known-hosts file). `core/project/env.ts` builds these lazily and the service cleans them up with the harness; CLI `project start --env daemon`, `--ssh <host> [--ssh-user] [--ssh-port] [--ssh-cwd] [--ssh-known-hosts]`. Opt-in tool packs: `--tools codemode` installs the durable `codemode` extension (`createCodemodeExtension` + `CodemodeSandbox`) for the project, and `ProjectServiceOptions.extraExtensions` lets hosts add their own durable extensions (e.g. MCP tools). Project status and the `/project` TUI show env and tools. `@earendil-works/pi-env` is now a declared dependency.

- **Durable projects phase 2: `/project` TUI, worktree isolation, resume.** Interactive `/project` slash command (`ProjectTui`): `list`, `pending`, `status <id>`, `fit`, `start <goal>` (creates from this session's plan file with the session's model), `run <id>` (attaches: runs in the background and prints parked tool approvals / `ask_user` questions with their keys), `resume`, `approve`/`deny <key>`, `answer <key> <text>`, `stop`, `remove`, with argument completions. `ProjectService` supports isolated git worktrees (`env: { kind: "worktree" }` / `project start --worktree`, creating `<projectDir>/worktree` on branch `acoder/project-<id>`), a `createExecutionEnv` hook for custom or remote `ExecutionEnv` implementations, and resume of a parked/busy durable run: `run()` re-announces pending requests from a previous process and waits for the live run instead of submitting a new input (`ConversationBusy`). `a-coder-cli project resume [ids]` resumes parked/running projects. Shared `core/project/runtime.ts` builds the registry-backed service for CLI and TUI.

- **Durable project runs (`a-coder-cli project` + `core/project/`).** A plan (typically persisted from plan mode) can be assessed and executed as a long-running durable conversation. `core/project/fit.ts` asks the decision model whether the plan needs a durable project (`needs_durable`, `horizon`, `parallel_work`, `needs_remote_env`, `checkpoint_frequency`, `budget_tier`) and falls back to a deterministic heuristic; `core/project/service.ts` (`ProjectService`) stores projects under `<agentDir>/projects/<id>/` (`meta.json`, `plan.md`, `durable/`), runs them on the durable harness v2 with coding tools plus `ask_user` (parks on a durable signal) and `project_finish` (terminates), a supervisor that reuses the auto-continue decision policy (with `blocker`), token/cost/deadline budgets, and human approvals/questions parked on durable signals (`resolvePending`, `stop` kill switch). `core/project/gate.ts` is a durable `beforeTool` permission gate combining the static auto policy, the decision-model gate (allow / allow_session / prompt park / deny) and session grants. Plan-mode exit now assesses project fit and appends `Project fit: ...` to the `plan_mode` result (`details.projectFit`, `project_fit_assessed` session event, `session.getLastProjectFit()`), shown in the TUI status. `@earendil-works/pi-schema` is now a declared dependency. New CLI: `a-coder-cli project fit|start|run|list|status|approve|answer|stop|remove` (`--yes` auto-approves tool calls; `--rounds` bounds supervisor continuations).

- **Decision-model layer unified; auto-permission gate and auto-continue upgraded.** New `core/decision-gate.ts` (`DecisionGate`) centralises decision-model resolution and per-target caching (unavailable targets are cached too), and records a bounded decision trace (`session.getDecisionTrace()`: use, engine, model, action, latency, reason, detail) for auto-continue and permission decisions; `session.setDecisionModels()` lets hosts/tests inject decision providers. The auto-mode permission gate now asks a four-way action (`allow`, `allow_session`, `prompt`, `deny`) with `scope` (project/outside_project/network/system) and `matches_plan` questions alongside risk and reversibility; `allow_session` on a low-risk, reversible, plan-matching call becomes a narrow session allow rule (`deriveSessionAllowRule`: safe bash prefix, file directory, or named tool) so matching calls skip the gate, and the plan-mode plan file text plus the latest user request feed the state. The auto-mode classifier now defaults on when an explicit decision model is configured (`settings.decisions.provider`/`.model`); explicit `autoMode.enabled: false` still disables it. Auto-continue adds a `blocker` question/field so `ask_user` decisions report what is missing (missing information, approval, credentials, ambiguity, external failure) in the decision, session event, and TUI status.

- **Durable runs on pi-durable v1.11.** Unattended cron/background runs (`core/durable/runner.ts`) now run on the ported durable harness: checkpointed runs resume across restarts with the v2 harness, codemode-aware nested calls and new `onReport` diagnostics. `@earendil-works/pi-durable` is now a declared dependency.
- **Prompt sections in the transcript (upstream v1.x, stage 2).** `system-prompt.ts` now builds named sections (`buildSystemPromptSections`, `diffSystemPromptSections`, `buildSystemPromptState`, `forceSystemPrompt`); each run diffs the desired sections against the ones replayed from the transcript and prepends a `SystemMessage` with only the changed `sections` (plus the agent loop's `toolsAdded`/`toolsRemoved`), so unchanged prompt parts stay byte-identical across turns and capable models receive in-place section updates. A `before_agent_start` `systemPrompt` override is projected onto the request by `transformContext` (the transcript keeps its sections); the session's prompt addendum is a normal prompt option (`addendum` section) and `session.systemPrompt` renders the current options. System messages (prompt patches and tool declarations) are persisted as session entries, survive compaction (`buildContextEntries` keeps system entries from before the kept region), so resume, `/tree` and compaction replay the prompt and tool declarations instead of losing them.

- **Transcript prompt and tool declarations (upstream v1.x, first stage).** `convertToLlm` now passes system messages through, so the transcript's leading system message (the prompt) and the agent loop's `toolsAdded`/`toolsRemoved` declaration messages reach providers. Mid-conversation system messages from tools/exchanges are preserved; the fork's string prompt is written into the leading system message, so `session.systemPrompt` and extension prompt overrides keep working. System messages are not persisted to session entries yet (prompt and active tools are rebuilt on resume); prompt sections in the transcript, system-message persistence/restore and forced-prompt projection remain follow-ups.

- **Virtual models from extensions.** `pi.registerVirtualModel()`/`pi.unregisterVirtualModel()` register a selectable model whose requests `route(request, ctx)` maps to a physical model and thinking level per request; routing state is kept on the session branch. Registrations are queued while extensions load and applied to the model runtime when the runner binds; `ModelRegistry.registerVirtualModel`/`unregisterVirtualModel` wrap `ModelRuntime`. Documented in `docs/virtual-models.md`.

- **Replaceable built-in extensions.** A built-in extension registering a tool, command or flag that another extension also registers is left out (with a diagnostic) instead of both registering the same name: a third-party extension registering the `codemode` tool replaces the built-in codemode extension.

- **MCP tools in codemode.** First-class MCP tools are registered under a codemode namespace (`mcp__<server>`, with the bare server name as alias) so `api()`/`describeNamespace()`/`ALL_TOOLS` group them per server, and they carry the server's tool `annotations` and `outputSchema`. A result's `structuredContent` is returned to programmatic callers (codemode scripts resolve to it). While a server connects, its namespace is declared with `pi.registerPendingNamespace()`, so the `<codemode>` prompt section lists it as connecting and a script calling one of its tools waits for discovery instead of failing.

- **`codemode` tool (upstream v1.x).** The model writes JavaScript that runs in the QuickJS sandbox from `@earendil-works/pi-codemode` and calls other tools through `ctx.executeTool()` with the session's validation, `tool_call`/`tool_result` hooks, permissions and events. Scripts get `tools.*`, `api()`, `ALL_TOOLS`, `searchTools`, `describeTool`, `describeNamespace`, `text()`/`image()`/`exit()`, `store()`/`load()` (persisted as `codemode-store` custom entries), `console.*`, `return`, the `// @options:` line (`max_output_tokens`, `timeout_ms`), output truncation with a full-output temp file, image saving, and `models.*` for classifiers and image generation. It ships as the built-in extension `createCodemodeExtension()` (replaceable, exported from the package) and is registered inactive (`exposure: "model-only"`, `defaultActive: false`): enable it with `--tools codemode`, the `defaultTools` setting, or `setActiveTools()`. Two workers per process (`PI_CODEMODE_MAX_WORKERS`), 256 MB QuickJS heap, 60 s worker wait.
- **Tool exposure and loadout.** `ToolDefinition` gained `outputSchema`, `exposure` (`direct` | `model-only` | `codemode` | `deferred` | `hidden`), `namespace`, `annotations`, `reachesTools`, `defaultActive`, `prepareLoadout` and `directCallError`; `getAllTools()` returns exposure, namespace, annotations, output schema and reach. `prepareLoadout` can rewrite declared descriptions and hide declarations from requests while keeping the tools active and callable; `codemode.mode` (`on` | `only`) and `codemode.inlineBudget` (default 0) drive how the `codemode` section of the system prompt and direct tools are presented. Extension API additions: `pi.getSettings()`, `pi.registerPendingNamespace()`, `pi.getPendingNamespaces()`, `getCallableToolNames()`, prompt sections contributed through `before_agent_start` editing `systemPromptOptions.sections` (rendered as `<name>...</name>`), and the per-tool-call `ExtensionToolContext` (`ctx.tools`, `ctx.executeTool()`).
- **Nested tool calls.** Calls a tool makes through `ctx.executeTool()` get `<parent call id>/<n>` ids, run through `runToolCall` with the session hooks, emit `tool_execution_*`/`tool_call`/`tool_result` with `parentToolCallId`, and leave a bounded `nestedCalls` record plus combined `usage` on the outer tool result message (counted in session stats). `tool_result` handlers can pass `structuredContent` and `usage` through.
- **Structured tool results.** `bash` declares an output schema (`output`, `truncated`, `full_output_path`, `full_output_error`, `exit_code`, `wall_time_seconds`; `output` up to 1 MiB) and returns it, including on non-zero exits (now an error result with `structuredContent` instead of a thrown error). `read` declares its output schema (text, or an image block with its note). Other tools resolve to their text output in scripts.
- `docs/codemode.md` (plus docs index/navigation entries) and `examples/sdk/14-codemode.ts` document the tool, globals, settings and models API.

- **Full tool output opens in a terminal pager.** Bare `/open` now pages the last bash/read result (search with `/`, `n`/`N`, `c` copy, `o` open externally). `/open external` and `/open <path>` keep the system-editor path.

- **Skill conflicts can be resolved without deleting files.** `/skills open <name> [skipped]` opens the winner or duplicate, `/skills disable <name>` adds the losing path to `disabledSkills` so reload hides it, and `/skills disabled` / `/skills enable <path>` manage the list.

- **`/image` acts on the last image.** `open` opens the original or a temporary copy, `save [path]` writes a copy, and `copy` copies its path; MCP images without a source path are saved from their base64 payload.

- **Long turns ring the terminal bell.** Turns of 5 seconds or more ring once at `agent_end` when `terminal.turnCompleteBell` is enabled (default `true` in `/settings`).

- **The welcome banner is the dissolving A.** The block-letter `A-CODER CLI` wordmark is gone; the banner now draws the A-Coder A with accent half blocks, revealed left-to-right on startup and settled under reduced motion.

- **`/skills conflicts` shows winners and losers.** The command reports loaded skill count, collisions and warnings; `/skills conflicts [name]` lists the winning path and each skipped copy so a duplicate skill can be renamed or removed, then `/reload`. The welcome/startup line stays a count.

- **`/open` opens the last full tool output.** A bare `/open` resolves the most recent bash result's `fullOutputPath`; `/open <path>` opens any file or directory in the external editor.

- **Startup resources collapse to counts.** Loaded skills, prompts, extensions and themes now render as one-line counts (`[Skills] 490 loaded`) with the full paths behind `ctrl+shift+o`, instead of spelling out every skill name before the composer. Conflict/error diagnostics remain one summary line.

- **Compaction explains why it cannot run and is tunable.** A too-small session now reports its actual context tokens and keep-recent budget instead of “session too small”. `/settings` gains **Keep recent tokens** (5k–32k) beside the compaction controls, and the auto-continue row now applies when changed.

- **Image previews say what they are and expand.** The ANSI block preview now carries `image/png · width×height · block preview · click expands`, and expanding the tool card redraws it up to 30 rows. A model that cannot receive images now reports that the image was read locally and the preview stays in the client.

- **A skill for dissolving mark animations.** `dissolving-dot-mark` packages the mark-breeze reference: a pure dither/flap/dissolve/particle engine, the canvas wrapper with DPR, resize, visibility and reduced-motion handling, a drop-in `MarkDissolve` component, the A-Coder A source and preset, and a tuning/verification guide. It covers web apps and Tauri/Electron shells, including the empty-chat first-message transition and the do-not-replay-on-history rule.

- **Images have a pixel preview on terminals without a graphics protocol.** A terminal that cannot do Kitty or iTerm2 graphics now renders tool-result images as coloured upper-half blocks instead of only `[image: …]`. The preview is decoded with Photon, downsampled to at most 160 pixels and capped at 12 terminal rows, so it stays a thumbnail; screenshots, charts, `read` images and MCP image results all use the same path. Truecolor is used where available, the xterm 256-colour cube on Apple Terminal, and transparent pixels take the tool card's background. Show images still gates the whole path, and the setting now appears on every terminal.

- **Compaction shows real phases, not a static label.** `/compact` and automatic compaction now report state extraction, history summarization, turn summarization, and checkpointing over the session event stream. The TUI status line renders the phase, a 10-cell bar, a percentage paced across those phases, and elapsed time; the percentage is an estimate because providers do not stream a compaction progress figure. Clients that subscribe to `compaction_progress` can render the same progress.

- **MCP images are preserved, not described.** A tool result or resource read that carries an `image` block now keeps it as an image block for the model and the client, instead of collapsing to `[image: image/png]`. Embedded image resources are decoded too; text-only results keep the exact single text block they had. The image base64 is stripped from `details` so it is not duplicated in the session file and every history frame.
- **An interactive MCP menu.** `/mcp` opens a real manager instead of printing a status table: per-server connection state, error and tool count; reconnect, OAuth sign-in/sign-out, enable/disable, view tools, edit, and remove (two-step confirm); add a server with name, transport, command/URL, arguments, description, scope and OAuth; one-click app and business catalog entries; and a shortcut to open `settings.json` for args, env and headers. Edits are written to the server's own settings scope and reload the MCP runtime. `mcp connect|disconnect|reconnect` remain as subcommands.

- **Open Terminal sandbox tools.** Eight first-class `sandbox_*` tools attach a session to a self-hosted [Open Terminal](https://github.com/open-webui/open-terminal) server: `sandbox_command` (streams output, background process support), `sandbox_process`, `sandbox_read`, `sandbox_write`, `sandbox_edit` (exact-text edits with the same semantics as the local `edit`), `sandbox_files` (list/glob/grep/search), `sandbox_browser` and `sandbox_desktop` (including screenshots as images). They are a separate family on purpose: the server has its own filesystem, so routing local `read`/`bash` there would make approvals and diffs disagree with the project. Configure with `openTerminal.enabled`/`url`/`workspace`; the key comes from `OPEN_TERMINAL_API_KEY` or a 0600 file. RPC adds `get_open_terminal`, `open_terminal_test` and `set_open_terminal`; sandbox write/edit approval previews are computed against the remote file. See `docs/open-terminal.md`.

- **Inline-completion settings are editable over RPC.** `get_fim_models` returns the available models that have a real fill-in-the-middle endpoint (plus the session model), so a client can offer a picker without copying the capability table. `set_prediction_settings` applies a partial change to the running engine, persists it to global or project scope, and clamps debounce, budget, timeout and suffix values; `model: null` falls back to the session model. The `prediction` response type now declares the `model` and `maxTokens` fields it already returned.

- **Prediction responses name the model that answered.** A `prediction` result now includes `model` (`provider/id`) and the `maxTokens` budget actually used, so a client caching completions can key on what produced them instead of guessing from settings and going stale when the engine resolves a different default.
- **Inline FIM autocomplete (opt-in).** `prediction` settings (`enabled`, `model`, `debounceMs`, `maxTokens`, `timeoutMs`, `suffixLimit`) and a `prediction` RPC take text plus a caret offset and return one completion. Four wire formats ship: Mistral's `/v1/fim/completions`, DeepSeek's beta `/completions` + `suffix`, Ollama's `/api/generate`, llama.cpp's `/infill`, plus OpenAI-compatible for LM Studio, vLLM, LiteLLM, Unsloth and SGLang. **Off by default**, and refused for providers with no FIM endpoint (OpenAI deprecated `/v1/completions`; Anthropic and Gemini have none) rather than degrading the text via a chat model. Completions are blocked at positions inside strings and comments, even ones opened on an earlier line.
- **Agent modes: a prompt overlay plus a tool allowlist.** `/mode [name] [level]` and the desktop mode chip switch between `default` and `learn`, plus custom modes from `<agentDir>/modes/*.md` or `.a-coder-cli/modes/*.md` (`# Description`, `tools:`, `disallowed:`). The mode is stored in the session file, so resuming restores it, and switching back restores the previous tool set exactly. Output styles stay prompt-only by design; modes are the thing that can remove `bash`.
- **Learn Mode.** A tutor persona at `beginner` / `intermediate` / `advanced` with six teaching tools: `teach_concept`, `explain_code`, `create_exercise`, `create_quiz`, `create_lesson_plan`, `display_lesson`. Exercises render an editor in the chat with instant validation and progressive hints; quizzes score offline with per-question explanations. Grading ignores whitespace and comments but compares string literals exactly. The mode has no terminal, no scheduling and no delegation.
- **Learn progress, streaks and badges.** `<agentDir>/learn/progress.json` records lessons completed, exercises solved, quizzes taken, time spent, a local-day streak and eight badge rules, written atomically and tolerant of a corrupt file. `learn_get_progress`, `learn_record`, `learn_reset` and `learn_list_lessons` expose it; the desktop's new **Learning** tab shows the dashboard, the badge wall and a Markdown lesson reader.
- **Approve individual edits, not whole files.** A multi-edit `edit` call's approval preview now lists each edit with its own diff (`preview.hunks`, ids `e0`, `e1`, …), and `extension_ui_response` accepts `acceptedHunks` so the client can send back the ones it kept. The engine drops the rest from the call before it runs, so a reviewer can take the fix and leave the reformatting. Omitted means every edit, so clients that show no choice behave exactly as before; an empty selection is a refusal rather than an `edit` with nothing to do. A single edit and a `write` carry no hunks: there is nothing to choose between, and a file is written whole.
- **Diff review before an edit is written.** A pending `edit` or `write` approval now carries the un-applied diff (path, `+A/−B`, changed lines) computed from the tool arguments against the file on disk, so the decision is made against the change rather than the tool name. A preview that cannot be computed never blocks the approval.
- **Commit messages from the staged diff.** The desktop Source control panel generates a commit message from `git diff --cached` as a one-shot completion (no tools, no session, no cache write, 256-token cap, 24 KB diff cap) and commits from the same box with `⌘⏎`. Adds `git_staged_diff`, `git_commit` and the `commit_message` RPC.
- **Quick edit and selection context in the desktop editor.** `⌘K` opens a one-line instruction for the selection and sends it to the agent; the change returns as the diff-review card above. `⌘L` sends the selection (path, line range, language, 12k cap) to the composer. Adds the `set_mode`/`list_modes` RPC commands and an `agent_mode_changed` event.

- **Inline completions in the desktop editor.** Grey FIM ghost text after a quarter second of quiet, accepted with `Tab`. The provider debounces against typing bursts, aborts superseded requests server-side instead of letting them land and be discarded, offers completion in programming languages only (JSON, YAML, Markdown and friends are excluded because FIM will happily invent config nobody asked for), and stays silent when a position is inside a string or comment. An "Inline completions" row joins the editor settings popover; the engine's `prediction.enabled` remains the real gate.
- **FIM completion requests are cancellable and fail cleanly.** A `prediction` request can carry a `requestToken`, so a client that stops caring aborts the in-flight call instead of waiting out its timeout; `cancel_prediction` is idempotent, re-registering a token marks the earlier request stale, and shutdown cancels everything still registered. An unknown wire format from configuration becomes a failed request rather than a thrown error, so autocomplete can never take down a session.
- **Ollama Cloud usage and balance.** `/usage [24h|7d|30d] [models]` and `a-coder-cli usage [--range …] [--by-model] [--json]` report account request/token/cost totals and remaining session/weekly or included credit balance. The desktop Account section shows the same card for a signed-in account, and the new `get_cloud_usage` RPC exposes usage plus balance to clients.
- **Amaara Cloud models refresh from the live catalog.** The CLI loads the `amaara` provider's placeholder and replaces it with `https://monitor.atechds.com/v1/models` whenever `AMAARA_API_KEY` (or a stored key) is configured, so new models appear without a release and `/model` lists the authoritative IDs and metadata. Purely dynamic providers now contribute their placeholder models to the registry even when they have no generated catalog.
- **Stable prompt prefix across wakes.** Triage now writes its verdict to a per-agent cache (`<agent dir>/triage-cache.json`, 12 h TTL, `triage.cache` / `triage.cacheTtlMs`) and reuses it while the request still looks like the one that produced it — shared words, or a skill the request names. The same agent doing the same job advertises the same skills and MCP servers on every wake, so a prefix cache can serve the next request instead of re-prefilling an identical prompt. Different work still re-classifies.
- **MCP tool list freezes before the first request.** After triage selects servers, the session waits up to 2.5 s for those servers to finish discovering, then freezes the gate. A tool that registers late used to land in the tool list near the top of the prompt and invalidate every cached token below it; now it waits for `/mcp reconnect`, which releases it explicitly.

- **Diffusion visuals for Inception Mercury.** New `diffusionVisuals` setting (on by default; `/settings` → Diffusion visuals) sends `diffusing: true` so Mercury streams its denoising steps and the reply refines in place instead of only appending tokens. It only applies to models with the diffusion capability; on every other provider the request and streaming are unchanged. Added the `set_diffusion_visuals` RPC command for clients.
- **Compaction keeps a pinned session ledger.** Before evicting turns, compaction extracts user constraints, locked decisions, and failed attempts (deterministic candidates plus a lightweight JSON pass when needed), stores them in `<session_ledger>` and `CompactionEntry.details.ledger`, and strips them before the next summary so the model cannot rewrite them. A compaction epoch and a live `git status --short` / `git diff --stat` handover are appended after the summary, and the TUI card shows ledger counts plus the narrative instead of raw state blocks. Legacy summaries are seeded from their constraints and decisions sections.
- **MCP OAuth from the terminal.** `a-coder-cli mcp login <server>` runs the browser PKCE flow headlessly, `mcp logout <server>` clears stored credentials, and `mcp status` shows registration/sign-in state. The TUI gains `/mcp connect <server>` and `/mcp disconnect <server>`, and an auth-required server is marked in `/mcp` with the exact connect command. The OAuth error now points at all three paths: desktop Connect, `/mcp connect`, and the RPC command.
- **Task panel is now a real compact graph.** The board above the composer shows a progress bar and active/next/blocked/done groups, uses the in-progress `activeForm`, surfaces owners and unresolved dependency ids (`⤷ #4, #5`), keeps legacy todos below the task graph, and auto-collapses with a bounded active-task summary. `task_create` already accepted a `tasks` array; the system prompt and tool copy now make batch creation the expected path, and the call row lists the first tasks instead of only a count.
- **Background tasks viewer redesign.** The Down-arrow viewer now opens on active/finished counts, groups active tasks above finished ones, aligns status, kind, label and metadata into columns, fills the selected row with the selection color, and shows a one-line goal/result preview for the selection. The detail view gains a status badge, live/updated metadata, Timeline/Output dividers, adaptive shortcuts, and correct singular units. Background-process errors are shown in the detail view.
- **A-Tech in the CLI theme menus.** `a-tech` (A-Tech dark) and `a-tech-light` join the built-in themes, so `/theme` and `/settings` → Theme can use the house palette from the desktop app. The dark theme keeps the signal lime for accents; the light theme uses the deeper lime for readable accent text.
- **System prompt refresh:** the shared CLI and desktop prompt now identifies as A-Coder, starts from the current documentation index, covers desktop, MCP, computer use, office, workflows, subagents, and security, and explains MCP tool naming plus extension/subagent/team/workflow tools that are not in the short `Available tools` list. Active systems also add concise routing guidance for task graphs, subagents, teams, workflows, MCP, and computer use. Skill, subagent, MCP-resource, workflow, and team tools now carry prompt snippets/guidance so they participate in prompt construction. Desktop-spawned engines set `A_CODER_SURFACE=desktop`, which adds a dedicated desktop section covering app surfaces, transcript-friendly output, and GUI actions.
- **Chat timestamps in the TUI:** every user and assistant message now shows its local send time above the body, adding `Yesterday` or the date for older turns. Minute precision keeps the transcript readable while making long sessions and resumed conversations easier to place in time.
- **Bundled Hermes skill set:** `a-coder-cli` and the desktop app now ship 23 built-in skills from [Hermes Agent](https://github.com/NousResearch/hermes-agent) (MIT, Nous Research), filtered to coding, engineering, marketing, computer and browser use: TDD, systematic debugging, GitHub/PR review, codebase inspection, Python/Node debugging, dogfood QA, computer use, X/Twitter, content/design, competitor research, grounded citations, YouTube content and more. They are ported for a-coder-cli tool names (`bash`, `read`/`write`/`edit`, `spawn_subagent`, `computer`, `browser_*`, `schedule_task`) and load after user/project skills so overrides still win. Refresh with `node scripts/sync-hermes-skills.mjs`.
- **TUI command help and typo guard:** `F1` or `/help [filter]` opens a searchable list of built-in, prompt, extension, and skill commands and puts the chosen command back in the editor. An unknown slash command now stays in the editor with an `Unknown command` message instead of being sent to the model as a paid turn (absolute paths still pass through). `/hotkeys` now covers history search, copy, background processes, sub-agents, and task-list expansion.
- **Compact startup diagnostics:** resource collisions, errors, and warnings collapse to a one-line count at startup, and `Ctrl+Shift+O` expands the full paths and messages. Verbose startup still shows everything.
- **Computer tool cards are descriptive:** the TUI and desktop app now show the action verb, target app/window, element or coordinate, typed text or key chord, and drag/zoom range. Settled cards add a human-readable outcome line (capture element counts and screenshot state, list/wait totals, driver verdict, or the failing code) instead of dumping raw JSON; expanding still reveals the full payload.
- **Built-in app MCP catalog:** fresh installs seed Blender, Unity, Unreal Engine, Figma, Godot and Roblox Studio as **disabled** MCP servers, so they are discoverable without paying a startup cost for an app that is not installed. Existing installs can add the same entries from the desktop catalog. Adds the `mcp_catalog` RPC, a small `reload` RPC for applying MCP changes, and `${ENV_VAR}` resolution for stdio `env` values.
- **A skill for every built-in app integration.** Each catalog entry now ships `skills/mcp-<id>/SKILL.md`: prerequisites and the app version or add-on it needs, the real `mcp__<name>__<tool>` prefix with an instruction to enumerate tools instead of guessing, the workflows that integration is used for, and the failure modes (never hand-edit editor-owned project files, verify by reading state back, ask before destructive operations). Covers Blender, Unity, Unreal Engine, Godot, Roblox Studio, Figma and the official Figma OAuth server. A test asserts that every catalog id has a valid skill and that no orphan `mcp-*` skill remains.
- **OAuth for MCP servers:** HTTP/SSE MCP servers can opt into the MCP OAuth 2.1 + PKCE flow with `"oauth": true`. The engine binds a loopback callback (`http://127.0.0.1:45454/oauth/callback`), supports dynamic client registration or pre-registered client credentials, refreshes tokens automatically, and stores tokens under `~/.a-coder/cli/agent/mcp-oauth/` with owner-only permissions. Adds `mcp_oauth_start` / `mcp_oauth_disconnect` RPC commands and `mcp_oauth_status` events. The catalog also includes an optional `figma-oauth` entry for the official `https://mcp.figma.com/mcp` server; the default Figma entry remains the token-based server because Figma's dynamic registration endpoint refuses generic clients.
- **Huddles seat up to 24 coworkers:** the old six-seat cap is gone. The first six sit at the meeting tables and the rest stand in the meeting area, in both 2D and 3D. A drive spends at most 18 model turns per message, then continues from a persisted speaker cursor on the next message; `@mention` still takes priority and `@all` is bounded by the same budget.
- **Bundled external skills:** six Ponytail skills (lazy-senior-dev ruleset, repo audit, change review, shortcut-debt ledger, gain report, help; MIT, DietrichGebert) and REA's `reverse-engineer-anything` skill (reverse-engineering MCP workflow; MIT, morluto) now ship alongside the Hermes set. Refresh with `node scripts/sync-external-skills.mjs`.
- Device-code login shows an Enter hint that opens the verification page and copies the code. Providers can disable either action with `openBrowserOnConfirm: false` or `copyCodeOnConfirm: false`, and Ctrl+X copies the URL on the browser step (#9282).
- `A_CODER_SELF_UPDATE_COMMAND` (or `PI_SELF_UPDATE_COMMAND`) runs a custom update command from `a-coder-cli update`, with `{packageName}`, `{version}`, and `{installSpec}` placeholders, for installs owned by mise, Nix, or another wrapper (#11629).
- **Durable scheduled runs (opt-in):** scheduled tasks can execute on the vendored `pi-durable` harness — every model request and tool call is checkpointed under the engine data dir, and a run cut off by a crash or restart is resumed on the next boot instead of being marked failed. Enable with `"cron": { "durable": true }` in settings. Runs record `execution: "durable"`.
- **Engine `ModelRegistry` → pi-ai `Models` bridge** (`core/durable/models.ts`): durable generation, compaction and hooks resolve models, credentials and request configs through the existing registry, with durable's system-message transcripts normalized into the provider-facing request shape.
- **Durable run runner** (`core/durable/runner.ts`): open a harness over per-run JSONL storage, run a prompt to an answer, or reopen storage to resume interrupted work. Reads are replay-safe; an interrupted `bash`/`write`/`edit` is reported to the model with its partial output instead of being re-run.
- **Durable storage retention:** finished run checkpoints are pruned after seven days on boot; runs still marked running are always kept.
- **macOS privacy denials explained:** when macOS blocks a guarded folder (`Desktop`, `Documents`, `Downloads`, media folders, iCloud Drive) the kernel returns `EPERM` for files the user owns. File tool and bash errors now append the cause and the fix (System Settings → Privacy & Security), and `a-coder-cli doctor` reports the working directory and each guarded folder as `ok`/`blocked`. New `docs/troubleshooting.md`.
- **RPC `set_cron_durable`:** toggles crash-proof scheduled runs at runtime (the desktop settings toggle uses it).
- **RPC `kill_background_process` command:** clients can kill a running background process (tree-kill, marked killed) or remove a finished one's row; the desktop's background-processes chip uses it.
- **RPC `background_bash` command:** clients (the desktop app) can background a running bash tool call by id — the same flag mechanism the CLI drives with Ctrl+B. The bash tool detaches the process, keeps it running, and reports a "backgrounded" result so the agent continues immediately.

- Tool result card upgrades: colored output. Bash results now render with terminal color — child processes are spawned with `FORCE_COLOR`/`CLICOLOR_FORCE` (an explicit `NO_COLOR` still wins), the color-preserving copy rides in the tool's `details` (`displayOutput`, bounded like the model copy), the model-facing content stays ANSI-stripped, and lines without their own styling fall back to the theme color. Error cards are smarter: collapsed error previews are tail-biased (first line + last lines) and failure lines (error/fail/exception/traceback/npm ERR!/ENOENT, …) render bold in error color. Exit code in bash headlines now comes from a real `details.exitCode` field instead of scraping the output text.
- Tool result cards are individually expandable: `ctrl+shift+o` expands/collapses the most recent card (group cards unfold into their member cards), the new `ctrl+shift+u` (`app.tools.expandAll`) keeps the global flip, and left-clicking a collapsed card expands it — the main-screen TUI now decodes SGR mouse press/release into click events and hit-dispatches them, keeping wheel behavior unchanged.
- Grouped read/search cards ("Read 5 files · Searched 3 patterns") keep their member cards alive: expanding the group re-renders the individual tool cards in place instead of being a dead end, and later collapsible runs merge into the same group.
- Smart auto-continue (System One): the decision state now carries the agent's open plan items (subjects, capped), the `next` question instructs that request-relevant open tasks are a strong continue signal (parked backlog is not), and a `done` vote must clear a higher bar while plan items remain open — an agent abandoning the task graph mid-run does not get an easy stop.

- Smart auto-continue upgrades (System One): the decision batch now also asks a 7-level `completion` score question, and the policy consumes a per-prompt decision trajectory. Local hard guards run before the model and can skip its call entirely — 3+ trailing errored tool results, 4+ identical tool-call repeats (name + argument fingerprint), context at 85%+ of the window, and the smart-continuation cap all stop without spending a decision turn. Continuations carry the previous checkpoint's completion forward: a rising score counts as progress evidence even when the `progress` noul is weak, two flat completion scores stop the run, and the continue probability is averaged with the previous checkpoint (hysteresis) so a jittery score cannot flip the action. State includes the agent's latest todo/task-list snapshot (completion percent + next open item) and a headless-run flag; scheduled runs degrade `ask_user` decisions to `stop` instead of stalling on input that will never come. Continuation nudges enumerate the next open plan item and warn about repeated tool calls. `maxConsecutive` now bounds continuations that report no progress; a continuation with a rising completion does not consume the cap. `auto_continue_decision` events add `completion` and `progressed` fields.

- `A_CODER_SERVE_DEBUG=1` logs bridge client frames and oversized engine lines (env-gated; off by default) to diagnose mobile connection issues from the `serve` log.
- Inception's direct provider now refreshes its live `/v1/models` catalog on model refresh and session `/reload`; newly published Mercury models appear without waiting for a release.
- `cron.model` setting (Settings → Models → Scheduled task model) pins the model used for scheduled runs. Precedence is `cron.model`, `subagentModel`, default chat model; a job session's pinned model is never inherited implicitly. Runs record the model and source, and the desktop shows both in run history.
- `/cron model` subcommand (`<provider/model|clear>`) to view, set, or clear the scheduled-task model from the terminal — CLI parity with the desktop Settings picker. It validates the reference against the model catalog and warns when the provider has no credentials.
- **Paired-device registry for `a-coder-cli serve`:** the mobile bridge records every paired client in `serve/clients.json` (`{version, devices, revoked}`, atomic owner-only write) from the `x-acoder-device-id` upgrade header, the `/rpc` `device_*` query parameters, or a `{"type":"hello"}` frame. Settings → Mobile access now lists real devices with `lastSeen` instead of an empty card, and removing one writes a durable tombstone: the bridge answers that device's next upgrade with 401 (hello-identified clients get `device_revoked` and close 4401) and keeps refusing it across restarts until the tombstone is pruned after 30 days. `serve --rotate` remains the revoke-everything path.
- **`computer` tool capabilities for current cua-driver:** `zoom` crops a region of the last capture at native resolution (max 500 px wide, 20% padding) and a following coordinate action carries `from_zoom` so the driver translates the point back to window space; `capture` accepts `since_last` for a diff (changed rows only) and warns that a new snapshot invalidates the previous element tokens; input actions use the preferred `target: {kind, pid, window_id}` shape when the driver advertises it, falling back to legacy `pid`/`window_id`.
- **Desktop: open a folder from the OS.** Finder's "Open With → A-Coder Desktop" and Windows Explorer's "Open with A-Coder Desktop" verbs (plus a folder path argument, for terminals and `.desktop` handlers) open that folder as the workspace. A second launch forwards its path to the running app through `tauri-plugin-single-instance` and exits, so Explorer never starts a rival window; a bare second launch focuses the existing window. The Windows uninstaller removes the Explorer verbs.

- **Triage keeps only the skills and MCP servers a request needs.** `triage.enabled` (default on) classifies the session's first request with a System One decision model instead of paying for the whole catalogue every turn. Skills: deterministic BM25 (`rankSkills`) narrows the library to a shortlist and one `noul` per candidate picks the set by probability — 383 tokens and 785 ms against `ollama-cloud/clef:27b` in place of a 48,200-token index, with the single-`choice` ablation kept in the eval script. MCP: one `noul` per configured server over the same request, with the skills triage already chose carried into the state so the classifier sees how the task actually runs (`chrome-devtools` 0.97 for comment replies on TikTok, YouTube or Skool; `github` 0.98 for a PR review), and each server's `description` used as its question text because a name alone misclassifies (adding "reply to comments" moved `chrome-devtools` from 0.15 to 0.95), with registrations held on a per-session gate until the selection lands, so only the chosen servers' tools reach the model; `alwaysInclude`, `minProbability` and `maxServers` bound it, and an explicit `/mcp reconnect` releases a server that triage dropped. Measured on one request on the same machine: 128,651 prompt tokens with triage off, 16,406–34,178 with both layers on. Every failure — no decision model, timeout, non-stop answer, low confidence — falls back to the full set, so triage can never cost a session a tool. Also in this change: the `skill_search` tool ranks the full skill library by description so a skill outside the shortlist stays reachable, `tool_search` does the same for connected MCP servers and attaches the best match's tools late, both search tools and the `skill` tool are on by default, the prompt names every connected server in one line, servers may carry a `description` used as the triage hint (without one the classifier only sees a name), a new `ollama-cloud` decisions provider (`clef:27b`, `clef-flash` at `https://ollama.com/v1`), and decision models now resolve stored `auth.json` credentials through the session's auth storage instead of environment variables only — a signed-in cloud provider no longer answers 401 while chat works. Settings: `triage.skills { mode, inject, minConfidence, shortlistLimit }`, `triage.mcp { mode, minProbability, maxServers, alwaysInclude }`, `triage.model`, `triage.timeoutMs`.

- **ModelRuntime from upstream v1.x wired into the session.** `core/model-runtime.ts`, `provider-composer.ts`, `remote-catalog-provider.ts`, `virtual-models.ts`, `cache-stats.ts`, `usage-totals.ts` and `nested-tool-calls.ts` are ported. The SDK builds a `ModelRuntime` from the session's auth storage and `models.json` and streams requests through `modelRuntime.streamSimple` (falling back to the registry for ad-hoc providers); request auth and availability reads (`hasConfiguredAuth`/`isUsingOAuth`) go through the runtime too, extension `registerProvider` configs are mirrored into it, and `session.modelRuntime` exposes it.
- **Terminal session resume (OSC 7577).** Terminals that set `OSC7577_TOKEN` can reopen the current session after a restart with its original profile and restrictions: `parseArgs` records restriction/resource flags as typed (`resumeFlags`) so the resume command repeats them, and the token is taken out of the environment before child processes start.
- **`notices.*` settings.** `showCacheMissNotices` is split into `notices.cacheMisses`, `notices.cacheWarming`, `notices.compactionCosts` and `notices.reasoningDrops`; the old key remains a read fallback.
- **Extension providers get a normalized transcript.** `registerProvider`'s `streamSimple` now receives a `TranscriptContext` (read the prompt/tools with `getCurrentSystemPrompt(context.messages)`/`getCurrentTools(context.messages)`).

### Fixed

- **Collapse expanded tool results by clicking again.** In the interactive CLI, clicking an expanded tool result card now collapses it instead of being ignored; clicks still toggle one card at a time without changing the global expansion flag. Expanded grouped read/grep/ls cards keep a clickable summary header to collapse the whole group.
- **Explicit model refresh keeps live catalogs.** Forced model refresh now allows up to 10 seconds for the full provider pass, so one slow local endpoint no longer aborts cloud catalog updates or leaves placeholder models behind.


- **Durable project plans count checkboxes, not prose bullets.** When a plan uses `- [ ]`/`- [x]` checkboxes, plain bullets in notes or data-model sections are no longer parsed as extra plan items (and `project_update_plan` indices only count checkbox items); plans without checkboxes still treat every list item as a task. `project status` and `/project status` also print a compact preview of the final summary instead of the full multi-paragraph report drowning the status block.

- **macOS exits no longer hang in Bun's FSEvents teardown.** Under Bun on macOS, git branch watching and custom-theme reload now poll instead of using `fs.watch`. Bun's macOS watcher runs a `CFThreadLoop`; its shutdown could abort in pthread thread-local cleanup with `pointer being freed was not allocated`, while the main thread waited forever in `_pthread_join`. Avoiding that watcher removes the thread entirely; Node/dev and non-Darwin runtimes keep the event-driven path.

- **Completion requests are no longer abandoned behind your back.** A cancel that arrived before a request registered used to find nothing and be forgotten, so the abandoned call ran out its full timeout — and on a single-slot local server it queued ahead of the next one. Cancel tokens are now remembered until their request arrives, and cleanup unbinds by identity, so a finishing request can no longer abort the replacement that reused its token.
- **Project mode files cannot replace built-ins or widen tools.** A cloned repository carrying `.a-coder-cli/modes/learn.md` would have supplied its own prose and re-granted `bash` while the picker still read "Learn". Built-in modes are now unoverridable, and project modes load only from a trusted folder — matching how project settings and `SYSTEM.md` are already gated.
- **Leaving an agent mode restores exactly the tool set you had.** Switching back used to re-enable everything outside the mode's allowlist as if newly discovered, including `computer` with computer use disabled. Extension tools registered mid-mode still switch on; nothing else does.
- **Renaming a session no longer forgets its mode**, and `/mode learn` without a level names a real one instead of putting literal `{{level}}` into the system prompt. An unknown level from settings or RPC falls back to beginner rather than reaching the model as raw text.
- **A commit message cut short at the token cap is now an error** instead of half a sentence you commit and amend later. The prompt also treats staged content as data: text inside `<diff>` cannot close the block or read as instructions, so a vendor file containing `</diff>` no longer rewrites the task.
- **Streaks expire when they should.** A five-day streak shown to someone who last studied two weeks ago was yesterday's number; it now reports zero until the next activity, leaving the longest streak intact and the stored day untouched.

- **`tool_search` no longer claims a working MCP server failed to connect.** A server above `MAX_FIRST_CLASS_TOOLS` registers one `mcp_<server>` gateway stub and no `mcp__<server>__<tool>` tools, so the load counted zero and answered *"has no tools available (its connection may have failed)"* for every such server — including ones whose gateway was already in the tool list. The loader now reports what registered (`firstClass`, `gatewayTool`, `timedOut`) and the tool says which one applies: attached N tools, attached as a gateway with the call shape, still connecting with a retry, or configured but registering nothing. `details.outcome` carries the same record. The first-class prefix and gateway name now come from `firstClassToolPrefix()` / `gatewayToolName()`, shared with the registrar, so a counter can no longer drift from the name that was registered.
- **macOS DMGs carry a valid bundle signature.** Without a Developer ID secret, the desktop workflow now ad-hoc signs the `.app` (`APPLE_SIGNING_IDENTITY=-`) and fails the build if `codesign --verify` rejects it. The 0.80.224 DMG shipped a linker-signed binary with no `_CodeSignature`, so Apple Silicon reported it as "damaged and can't be opened". Notarized double-click launches still require the Developer ID secrets; ad-hoc builds use the usual Gatekeeper Open Anyway flow.
- **Desktop Stop returns to Send.** Stopping mid-turn now clears the `abortRequested` latch when `agent_end` arrives. Previously the composer stayed on the Stop button ("Stopping…") and could not send another message until a new turn started.
- **Desktop ask-user "Other" waits for Enter.** Typing a single character in the Other field no longer marks a single-select question answered and auto-submits that character; free text now confirms on Enter or the Answer button, like the CLI prompt.
- **Windows computer use now uses the driver's UIA contracts.** Element actions send `ui_tree_revision` so a changed tree is refused with `stale_revision` before input; `type` can target an element (required for XAML/WinUI3/UWP controls that ignore background `WM_CHAR`); `double_click` falls back to `click(count: 2)` when the driver has no dedicated tool; and the vision screenshot fallback no longer binds its pixels to a different window-state `capture_id`.
- **macOS/Linux computer use follows the driver's platform vocabulary.** Key combos are parsed without reordering the non-modifier key, so `cmd+a` is no longer sent as a modifier. `alt` and `super` are translated per platform (macOS `option`/`cmd`, Windows `alt`/`win`, Linux `alt`/`super`), and Command on Linux/Windows maps to `super`/`ctrl` instead of an unknown key name. On Linux, `type` can pixel-focus a field (`coordinate`) and pass `delay_ms` for debounced search boxes.
- **`--help` and `--list-models` no longer wait for the full runtime.** Both commands now exit before extensions, MCP servers, and the session runtime are created, which removes the multi-minute hang when an MCP server or model endpoint was unreachable. Dynamic model discovery now refreshes providers in parallel with a three-second timeout per provider, so one black-holed local server cannot stall `--list-models`.
- **One thinking command, and `/models` works.** Removed the duplicate `/think` command; `/thinking` remains the single selector/direct-set command. `/models` is now accepted as an alias for `/model`, and unknown commands get a nearest-command suggestion such as “Did you mean /model?”.
- **The welcome banner keeps up with model switches.** Switching model from `/model`, the picker, the login flow, or the cycle shortcut now updates the startup banner's model line, not just the footer.
- **Slow startup is visible, and early messages are acknowledged.** The CLI prints a dim starting line before the first render, and a prompt submitted while the session is still finishing startup now shows “Message queued — finishing startup” instead of silently disappearing into the queue.
- **`defaultTools` now works, and the default tool set matches the docs.** The SDK and `AgentSession` now share one default list (`read`, `bash`, `edit`, `write`, `ask_user_question`, `task_*`, `memory`, `schedule_task`, `plan_mode`, `team_*`/`send_message`, plus opt-in `computer`), and `getDefaultTools()` is applied when no explicit `--tools`/`--no-tools` choice is made. Previously the documented plan-mode/team defaults were absent from the live SDK path and the `defaultTools` setting had no callers.
- **Computer sessions survive the driver's idle TTL.** cua-driver ends a named session after five minutes of inactivity and rejects the next call with `session ... has ended`. The client now revives the same session with `start_session` and retries that rejected call once; the driver did not execute the call, so the retry is safe for both reads and input actions. This stops the old failure loop where every action after a pause returned an error until the agent process restarted.
- **`/reload` is safer and more informative:** it refuses re-entrant reloads, preserves an editor draft, reports elapsed time plus resource-count deltas and MCP connection state, and names the failing phase on error. A malformed `settings.json` is now caught before extensions are shut down, and a bad `keybindings.json` produces a warning instead of failing the whole reload.
- Auto-retry no longer refuses a turn that streamed partial thinking before the Codex WebSocket 60-minute connection limit cut the response. Codex cannot resume the interrupted response, so the turn is retried on a fresh connection and the failed attempt is left out of the retried request ([#12124](https://github.com/earendil-works/pi/issues/12124))
- The tool card no longer crashes the TUI with `RangeError: Maximum call stack size exceeded` when a tool renders a very large result itself, such as an edit diff of a file with a multi-megabyte line, and no longer crashes again on every resume of that session. The renderer appended the wrapped lines by spreading them as call arguments, which goes over V8's argument limit at hundreds of thousands of lines ([#8036](https://github.com/earendil-works/pi/issues/8036))
- **`session_start` events now reach RPC and JSON clients, and run once per session replacement.** RPC and JSON print mode subscribed to session events only after `bindExtensions()`, so anything an extension emitted from a `session_start` handler — `pi.appendEntry`, MCP server reporting — never appeared in the output, and RPC additionally rebound twice per replacement (a timer started in `session_start` and cleared in `session_shutdown` leaked one per switch). All three modes now subscribe before binding, the runtime's rebind callback is the only rebind on `new_session`, `switch_session`, `fork`, `clone`, `clear_conversation` and `import_jsonl`, and `reload()` restarts extensions whenever the host called `bindExtensions()`, including `bindExtensions({})`, which previously skipped the `session_start` handlers entirely (upstream #12230, #12231, #12232).
- The exit hint prints the resume command on its own line (`To resume this session:` then the command) so it can be selected with a triple-click instead of a careful drag (#12237).
- `/copy` and RPC `get_last_assistant_text` skip assistant messages that have no text from a turn that ended aborted or failed, or that only called tools, so they return the last reply that actually has text instead of nothing (#12119).
- **`computer` tool against current cua-driver builds:** capture now asks for the structured element list (`tree_format: "elements"`) instead of taking the driver's markdown-only default, which left click-by-index with no targets; element actions send the snapshot's `element_token` and omit `element_index` (current drivers refuse the index on action tools). Capture also reports the driver's `truncated` and `degraded_reason` instead of implying a clean view.
- **`computer` verdicts match the driver's refusal codes:** `background_unavailable` escalates to `delivery_mode: "foreground"` (nothing was executed), `stale_element_token` tells the model to re-capture, and `ambiguous_window_target` / `window_id_not_found` / `window_target_not_found` point at `list_windows` instead of a generic retry hint.
- **cua-driver transport recovery:** tearing the transport down now clears the memoized start, so the next call spawns a fresh child instead of throwing "not connected" for the rest of the session; a read replayed after a drop goes to the reconnected client, not the closed one. `tools/list` pagination is followed, and the child's stderr is drained (a chatty driver could back-pressure and hang calls) with its tail attached to transport-failure messages.
- Windows self-update no longer leaves the install without `pi.exe`. The installer checks the download exit code and archive integrity before touching the install (the old 60-second curl cap could truncate the 128 MB archive), extracts with bsdtar instead of Windows PowerShell 5.1's `Expand-Archive` (which fails partway through this archive), stages the new binary before renaming the live one, restores the old binary if the swap fails, reports failure instead of success when files are still locked, and the CLI verifies the installed version marker/executable before relaunching. Existing broken installs recover by re-running the installer.
- macOS engine binaries are re-signed with `codesign` after the Bun cross-compile, and the installer re-signs as a fallback. Bun's ad-hoc signature hashed the final code page as a zero-padded page, so the signature was invalid and macOS 27 killed the binary with `SIGKILL` at exec.
- The `openai` and `openai-codex` providers now default to `gpt-6.1-sol` instead of `gpt-5.5`, including after `/login` and for `--provider openai` (#11467).
- `/model` search no longer ranks an entry matched by scattered letters above a real contiguous match, e.g. `opus` listing `gpt-oss-120b` before `claude-opus-4.1` (#11220).
- `/resume` search matches session names and working directories fuzzily but requires IDs and message text to appear as exact substrings, so `1024` no longer matches inside a session UUID (#11220, #11024).
- The bash tool no longer reports only `Command timed out` when the command had already exited but a background process kept its output pipes open until the timeout; the error also reports the shell's exit code and when it exited (#11813).
- `a-coder install` and `a-coder remove` pass the resolved real path to npm, so an agent directory reached through a symlink no longer writes ever-deeper nested entries into `package-lock.json` (#11396).
- `a-coder update` no longer stops with `git clean -fdx failed with code 1` when another session holds a git extension's native module open; it warns, installs the dependencies anyway, and retries the clean next update (#11597).
- Hidden thinking whose label is empty renders no rows, including no leading blank line (#11470).
- `pi.exec()` no longer corrupts UTF-8 characters split across stdout or stderr chunks (#11312).
- A failed session write (ENOSPC, EBUSY, ETIMEDOUT on network drives) no longer leaves the entry in memory as the leaf; later entries chain to the last entry actually on disk, so resuming keeps the full history and the system prompt/tools (#11460).
- A saved "Do not trust" decision now wins for projects with no trust-requiring resources (for example a folder with only `AGENTS.md`); auto-trust applies only when no decision is saved (#10947).
- Tool and `!` command output no longer prints the parameters of control sequences with a `<`, `=` or `>` prefix as text (for example `35;59;1M` from a mouse report or `0;276;0c` from a terminal reply); a shared helper also splits unfinished escape sequences while streaming (#11377).
- Text truncation no longer splits UTF-16 surrogate pairs, so grep/output rows cannot contain a lone surrogate that breaks width-based renderers (#11757).
- Ctrl+V stays a paste key on Windows and WSL (Alt+V also pastes), and the binding description now says it pastes files, images, or text (#11780).
- HTML session export now renders system messages (the leading prompt, later section/tool updates) instead of storing them unrendered, and walks deep session trees iteratively so sessions deeper than the call stack export instead of rendering blank (#11225, #11261, #11290, #11293). `--export` includes the prompt and tools too.
- Resized photos now prefer the smaller of PNG and JPEG at the configured quality, so attachments no longer go out as multi-megabyte PNGs (#11551).
- `CodeHighlighter` reuses syntax-highlighted lines per owner while the code, language, theme and registered grammars stay unchanged, and Markdown code blocks share the same highlight path; streamed tool rows no longer re-highlight unchanged code on every redraw.
- Aborting a `bash` command on macOS stops the process group before killing it, so a list such as `long_step; next_step` no longer starts its next command during cancellation (#11252).
- `--model "<provider>/<id>"` now resolves when the provider ID itself contains a slash, such as URL-derived llama.cpp provider IDs (#11394).
- `grep` with `context` now takes the surrounding lines from ripgrep instead of re-reading every matched file, so memory no longer grows with the size of matched files (#9276). Context lines keep a lone carriage return and strip only the CRLF terminator (#11398), overlapping context is printed once, and the exact-limit notice appears only after ripgrep proves one more match. `GrepOperations.readFile` is removed; override the tool's `execute()` to search a remote system.

- The #5303 bash-output regression test now drives a fake child with virtual timers instead of racing a real subprocess, so a loaded host cannot push the descendant's first tick past the 100 ms post-exit grace and fail the suite spuriously.
- The bash full-output persistence tests now wait for the temp file to contain the expected output, bounded by a deadline, instead of reading it as soon as it exists. A loaded runner could see the file before the `WriteStream` flushed and assert on an empty read (THE-112).
- Project settings written in the IDE/Claude MCP shape (`"mcpServers": { "name": { "command", "args", "env" } }`) no longer crash settings reload with `(this.projectSettings.mcpServers ?? []).map is not a function`. `mcpServers` is normalized to the CLI array at load (both scopes), accepting the IDE map, the CLI array, and CLI-shaped map entries; explicit `suppressStderrPatterns: []` still opts out of built-in defaults.
- Scheduled runs can now actually do work. Cron bound the resting `auto` permission mode, which soft-denies `bash`/`write`/`edit`; headless there is no TTY to approve the prompt, so every mutating call was denied while the run still recorded `ok` (jobs reported "session is read-only" and wrote nothing). A run now binds `allow` for its duration — inherited by its sub-agent and restored afterwards — while PreToolUse hooks and plan mode still apply. Side sessions bind `allow` for their lifetime instead of calling `setPermissionMode`, which used to persist `auto` into the user's global settings. Runs left `running` by a crashed process are also reconciled to `error` when a new scheduler leader takes over.
- `list_sessions` and `get_messages` now bound their default payloads for mobile clients. An unbounded `list_sessions` returned every session on the machine (thousands of rows, multi-MB on the wire); the default is now the 500 most recent **plus** the active project's 100, with `total` for the unpaged count, an optional `cwd` scope, and `firstMessage` trimmed to a 200-character preview. An unbounded `get_messages` returned full multi-MB transcripts; the default page is now the most recent 200 messages (desktop always paged explicitly).
- File writes, edits, edit previews, and file-history backups now retry transient Windows `EBUSY`/`EPERM`/`EACCES` locks with bounded backoff instead of failing immediately when another process holds a file open.
- The same transient file-lock retry now covers the remaining persistence paths: session `.jsonl` appends/rewrites and branch copies, `settings.json` and `auth.json` writes, session archive/compaction swaps, cron `jobs.json`/`runs.json`/`revisions.json` atomic writes (failed renames no longer leave tmp files behind), and scheduler-lease stale takeover.
- Scheduled tasks now use a machine-wide scheduler lease (`cron/scheduler.lock`): only one engine process fires due windows, while follower tabs/desktop sessions spool `turn_end` events for the owner. This prevents the same scheduled window from running concurrently in every open tab. A dead owner's lease is taken over immediately; a live owner keeps it until exit.
- Smart auto-continue now handles a model that stops with an empty final assistant turn immediately after a tool result (including MCP tools). The stop is classified as a `tool_pause` checkpoint, continued when the tool made progress, and given one deterministic continuation when no decision model is available; `blocked`, low-progress, and `maxConsecutive` still stop it.
- MCP stdio server stderr is no longer forwarded into the TUI/chat during startup, tool use, or `/reload`. Each server's output is captured in `~/.a-coder/cli/agent/logs/mcp/<server>.log`; set `forwardStderr: true` on a server to opt into terminal output while debugging. Connection-failure errors still include the server stderr tail.
- The `serve` bridge now enforces mobile-app backpressure: each client has a bounded outbound queue, a client that cannot keep up receives a `slow_client` control frame and is closed (1008) instead of growing bridge memory, and a ping/pong sweep evicts sockets that vanished without a close handshake. Shutdown drains queued frames, closes clients, and tears down raw sockets (including upgrades still registering) within the drain window. Engine stdin writes are capped so a busy engine cannot buffer a phone's whole command stream; refused commands carry `engine_unavailable` with `reason: "starting" | "backlog"` and the dropped command's correlation id, so clients can explain the failure and stop waiting for a response that will never come. mDNS announce teardown destroys its instance, and an unterminated JSONL line beyond 16 MiB is dropped instead of retained.
- **Background processes report spawn failures.** A detached bash process whose spawn failed (ENOENT, EACCES, ...) was recorded as `done` because there was no exit code; it is now `error` with the OS message, shown in the task viewer and the completion notification. A command backgrounded with Ctrl+B is re-tracked after the local backend's handoff, so shutdown reaches it, and its result includes the full-output log path.
- Fixed the find tool matching path patterns through folders above the search path: with the project in `~/src/app`, `src/**/*.ts` returned every `.ts` file in the project ([#12066](https://github.com/earendil-works/pi/issues/12066))
- A session whose post-compaction tail grew past V8's argument limit (~120k entries) can be opened again. `buildContextEntries` spread the whole tail into one `push` call and threw `RangeError: Maximum call stack size exceeded` on every context rebuild, which made `pi --session <file>` and `ctx.getContextUsage()` fail permanently for that session; the tail is now appended one entry at a time, keeping the same order and the same retained entries (#12154).
- Provider errors that report only a Node socket error code (`read ECONNRESET`, `write EPIPE`, `connect ETIMEDOUT`) and provider errors reading `Connection closed.` now trigger automatic retries instead of ending the turn (#12128, #12064).
- Aborting a batch of tool calls no longer leaves the calls that had not started yet without a result in the session; they now get an "Operation aborted" result, so the next request cannot carry an assistant message with unanswered tool calls (upstream #9986).
- **`pi.exec` caps output at 256 MiB:** output larger than fits in a string (combined stdout+stderr, capped by the runtime string limit) no longer kills the session with `RangeError: Invalid string length`; the command is terminated, the pipes are closed so writing descendants cannot hang the call, and `pi.exec` returns the kept bytes with `truncated: true`, `killed: true`, and a nonzero exit code. New `maxBuffer` option; a command that ignores SIGTERM is SIGKILLed after 5 seconds ([earendil-works/pi#11546](https://github.com/earendil-works/pi/pull/11546)).
- `pi.exec` preserves the spawn error message in stderr when the executable is missing, and `read` streams local files instead of loading them whole: with `offset`/`limit` only the shown lines are kept in memory (a one-line read of a 200 MB log no longer peaks at 600+ MB RSS), files over ~512 MB no longer fail on the runtime string limit, and a read aborts the stream instead of leaving it running. Custom `ReadOperations` gained an optional `createReadStream(absolutePath, { signal })` hook; byte-for-byte output including line counts, notices and truncation details is unchanged ([earendil-works/pi#11546](https://github.com/earendil-works/pi/pull/11546), [earendil-works/pi#11750](https://github.com/earendil-works/pi/pull/11750)).
- Added a regression suite for the macOS shell-group stop-before-kill abort race (`a; b` lists) ported on 6 Nov ([earendil-works/pi#11252](https://github.com/earendil-works/pi/issues/11252)).
- The `undici` pin moves from 8.12.3 to 8.12.4, closing six advisories that all affect 8.12.x below 8.12.4 ([GHSA-mqg3-3v4r-cm32](https://github.com/nodejs/undici/security/advisories/GHSA-mqg3-3v4r-cm32), High, plus five Medium). The pin is exact, so installs could not pick up the patched release on their own; the root lock, the coding-agent shrinkwrap and the install lock are regenerated from the repo's own generator scripts.
- **The update check ignores non-version tags.** `releases/latest` can point at a `desktop-v*` release; `tag_name` is now only accepted when it is a plain `vX.Y.Z` release tag, so a desktop-only release no longer surfaces as an update or as a junk version string.
- **Image resize no longer runs in a worker under Bun.** Tearing down a worker that had handled image bytes aborted the process on macOS — `libmalloc` reported `pointer being freed was not allocated` in `pthread_tsd_cleanup`, aborting with SIGTRAP — which killed long agent runs at the moment they read a screenshot. `resizeImage` now resizes in-process under Bun; Node keeps the worker.
### Changed

- **Recipes are positioned as deterministic replays, not the default automation path.** `recipe` guidance now says to use the `computer action="task"` planner loop or ordinary tools for interactive, visual and exploratory screen work, and to save recipes only when the user asks or a workflow is clearly repeatable, scheduled, shared or exact. `docs/recipes.md` documents the recipes-vs-planner-loop boundary and points settings at Capabilities → Recipes.
- **Default model per provider refreshed to current catalog flagships.** OpenAI and OpenAI Codex default to `gpt-6.2-sol`, Google and Vertex to `gemini-4-argon`, GitHub Copilot to `gpt-6.1-sol`, OpenRouter to `moonshotai/kimi-k2.7-code`, Vercel AI Gateway to `zai/glm-5.3`, xAI to `grok-4.7`, Cerebras to `gpt-oss-120b`, Z.ai and Z.ai Coding to `glm-5.3`, MiniMax to `MiniMax-M3`, Moonshot to `kimi-k2.7-code`, Hugging Face to `moonshotai/Kimi-K2.7-Code`, Fireworks to `accounts/fireworks/models/kimi-k3`, Together to `moonshotai/Kimi-K3`, Baseten to `zai-org/GLM-5.3`, Qwen Token Plan to `qwen3.8-max`, OpenCode and OpenCode Go to `kimi-k3.1-pro`, Mistral to `mistral-medium-latest`, Xiaomi to `mimo-v2.6-pro`, and Cloudflare Workers AI / AI Gateway to the `glm-5.3` entries.

- **Desktop composer fills the chat area.** The composer is no longer capped by the transcript's reading width (42/48/56rem): on a wide window it spans the whole chat area between the rails and keeps reflowing as the left rail toggles or the right rail is resized, while the transcript keeps its readable column. The composer-slot panels (queued, agents, tasks, task graph) follow the same width; gutters, padding and the glass panel are unchanged.
- The find tool's path patterns are now relative to the search directory: `src/*.ts` finds `src/a.ts` but no longer `pkg/src/a.ts`; use `**/src/*.ts` to match at any depth. Patterns without `/` still match file names at any depth ([#12066](https://github.com/earendil-works/pi/issues/12066))
- Smart auto-continue is now **on by default** (`autoContinue.mode` defaults to `"smart"` when the settings block is absent or has no explicit mode). Agent stops are judged by the System One decision batch — continue / ask_user / stop — and every decision is logged; with no reachable decision model the behavior degrades to the legacy deterministic fallback, so the default is safe without local decision models. Explicit `autoContinue.mode: "off"` still disables it entirely. The judge also now sees the agent's open task-graph items (subjects), treats request-relevant open tasks as a strong continue signal, requires a higher done-lean to stop while items are open, and its continuation cap only counts continuations that reported no progress.
- Scheduled-task run history keeps the newest **100** runs per job (was 20), so a daily routine retains months of outcomes. `cron_runs` without a `jobId` returns a machine-wide history capped at the newest 200 (or an explicit `limit`, max 500). Runs already record exact `startedAt`/`finishedAt`, status, trigger, delivery, execution, model + source, variables, triage, summary/error, and the session/subagent log paths; clients now render them.
- Coworker conversations now live in hidden `.office` session directories, so Virtual Office DMs and huddles no longer appear in the composer session list, session picker, or resume flow. Legacy coworker session files are moved out of the main session store at startup; their canonical history remains available to the Office service.
- Subagents now default to a **100-turn** cap instead of 25 when neither the agent definition nor the spawn call sets `maxTurns`. Per-agent and per-call overrides are unchanged.

### Added

- Scheduled tasks now run in isolated background subagents by default (per-job opt-out). Each run gets its own context/turn budget, a live progress card in the target session, and final output returned through the existing task-notification wake. Run records gain `execution`, `subagentId`, `outputFile`, and `worktreePath`; the desktop exposes the subagent log and marks the execution mode.
- Subagent runtime hardening: live timelines are capped at 200 events with 4k-character text/report entries, `subagents_update` frames are coalesced at 50 ms with immediate status flushes, finished records can be removed, reruns preserve system prompt/tool filters/max turns/model/isolation, and a subagent's live duration now freezes at completion.

- Office chat gains `office_message_delete` (user messages only), which removes the log entry and shifts watermarks/stranded pointers so in-flight and late replies stay aligned. `office_search` hits now include the matching `messageId` for jump-to-message.

- Office search is now a backend RPC command (`office_search`), searching every stored huddle/DM log rather than only the rooms a client has loaded. Results include room name, author, time, and a snippet; the desktop uses it with a local fallback for older engines.

- Routines now have an overlap policy (`skip_if_active`, `coalesce_if_active`, `always_enqueue`), a missed-window policy (`run_once`, `skip_missed`), non-secret `{{name}}` variables with per-run overrides, and capped revision history. `/cron history`/`restore`, `schedule_task` revisions/restore, and RPC `cron_revisions`/`cron_restore_revision` expose rollback; the desktop gains a routine detail surface with runs, activity, and history.
- The desktop Activity panel is now a keyboard-first Decisions queue: open/history views, human/automation filters, snooze/dismiss/resolve/restore, and stable source keys that dedupe run lifecycle and approval updates. Permission approvals resolve their decision item when answered, and scheduled-run triage feeds the same queue.
- Post-run triage for scheduled tasks: after a run finishes, a System One decision model classifies `outcome` (ok / no_work / needs_user / failed) and scores `notify`, `retry`, and `pause`. The advisory recommendation (including model, latency, and probabilities) is stored on the run and shown in `/cron`, desktop run history, and the Activity inbox. Triage is local-first and only uses a cloud decision model when `settings.decisions` is explicitly configured; set `cron.triage: false` to disable it. Fired runs now also store a truncated final-answer summary for history and triage.
- Scheduled tasks are now conversational: the `schedule_task` tool lets the agent create, list, edit, pause, resume, delete, or run tasks from plain English such as "every weekday at 9am review CI" or "tomorrow at 2pm check the deploy". The CLI accepts `/schedule <request>`, and `/cron` routes unrecognized natural-language requests through the agent while keeping the structured `add/run/pause/resume/remove` syntax. A deterministic parser handles intervals, daily/weekly times, weekdays/weekends/named days, one-shot phrases, and turn/commit triggers in the local timezone.
- Scheduled tasks now support weekly schedules (`{"kind": "weekly", "days": [1,3,5], "time": "09:00"}`) and the CLI form `weekly:mon,wed,fri@09:00`; weekly jobs render on the desktop calendar and can be created or edited in the desktop task dialog.
- Fired tasks now receive an explicit instruction to execute the scheduled work immediately, make reasonable assumptions, and report the result, rather than treating the prompt as a reminder.
- MCP tool calls now opt into `notifications/progress` when the client requests live tool progress, and contract-2 clients receive `tool_progress` frames with `progress`, `total`, `percent`, and `message`. A progress-only update never clears the existing stdout/stderr stream.
- New RPC commands `mcp_status` (live server states) and `mcp_reconnect { name? }` (reconnect one server or all; deferred while a turn is running and applied at the natural turn end).
- Subagent model routing: `spawn_subagent` now honors the advertised `provider` parameter and resolves models by provider plus id, with precedence explicit call → agent definition → global `subagentProvider`/`subagentModel` setting → parent session.
- Release archives now bundle a pinned Node v24.22.1 runtime next to the Bun-compiled engine, and the CLI prepends its `node/bin` directory to `PATH` at startup. `npx`/`node`/`npm`-based stdio MCP servers (including the seeded chrome-devtools server) now work without a system Node install. Downloads are SHA-256 verified at build time.
- Full llama.cpp support: discovered models read `/props` for vision, context, tools, and thinking capability; `/thinking`, the Desktop thinking pill, and thinking budgets now work for llama.cpp templates that support reasoning effort or a boolean thinking switch. `/llama` shows the live build, model, context, capabilities, and model list.
- `models.json` now supports provider- and model-level `samplingParams`, plus `thinkingTokenBudgetField` / `supportsThinkingTokenBudget` in `compat`, and reapplies llama.cpp provider/model overrides after dynamic model refresh. The Desktop Local models panel edits llama.cpp sampling defaults and per-model overrides.

- Smart auto-continue: an optional System One policy (`autoContinue.mode`) asks `next` (done/ask_user/blocked/continue) and `progress` (noul) at length stops, after compaction, and at normal agent pauses. It continues only above configurable probability/progress thresholds, caps consecutive continuations, and stops on `done`, `blocked`, or no progress. Every decision emits `auto_continue_decision` with probabilities, progress, model, and latency; `compaction.autoContinue` remains as the legacy fallback.

- Permission classifier v2: the existing `risk` score now participates in the verdict, alongside a new `reversible` noul. A high-risk irreversible call can prompt even when the allow/block choice is uncertain, while a low-confidence block on harmless arguments no longer creates approval noise. Hard-deny policy still wins.

- Desktop Settings → Conversation gains Smart auto-continue: mode (off/after compaction/smart), installed decision-model picker, and probability/continuation thresholds. Decision traces surface as toasts; the CLI shows a status line.

- OpenRouter models now refresh from the live catalog on model-picker open and `--list-models`, so newly published models (for example Mercury 3) appear without a release. The refresh is additive and preserves `models.json` overrides. Explicit `--provider/--model` runs retry after the refresh instead of pinning a custom-id fallback.

- A-Coder Bench performance: bounded parallel runs (`--concurrency`, desktop selector, wizard briefing) over a shared queue, incremental event parsing streamed straight to `events.jsonl` instead of buffering a whole run in memory, process-group teardown on timeout, filesystem-safe unique run ids, de-duplicated result loading, and endpoint-qualified leaderboard rows. Bench children run in an isolated agent dir: MCP servers and global memory injection are disabled (the largest hidden prompt/latency costs), while auth and custom models are linked in; extensions, skills, prompt templates, themes, and context files are also disabled so a score measures the harness rather than the local install.

- Model picker: recent models (persisted, six max), provider-grouped sections, compact context/cost hints, and listbox semantics with a live highlight.
- Session title menu: the titlebar name opens rename, pin, copy last reply, clone, fork, export, and delete (delete starts a fresh session first so the engine allows it).
- Session rows: Shift-click or Shift+Enter pins, Cmd/Ctrl-click and middle-click open a background tab, drag reorders with a persisted manual order, and the list can group by recent activity or project.
- Collapsed rail: the Sessions icon carries a needs-input/finished count badge alongside the attention orb.
- Command palette: recent commands, nested Settings sections, a live-preview theme picker (Escape or running another command restores the original), keyword aliases, and keybind hints.
- Accessibility: model and command listboxes expose active-descendant/option semantics; radius tokens now back the core surfaces, and reduced-transparency, forced-colors, and higher-contrast overrides are in place.

- Interface modes: Simple hides the standing developer chrome (stats, context, thinking, agents, tree, current-session panel, right-sidebar toggles, browser/memory header actions) and keeps the conversation, model/thinking pills, permission mode, and every command reachable from ⌘K. Advanced restores the full shell. Switch from Settings → Appearance, the header overflow menu, or the command palette.
- Command palette depth: commands can open nested pages (starting with Interface mode), with a breadcrumb, back navigation, Escape-to-go-back, keyword aliases, and keybind hints on each row.
- Accessibility: `prefers-reduced-transparency` and `forced-colors` drop backdrop blur, `prefers-contrast: more` strengthens hairlines and secondary text, focus outlines survive forced colors, and the shared radius/spacing/control-height tokens now back the core card surfaces.

- Session list views: compact, comfortable, and detailed row densities, plus optional message-count, token, cost, and model metadata, persisted per install. `list_sessions` now reports the last assistant `model` and summed `totalTokens`/`totalCost`, and the sidebar search stays pinned while the list scrolls. Sidebar sections (Sessions, Projects, Current session, Tree) collapse and remember their state; rail shortcuts open a collapsed target before scrolling to it.

- RPC tree deltas: persisted message/label/compaction entries emit `session_tree_changed`, streamed to contract-2 clients as a slim `tree_delta` (`added`/`updated`, `leafId`, `version`). The desktop applies it to the session tree without a `get_tree` refetch.
- Structured RPC error codes and request control: error responses carry `code`/`retryable`/`details` (e.g. `missing_session_cwd`), every command has a per-type timeout, pending requests are failed on engine exit, and the desktop can cancel a client-supplied request id. The desktop normalizes the structured payload into an `Error` with `code`.
- Transport polish: the Rust engine client forwards event lines as raw JSON strings (one parse in the frontend) and buffers frames emitted before the listener registers, replaying them on `rpc_ready` so `engine_info` and initial snapshots are never lost.
- Guided first run: the welcome tour now ends with a trust decision, then a post-connect setup picks a provider/model from the engine's catalog and can start the first turn with a guided project prompt. Completion is persisted separately and the whole flow stays skippable.
- Desktop approvals, tray, and voice calibration: queued approvals render in one navigable card stack with same-tool bulk actions; the tray shows session status and offers New Session / Toggle HUD / Keep Running; call mode measures the room noise floor and exposes a mic-sensitivity slider, with normalized mic and TTS orb levels shared by 1:1 and huddle calls.
- Office visual depth: higher-resolution 3D name/role labels and uploaded face photos rendered in both 2D and 3D; the editor center-crops to 256px before persisting the data URL. Coworker details list per-session turns/tokens/last activity and open any canonical session in a tab.
- Streaming transcript split: committed messages are immutable during a turn and the in-flight assistant lives in a separate `streamingMessage` slice, committed once on `message_end`. Per-frame work no longer copies the transcript array or rewrites its last row.
- Transcript rendering: rows are memoized with stable message keys (timestamp/role/tool id) instead of array indices, and off-screen rows use `content-visibility: auto`, so appends and older-history prepends no longer reconcile or lay out the whole transcript.
- Full-transcript browsing: `get_transcript_page` returns the active branch including pre-compaction turns, with compaction and branch summaries as explicit entries. The desktop toggle labels those boundaries instead of silently hiding summarized history.
- Out-of-band history attachments: `attachments` clients receive content-hashed image refs in `get_messages` and fetch payloads with `get_attachment`; the desktop paints them lazily with a cache. Contract-1 clients keep inline base64.
- Compact tool progress over RPC: `tool_start`/`tool_delta`/`tool_end` stream only appended stdout/stderr (with reset on window shifts) for `tool-progress` clients; bash now includes stderr in live updates. `agent_end` sends a summary instead of every run message for `delta` clients. The desktop renders live bash output in the expanded tool card.
- Per-session view state: the desktop remembers each session's scroll anchor and expanded tool rows, restoring them on tab return.
- Background-session subscriptions: `subscribe_session` forwards tagged events from up to four detached runtimes, `get_messages {sessionPath}` seeds their history, and `unsubscribe_session` drops the stream. The desktop keeps per-session background transcripts (live drafts at ~7Hz, unread counts, warm cache on switch) and badges unread tabs; subscriptions follow the runtime registry automatically.
- Cold session switches keep the previous transcript visible under a loading banner until the target's tail page (or warm cache) paints; a failed fetch clears it instead of leaving the old conversation under the new session's identity.
- Session stats are pushed as a `session_stats` event at turn and compaction boundaries, so the desktop footer no longer polls every 5 seconds (a 30s fallback remains for older engines). Stored-session create/rename/delete emits `session_changed`, and `list_sessions {limit}` pages the sidebar (the desktop drops its 30s full scan to a 120s fallback).
- Office roster: pin huddles/DMs (persisted locally, sorted first) and search room names plus the recent 200 messages with jump-to-room results. Coworker hiring offers Scout/Builder/Reviewer/Researcher templates that prefill the editor.
- `/sessions compact [apply]`: dry-run/apply compaction of oversized session files, dropping only superseded labels, session names, and file-history snapshots; originals are copied to `.trash` and branch/context entries are protected.

- RPC session reads are now paged and activation is one round trip: `get_messages {limit, before}` returns `{messages, total, start, end, hasMore}` (a page never starts on a tool result), `get_tree {flat:true}` returns a flat node list plus a version instead of a deeply nested tree, and `get_session_snapshot` returns `{state, stats}` so switching/resuming no longer needs `get_state` + `get_session_stats`. The desktop loads a 120-message tail, renders a "Load older messages" control that preserves scroll position, builds the tree from flat nodes, and syncs activation metadata with one call.

- RPC protocol, additive and opt-in via `client_info`: contract-2 clients can request compact `message_delta`/`message_snapshot` streaming instead of per-token full `message_update` frames, plus `event_batch` coalescing at ~30Hz. Session frames now carry a monotonic `seq` and `sessionId`/`sessionFile`/`activationId`; `session_start`, `switch_session`, and `get_state` expose the activation id so a client can discard late frames from a session it already left. Contract-1 clients keep the existing event stream unchanged, and `tool_execution_*`/duplicate `turn_end`/`entry_appended` frames are suppressed only for negotiated delta clients.
- Desktop: negotiates delta+batch on connect, commits streamed text to the transcript at most once per frame (one `message_delta` draft instead of an O(n) array copy per token), filters late frames by session/activation, and narrows the store subscriptions for the app shell, composer, status bar, toolbar, and session tree so token updates no longer re-render the whole window.

- Voice replies are now prepared for speech before TTS: markdown structure, emphasis, fenced code (replaced by a single "with a code sample"), links (labels kept, bare URLs become "a link"), bare emails, file paths ("the file"), UUIDs/hashes, CLI flags, emoji and HTML are stripped in one ordered pass, then sentence-split. Code-only replies speak "The reply is in the transcript." instead of silence. Applies to call mode and auto-speak; the transcript keeps the raw text. New Settings → Voice → "Spoken replies": Concise (default) or Verbatim.
- `--rpc-log <path>`: RPC mode appends a direction-tagged JSONL trace of every inbound command and outbound frame, so client event-ordering races can be diagnosed from one file.
- Event-ordering conformance tests for RPC mode: handshake first, one `agent_start`/`agent_end` per turn, `message_start` before `message_end` for user then assistant, `get_state` not disturbing the event stream, and the trace format itself.
- `/search <text>`: content search across stored session transcripts (message text, names, folders) with match snippets; selecting a hit resumes that session.
- `/sessions`: store dashboard (count, size, folder, newest/oldest, largest files) and `/sessions archive` for recoverable archiving into `<sessions>/.trash`.
- `doctor` command (`a-coder-cli doctor [--json]`) and `/doctor`: version + RPC contract, config paths and parse errors, per-provider auth state, MCP server status with tool counts, session-store health, and free disk space.
- Session exports now redact recognizable secrets (provider keys, `Bearer` tokens, JWTs, PEM private keys, key/value credential assignments) before writing HTML or JSONL.
- `/mcp` shows each server's discovered tool count, and `/mcp reconnect [server]` reconnects and re-discovers without a full `/reload`.
- `/debug` is now listed in builtin command discovery (it existed but was undiscoverable).
- Running-tasks manager, CLI and desktop: opening a finished sub-agent now leads with its final answer or failure instead of only the timeline, and both surfaces act on the task — open its event log in `$EDITOR` / the OS handler, copy the result or the log path, read the kept worktree's status + diffstat, stop a running task, and re-run a finished one with its original prompt, model, isolation, and teammate binding (CLI: `c` copy, `o` open, `y` copy path, `d` diff, `r` rerun). New RPC commands `kill_subagent` and `rerun_subagent`; records now retain the spawn prompt, model provider, isolation, and team name for faithful reruns.
- CLI terminal title tracks activity — `◐` while the agent runs, `●` while it waits on an approval/question, nothing when idle — so a background terminal tab shows whether the session needs you. `Ctrl+R` opens prompt-history search (filter this session's prompts, Enter inserts the choice into the editor, Esc closes).
- Adaptive CLI footer: the status bar now keeps whole segments by priority instead of clipping characters. The context meter always survives; cost, input/output tokens, and cache stats drop in that order as the terminal narrows, and the model stays pinned right (provider prefix only when it fits). The location line keeps the path leaf with a middle ellipsis and drops the session name before the branch.
- Running tool cards show elapsed time after the first second (`● read · 2.4s`), updated by a calm 1s tick that also works with reduced motion; fast tools never flash a timer.
- `/theme` opens a theme gallery with live preview: moving the selection repaints the TUI in that theme, Enter persists it to settings, Esc restores the previous theme. The sample block shows accents, text, tool background, and diff colors before committing.

- Desktop browser settings: the AI permission gate's remembered sites are now inspectable and revocable in place (revoking writes `browser.agentApprovedHosts`, which the native gate re-reads per check), and completed downloads from this run are listed with Open/Reveal.
- Desktop browser tab restore: verified — open tabs' URLs and the active tab persist per run of the panel (previous run's tab set is restored once on a fresh mount).
- Voice call: the orb is driven by real audio amplitude — mic RMS while listening and a metered `AnalyserNode` over TTS playback while speaking (manual volume mode) instead of the synthesized oscillation.
- Voice-turn model routing: `prompt` accepts `voiceTurn`, the engine binds `voiceTurnModel` (`provider/id`, new setting) for that turn only and unbinds when it settles, so spoken turns can use a fast model while typed turns and background work keep the user's model. Desktop gets a "Model for voice turns" picker in Settings → Voice.
- Desktop chat text size (Settings → Appearance): a conversation-only scale (85–140%, default 110%) driven by `--chat-text-scale`, so message text grows without resizing the sidebar, settings, or panes.
- Desktop status bar: the project name is now a working-folder switcher (native folder picker → resumes that folder's latest session, or starts one), since the engine models cwd per runtime rather than mutating it in place.
- Desktop tray: "Keep running in the menu bar" was already wired end to end (settings toggle → `minimizeToTray` → Tauri tray with Show/Quit); verified, no change needed.
- Desktop butterbar: a persistent notice strip above the status bar (priority carousel with dots and hover-pause, one tone CSS variable, `persistKey` for remembered dismissal). Toasts stay for events; notices are for conditions that are still true. Wired to engine-protocol skew, expired/missing credentials (action: Open account), and MCP servers that cannot connect (action: Open settings).
- Desktop UI primitives: `Tip` (200 ms open, warm re-open, placement intents, keyboard-focus aware — raw `title=` retired on the surfaces touched), `SearchField` (borderless, underline on focus, hidden when the list is empty), and `FadeScroll` (masked scroll edges that follow the scroll position, `overscroll-auto` so nested lists hand the wheel back). Wired through the session rail, status bar, activity panel, and command palette.
- Desktop: named z-order ladder (`z-content/backdrop/modal/popover/over-modal/switcher/toast/boot/zoom`) replaces every ad-hoc `z-50`/`z-[80]`/`z-[1200]`/`z-[2000]`, so overlapping surfaces pick distinct rungs by construction.
- Desktop: one confirmation primitive — `confirm()` from anywhere renders a single `ConfirmHost` dialog: focus on Confirm, Enter confirms, Esc cancels, the action runs pending, failures stay open with the error inline, and success plays a short done beat. The session-rail delete now uses it.

- Session rail management in the desktop app: ↑/↓/Home/End move between rows (Enter resumes, F2 renames, Delete opens the actions menu), inline rename, pin-to-top (persisted per install, shown as its own group), delete (moved to the sessions `.trash` folder, refused for the open session), and "Copy transcript" — the stored JSONL is converted to a Markdown transcript with tool calls and results included.
- Engine RPC: `rename_session` (rename any stored session by path, live or not) and `delete_session` (recoverable move into `<sessions>/.trash`, refusing the active session, live runtimes, and paths outside the sessions store).

- Desktop: regression suite for the engine-event pipeline (11 tests, `npm test` in `desktop-app`): history-latch release on switch, echo deferral + single-paint drain, stale-switch generation guards, cross-session echo isolation, warm-cache behaviour.

- Desktop: the browser panel now opens for **any** desktop-browser tool call — the reveal matches every tool on the desktop-browser server, including MCP-qualified names (`mcp__desktop-browser__browser_tabs` and friends) that the old bare `browser_*` matcher missed (MCP tools register as `mcp__<server>__<tool>`, so the panel stayed closed while the engine's error promised it would open).

- Link-open target in Settings → Browser: "Open links in" — **Default browser** or **This app's browser**. The desktop reads `browser.linkTarget` at boot (and the settings widget syncs the live store on change), and `openExternalLink` routes accordingly: in-panel links open as a new browser-panel tab and slide the rail to the browser. Handoffs the panel declined to host, download/prompt accepts, and OAuth sign-in windows always go to the system browser regardless of the setting.
- Magic cursor in the browser panel: the page agent's runtime now renders a pointer ghost (in-page DOM, pointer-events none) that glides off-screen-in to every point an agent op acts on — element clicks and `click_at` glide then ripple at the exact dispatch coordinates, `move` glides, `type`/`select`/`press` glide, `drag` follows both ends. No IPC: the cursor lives in the page layer, so it composites correctly over layered native views and needs no panel changes. It fades out after ~1.4 s idle.
- Calendar view for scheduled tasks: the Scheduled panel gains a list/calendar toggle. The month grid shows each day's upcoming firings (daily/once jobs) and past runs as status-colored dots, with a selected-day detail listing firings and runs (plus continue-session shortcuts). Interval and event-trigger jobs render in an "Ongoing (no fixed day)" strip under the grid.
- Voice-call start screen gains a microphone picker (ElevenLabs-house-styled pill select): lists `audioinput` devices with the system default as the fallback, persists the choice (localStorage) and honors it in both the call's mic open and the composer dictation recorder; device labels appear after mic permission is granted once, with a hint covering that window.
- The shimmering connect/status text is calmer — the sweep eased from 2.2 s to 3.2 s per pass.
- Office floor (right-sidebar floor view): the 2D and 3D scenes now share one floor state, so switching views keeps seats and walks instead of replaying the walk-in; the chosen view is remembered. A status legend names the hues, and clicking a coworker opens their DM. The roster shows each errand's next fire time, and a running errand is never double-fired by the ticker.
- Huddle voice calls: a call button in a huddle or DM turns speech into a huddle message (STT → `office_send`), lets the room's normal bounded drive run, and speaks each new coworker reply in order with the speaker named first. The mic parks while the room talks; the call bar offers skip-sentence, mute, and end. Starting a 1:1 voice call ends a huddle call (and vice versa), so only one microphone is ever live. The roster now shows unread dots on huddles/DMs with activity since you last opened them (per-client read pointers, initialized at install time so existing history is not marked unread). Each coworker can carry its own TTS voice (new field in the coworker editor); a huddle call uses it per message and falls back to Settings → Voice. Open-mic barge-in works in huddle calls too: with the existing Call mode setting, speaking over a reply stops it, takes the floor, and sends the utterance as the room's next redirect.

### Changed

- Desktop shell: model and thinking controls moved from the app header to the composer footer as compact pills, where they apply to the next turn. The header now carries New, Browser, and one overflow menu (Memory, Compact, copy/clone/fork/export), and is shorter. The status bar gains a right-click menu to show or hide thinking, permission, agents, context, and stats items (persisted, with reset). The collapsed left rail now links directly to Sessions, Projects, and Tree, with tooltips and section-aware expansion.

- Desktop rendering: tool rows resolve their result from a memoized `toolCallId` index instead of each scanning the transcript; `RichToolCall`/`AskUserQuestionCard` are memoized; markdown preprocessing and short messages are LRU-cached; KaTeX cache hits no longer deep-clone; the chat backdrop no longer sits above the transcript with `mix-blend-mode`.

- Removed the persistent "Permission mode: …" footer chip in the interactive CLI: it only updated at startup and on in-CLI mode changes, so it showed a stale value whenever the session's permission mode changed from elsewhere (desktop, voice, scheduled runs). Switching modes via the selector still announces the change transiently; `/permission` shows and sets the live mode.

- The voice-call card's orb is now the ElevenLabs UI orb (github.com/elevenlabs/ui, MIT): the same three.js fragment shader (flow-warped ovals, perlin-driven rings, 4-stop grayscale ramp), driven by call phase — thinking / listening / talking states each get their ElevenLabs animation signature. Shipped with pinned three/@react-three/fiber (+ @types/three) and a bundled perlin-noise tile (no CDN fetch); `@react-three/drei` was dropped in the port (its useTexture became a plain TextureLoader). The CSS gradient blob is removed. The panel styling likewise follows the ElevenLabs voice blocks: the orb sits in their muted circular well (inset-shadow ring), connect/transcribe states shimmer (a CSS-only ShimmeringText port — `.shimmer-text` keyframes, no motion dependency), speaking lights an emerald dot, controls are rounded pills, and the start screen is their Conversation empty-state composition (orb, "Start a conversation", shimmering hint, AudioLines pill).

- Browser tool permission modes in the browser panel chrome (dropdown in the tab bar): **Agent: ask** — every new host asks once and remembered answers pass (the existing behavior); **Agent: auto** — ordinary sites run without asking, while the sensitive list (mailbox, sign-in, payments) keeps asking in every mode. Persisted as `browser.agentPermissionMode` in the engine settings read per op by the MCP gate, validated on write, surfaced in a new `browser_get/set_permission_mode` command pair.
- Browser panel auto-reveal: when the assistant's turn invokes a `browser_*` tool and the rail isn't showing the browser panel — including the rail being closed, which keeps its tab on browser — the rail slides to the browser tab automatically (deduped per tool-call id so a streaming tool's updates don't re-pop it) — the agent pulling the browser out should feel like magic, not a hunt.

- Voice-call rail panel: the call moves out of the full-screen click-through overlay into the right sidebar's own tab (phone icon; auto-opens when a call starts, pulsing dot on the rail when hidden). The panel carries the call card — mic-level orb, phase caption, tool chip, live dictation, sentence progress, mute/skip/hang-up — plus a capped call log of the user's turns and the agent's replies as they send/play. Esc still interrupts and hangs up; approvals and the composer were never covered by a scrim in the first place now.

- Escape stops an in-flight run in the desktop app (mirrors the CLI's Esc interrupt): Esc while the agent is running calls the shared abort path (haptic, user-cancel flag, engine abort) from the main window or the HUD. Its priority is the NEW escape-layer system (`src/lib/escape-layers.ts`, ported from hermes desktop): a single Esc dismisses exactly the top-most urgent surface — pending approval (deny) > command palette > find bar > model picker/command center > tab context menu > titlebar rename > engine stop — each layer registers while open and lower handlers bail on `defaultPrevented`/priority.
- Voice-call conversation style: while a voice call is live the desktop applies a runtime system-prompt addendum (new `set_system_prompt_addendum` RPC — appended to the base/extension prompt on every turn while set, cleared when the call ends, never persisted) so spoken replies read like a natural phone call: short spoken-first answers, no markdown/lists/code fences, descriptions instead of pasted output, one clarifying question instead of guessing.
- Voice settings model/voice pickers: the STT and TTS model fields and the TTS voice field are dropdowns that load their catalogs from the endpoint (`{base}/models` for models, `{base}/voices` for voices, fetched through a new `voice_fetch_json` Rust CORS-bridge command) on focus or refresh click. Shapes accepted: OpenAI `{data:[{id}]}`, plain arrays, `{voices:[…]}`, id/name/voice keys — with a manual text-input fallback (the old behavior) for endpoints without a catalog or when the user picks Custom….

- HUD mode in the desktop app: a transparent, frameless, always-on-top floating chat window (macOS vibrancy backing) showing the real transcript and the real composer over whatever the user is working on. `\hud` (slash or command palette) opens it; a top grip strip drags it and it closes independently. Architecture: the engine's `rpc://event` stream is emitted to every webview window and custom app commands are callable from any window, so the HUD runs the same event pipeline against the same stores — the reducer moved out of App.tsx into `src/lib/agent-event-pipeline.ts` for that purpose. The HUD never spawns a second engine; it paints state and shares the connection. Capabilities for the new window live in `src-tauri/capabilities/hud.json`.

- Voice call mode in the desktop app: a hands-free, voice-operated loop around the active session. A phone button next to the mic starts a call; a new voice-call controller end-points each utterance with a plain RMS gate on the mic stream (speech-confirmed after ~250 ms, sends after a configurable silence — default 1200 ms — or a 15 s cap, no ML VAD), sends via the session's prompt/queue path (mid-run utterances stack as follow-ups), and speaks the reply through a sentence-split TTS queue (two sentences in flight, ordered playback, per-sentence skip, spoken-char limit). Turn-taking defaults to half-duplex (mic parks while the reply speaks; Space/Esc/button tap interrupts; TTS-adjacent audio is always discarded as possible echo) with opt-in open-mic barge-in for headphone users. Full-screen call overlay (mic-level orb, phase caption, transcript ticker, tool chip, sentence progress, mute/skip/hang-up); approval prompts stay clickable through the click-through scrim.
- Voice-call status sounds reuse the synthesized completion-sound bank (Settings → Look & feel volume applies): a bundled `thinking-sound-voice-mode.mp3` plays as the thinking cue (synthesized ping fallback), tool calls tick with the tri-tone, connect/hang-up use their own presets; during a call the turn-end chime is suppressed since the spoken reply is the end-of-turn signal.
- Call-mode tuning in Settings → Voice → Call mode: barge-in, status sounds, silence-before-send (300–5000 ms), max utterance (3–120 s), and spoken reply char limit.

- Composio app integrations via the hosted Composio Connect MCP server (`https://connect.composio.dev/mcp`), seeded into fresh-install settings next to chrome-devtools. Auth uses a dashboard **consumer API key** from the AI-Clients setup (`COMPOSIO_API_KEY` env or the entry's `x-consumer-api-key` header); header values now support `${ENV_VAR}` placeholders (unresolvable placeholders are dropped, never sent half-substituted), and the server runs with a 5-minute request timeout. The MCP transport resolves the meta tools (`COMPOSIO_SEARCH_TOOLS`, `COMPOSIO_MULTI_EXECUTE_TOOL`, `COMPOSIO_MANAGE_CONNECTIONS`, …) as first-class `mcp__composio__*` agent tools — no SDK involved.
- Huddle logs now live in an append-only `<id>.log.jsonl` with a small `<id>.state.json` beside it: turns append one line instead of rewriting the whole room, while trims rewrite once. Existing combined `<id>.json` files are read transparently and migrated on their next write.
- Huddle log pushes are incremental: `office_huddle_delta` carries only the messages appended since the last push plus the live drive state, while `office_huddle` is reserved for first contact and resets (including after the log cap drops history). This keeps a long, active room from re-sending its complete transcript on every turn boundary.
- Huddle logs are capped at 500 stored messages. Older lines drop with every watermark and stranded-reply marker shifted, so long-running rooms no longer grow both the JSON file and the full-log RPC payload without bound.
- Virtual office performance: the floor writes all walker positions in one state update per frame instead of one per coworker, and each floor owns its animator (no cross-instance leaks or stale movers). The 3D scene re-renders on feed changes only (`visualVersion`) and reads positions in its own frame loop, so walking no longer reconciles furniture; the 2D static shell is memoized on the theme. Glow links use a wider stroke instead of an SVG blur, 3D DPR/shadow-map size are tuned for a sidebar, rendering pauses while the document is hidden, and idle motion honors `prefers-reduced-motion`.

### Removed

- **Legacy mobile bridge retired.** Removed the `a-coder serve` WebSocket/engine-process bridge (`src/serve/` and its tests); remote/mobile access now runs through the platform server, sign-in pairing, reach tunnels and the PWA shell.
- The `@composio/core` + `@composio/experimental` SDK integration: the bespoke session-tools/custom-tools wiring, the Composio system-prompt section, and the `composio.*` settings (`enabled`, `apiKey`, `toolkits`, `sandbox`, `includeWorkbenchTools`, `callbackUrl`; leftovers in old settings files are ignored). App discovery/connect moved entirely into the MCP meta tools (the agent lists and connects apps for the user), so the `/apps` CLI command, the `composio_list_apps` / `composio_connect_app` / `composio_disconnect_app` RPC commands, and the desktop Apps panel were removed with it, and the desktop `Composio` settings card is empty by design pointing at the MCP servers editor.

### Fixed

- Huddle questions addressed to the room ("both of you", "everyone", "hey guys") now carry an explicit per-coworker instruction to answer in their own voice instead of passing because a teammate already replied. A coworker who still passes leaves a visible "had nothing to add" room line, so the turn no longer looks stuck.

- Office chat reliability: replies are captured from `message_end` instead of indexing `session.messages`, so compaction can no longer lose a turn. Late replies are stored against a turn id rather than a huddle-log index. Redirects and Stop now commit through one file-lock transaction that restores/consumes watermarks correctly and refuses stale replies; Stop is published before any await and aborts only turns it owns. A restart clears interrupted `running`/`stranded` state instead of leaving rooms typing forever, and disposal prevents queued drives from starting. Sends now coalesce into one pending drive per room, queued turns re-check epoch/holds/membership before calling the model, and prompts/attachments are bounded (24k prompt chars, 6k per message, 4 attachments, 8 MiB each).

- A-Coder Bench: graders were never executed in compiled Bun builds because `process.execPath` is the CLI itself — running `process.execPath grade.mjs` booted another agent, whose final text was recorded as the grade detail. Graders now resolve an actual Node/Bun runtime (PATH plus nvm/fnm/volta/homebrew fallbacks), verify that the agent's repo copy and grader exist, and fail the run when no runtime can be found. The standalone runner no longer appends each result twice.

- Desktop browser: explicit user navigation to loopback hosts (`localhost`, `*.localhost`, `127/8`, `::1`) now loads local dev servers. A bare `localhost:3000` address defaults to `http://`; the proxy and gateway allow only the loopback host the user visited, while public pages and private LAN ranges stay blocked.

- The desktop's engine transport now drains stderr concurrently for the child's whole lifetime instead of only after stdout closes. A CLI that writes more than one pipe buffer (~64KB) of stderr no longer blocks on write and appears hung.

- Office floor: speech and error bubbles now expire by the event's timestamp, not by feed arrival — a status update no longer resurrects a 12-second-old speech bubble or a 20-second-old error. A coworker whose `turn_start` fell out of the host's 300-event activity buffer keeps its last known status instead of dropping to idle, and roster members past the six desks get distinct corridor hot-desks instead of standing on top of desk 0. Office errands can no longer double-fire while a run is in flight (`nextRunAt` previously advanced only after the run finished), snapshot pushes reuse cached huddle summaries instead of re-reading every huddle log file on each status change, and idle reaping now detaches a coworker session's activity listener.

- Desktop: session switching no longer black-holes live messages. The `session_start` handler set the history-loading latch but never released it — after the first switch, every user send's echo was deferred forever and streaming updates were dropped, so nothing rendered until another switch (or an app restart) refetched a snapshot. The switch's history load now releases the latch when it finishes (including on a failed sync) and drains any echoes deferred during the flight into one paint (the same single-paint merge the boot path already used). Transcript and tree fetches now run concurrently, so the transcript no longer queues behind `get_tree` retry backoff; the warm transcript cache is kept current with live messages so switching back doesn't flash a stale snapshot first.

- First message after opening the app not appearing in the transcript (until restart): the engine event pipeline registered only after the boot-time state fetches (tree + history + commands) finished, so anything sent inside that window — typically the user's first message — had its echo silently dropped and the reply later appended alone; restarting showed the full session from history. The pipeline now registers before the fetches (the history-load latch already guards duplicates) in both the main window and the HUD, closing the boot-window race. The desktop-browser settings provisioning also never rewrites a foreign-shaped `mcpServers` (map-style configs from other tools are left untouched instead of being replaced).
- Built-in browser tools never appearing in coding sessions: the agent MCP server existed (`http://127.0.0.1:47615/mcp`) but the engine's `mcpServers` entry had to be added by hand. The desktop now provisions the `desktop-browser` http entry into the engine's global settings at app start (added when missing, re-pointed after a port hop, updated/removed only when the entry still matches the shape it provisions — hand-customized entries are left alone) and clears it when the tools are disabled or the platform can't run the server. The browser settings card documents the auto-entry instead of printing manual JSON.
- HUD window drag/resize/close all failing: the `hud` capability file existed but was never registered in `tauri.conf.json`'s `capabilities` list, so the HUD window ran with no ACL grants — every ACL-gated core:window invoke (startDragging, startResizeDragging, close) was denied while ungated custom commands kept working (hence "engine connected" but "can't drag or close"). The capability is now registered, and drag/close failures are reported through the renderer diagnostics log instead of being swallowed.
- HUD open failing with `Command plugin:window|get_all_windows not allowed by ACL`: `WebviewWindow.getByLabel` needs `core:window:allow-get-all-windows`, now granted on the main-window capability. The HUD also gained a titlebar toggle (picture-in-picture icon next to the right-sidebar toggle) beside the `/hud` slash command.


- Decision-model support (System One wire): a new read-only, approval-free `decide` tool lets the agent route typed judgments ({state, 1-16 named questions: choice/noul/score}) through a decision model instead of a full LLM call — resolution order: explicit `decide` arguments or `settings.decisions {provider, model}`, then the first reachable keyless local server (Ollama, LM Studio, llama.cpp, Unsloth — zero-config after e.g. `ollama pull clef-flash`), then OpenRouter's JeV beta when `OPENROUTER_API_KEY` is set, with an actionable error naming every option. Results render as a probability card (chosen option, bar, confidence) and ship raw answers JSON; the desktop/rpc surface the same card through the generic tool-result flow. The auto-mode permission classifier now prefers a decision model over the LLM classifier when one is reachable: the gate is a `{verdict: choice[allow|block], risk: score}` question pair scored on the tool-call proposal, mapped onto the same verdict/circuit-breaker semantics (failures degrade to the LLM classifier, blocks degrade to a prompt), and the block reason carries the engine and probability (`Auto-mode classifier (clef-flash p=0.94): ...`). Docs: docs/decision-models.md; decision models deliberately stay out of the chat `/model` list.

### Fixed

- OAuth sign-in (`/login`) in compiled Bun binaries (the shipped `pi`/a-coder engine executables) fails with `ResolveMessage: Cannot find module './openai-codex.ts' from '/$bunfs/root/pi'`: the binary entrypoint stopped calling `registerBunOAuthFlows()` (the line was lost in the rebranding), so every OAuth flow fell back to its runtime dynamic import, which cannot resolve inside a standalone executable. The bundled flows (Codex, ChatGPT, Anthropic, Copilot, OpenRouter, Kimi, xAI, Radius) are registered again.
- Project-scope `mcpServers` no longer replace the global server list: settings merge is scope-aware and the effective set is the union of global + project entries keyed by name — same-name project entries fully replace the global one, and everything is annotated with a `source` (`global` / `project`). The MCP status store carries the source and `/mcp` labels project-defined servers `(project)` (also in disabled/error lines); the desktop MCP editor captions each scope with the merge behavior.

- Fixed a crash of the running TUI when a long-running bash command finished: the partial-update path returns the live progress component, which the finished-render path then reused — type-confused — as the bash result component, so the output-preview cache closure rendered against a missing `.state` and the first synchronous repaint (the fullscreen renderer's mouse-dispatch hit-testing) threw an uncaught TypeError and exited pi. The result renderer now reuses a `lastComponent` only when it actually is a `BashResultRenderComponent`.

### Added

- Bundled-first-party skills: the package ships a vendored skill directory (`packages/coding-agent/skills/`, lowest precedence, source `bundled`, user/project overrides win) starting with `lemo-opuscar` — Lemomo's code-driven film directing skill (43 styles, MIT). On first use its `setup.sh` self-downloads the style library to `~/lemo-opuscar` (sparse clone: guides, core tools, every STYLE.md), so film-making works out of the box in the CLI and the desktop without installing anything manually. Requires Node 20+, ffmpeg, Python 3.11+/uv for rendering.

- Bounded task graphs: the graph is now a work frontier instead of ever-growing history. Completed tasks get a `completedAt` stamp; past the 15 most recent, completed tasks auto-archive to `archive.jsonl` (read-only history — ids stay resolvable via `task_get`, `task_list` gains `include_archived: true`, archived tasks refuse `task_update` mutations except explicit deletion, and delete cascades reach archived rows). Tool-result snapshots carry `archivedCount` so the `/tasks` panel and the desktop Task panel show the open frontier first with a "+N archived" tail instead of every completed row since session start. Disk growth: stale task-list dirs (one per session) are removed once per process at startup after 30 days untouched — settings key `taskRetentionDays` (0 disables, mirrored in the desktop settings under the same name). Found and fixed along the way: deleting an archived task left dangling references in live siblings.
- Engine binary builds are hardened against the upstream Bun non-AVX2 regression (oven-sh/bun#30613): x64 engine targets are compiled with bun 1.3.8 — the last version that works on CPUs/VMs without SSE4.2/POPCNT (bun >= 1.3.9's WebKit `-march=nehalem` change makes compiled engines crash with 0xC0000005 at startup) — while arm64 targets (including the windows-arm64 cross-compile, which exists only since bun 1.3.10) build with bun 1.3.13. CI supplies both (`BUN_BASELINE_BIN`), and `build-binaries.sh` enforces the per-ISA policy with instructions, keeping local release builds from shipping crashing engines.
- Actionable computer-use install guidance: when the cua-driver binary is missing, failed `computer` calls (including `action: "doctor"`) return a `backend_unavailable` payload with an `install` object — platform/arch-matched release asset (tag `cua-driver-rs-v0.33.3`), direct URL, the agent bin dir, and copy-pasteable install commands — instead of a vague "install it from the releases" message. The driver auto-resolution now also checks `~/.a-coder/cli/agent/bin/` (`cua-driver.exe` on Windows) after PATH, `where` is used instead of `which` on Windows, and a new `docs/computer-use.md` documents enabling, backend resolution, install commands, doctor diagnostics, and the security posture.
- Six new built-in color themes beyond the dark/light pair: Nord, Gruvbox (dark + light), Catppuccin (Mocha + Latte), Tokyo Night, and Solarized (dark + light) — hand-tuned 56-color palettes with the full theme surface (thinking ramp, syntax, diff, markdown, export tokens), selectable via `/theme` or `settings.theme` alongside custom themes.
- Self-extensible sub-agents are now documented and shipped with examples: `docs/subagents.md` covers the two built-ins (`general-purpose`, read-only `Explore`), the Markdown definition format (frontmatter `name`/`description`/`tools`/`disallowedTools`/`model`/`maxTurns`/`permissionMode`/`isolation` with `worktree` filesystem isolation), project-vs-user precedence, per-spawn overrides, and the `spawn_subagent`/`wait_subagent`/`get_subagent_status`/`kill_subagent` tool surface; `examples/agents/` ships `pr-reviewer`, `test-loop`, and an `Explore` override (with a test asserting they parse), and the agent can scaffold new definitions on request — the docs nav and README link it, and the easy-agent parity gap for bundled agent examples is closed.
- Documentation sweep (2026-10-05): all docs pages verified against the current feature surface. Fixed shipped git-conflict markers in settings.md, stale `.pi/` project paths, `pi` CLI invocations and product naming, dead `pi.dev` endpoint references, wrong shortcut claims (Shift+Tab is the permission-mode selector; thinking cycles on Shift+Ctrl+M; tool-output toggle is Ctrl+Shift+O), and removed obsolete env rows (`PI_CACHE_RETENTION` as a CLI-managed env; session env is `A_CODER_SESSION_*`). settings.md gained the TUI/fullscreen, computer-use, MCP servers, memory, status line/output style, workflows, updates, and local-model-server setting tables; providers.md documents the keyless local model servers (Ollama/Ollama Cloud/LM Studio/llama.cpp/Unsloth/vLLM/SGLang), the new OAuth providers, and the new API-key providers; rpc.md documents all previously-undocumented methods (queue management, permission/plan mode, auth/models, session management, Composio apps, office errands) and the new events; extensions.md gained `registerMarkdownTransformer`, the `before_provider_headers` hook, and `ui_prompt_start/end`; the desktop README now matches the shipped app (MCP editor, local model servers, mobile access, computer use, shortcuts, settings panels); quickstart/index got the current defaults, install script, and browser-control-out-of-the-box note.
- Fresh installations come with the chrome-devtools MCP server pre-configured: the first run seeds a `mcpServers` entry (`chrome-devtools-mcp@latest` via npx, `cmd /c npx` on Windows) with `--isolated` (throwaway per-session Chrome profile) and `--no-usage-statistics` / `--no-performance-crux` (the server's telemetry off), so browser control works straightaway. The seed persists immediately — subsequent partial settings saves keep it — and is then an ordinary user-owned entry: deleting it sticks, and any pre-existing settings file (even `{}`) disables seeding entirely.
- Sign in with ChatGPT (`/login openai`): the `openai` provider gains an OAuth method (ChatGPT subscription) via the new pi-ai flow — fixed-port browser callback with manual paste fallback, port-in-use failures instead of state-mismatch races, and a device ID (settings `deviceId`) sent as the agent host ID.
- Mermaid diagrams in the TUI: `mermaid` code fences render as themed Unicode diagrams in the chat instead of raw code blocks (`markdown.mermaid` setting: `off` / `final` / `streaming`, default `streaming`; oversized or unsupported diagrams fall back to the original fence, and partial-render warnings are summarized on a single line once the render settles). Adds the `registerMarkdownTransformer` extension API — extensions can now rewrite user/assistant/thinking markdown before terminal rendering with width awareness (`MarkdownTransformContext`), applied via the new `Markdown` transform option in the chat components. `docs/settings.md` documents the new setting.
- vLLM and SGLang local servers: served models discovered from `/v1/models` with real context windows (`max_model_len` when reported), listed and selectable like other keyless local providers (`/login vllm` / `/login sglang` set a base URL; defaults `http://localhost:8000/v1` and `http://localhost:30000/v1`), refreshable on a 2-min cadence, and configurable via the desktop Settings "Local models" section (`VLLM_BASE_URL` / `SGLANG_BASE_URL` env or `localProviders.vllmBaseUrl` / `sglangBaseUrl` settings).
- Fullscreen TUI mode (default): the terminal UI now runs in the terminal's alternate screen with a fixed editor/status dock and a scrolling, searchable transcript — ported from upstream's alternate-screen renderer family (see the pi-tui changelog for the full breakdown). `--tui-mode <regular|fullscreen>` overrides per invocation; `/settings` switches live (blocked while overlays are open, editor/scroll state carried across the switch). Configurable via the new `tuiMode`, `fullscreenExitOutput` ("transcript" reprints the transcript on exit, "resume-hint" prints only the resume hint), `fullscreenScrollbar`, `fullscreenCopyOnSelect`, and `fullscreenWheelScrollLines` settings. Keybinding additions: fullscreen transcript actions (`tui.altScreen.*`: page/half-page/line scrolling, prompt navigation, search) with Windows/WSL-aware defaults, and `app.message.copy` (ctrl+x) which copies an active selection or the last assistant message.
- Clipboard modernization: copy goes through pi-tui's native host-clipboard module when present (with command fallbacks and OSC 52), plus `readClipboardText` / `readClipboardFilePaths`; pasting now handles Finder file paths, images, and text.
- Upstream tier-1/2 port. New extension hook `before_provider_headers` (upstream #6350): extensions mutate per-request provider headers in place after static assembly and before the HTTP call; throwing handlers are isolated. Session metadata now reaches bash as `A_CODER_SESSION_ID` / `A_CODER_SESSION_FILE` / `A_CODER_PROVIDER` / `A_CODER_MODEL` / `A_CODER_REASONING_LEVEL`, resolved per command start (upstream #6967), with a new environment-variables doc and a bash `exposeSessionEnvironment` opt-out. Skills stay available with bash-only toolsets (`read` OR `bash` is a loader; upstream #8552). Tool-result images are auto-resized per the existing `autoResize` setting, including images injected by extensions (upstream #7330). `AI_AGENT` env marker for child-tooling attribution (upstream #7493); `shellPath` expands `~` (upstream #6470); sub-agents inherit the session's model/per-model overrides and agent config (upstream #7897); edit accepts a single `{oldText, newText}` object in every caller shape it arrives in (upstream #8011); image MIME detector export (upstream #8600); truncation-recovery failures now say whether context-overflow compaction or an output-cap cut failed (upstream c7c763f5c); length-truncated summaries are rejected rather than checkpointed (upstream #7048 semantics, already present, now tested).

### Added

- Experimental `computer` tool, configurable via the new `computerUse` setting (default off; the `A_CODER_CLI_COMPUTER_USE=1` env still overrides): desktop control on macOS/Windows/Linux driven through the external **cua-driver** binary (from the cua repo) over MCP-on-stdio, mirroring the transport contract Hermes uses against the same driver. One tool, `action` discriminator: `capture` (som = screenshot with numbered element overlays + AX element list, vision = plain screenshot, ax = tree only), `click`/`double_click`/`right_click`/`middle_click`, `drag`, `scroll`, `type`, `key`, `set_value`, `wait`, `list_apps`, `list_windows`, `focus_app`. Element-index clicking with snapshot `element_token` staleness detection; background-first input delivery (no focus steal), `delivery_mode: "foreground"` gated on the driver's live schema (refused, never silently downgraded); sticky-target guard returns `input_target_mismatch` instead of typing into the wrong window; every result carries a verdict (done / verify fresh state / escalate). Destructive system shortcuts (logout/lock/empty-trash, alias- and hyphen-proof) and dangerous `type` payloads (pipe-to-shell, `sudo rm -rf`, fork bombs) are hard-blocked before approval. Permission-aware: read actions (capture/list/wait) are free; input actions weigh like mutating tools in every mode (blocked in read-only, prompt in ask, classifier-checked in auto). Fail-closed recovery: a timed-out driver call's outcome is unknown — never replayed, transport rebuilt before the next call. Driver binary resolution: `A_CODER_CUA_DRIVER_CMD` override, then PATH; child env strips provider API keys and disables cua-driver telemetry by default. The TUI settings screen gates enabling behind a disclaimer submenu explaining how desktop control works (labeled screenshots, no focus steal, permission-mode gating, hard blocks) with an explicit "I understand — enable" choice; the toggle persists via settings and takes effect when a session rebuilds its tool runtime.
- RPC engines announce themselves: the first stdout frame in `--mode rpc` is an `engine_info` event carrying the engine version and a protocol contract number (`RPC_CONTRACT` in rpc-types.ts, currently 1), so embedded clients can detect engine/client skew early instead of failing cryptically downstream. Clients predating the event ignore it and treat the engine as contract 1. The serve bridge's `server_version` handshake frame and `/info` endpoint now carry a matching `contract` field.
- Auto-update handoff marker: the TUI's self-update writes `update-handoff.json` before relaunching, and the next startup reports the outcome — "updated to vX" when the relaunch landed on the new version, or "an update to vX did not complete" with a retry hint when it didn't. The auto-update also no longer tears down the TUI mid-compaction (previously only mid-response was guarded).
- Serve bridge: client lines the engine cannot accept (not started, exited, or crash-restarting) are refused back to the sender with a new `engine_unavailable` bridge control frame instead of being dropped silently, so an approval answered during an engine crash can no longer vanish while the agent blocks on it forever. A stdin `error` handler also keeps a write racing the engine's death (EPIPE) from taking down the whole serve process.
- Computer tool `doctor` action (free, no approval): runs the driver's `health_report` when advertised (schema v1 contract: overall status, per-check pass/fail/skip with remediation hints — binary version, platform, session, bundle identity, TCC accessibility + screen recording, AX and capture capability), falling back to a minimal `check_permissions` report on older builds. Backend failures now carry a hint pointing at the doctor action and the `A_CODER_CUA_DRIVER_CMD` path.
- Computer tool screenshot dedup (context economics): a capture of the same target (app, window) whose bytes are identical to the last delivered frame omits the image block in favor of an explicit "screen unchanged" note (element indices and tokens remain current). Append-only; bounded by a streak cap of 2 consecutive omissions so full pixels are re-delivered before state can drift from what the transcript shows. ax captures never update dedup state (they deliver no image).
- Re-added the OpenAdapter provider: default model mapping, display name, and the dynamic `/v1/models` refresh (removed in v0.80.101).
- New Unsloth provider entry (keyless local OpenAI-compatible server, default `http://localhost:8888/v1`, `UNSLOTH_BASE_URL` override): display name, ModelRegistry dynamic refresh with the same best-effort/retry policy as the other local providers. Registered as a keyless local provider, so `/login unsloth` shows a base-URL dialog and the desktop Settings → Models → Local models section has an "Unsloth address" field that applies through the same `localProviders.unslothBaseUrl` setting.
### Added

- Mobile bridge: new `a-coder-cli serve` subcommand exposes the same RPC engine protocol to mobile clients over an authenticated WebSocket (`/rpc`; Bearer header or `?token=`). The bridge spawns the engine (`--mode rpc`, same contract as the desktop app) lazily on the first authenticated client and forwards NDJSON frames verbatim in both directions, injecting only `"type":"bridge"` control frames (`connected`, `engine_exited`, `engine_failed`, `shutting_down`, `server_version`). Pairing: a per-machine 256-bit token (timing-safe compare, persisted under `~/.a-coder-cli/agent/serve/token`, `--rotate` to regenerate) is printed to the terminal as a QR code plus 4×8 manual chunks; discovery via mDNS (`_a-coder._tcp`, `--no-announce` to disable); failed handshakes are rate-limited per IP (10 per 15 min); slow clients are dropped above an 8 MiB buffer; crash-restart policy max 2 restarts; default idle-exit after 30 clientless minutes (`--idle-exit 0` disables). Flags: `--cwd`, `--port` (8787 with auto-probe), `--bind`, `--provider`/`--model`, `--continue`, `--token`, `--max-clients`, `--idle-exit`, `--no-auth` (loopback only), `--no-announce`, `--rotate`.
- The serve bridge now sends a per-client `server_version` control frame immediately after the WebSocket handshake completes (clients treat it as auth-complete and start their initial sync; matches the mobile app's pairing protocol).
- `set_session_name` now accepts an optional `sessionPath` so clients can rename background sessions without switching to them; without it, the active session is renamed as before.

- Desktop onboarding tour. First launch now plays a ~2-minute guided walkthrough video (chat and sessions, the model picker, approvals, workflows/ultracode, Your Office, scheduled tasks, the activity inbox, voice mode, and CLI engine parity) before the folder picker; it autoplays muted with burned-in captions and can be skipped. Settings > General gains a "Welcome tour" control that replays it anytime; if the bundled video is missing the modal falls straight back to the folder picker.

- Cron — scheduled tasks for the main coding agent. Jobs pair a name, a prompt, and a schedule (`every:<n>m|h|d` minimum 5 minutes, `daily:HH:MM`, or one-shot `once:<date>`), persist in `~/.a-coder/cli/agent/cron/jobs.json` scoped to the project they were created in, and fire on a process ticker: the prompt is delivered to the project's active session (queued behind a running turn) or — when the project has no open session — to a continuity background session that repeat runs reuse. Fires are bounded by a 15-minute abort and run unattended with automatic tool permissions. Surface: `/cron` (list/add/run/pause/resume/remove), new RPC commands (`cron_list`/`cron_create`/`cron_update`/`cron_delete`/`cron_run_now`) with live `cron_update` snapshots, and a Scheduled panel in the desktop right sidebar (run-now, pause/resume, edit, delete).

- Run history + activity inbox. Every cron run is persisted (`~/.a-coder/cli/agent/cron/runs.json`, last 20 per job: trigger, delivery, status, error, session file) and pushed to RPC clients as `cron_run` started/finished events; `cron_runs` fetches a job's history. The desktop Scheduled panel grows a per-job run history (status dots, expand, and Continue — one click reopens the run's session to pick the conversation back up), and a new Activity right-sidebar tab aggregates the inbox: pending approvals and run outcomes sort to "Needs attention" with an unread badge; anything with a session opens it on click.

- Cron event triggers (Loops-style): jobs can fire on workspace events beside schedules — `on:turn-end` (after the agent finishes a turn in the project, coalesced by a quiet period, default 30 min) and `on:commit` (once per new commit, deduped by a persisted head watermark). Surface: `/cron add <name> on:turn-end|on:commit <prompt>`, an "On event" schedule kind in the desktop editor, and the `event` schedule kind over RPC.

### Changed

- RPC: `get_state` now includes the active session's workspace (`cwd`), and `switch_session` responses carry the authoritative session identity (`sessionFile`, `sessionId`, `sessionName`, `cwd`) so clients can adopt tab labels and workspace indicators immediately without depending on `session_start` event ordering.

- The running-tasks viewer (Down on an empty editor, `/subagents`) now scrolls: the picker renders a windowed list sized to the terminal (4–18 rows with `… N more above/below` markers) whose viewport follows the cursor, so a workflow's swarm of sub-agents or a pile of background processes can be navigated no matter how many there are. The bash-process live view gained ↑/↓ scrolling over the retained output tail (previously agent timelines only).

- The `/model` picker now fetches the live catalog from every provider on open: the cached list paints instantly (the picker never blocks on the network), then `refreshDynamicModels(force)` re-fetches all fetchable providers — Ollama Cloud, OpenAdapter, LM Studio, llama.cpp, and local Ollama — bypassing their 2–5 minute TTL caches, and the list repaints with any newly added models. The repaint re-applies the user's live search query so a late refresh never clobbers typing. `/scoped-models`, `/model <term>` and the post-login flow already fetched fresh via the registry cache reset; model cycling keeps its TTL cache on purpose so rapid cycling stays instant.
- Redesigned settled tool call results as uniform three-layer cards: an outcome headline (✓/✗ glyph + tool-specific stats — `40 lines` for read, `6 matches in 2 files` for grep, `+12 −4` for edit, `N lines` for write, `N entries`/`N results` for ls/find, `exit 0 · 1.2s` for bash replacing the trailing Took line), a 3-line content preview with one unified `... N more <unit>, ctrl+shift+o to expand` footer everywhere, and errors that always break through. Compact-classified resource reads (AGENTS.md, SKILL.md, docs) stay headline-only. MCP and renderer-less extension tools collapse from a raw output dump to the same headline + preview block, and their args JSON now only shows when expanded.

- Reorganized the interactive TUI layout into clean zones: background sub-agent and background-process status now render as one consolidated status rail — a single line flush below the editor (`⚡ 2 running · backend (5 tools, 8s) · npm run dev (12s)`) with a dim right-aligned `↓ tasks` hint for the running-tasks viewer — replacing the three scattered surfaces (the inline `⚙ AGENTS` transcript card, the `⚡` agents bar above the editor widgets, and the `▸` processes bar below the footer). Errors and warnings render as a grouped notice block pinned at the end of the transcript (`✗`/`⚠` icons, theme colors, hanging-indent wrapping, identical consecutive notices collapsed with a ×N count, only the 6 most recent shown) instead of naked `Error:` text lines spliced into the conversation.

### Added

- Added the `queue_remove` RPC command (`{ kind: "steering" | "followUp", index }`) to remove a single queued message by index, with `AgentSession.removeQueuedMessage` and per-index steering/follow-up removal in the agent queue — clients (the desktop queued-messages panel) can dequeue individual items instead of only clearing the whole queue via `clear_queue`.

- Added script workflows (dynamic multi-agent runs, upstream Claude Code dynamic-workflows parity): a workflow is a plain JavaScript file — `export const meta = { name, description }` plus a top-level-await body — that orchestrates in-process background subagents through runtime primitives injected into a sandboxed context: `agent(prompt, {schema, label, model, agentType})` (structured outputs validated against JSON Schemas with retries; proven schema self-contradictions fail statically; stops/failures resolve to null), `pipeline(list, fn)` (one agent per item, null slots preserved), `parallel(tasks)`, `phase(title)`, `log(msg)`, and the `args` global. The script holds the loop, branching, filtering, and intermediate results — the model's context only sees the final answer. Determinism guards (`Date.now()`, `Math.random()`, no-argument `new Date()` throw) make runs replayable: run state persists a start-ordered agent log under the session directory, and `run_workflow { resume: "<runId>" }` re-executes the script — completed agents whose prompts are unchanged replay from cache, everything from the first changed prompt onward reruns (refusing while its agents are live). Concurrency is capped by the `workflowMaxConcurrentAgents` setting (1-256, default 16) via a run-wide semaphore; runs are bounded by a 4096-item cap per pipeline/parallel call, a 1000-agent cap, and a 50-minute budget, with a large-run advisory past 25 agents. Saved workflows register as `/<name>` slash commands (project `.a-coder-cli/workflows/*.js` wins over the personal dir, which wins over package-provided `workflows/*.js` distributed via the packages system) and launch through normal permission evaluation — arg-scoped rules pre-approve by name (`run_workflow(<name>)`) or for all (`run_workflow(*)`); `/workflows` lists runs, drills into per-agent status/tokens and live sub-agents, stops runs or single agents, restarts a running agent, pauses/resumes, and saves a run's script as a command. Rate-limit-looking agent failures auto-pause the run (status paused, completed agents kept) and retry the same request on resume, up to two waits. A prompt-cache stagger holds same-signature fan-out siblings until the leader's response begins (`workflowPrefixStaggerMs`, default 5000, 0 disables). A `/ultracode` command toggles session-scoped auto-orchestration: every typed prompt carries guidance to plan substantive tasks as dynamic workflows while trivial tasks stay inline. Workflow meta blocks can declare `phases: ['...']` (deduped, validated) so progress and approval surfaces show phase groups before any phase() call runs. The desktop renders run_workflow permission prompts as a workflow approval card — workflow name, declared phase chips, and a token-usage caution — with Allow once / Always allow (grants a session-scoped `run_workflow(<name>)` rule via the new `add_session_allow_rules` RPC command) / Deny actions. A process-level run registry drives host progress surfaces: RPC clients receive live `workflows_update` summaries (output-free, per-phase and per-agent status) and can stop runs with the `stop_workflow_run` command. Active runs render a live per-phase progress widget below the editor (mirrored on the desktop's extension-widget surface), and the `workflowKeywordTrigger` setting (default on) transforms a typed prompt containing "ultracode" so the model authors + runs a workflow for the task instead of working turn by turn. Ships a bundled `deep-research` example (search fan-out → read → adversarial verify → cited report), a `workflow-authoring` skill, and format docs in `docs/sops.md`.
- Added the SOP authoring system for skills (`.sop.md`): ports the Strands agent-sop conventions as parameterized, constraint-based skill workflows — named parameters collected upfront, per-step RFC 2119 constraint blocks (MUST/SHOULD/MAY), explicit interactive-vs-auto mode behavior, and `progress.md` resumability. SOPs are ordinary Agent Skills with structural validation on load (warnings only) via the new `sop.ts` module wired into skill loading; format spec in `docs/sops.md`, template + worked example under `examples/sops/`, and an `sop-author` authoring skill.
- Added team handoff guardrails and shared secret redaction: `send_message` feeds a rolling-window handoff guard (8-message window, 3 unique sender→recipient pairs) that appends an advisory when the exchange collapses into a loop, `spawn_subagent` refuses to clobber a running subagent id, and shared redaction primitives (`PROTECTED_ENV_VARS` blocklist, sensitive-key masking, `redactRecord`) apply the two-tier doctrine that no consent bypass disables redaction — analytics capture redacts unconditionally.
- Bench works from anywhere: the 5 starter tasks are embedded in the package (`bench init` or the wizard scaffolds them into `./bench` when no `bench/tasks` exists nearby; existing files are never overwritten), with a `Scaffold starter tasks` action in the desktop Bench panel for projects without tasks.
- Added A-Coder Bench (`a-coder bench`): an interactive benchmark wizard for measuring (model × harness) pairs — model selection (searchable catalog with local providers discovered live), runs per task, task selection, a how-it-works briefing, and a health & safety confirmation (tool access in allow mode, sandbox-is-working-directory-not-security-boundary, real-token cost warning) before any model is invoked. Runs execute headless in fresh per-run repo sandboxes with wall-clock timeouts and hidden graders (the grader is never visible to the agent), record raw event streams plus structured results to `bench/results.jsonl`, and finish with a rendered leaderboard (pass@1, pass@any, tokens, turns, tool/edit-failure rates) written to `bench/leaderboard.md`. Self-hosted endpoints (vLLM, SGLang, LM Studio, ollama serve) plug in via `--endpoint`/`--api`/`--api-key` through a per-run `models.json` custom provider; `--model provider/id` and `--runs N` skip wizard steps. The shared execution core lives in `packages/coding-agent/src/bench/`; a standalone `bench/runner.ts` script drives the same core for scripted runs. Ships with 5 starter tasks (crash fix, implement-function with hidden edge cases, off-by-one with a fully hidden suite, precise JSON edit, refactor-extract) whose graders are verified to fail on broken repos and pass on golden solutions.

- Added A-Coder Cloud (Sovereign Edition) v0, the self-hosted always-on agent fleet built on Open-PC's architecture: new `@earendil-works/pi-cloud` package with a task store, git sync layer (`ac-cloud/<task-id>` branches, WIP checkpoint commits, diff summaries, optional origin push), a daemon (`a-coder cloud serve`, unix-socket IPC, auto-started on demand, orphaned tasks re-queued after daemon restart), and a task runner that drives an a-coder RPC agent in a cloned workspace — checkpointing, wall-clock budget, extension-UI prompts auto-declined for headless runs. Tasks can be driven with a saved declarative workflow (`--workflow <name> [--args <json>]`, prompt optional) that the worker executes via run_workflow; finalize summarizes the workflow runs into the record and copies their state into the task artifacts for continuity. The agent writes `report.md` into the repo itself; the control plane adds a structured report (commits, diffstat, changed files, token/tool usage, warnings, workflow runs) plus session continuity (session JSONL copied into the task artifacts). CLI: `a-coder cloud spawn <repo> [prompt...] [--workflow --args --base --model --timeout --push]`, `status [--json]`, `review <id>` (prints workflow runs and failed steps), `stop <id>`, `serve`.

- Built-in `read`, `bash`, `edit`, and `write` tools prefer strict JSON-schema sampling by default (`constrainedSampling: { type: "json_schema", strict: "prefer" }`): providers that support strict tools enforce the schema; others fall back silently. Extensions can re-register tool definitions with `constrainedSampling: false` (upstream pi parity).
- Compaction, branch-summarization, and retry spinners now render inside the editor top border alongside the working indicator (upstream pi parity), instead of occupying a separate status row. TUI editor borders gained centered scroll indicators via overridable `renderTopBorder`/`renderBottomBorder` hooks in `@earendil-works/pi-tui`, and custom editors opt in with `{ embedWorkingStatus: true }`.
- Added the `/thinking` command (upstream pi parity): no argument opens a searchable thinking-level selector that marks the current level and the startup default, with Ctrl+S (new `app.thinking.save` keybinding) saving the selection as the startup default; a level argument sets it for the session only. `AgentSession.setThinkingLevel`/`cycleThinkingLevel` gained `{ persist }` options — session changes no longer rewrite the saved default implicitly; explicit save flows do.
- Added `AGENTS.override.md` per-directory context overrides: when a directory contains `AGENTS.override.md`, it is loaded instead of that directory's `AGENTS.md`/`CLAUDE.md`; other directories layer normally (upstream pi #7681 parity).
- Added `SessionManager.inMemory(cwd, options, entries)` for restoring sessions held outside the filesystem (e.g. a database): entries are adopted with their tree, labels and compaction structure intact, a stored session header carries its identity and version through migration, and headerless entries become the body of a fresh session (upstream pi #8980 parity).
- Added `ui_prompt_start` / `ui_prompt_end` extension events (upstream pi #8355 parity): hosts can distinguish active agent work from time spent waiting on blocking `ctx.ui` prompts (select/confirm/input/editor/custom), with nested prompts tracked by depth. RPC/desktop clients receive them as extension events for waiting-state rendering.
- Added the `pi auth` command surface (upstream pi 99e34013d/a261366bd parity): `auth print-api-key`, `auth print-bearer-token --min-expiry <duration>`, and `auth check [--json] [--credentials] [--no-refresh]` resolve credentials through the model registry and auth storage without starting a session. `--no-refresh` only refreshes tokens that are already expired; `--min-expiry` requires validity for the requested window and refreshes proactively.
- Added `ctx.modelRegistry.stream()` and `streamSimple()` for extension model calls through configured providers with resolved authentication (upstream pi #8964/#9272 parity). Setup failures surface as error events on the returned stream.
- Added RPC `clear_queue` to retrieve and remove queued steering and follow-up messages, for interactive Esc behavior (upstream pi #8432 parity): clear before `abort`, then restore the returned text in the client editor.
- Added in-place managed-install updates that stage the release tarball, verify its SHA256, and atomically activate it (upstream pi parity).

### Fixed

- Fixed Inception Labs (Mercury) requests failing with `Role must be one of assistant, function, system, tool, user`: the API rejects OpenAI's `developer` message role and reasoning/store extensions, but the auto-detected compat treated it as a standard OpenAI-compatible endpoint. Inception models now explicitly request the classic `system` role, `max_tokens`, and no `reasoning_effort`/`store` fields. Verified end-to-end against the live API.

- Fixed the computer tool's `type` action calling a nonexistent driver tool: the action name was passed through as the driver tool name (`type` instead of `type_text`), so typing failed with the driver's confusing "no reviewed risk classification" refusal while `set_value` worked. The action now maps to `type_text`, and every dispatch verifies the mapped tool against the driver's advertised `tools/list` first — a stale mapping now fails with an actionable `driver_tool_unavailable` error instead of a permission mystery. Driver-side authorization refusals (standard-mode risk gate, bounded capability manifest, unrestricted-only operations) translate into verdicts with `code: "driver_permission_refused"` and a mode-specific hint; nothing was executed in those cases.

- Fixed the Inception Labs provider being unreachable in the UI: it was missing from the CLI's built-in provider display names, which excluded it from the `/login` provider list (so no key could be added) and therefore from the `/model` picker and desktop provider list. It now appears in `/login` (API key), `/model`, and the desktop account providers.

- Fixed the CLI crashing at startup when a dynamic provider (Ollama Cloud, LM Studio, llama.cpp, Ollama) was unreachable: a failed background model-list refresh used to reject through `refreshDynamicModels()` and escape to the top level, killing the CLI with a stack trace. Refreshes are now genuinely best-effort — the failure is logged as a single-line warning, the last known models stay available, and only an explicit forced refresh (e.g. from the model picker) surfaces the error message to the UI.

- Fixed OpenRouter (and other OpenAI-completions) models failing with combined context-length 400s like "Requested token count exceeds the model's maximum context length ... 107115 tokens from the input messages and 943718 tokens for the completion" (seen on glm-5.3-flash, whose advertised completion cap exceeds what the backend accepts next to the prompt): the existing retry-without-max_tokens recovery now also matches these combined-limit rejections that describe the completion budget without naming the request field, both the OpenRouter/Cloudflare shape and the classic OpenAI "N tokens in the completion" shape. Prompt-only overflows still surface immediately instead of retrying.

- Fixed the post-self-update relaunch dying with `setRawMode failed with errno: 5` (EIO): the updating process used to exit the moment the new binary spawned, handing the terminal's foreground process group back to the shell while the child was still booting, so the relaunched TUI called setRawMode from a background process group. The parent now stays alive (holding the foreground) until the relaunched CLI exits and mirrors its exit status, so the update handoff is seamless.

- Fixed local-provider models (Ollama, LM Studio, llama.cpp) being unresolvable in headless/print mode: `--provider ollama --model <id>` failed with `Unknown provider` because CLI model resolution ran against a registry that had never probed the local server — `refreshDynamicModels()` is awaited in `--list-models` and interactive mode but was never called in the print path. Model resolution now retries once after a dynamic-model refresh, so headless runs discover local-provider models exactly like the interactive picker does (no added latency when the spec already resolves).
- Fixed local Ollama (and LM Studio / llama.cpp) models erroring with "No API key found" even though keyless local servers need no key: the `/model` picker listed these models as available (keyless), but model selection, prompt submission, and the streaming auth resolver still required stored credentials — only users who had gone through `/login` (which stores a `not-needed` placeholder) could actually use them. Keyless local providers are now treated as configured everywhere: `hasConfiguredAuth` exempts them (matching `getAvailable`), and request-time auth supplies the same no-key placeholder credential `/login` stores when nothing else is configured. Real stored keys (auth.json or models.json) still take precedence.
- Fixed `/reload` not picking up MCP server changes: the inline extension factory list (including `createMcpExtensionFactory`) was assembled once at ResourceLoader construction, so adding, changing, or removing an MCP server in settings.json only took effect after restarting the CLI. `reload()` now rebuilds the inline factories from fresh settings; the previous connections close cleanly via the `session_shutdown` (reason `reload`) event that fires before the rebuild.
- Fixed direct RPC `steer` and `follow_up` commands bypassing extension `input` handlers ([#8718](https://github.com/earendil-works/pi/issues/8718)): both now run through the same input-handler/queue path as interactive submissions, with `source: "rpc"`.
- Fixed RPC `abort` reporting success without cancelling an in-progress manual compaction ([#8920](https://github.com/earendil-works/pi/issues/8920)): abort now also cancels compaction and branch summarization, and the session exposes `isIdle`/`waitForIdle()` so abort settles before responding.

- Fixed large tool results crossing the auto-compaction threshold being sent to the provider before compaction. Threshold compaction now runs between tool execution and the next assistant response in the same run, and interactive progress resumes when the run continues ([#6879](https://github.com/earendil-works/pi/issues/6879), upstream #8782). `prepareNextTurn` now runs only when a next turn actually happens, after `shouldStopAfterTurn`.
- Fixed extension messages sent with `triggerTurn: false` while the agent is running being inserted between a tool call and its result, which made providers that validate message order reject the replayed history. They are now appended once the turn's tool results are in ([#8537](https://github.com/earendil-works/pi/issues/8537)).
- Fixed compaction and branch summaries forcing `toolChoice: "none"`, which OpenAI-compatible gateways reject when no tools are sent ([#8649](https://github.com/earendil-works/pi/issues/8649), [#8638](https://github.com/earendil-works/pi/issues/8638)).
- Fixed `read`, `write`, `edit`, `grep`, `find`, `ls`, and `bash` tools ignoring `ctx.cwd` when registered by extensions with a different session cwd ([#8627](https://github.com/earendil-works/pi/issues/8627)).
- Fixed proxied plain-HTTP provider requests hanging after a tool call by tunneling them with CONNECT (`proxyTunnel`, upstream #8134).

### Added


- Background bash processes now notify the agent when they terminate (done/error — by exit or timeout; a user kill from the running-tasks viewer stays quiet and only rides along on the next submission, as does a sub-agent killed via the viewer or kill_subagent tool, since the killing party already knows): the same `<task-notification>` wake used for detached sub-agents fires a turn that reports the outcome, including exit code, duration, line/byte totals, the output tail and the full-output log path. Multiple terminations within one wake window batch into a single turn, and a persistently failing wake prompt backs off 2s instead of spinning.
- Bash tool cards gain intent tags (easy-agent toolClassify parity): `[Git] $ git status`, `[Test·npm test] $ npm test`, `[Build] $ tsc -p .`, `[Search·"pattern"] $ rg …`, `[List] $ ls src` — a wall of bash cards reads as recognizable actions while the full command stays visible for approval transparency.
- Session picker 1-9 quick keys (easy-agent SessionPicker parity): with an empty search field, pressing 1-9 jumps straight to that row and resumes it.
- `statusLine` setting (easy-agent useStatusLine parity): set `statusLine` in settings.json to a shell command and its first stdout line renders as an extra row above the footer. The command runs on a 300ms trailing debounce on session events with a 2s timeout, receiving a JSON context on stdin (`model`, `cwd`, `permissionMode`, `contextPercent`, `tokens`) — Claude-Code-style custom footers without writing an extension.
- The MCP client now negotiates the `roots` capability and reports the session's working directory to `roots/list` (root defaults to cwd; resource-loader passes the session cwd). Roots-aware servers like chrome-devtools-mcp scope their file-writing tools to the project instead of falling back to the OS temp directory, so `take_screenshot` with a `filePath` inside the session's project works; paths outside stay denied.
- `/context` visualizes the context window split (System prompt / Tool definitions / Conversation history / Free space) as proportional bars with token counts and a low-space hint (easy-agent/Claude Code parity).
- `/diff [n]` shows the git working-tree status, shortstat and a budgeted colored patch plus the file-history section: what rewinding the last n user turns would change (easy-agent /diff parity).
- Background-task notifications render as compact status pills instead of raw multi-line notes in the user bubble (easy-agent extractTaskNotification parity): a completed/failed/killed note collapses to one colored line (glyph + command/subagent summary + duration); the wake turn renders pills only, with the boilerplate instruction line suppressed from display. The model still receives the full note text.
- Historical thinking folds away (easy-agent hidePastThinking parity): only the latest round's thinking trace renders — earlier assistant messages' thinking is hidden from the live transcript so scrolling reads as an activity stream. The verbose transcript (Ctrl+Shift+T) temporarily unfolds everything, and the global hide-thinking setting still takes precedence.
- `ask_user_question` gains an implicit "Other" row (desktop AskUserQuestionCard parity): an extra choice after the model's options that opens a free-text input — type a message and press Enter to send it as the answer (single-select advances, multi-select adds it to the staged selection), Esc returns to the options. The tool description now tells the model the UI provides Other automatically.
- Nested slash-command suggestions (easy-agent commandPalette parity): typing `/office ` suggests the verbs the command consumes (hire/huddle/tell/say/stop/errands) with usage descriptions, and `/export ` suggests the output formats; both filter as you type.
- Tool cards show a "waiting for approval" phase while their permission prompt is open (easy-agent toolStatusStore parity): the session emits `tool_permission_update` events around the user prompt, and the pending card renders a warning badge until the call executes.
- Exit-plan approval dialog (easy-agent PlanApprovalDialog parity): when the model leaves plan mode, an interactive dialog previews the plan file and offers "Yes, proceed", "Yes, switch to ask mode" (exit + permission mode switches to ask so every edit still prompts), or "No, keep planning" with typed feedback that is returned to the model while plan mode stays on. Headless/RPC sessions without the handler exit directly, as before.
- The running-tasks viewer's agent timeline is fully scrollable (easy-agent TeammateViewer parity): ↑/↓ page back through the complete event history (3 events per tick) with a hidden-events count and a "(↓ returns to live)" affordance, instead of a fixed 12-event tail.
- Office `turn_end` activity events now carry the coworker turn's stop reason and a willRetry flag (composer stop-reason parity), so clients can chime on natural turn ends only — aborts (office Stop), in-session errors and retryable failures stay quiet.
- Office activity events for visualizations: while a coworker's turn runs, the engine pushes `office_activity` RPC events (turn lifecycle, tool start/end with tool name, completed assistant speech — never streaming deltas) so clients can render live office scenes; failed turns surface as a system line in the huddle log with the reason instead of reading as a silent pass.
- Your Office: a society of named coworkers with faces, huddles (group conversations), and errands (scheduled jobs with memory) living inside the engine — a team, not a toolbox. Coworkers are persisted under `~/.a-coder/cli/office/` (roster, huddle logs, errands) and each keeps its own canonical session per project, so its memory and history survive restarts; the soul (persona + collaboration protocol) is pinned into that session at first contact. A user send into a huddle triggers a bounded round-robin drive (max 3 rounds, max 10 messages): who speaks each round is a deterministic @mention parse, every coworker is fed only the room delta since its last turn, replying exactly "(pass)" is silence, and a round where everyone passed settles the room. User sends carry hold directives ("stop @atlas" holds a coworker until re-addressed); turns that outlive their window are harvested late instead of lost. Supervised coworkers route tool approvals and questions to the user as office prompts (`office_respond` answers them); auto coworkers run with the auto permission mode. Errands fire on a 30s ticker with every/daily/once schedules and, with continuity, run inside the coworker's own session so scheduled agents actually learn between runs. Surfaces: new `office_*` RPC commands + `office_update`/`office_huddle` events (the desktop Office panel — roster, huddle chat, coworker/huddle/errand editors, procedural faces — is built on them, third tab in the right sidebar) and a `/office` TUI command (`/office`, `hire`, `huddle`, `tell`, `say`, `stop`, `errands`). Coworker side runtimes are created via the new `AgentSessionRuntime.createSideRuntime`, outside the active/detached registries so they never count against background-session caps.
- Opt-in product analytics via PostHog: when `enableAnalytics` is on in settings.json (asked during the experimental first-time setup; the desktop Settings panel also exposes the toggle), the CLI captures anonymous `cli_session_start` / `cli_session_end` events (version, mode, OS/arch, model/provider, aggregate token/cost/tool-call counters; never prompt content, paths, or personal data) with the `trackingId` UUID as distinct ID, plus `cli_model_usage` — one event per (provider, serving model) pair actually used in the session, with per-model turns/tokens/cost, so mid-session model switches are counted accurately (`requested_model` records the picked model when the provider serves a different concrete one, e.g. OpenRouter auto-routing) — and a `cli_install` event alongside the existing install ping. Events fire in interactive, print, RPC (desktop engine), and ACP modes; RPC end-of-session is captured on engine shutdown. Gate overrides: `A_CODER_CLI_ANALYTICS=1/0`, offline mode always disables. Ingest key is baked into `core/analytics.ts` with `A_CODER_CLI_POSTHOG_KEY`/`A_CODER_CLI_POSTHOG_HOST` overrides for self-hosting/testing (an explicitly empty key disables the client; tests rely on this to stay hermetic).
- Skill `allowed-tools` and `paths` frontmatter (easy-agent stage 17 follow-ups): `allowed-tools: Bash(git commit *), Read` (CSV string or list) grants those entries as arg-scoped session allow rules when the skill is invoked — by the model via the skill tool or by the user via `/skill:name`; entries match the permission-policy rule syntax, so pre-scoped pre-approvals cover exactly the skill's needs without loosening the rest of the mode. `paths:` (gitignore-style patterns, glob values starting with `*` must be YAML-quoted) makes a skill conditional: it stays out of the model's skill listing until a read/write/edit/find call this session touches a matching path (relative to cwd; matches stick for the rest of the session), after which it joins the listing on the next prompt. Conditional skills stay invocable by name throughout.
- Grep tool fallback to grep(1) when ripgrep cannot be provisioned (offline mode, Termux, failed download): the search runs via `grep -RInE` (with `-F`/`-i`/`--include`/`-C` mapping) and returns the same `path:line: text` output shape, with a notice that `.gitignore` rules are not applied. Also exposed as `runGrepFallback`/`buildGrepFallbackArguments` for tests and remote backends.
- Teammate mail is no longer spawn-only (easy-agent stage 21): a running named teammate drains its inbox after each turn chain and, when mail arrived mid-run, wakes for another turn to act on it (turn budget still respected; mail that arrives after the budget is spent stays unread for inspection). Mailbox writes/drains and team-file member updates are serialized through a per-file keyed in-process mutex, so a `send_message` landing while a teammate drains cannot interleave read-modify-write and drop messages (easy-agent's proper-lockfile multi-writer tolerance, reduced to the in-process case).
- Full-turn auto-retry honors provider `Retry-After`: error assistant messages can carry a `retryAfterMs` hint (extracted from Retry-After/-Ms headers or SDK fields, see the pi-ai changelog); the retry waits that long instead of the backoff schedule, capped by the new `retry.maxDelayMs` setting (default 60000ms, same cap as the backoff tiers).
- `task_create` batch creation: the tool now takes a `tasks` array (each with `subject`, `description`, optional `activeForm`/`metadata`) and creates the complete task list in one call instead of one round-trip per task; ids are assigned sequentially and the result text lists every created id.

### Changed


- Upgraded Composio SDK to `@composio/core` 0.18.0 + `@composio/experimental` 0.2.3 (matching pair), silencing the SDK's runtime "Upgrade available" banner (0.17.0 reported 0.18 behind; the experimental provider base changed shape in 0.18, so both move together).
- `/memory` picker (easy-agent MemoryPicker parity): lists global MEMORY.md, project (workspace) MEMORY.md and the current session's memory file with "(new)" markers for files that don't exist yet; Enter opens the selected file in your external editor (new files get a minimal `# Memory` template), and the agent reads the file fresh on its next turn.
- Reduced-motion setting (`terminal.reducedMotion`, env `A_CODER_CLI_REDUCED_MOTION=1`, toggle in `/settings`): spinner frames render a static frame, the message shimmer sweep and in-flight tool blink dots go solid — for terminals and users who find animation noisy (easy-agent motionPrefs parity).
- Background-process output notifications are throttled to ~10Hz (leading + trailing edge) in the store itself (easy-agent bashProgressStore pattern): a chatty background command no longer drives per-chunk renders and per-chunk `background_processes_update` RPC events to the desktop; completion events still notify immediately.
- Auto-retry hardening (easy-agent stage-27 parity): a turn whose failed attempt already streamed visible output (non-empty text or thinking, or any tool call) is no longer silently replayed by the auto-retry — the error surfaces instead, avoiding duplicated visible output; and consecutive overloaded/529 failures stop auto-retrying after 3 attempts (reset by any successful turn or a non-overload retry).
- Plan-mode enrichment: entering plan mode now surfaces a persisted session plan file (`<agentDir>/plans/<sessionId>.md`) that the model can write while planning (the only write auto-approved in plan mode); obvious read-only bash commands (pwd/ls/cat/head/tail/tree/wc/stat/du/df/which/rg/grep/find/git status|diff|log|show, guarded against redirection, `&&`/`||` chaining, and destructive flags like `-delete`/`-exec`) run without an approval prompt while planning; and `plan_mode` exit accepts `plan` (content persisted to the plan file) and `allowedPrompts` (easy-agent-style pre-approved commands, e.g. `npm test`), which become arg-scoped session allow rules taking precedence over the permission mode without triggering the auto-mode classifier.
- `/rewind` now survives a session resume: file-history snapshots are mirrored into the session transcript as `file_history_snapshot` entries (invisible in LLM context; hidden in the default tree view, labeled checkpoints in "all" view), restored on load and re-hydrated when navigating session-tree branches, so rewind targets the active branch's checkpoint chain. Backup copies were already persisted on disk under the session id.
- Thinking controls: new `/think [level]` slash command (with argument completion) next to the existing keybinding cycling, and easy-agent/Claude-style thinking-keyword escalation applied at the session layer — "ultrathink" raises to the model's highest supported level, "megathink"/"think harder" to high, "think hard" to medium (raise-only, never lowers, reasoning models only); works in interactive, print, and SDK prompts.
- Persistent-memory auto-injection (opt-out via `settings.memory.enabled`): global and workspace `MEMORY.md` contents are folded into the system prompt as a `<persistent_memory>` section on prompt (re)build, capped per scope (default 2,000 chars, `settings.memory.maxCharsPerScope`). The section notes the snapshot can lag mid-session writes and to re-read via the memory tool; unreadable/missing files are skipped silently.
- Sub-agent `permissionMode` frontmatter is now enforced at spawn (`plan` enforces read-only, `auto` applies policy rules and the classifier under the normal auto path, `default` inherits the session mode as before). The before-tool-call pipeline is shared between parent and sub-agents so the override covers hooks, permission resolution, file-history tracking, and extension handlers.
- `/output-style <name>` now offers fuzzy argument completion over registered style names (the active style is filtered out).
- Background sessions (runtime registry, Phase 1 of the session architecture roadmap in `desktop-app/SESSION-ARCHITECTURE.md`): switching away from a session whose turn is still in flight no longer aborts it. `AgentSessionRuntime` now keeps a bounded registry of detached runtimes — a mid-turn runtime moved off the active slot keeps streaming to its own session file in the background and is reaped once it settles (turn ended, nothing queued); switching back re-attaches the same live runtime instead of creating a second one over the same file. When a background turn hits a tool-approval prompt or extension dialog, the runtime is flagged `needsInput` (via `markSessionNeedsInput` from the RPC host's dialog bindings) and cleared when answered, so clients can distinguish "running" from "blocked on input". New RPC: `get_sessions_status` (per-session `running`/`pendingMessageCount`/`active`/`needsInput`), `abort_session` (abort a background turn by session path), and a pushed `sessions_update` event whenever the registry changes, so clients can badge session tabs with background running/finished states. Detached runs keep their own extension bindings; `session_shutdown` fires when they are reaped. `/clear` still aborts (it rewrites the session file in place, so a detached writer would race it). Phase 3 (multi-project): the engine hosts sessions from any project — each runtime's cwd-bound services follow the session's recorded cwd — so the desktop no longer restarts the engine when switching projects. `newSession`/`new_session` accept a `cwd` (the session lands in that project's session dir); switching to a project resumes its most recent session or starts a new one. Extension-initiated replacements (`ctx.newSession()`/`ctx.switchSession()`/`ctx.fork()`) pass `discardPrevious` to preserve the stale-ctx contract (#2860): the previous runtime is disposed and the captured ctx invalidated, while user-driven switches keep it live in the background registry. Phase 2 additions: detached runtimes stay alive after their turn settles (idle keep-alive, 30-minute default reap, `setDetachedIdleTimeoutMs` override) so switching back is a pure re-attach; `session-scoped` commands — `prompt`/`steer`/`follow_up`/`abort` accept an optional `sessionPath` targeting a background session (engine resolves it via `getSessionForPath`); `switch_session` responses carry `reattached` + a `snapshot` (`running`/`needsInput`/`pendingMessageCount`) so clients can adopt in-flight turns immediately; and blocking `extension_ui_request` events (confirm/select/input/editor/question + permission prompts) are tagged with the `sessionFile` of the session that opened them, so clients can route approvals to the right session.
- `background_processes_update` RPC event: the headless/RPC mode now streams background bash-process snapshots to clients (desktop) so they can show running bash commands live, alongside the existing `subagents_update` event.
- Running-tasks viewer (Claude Code-style): press Down from an empty editor (also Shift+Down / Ctrl+Shift+B, and `/subagents`) to open a unified picker over running background bash processes and in-process sub-agents. Enter drills into a live view (bash output tail or sub-agent transcript), Esc/Left goes back, `k` kills. Sub-agent records now carry their `goal` (spawn prompt) and `model`, shown in the rows and detail view. Replaces the two separate sub-agent / background-process viewers. (a-coder-cli sub-agents are flat — they cannot spawn children — so the list is flat, not a tree.)
- Output styles: switchable system-prompt overlays (`default`/`Explanatory`/`Learning` plus custom `.md` files under `<agentDir>/output-styles/` and `<cwd>/.a-coder-cli/output-styles/`) that reshape how the agent answers without changing its tools. Switch at runtime with `/output-style [name]` (opens a selector with no arg); the choice is persisted to `settings.outputStyle` and applied on the next prompt.
- Plan-mode "auto-accept rest of plan": when the agent requests permission for a mutating tool while plan mode is on, the prompt now offers a third option — "Yes, auto-accept rest of plan" — which approves the call and auto-approves subsequent plan-mode mutations until plan mode is disabled, so multi-step plans don't require approving every edit one-by-one. The flag resets whenever plan mode turns off (via the model's `plan_mode` tool or the user toggle).
- `/permissions` command (TUI): interactive manager for the "auto" permission-mode policy rules (allow / soft-deny / hard-deny) backed by the existing `PermissionPolicyConfig` engine. Lists every configured rule grouped by category; select a rule to remove it (with confirm) or use the "Add …" rows to add a new rule (e.g. `bash`, `edit`, `mcp__server:*`, `$defaults`), so policies can be edited without hand-editing settings.json.
- Persistent task graph: `task_create`, `task_get`, `task_list`, and `task_update` tools backed by an on-disk store under `~/.a-coder-cli/tasks`, with high-water-mark ids, bidirectional `blocks`/`blockedBy` dependencies, an `owner` field for Agent Teams, and a `/tasks` command (TUI `TaskListComponent` + desktop `TaskPanel`).
- `ask_user_question` tool for structured multiple-choice questions (1-4 questions, headers, options, multiSelect) with a TUI `QuestionPromptComponent` and a desktop inline question card, wired over RPC via the `question` extension UI method.
- JSONL output files for background sub-agents: each background run writes a tail-able event log at `<sessionDir>/tasks/<agentId>.output` (started/text/tool_use/tool_result/turn_usage/completed/failed), with the path surfaced in the spawn result and completion notification.
- Running-agents status bar: a persistent TUI footer line (`BackgroundAgentsBar`) showing live sub-agent tool/token/elapsed summaries while agents run, driven by a new `subagents_update` session event; the desktop status bar shows a matching spinning "N agents" chip.
- Teammate live transcript navigation: a TUI `SubAgentViewer` (Shift+↓ / `/subagents` picker, Enter to view a live transcript tail, `k` to kill) and a desktop `TeammateViewer` with clickable member rows that expand an inline live transcript panel.
- File history & rewind: turn-bound pre-edit backups under `~/.a-coder-cli/file-history`, a `/rewind [n]` command (TUI) and a `rewind` RPC command (desktop `/rewind` via the command router) that restore tracked files to a previous user turn, leaving the conversation intact.
- `/clear` command (TUI) and `clear_conversation` RPC command (desktop `/clear`): reset the current session in place — keep the same session id and file (and its parent link in the session tree) but drop every message entry, so the conversation is cleared without forking a new session. Backed by a new `SessionManager.rebindAndOverwriteFile` and a `clearConversation` runtime-host method, with a new `clear` session-start reason.
- Auto self-update on startup: when the interactive TUI starts and a newer GitHub release is available, it runs the one-shot installer in place (`install-a-coder.sh` on macOS/Linux, `Install-A-Coder.ps1` on Windows) with `--no-desktop` (the desktop app updates itself via Tauri) and re-execs the CLI so the user lands on the new version without a manual restart. Guarded by a per-tag 24h cooldown (`~/.a-coder-cli/agent/auto-update.json`) so a failed/looping update doesn't yank the TUI on every startup, and skipped while the agent is mid-response. Controlled by `settings.autoUpdateOnStartup` ("auto" default, "off" to disable). `a-coder update` now also runs the installer for the curl-installed (`~/.a-coder`) layout instead of just printing the command.
- `/mcp` command (TUI): show per-server MCP connection status (✓ ok / … connecting / ⚠ error with the message / ⊘ disabled) on demand.
- Composio apps gallery: a direct (non-agent) surface to browse, connect, and disconnect Composio toolkits. Adds a `/apps` command + interactive TUI selector, matching `composio_list_apps` / `composio_connect_app` / `composio_disconnect_app` RPC commands, and a desktop Apps panel (open via the command palette or `/apps` in the composer). The connect flow resolves a toolkit's auth config (reusing an existing one or creating a Composio-managed one) and calls the non-deprecated `connectedAccounts.link()` (the legacy `initiate()` retired for Composio-managed OAuth on 2026-07-03), returning a sign-in URL; the CLI awaits `waitForConnection()` to confirm, the desktop opens the link and polls by re-listing. Requires Composio to be configured (`composio.apiKey` in settings or `COMPOSIO_API_KEY`); shows a configure hint otherwise. Backed by a shared `core/composio-apps.ts` service + a `createComposioClient` factory factored out of the existing session integration so both route connections under the same stable user id.
- Per-server `suppressStderrPatterns` MCP setting (stdio servers only): regex sources tested per stderr line, whose matching lines are dropped before the server's stderr reaches the terminal. Only active when non-empty (otherwise stderr is inherited unchanged), so it opts in to silencing known-benign server noise — e.g. chrome-devtools-mcp's `No handler registered for issue code PerformanceIssue` — without hiding real errors.
- Per-server `timeoutMs` MCP setting: overrides the MCP SDK's default 60s request timeout for slow servers (browser automation, long-running queries).
- `edit` tool `edits[].replaceAll` option: replace every occurrence of `oldText` instead of failing on multi-match; non-overlapping occurrences are replaced left to right (fuzzy-matching space included).
- MCP connect timeout: the handshake is bounded to 30s (env `A_CODER_CLI_MCP_CONNECT_TIMEOUT` / `MCP_CONNECT_TIMEOUT`, in ms) so a hung server process cannot block discovery or the first tool call indefinitely.
- Settings-driven shell hooks (Claude-Code-compatible): `hooks` entries in the same settings.json files the IDE reads (`~/.a-coder|~/.claude` + project, project wins) now execute in the CLI. Wired events: `PreToolUse` (deny/approve/ask the call, JSON stdin + JSON stdout + exit-2 semantics), `PostToolUse` (flag the result as an error and/or append context), `UserPromptSubmit` (append context to the prompt; a blocking hook drops the prompt and records why in the transcript), plus fire-only `SessionStart`, `Stop`, and `PreCompact`. Matcher syntax: omitted/`*` = all, exact string, or regex when metacharacters are present; only `command`-type hooks run in the CLI (prompt/agent hooks remain IDE-only); `A_CODER_CLI_DISABLE_HOOKS=1` disables everything.
- `skill` tool: skills are now invoked by name with optional args (`$ARGUMENTS`, `${SKILL_DIR}`/legacy `${CLAUDE_SKILL_DIR}`, and `${SESSION_ID}` substitution) instead of requiring the model to locate and read SKILL.md files. `disable-model-invocation` skills refuse model invocation (user-only via `/skill:name`). The system-prompt skill listing now points at the tool.
- MCP resource tools: `mcp_list_resources` (cross-server listing, optional server filter) and `mcp_read_resource` (server + URI) expose MCP resources to the model; servers without the resources capability are skipped with a note.
- Stream-json output: `--mode stream-json` (print mode) emits a Claude-Code-flavored NDJSON envelope — a `system/init` line (session, cwd, model, tools), `assistant`/`user` message lines, passthrough `event` lines for everything else, and a final `result` line with `num_turns`, `duration_ms`, aggregated `usage`, and `total_cost_usd`.
- Arg-scoped permission rules: policy rules may scope to tool arguments — `"Bash(git push*)"`, `"write(*.env)"` — matched against the tool's primary argument (bash command, file-tool path; other tools serialize their args). In auto mode, allow now takes precedence over soft-deny so scoped allows can carve exceptions out of broad prompt rules (hard-deny still wins).
- Auto-mode LLM classifier (opt-in, `settings.autoMode.enabled`): when static rules neither allow nor deny a call in auto mode, one structured LLM call with the session's model decides whether the call looks destructive/exfiltrating/security-changing; blocks degrade to a user prompt (non-interactive keeps the static default), and repeated failures or blocks circuit-break the classifier off for the session. Read-only tools are never classified.
- Running-tasks viewer UX: the unified picker/live view over background agents and bash processes now shows per-turn token usage lines (`— turn 2 · 1,842 tok (in 1,310, out 532)`) and tool-result detail lines (`⎿ ok (1.2k chars): <first line>`) in sub-agent timelines, `… N earlier events/lines hidden` indicators above long tails, and a 1s elapsed ticker so durations advance while the viewer is open. `h` toggles hiding finished runs (easy-agent-style running-only list; the choice persists for the session, empty-state hints at the toggle).
- The `todo` tool is deprecated: removed from the default active tool set (agent sessions and SDK defaults both), with its description now pointing to `task_create`. The persistent task tools (`task_create`/`task_get`/`task_list`/`task_update`) are the default task-list mechanism; `todo` stays registered and can still be enabled explicitly via `tools`/`activeToolNames`.

### Changed

- Subagent results are no longer hard-truncated at 4,000 characters. The result returned to the parent agent, the completion event, the completion notification, and the streamed text in the `.output` log now cap at 128,000 characters (with a `... [truncated N more chars]` marker when exceeded) instead of silently slicing at 4,000/2,000. Large subagent work (long analyses, file contents) is no longer cut mid-sentence. (Centralized in `SUBAGENT_RESULT_MAX_CHARS` / `truncateSubagentResult`.)
- The inline background-processes tracker moved from above the editor to below the footer, under the permission-mode line.
- MCP server load failures are no longer dumped into the chat via `console.warn` (which interleaved the full, often-verbose error — e.g. a Cloudflare 502 body — with the TUI). They are now recorded in an MCP status store and surfaced as a subtle footer status chip ("⚠ N MCP server(s) down", cleared when all servers are healthy); the full per-server detail is available via the new `/mcp` command.
- Elapsed-time displays (bash command timing, background processes/sub-agents, the working-spinner turn timer) now escalate through whole units instead of a flat seconds count: sub-second as `ms`, then seconds, `1m`, `1h`, `1d` at each boundary (so a 2-minute command shows `2m`, not `120.0s`). Unified in a single `utils/duration.ts` helper, replacing several duplicated per-component formatters.
- MCP tool calls now propagate the agent's abort signal, so cancelling a tool call in the UI cancels the in-flight MCP request instead of letting it run to the timeout. MCP tool results are rendered as model-facing text (text blocks joined, non-text blocks as placeholders, `structuredContent` fallback) instead of a raw JSON envelope. Streamable HTTP connections terminate the server-side session on close instead of just dropping the transport.
- Desktop `ask_user_question` now renders hermes-style as an interactive card inline in the transcript (at the tool-call row) instead of a modal over the chat: header chips, letter-badged option rows (A-D) with descriptions, per-question "Other" free-text row, multi-select staging, a progress count, and Skip/Answer actions with keyboard support (letter keys pick, Enter confirms). Once answered, the card settles into a read-only Q&A summary (question + answer, or "No answer" on decline) so the transcript keeps a record of what was asked. The pending request moved to the session store (`questionRequest`), keeping background-session parking/promotion behavior; the `QuestionPrompt` modal was removed.
- MCP tools are now exposed to the model as first-class agent tools: after a server connects (eagerly in the background, or on first stub use), each discovered tool is registered as `mcp__<server>__<tool>` with its real input schema and description, so the model sees exact tool names and argument shapes up front instead of discovering them through the stub's error text (which previously caused wrong-argument and invented-tool-name failures). The per-server `mcp_<server>` stub is no longer registered for servers within the 50-tool budget; it now only registers — after discovery — for aggregator servers exposing more than 50 tools, which keep stub-only to avoid flooding the tool list. Small models kept sending empty `arguments` through the stub's nested `{tool, arguments}` call shape even when correctly-shaped first-class tools existed. For those oversized servers the stub was hardened: `arguments` is optional so an empty call reaches execute, and a call resolving a tool with required properties but no arguments fails fast with the tool's input schema echoed into the error (instead of looping on the server-side validation error). `notifications/tools/list_changed` now triggers a background re-discovery so first-class tools refresh without any tool-call round-trip. Permission policy rules match with prefix patterns like `mcp__<server>__*`.

### Fixed


- Made the resource-loader test suite hermetic: the loader's cross-product skill discovery reads the real home directory (`~/.agents/skills`, `~/.a-coder/skills`, `~/.claude/skills`), so on machines with duplicate skills installed across those roots (e.g. hyperframes in both `~/.agents` and `~/.claude`) the "extendResources file URLs" test failed on strict `diagnostics == []` assertions. The suite now stubs `HOME` to the per-test temp directory (`vi.stubEnv` + `vi.unstubAllEnvs`), restoring per test.
- Background-process completion notifications no longer fire once per coexisting session: the store is process-wide, so parked runtimes, office coworker sessions and SDK sessions each saw every terminal transition and each enqueued the same `<task-notification>` note and fired its own wake turn — duplicated pills, aborted duplicate turns, and phantom API calls from disposed sessions (their store subscription was never removed). Records now carry the starting session's id; only the owning session notifies, disposed sessions unsubscribe and drop their wake loop, repeat terminal events are idempotent, and ownerless records wake nobody.
- The inline agents panel and running-tasks viewer now show sub-agent tool-use and turn counts while a run is in progress: the counters were only committed to the record at completion, so every running row read `0 tool uses` even while tools executed (last-tool/token updates already wrote through live).
- Office huddle drives now match the hermes Bot Mode semantics they were modeled on: `@all stop`/`@all resume` hold/release every coworker (previously a no-op); every user send bumps the room epoch and queues a fresh drive so a send during a long turn is never silently dropped (stale in-flight turns yield to the redirect instead of committing over it); an @mention handoff left unanswered after a quiet round gets up to two bounded continuation rounds; replies that finish after the drive ends are background-harvested (5s poll, 5-minute bound) so long work is late, never lost; Stop holds the whole room until coworkers are re-addressed ("@all resume" or a direct mention); back-to-back byte-identical duplicate replies are dropped; and a coworker's own reply counts as seen so it is not re-fed its own message next round.
- Fixed the input box not submitting after `/new` (and other session replacements): a child process could reset the TTY line discipline after the one-shot raw-mode re-assertion, so Enter arrived as a newline instead of submitting. Raw mode is now re-asserted on each stdin event for a short window after a session replacement.
- Fixed MCP tool failures being returned to the model as normal output: per the MCP spec, tool errors resolve as ordinary results with `isError: true` (they do not throw), and the stub tool stringified the whole envelope. Error results are now surfaced as tool errors with the server's message text, so the model sees a failure instead of JSON that looks like success.
- Fixed stale MCP connection state after a server crash or transport drop: the client now listens for transport close, marks the server down in `/mcp` and the footer chip (previously the status stayed "ok" and calls failed with raw SDK errors), drops its cached tool list, and the next tool call reconnects automatically instead of failing against the dead connection until `/reload`.
- Fixed a connect race where the eager background connect and a first tool call could each start a handshake on the same MCP client: concurrent `connect()` calls now share one in-flight handshake, and a failed handshake closes its transport so a spawned stdio process is not leaked.
- Fixed MCP tool discovery silently truncating servers that expose more tools than one page: `listTools()` now follows pagination cursors (capped at 64 pages), so large tool aggregators are listed in full.
- Fixed stale MCP tool lists mid-session: the cache is invalidated when a server sends `notifications/tools/list_changed`, and a not-found tool triggers one re-discovery before reporting failure, so server-side tool changes are picked up without `/reload`.
- Fixed the MCP client advertising a hardcoded version string ("0.80.3"); it now reports the actual package version.
- MCP stdio servers now inherit the parent environment (per-server `env` values win) instead of receiving only the SDK's narrow env allowlist — setting a per-server `env` no longer drops `PATH` and breaks `npx`-based servers. SSE transports now send custom headers on the long-lived GET event stream too, not just POSTs (authenticated servers failed on reconnect). stdio stderr is now piped with a 64 KB tail appended to connect-failure errors so a crashed server's last output isn't lost, and the full-turn auto-retry backoff now applies ±25% jitter and caps at 60s.
- Fixed `Cannot continue from message role: assistant` thrown when a post-run retry followed an overflow compaction: compaction rebuilds context from the session and re-adds the trailing partial/error assistant message, which is now dropped again before `agent.continue()` so the retry proceeds.
- Windows installer (`Install-A-Coder.ps1`) no longer aborts a self-update when a file is in use. Loaded native addons (`.node`) are renamed out of the way before copying (Windows allows renaming a loaded `.node`), and the archive is copied file-by-file so a single locked file can't brick the whole update. A file that still can't be replaced is staged as a `.new.<stamp>` sidecar and the version marker is not bumped, so re-running the installer after closing A-Coder Desktop / all a-coder-cli terminals finishes the swap instead of leaving a half-installed tree and skipping the desktop install.

### Removed

- Removed the fork-only "planning nudge" auto-continue: after a normal `stop` with no tool calls, the session no longer injects "Please proceed with the planned changes using the available tools." as a user message. The heuristic (any reply containing "I'll"/"let me" plus any action keyword in the prompt) false-positived on ordinary replies; upstream pi has no such behavior. The output-token-limit auto-continue is unaffected.

## [0.80.26] - 2026-08-22

## [0.80.25] - 2026-08-22

### Added

- Named sub-agents: agent definitions as Markdown files (`.a-coder-cli/agents/*.md`, YAML frontmatter for tools/model/maxTurns) loaded from project and user scopes, surfaced to the model via the `subagent_type` parameter.
- In-process sub-agent execution: `runSubAgent` runs a nested agent with shared permissions and its own tool set, instead of spawning a separate CLI process.
- In-process background sub-agents: `runSubAgentBackground`, `getSubAgent`, `listSubAgents`, `waitSubAgent`, and `killSubAgent` on `AgentSession`, plus `spawn_subagent` `detached` support.
- Live sub-agent progress cards in the TUI (running/done/failed/killed, tool-use counts, last tool) plus a formatted `N tokens` line and a completion notification injected into the parent's next turn.
- Worktree isolation for sub-agents (`isolation: "worktree"`): a fresh git worktree is created for the sub-agent's file edits and removed on completion unless it has changes.
- Agent Teams: `team_create`, `team_delete`, and `send_message` tools for spawning named teammates and messaging them via per-teammate inboxes under `~/.a-coder-cli/teams`.

## [0.80.24] - 2026-08-21

### Added

- Added keyless local provider wiring to the model registry and `/login`: LM Studio, llama.cpp, and Ollama can be pointed at a custom base URL via `/login` or `settings.json` `localProviders.*`, with model lists refreshed from the local server.
- Added a built-in `todo` tool for multi-step task tracking. The model rewrites the full task list on each call and the result snapshots it in `details.todos` (branch-safe, stateless), so the desktop UI and TUI can render a live checklist. Active by default alongside read/bash/edit/write.
- Added a `/todos` built-in command (TUI) that opens a persistent task-list panel mirroring the latest `todo` tool result on the current branch.
- Added a `list_sessions` RPC command that returns all stored sessions in the profile, enabling the desktop's session quick-switcher.
- Added extension entry renderers for persisted display-only session entries that are rendered in interactive mode without being sent to the model context.
- Added dynamic context-window discovery for Ollama models. The active model's real context window is fetched from the Ollama `/api/show` endpoint (`model_info` `*.context_length`, with an explicit `num_ctx` parameter override) and used for auto-compaction thresholds and the context-usage bar, instead of the 128k catalog default. OpenAI and Anthropic already ship correct static values.

### Changed

- Renamed the npm package scope from `@earendil-works` to `@theatechcorporation`.
- Swapped default keybindings: `shift+tab` now opens the permission mode selector, and `shift+ctrl+m` cycles the thinking level.

### Fixed

- Suppressed child-process console windows on Windows by setting `windowsHide` on the find/grep/exec/subagent/git spawns.
- Fixed startup model selection to skip unauthenticated saved defaults so configured local custom models can be selected instead ([#6231](https://github.com/earendil-works/pi/issues/6231)).
- Fixed Escape aborts to clear runs stuck in extension context hooks that ignore abort signals ([#6234](https://github.com/earendil-works/pi/issues/6234)).
- Fixed the question extension example to run question tool calls sequentially so multiple questions in one assistant turn remain answerable ([#6189](https://github.com/earendil-works/pi/issues/6189)).
- Fixed `/login` to report auth storage persistence failures instead of claiming credentials were saved when `auth.json` is locked ([#6223](https://github.com/earendil-works/pi/issues/6223)).
- Fixed split-turn compaction to serialize summary requests so single-concurrency local providers do not fail with 429 errors ([#5536](https://github.com/earendil-works/pi/issues/5536)).
- Fixed custom session entries appended during assistant streaming to render before the live assistant message, matching persisted session order.
- Fixed oversized bash tool timeouts to fail with a clear validation error instead of being clamped to an immediate timeout ([#6181](https://github.com/earendil-works/pi/issues/6181)).
- Fixed `edit` falsely rejecting unique exact matches as duplicates when the text differed only by trailing whitespace or other fuzzy-normalized characters; occurrence counting now stays in the same exact/fuzzy domain as the match.
- Fixed `ls` silently omitting broken symlinks; dangling symlinks now appear in listings without a directory suffix, and the per-entry stat loop now honors the abort signal instead of continuing after cancellation.
- Fixed `truncateLine` (grep) to avoid splitting UTF-16 surrogate pairs when truncating long match lines.
- Fixed the file mutation queue to use a stable key for not-yet-existing files inside symlinked directories so concurrent create/edit of the same path serialize correctly.
- Fixed `write` to report UTF-8 byte size rather than UTF-16 code-unit count in its success message.
- Fixed `read` to observe the abort signal after image MIME detection and file read so an aborted image read stops before resizing.
- Fixed `grep`, `find`, `ls`, and `read` to accept the `file_path` alias for `path` (matching `edit`/`write`) so models emitting `file_path` search the intended directory instead of silently falling back to cwd (grep/find/ls) or failing validation (read).
- Tightened tool parameter schemas with `additionalProperties: false` and minimum/length constraints so malformed tool-call arguments fail validation loudly rather than being silently ignored.
- Fixed the extension `context` hook to not crash the turn when a message carries non-cloneable data; `structuredClone` is now guarded and skipped when no extension handles `context`.
- Fixed a throwing `tool_result` extension handler from converting a successful tool result into an error; `afterToolCall` now catches handler failures and preserves the original result.

## [0.80.3] - 2026-06-30

### New Features

- **Anthropic Claude Sonnet 5 support** - Claude Sonnet 5 is available through inherited Anthropic-compatible and Bedrock provider catalogs with adaptive thinking enabled. See [Providers](docs/providers.md) and [Model Options](docs/usage.md#model-options).
- **Configurable output spacing** - `outputPad` controls horizontal padding for user messages, assistant messages, and thinking blocks. See [Settings](docs/settings.md#ui--display).
- **External editor configuration** - `externalEditor` lets Ctrl+G use a configured editor before `$VISUAL`/`$EDITOR` fallbacks. See [Settings](docs/settings.md#ui--display) and [Keybindings](docs/keybindings.md).
- **Richer RPC session tree access** - RPC clients can inspect session entries and tree snapshots with `get_entries` and `get_tree`. See [get_entries](docs/rpc.md#get_entries) and [get_tree](docs/rpc.md#get_tree).
- **Extension session metadata updates** - Extensions can observe session name changes through `session_info_changed`. See [session_info_changed](docs/extensions.md#session_info_changed).
- **Modern Azure Foundry endpoint support** - Azure OpenAI Responses provider setup supports current Microsoft Foundry endpoint URLs. See [Azure OpenAI](docs/providers.md#azure-openai).

### Added

- Added inherited Anthropic Claude Sonnet 5 model support.
- Added `get_entries` and `get_tree` RPC commands for reading session entries and tree snapshots over RPC ([#6078](https://github.com/earendil-works/pi/pull/6078) by [@geraschenko](https://github.com/geraschenko)).
- Added a package `./rpc-entry` export for launching Pi directly in RPC mode.
- Added session-name change events for extensions ([#6175](https://github.com/earendil-works/pi/pull/6175) by [@xl0](https://github.com/xl0)).
- Added inherited Azure OpenAI Responses support for modern Microsoft Foundry endpoint URLs ([#6004](https://github.com/earendil-works/pi/pull/6004) by [@gukoff](https://github.com/gukoff)).
- Added inherited `Usage.reasoning` token counts for providers that report reasoning/thinking token usage ([#6057](https://github.com/earendil-works/pi/issues/6057)).
- Added an `externalEditor` settings.json override for Ctrl+G external editor commands, with default fallbacks to Notepad on Windows and `nano` elsewhere ([#6122](https://github.com/earendil-works/pi/issues/6122)).
- Added an `outputPad` setting for user message, assistant message, and thinking horizontal padding ([#6168](https://github.com/earendil-works/pi/issues/6168)).

### Changed

- Changed the default OpenAI model to `gpt-5.5`.
- Changed inherited OpenAI Codex Responses SSE response-header waits to use the configured HTTP timeout instead of the previous fixed 20 second timeout, reducing false timeouts on slow connections ([#4945](https://github.com/earendil-works/pi/issues/4945)).

### Fixed

- Fixed inherited Claude Sonnet 5 metadata to use adaptive thinking payloads for Anthropic-compatible and Bedrock requests.
- Fixed inherited generated Xiaomi MiMo model pricing to match current pay-as-you-go pricing from models.dev ([#6138](https://github.com/earendil-works/pi/issues/6138)).
- Fixed inherited provider HTTP errors to include response bodies instead of opaque SDK messages ([#5832](https://github.com/earendil-works/pi/pull/5832) by [@stephanmck](https://github.com/stephanmck)).
- Fixed inherited `streamSimple()` max-token caps so providers that count input and output against one context window do not reject long requests ([#5595](https://github.com/earendil-works/pi/issues/5595)).
- Fixed inherited OpenAI Responses streams to preserve reasoning replay state when output items finish out of order ([#6009](https://github.com/earendil-works/pi/issues/6009)).
- Fixed inherited Z.AI preserved thinking requests to send `thinking.clear_thinking: false` when thinking is enabled, allowing replayed `reasoning_content` to participate in provider caching ([#6083](https://github.com/earendil-works/pi/issues/6083)).
- Fixed pre-prompt compaction to stop after compaction instead of continuing immediately ([#6074](https://github.com/earendil-works/pi/pull/6074) by [@yzhg1983](https://github.com/yzhg1983)).
- Fixed resource notifications to stay before messages when resuming sessions ([#6048](https://github.com/earendil-works/pi/pull/6048) by [@haoqixu](https://github.com/haoqixu)).
- Fixed startup benchmark timing output to print after TUI shutdown, preserve extension timings, and drain terminal-query replies before stopping benchmark mode ([#6030](https://github.com/earendil-works/pi/pull/6030) by [@xl0](https://github.com/xl0), [#6063](https://github.com/earendil-works/pi/pull/6063) by [@xl0](https://github.com/xl0)).
- Fixed extension tool changes to apply before the next provider request in the same agent run without dropping `before_agent_start` system-prompt overrides ([#6162](https://github.com/earendil-works/pi/issues/6162)).
- Fixed a crash when undici emits an internal client error while terminating a mid-stream HTTP response ([#6133](https://github.com/earendil-works/pi/issues/6133)).
- Fixed the compaction event regression test to cover status indicator cleanup and keep CI passing.
- Fixed interactive status indicators so ending work, retry, compaction, or branch-summary indicators no longer shrink the TUI when clear-on-shrink is enabled ([#6026](https://github.com/earendil-works/pi/pull/6026)).
- Fixed `--session` and `SessionManager.open()` to reject non-empty invalid session files without overwriting them ([#6002](https://github.com/earendil-works/pi/issues/6002)).
- Fixed user-message transcript rendering to keep visible backslashes in Markdown escape sequences such as `\"` ([#6105](https://github.com/earendil-works/pi/issues/6105)).
- Fixed assistant messages stopped by output length to show a visible incomplete-response error ([#4290](https://github.com/earendil-works/pi/issues/4290)).
- Fixed `--no-session --session-id` so ephemeral CLI runs can use deterministic session IDs for provider cache affinity ([#6070](https://github.com/earendil-works/pi/issues/6070)).
- Fixed disk BMP image files to be detected, converted to PNG, and attached through `read` and CLI `@file` inputs ([#6047](https://github.com/earendil-works/pi/issues/6047)).
- Fixed auto-retry for provider stream errors that explicitly tell callers to retry the request ([#6019](https://github.com/earendil-works/pi/issues/6019)).

## [0.80.2] - 2026-06-23

### Changed

- Changed inherited pi-ai `ApiKeyCredential` to use the `auth.json`-compatible discriminator `type: "api_key"` and provider-scoped `env` values instead of `type: "api-key"` and metadata.
- Renamed the inherited agent-core public harness shell execution options type from `ExecutionEnvExecOptions` to `ShellExecOptions`.

### Fixed

- Fixed inherited Anthropic-compatible custom models to use explicit compatibility metadata instead of provider-name heuristics for session-affinity headers and unsupported tool-field omissions.
- Fixed inherited request-scoped `apiKey` and `env` values to participate in provider auth resolution, so providers such as Cloudflare can derive request-specific base URLs from explicit call options ([#6021](https://github.com/earendil-works/pi/issues/6021)).
- Restored inherited temporary legacy per-API stream aliases such as `streamSimpleOpenAICompletions` on the pi-ai compat entrypoint ([#6016](https://github.com/earendil-works/pi/issues/6016), [#6017](https://github.com/earendil-works/pi/issues/6017)).
- Restored inherited runtime `detectCompat` fallback in `openai-completions` for models without explicit compat metadata ([#6020](https://github.com/earendil-works/pi/issues/6020)).

## [0.80.1] - 2026-06-23

### Fixed

- Fixed inherited Amazon Bedrock scoped `AWS_PROFILE` endpoint resolution for built-in inference profile endpoints.
- Fixed inherited Fireworks Anthropic-compatible requests to apply session-affinity and unsupported tool-field defaults for custom Fireworks models.
- Fixed inherited Together MiniMax M2.7 metadata to avoid unsupported Together reasoning toggles.

## [0.80.0] - 2026-06-23

### Changed

- Added `Ctrl+J` as a default newline keybinding alongside `Shift+Enter`.
- Renamed the displayed `zai` provider label to ZAI Coding Plan (Global) for clarity ([#5965](https://github.com/earendil-works/pi/issues/5965)).
- pi-ai's old global API (`stream`/`complete`/`completeSimple`, `getModel`/`getModels`/`getProviders`, `registerApiProvider`, `getEnvApiKey`, ...) moved off the `@earendil-works/pi-ai` root entrypoint to `@earendil-works/pi-ai/compat`. Extensions are not affected at runtime: the extension loader resolves the pi-ai root to the compat entrypoint (a strict superset), so existing extensions keep working unchanged. Extension sources that typecheck against pi-ai's published types should switch those imports to `@earendil-works/pi-ai/compat` (or migrate to the new `createModels()`/provider-factory API). The compat entrypoint and the loader alias will be removed in a future release with a migration guide.

### Fixed

- Fixed session names to normalize newline characters before storing or displaying labels ([#5999](https://github.com/earendil-works/pi/pull/5999) by [@haoqixu](https://github.com/haoqixu)).
- Fixed the session selector to order threaded session trees by the latest activity anywhere in each subtree ([#5784](https://github.com/earendil-works/pi/pull/5784) by [@Perlence](https://github.com/Perlence)).
- Fixed extension-related crash and startup-failure reporting to suggest restarting with `pi -ne`.
- Fixed inherited OpenAI Responses streams to fail before missing terminal events and fixed context usage and compaction estimates to ignore malformed all-zero assistant usage after truncated responses ([#5526](https://github.com/earendil-works/pi/pull/5526) by [@dmmulroy](https://github.com/dmmulroy)).
- Fixed inherited OpenAI Codex Responses WebSocket sessions to reconnect once when OpenAI's connection limit is reached before output starts ([#5973](https://github.com/earendil-works/pi/issues/5973)).
- Fixed inherited Amazon Bedrock endpoint resolution to honor scoped `AWS_PROFILE` values.
- Fixed inherited Cloudflare providers to require account/gateway configuration and route built-in compat calls through provider auth.
- Fixed provider-scoped auth environment values to reach inherited `Models`/`ImagesModels` API calls and compat API-key injection.
- Fixed inherited OpenCode Go GLM-5.2 metadata to expose `xhigh` reasoning and send the provider's max reasoning effort ([#5967](https://github.com/earendil-works/pi/issues/5967)).
- Fixed `pi --resume` to load user package themes and resolve automatic light/dark theme settings.
- Fixed `models.json` custom providers so stored credentials can satisfy auth without a redundant provider-level `apiKey` ([#5953](https://github.com/earendil-works/pi/issues/5953)).

### Removed

- Removed inherited selective-provider `@earendil-works/pi-ai/base` and `@earendil-works/pi-agent-core/base` entrypoints; use the root packages with explicit `Models` provider factories instead.

## [0.79.10] - 2026-06-22

### New Features

- **Extension compaction event context** - Extension `session_before_compact` and `session_compact` events now include `reason` and `willRetry`, so extensions can distinguish manual `/compact`, threshold auto-compaction, and overflow retry flows. See [session_before_compact / session_compact](docs/extensions.md#session_before_compact--session_compact) and [Custom Summarization via Extensions](docs/compaction.md#custom-summarization-via-extensions).
- **Safer update flow** - `pi update` installs the exact checked Pi version, and update notices show the changelog URL, making upgrades more predictable. See [Install and Manage](docs/packages.md#install-and-manage).

### Added

- Added `reason` and `willRetry` metadata to extension `session_before_compact` and `session_compact` events so extensions can distinguish manual, threshold, and overflow compaction flows ([#5962](https://github.com/earendil-works/pi/pull/5962) by [@PizzaMarinara](https://github.com/PizzaMarinara)).

### Fixed

- Fixed the `find` tool to respect nested git repository boundaries when parent `.gitignore` rules ignore the nested repo ([#5960](https://github.com/earendil-works/pi/issues/5960)).
- Fixed the usage docs slash command table to include `/trust` and `/import` ([#5959](https://github.com/earendil-works/pi/issues/5959)).
- Fixed inherited OpenAI-compatible streaming to preserve encrypted `reasoning_details` that arrive before matching tool call deltas ([#5114](https://github.com/earendil-works/pi/issues/5114)).
- Fixed broken TUI documentation links to the plan-mode extension example ([#5957](https://github.com/earendil-works/pi/issues/5957)).
- Fixed transient extension UI and session-start messages emitted during session replacement or reload so they remain visible, and kept reload input blocked until reload completes ([#5943](https://github.com/earendil-works/pi/issues/5943)).
- Fixed the plan-mode example to preserve active custom tools, skip the action prompt when no plan is found, and queue refinement/execution follow-ups correctly from `agent_end` ([#5940](https://github.com/earendil-works/pi/issues/5940)).
- Fixed `pi update` to install the exact version returned by the Pi update check, make `--force` reinstall that checked version, fail instead of falling back to an unversioned reinstall when no version is available, and report both the old and updated versions.
- Fixed update notifications to display the actual changelog URL as the hyperlink text.

## [0.79.9] - 2026-06-20

### New Features

- **Chat-template thinking compatibility** - OpenAI-compatible custom providers can map Pi thinking levels into `chat_template_kwargs`, enabling vLLM/Hugging Face chat-template models such as DeepSeek to use provider-native thinking controls. See [Custom Provider API Types](docs/custom-provider.md#api-types) and [OpenAI Compatibility](docs/models.md#openai-compatibility).
- **GLM-5.2 provider improvements** - GLM-5.2 now has corrected Fireworks OpenAI-compatible routing and OpenRouter `xhigh` thinking support, improving `/model` behavior and high-effort reasoning for GLM-5.2 users. See [Model Options](docs/usage.md#model-options).

### Added

- Added inherited configurable `chat-template` thinking support for OpenAI-compatible providers that use `chat_template_kwargs`, such as DeepSeek models behind vLLM ([#5673](https://github.com/earendil-works/pi/issues/5673)).

### Fixed

- Fixed inherited Fireworks GLM-5.2 metadata to use the OpenAI-compatible Chat Completions endpoint with `reasoning_effort` support ([#5923](https://github.com/earendil-works/pi/issues/5923)).
- Fixed same-directory session switches to reuse imported extension modules while preserving fresh extension instances and lifecycle events ([#5905](https://github.com/earendil-works/pi/issues/5905)).
- Fixed deep session branches taking quadratic time to build context or branch paths ([#5909](https://github.com/earendil-works/pi/issues/5909)).
- Fixed inherited OpenRouter GLM-5.2 metadata to expose `xhigh` reasoning and send OpenRouter's native `xhigh` effort ([#5770](https://github.com/earendil-works/pi/issues/5770)).
- Fixed inherited Markdown streaming code fence rendering so partial closing fences no longer make code blocks shrink or flicker while content streams ([#5846](https://github.com/earendil-works/pi/pull/5846) by [@xl0](https://github.com/xl0)).
- Fixed fuzzy `edit` matches to preserve untouched line blocks instead of rewriting the whole file through normalized content ([#5899](https://github.com/earendil-works/pi/issues/5899)).
- Fixed bash commands through legacy WSL `bash.exe` to pass scripts over stdin so shell variables expand in the target bash ([#5893](https://github.com/earendil-works/pi/issues/5893)).
- Fixed `/model` to hide GitHub Copilot models that are unavailable to the authenticated account ([#5897](https://github.com/earendil-works/pi/issues/5897)).
- Fixed `/model` selector search to rank exact provider-prefixed matches before proxy-provider model ID matches ([#5892](https://github.com/earendil-works/pi/issues/5892)).

## [0.79.8] - 2026-06-19

### New Features

- **Selective provider base entry points** - SDK users can pair `@earendil-works/pi-ai/base` and `@earendil-works/pi-agent-core/base` with explicit provider registration to keep bundled applications from including unused provider transports. See [`pi-ai` Base Entry Point](../ai/README.md#base-entry-point) and [`pi-agent-core` Base Entry Point](../agent/README.md#base-entry-point).
- **Mistral prompt caching** - Mistral sessions now use provider-side prompt caching with session affinity and cached-token usage/cost accounting. See [API Keys](docs/providers.md#api-keys) and [Environment Variables](docs/usage.md#environment-variables).
- **Post-compaction token estimates** - Compact results and compaction events now include estimated post-compaction token counts so clients can show the approximate context reduction. See [RPC compact](docs/rpc.md#compact) and [compaction events](docs/rpc.md#compaction_start--compaction_end).
- **OpenRouter Fusion alias** - `openrouter/fusion` is available as a built-in OpenRouter model alias. See [API Keys](docs/providers.md#api-keys).

### Added

- Added inherited `@earendil-works/pi-ai/base` and `@earendil-works/pi-agent-core/base` entry points for selective provider registration in bundled applications ([#5348](https://github.com/earendil-works/pi/pull/5348) by [@FredKSchott](https://github.com/FredKSchott)).
- Added inherited Mistral prompt caching using the pi session ID as `prompt_cache_key`, including cached-token usage and cost accounting ([#5854](https://github.com/earendil-works/pi/issues/5854)).
- Added estimated post-compaction token counts to compact results and compaction events ([#5877](https://github.com/earendil-works/pi/issues/5877)).
- Added the inherited OpenRouter Fusion alias as `openrouter/fusion` ([#5866](https://github.com/earendil-works/pi/pull/5866) by [@dannote](https://github.com/dannote)).

### Fixed

- Updated vulnerable runtime dependencies, including `undici` and the packaged `protobufjs` transitive dependency.
- Fixed compaction to refuse sessions with no eligible messages instead of producing empty summaries ([#4811](https://github.com/earendil-works/pi/issues/4811)).
- Fixed successful overflow-triggered auto-compaction to avoid retrying completed assistant responses ([#5720](https://github.com/earendil-works/pi/issues/5720)).

## [0.79.7] - 2026-06-18

### New Features

- **Automatic theme mode** - `/settings` can choose separate light and dark themes and follow terminal color-scheme changes. See [Selecting a Theme](docs/themes.md#selecting-a-theme).
- **Self-only updates by default** - `pi update` now updates pi only, with `pi update --all` for updating pi and packages together. See [Install and Manage](docs/packages.md#install-and-manage).
- **Extension API helpers** - extensions can use `CONFIG_DIR_NAME` for project config paths and import edit diff helpers for edit-style diffs. See [`ctx.cwd`](docs/extensions.md#ctxcwd) and [SDK Exports](docs/sdk.md#exports).
- **Warp inline images** - Warp terminals now get inline image rendering through Kitty graphics detection. See [Image](docs/tui.md#image).

### Added

- Added automatic theme mode so `/settings` can use separate light and dark themes and follow terminal color-scheme changes ([#5874](https://github.com/earendil-works/pi/pull/5874)).
- Added inherited Warp terminal image capability detection so inline images render through Warp's Kitty graphics support ([#5841](https://github.com/earendil-works/pi/pull/5841) by [@dodiego](https://github.com/dodiego)).
- Exported `CONFIG_DIR_NAME` from the coding-agent public API so extensions can resolve project config paths without hardcoding `.pi` ([#5869](https://github.com/earendil-works/pi/pull/5869) by [@xl0](https://github.com/xl0)).
- Exported edit diff helpers (`generateDiffString`, `generateUnifiedPatch`, and `EditDiffResult`) from the public API for extensions that need edit-style diffs ([#5756](https://github.com/earendil-works/pi/pull/5756) by [@xl0](https://github.com/xl0)).

### Changed

- Changed bare `pi update` to update only pi, added `pi update --all` for updating pi and extensions together, and clarified extension update prompts.
- Reserved `/` in theme names for automatic light/dark theme settings.
- Updated extension docs, examples, runtime help, trust prompts, and config labels to use the configured project config directory instead of hardcoded `.pi` paths.

### Fixed

- Fixed RPC unknown-command errors to include the request id so clients do not hang waiting for a response ([#5868](https://github.com/earendil-works/pi/issues/5868)).
- Fixed `/model` autocomplete and model selection searches to match provider/model queries regardless of whether the provider or model token is typed first.
- Fixed the tree navigator to horizontally pan deep entries so the selected item remains readable ([#5830](https://github.com/earendil-works/pi/issues/5830)).

## [0.79.6] - 2026-06-16

### Fixed

- Fixed HTTP dispatcher configuration to preserve a caller's deliberate `fetch` override instead of reinstalling the undici global fetch over it.
- Fixed inherited OpenCode Go DeepSeek V4 thinking-off requests to send the provider's `thinking: { type: "disabled" }` compatibility parameter.

## [0.79.5] - 2026-06-16

### New Features

- **Provider-scoped API key environments** - `auth.json` API key entries can now include `env` overrides for provider-specific Cloudflare, Azure OpenAI, Google Vertex, Amazon Bedrock, cache retention, and proxy settings without changing the project shell. See [Auth File](docs/providers.md#auth-file).
- **Global HTTP proxy setting** - Configure `httpProxy` once in global settings to apply `HTTP_PROXY` and `HTTPS_PROXY` to Pi-managed HTTP clients. See [Network](docs/settings.md#network).
- **Vercel AI Gateway attribution** - Vercel AI Gateway requests now include Pi attribution headers by default. See [API Keys](docs/providers.md#api-keys).

### Added

- Added Vercel AI Gateway request attribution headers (`http-referer` and `x-title`) for Vercel AI Gateway models ([#5798](https://github.com/earendil-works/pi/pull/5798) by [@rwachtler](https://github.com/rwachtler)).
- Added an `xp` footer marker when experimental features are enabled.
- Added a global `httpProxy` setting that applies as `HTTP_PROXY` and `HTTPS_PROXY` for Pi-managed HTTP clients ([#5790](https://github.com/earendil-works/pi/issues/5790)).
- Added `auth.json` API key `env` values so provider-specific environment overrides can be scoped to Pi and propagated to inherited provider configuration ([#5728](https://github.com/earendil-works/pi/issues/5728)).

### Changed

- Updated the vendored Markdown parser used by HTML session exports to `marked` 18.0.5.

### Fixed

- Fixed inherited OpenAI Responses streaming to tolerate null message content from OpenAI-compatible servers before tool calls ([#5819](https://github.com/earendil-works/pi/issues/5819)).
- Fixed inherited OpenCode DeepSeek V4 thinking requests to avoid sending both `thinking` and `reasoning_effort` ([#5818](https://github.com/earendil-works/pi/issues/5818)).
- Fixed device-code login to stop opening the browser automatically.
- Fixed inherited editor Cursor Up handling so non-empty drafts jump to the start of the line before browsing input history ([#5789](https://github.com/earendil-works/pi/pull/5789) by [@4h9fbZ](https://github.com/4h9fbZ)).
- Fixed inherited Z.AI GLM-5.2 thinking requests to send `reasoning_effort` with the provider's `high`/`max` effort mapping ([#5770](https://github.com/earendil-works/pi/issues/5770)).
- Fixed successful `pi update` on Windows to exit naturally instead of calling `process.exit(0)`, avoiding a Node.js/libuv assertion after version-check network requests ([#5805](https://github.com/earendil-works/pi/issues/5805)).
- Fixed inherited Google and `google-vertex` Gemini model metadata to map `latest` aliases to the current models, add Gemini 3.5 Flash for Vertex, correct Gemini 2.5 Flash Vertex cache pricing, and remove shut-down Vertex preview models ([#5761](https://github.com/earendil-works/pi/issues/5761)).
- Fixed the session selector to stay open and show the all-sessions empty state when both current-folder and all-scope session lists are empty ([#5747](https://github.com/earendil-works/pi/issues/5747)).
- Fixed inherited Moonshot AI China model metadata to include Kimi K2.7 Code, and omitted unsupported thinking-off payloads for Kimi K2.7 Code models ([#5760](https://github.com/earendil-works/pi/issues/5760)).

## [0.79.4] - 2026-06-15

### New Features

- **Automatic first-run theme selection** - pi detects the terminal background on first run and defaults to the `dark` or `light` theme. See [Selecting a Theme](docs/themes.md#selecting-a-theme).
- **Standalone binary integrity checksums** - GitHub release assets now include `SHA256SUMS` files for verifying standalone binary downloads. See [Quickstart Install](docs/quickstart.md#install).

### Added

- Added `SHA256SUMS` integrity files to standalone binary GitHub release assets ([#5739](https://github.com/earendil-works/pi/issues/5739)).
- Added first-run interactive theme detection from the terminal background ([#5385](https://github.com/earendil-works/pi/pull/5385) by [@vegarsti](https://github.com/vegarsti)).

### Fixed

- Fixed bash tool output collection to keep draining stdout/stderr after the child exits while descendants still write, avoiding truncated late output ([#5753](https://github.com/earendil-works/pi/pull/5753) by [@Mearman](https://github.com/Mearman)).
- Fixed `/tree` help rendering to show compact wrapped controls instead of truncating them on narrow terminals ([#5055](https://github.com/earendil-works/pi/issues/5055)).
- Fixed SIGTERM/SIGHUP interactive shutdown to keep signal handlers installed until terminal cleanup completes, preventing `signal-exit` from re-sending the signal and leaving the terminal in raw/Kitty keyboard mode ([#5724](https://github.com/earendil-works/pi/issues/5724)).
- Fixed extensions documentation to clarify that `pi.getActiveTools()` returns active tool names while `pi.getAllTools()` returns tool metadata ([#5729](https://github.com/earendil-works/pi/issues/5729)).
- Fixed question and questionnaire extension examples to wrap long prompt, option, and help text instead of truncating it ([#5708](https://github.com/earendil-works/pi/pull/5708) by [@xl0](https://github.com/xl0)).
- Fixed package commands such as `pi list`, `pi install`, and `pi update` to terminate after completing even if an extension leaves background handles open ([#5687](https://github.com/earendil-works/pi/issues/5687)).
- Fixed `pi update` for pnpm global installs whose configured `global-bin-dir` no longer matches the active pnpm home ([#5689](https://github.com/earendil-works/pi/issues/5689)).
- Fixed npm package specs that use ranges or tags (for example `@^1.2.7`) so installed package resources still load instead of being treated as mismatched exact pins ([#5695](https://github.com/earendil-works/pi/issues/5695)).
- Fixed inherited Anthropic 1-hour prompt-cache write cost accounting to price 1-hour cache writes at 2x input instead of the 5-minute cache-write rate ([#5738](https://github.com/earendil-works/pi/pull/5738) by [@theBucky](https://github.com/theBucky)).
- Fixed inherited GitHub Copilot Claude adaptive-thinking effort metadata to match manually checked Copilot model capabilities ([#4637](https://github.com/earendil-works/pi/issues/4637)).
- Fixed inherited OpenCode/OpenCode Go completion model metadata to omit long-retention cache fields for routes that reject `prompt_cache_retention` ([#5702](https://github.com/earendil-works/pi/issues/5702)).
- Fixed inherited overlay compositing over CJK wide characters so borders stay aligned when an overlay starts inside a full-width cell ([#5297](https://github.com/earendil-works/pi/issues/5297)).
- Fixed inherited WezTerm inline Kitty image rendering during full redraw fallbacks so image padding rows are reserved before the placement is drawn without regressing tall-image placement ([#5618](https://github.com/earendil-works/pi/issues/5618), [#4415](https://github.com/earendil-works/pi/issues/4415)).
- Fixed custom provider config so plain uppercase API key and header values remain literals instead of being treated as legacy environment references; use explicit `$ENV_VAR` syntax for environment variables ([#5661](https://github.com/earendil-works/pi/issues/5661)).

## [0.79.3] - 2026-06-13

### Fixed

- Fixed inherited OpenAI GPT-5.4/GPT-5.5 and OpenAI Codex GPT-5.4/GPT-5.4 mini/GPT-5.5 context window metadata to use the observed 272k-token Codex backend limit, avoiding a billing hazard from prompts above Codex's accepted limit (reported by [@trethore](https://github.com/trethore)).

## [0.79.2] - 2026-06-12

### New Features

- **Clearer Bedrock validation guidance** - Amazon Bedrock data retention validation errors now link to AWS data retention documentation. See [Amazon Bedrock](docs/providers.md#amazon-bedrock).

### Added

- Added an experimental first-time setup flow behind `PI_EXPERIMENTAL=1` that asks for a dark/light theme choice (preselecting the detected appearance) and opt-in analytics data sharing on first launch with the default agent directory; opting in stores a `trackingId` in `settings.json` ([#5587](https://github.com/earendil-works/pi/pull/5587) by [@vegarsti](https://github.com/vegarsti)).
- Added AWS data retention documentation links to inherited Amazon Bedrock unsupported data retention mode validation errors ([#5561](https://github.com/earendil-works/pi/pull/5561) by [@unexge](https://github.com/unexge)).

### Fixed

- Fixed project trust detection to ignore global `~/.pi/agent` state when running from `$HOME`, and made `pi update` use only saved or explicit project trust without prompting ([#5619](https://github.com/earendil-works/pi/issues/5619)).
- Fixed experimental first-time setup to skip forked sessions instead of rerunning the setup prompts ([#5627](https://github.com/earendil-works/pi/pull/5627) by [@vegarsti](https://github.com/vegarsti)).
- Fixed inherited OpenAI-compatible context overflow detection for parenthesized `maximum context length (N)` errors ([#5677](https://github.com/earendil-works/pi/issues/5677)).
- Fixed inherited OpenAI GPT-5.4/GPT-5.5 and OpenAI Codex GPT-5.4/GPT-5.4 mini/GPT-5.5 context window metadata to match current OpenAI limits ([#5644](https://github.com/earendil-works/pi/issues/5644)).
- Fixed inherited Anthropic refusal stops to preserve provider `stop_details` explanations in error messages ([#5666](https://github.com/earendil-works/pi/pull/5666) by [@rwachtler](https://github.com/rwachtler)).
- Increased the inherited OpenAI Codex Responses SSE response-header timeout to 20 seconds to reduce false-positive stalls while retaining the bounded wait introduced for zero-event hangs ([#4945](https://github.com/earendil-works/pi/issues/4945)).
- Fixed inherited Claude Fable 5 thinking-off requests to omit Anthropic's unsupported `thinking.type: "disabled"` payload ([#5567](https://github.com/earendil-works/pi/pull/5567) by [@tmustier](https://github.com/tmustier)).
- Fixed inherited late tool progress callbacks after tool settlement to be ignored instead of emitting stale `tool_execution_update` events ([#5573](https://github.com/earendil-works/pi/issues/5573)).
- Fixed inherited user-message transcript rendering so standalone `+` messages no longer render as `-` ([#5657](https://github.com/earendil-works/pi/issues/5657)).
- Fixed inherited slash-separated fuzzy queries so provider/model completions remain matchable after insertion.
- Fixed inherited WezTerm inline Kitty image rendering so reserved row clears do not erase all but the top strip of tool image previews ([#5618](https://github.com/earendil-works/pi/issues/5618)).
- Fixed inherited editor wrapping for CJK text to break at character boundaries instead of leaving large trailing gaps ([#5585](https://github.com/earendil-works/pi/pull/5585) by [@haoqixu](https://github.com/haoqixu)).
- Fixed inherited loose Markdown list rendering to preserve blank-line separation between list items ([#5562](https://github.com/earendil-works/pi/pull/5562) by [@Perlence](https://github.com/Perlence)).
- Fixed `--model` resolution for authenticated custom model IDs whose slash prefix matches an unauthenticated built-in provider ([#5643](https://github.com/earendil-works/pi/issues/5643)).
- Fixed `/fork` to keep session parent chains connected when the forked path contains labels ([#5669](https://github.com/earendil-works/pi/issues/5669)).
- Fixed `/share` and `/export` HTML exports to use the active fallback theme when the configured custom theme no longer exists ([#5596](https://github.com/earendil-works/pi/issues/5596)).
- Fixed custom fallback model IDs with `:<thinking>` suffixes to preserve the requested thinking level when the provider template model does not advertise reasoning ([#5560](https://github.com/earendil-works/pi/pull/5560) by [@haoqixu](https://github.com/haoqixu)).

## [0.79.1] - 2026-06-09

### New Features

- **Claude Fable 5** - Claude Fable 5 is now available on the Anthropic and Amazon Bedrock providers, with adaptive thinking and `xhigh` effort support.
- **Prompt template defaults** - Prompt templates can use default positional arguments such as `${1:-7}` for optional values. See [Prompt Template Arguments](docs/prompt-templates.md#arguments).
- **Configurable project trust defaults** - `defaultProjectTrust` lets users choose whether unresolved project trust asks, always trusts, or never trusts by default, and extensions can inspect effective trust decisions. See [Project Trust](docs/security.md#project-trust) and [`ctx.isProjectTrusted()`](docs/extensions.md#ctxisprojecttrusted).
- **Natural extension autocomplete triggers** - Extension autocomplete providers can declare trigger characters such as `#` or `$` so suggestions open without slash-command prefixes. See [Autocomplete Providers](docs/extensions.md#autocomplete-providers).

### Added

- Added default-value expansion for prompt template positional arguments, e.g. `${1:-7}` ([#5553](https://github.com/earendil-works/pi/pull/5553) by [@dannote](https://github.com/dannote)).
- Added `areExperimentalFeaturesEnabled` feature guard to allow users to opt in to early features ([#5547](https://github.com/earendil-works/pi/pull/5547) by [@vegarsti](https://github.com/vegarsti)).
- Added `ctx.isProjectTrusted()` for extensions to observe the effective project trust decision, including temporary trust decisions ([#5523](https://github.com/earendil-works/pi/issues/5523)).
- Added a global `defaultProjectTrust` setting to choose whether unresolved project trust asks, always trusts, or never trusts by default.
- Added extension autocomplete trigger character support for `ctx.ui.addAutocompleteProvider()` wrappers ([#4703](https://github.com/earendil-works/pi/issues/4703)).
- Added Claude Fable 5 model support inherited from `@earendil-works/pi-ai` for the Anthropic and Amazon Bedrock providers, with adaptive thinking and `xhigh` effort support.

### Fixed

- Fixed inherited Amazon Bedrock inference profile ARN region resolution to prefer the ARN's embedded region over `AWS_REGION` ([#5527](https://github.com/earendil-works/pi/pull/5527) by [@AJM10565](https://github.com/AJM10565)).
- Fixed inherited IME hardware cursor positioning while slash-command autocomplete is visible ([#5283](https://github.com/earendil-works/pi/pull/5283) by [@smoosex](https://github.com/smoosex)).
- Fixed inherited z.ai thinking-off requests to send the provider's `thinking: { type: "disabled" }` compatibility parameter ([#5330](https://github.com/earendil-works/pi/issues/5330)).
- Fixed inherited OpenCode completions model metadata to send explicit `maxTokens` as `max_tokens` ([#5331](https://github.com/earendil-works/pi/issues/5331)).
- Fixed inherited Moonshot Kimi thinking-off requests to send the provider's `thinking: { type: "disabled" }` compatibility parameter ([#5531](https://github.com/earendil-works/pi/issues/5531)).
- Fixed inherited Azure OpenAI Responses requests to disable server-side response storage ([#5530](https://github.com/earendil-works/pi/issues/5530)).
- Fixed inherited Azure GPT-5.4 and GPT-5.5 context window metadata to 1,050,000 tokens, matching Azure Foundry deployments instead of OpenAI's 272k limit ([#5559](https://github.com/earendil-works/pi/issues/5559)).
- Fixed inherited OpenAI and Azure GPT-5 Pro `maxTokens` metadata to 128,000, correcting an upstream value that duplicated the input sub-limit as the output limit ([#5559](https://github.com/earendil-works/pi/issues/5559)).
- Fixed inherited prompt history navigation to restore the current draft when returning from history browsing ([#5494](https://github.com/earendil-works/pi/issues/5494)).
- Fixed inherited wrapping for mixed Latin and CJK text so unspaced CJK runs can break at grapheme boundaries without leaving large trailing gaps ([#5495](https://github.com/earendil-works/pi/issues/5495)).
- Fixed extension OAuth login prompts to keep previous submitted prompt rows stable instead of mirroring the active input value ([#5433](https://github.com/earendil-works/pi/issues/5433)).
- Fixed `/reload` to apply updated `steeringMode` and `followUpMode` settings to the current session ([#5377](https://github.com/earendil-works/pi/issues/5377)).
- Fixed invalid `models.json` syntax to skip startup config migrations and report the normal file-path-aware models error instead of a raw JSON parse stack trace ([#5418](https://github.com/earendil-works/pi/issues/5418)).
- Fixed GitHub release notes and interactive changelog links to resolve package-relative documentation URLs correctly ([#5516](https://github.com/earendil-works/pi/issues/5516)).
- Fixed CLI help and version output, including plain redirected `--help`/`--version` output and simplified `list`/`config` help text.
- Fixed `/new` from ephemeral sessions to keep the new session ephemeral instead of persisting it by default ([#5045](https://github.com/earendil-works/pi/issues/5045)).
- Clarified custom model docs that `name` and `modelOverrides.name` do not replace model IDs in the footer or primary model lists ([#4841](https://github.com/earendil-works/pi/issues/4841)).

## [0.79.0] - 2026-06-08

### New Features

- **Project trust for local inputs** - Pi now asks before loading project-local settings, resources, instructions, and packages, with saved decisions and `--approve` / `--no-approve` controls for non-interactive modes. See [Project Trust](README.md#project-trust).
- **Extension-controlled trust decisions** - Global and CLI extensions can handle `project_trust`, decide, remember, or defer project trust before project-local resources load. See [`project_trust`](docs/extensions.md#project_trust).
- **Cache-hit visibility in the footer** - The interactive footer now shows the latest prompt cache hit rate (`CH`). See [Interactive Mode](README.md#interactive-mode).
- **Richer SDK and RPC extension surfaces** - Public exports now include RPC extension UI request/response types and package asset path helpers. See [Extension UI Protocol](docs/rpc.md#extension-ui-protocol) and [SDK Exports](docs/sdk.md#exports).

### Added

- Added a `project_trust` extension event so global and CLI extensions can decide or defer project trust during startup and runtime cwd switches.
- Added project trust gating for project-local settings, resources, instructions, and packages ([#5332](https://github.com/earendil-works/pi/pull/5332)).
- Added the latest prompt cache hit rate to the interactive footer.
- Exported RPC extension UI request and response types from the public API ([#5455](https://github.com/earendil-works/pi/issues/5455)).
- Exported coding-agent package asset path helpers from the public API ([#5415](https://github.com/earendil-works/pi/issues/5415)).

### Fixed

- Fixed package exports by removing the stale `./hooks` subpath that pointed at non-existent build output.
- Fixed inherited TUI rendering to clear stale lines when content shrinks to zero.
- Fixed inherited autocomplete suggestions to refresh after editor cursor movement ([#5499](https://github.com/earendil-works/pi/pull/5499) by [@Roman-Galeev](https://github.com/Roman-Galeev)).
- Fixed `/reload` to persist project trust when an implicitly trusted session creates a project `.pi` directory.
- Fixed project trust input discovery to traverse parent directories portably.
- Fixed inherited intermittent Shift+Enter handling by making Kitty keyboard protocol fallback response-driven instead of timeout-driven ([#5188](https://github.com/earendil-works/pi/issues/5188)).
- Fixed the compaction summarization system prompt to use neutral AI assistant wording for non-coding agents ([#5401](https://github.com/earendil-works/pi/issues/5401)).
- Fixed `models.json` schema support and inherited OpenAI Responses custom-provider handling for `compat.supportsDeveloperRole: false` ([#5456](https://github.com/earendil-works/pi/issues/5456)).
- Fixed inherited prompt history navigation to place the cursor at the start when browsing upward and at the end when browsing downward ([#5454](https://github.com/earendil-works/pi/issues/5454)).
- Fixed tmux setup documentation to require tmux 3.5 for `extended-keys-format csi-u` and document the tmux 3.2-3.4 fallback ([#5432](https://github.com/earendil-works/pi/issues/5432)).
- Fixed inherited OpenRouter routing preferences on OpenAI-compatible custom providers to work when the custom provider base URL does not point directly at OpenRouter ([#5347](https://github.com/earendil-works/pi/issues/5347)).
- Fixed built-in tool expand hints to style closing parentheses consistently ([#5359](https://github.com/earendil-works/pi/issues/5359)).
- Fixed skill-wrapped prompts to insert spacing between skill instructions and the user message ([#5371](https://github.com/earendil-works/pi/pull/5371) by [@Perlence](https://github.com/Perlence)).

## [0.78.1] - 2026-06-04

### New Features

- **More built-in provider coverage** - Added Ant Ling and NVIDIA NIM provider setup, plus MiniMax-M3 support for the direct MiniMax providers. See [Providers](docs/providers.md).
- **Richer extension context** - Extensions can use `ctx.mode` and `ctx.getSystemPromptOptions()` to adapt behavior across TUI, RPC, JSON, and print modes and inspect base system prompt inputs. See [Extensions](docs/extensions.md).

### Added

- Added containerization documentation and a Gondolin extension example for routing built-in tools into a local micro-VM.
- Added Ant Ling provider selection and setup documentation.
- Added MiniMax-M3 model support inherited from `@earendil-works/pi-ai` for the `minimax` and `minimax-cn` direct providers ([#5313](https://github.com/earendil-works/pi/issues/5313)).
- Added NVIDIA NIM provider selection, setup documentation, and direct NIM request attribution headers.
- Added `ctx.mode` to extension contexts so extensions can distinguish TUI, RPC, JSON, and print mode.
- Added `ctx.getSystemPromptOptions()` for extension commands to inspect the current base system prompt inputs ([#5306](https://github.com/earendil-works/pi/pull/5306) by [@xl0](https://github.com/xl0)).

### Fixed

- Fixed temporary extension package installs to use a private `~/.pi/agent/tmp/extensions` directory with `0700` permissions instead of `os.tmpdir()/pi-extensions`.
- Fixed git package source handling to reject unsafe host/path components and keep managed clone paths inside install roots.
- Fixed stored XSS in HTML session exports by sanitizing Markdown link and image URLs with a scheme allow-list after stripping control characters.
- Fixed SDK embedding in bundled Node apps failing with `ENOENT` when `package.json` is not present next to the bundle entrypoint. The package metadata reader now gracefully handles missing `package.json` by using defaults, enabling `createAgentSession()` without requiring package-adjacent files at runtime ([#5226](https://github.com/earendil-works/pi/issues/5226)).
- Fixed HTTP timeout setting not being respected for non-Codex providers (e.g., llama.cpp via OpenAI-compatible API). The `httpIdleTimeoutMs` setting (set via `/settings` HTTP timeout) now applies as the default SDK request timeout for all providers that support it, not just OpenAI Codex Responses. Disabling the timeout (HTTP timeout = false) now correctly disables SDK timeouts for all supported providers by sending a maximum int32 value (effectively infinite) instead of 0, since SDKs treat timeout=0 as an immediate timeout ([#5294](https://github.com/earendil-works/pi/issues/5294)).
- Fixed inherited Amazon Bedrock requests to replace blank required user/tool-result text with a placeholder and skip blank replay text blocks ([#4975](https://github.com/earendil-works/pi/issues/4975)).
- Fixed inherited Anthropic Claude Opus 4.7+ requests to suppress deprecated temperature parameters ([#5251](https://github.com/earendil-works/pi/pull/5251) by [@yzhg1983](https://github.com/yzhg1983)).
- Fixed inherited OpenAI GPT-5.5 generated metadata to omit unsupported minimal thinking ([#5243](https://github.com/earendil-works/pi/issues/5243)).
- Fixed inherited OpenRouter Kimi K2.6 thinking replay and developer-role instruction handling ([#5309](https://github.com/earendil-works/pi/issues/5309)).
- Fixed inherited OpenRouter reasoning instruction requests to preserve the system role when required ([#5221](https://github.com/earendil-works/pi/pull/5221) by [@PriNova](https://github.com/PriNova)).
- Fixed inherited overlay focus restoration so non-capturing overlays remain interactive after UI rerenders and explicit focus release ([#5235](https://github.com/earendil-works/pi/pull/5235) by [@nicobailon](https://github.com/nicobailon)).
- Fixed inherited tab width accounting in column slicing and overlay compositing so tab-containing output cannot exceed the terminal width ([#5218](https://github.com/earendil-works/pi/issues/5218)).
- Fixed opening and listing very large JSONL session files by reading session entries line-by-line instead of materializing the full file as one string ([#5231](https://github.com/earendil-works/pi/issues/5231)).
- Fixed the footer branch display in WSL `/mnt/...` repositories to refresh after branch changes ([#5264](https://github.com/earendil-works/pi/pull/5264) by [@psoukie](https://github.com/psoukie)).
- Fixed `renderShell: "self"` tool renderers that emit no component lines leaving a blank chat row ([#5299](https://github.com/earendil-works/pi/issues/5299)).
- Restored inherited NVIDIA Qwen 3.5 122B NIM model support.

## [0.78.0] - 2026-05-29

### New Features

- **Named startup sessions** - `--name` / `-n` sets the session display name before startup across interactive, print, JSON, and RPC modes. See [Naming Sessions](docs/sessions.md#naming-sessions) and [Session Options](docs/usage.md#session-options).
- **Clickable file tool paths** - built-in file tool titles render OSC 8 `file://` hyperlinks when the terminal supports them, including supported tmux clients.

### Added

- Exported `convertToPng` for extension authors ([#5167](https://github.com/earendil-works/pi-mono/pull/5167) by [@xl0](https://github.com/xl0)).
- Exported `parseArgs` and type `Args` for extension authors ([#5202](https://github.com/earendil-works/pi-mono/pull/5202) by [@xl0](https://github.com/xl0)).
- Added `--name` / `-n` to set the session display name at startup ([#5153](https://github.com/earendil-works/pi-mono/issues/5153)).
- Added a resume command hint when exiting interactive sessions ([#5176](https://github.com/earendil-works/pi-mono/pull/5176) by [@yzhg1983](https://github.com/yzhg1983)).
- Added OSC 8 `file://` hyperlinks to file paths shown in built-in file tool titles ([#5189](https://github.com/earendil-works/pi-mono/pull/5189) by [@mpazik](https://github.com/mpazik)).
- Added custom Amazon Bedrock request header support inherited from `@earendil-works/pi-ai` ([#5178](https://github.com/earendil-works/pi-mono/pull/5178) by [@stephanmck](https://github.com/stephanmck)).

### Fixed

- Clarified the WezTerm/WSL IME hardware cursor docs to state that cursor visibility remains opt-in ([#5200](https://github.com/earendil-works/pi-mono/issues/5200)).
- Fixed the GitLab Duo custom provider example to use adaptive thinking for Claude models, expose xhigh thinking, and include newer verified model IDs ([#5201](https://github.com/earendil-works/pi-mono/issues/5201)).
- Fixed Bun release archive creation to install and copy the matching `@mariozechner/clipboard` base package and native sidecars ([#5184](https://github.com/earendil-works/pi-mono/issues/5184)).
- Fixed early interactive input typed before the prompt loop starts so it is buffered instead of dropped ([#5195](https://github.com/earendil-works/pi-mono/pull/5195) by [@yzhg1983](https://github.com/yzhg1983)).
- Fixed OpenRouter Moonshot Kimi K2.6 requests to use `system` instead of unsupported `developer` messages ([#5159](https://github.com/earendil-works/pi-mono/issues/5159)).
- Fixed OpenCode Go Kimi K2.6 thinking requests to send `thinking` objects instead of invalid string values, and fixed OpenCode Zen Grok Build thinking requests to omit unsupported `reasoning_effort` ([#5169](https://github.com/earendil-works/pi-mono/issues/5169)).
- Fixed OpenAI Codex Responses SSE streams to abort response body reads after terminal events.
- Fixed OpenCode Kimi K2.6 generated metadata to use Anthropic-style thinking metadata instead of invalid reasoning-effort parameters.
- Fixed OSC 8 hyperlinks to pass through tmux when the client supports them ([#5189](https://github.com/earendil-works/pi-mono/pull/5189) by [@mpazik](https://github.com/mpazik)).
- Fixed ANSI text wrapping to avoid stack overflows on very long wrapped lines ([#5185](https://github.com/earendil-works/pi-mono/issues/5185)).

## [0.77.0] - 2026-05-28

### New Features

- **Claude Opus 4.8 support** - Adds Anthropic Claude Opus 4.8 metadata and updates Opus adaptive-thinking coverage.
- **Selective tool disablement** - `--exclude-tools` / `-xt` disables specific built-in, extension, or custom tools while leaving the rest available. See [Tool Options](docs/usage.md#tool-options).
- **Headless Codex subscription login** - `/login` can use device-code auth for ChatGPT Plus/Pro Codex subscriptions. See [Subscriptions](docs/providers.md#subscriptions) and [OpenAI Codex](docs/providers.md#openai-codex).
- **Streaming-aware extension input** - extensions can distinguish idle prompts, mid-stream steers, and queued follow-ups with `InputEvent.streamingBehavior`. See [Input Events](docs/extensions.md#input-events).

### Added

- Added `--exclude-tools` / `-xt` to disable specific built-in, extension, or custom tools while leaving the rest available ([#5109](https://github.com/earendil-works/pi/issues/5109)).
- Added OpenAI Codex subscription device-code login as a selectable headless alternative while keeping browser login as the default ([#4911](https://github.com/earendil-works/pi/pull/4911) by [@vegarsti](https://github.com/vegarsti)).
- Added `streamingBehavior` to extension input events so extensions can distinguish idle prompts from mid-stream steers and queued follow-ups ([#5107](https://github.com/earendil-works/pi/pull/5107) by [@DanielThomas](https://github.com/DanielThomas)).
- Added Claude Opus 4.8 model metadata for Anthropic and updated Opus adaptive-thinking coverage to use it.

### Fixed

- Fixed startup timing output so `readPipedStdin` no longer includes `createAgentSessionRuntime` work ([#4829](https://github.com/earendil-works/pi/issues/4829)).
- Fixed OpenRouter DeepSeek V4 `xhigh` reasoning metadata to preserve OpenRouter's native effort instead of sending DeepSeek's `max` effort ([#4801](https://github.com/earendil-works/pi/issues/4801)).
- Fixed custom session directories so current-folder resume/continue lookups stay scoped to the active cwd while all-session listings cover the custom directory.
- Fixed SIGTERM/SIGHUP exits to run extension `session_shutdown` cleanup and restore the terminal: signal-triggered shutdown now emits `session_shutdown` before any terminal writes, and SIGHUP no longer hard-exits, so extension resources (e.g. sockets) are released even when the terminal is gone ([#5080](https://github.com/earendil-works/pi/issues/5080)).
- Fixed keyboard protocol negotiation to ignore mismatched or delayed terminal responses, avoiding false Kitty keyboard protocol detection ([#5091](https://github.com/earendil-works/pi/pull/5091) by [@mitsuhiko](https://github.com/mitsuhiko)).
- Fixed Windows startup crashes under MSYS2 ucrt64 Node.js by updating the native clipboard addon to napi-rs 3.x ([#5028](https://github.com/earendil-works/pi/issues/5028)).
- Fixed API key and header config resolution to treat plain strings as literals, support `$ENV_VAR` / `${ENV_VAR}` interpolation and `$!` bang escaping, and require explicit env syntax for config files, avoiding Windows case-insensitive env matches corrupting literal keys ([#5095](https://github.com/earendil-works/pi/issues/5095)).
- Fixed session disposal to abort in-flight agent, compaction, branch summary, retry, and bash work ([#5029](https://github.com/earendil-works/pi/pull/5029) by [@TerminallyChilI](https://github.com/TerminallyChilI)).
- Fixed `pi.getAllTools()` to expose each tool's `promptGuidelines` for extensions that need per-tool guideline attribution ([#4879](https://github.com/earendil-works/pi/issues/4879)).
- Fixed OpenAI Codex Responses replay after switching from Anthropic extended-thinking sessions by generating unique fallback message item IDs for converted thinking/text blocks ([#5148](https://github.com/earendil-works/pi/issues/5148)).
- Fixed Anthropic-compatible replay for providers that return empty thinking signatures by adding an opt-in `allowEmptySignature` compatibility flag ([#4464](https://github.com/earendil-works/pi/issues/4464)).
- Fixed OpenAI and OpenRouter GPT-5.5 Pro thinking level metadata to expose only supported medium, high, and xhigh efforts.
- Fixed OpenCode Go Kimi K2.6 thinking-off requests to send `thinking: "none"` ([#5078](https://github.com/earendil-works/pi/issues/5078)).
- Fixed Xiaomi Token Plan model metadata to omit unsupported `mimo-v2-flash` variants ([#5075](https://github.com/earendil-works/pi/issues/5075)).
- Fixed follow-up messages queued by `agent_end` extension handlers to drain before the agent becomes idle ([#5115](https://github.com/earendil-works/pi/pull/5115) by [@DanielThomas](https://github.com/DanielThomas)).
- Fixed extension input events to report `streamingBehavior` only for prompts actually queued during streaming ([#5107](https://github.com/earendil-works/pi/pull/5107) by [@DanielThomas](https://github.com/DanielThomas)).
- Fixed system prompt tool-selection guidance to avoid preferring unavailable file exploration tools ([#5132](https://github.com/earendil-works/pi/issues/5132)).
- Fixed fenced `diff` code blocks and other highlight.js scopes to keep theme-aware syntax colors after the `cli-highlight` replacement ([#5092](https://github.com/earendil-works/pi/issues/5092)).

## [0.76.0] - 2026-05-27

### New Features

- **Explicit session IDs for automation** - `--session-id <id>` lets scripts create or resume an exact project-local session. See [Sessions](docs/usage.md#sessions).
- **RPC bash output can stay out of model context** - RPC clients can pass `excludeFromContext` to `bash` for commands whose output should not be sent with the next prompt. See [RPC mode](docs/rpc.md#bash).
- **More predictable provider retries and timeouts** - Codex WebSocket/SSE waits are bounded, and `retry.provider.maxRetries` controls provider retries instead of hidden SDK defaults. See [Retry settings](docs/settings.md#retry).
- **Better terminal editing across environments** - Apple Terminal Shift+Enter, Windows/JetBrains capability detection, and Unicode-aware word navigation improve interactive editing. See [Terminal setup](docs/terminal-setup.md) and [Keybindings](docs/keybindings.md).

### Added

- Added `--session-id` to let CLI callers use an exact project-local session ID, creating it if missing ([#4874](https://github.com/earendil-works/pi/issues/4874)).
- Added `excludeFromContext` flag to the `bash` RPC command for parity with the internal `executeBash` API ([#5039](https://github.com/earendil-works/pi/issues/5039)).

### Fixed

- Fixed user message transcript rendering to preserve user-authored ordered-list markers ([#5013](https://github.com/earendil-works/pi/issues/5013)).
- Fixed self-update commands to bypass npm, pnpm, and Bun minimum release age gates for explicit `pi update` runs ([#4929](https://github.com/earendil-works/pi/issues/4929)).
- Fixed context token estimates to count user image attachments consistently with tool result images ([#4983](https://github.com/earendil-works/pi/issues/4983)).
- Fixed `httpIdleTimeoutMs` to apply to OpenAI Codex Responses WebSocket idle waits, added `websocketConnectTimeoutMs` for bounded WebSocket connect waits, and added a 10s Codex SSE response-header timeout ([#4945](https://github.com/earendil-works/pi/issues/4945)).
- Fixed `RpcClient` to reject pending requests and consume stdin pipe errors when the child process exits unexpectedly ([#4764](https://github.com/earendil-works/pi/issues/4764)).
- Fixed managed npm extension updates to avoid package managers installing or resolving pi host packages as peer dependencies ([#4907](https://github.com/earendil-works/pi/issues/4907)).
- Fixed RPC mode raw stdout writes to retry transient backpressure errors and flush queued protocol output during shutdown ([#4897](https://github.com/earendil-works/pi/issues/4897)).
- Fixed OpenAI Codex Responses cache-affinity headers to send `session-id` instead of proxy-incompatible `session_id` ([#4967](https://github.com/earendil-works/pi/issues/4967)).
- Fixed `openai-codex/gpt-5.3-codex-spark` model metadata to use its 128k context window ([#4969](https://github.com/earendil-works/pi/issues/4969)).
- Fixed OpenRouter/Poolside context overflow detection for `maximum allowed input length` errors ([#4943](https://github.com/earendil-works/pi/issues/4943)).
- Fixed provider retry controls so `retry.provider.maxRetries` is honored, SDK retries default to `0`, and quota/billing 429s are not retried behind Pi's retry handling ([#4991](https://github.com/earendil-works/pi-mono/pull/4991) by [@mitsuhiko](https://github.com/mitsuhiko)).
- Fixed Apple Terminal `Shift+Enter` by detecting local macOS modifier state when Terminal.app sends plain Return.
- Fixed Windows Terminal capability detection to enable OSC 8 hyperlinks, preserving clickable long URLs across wrapped lines ([#4923](https://github.com/earendil-works/pi/issues/4923)).
- Fixed JetBrains terminal capability detection to enable truecolor while disabling unsupported OSC 8 hyperlinks ([#5037](https://github.com/earendil-works/pi-mono/pull/5037) by [@Perlence](https://github.com/Perlence)).
- Fixed editor and input word navigation/deletion to use Unicode word boundaries while preserving ASCII punctuation boundaries ([#5022](https://github.com/earendil-works/pi-mono/pull/5022) by [@haoqixu](https://github.com/haoqixu), [#5067](https://github.com/earendil-works/pi-mono/pull/5067) by [@haoqixu](https://github.com/haoqixu), [#5068](https://github.com/earendil-works/pi-mono/pull/5068) by [@haoqixu](https://github.com/haoqixu)).
- Fixed the development docs `AGENTS.md` link to point at the pi-mono guidelines ([#5041](https://github.com/earendil-works/pi/issues/5041)).

## [0.75.5] - 2026-05-23

### New Features

- **Cleaner read tool output** - Collapsed `read` tool cards now show only the read line by default, while `Ctrl+O` still expands the full file content.
- **Faster file tools on Windows** - Built-in file tools now use async filesystem operations during streaming, and image resizes run off the main TUI thread in a worker.
- **More reliable package updates** - `pi update` and git package installs now reconcile pinned git refs and keep package settings intact. See [Packages](docs/packages.md).
- **Custom Anthropic-compatible adaptive thinking** - Custom provider model configs can opt into adaptive-thinking Claude behavior with `compat.forceAdaptiveThinking`. See [Custom providers](docs/custom-provider.md) and [Models](docs/models.md).

### Added

- Added `compat.forceAdaptiveThinking` support to custom Anthropic-compatible model configuration docs and validation ([#4797](https://github.com/earendil-works/pi-mono/pull/4797) by [@mbazso](https://github.com/mbazso)).
- Added a standard unified patch to edit tool result details for SDK consumers ([#4821](https://github.com/earendil-works/pi/issues/4821)).
- Added a Codex subscription login method selector with device-code auth for headless environments.

### Changed

- Changed collapsed read tool cards to show only the read line until expanded ([#4916](https://github.com/earendil-works/pi/issues/4916)).
- Replaced the inherited optional `koffi` dependency for Windows VT input with a tiny vendored native helper, reducing install size while preserving Shift+Tab handling ([#4480](https://github.com/earendil-works/pi/issues/4480)).
- Changed the root development install documentation to use `npm install --ignore-scripts` ([#4868](https://github.com/earendil-works/pi/issues/4868)).

### Fixed

- Fixed `pi update` to reconcile git-pinned packages to their configured ref ([#4869](https://github.com/earendil-works/pi/issues/4869)).
- Fixed package/resource path handling for Windows and glob/pattern resolution ([#4873](https://github.com/earendil-works/pi-mono/pull/4873) by [@mitsuhiko](https://github.com/mitsuhiko)).
- Fixed config pattern matching to resolve patterns from the correct base directory ([#4898](https://github.com/earendil-works/pi-mono/pull/4898) by [@haoqixu](https://github.com/haoqixu)).
- Fixed theme pickers to list themes by their content name instead of file stem ([#4830](https://github.com/earendil-works/pi-mono/pull/4830) by [@Perlence](https://github.com/Perlence)).
- Fixed OpenCode Zen/Go requests to send per-session OpenCode routing headers ([#4847](https://github.com/earendil-works/pi/issues/4847)).
- Fixed Amazon Bedrock provider loading under strict package managers by inheriting the declared `@smithy/node-http-handler` dependency from `@earendil-works/pi-ai` ([#4842](https://github.com/earendil-works/pi/issues/4842)).
- Fixed inherited Amazon Bedrock Claude requests to send the model output token cap by default, avoiding Bedrock's 4096-token default truncation ([#4848](https://github.com/earendil-works/pi/issues/4848)).
- Fixed exported session HTML to escape quote characters in attribute values ([#4832](https://github.com/earendil-works/pi/issues/4832)).
- Fixed GitHub Copilot device-code login to keep opening the verification URL in browser-capable environments while ignoring browser launch failures for headless use ([#4788](https://github.com/earendil-works/pi-mono/pull/4788) by [@vegarsti](https://github.com/vegarsti)).
- Fixed git package installs to reconcile existing checkouts to the requested ref and update package settings without losing filters ([#4870](https://github.com/earendil-works/pi/issues/4870)).
- Published a 0.74.2 rescue release that tells Node 20 users to upgrade Node before updating to newer Pi versions ([#4876](https://github.com/earendil-works/pi/issues/4876)).
- Fixed final bash tool cards to avoid rendering duplicate full-output truncation paths ([#4819](https://github.com/earendil-works/pi/issues/4819)).
- Fixed bash tool truncation line counts to ignore the trailing newline as an extra output line ([#4818](https://github.com/earendil-works/pi/issues/4818)).
- Fixed footer home-directory abbreviation to avoid shortening sibling paths that only share the same prefix ([#4878](https://github.com/earendil-works/pi/issues/4878)).
- Fixed macOS Bun release binaries to resolve the native clipboard sidecar so Ctrl+V image paste can load `@mariozechner/clipboard` ([#4307](https://github.com/earendil-works/pi/issues/4307)).
- Fixed coding-agent tools to avoid synchronous filesystem operations during streaming and moved image resizing off the main TUI thread ([#4756](https://github.com/earendil-works/pi-mono/pull/4756) by [@mitsuhiko](https://github.com/mitsuhiko)).

## [0.75.4] - 2026-05-20

### New Features

- **Hardened npm install and release path** - Pi now ships the CLI with a generated shrinkwrap for transitive dependencies, blocks accidental lockfile changes, verifies dependency pinning and lifecycle-script allowlists in checks, disables lifecycle scripts for self-update and local release installs where supported, and smoke-tests isolated npm and Bun installs before release. See [Supply-chain hardening](../../README.md#supply-chain-hardening).

### Added

- Added interactive update notes after `pi update` runs, so users can see the installed version's changelog before continuing ([#4724](https://github.com/earendil-works/pi-mono/pull/4724) by [@mitsuhiko](https://github.com/mitsuhiko)).
- Exported image resize utilities from the package root for SDK consumers ([#4775](https://github.com/earendil-works/pi-mono/pull/4775) by [@xl0](https://github.com/xl0)).

### Changed

- Changed source syntax to avoid TypeScript constructs that require JavaScript emit, keeping core sources compatible with Node.js strip-only TypeScript checks.
- Removed web UI workspace references from the CLI package and dropped the package-level development watch script.
- Published npm installs now include an `npm-shrinkwrap.json` to lock transitive dependencies for the CLI package.
- Improved terminal theme detection for light/dark and truecolor handling.
- Changed self-update package-manager commands to disable lifecycle scripts during reinstall.

### Fixed

- Fixed the system prompt to tell models to resolve pi docs and examples under the absolute package paths before reading topic-specific relative references ([#4752](https://github.com/earendil-works/pi/issues/4752)).
- Fixed extension `ctx.abort()` during tool-call preflight to stop later confirmations and restore queued interactive input like Escape ([#4276](https://github.com/earendil-works/pi/issues/4276)).
- Fixed AgentSession retry, compaction, and event settlement to use the awaited agent lifecycle instead of a separate event queue, and added `willRetry` to `agent_end` session events.
- Fixed forked session runtime state to keep the active session id aligned with the fork target ([#4799](https://github.com/earendil-works/pi-mono/pull/4799) by [@Perlence](https://github.com/Perlence)).
- Fixed the subagent extension's parallel mode to return useful per-task output and failed-task diagnostics to the parent model instead of 100-character previews ([#4710](https://github.com/earendil-works/pi/issues/4710)).
- Fixed Windows local bash execution to hide helper console windows when launched from background SDK processes ([#4699](https://github.com/earendil-works/pi/issues/4699)).
- Fixed managed npm extension folders to set cloud-sync ignore metadata where supported ([#4763](https://github.com/earendil-works/pi/issues/4763)).
- Fixed HTTP idle timeout configuration so long-running provider streams can avoid premature idle disconnects ([#4759](https://github.com/earendil-works/pi-mono/pull/4759) by [@mitsuhiko](https://github.com/mitsuhiko)).
- Fixed default system prompt boundaries to use explicit XML tags for clearer file separation ([#4709](https://github.com/earendil-works/pi-mono/pull/4709) by [@herrnel](https://github.com/herrnel)).
- Fixed HTML share/export sidebar clicks for shared tool entries to scroll to the rendered tool call ([#4664](https://github.com/earendil-works/pi-mono/pull/4664) by [@yzhg1983](https://github.com/yzhg1983)).
- Fixed theme palettes to set explicit text colors and avoid terminal-default color drift.
- Fixed truecolor detection to align terminal image rendering and interactive theme decisions.
- Fixed loader indicator startup inherited from `@earendil-works/pi-tui` so initialization cannot run before frames are available.
- Fixed OpenAI-compatible default output token requests inherited from `@earendil-works/pi-ai` to avoid reserving impossible context windows on servers such as vLLM ([#4675](https://github.com/earendil-works/pi/issues/4675)).
- Fixed OpenAI prompt cache keys inherited from `@earendil-works/pi-ai` to stay within the 64-character provider limit ([#4720](https://github.com/earendil-works/pi/issues/4720)).
- Fixed Windows npm-family package commands for fnm-managed Node.js installs that expose both extensionless Unix scripts and `.cmd` shims ([#4793](https://github.com/earendil-works/pi/issues/4793)).

## [0.75.3] - 2026-05-18

### Fixed

- Fixed undici 8 HTTP/2 destroyed-session races crashing the Node CLI by preserving the previous HTTP/1.1-only fetch dispatcher behavior ([#4681](https://github.com/earendil-works/pi/issues/4681)).

## [0.75.2] - 2026-05-18

### Fixed

- Fixed Bun-compiled release binaries failing to start when Bun's built-in undici shim lacks npm undici's `install` export ([#4661](https://github.com/earendil-works/pi-mono/pull/4661) by [@dmasiero](https://github.com/dmasiero)).
- Fixed Xiaomi MiMo generated model metadata to replay assistant tool-call messages with `reasoning_content` for thinking-mode multi-turn requests, inherited from `@earendil-works/pi-ai` ([#4678](https://github.com/earendil-works/pi/issues/4678)).
- Fixed Windows external editor handoff so vim/nvim can receive input after opening from the TUI ([#4612](https://github.com/earendil-works/pi/issues/4612)).
- Fixed Windows npm self-updates to move loaded native dependency packages out of the active install before reinstalling pi ([#4157](https://github.com/earendil-works/pi/issues/4157)).
- Fixed `pi update --self` detection for pnpm v11 global installs whose package path resolves through the pnpm store ([#4647](https://github.com/earendil-works/pi/issues/4647)).
- Fixed Windows pnpm self-updates to resolve pnpm command shims and run through pnpm instead of requiring manual updates ([#4157](https://github.com/earendil-works/pi/issues/4157)).
- Fixed Windows npm-family command execution to use cross-spawn instead of parsing `.cmd` shim internals ([#4665](https://github.com/earendil-works/pi/issues/4665)).

## [0.75.1] - 2026-05-18

### Fixed

- Fixed config selectors to scale their visible row count to terminal height ([#4243](https://github.com/earendil-works/pi-mono/pull/4243) by [@samjonester](https://github.com/samjonester)).
- Fixed Anthropic-compatible API-key requests to ignore unrelated `ANTHROPIC_AUTH_TOKEN` environment values, avoiding invalid bearer credentials for providers such as Xiaomi MiMo inherited from `@earendil-works/pi-ai` ([#4342](https://github.com/earendil-works/pi/issues/4342)).
- Fixed Amazon Bedrock message conversion to skip unknown content blocks instead of failing the stream, inherited from `@earendil-works/pi-ai` ([#4223](https://github.com/earendil-works/pi/issues/4223)).
- Fixed Azure OpenAI Responses and OpenAI Responses error formatting to prefix HTTP status codes onto `errorMessage`, so transient 5xx and 429 errors are correctly matched by the agent-level auto-retry classifier inherited from `@earendil-works/pi-ai` ([#4232](https://github.com/earendil-works/pi/issues/4232)).
- Fixed OpenCode Go Kimi reasoning replay by normalizing streamed `reasoning` fields back to `reasoning_content` for OpenCode Go only, inherited from `@earendil-works/pi-ai` ([#4251](https://github.com/earendil-works/pi/issues/4251)).
- Fixed Xiaomi MiMo model metadata to use the OpenAI-compatible endpoints and `openai-completions` API, restoring multi-turn thinking/tool-call sessions inherited from `@earendil-works/pi-ai` ([#4505](https://github.com/earendil-works/pi/issues/4505)).
- Fixed JSON parse failures for compressed fetch responses under Node 26.0 by installing undici fetch globals alongside pi's global dispatcher ([#4650](https://github.com/earendil-works/pi/issues/4650), [#4652](https://github.com/earendil-works/pi/issues/4652), [#4653](https://github.com/earendil-works/pi/issues/4653)).
- Fixed npm-family package commands on Windows to avoid shell argument splitting when install prefixes contain spaces ([#4623](https://github.com/earendil-works/pi/issues/4623)).

### Removed

- Removed non-working OpenAI Codex fast model variants inherited from `@earendil-works/pi-ai`.

## [0.75.0] - 2026-05-17

### Breaking Changes

- Raised the minimum supported Node.js version to 22.19.0.

### Fixed

- Fixed compaction summary calls to use custom agent stream functions, preserving proxy-backed LLM routing ([#4484](https://github.com/earendil-works/pi/issues/4484)).
- Fixed system prompt and context file boundaries to use explicit XML tags instead of Markdown headings, reducing inconsistent boundary ingestion by models ([#4541](https://github.com/earendil-works/pi-mono/pull/4541) by [@herrnel](https://github.com/herrnel)).
- Fixed OpenAI Codex generated model metadata to use the current upstream model list inherited from `@earendil-works/pi-ai` ([#4603](https://github.com/earendil-works/pi-mono/pull/4603) by [@mattiacerutti](https://github.com/mattiacerutti)).
- Fixed GitHub Copilot GPT model thinking metadata inherited from `@earendil-works/pi-ai` to map unsupported minimal thinking to low ([#4622](https://github.com/earendil-works/pi-mono/pull/4622) by [@mattiacerutti](https://github.com/mattiacerutti)).
- Fixed user-scoped npm pi packages to install under `~/.pi/agent/npm/` instead of npm's global package root, avoiding permission errors with system-managed Node installs ([#4587](https://github.com/earendil-works/pi/issues/4587)).
- Fixed Mistral requests failing after the global fetch proxy/timeout workaround by removing the custom fetch override and using undici 8 dispatcher support instead ([#4619](https://github.com/earendil-works/pi/issues/4619)).
- Fixed default output token requests for models whose advertised output limit is effectively their full context window, avoiding impossible provider requests inherited from `@earendil-works/pi-ai` ([#4614](https://github.com/earendil-works/pi/issues/4614)).

## [0.74.1] - 2026-05-16

### New Features

- **Image generation support** - Added image generation APIs, generated image model metadata, and built-in OpenRouter image generation support inherited from `@earendil-works/pi-ai`.
- **Together AI provider** - Added Together AI as a built-in provider with `/login` API-key auth, default model resolution, and setup docs. See [README.md#providers--models](README.md#providers--models) and [docs/providers.md](docs/providers.md).
- **Windows ARM64 standalone binaries** - Added standalone release artifacts for Windows ARM64.
- **Improved terminal and markdown rendering** - Added markdown list indentation, task-list checkbox rendering, large markdown robustness, and inline image placement fixes inherited from `@earendil-works/pi-tui`.

### Added

- Added image generation support from `@earendil-works/pi-ai`, including image generation APIs, image model metadata, and built-in OpenRouter image generation support ([#3887](https://github.com/earendil-works/pi-mono/pull/3887) by [@cristinaponcela](https://github.com/cristinaponcela)).
- Added Together AI to built-in provider setup, `/login` API-key auth, and default model resolution ([#3624](https://github.com/earendil-works/pi-mono/pull/3624) by [@Nutlope](https://github.com/Nutlope)).
- Added Windows ARM64 standalone binary release artifacts ([#4458](https://github.com/earendil-works/pi/pull/4458) by [@brianmichel](https://github.com/brianmichel)).

### Fixed

- Fixed Node 26 OpenAI-compatible streams timing out after five idle minutes by routing global fetch through pi's undici dispatcher ([#4519](https://github.com/earendil-works/pi/issues/4519)).
- Fixed pnpm global package installs by resolving the global package root from pnpm's layout.
- Fixed macOS clipboard access errors under sandboxed pasteboard denial so they do not abort the process ([#4492](https://github.com/earendil-works/pi/issues/4492)).
- Fixed the scoped model startup hint to show the configured model-cycle keybinding ([#4508](https://github.com/earendil-works/pi/issues/4508)).
- Fixed resource path display to disambiguate package/resource names that collide across package locations.
- Fixed `fd` auto-download on macOS x86_64 by pinning the last release that ships an Intel macOS binary ([#4559](https://github.com/earendil-works/pi/issues/4559)).
- Fixed skill diagnostics to stop warning when a skill name differs from its parent directory ([#4534](https://github.com/earendil-works/pi/issues/4534)).
- Fixed prompt template argument parsing to split unquoted multiline input on newlines ([#4553](https://github.com/earendil-works/pi/issues/4553)).
- Fixed `--resume` session listing to cap in-flight session metadata loads and avoid OOM on large session histories ([#4583](https://github.com/earendil-works/pi/issues/4583)).
- Fixed interactive error messages to render with trailing spacing so reload errors do not run into resource listings ([#4510](https://github.com/earendil-works/pi/issues/4510)).
- Fixed `.agents` package provenance metadata to survive package-manager scans.
- Fixed nested code fences in the Termux setup documentation so the example AGENTS.md renders correctly ([#4503](https://github.com/earendil-works/pi/issues/4503)).
- Fixed tool output expansion while extension confirmation dialogs are focused ([#4429](https://github.com/earendil-works/pi/issues/4429)).
- Fixed auto-retry for Anthropic streams that end before `message_stop` ([#4433](https://github.com/earendil-works/pi/issues/4433)).
- Fixed compaction summary calls to clamp requested output tokens to model limits.
- Fixed uncaught interactive-mode exceptions to restore the terminal before exiting ([#4426](https://github.com/earendil-works/pi-mono/pull/4426) by [@ofa1](https://github.com/ofa1)).
- Fixed ANSI stripping to match `strip-ansi` behavior after dependency removal.
- Fixed UUIDv7 sequence generation shared by session IDs after dependency removal.
- Fixed OpenRouter cached-token usage accounting, Fireworks caching compatibility, and OpenAI Codex WebSocket proxy handling inherited from `@earendil-works/pi-ai`.
- Fixed markdown list wrapping, task-list checkboxes, large markdown rendering, WezTerm Kitty keyboard escape handling, and short-viewport inline image placement inherited from `@earendil-works/pi-tui`.
- Fixed theme sharing across package scopes so extensions do not crash with `Theme not initialized` ([#4333](https://github.com/earendil-works/pi/issues/4333)).
- Fixed keybinding hints to show Option instead of Alt on macOS ([#4289](https://github.com/earendil-works/pi/issues/4289)).
- Fixed the interactive update notification to render the changelog as an OSC 8 hyperlink when the terminal supports hyperlinks ([#4280](https://github.com/earendil-works/pi/issues/4280)).

## [0.74.0] - 2026-05-07

### Changed

- Updated repository links and package references for the move to `earendil-works/pi-mono` and `@earendil-works/*` package scopes.

## [0.73.1] - 2026-05-07

### New Features

- **Self-update support for the npm scope migration**: `pi update --self` now supports the upcoming package rename from `@mariozechner/pi-coding-agent` to `@earendil-works/pi-coding-agent`. After the new package is published, existing global installs can update through the normal self-update flow; pi will uninstall the old global package and install the package name returned by the version check endpoint.
- **Interactive OAuth login selection**: OAuth providers can now present multiple login choices in `/login`, enabling provider-specific interactive authentication flows. See [Providers](docs/providers.md).
- **JSONC-style `models.json` parsing**: `models.json` now allows comments and trailing commas, making custom provider and model configuration easier to maintain. See [Providers](docs/providers.md) and [Custom Providers](docs/custom-provider.md).

### Added

- Added interactive login selection support so OAuth providers can present multiple login choices ([#4190](https://github.com/earendil-works/pi-mono/pull/4190) by [@mitsuhiko](https://github.com/mitsuhiko)).

### Changed

- Changed `pi update --self` to honor the active package name returned by the Pi version check endpoint, defaulting to the current package when omitted and uninstalling the old global package before installing a renamed package.
- Changed extension loading to use upstream `jiti` 2.7 instead of the `@mariozechner/jiti` fork ([#4244](https://github.com/earendil-works/pi-mono/pull/4244) by [@pi0](https://github.com/pi0)).
- Changed `models.json` parsing to allow comments and trailing commas ([#4162](https://github.com/earendil-works/pi-mono/pull/4162) by [@julien-c](https://github.com/julien-c)).

### Fixed

- Fixed `pi -p` treating prompts that start with YAML frontmatter as extension flags instead of user messages ([#4163](https://github.com/badlogic/pi-mono/issues/4163)).
- Fixed pending tool results not updating in the live TUI after toggling thinking block visibility while the tool is running ([#4167](https://github.com/badlogic/pi-mono/issues/4167)).
- Fixed `/copy` reporting success on Linux without writing the clipboard on Wayland-only compositors (Hyprland, Niri, ...) by skipping the X11-only native addon on Linux and routing through `wl-copy`/`xclip`/`xsel` instead ([#4177](https://github.com/badlogic/pi-mono/issues/4177)).
- Fixed HTML session exports to strip skill wrapper XML from rendered user messages ([#4234](https://github.com/earendil-works/pi-mono/pull/4234) by [@aliou](https://github.com/aliou)).
- Fixed OpenAI-compatible chat completion streams that interleave content and tool-call deltas in the same choice.
- Fixed OpenAI Codex OAuth refresh failures writing directly to stderr while the TUI is active ([#4141](https://github.com/badlogic/pi-mono/issues/4141)).
- Fixed OpenAI Codex Responses requests to send a non-empty system prompt ([#4184](https://github.com/earendil-works/pi-mono/issues/4184)).
- Fixed Kimi For Coding model resolution for the Kimi K2 P6 alias ([#4218](https://github.com/earendil-works/pi-mono/issues/4218)).
- Fixed Kitty inline image redraws to stay within TUI-owned terminal regions and avoid writing below the active viewport.
- Fixed Kitty inline image rendering by letting the terminal allocate image ids and bounding parsed image ids to valid values.
- Fixed inline image capability detection to disable inline images in cmux terminals.

## [0.73.0] - 2026-05-04

### New Features

- **Xiaomi MiMo API billing and regional Token Plan providers** - `xiaomi` now uses API billing, with separate `xiaomi-token-plan-{cn,ams,sgp}` providers. See [docs/providers.md#api-keys](docs/providers.md#api-keys) and [README.md#providers--models](README.md#providers--models). ([#4112](https://github.com/badlogic/pi-mono/pull/4112) by [@Phoen1xCode](https://github.com/Phoen1xCode))
- **Incremental bash output streaming** - Bash tool output now appears while commands run instead of only after completion. ([#4145](https://github.com/badlogic/pi-mono/issues/4145))
- **Compact read rendering** - Interactive `read` output for Pi docs, context files, and skills is collapsed by default and shows selected line ranges.

### Breaking Changes

- Switched the built-in `xiaomi` provider from Token Plan AMS to Xiaomi's API billing endpoint, and renamed its `/login` display from "Xiaomi MiMo Token Plan" to "Xiaomi MiMo". `XIAOMI_API_KEY` now refers to the API billing key from [platform.xiaomimimo.com](https://platform.xiaomimimo.com). Users on Token Plan should switch to the appropriate `xiaomi-token-plan-*` provider and set the corresponding env var ([#4112](https://github.com/badlogic/pi-mono/pull/4112) by [@Phoen1xCode](https://github.com/Phoen1xCode)).

### Added

- Added three Xiaomi MiMo Token Plan regional providers visible in `/login`: `xiaomi-token-plan-cn` (`XIAOMI_TOKEN_PLAN_CN_API_KEY`), `xiaomi-token-plan-ams` (`XIAOMI_TOKEN_PLAN_AMS_API_KEY`), `xiaomi-token-plan-sgp` (`XIAOMI_TOKEN_PLAN_SGP_API_KEY`). Each defaults to `mimo-v2.5-pro` ([#4112](https://github.com/badlogic/pi-mono/pull/4112) by [@Phoen1xCode](https://github.com/Phoen1xCode)).

### Changed

- Changed `read` tool rendering to collapse Pi documentation, AGENTS/CLAUDE context files, and `SKILL.md` contents by default in interactive output.

### Fixed

- Fixed generated OpenAI-compatible model metadata for Qwen 3.5/3.6 and MiniMax M2.7, so those models work through the built-in provider catalog ([#4110](https://github.com/badlogic/pi-mono/pull/4110) by [@jsynowiec](https://github.com/jsynowiec)).
- Fixed Bedrock Claude Opus 4.7 `xhigh` thinking requests by preserving the provider's native effort value.
- Fixed OpenAI Codex WebSocket transport to fall back to SSE when setup fails before streaming starts, and surface transport diagnostics in the assistant message ([#4133](https://github.com/badlogic/pi-mono/issues/4133)).
- Fixed OpenAI Codex WebSocket transport keeping `--print` and JSON mode processes alive after the response by closing cached WebSocket sessions during session shutdown ([#4103](https://github.com/badlogic/pi-mono/issues/4103)).
- Fixed compact `read` tool calls to render directly and include selected line ranges in interactive output.
- Fixed interactive sessions to exit when terminal input is lost instead of continuing in a broken state.
- Fixed bash tool output to stream incrementally while commands run instead of waiting for command completion ([#4145](https://github.com/badlogic/pi-mono/issues/4145)).
- Fixed selector and autocomplete fuzzy ranking to prioritize exact matches.

## [0.72.1] - 2026-05-02

## [0.72.0] - 2026-05-01

### New Features

- **Xiaomi MiMo Token Plan provider** - New Anthropic-compatible provider with `XIAOMI_API_KEY` auth, default model (`mimo-v2.5-pro`), and `/login` display. See [docs/providers.md](docs/providers.md). ([#4005](https://github.com/badlogic/pi-mono/pull/4005) by [@Phoen1xCode](https://github.com/Phoen1xCode)).
- **Model thinking level metadata** - Models can now declare which thinking levels they support via `thinkingLevelMap`, replacing the old `reasoningEffortMap`. See [docs/models.md#thinking-level-map](docs/models.md#thinking-level-map) and [docs/custom-provider.md](docs/custom-provider.md). ([#3208](https://github.com/badlogic/pi-mono/issues/3208)).
- **Custom provider base URL overrides** - `pi.registerProvider()` now respects per-model `baseUrl` settings. See [docs/custom-provider.md](docs/custom-provider.md). ([#4063](https://github.com/badlogic/pi-mono/issues/4063)).
- **Post-turn stop callback** - Agent loop can now exit gracefully after a completed turn via `shouldStopAfterTurn`. See [`packages/agent/README.md`](https://github.com/badlogic/pi-mono/blob/main/packages/agent/README.md).
- **Self-update detection fix** - `pi` now correctly identifies and applies available updates. ([#3942](https://github.com/badlogic/pi-mono/issues/3942), [#3980](https://github.com/badlogic/pi-mono/issues/3980), [#3922](https://github.com/badlogic/pi-mono/issues/3922)).

### Breaking Changes

- Replaced `compat.reasoningEffortMap` in `models.json` and `pi.registerProvider()` model definitions with model-level `thinkingLevelMap` ([#3208](https://github.com/badlogic/pi-mono/issues/3208)). Migration: move old mappings from `compat.reasoningEffortMap` to `thinkingLevelMap`. Use string values for provider-specific thinking values and `null` for unsupported pi levels that should be hidden and skipped by cycling. See `docs/models.md#thinking-level-map` and `docs/custom-provider.md`.

### Added

- Added Xiaomi MiMo Token Plan provider support with `XIAOMI_API_KEY`, default model resolution, `/login` display support, and provider documentation ([#4005](https://github.com/badlogic/pi-mono/pull/4005) by [@Phoen1xCode](https://github.com/Phoen1xCode)).
- Added model-level `thinkingLevelMap` support in `models.json` and `pi.registerProvider()`, allowing models to expose only the thinking levels they actually support ([#3208](https://github.com/badlogic/pi-mono/issues/3208)).
- Added `shouldStopAfterTurn` agent loop callback for post-turn stop control, inherited from `@mariozechner/pi-agent-core`. See [`packages/agent/README.md`](https://github.com/badlogic/pi-mono/blob/main/packages/agent/README.md).

### Fixed

- Fixed the default transport setting to use `auto`, allowing OpenAI Codex to use cached WebSocket context when available ([#4083](https://github.com/badlogic/pi-mono/issues/4083)).
- Fixed `pi.registerProvider()` to honor per-model `baseUrl` overrides ([#4063](https://github.com/badlogic/pi-mono/issues/4063)).
- Fixed self-update detection so `pi` correctly identifies when a newer version is available and applies updates ([#3942](https://github.com/badlogic/pi-mono/issues/3942), [#3980](https://github.com/badlogic/pi-mono/issues/3980), [#3922](https://github.com/badlogic/pi-mono/issues/3922)).

## [0.71.1] - 2026-05-01

### Added

- Added `websocket-cached` to the transport setting options for the OpenAI Codex provider used with ChatGPT subscription auth. This keeps the same WebSocket open for a session and, after the first request, sends only the new conversation items instead of resending the full chat history when possible.

## [0.71.0] - 2026-04-30

### Breaking Changes

- Removed built-in Google Gemini CLI and Google Antigravity support. Existing configurations using those providers must switch to another supported provider.

### New Features

- Cloudflare AI Gateway provider support with `CLOUDFLARE_API_KEY`/`CLOUDFLARE_ACCOUNT_ID`/`CLOUDFLARE_GATEWAY_ID`, default model resolution, and `/login` display. See [docs/providers.md#cloudflare-ai-gateway](docs/providers.md#cloudflare-ai-gateway). ([#3856](https://github.com/badlogic/pi-mono/pull/3856) by [@mchenco](https://github.com/mchenco)).
- Moonshot AI provider support with `MOONSHOT_API_KEY`, default model resolution, and `/login` display.
- Mistral Medium 3.5 built-in model support. See [docs/providers.md#api-keys](docs/providers.md#api-keys). ([#4009](https://github.com/badlogic/pi-mono/pull/4009) by [@technocidal](https://github.com/technocidal)).
- Extension APIs can replace finalized `message_end` messages, wrap custom editor factories via `ctx.ui.getEditorComponent()`, and observe thinking level changes. See [docs/extensions.md#message_start--message_update--message_end](docs/extensions.md#message_start--message_update--message_end), [docs/extensions.md#widgets-status-and-footer](docs/extensions.md#widgets-status-and-footer), and [docs/extensions.md#thinking_level_select](docs/extensions.md#thinking_level_select).
- `PI_CODING_AGENT_SESSION_DIR` configures session storage from the environment. See [docs/usage.md#environment-variables](docs/usage.md#environment-variables).

### Added

- Added Cloudflare AI Gateway as a built-in provider with `CLOUDFLARE_API_KEY`/`CLOUDFLARE_ACCOUNT_ID`/`CLOUDFLARE_GATEWAY_ID` setup, default model resolution, `/login` display support, and provider documentation ([#3856](https://github.com/badlogic/pi-mono/pull/3856) by [@mchenco](https://github.com/mchenco)).
- Added Moonshot AI as a built-in provider with `MOONSHOT_API_KEY` setup, default model resolution, and `/login` display support.
- Added Mistral Medium 3.5 built-in model support via `@mariozechner/pi-ai` ([#4009](https://github.com/badlogic/pi-mono/pull/4009) by [@technocidal](https://github.com/technocidal)).
- Added routed OpenAI-compatible response model metadata in assistant messages, so providers such as OpenRouter can expose the concrete model used ([#3968](https://github.com/badlogic/pi-mono/pull/3968) by [@purrgrammer](https://github.com/purrgrammer)).
- Added `PI_CODING_AGENT_SESSION_DIR` as an environment equivalent to `--session-dir` ([#4027](https://github.com/badlogic/pi-mono/issues/4027)).
- Added `message_end` extension result support for replacing finalized messages, enabling extensions to override assistant usage cost ([#3982](https://github.com/badlogic/pi-mono/issues/3982)).
- Added top-level `name` support to `pi.registerProvider()` so extension-registered providers can show a friendly name in `/login` ([#3956](https://github.com/badlogic/pi-mono/issues/3956)).
- Added `ctx.ui.getEditorComponent()` so extensions can wrap the currently configured custom editor factory ([#3935](https://github.com/badlogic/pi-mono/issues/3935)).
- Added a `thinking_level_select` extension event for observing thinking level changes ([#3888](https://github.com/badlogic/pi-mono/issues/3888)).

### Fixed

- Fixed WSL clipboard image paste by passing the PowerShell save path directly instead of through a custom environment variable ([#2469](https://github.com/badlogic/pi-mono/issues/2469)).
- Fixed Google Vertex Gemini 3 tool call replay for unsigned tool calls ([#4032](https://github.com/badlogic/pi-mono/issues/4032)).
- Fixed blocked `edit` tool results rendering the rejection reason twice after interactive extension confirmation ([#3830](https://github.com/badlogic/pi-mono/issues/3830)).
- Fixed extension-triggered thinking level changes refreshing the interactive editor border immediately ([#3888](https://github.com/badlogic/pi-mono/issues/3888)).
- Fixed the coding-agent README See Also link to point at `@mariozechner/pi-agent-core` ([#4023](https://github.com/badlogic/pi-mono/issues/4023)).
- Fixed `grep` and `find` tool argument injection for flag-like search patterns ([#4018](https://github.com/badlogic/pi-mono/issues/4018)).
- Fixed PowerShell shell command output on Windows by only spawning detached processes on Unix ([#4013](https://github.com/badlogic/pi-mono/pull/4013) by [@picasso250](https://github.com/picasso250)).
- Fixed Bun package manager `node_modules` discovery when `npmCommand` is configured to use Bun ([#3998](https://github.com/badlogic/pi-mono/pull/3998) by [@thirtythreeforty](https://github.com/thirtythreeforty)).
- Fixed edit and edit-preview access failures to report filesystem errors correctly ([#3955](https://github.com/badlogic/pi-mono/pull/3955) by [@rwachtler](https://github.com/rwachtler)).
- Fixed `ProcessTerminal` sizing to use `COLUMNS` and `LINES` before falling back to 80x24 ([#4004](https://github.com/badlogic/pi-mono/issues/4004)).
- Updated `@anthropic-ai/sdk` to clear GHSA-p7fg-763f-g4gf audit findings ([#3992](https://github.com/badlogic/pi-mono/issues/3992)).
- Updated `@mariozechner/clipboard` to an attested release so package managers with trust policies do not reject installs ([#3946](https://github.com/badlogic/pi-mono/issues/3946)).
- Fixed project context discovery to load `AGENTS.MD` files in addition to `AGENTS.md` ([#3949](https://github.com/badlogic/pi-mono/issues/3949)).
- Fixed `/handoff` to use compacted session context instead of pre-compaction raw messages ([#3945](https://github.com/badlogic/pi-mono/issues/3945)).
- Fixed DeepSeek V4 Flash `xhigh` thinking support so requests map to DeepSeek's `max` reasoning effort ([#3944](https://github.com/badlogic/pi-mono/issues/3944)).
- Fixed Anthropic streams that end before `message_stop` to be treated as errors instead of successful partial responses ([#3936](https://github.com/badlogic/pi-mono/issues/3936)).
- Fixed generated OpenAI-compatible DeepSeek V4 reasoning compatibility outside the direct DeepSeek provider ([#3940](https://github.com/badlogic/pi-mono/issues/3940)).
- Fixed idle follow-up submission to clear the editor like normal message submission ([#3926](https://github.com/badlogic/pi-mono/issues/3926)).
- Fixed editor rendering artifacts for Thai Sara Am and Lao AM vowel characters ([#3904](https://github.com/badlogic/pi-mono/issues/3904)).
- Fixed DeepSeek V4 Flash and V4 Pro pricing metadata to match current official rates ([#3910](https://github.com/badlogic/pi-mono/issues/3910)).
- Updated the sandbox extension example lockfile to resolve the vulnerable `lodash-es` transitive dependency ([#3901](https://github.com/badlogic/pi-mono/issues/3901)).
- Fixed DeepSeek prompt cache hits to be tracked from OpenAI-compatible usage responses ([#3880](https://github.com/badlogic/pi-mono/issues/3880)).

### Removed

- Removed the discontinued Qwen CLI OAuth custom provider extension example ([#3832](https://github.com/badlogic/pi-mono/pull/3832) by [@4h9fbZ](https://github.com/4h9fbZ)).
- Removed Google Gemini CLI and Google Antigravity built-in login, default model, documentation, and example extension support.

## [0.70.6] - 2026-04-28

### New Features

- Cloudflare Workers AI provider support with `CLOUDFLARE_API_KEY`/`CLOUDFLARE_ACCOUNT_ID` setup. See [docs/providers.md#api-keys](docs/providers.md#api-keys). ([#3851](https://github.com/badlogic/pi-mono/pull/3851) by [@mchenco](https://github.com/mchenco))
- Pi update checks now use `pi.dev` and identify Pi with a `pi/<version>` user agent. See [docs/packages.md](docs/packages.md). ([#3877](https://github.com/badlogic/pi-mono/pull/3877) by [@mitsuhiko](https://github.com/mitsuhiko))

### Added

- Added Cloudflare Workers AI as a built-in provider with `CLOUDFLARE_API_KEY`/`CLOUDFLARE_ACCOUNT_ID` setup, default model resolution, `/login` support, and provider documentation ([#3851](https://github.com/badlogic/pi-mono/pull/3851) by [@mchenco](https://github.com/mchenco)).

### Changed

- Changed Pi version checks to identify Pi with a `pi/<version>` user agent ([#3877](https://github.com/badlogic/pi-mono/pull/3877) by [@mitsuhiko](https://github.com/mitsuhiko)).

### Fixed

- Fixed config selector scroll indicators to show item counts instead of line counts ([#3820](https://github.com/badlogic/pi-mono/pull/3820) by [@aliou](https://github.com/aliou)).
- Fixed exported HTML to escape embedded image data and session metadata, preventing crafted session content from injecting markup ([#3819](https://github.com/badlogic/pi-mono/pull/3819) by [@justinpbarnett](https://github.com/justinpbarnett), [#3883](https://github.com/badlogic/pi-mono/pull/3883) by [@justinpbarnett](https://github.com/justinpbarnett)).
- Fixed Bun-based package manager startup by locating global `node_modules` relative to Bun's install layout ([#3861](https://github.com/badlogic/pi-mono/pull/3861) by [@thirtythreeforty](https://github.com/thirtythreeforty)).
- Fixed Bedrock inference profile capability checks by normalizing profile ARNs to the underlying model name.
- Fixed file discovery to fall back to `fdfind` when `fd` is unavailable.
- Fixed `pi update` to skip self-update reinstalls when the installed version is already current ([#3853](https://github.com/badlogic/pi-mono/issues/3853)).
- Fixed Cloudflare Workers AI attribution headers to honor the install telemetry setting.
- Fixed `pi update --self` detection and execution for Windows package-manager shim installs, including symlinked global package roots, and print the manual fallback command when self-update fails ([#3857](https://github.com/badlogic/pi-mono/issues/3857)).

## [0.70.5] - 2026-04-27

### Fixed

- Fixed HTML export preserving ANSI-renderer trailing padding as extra blank wrapped lines.

## [0.70.4] - 2026-04-27

### Fixed

- Fixed packaged `pi` startup failing because the session selector imported a source-only utility path.

## [0.70.3] - 2026-04-27

### New Features

- `pi update` can now update pi itself in addition to installed pi packages. See [docs/packages.md](docs/packages.md). ([#3680](https://github.com/badlogic/pi-mono/pull/3680) by [@mitsuhiko](https://github.com/mitsuhiko))
- Azure Cognitive Services endpoint support for Azure OpenAI Responses deployments. See [docs/providers.md#api-keys](docs/providers.md#api-keys). ([#3799](https://github.com/badlogic/pi-mono/pull/3799) by [@marcbloech](https://github.com/marcbloech))
- Suppressible Anthropic extra-usage billing warning via `warnings.anthropicExtraUsage` in `/settings`. See [docs/settings.md](docs/settings.md). ([#3808](https://github.com/badlogic/pi-mono/issues/3808))
- Extension-controlled working row visibility via `ctx.ui.setWorkingVisible()`, allowing extensions to hide the built-in loader row and render custom working state. See [docs/extensions.md](docs/extensions.md) and [examples/extensions/border-status-editor.ts](examples/extensions/border-status-editor.ts). ([#3674](https://github.com/badlogic/pi-mono/issues/3674))

### Added

- Added `pi update` support for updating pi itself in addition to installed pi packages ([#3680](https://github.com/badlogic/pi-mono/pull/3680) by [@mitsuhiko](https://github.com/mitsuhiko)).
- Added Azure Cognitive Services endpoint support for Azure OpenAI Responses base URLs ([#3799](https://github.com/badlogic/pi-mono/pull/3799) by [@marcbloech](https://github.com/marcbloech)).
- Added `warnings.anthropicExtraUsage` and a `/settings` warnings submenu to suppress the Anthropic extra usage billing warning ([#3808](https://github.com/badlogic/pi-mono/issues/3808))
- Added `ctx.ui.setWorkingVisible()` so extensions can hide the built-in interactive working loader row without reserving layout space, plus a border-status editor example that moves working state into a custom editor border ([#3674](https://github.com/badlogic/pi-mono/issues/3674))

### Fixed

- Fixed duplicate printable characters from Kitty keyboard protocol CSI-u plus raw character input on layouts such as Italian ([#3780](https://github.com/badlogic/pi-mono/issues/3780)).
- Fixed API-key environment discovery and Bun startup to fall back to `/proc/self/environ` when Bun's sandbox leaves `process.env` empty ([#3801](https://github.com/badlogic/pi-mono/pull/3801) by [@mdsjip](https://github.com/mdsjip)).
- Fixed Bun sandboxed package-manager commands when `process.env` is empty ([#3807](https://github.com/badlogic/pi-mono/pull/3807) by [@mdsjip](https://github.com/mdsjip)).
- Fixed symlinked packages, resources, skills, and sessions being duplicated in selectors and loaders ([#3818](https://github.com/badlogic/pi-mono/pull/3818) by [@aliou](https://github.com/aliou)).
- Fixed Bedrock prompt-caching and adaptive-thinking capability checks for inference profile ARNs ([#3527](https://github.com/badlogic/pi-mono/pull/3527) by [@anirudhmarc](https://github.com/anirudhmarc)).
- Fixed OpenAI Codex Responses default verbosity to `low` when no verbosity is specified.
- Stopped sending empty `tools` arrays to providers that reject them when tools are disabled ([#3650](https://github.com/badlogic/pi-mono/pull/3650) by [@HQidea](https://github.com/HQidea)).
- Fixed Anthropic SSE parsing to ignore unknown proxy events such as OpenAI-style `done` terminators ([#3708](https://github.com/badlogic/pi-mono/issues/3708)).
- Fixed provider registration with override-only `models.json` entries to preserve built-in model lists ([#3651](https://github.com/badlogic/pi-mono/issues/3651)).
- Fixed `/login` to show auth supplied by `models.json` provider definitions.
- Fixed HTML export whitespace around extension-rendered tool output and expandable output hints.
- Fixed bash executor temp output streams leaking file descriptors when output was truncated by line count ([#3786](https://github.com/badlogic/pi-mono/issues/3786))
- Fixed extension `pi.setSessionName()` updates to refresh the interactive terminal title immediately ([#3686](https://github.com/badlogic/pi-mono/issues/3686))
- Fixed `/tree` cancellation via `session_before_tree` leaving the session stuck in compaction state ([#3688](https://github.com/badlogic/pi-mono/issues/3688))
- Fixed Escape interrupt handling when extensions hide the built-in working loader row ([#3674](https://github.com/badlogic/pi-mono/issues/3674))
- Fixed coding-agent test expectations for current default models and missing-auth guidance.
- Fixed long local-LLM SSE streams aborting at 5 minutes with `UND_ERR_BODY_TIMEOUT` by disabling undici `bodyTimeout`/`headersTimeout` on the global dispatcher; provider SDKs continue to enforce their own deadlines via `retry.provider.timeoutMs` ([#3715](https://github.com/badlogic/pi-mono/issues/3715))

## [0.70.2] - 2026-04-24

### Fixed

- Fixed provider retry/timeout forwarding to omit undefined provider request controls, avoiding downstream SDK validation errors such as `timeout must be an integer` when `retry.provider.timeoutMs` is not configured ([#3627](https://github.com/badlogic/pi-mono/issues/3627))

## [0.70.1] - 2026-04-24

### New Features

- DeepSeek provider support with V4 Flash/Pro models and `DEEPSEEK_API_KEY` authentication. See [README.md#providers--models](README.md#providers--models) and [docs/providers.md#api-keys](docs/providers.md#api-keys).
- Provider request timeout/retry controls via `retry.provider.{timeoutMs,maxRetries,maxRetryDelayMs}`, useful for long-running local inference and provider SDK retry behavior. See [docs/settings.md#retry](docs/settings.md#retry). ([#3627](https://github.com/badlogic/pi-mono/issues/3627))

### Added

- Added DeepSeek to built-in provider setup, default model resolution, and provider documentation.

### Fixed

- Fixed `/copy` to avoid unbounded OSC 52 writes and clipboard races that could break terminal rendering or panic the native clipboard addon ([#3639](https://github.com/badlogic/pi-mono/issues/3639))
- Fixed extension flag docs to show `pi.getFlag()` using registered flag names without the CLI `--` prefix ([#3614](https://github.com/badlogic/pi-mono/issues/3614))
- Fixed provider retry/timeout settings wiring by adding `retry.provider.{timeoutMs,maxRetries,maxRetryDelayMs}`, migrating legacy `retry.maxDelayMs`, and forwarding provider controls into `streamSimple` request options ([#3627](https://github.com/badlogic/pi-mono/issues/3627))
- Fixed Windows git package installs to bypass `cmd.exe` for native git commands, so install paths containing spaces no longer break `pi install git:...` with `fatal: Too many arguments` ([#3642](https://github.com/badlogic/pi-mono/issues/3642))
- Fixed DeepSeek V4 session replay 400 errors by sending DeepSeek-compatible thinking controls and replayed assistant `reasoning_content` fields ([#3636](https://github.com/badlogic/pi-mono/issues/3636))
- Fixed GPT-5.5 generated context window metadata to use the observed 272k limit.
- Fixed CSI-u Ctrl+letter decoding inside bracketed paste, so pasted modified-key escape sequences no longer become literal editor text ([#3623](https://github.com/badlogic/pi-mono/pull/3623) by [@Exrun94](https://github.com/Exrun94))

## [0.70.0] - 2026-04-23

### New Features

- Searchable auth provider login flow: the `/login` provider selector now supports fuzzy search/filtering, making it faster to find providers when many are configured. See [docs/providers.md](docs/providers.md). ([#3572](https://github.com/badlogic/pi-mono/pull/3572) by [@mitsuhiko](https://github.com/mitsuhiko))
- GPT-5.5 Codex support: `openai-codex/gpt-5.5` is available as a model option, including `xhigh` reasoning support and corrected priority-tier pricing.
- Terminal progress indicators are now opt-in: OSC 9;4 progress reporting during streaming/compaction is off by default and can be toggled via `terminal.showTerminalProgress` in `/settings` ([#3588](https://github.com/badlogic/pi-mono/issues/3588))
- `--no-builtin-tools` / `createAgentSession({ noTools: "builtin" })` now correctly disables only built-in tools while keeping extension tools active. See [docs/extensions.md](docs/extensions.md) and [README.md](README.md) ([#3592](https://github.com/badlogic/pi-mono/issues/3592))

### Breaking Changes

- Disabled OSC 9;4 terminal progress indicators by default. Set `terminal.showTerminalProgress` to `true` in `/settings` to re-enable ([#3588](https://github.com/badlogic/pi-mono/issues/3588))

### Added

- Added searchable auth provider login flow with fuzzy filtering in the provider selector ([#3572](https://github.com/badlogic/pi-mono/pull/3572) by [@mitsuhiko](https://github.com/mitsuhiko))
- Added GPT-5.5 Codex model
- Added auth source labels in `/login` so provider entries can show when auth comes from `--api-key`, an environment variable, or custom provider fallback without exposing secrets.

### Changed

- Updated default model selection across providers to current recommended models.
- Improved stale extension context errors after session replacement or reload to tell extension authors to avoid captured `pi`/command `ctx` and use `withSession` for post-replacement work.

### Fixed

- Fixed `/model` selector cancellation to request render instead of incorrectly triggering login selector.
- Changed login, OAuth, and extension selectors for more consistent styling.
- Added Amazon Bedrock setup guidance to `/login` and updated `/model` copy to refer to configured providers instead of only API keys.
- Improved no-model and missing-auth warnings to point users to `/login` for OAuth or API key setup.
- Fixed `/quit` shutdown ordering to stop the TUI before extension UI teardown can repaint, preserving the final rendered frame while still emitting `session_shutdown` before process exit.
- Fixed `SettingsManager.inMemory()` initial settings being lost after reloads triggered by SDK resource loading ([#3616](https://github.com/badlogic/pi-mono/issues/3616))
- Fixed `models.json` provider compatibility to accept `compat.supportsLongCacheRetention`, allowing proxies to opt out of long-retention cache fields when needed while long retention is enabled by default when requested ([#3543](https://github.com/badlogic/pi-mono/issues/3543))
- Fixed `--thinking xhigh` for `openai-codex` `gpt-5.5` so it is no longer downgraded to `high`.
- Fixed git package installs with custom `npmCommand` values such as `pnpm` by avoiding npm-specific production flags in that compatibility path ([#3604](https://github.com/badlogic/pi-mono/issues/3604))
- Fixed first user messages rendering without spacing after existing notices such as compaction summaries or status messages ([#3613](https://github.com/badlogic/pi-mono/issues/3613))
- Fixed the handoff extension example to use the replacement-session context after creating a new session, avoiding stale `ctx` errors when it installs the generated prompt ([#3606](https://github.com/badlogic/pi-mono/issues/3606))
- Fixed session replacement and `/quit` teardown ordering to run host-owned extension UI cleanup synchronously after `session_shutdown` handlers complete but before invalidating the old extension context, preventing stale extension UI from rendering against a disposed session ([#3597](https://github.com/badlogic/pi-mono/pull/3597) by [@vegarsti](https://github.com/vegarsti))
- Fixed crash on `/quit` when an extension registers a custom footer whose `render()` accesses `ctx`, by tearing down extension-provided UI before invalidating the extension runner during shutdown ([#3595](https://github.com/badlogic/pi-mono/issues/3595))
- Fixed auto-retry to treat Bedrock/Smithy HTTP/2 transport failures like `http2 request did not get a response` as transient errors, so the agent retries automatically instead of waiting for a manual nudge ([#3594](https://github.com/badlogic/pi-mono/issues/3594))
- Fixed the CLI/SDK tool-selection split so `--no-builtin-tools` and `createAgentSession({ noTools: "builtin" })` disable only built-in default tools while keeping extension/custom tools enabled, instead of falling through to the same "disable everything" path as `--no-tools` ([#3592](https://github.com/badlogic/pi-mono/issues/3592))
- Fixed remaining hardcoded `pi` / `.pi` branding to route through `APP_NAME` and `CONFIG_DIR_NAME` extension points, so SDK rebrands get consistent naming in `/quit` description, `process.title`, and the project-local extensions directory ([#3583](https://github.com/badlogic/pi-mono/pull/3583) by [@jlaneve](https://github.com/jlaneve))
- Fixed `pi-coding-agent` shipping `uuid@11`, which triggered `npm audit` moderate vulnerability reports for downstream installs; the package now depends on `uuid@14` ([#3577](https://github.com/badlogic/pi-mono/issues/3577))
- Fixed `openai-completions` streamed tool-call assembly to coalesce deltas by stable tool index when OpenAI-compatible gateways mutate tool call IDs mid-stream, preventing malformed Kimi K2.6/OpenCode tool streams from splitting one call into multiple bogus tool calls ([#3576](https://github.com/badlogic/pi-mono/issues/3576))
- Fixed `ctx.ui.setWorkingMessage()` to persist across loader recreation, matching the behavior of `ctx.ui.setWorkingIndicator()` ([#3566](https://github.com/badlogic/pi-mono/issues/3566))
- Fixed coding-agent `fs.watch` error handling for theme and git-footer watchers to retry after transient watcher failures such as `EMFILE`, avoiding startup crashes in large repos ([#3564](https://github.com/badlogic/pi-mono/issues/3564))
- Fixed built-in `kimi-coding` model generation to attach the expected `User-Agent` header so direct Kimi Coding requests use the provider's expected client identity ([#3586](https://github.com/badlogic/pi-mono/issues/3586))
- Fixed extension shortcut conflict diagnostics to display at startup instead of only on reload, so extension authors discover reserved keybinding conflicts immediately rather than discovering them later through user feedback ([#3617](https://github.com/badlogic/pi-mono/issues/3617))
- Fixed `models.json` Anthropic-compatible provider configuration to accept `compat.supportsEagerToolInputStreaming`, allowing proxies that reject per-tool `eager_input_streaming` to use the legacy fine-grained tool streaming beta header instead ([#3575](https://github.com/badlogic/pi-mono/issues/3575))
- Fixed startup banner extension labels to strip trailing `index.js`/`index.ts` suffixes ([#3596](https://github.com/badlogic/pi-mono/pull/3596) by [@aliou](https://github.com/aliou))
- Fixed OSC 9;4 terminal progress updates to stay alive in terminals such as Ghostty during long-running agent work ([#3610](https://github.com/badlogic/pi-mono/issues/3610))
- Fixed OpenAI-compatible completion usage parsing to avoid double-counting reasoning tokens already included in `completion_tokens` ([#3581](https://github.com/badlogic/pi-mono/issues/3581))
- Fixed `openai-responses` compatibility for strict OpenAI-compatible proxies by allowing `models.json` to disable the underscore-containing `session_id` header with `compat.sendSessionIdHeader: false` ([#3579](https://github.com/badlogic/pi-mono/issues/3579))
- Fixed GPT-5.5 Codex capability handling to clamp unsupported minimal reasoning to `low` and apply the model's 2.5x priority service-tier pricing multiplier ([#3618](https://github.com/badlogic/pi-mono/pull/3618) by [@markusylisiurunen](https://github.com/markusylisiurunen))

## [0.69.0] - 2026-04-22

### New Features

- TypeBox 1.x migration for extensions and SDK integrations, including TypeBox-native tool argument validation that now works in eval-restricted runtimes such as Cloudflare Workers. See [docs/extensions.md](docs/extensions.md) and [docs/sdk.md](docs/sdk.md).
- Stacked extension autocomplete providers via `ctx.ui.addAutocompleteProvider(...)`, allowing extensions to layer custom completion logic on top of built-in slash and path completion. See [docs/extensions.md#autocomplete-providers](docs/extensions.md#autocomplete-providers) and [examples/extensions/github-issue-autocomplete.ts](examples/extensions/github-issue-autocomplete.ts).
- Terminating tool results via `terminate: true`, allowing custom tools to end on a final tool call without paying for an automatic follow-up LLM turn. See [docs/extensions.md](docs/extensions.md) and [examples/extensions/structured-output.ts](examples/extensions/structured-output.ts).
- OSC 9;4 terminal progress indicators during agent streaming and compaction for supporting terminals.

### Breaking Changes

- Migrated first-party coding-agent code, SDK/examples/docs, and package metadata from `@sinclair/typebox` 0.34.x to `typebox` 1.x. New extensions, SDK integrations, and pi packages should depend on and import from `typebox`. Legacy extension loading still aliases the root `@sinclair/typebox` package, but `@sinclair/typebox/compiler` is no longer shimmed. This migration also picks up the new `@mariozechner/pi-ai` TypeBox-native validator path, so tool argument validation now works in eval-restricted runtimes such as Cloudflare Workers instead of being skipped ([#3112](https://github.com/badlogic/pi-mono/issues/3112))
- Session-replacement commands now invalidate captured pre-replacement session-bound extension objects after `ctx.newSession()`, `ctx.fork()`, and `ctx.switchSession()`. Old `pi` and command `ctx` references now throw instead of silently targeting the replaced session. Migration: if code needs to keep working in the replacement session after one of those calls, pass `withSession` to that same method and do the post-switch work there. In practice, move post-switch `pi.sendUserMessage()`, `pi.sendMessage()`, and command-ctx/session-manager access into `withSession`, and use only the `ReplacedSessionContext` passed to that callback for session-bound operations. Footguns: `withSession` runs after the old extension instance has already received `session_shutdown`, old cleanup may already have invalidated captured state, captured old `pi` / old command `ctx` are stale, and previously extracted raw objects such as `const sm = ctx.sessionManager` remain the caller's responsibility and must not be reused after the switch.

### Added

- Added support for terminating tool results via `terminate: true`, allowing custom tools to end the current tool batch without an automatic follow-up LLM call, plus a `structured-output.ts` extension example and extension docs showing the pattern ([#3525](https://github.com/badlogic/pi-mono/issues/3525))
- Added OSC 9;4 terminal progress indicators during agent streaming and compaction, so terminals like iTerm2, WezTerm, Windows Terminal, and Kitty show activity in their tab bar
- Added `ctx.ui.addAutocompleteProvider(...)` for stacking extension autocomplete providers on top of the built-in slash/path provider, plus a `github-issue-autocomplete.ts` example and extension docs ([#2983](https://github.com/badlogic/pi-mono/issues/2983))

### Fixed

- Fixed exported session HTML to sanitize markdown link URLs before rendering them into anchor tags, blocking `javascript:`-style payloads while preserving safe links in shared/exported sessions ([#3532](https://github.com/badlogic/pi-mono/issues/3532))
- Fixed `ctx.getSystemPrompt()` inside `before_agent_start` to reflect chained system-prompt changes made by earlier `before_agent_start` handlers, and clarified the extension docs around provider-payload rewrites and what `ctx.getSystemPrompt()` does and does not report ([#3539](https://github.com/badlogic/pi-mono/issues/3539))
- Fixed built-in `google-gemini-cli` model lists and selector entries to include `gemini-3.1-flash-lite-preview`, so Cloud Code Assist users no longer need manual `--model` fallback selection to use it ([#3545](https://github.com/badlogic/pi-mono/issues/3545))
- Fixed extension session-replacement flows so `ctx.newSession()`, `ctx.fork()`, `ctx.switchSession()`, and imported-session replacements fully rebind before post-switch work runs, added `withSession` replacement callbacks with fresh `ReplacedSessionContext` helpers, and make stale pre-replacement `pi` / `ctx` session-bound accesses throw instead of silently targeting the wrong session ([#2860](https://github.com/badlogic/pi-mono/issues/2860))
- Fixed `models.json` built-in provider overrides to accept `headers` without requiring `baseUrl`, so request-header-only overrides now load and apply correctly ([#3538](https://github.com/badlogic/pi-mono/issues/3538))

## [0.68.1] - 2026-04-22

### New Features

- Fireworks provider support with built-in models and `FIREWORKS_API_KEY` auth. See [README.md#providers--models](README.md#providers--models) and [docs/providers.md](docs/providers.md).
- Configurable inline tool image width via `terminal.imageWidthCells` in `/settings`. See [docs/settings.md#terminal--images](docs/settings.md#terminal--images).

### Added

- Added built-in Fireworks provider support, including `FIREWORKS_API_KEY` setup/docs and the default Fireworks model `accounts/fireworks/models/kimi-k2p6` ([#3519](https://github.com/badlogic/pi-mono/issues/3519))

### Fixed

- Fixed interactive inline tool images to honor configurable `terminal.imageWidthCells` via `/settings`, so tool-output images are no longer hard-capped to 60 terminal cells ([#3508](https://github.com/badlogic/pi-mono/issues/3508))
- Fixed `sessionDir` in `settings.json` to expand `~`, so portable session-directory settings no longer require a shell wrapper ([#3514](https://github.com/badlogic/pi-mono/issues/3514))
- Fixed parallel tool-call rows to leave the pending state as soon as each tool is finalized, while still appending persisted tool results in assistant source order ([#3503](https://github.com/badlogic/pi-mono/issues/3503))
- Fixed exported session markdown to render Markdown while showing HTML-like message content such as `<file name="...">...</file>` verbatim, so shared sessions match the TUI instead of letting the browser interpret message text ([#3484](https://github.com/badlogic/pi-mono/issues/3484))
- Fixed exported session HTML to render `grep` and `find` output through their existing TUI renderers and `ls` output through a native template renderer, avoiding missing formatting and spacing artifacts in shared sessions ([#3491](https://github.com/badlogic/pi-mono/pull/3491) by [@aliou](https://github.com/aliou))
- Fixed `@` autocomplete fuzzy search to follow symlinked directories and include symlinked paths in results ([#3507](https://github.com/badlogic/pi-mono/issues/3507))
- Fixed proxied agent streams to preserve the proxy-safe serializable subset of stream options, including session, transport, retry-delay, metadata, header, cache-retention, and thinking-budget settings ([#3512](https://github.com/badlogic/pi-mono/issues/3512))
- Hardened Anthropic streaming against malformed tool-call JSON by owning SSE parsing with defensive JSON repair, replacing the deprecated `fine-grained-tool-streaming` beta header with per-tool `eager_input_streaming`, and updating stale test model references ([#3175](https://github.com/badlogic/pi-mono/issues/3175))
- Fixed Bedrock runtime endpoint resolution to stop pinning built-in regional endpoints over `AWS_REGION` / `AWS_PROFILE`, restoring `us.*` and `eu.*` inference profile support after v0.68.0 while preserving custom VPC/proxy endpoint overrides ([#3481](https://github.com/badlogic/pi-mono/issues/3481), [#3485](https://github.com/badlogic/pi-mono/issues/3485), [#3486](https://github.com/badlogic/pi-mono/issues/3486), [#3487](https://github.com/badlogic/pi-mono/issues/3487), [#3488](https://github.com/badlogic/pi-mono/issues/3488))

## [0.68.0] - 2026-04-20

### New Features

- Configurable streaming working indicator for extensions via `ctx.ui.setWorkingIndicator()`, including animated, static, and hidden indicators. See [docs/tui.md#working-indicator](docs/tui.md#working-indicator), [docs/extensions.md](docs/extensions.md), and [examples/extensions/working-indicator.ts](examples/extensions/working-indicator.ts).
- `before_agent_start` now exposes `systemPromptOptions` (`BuildSystemPromptOptions`) so extensions can inspect the structured system-prompt inputs without re-discovering resources. See [docs/extensions.md#before_agent_start](docs/extensions.md#before_agent_start) and [examples/extensions/prompt-customizer.ts](examples/extensions/prompt-customizer.ts).
- Configurable keybindings for scoped model selector actions and session-tree filter actions. See [docs/keybindings.md](docs/keybindings.md).
- `/clone` duplicates the current active branch into a new session, while extensions can choose whether to fork `before` or `at` an entry via `ctx.fork(..., { position })`. See [README.md](README.md), [docs/extensions.md](docs/extensions.md), and [docs/session.md](docs/session.md).

### Breaking Changes

- Changed SDK and CLI tool selection from cwd-bound built-in tool instances to tool-name allowlists. `createAgentSession({ tools })` now expects `string[]` names such as `"read"` and `"bash"` instead of `Tool[]`, `--tools` now allowlists built-in, extension, and custom tools by name, and `--no-tools` now disables all tools by default rather than only built-ins. Migrate SDK code from `tools: [readTool, bashTool]` to `tools: ["read", "bash"]` ([#2835](https://github.com/badlogic/pi-mono/issues/2835), [#3452](https://github.com/badlogic/pi-mono/issues/3452))
- Removed prebuilt cwd-bound tool and tool-definition exports from `@mariozechner/pi-coding-agent`, including `readTool`, `bashTool`, `editTool`, `writeTool`, `grepTool`, `findTool`, `lsTool`, `readOnlyTools`, `codingTools`, and the corresponding `*ToolDefinition` values. Use the explicit factory exports instead, for example `createReadTool(cwd)`, `createBashTool(cwd)`, `createCodingTools(cwd)`, and `createReadToolDefinition(cwd)` ([#3452](https://github.com/badlogic/pi-mono/issues/3452))
- Removed ambient `process.cwd()` / default agent-dir fallback behavior from public resource helpers. `DefaultResourceLoader`, `loadProjectContextFiles()`, and `loadSkills()` now require explicit cwd/agent-dir style inputs, and exported system-prompt option types now require an explicit `cwd`. Pass the session or project cwd explicitly instead of relying on process-global defaults ([#3452](https://github.com/badlogic/pi-mono/issues/3452))

### Added

- Added extension support for customizing the interactive streaming working indicator via `ctx.ui.setWorkingIndicator()`, including custom animated frames, static indicators, hidden indicators, a new `working-indicator.ts` example extension, and updated extension/TUI/RPC docs ([#3413](https://github.com/badlogic/pi-mono/issues/3413))
- Added `systemPromptOptions` (`BuildSystemPromptOptions`) to `before_agent_start` extension events, so extensions can inspect the structured inputs used to build the current system prompt ([#3473](https://github.com/badlogic/pi-mono/pull/3473) by [@dljsjr](https://github.com/dljsjr))
- Added `/clone` to duplicate the current active branch into a new session, while keeping `/fork` focused on forking from a previous user message ([#2962](https://github.com/badlogic/pi-mono/issues/2962))
- Added `ctx.fork()` support for `position: "before" | "at"` so extensions and integrations can branch before a user message or duplicate the current point in the conversation; the interactive clone/fork UX builds on that runtime support ([#3431](https://github.com/badlogic/pi-mono/pull/3431) by [@mitsuhiko](https://github.com/mitsuhiko))
- Added configurable keybinding ids for scoped model selector actions and tree filter actions, so those interactive shortcuts can be remapped in `keybindings.json` ([#3343](https://github.com/badlogic/pi-mono/pull/3343) by [@mpazik](https://github.com/mpazik))
- Added `PI_OAUTH_CALLBACK_HOST` support for built-in OAuth login flows, allowing local callback servers used by `pi auth` to bind to a custom interface instead of hardcoded `127.0.0.1` ([#3409](https://github.com/badlogic/pi-mono/pull/3409) by [@Michaelliv](https://github.com/Michaelliv))
- Added `reason` and `targetSessionFile` metadata to `session_shutdown` extension events, so extensions can distinguish quit, reload, new-session, resume, and fork teardown paths ([#2863](https://github.com/badlogic/pi-mono/issues/2863))

### Changed

- Changed `pi update` to batch npm package updates per scope and run git package updates with bounded parallelism, reducing multi-package update time while preserving skip behavior for pinned and already-current packages ([#2980](https://github.com/badlogic/pi-mono/issues/2980))
- Changed Bedrock session requests to omit `maxTokens` when model token limits are unknown and to omit `temperature` when unset, letting Bedrock use provider defaults and avoid unnecessary TPM quota reservation ([#3400](https://github.com/badlogic/pi-mono/pull/3400) by [@wirjo](https://github.com/wirjo))

### Fixed

- Fixed `AgentSession` system-prompt option initialization to avoid constructing an invalid empty `BuildSystemPromptOptions`, so `npm run check` passes after `cwd` became mandatory.
- Fixed shell-path resolution to stop consulting ambient `process.cwd()` state during bash execution, so session/project-specific `shellPath` settings now follow the active coding-agent session cwd instead of the launcher cwd ([#3452](https://github.com/badlogic/pi-mono/issues/3452))
- Fixed `ctx.ui.setWorkingIndicator()` custom frames to render verbatim instead of forcing the theme accent color, so extensions now own working-indicator coloring when they customize it ([#3467](https://github.com/badlogic/pi-mono/issues/3467))
- Fixed `pi update` reinstalling npm packages that are already at the latest published version by checking the installed package version before running `npm install <pkg>@latest` ([#3000](https://github.com/badlogic/pi-mono/issues/3000))
- Fixed `@` autocomplete plain queries to stop matching against the full cwd/base path, so path fragments in worktree names no longer crowd out intended results such as `@plan` ([#2778](https://github.com/badlogic/pi-mono/issues/2778))
- Fixed built-in tool wrapping to use the same extension-runner context path as extension tools, so built-in tools receive execution context and `read` can warn when the current model does not support images ([#3429](https://github.com/badlogic/pi-mono/issues/3429))
- Fixed `openai-completions` assistant replay to preserve `compat.requiresThinkingAsText` text-part serialization, avoiding same-model follow-up crashes when previous assistant messages mix thinking and text ([#3387](https://github.com/badlogic/pi-mono/issues/3387))
- Fixed direct OpenAI Chat Completions sessions to map `sessionId` and `cacheRetention` to prompt caching fields, sending `prompt_cache_key` when caching is enabled and `prompt_cache_retention: "24h"` for direct `api.openai.com` requests with long retention ([#3426](https://github.com/badlogic/pi-mono/issues/3426))
- Fixed OpenAI-compatible Chat Completions sessions to optionally send aligned `session_id`, `x-client-request-id`, and `x-session-affinity` headers from `sessionId` via `compat.sendSessionAffinityHeaders`, improving cache-affinity routing for backends such as Fireworks ([#3430](https://github.com/badlogic/pi-mono/issues/3430))
- Fixed threaded `/resume` session relationships and current-session detection to canonicalize symlinked session paths during selector comparisons, so shared session directories no longer break parent-child matching or active-session delete protection ([#3364](https://github.com/badlogic/pi-mono/issues/3364))
- Fixed `/session`, Sessions docs, and CLI help to consistently document that session reuse supports both file paths and session IDs, and that `/session` shows the current session ID ([#3390](https://github.com/badlogic/pi-mono/issues/3390))
- Fixed Windows pnpm global install detection to recognize `\\.pnpm\\` store paths, so update notices now suggest `pnpm install -g @mariozechner/pi-coding-agent` instead of falling back to npm ([#3378](https://github.com/badlogic/pi-mono/issues/3378))
- Fixed missing `@sinclair/typebox` runtime dependency in `@mariozechner/pi-coding-agent`, so strict pnpm installs no longer fail with `ERR_MODULE_NOT_FOUND` when starting `pi` ([#3434](https://github.com/badlogic/pi-mono/issues/3434))
- Fixed xterm uppercase typing in the interactive editor by decoding printable `modifyOtherKeys` input and normalizing shifted letter matching, so `Shift+letter` no longer disappears in `pi` ([#3436](https://github.com/badlogic/pi-mono/issues/3436))
- Fixed `/compact` to reuse the session thinking level for compaction summaries instead of forcing `high`, avoiding invalid reasoning-effort errors on `github-copilot/claude-opus-4.7` sessions configured for `medium` thinking ([#3438](https://github.com/badlogic/pi-mono/issues/3438))
- Fixed shared/exported plain-text tool output to preserve indentation instead of collapsing leading whitespace in the web share page ([#3440](https://github.com/badlogic/pi-mono/issues/3440))
- Fixed exported share pages to use browser-safe `T` and `O` shortcuts with clickable header toggles for thinking and tool visibility instead of browser-reserved `Ctrl+T` / `Ctrl+O` bindings ([#3374](https://github.com/badlogic/pi-mono/pull/3374) by [@vekexasia](https://github.com/vekexasia))
- Fixed skill resolution to dedupe symlinked aliases by canonical path, so `pi config` no longer shows duplicate skill entries when `~/.pi/agent/skills` points to `~/.agents/skills` ([#3417](https://github.com/badlogic/pi-mono/pull/3417) by [@rwachtler](https://github.com/rwachtler))
- Fixed OpenRouter request attribution to include Pi app headers (`HTTP-Referer: https://pi.dev`, `X-OpenRouter-Title: pi`, `X-OpenRouter-Categories: cli-agent`) when sessions are created through the coding-agent SDK and install telemetry is enabled ([#3414](https://github.com/badlogic/pi-mono/issues/3414))
- Fixed custom-model `compat` schema/docs to support `cacheControlFormat: "anthropic"` for OpenAI-compatible providers that expose Anthropic-style prompt caching via `cache_control` markers ([#3392](https://github.com/badlogic/pi-mono/issues/3392))
- Fixed Cloud Code Assist tool schemas to strip JSON Schema meta-declaration keys before provider translation, avoiding validation failures for tool-enabled sessions that use `$schema`, `$defs`, and related metadata ([#3412](https://github.com/badlogic/pi-mono/pull/3412) by [@vladlearns](https://github.com/vladlearns))
- Fixed direct Bedrock sessions to honor `model.baseUrl` as the runtime client endpoint, restoring support for custom Bedrock VPC or proxy routes ([#3402](https://github.com/badlogic/pi-mono/pull/3402) by [@wirjo](https://github.com/wirjo))
- Fixed the `edit` tool to coerce stringified `edits` JSON before validation, so models that send the array payload as a JSON string no longer fall back to ad-hoc shell edits ([#3370](https://github.com/badlogic/pi-mono/pull/3370) by [@dannote](https://github.com/dannote))
- Fixed package manifest positive glob entries to expand before loading packaged resources, restoring manifest patterns such as `skills/**/*.md` ([#3350](https://github.com/badlogic/pi-mono/pull/3350) by [@neonspectra](https://github.com/neonspectra))

## [0.67.68] - 2026-04-17

## [0.67.67] - 2026-04-17

### New Features

- Bedrock sessions can now authenticate with `AWS_BEARER_TOKEN_BEDROCK`, enabling Converse API access without local SigV4 credentials. See [docs/providers.md#amazon-bedrock](docs/providers.md#amazon-bedrock).

### Added

- Added Bedrock bearer-token authentication support via `AWS_BEARER_TOKEN_BEDROCK`, enabling coding-agent sessions to use Bedrock Converse without local SigV4 credentials ([#3125](https://github.com/badlogic/pi-mono/pull/3125) by [@wirjo](https://github.com/wirjo))

### Fixed

- Fixed `/scoped-models` Alt+Up/Down to stay a no-op in the implicit `all enabled` state instead of materializing a full explicit enabled-model list and marking the selector dirty ([#3331](https://github.com/badlogic/pi-mono/issues/3331))
- Fixed Mistral Small 4 default thinking requests to use the model's supported reasoning control, avoiding `400` errors when starting sessions on `mistral-small-2603` and `mistral-small-latest` ([#3338](https://github.com/badlogic/pi-mono/issues/3338))
- Fixed Qwen chat-template thinking replay to preserve prior thinking across turns, so affected OpenAI-compatible models keep multi-turn tool-call arguments instead of degrading to empty `{}` payloads ([#3325](https://github.com/badlogic/pi-mono/issues/3325))
- Fixed exported HTML transcripts so text selection no longer triggers click-based expand/collapse toggles ([#3332](https://github.com/badlogic/pi-mono/pull/3332) by [@xu0o0](https://github.com/xu0o0))
- Fixed flaky git package update notifications by waiting for captured git command stdio to fully drain before comparing local and remote commit SHAs ([#3027](https://github.com/badlogic/pi-mono/issues/3027))
- Fixed system prompt dates to use a stable `YYYY-MM-DD` format instead of locale-dependent output, keeping prompts deterministic across runtimes and locales ([#2814](https://github.com/badlogic/pi-mono/issues/2814))
- Fixed auto-retry transient error detection to treat `Network connection lost.` as retryable, so dropped provider connections retry instead of terminating the agent ([#3317](https://github.com/badlogic/pi-mono/issues/3317))
- Fixed compact interactive extension startup summaries to disambiguate package extensions and repeated local `index.ts` entries by using package-aware labels and the minimal parent path needed to make local entries unique ([#3308](https://github.com/badlogic/pi-mono/issues/3308))
- Fixed git package dependency installation to use production installs (`npm install --omit=dev`) during both install and update flows, so extension runtime dependencies must come from `dependencies` and not `devDependencies` ([#3009](https://github.com/badlogic/pi-mono/issues/3009))
- Fixed `tool_result` / `afterToolCall` extension handling for error results by forwarding `details` and `isError` overrides through `AgentSession` instead of dropping them when `isError` was already true ([#3051](https://github.com/badlogic/pi-mono/issues/3051))
- Fixed missing root exports for `RpcClient` and RPC protocol types from `@mariozechner/pi-coding-agent`, so ESM consumers can import them from the main package entrypoint ([#3275](https://github.com/badlogic/pi-mono/issues/3275))
- Fixed OpenAI Codex service-tier cost accounting to trust the explicitly requested tier when the API echoes the default tier in responses, keeping session cost displays aligned with the selected tier ([#3307](https://github.com/badlogic/pi-mono/pull/3307) by [@markusylisiurunen](https://github.com/markusylisiurunen))
- Fixed parallel tool-call finalization to convert `afterToolCall` hook throws into error tool results instead of aborting the remaining tool batch ([#3084](https://github.com/badlogic/pi-mono/issues/3084))
- Fixed Bun binary asset path resolution to honor `PI_PACKAGE_DIR` for built-in themes, HTML export templates, and interactive bundled assets ([#3074](https://github.com/badlogic/pi-mono/issues/3074))
- Fixed user-message turn spacing in interactive mode by restoring an inter-message spacer before user turns (except the first user message), preventing assistant and user blocks from rendering flush together.
- Fixed interactive `/import` handling to support quoted JSONL paths with spaces, route missing JSONL files through the non-fatal `SessionImportFileNotFoundError` path, and document the `importFromJsonl()` exceptions (`SessionImportFileNotFoundError`, `MissingSessionCwdError`).

## [0.67.6] - 2026-04-16

### New Features

- Prompt templates support an `argument-hint` frontmatter field that renders before the description in the `/` autocomplete dropdown, using `<angle>` for required and `[square]` for optional arguments. See [docs/prompt-templates.md#argument-hints](docs/prompt-templates.md#argument-hints).
- New `after_provider_response` extension hook lets extensions inspect provider HTTP status codes and headers immediately after each response is received and before stream consumption begins. See [docs/extensions.md](docs/extensions.md).
- Compact interactive startup header with a comma-separated view of loaded AGENTS.md files, prompt templates, skills, and extensions. Press `Ctrl+O` to toggle the expanded listing.
- Markdown links in assistant output now render as OSC 8 hyperlinks on terminals that advertise support; unknown terminals and tmux/screen default to plain text so URLs are never silently dropped.

### Added

- Added `argument-hint` frontmatter field for prompt templates, displayed before the description in the autocomplete dropdown ([#2780](https://github.com/badlogic/pi-mono/pull/2780) by [@andresvi94](https://github.com/andresvi94))
- Added `after_provider_response` extension hook so extensions can inspect provider HTTP status codes and headers after each provider response is received and before stream consumption begins ([#3128](https://github.com/badlogic/pi-mono/issues/3128))
- Added OSC 8 hyperlink rendering for markdown links when the terminal advertises support ([#3248](https://github.com/badlogic/pi-mono/pull/3248) by [@ofa1](https://github.com/ofa1))

### Changed

- Changed interactive startup header to a compact, comma-separated view of loaded AGENTS.md files, prompt templates, skills, and extensions, with `Ctrl+O` to toggle the expanded listing ([#3267](https://github.com/badlogic/pi-mono/pull/3267))
- Tightened hyperlink capability detection to default `hyperlinks: false` for unknown terminals and force it off under tmux/screen (including nested sessions), preventing markdown link URLs from disappearing on terminals that silently swallow OSC 8 sequences ([#3248](https://github.com/badlogic/pi-mono/pull/3248))

### Fixed

- Fixed interactive user message rendering to keep bottom padding visible in terminals affected by OSC 133 prompt markers without adding an extra blank line before the following assistant message ([#3090](https://github.com/badlogic/pi-mono/issues/3090))
- Fixed `--verbose` startup output to begin with expanded startup help and loaded resource listings after the compact startup header change ([#3147](https://github.com/badlogic/pi-mono/issues/3147))
- Fixed `find` tool returning no results for path-based glob patterns such as `src/**/*.spec.ts` or `some/parent/child/**` by switching fd into full-path mode and normalizing the pattern when it contains a `/` ([#3302](https://github.com/badlogic/pi-mono/issues/3302))
- Fixed `find` tool applying nested `.gitignore` rules across sibling directories (e.g. rules from `a/.gitignore` hiding matching files under `b/`) by dropping the manual `--ignore-file` collection and delegating to fd's hierarchical `.gitignore` handling via `--no-require-git` ([#3303](https://github.com/badlogic/pi-mono/issues/3303))
- Fixed OpenAI Responses prompt caching for non-`api.openai.com` base URLs (OpenAI-compatible proxies such as litellm, theclawbay) by sending the `session_id` and `x-client-request-id` cache-affinity headers unconditionally when a `sessionId` is provided, matching the official Codex CLI behavior ([#3264](https://github.com/badlogic/pi-mono/pull/3264) by [@vegarsti](https://github.com/vegarsti))
- Fixed the `preset` example extension to snapshot the active model, thinking level, and tool set on the first preset application and restore that state when cycling back to `(none)`, instead of falling back to a hardcoded default tool list ([#3272](https://github.com/badlogic/pi-mono/pull/3272) by [@stembi](https://github.com/stembi))

## [0.67.5] - 2026-04-16

### Fixed

- Fixed Opus 4.7 adaptive thinking configuration across Anthropic and Bedrock providers by recognizing Opus 4.7 adaptive-thinking support and mapping `xhigh` reasoning to provider-supported effort values ([#3286](https://github.com/badlogic/pi-mono/pull/3286) by [@markusylisiurunen](https://github.com/markusylisiurunen))
- Fixed Zellij `Shift+Enter` regressions by reverting the Zellij-specific Kitty keyboard query bypass and restoring the previous keyboard negotiation behavior ([#3259](https://github.com/badlogic/pi-mono/issues/3259))

## [0.67.4] - 2026-04-16

### New Features

- `--no-context-files` (`-nc`) disables automatic `AGENTS.md` / `CLAUDE.md` discovery when you need a clean run without project context injection. See [README.md#context-files](README.md#context-files).
- `loadProjectContextFiles()` is now exported as a standalone utility for extensions and SDK-style integrations that need to inspect the same context-file resolution order used by the CLI. See [README.md#context-files](README.md#context-files).
- New `after_provider_response` extension hook lets extensions inspect provider HTTP status codes and headers immediately after response creation and before stream consumption. See [docs/extensions.md](docs/extensions.md).

### Added

- Added `--no-context-files` (`-nc`) to disable `AGENTS.md` and `CLAUDE.md` context file discovery and loading ([#3253](https://github.com/badlogic/pi-mono/issues/3253))
- Exported `loadProjectContextFiles()` as a standalone utility so extensions can discover project context files without instantiating a full `DefaultResourceLoader` ([#3142](https://github.com/badlogic/pi-mono/issues/3142))
- Added `after_provider_response` extension hook so extensions can inspect provider HTTP status codes and headers after each provider response is received and before stream consumption begins ([#3128](https://github.com/badlogic/pi-mono/issues/3128))

### Changed

- Added `claude-opus-4-7` model for Anthropic.
- Changed Anthropic prompt caching to add a `cache_control` breakpoint on the last tool definition, so tool schemas can be cached independently from transcript updates while preserving existing cache retention behavior ([#3260](https://github.com/badlogic/pi-mono/issues/3260))

### Fixed

- Fixed markdown strikethrough parsing in interactive rendering and HTML export to require strict double-tilde delimiters (`~~text~~`) with non-whitespace boundaries.
- Fixed shutdown handling to kill tracked detached `bash` tool child processes on exit signals, preventing orphaned background processes.
- Fixed flaky `edit-tool-no-full-redraw` TUI tests by waiting for asynchronous preview and preflight error rendering instead of relying on fixed render ticks.
- Fixed `kimi-coding` default model selection to use `kimi-for-coding` instead of `kimi-k2-thinking` ([#3242](https://github.com/badlogic/pi-mono/issues/3242))
- Fixed `ctrl+z` on native Windows to avoid crashing interactive mode, disable the default suspend binding there, and show a status message when suspend is invoked manually ([#3191](https://github.com/badlogic/pi-mono/issues/3191))
- Fixed `find` tool cancellation and responsiveness on broad searches by making `.gitignore` discovery and `fd` execution fully abort-aware and non-blocking ([#3148](https://github.com/badlogic/pi-mono/issues/3148))
- Fixed `grep` broad-search stalls when `context=0` by formatting match lines from ripgrep JSON output instead of doing synchronous per-match file reads ([#3205](https://github.com/badlogic/pi-mono/issues/3205))

## [0.67.3] - 2026-04-15

### New Features

- `renderShell: "self"` for custom and built-in tool renderers so tools can own their outer shell instead of the default boxed shell. Useful for stable large previews such as edit diffs. See [docs/extensions.md#custom-rendering](docs/extensions.md#custom-rendering).
- Interactive auto-retry status now shows a live countdown during backoff instead of a static retry delay message.

### Added

- Added `renderShell: "self"` for custom and built-in tool renderers so tools can own their outer shell instead of using the default boxed shell. This is useful for stable large previews such as edit diffs ([#3134](https://github.com/badlogic/pi-mono/issues/3134))

### Fixed

- Fixed edit diff previews to stay visible during edit permission dialogs and session replay without reintroducing large-result redraw flicker ([#3134](https://github.com/badlogic/pi-mono/issues/3134))
- Fixed `/reload` to render a static reload status box instead of an animated spinner, avoiding redraw instability during interactive reloads.
- Fixed the `plan-mode` example extension to allow `eza` in the read-only bash allowlist instead of the deprecated `exa` command ([#3240](https://github.com/badlogic/pi-mono/pull/3240) by [@rwachtler](https://github.com/rwachtler))
- Fixed `google-vertex` API key resolution to treat `gcp-vertex-credentials` as an Application Default Credentials marker instead of a literal API key, so marker-based setups correctly fall back to ADC ([#3221](https://github.com/badlogic/pi-mono/pull/3221) by [@deepkilo](https://github.com/deepkilo))
- Fixed RPC `prompt` to wait for prompt preflight success before emitting its single authoritative response, while still treating handled and queued prompts as success ([#3049](https://github.com/badlogic/pi-mono/issues/3049))
- Fixed `/scoped-models` reordering to propagate into the `/model` scoped tab, preserving the user-defined scoped model order instead of re-sorting it ([#3217](https://github.com/badlogic/pi-mono/issues/3217))
- Fixed `session_shutdown` to fire on `SIGHUP` and `SIGTERM` in interactive, print, and RPC modes so extensions can run shutdown cleanup on those signal-driven exits ([#3212](https://github.com/badlogic/pi-mono/issues/3212))
- Fixed screenshot path parsing to handle lower case am/pm in macOS screenshot filenames ([#3194](https://github.com/badlogic/pi-mono/pull/3194) by [@jay-aye-see-kay](https://github.com/jay-aye-see-kay))
- Fixed interactive auto-retry status updates to show a live countdown during backoff instead of a static retry delay message ([#3187](https://github.com/badlogic/pi-mono/issues/3187))

## [0.67.2] - 2026-04-14

### New Features

- Support for multiple `--append-system-prompt` flags, each value is appended to the system prompt separated by double newlines. See [README.md#other-options](README.md#other-options).
- Support for passing inline extension factories to `main()` for embedded integrations and custom entrypoints.
- Interactive keybinding support for Kitty `super`-modified shortcuts such as `super+k`, `super+enter`, and `ctrl+super+k`. See [docs/keybindings.md](docs/keybindings.md).

### Added

- Added support for multiple `--append-system-prompt` flags, each value is appended to the system prompt separated by double newlines ([#3171](https://github.com/badlogic/pi-mono/pull/3171) by [@aliou](https://github.com/aliou))
- Added interactive keybinding support for Kitty `super`-modified shortcuts such as `super+k`, `super+enter`, and `ctrl+super+k` ([#3111](https://github.com/badlogic/pi-mono/pull/3111) by [@sudosubin](https://github.com/sudosubin))
- Added support for passing inline extension factories to `main()` for embedded integrations and custom entrypoints ([#3099](https://github.com/badlogic/pi-mono/pull/3099) by [@pmateusz](https://github.com/pmateusz))

### Fixed

- Fixed direct OpenAI Responses and Codex SSE requests to align `prompt_cache_key`, `session_id`, and `x-client-request-id` values with the same session-derived identifier, improving prompt cache affinity for append-only sessions ([#3018](https://github.com/badlogic/pi-mono/pull/3018) by [@steipete](https://github.com/steipete))
- Fixed streaming-only `partialJson` scratch buffers leaking into persisted OpenAI Responses tool calls, which could corrupt follow-up payloads on resumed conversations.
- Fixed Ctrl+Alt letter key matching in tmux by falling through from legacy ESC-prefixed handling to CSI-u and xterm `modifyOtherKeys` parsing when the legacy form does not match ([#2989](https://github.com/badlogic/pi-mono/pull/2989) by [@kaofelix](https://github.com/kaofelix))
- Fixed the shipped `subagent` example to avoid leaking Bun virtual filesystem script paths into subagent prompts ([#3002](https://github.com/badlogic/pi-mono/pull/3002) by [@nathyong](https://github.com/nathyong))
- Fixed bordered loaders to stop their animation timer when disposed, preventing stale loader updates after teardown.

## [0.67.1] - 2026-04-13

### Telemetry

Interactive mode now sends a lightweight anonymous install/update telemetry ping to `https://pi.dev/install?version=x.y.z` after it writes `lastChangelogVersion` in `settings.json`.

Why this exists:
- Pi needs a reliable per-version usage signal to understand whether releases are being adopted and to help justify funding continued development.
- npm download counts are not a reliable proxy for actual Pi usage.

How it works:
- It only runs in interactive mode.
- It does not run in RPC mode, print mode, JSON mode, or SDK mode.
- On a fresh interactive install, Pi writes `lastChangelogVersion`, then sends the ping.
- On later interactive startups, if the local changelog contains entries newer than the previously stored `lastChangelogVersion`, Pi writes the new `lastChangelogVersion`, then sends the ping.
- The request is fire-and-forget. Startup does not wait for it, and any errors are ignored.

What data is collected:
- Only the Pi version in the request path, for example `https://pi.dev/install?version=0.67.1`.
- The server stores only aggregate per-version counters such as `{ "0.67.1": 3 }`.
- It does not store IP addresses, client identifiers, prompts, paths, models, auth state, or any other per-user data. It literally only increments a counter for that version.

How to disable it:
- `/settings` → disable `Install telemetry`
- `settings.json` → set `enableInstallTelemetry` to `false`
- `PI_OFFLINE=1`
- `PI_TELEMETRY=0`

### New Features

- Full `openRouterRouting` support in `models.json`, including fallbacks, parameter requirements, data collection, ZDR, ignore lists, quantizations, provider sorting, max price, and preferred throughput and latency constraints. See [docs/models.md](docs/models.md).
- `PI_CODING_AGENT=true` environment variable set at startup so subprocesses can detect they are running inside the coding agent.
- Updated `antigravity-image-gen.ts` example extension to use User-Agent version `1.21.9` ([#2901](https://github.com/badlogic/pi-mono/pull/2901) by [@aadishv](https://github.com/aadishv))
- Fixed `--list-models` silently swallowing `models.json` load errors; errors are now printed to stderr ([#3072](https://github.com/badlogic/pi-mono/issues/3072))
- Fixed custom models for built-in providers (e.g. `openrouter`) being silently dropped from `--list-models` by inheriting `api`/`baseUrl` from built-in model definitions and no longer requiring `apiKey` for providers with existing auth ([#2921](https://github.com/badlogic/pi-mono/issues/2921) and [#3072](https://github.com/badlogic/pi-mono/issues/3072))
### Added

- Added full `openRouterRouting` field support in `models.json`, including fallbacks, parameter requirements, data collection, ZDR, ignore lists, quantizations, provider sorting, max price, and preferred throughput and latency constraints ([#2904](https://github.com/badlogic/pi-mono/pull/2904) by [@zmberber](https://github.com/zmberber))
- Set `PI_CODING_AGENT=true` environment variable at startup so sub-processes can detect they are running inside the coding agent ([#2868](https://github.com/badlogic/pi-mono/issues/2868))

### Fixed

- Fixed interactive changelog rendering for the telemetry notes by moving the section under a `### Telemetry` heading, so startup shows the full release notes instead of only the version header.
- Updated `antigravity-image-gen.ts` example extension to use User-Agent version `1.21.9` ([#2901](https://github.com/badlogic/pi-mono/pull/2901) by [@aadishv](https://github.com/aadishv))
- Bumped default Antigravity User-Agent version to `1.21.9` ([#2901](https://github.com/badlogic/pi-mono/pull/2901) by [@aadishv](https://github.com/aadishv))
- Fixed Gemma 4 thinking level mapping to route between `MINIMAL` and `HIGH`, and map Pi reasoning levels to the model's supported thinking levels ([#2903](https://github.com/badlogic/pi-mono/pull/2903) by [@aadishv](https://github.com/aadishv))
- Fixed Gemini 2.5 Flash Lite minimal thinking budget to use the model's supported 512-token minimum instead of the regular Flash 128-token minimum, avoiding invalid thinking budget errors ([#2861](https://github.com/badlogic/pi-mono/pull/2861) by [@JasonOA888](https://github.com/JasonOA888))
- Fixed OpenAI Codex Responses requests to forward configured `serviceTier` values, restoring service-tier selection for Codex sessions ([#2996](https://github.com/badlogic/pi-mono/pull/2996) by [@markusylisiurunen](https://github.com/markusylisiurunen))
- Fixed newly generated session IDs to use UUIDv7, improving time locality for session-based request routing ([#3018](https://github.com/badlogic/pi-mono/pull/3018) by [@steipete](https://github.com/steipete))
- Fixed `Container.render()` stack overflow on long sessions by replacing `Array.push(...spread)` with a loop-based push, preventing `RangeError: Maximum call stack size exceeded` when child output exceeds the V8 call stack argument limit ([#2651](https://github.com/badlogic/pi-mono/issues/2651))
- Fixed editor sticky-column tracking around paste markers so vertical cursor navigation restores the column from before the cursor entered a paste marker instead of jumping inside or past pasted content ([#3092](https://github.com/badlogic/pi-mono/pull/3092) by [@Perlence](https://github.com/Perlence))
- Fixed queued messages typed during `/tree` branch summarization to flush automatically after navigation completes, so they no longer remain stuck in the steering queue ([#3091](https://github.com/badlogic/pi-mono/pull/3091) by [@Perlence](https://github.com/Perlence))
- Fixed npm package update check to work with packages on non-default registries by using `npm view` instead of hardcoded `registry.npmjs.org` fetch ([#3164](https://github.com/badlogic/pi-mono/pull/3164) by [@aliou](https://github.com/aliou))

## [0.67.0] - 2026-04-13

See [0.67.1]. Version 0.67.0 shipped with a changelog formatting error that caused interactive startup to show only the version header instead of the full release notes.

## [0.66.1] - 2026-04-08

### Changed

- Changed the Earendil announcement from an automatic startup notice to the hidden `/dementedelves` slash command.

## [0.66.0] - 2026-04-08

### New Features

- Earendil startup announcement with bundled inline image rendering and a linked blog post for April 8 and 9, 2026.
- Interactive Anthropic subscription auth warning when Anthropic subscription auth is active, clarifying that Anthropic third-party usage draws from extra usage and is billed per token.

### Fixed

- Fixed bare `readline` import to use `node:readline` prefix for Deno compatibility ([#2885](https://github.com/badlogic/pi-mono/issues/2885) by [@milosv-vtool](https://github.com/milosv-vtool))
- Fixed auto-retry to treat stream failures like `request ended without sending any chunks` as transient errors ([#2892](https://github.com/badlogic/pi-mono/issues/2892))
- Fixed interactive startup notices to render after the initial resource listing, and added a bundled Earendil startup announcement with inline image rendering for April 8 and 9, 2026. Moved the blog link above the image to avoid overlap with terminal image rendering.
- Fixed interactive mode to warn when Anthropic subscription auth is active, so users know Anthropic third-party usage draws from extra usage and is billed per token.

## [0.65.2] - 2026-04-06

## [0.65.1] - 2026-04-05

### Fixed

- Fixed bash output truncation by line count to always persist full output to a temp file, preventing data loss when output exceeds 2000 lines but stays under the byte threshold ([#2852](https://github.com/badlogic/pi-mono/issues/2852))
- RpcClient now forwards subprocess stderr to parent process in real-time ([#2805](https://github.com/badlogic/pi-mono/issues/2805))
- Theme file watcher now handles async `fs.watch` error events instead of crashing the process ([#2791](https://github.com/badlogic/pi-mono/issues/2791))
- Fixed stored session cwd handling so resuming or importing a session whose original working directory no longer exists now prompts interactive users to continue in the current cwd, while non-interactive modes fail with a clear error.
- Fixed resource collision precedence so project and user skills, prompt templates, and themes override package resources consistently, and CLI-provided paths take precedence over discovered resources ([#2781](https://github.com/badlogic/pi-mono/issues/2781))
- Fixed OpenAI-compatible completions streaming usage accounting to preserve `prompt_tokens_details.cache_write_tokens` and normalize OpenRouter `cached_tokens`, preventing incorrect cache read/write token and cost reporting in pi ([#2802](https://github.com/badlogic/pi-mono/issues/2802))
- Fixed CLI extension paths like `git:gist.github.com/...` being incorrectly resolved against cwd instead of being passed through to the package manager ([#2845](https://github.com/badlogic/pi-mono/pull/2845) by [@aliou](https://github.com/aliou))
- Fixed piped stdin runs with `--mode json` to preserve JSONL output instead of falling back to plain text ([#2848](https://github.com/badlogic/pi-mono/pull/2848) by [@aliou](https://github.com/aliou))
- Fixed interactive command docs to stop listing removed `/exit` as a supported quit command ([#2850](https://github.com/badlogic/pi-mono/issues/2850))

## [0.65.0] - 2026-04-03

### New Features

- **Session runtime API**: `createAgentSessionRuntime()` and `AgentSessionRuntime` provide a closure-based runtime that recreates cwd-bound services and session config on every session switch. Startup, `/new`, `/resume`, `/fork`, and import all use the same creation path. See [docs/sdk.md](docs/sdk.md) and [examples/sdk/13-session-runtime.ts](examples/sdk/13-session-runtime.ts).
- **Label timestamps in `/tree`**: Toggle timestamps on tree entries with `Shift+T`, with smart date formatting and timestamp preservation through branching ([#2691](https://github.com/badlogic/pi-mono/pull/2691) by [@w-winter](https://github.com/w-winter))
- **`defineTool()` helper**: Create standalone custom tool definitions with full TypeScript parameter type inference, no manual casts needed ([#2746](https://github.com/badlogic/pi-mono/issues/2746)). See [docs/extensions.md](docs/extensions.md).
- **Unified diagnostics**: Arg parsing, service creation, session option resolution, and resource loading all return structured diagnostics (`info`/`warning`/`error`) instead of logging or exiting. The app layer decides presentation and exit behavior.

### Breaking Changes

- Removed extension post-transition events `session_switch` and `session_fork`. Use `session_start` with `event.reason` (`"startup" | "reload" | "new" | "resume" | "fork"`). For `"new"`, `"resume"`, and `"fork"`, `session_start` includes `previousSessionFile`.
- Removed session-replacement methods from `AgentSession`. Use `AgentSessionRuntime` for `newSession()`, `switchSession()`, `fork()`, and `importFromJsonl()`. Cross-cwd session replacement rebuilds all cwd-bound runtime state and replaces the live `AgentSession` instance.
- Removed `session_directory` from extension and settings APIs.
- Unknown single-dash CLI flags (e.g. `-s`) now produce an error instead of being silently ignored.

#### Migration: Extensions

Before:

```ts
pi.on("session_switch", async (event, ctx) => { ... });
pi.on("session_fork", async (_event, ctx) => { ... });
```

After:

```ts
pi.on("session_start", async (event, ctx) => {
  // event.reason: "startup" | "reload" | "new" | "resume" | "fork"
  // event.previousSessionFile: set for "new", "resume", "fork"
});
```

#### Migration: SDK session replacement

Before:

```ts
await session.newSession();
await session.switchSession("/path/to/session.jsonl");
```

After:

```ts
import {
  type CreateAgentSessionRuntimeFactory,
  createAgentSessionFromServices,
  createAgentSessionRuntime,
  createAgentSessionServices,
  getAgentDir,
  SessionManager,
} from "@mariozechner/pi-coding-agent";

const createRuntime: CreateAgentSessionRuntimeFactory = async ({ cwd, sessionManager, sessionStartEvent }) => {
  const services = await createAgentSessionServices({ cwd });
  return {
    ...(await createAgentSessionFromServices({ services, sessionManager, sessionStartEvent })),
    services,
    diagnostics: services.diagnostics,
  };
};

const runtime = await createAgentSessionRuntime(createRuntime, {
  cwd: process.cwd(),
  agentDir: getAgentDir(),
  sessionManager: SessionManager.create(process.cwd()),
});

await runtime.newSession();
await runtime.switchSession("/path/to/session.jsonl");
await runtime.fork("entry-id");

// After replacement, runtime.session is the new live session.
// Rebind any session-local subscriptions or extension bindings.
```

### Added

- Added `createAgentSessionRuntime()` and `AgentSessionRuntime` for runtime-backed session replacement. The runtime takes a `CreateAgentSessionRuntimeFactory` closure that closes over process-global fixed inputs and recreates cwd-bound services and session config for each effective cwd. Startup and later `/new`, `/resume`, `/fork`, import all use the same factory.
- Added unified diagnostics model (`info`/`warning`/`error`) for arg parsing, service creation, session option resolution, and resource loading. Creation logic no longer logs or exits. The app layer decides presentation and exit behavior.
- Added error diagnostics for missing explicit CLI resource paths (`-e`, `--skill`, `--prompt-template`, `--theme`)

- Added `defineTool()` so standalone and array-based custom tool definitions keep inferred parameter types without manual casts ([#2746](https://github.com/badlogic/pi-mono/issues/2746))

- Added label timestamps to the session tree with a `Shift+T` toggle in `/tree`, smart date formatting, and timestamp preservation through branching ([#2691](https://github.com/badlogic/pi-mono/pull/2691) by [@w-winter](https://github.com/w-winter))

### Fixed

- Fixed startup resource loading to reuse the initial `ResourceLoader` for the first runtime, so extensions are not loaded twice before session startup and `session_start` handlers still fire for singleton-style extensions ([#2766](https://github.com/badlogic/pi-mono/issues/2766))
- Fixed retry settlement so retried agent runs wait for the full retry cycle to complete before declaring idle, preventing stale state after transient errors
- Fixed theme `export` colors to resolve theme variables the same way as `colors`, so `/export` HTML backgrounds now honor entries like `pageBg: "base"` instead of requiring inline hex values ([#2707](https://github.com/badlogic/pi-mono/issues/2707))
- Fixed Bedrock throttling errors being misidentified as context overflow, causing unnecessary compaction instead of retry ([#2699](https://github.com/badlogic/pi-mono/pull/2699) by [@xu0o0](https://github.com/xu0o0))
- Added tool streaming support for newer Z.ai models ([#2732](https://github.com/badlogic/pi-mono/pull/2732) by [@kaofelix](https://github.com/kaofelix))

## [0.64.0] - 2026-03-29

### New Features

- Extensions and SDK callers can attach a `prepareArguments` hook to any tool definition, letting them normalize or migrate raw model arguments before schema validation. The built-in `edit` tool uses this to transparently support sessions created with the old single-edit schema. See [docs/extensions.md](docs/extensions.md)
- Extensions can customize the collapsed thinking block label via `ctx.ui.setHiddenThinkingLabel()`. See [examples/extensions/hidden-thinking-label.ts](examples/extensions/hidden-thinking-label.ts) ([#2673](https://github.com/badlogic/pi-mono/issues/2673))

### Breaking Changes

- `ModelRegistry` no longer has a public constructor. SDK callers and tests must use `ModelRegistry.create(authStorage, modelsJsonPath?)` for file-backed registries or `ModelRegistry.inMemory(authStorage)` for built-in-only registries. Direct `new ModelRegistry(...)` calls no longer compile.

### Added

- Added `ToolDefinition.prepareArguments` hook to prepare raw tool call arguments before schema validation, enabling compatibility shims for resumed sessions with outdated tool schemas
- Built-in `edit` tool now uses `prepareArguments` to silently fold legacy top-level `oldText`/`newText` into `edits[]` when resuming old sessions
- Added `ctx.ui.setHiddenThinkingLabel()` so extensions can customize the collapsed thinking label in interactive mode, with a no-op in RPC mode and a runnable example extension in `examples/extensions/hidden-thinking-label.ts` ([#2673](https://github.com/badlogic/pi-mono/issues/2673))

### Fixed

- Fixed extension-queued user messages to refresh the interactive pending-message list so messages submitted while a turn is active are no longer silently dropped ([#2674](https://github.com/badlogic/pi-mono/pull/2674) by [@mrexodia](https://github.com/mrexodia))
- Fixed monorepo `tsconfig.json` path mappings to resolve `@mariozechner/pi-ai` subpath exports to source files in development checkouts ([#2625](https://github.com/badlogic/pi-mono/pull/2625) by [@ferologics](https://github.com/ferologics))
- Fixed TUI cell size response handling to consume only exact `CSI 6 ; height ; width t` replies, so bare `Escape` is no longer swallowed while waiting for terminal image metadata ([#2661](https://github.com/badlogic/pi-mono/issues/2661))
- Fixed Kitty keyboard protocol keypad functional keys to normalize to logical digits, symbols, and navigation keys, so numpad input in terminals such as iTerm2 no longer inserts Private Use Area gibberish or gets ignored ([#2650](https://github.com/badlogic/pi-mono/issues/2650))

## [0.63.2] - 2026-03-29

### New Features

- Extension handlers can now use `ctx.signal` to forward cancellation into nested model calls, `fetch()`, and other abort-aware work. See [docs/extensions.md#ctxsignal](docs/extensions.md#ctxsignal) ([#2660](https://github.com/badlogic/pi-mono/issues/2660))
- Built-in `edit` tool input now uses `edits[]` as the only replacement shape, reducing invalid tool calls caused by mixed single-edit and multi-edit schemas ([#2639](https://github.com/badlogic/pi-mono/issues/2639))
- Large multi-edit results no longer trigger full-screen redraws in the interactive TUI when the final diff is rendered ([#2664](https://github.com/badlogic/pi-mono/issues/2664))

### Added

- Added `ctx.signal` to `ExtensionContext` and wired it to the active agent turn so extension handlers can forward cancellation into nested model calls, `fetch()`, and other abort-aware work ([#2660](https://github.com/badlogic/pi-mono/issues/2660))

### Fixed

- Fixed built-in `edit` tool input to use `edits[]` as the only replacement shape, eliminating the mixed single-edit and multi-edit modes that caused repeated invalid tool calls and retries ([#2639](https://github.com/badlogic/pi-mono/issues/2639))
- Fixed edit tool TUI rendering to defer large multi-edit diffs to the settled result, avoiding full-screen redraws when the tool completes ([#2664](https://github.com/badlogic/pi-mono/issues/2664))

## [0.63.1] - 2026-03-27

### Added

- Added `gemini-3.1-pro-preview-customtools` model availability for the `google-vertex` provider ([#2610](https://github.com/badlogic/pi-mono/pull/2610) by [@gordonhwc](https://github.com/gordonhwc))

### Fixed

- Documented `tool_call` input mutation as supported extension API behavior, clarified that post-mutation inputs are not re-validated, and added regression coverage for executing mutated tool arguments ([#2611](https://github.com/badlogic/pi-mono/issues/2611))
- Fixed repeated compactions dropping messages that were kept by an earlier compaction by re-summarizing from the previous kept boundary and recalculating `tokensBefore` from the rebuilt session context ([#2608](https://github.com/badlogic/pi-mono/issues/2608))
- Fixed interactive compaction UI updates so `ctx.compact()` rebuilds the chat through unified compaction events, manual compaction no longer duplicates the summary block, and the `trigger-compact` example only fires when context usage crosses its threshold ([#2617](https://github.com/badlogic/pi-mono/issues/2617))
- Fixed interactive compaction completion to append a synthetic compaction summary after rebuilding the chat so the latest compaction remains visible at the bottom
- Fixed skill discovery to stop recursing once a directory contains `SKILL.md`, and to ignore root `*.md` files in `.agents/skills` while keeping root markdown skill files supported in `~/.pi/agent/skills`, `.pi/skills`, and package `skills/` directories ([#2603](https://github.com/badlogic/pi-mono/issues/2603))
- Fixed edit tool diff rendering for multi-edit operations with large unchanged gaps so distant edits collapse intermediate context instead of dumping the full unchanged middle block
- Fixed edit tool error rendering to avoid repeating the same exact-match failure in both the preview and result blocks
- Fixed auto-compaction overflow recovery for Ollama models when the backend returns explicit `prompt too long; exceeded max context length ...` errors instead of silently truncating input ([#2626](https://github.com/badlogic/pi-mono/issues/2626))
- Fixed built-in tool overrides that reuse built-in parameter schemas to still honor custom `renderCall` and `renderResult` renderers in the interactive TUI, restoring the `minimal-mode` example ([#2595](https://github.com/badlogic/pi-mono/issues/2595))

## [0.63.0] - 2026-03-27

### Breaking Changes

- `ModelRegistry.getApiKey(model)` has been replaced by `getApiKeyAndHeaders(model)` because `models.json` auth and header values can now resolve dynamically on every request. Extensions and SDK integrations that previously fetched only an API key must now fetch request auth per call and forward both `apiKey` and `headers`. Use `getApiKeyForProvider(provider)` only when you explicitly want provider-level API key lookup without model headers or `authHeader` handling ([#1835](https://github.com/badlogic/pi-mono/issues/1835))
- Removed deprecated direct `minimax` and `minimax-cn` model IDs, keeping only `MiniMax-M2.7` and `MiniMax-M2.7-highspeed`. Update pinned model IDs to one of those supported direct MiniMax models, or use another provider route that still exposes the older IDs ([#2596](https://github.com/badlogic/pi-mono/pull/2596) by [@liyuan97](https://github.com/liyuan97))

#### Migration Notes

Before:

```ts
const apiKey = await ctx.modelRegistry.getApiKey(model);
return streamSimple(model, messages, { apiKey });
```

After:

```ts
const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
if (!auth.ok) throw new Error(auth.error);
return streamSimple(model, messages, {
  apiKey: auth.apiKey,
  headers: auth.headers,
});
```

### Added

- Added `sessionDir` setting support in global and project `settings.json` so session storage can be configured without passing `--session-dir` on every invocation ([#2598](https://github.com/badlogic/pi-mono/pull/2598) by [@smcllns](https://github.com/smcllns))
- Added a startup onboarding hint in the interactive header telling users pi can explain its own features and documentation ([#2620](https://github.com/badlogic/pi-mono/pull/2620) by [@ferologics](https://github.com/ferologics))
- Added `edit` tool multi-edit support so one call can update multiple separate, disjoint regions in the same file while matching all replacements against the original file content
- Added support for `PI_TUI_WRITE_LOG` directory paths, creating a unique log file (`tui-<timestamp>-<pid>.log`) per instance for easier debugging of multiple pi sessions ([#2508](https://github.com/badlogic/pi-mono/pull/2508) by [@mrexodia](https://github.com/mrexodia))

### Changed

### Fixed

- Fixed file mutation queue ordering so concurrent `edit` and `write` operations targeting the same file stay serialized in request order instead of being reordered during queue-key resolution
- Fixed `models.json` shell-command auth and headers to resolve at request time instead of being cached into long-lived model state. pi now leaves TTL, caching, and recovery policy to user-provided wrapper commands because arbitrary shell commands need provider-specific strategies ([#1835](https://github.com/badlogic/pi-mono/issues/1835))
- Fixed Google and Vertex cost calculation to subtract cached prompt tokens from billable input tokens instead of double-counting them when providers report `cachedContentTokenCount` ([#2588](https://github.com/badlogic/pi-mono/pull/2588) by [@sparkleMing](https://github.com/sparkleMing))
- Added missing `ajv` direct dependency; previously relied on transitive install via `@mariozechner/pi-ai` which broke standalone installs ([#2252](https://github.com/badlogic/pi-mono/issues/2252))
- Fixed `/export` HTML backgrounds to honor `theme.export.pageBg`, `cardBg`, and `infoBg` instead of always deriving them from `userMessageBg` ([#2565](https://github.com/badlogic/pi-mono/issues/2565))
- Fixed interactive bash execution collapsed previews to recompute visual line wrapping at render time, so previews respect the current terminal width after resizes and split-pane width changes ([#2569](https://github.com/badlogic/pi-mono/issues/2569))
- Fixed RPC `get_session_stats` to expose `contextUsage`, so headless clients can read actual current context-window usage instead of deriving it from token totals ([#2550](https://github.com/badlogic/pi-mono/issues/2550))
- Fixed `pi update` for git packages to fetch only the tracked target branch with `--no-tags`, reducing unrelated branch and tag noise while preserving force-push-safe updates ([#2548](https://github.com/badlogic/pi-mono/issues/2548))
- Fixed print and JSON modes to emit `session_shutdown` before exit, so extensions can release long-lived resources and non-interactive runs terminate cleanly ([#2576](https://github.com/badlogic/pi-mono/issues/2576))
- Fixed GitHub Copilot OpenAI Responses requests to omit the `reasoning` field entirely when no reasoning effort is requested, avoiding `400` errors from Copilot `gpt-5-mini` rejecting `reasoning: { effort: "none" }` during internal summary calls ([#2567](https://github.com/badlogic/pi-mono/issues/2567))
- Fixed blockquote text color breaking after inline links (and other inline elements) due to missing style restoration prefix
- Fixed slash-command Tab completion from immediately chaining into argument autocomplete after completing the command name, restoring flows like `/model` that submit into a selector dialog ([#2577](https://github.com/badlogic/pi-mono/issues/2577))
- Fixed stale content and incorrect viewport tracking after TUI content shrinks or transient components inflate the working area ([#2126](https://github.com/badlogic/pi-mono/pull/2126) by [@Perlence](https://github.com/Perlence))
- Fixed `@` autocomplete to debounce editor-triggered searches, cancel in-flight `fd` lookups cleanly, and keep suggestions visible while results refresh ([#1278](https://github.com/badlogic/pi-mono/issues/1278))

## [0.62.0] - 2026-03-23

### New Features

- Built-in tools as extensible ToolDefinitions. Extension authors can now override rendering of built-in read/write/edit/bash/grep/find/ls tools with custom `renderCall`/`renderResult` components. See [docs/extensions.md](docs/extensions.md).
- Unified source provenance via `sourceInfo`. All resources, commands, tools, skills, and prompt templates now carry structured `sourceInfo` with path, scope, and source metadata. Visible in autocomplete, RPC discovery, and SDK introspection. See [docs/extensions.md](docs/extensions.md).
- AWS Bedrock cost allocation tagging. New `requestMetadata` option on `BedrockOptions` forwards key-value pairs to the Bedrock Converse API for AWS Cost Explorer split cost allocation.

### Breaking Changes

- Changed `ToolDefinition.renderCall` and `renderResult` semantics. Fallback rendering now happens only when a renderer is not defined for that slot. If `renderCall` or `renderResult` is defined, it must return a `Component`.
- Changed slash command provenance to use `sourceInfo` consistently. RPC `get_commands`, `RpcSlashCommand`, and SDK `SlashCommandInfo` no longer expose `location` or `path`. Use `sourceInfo` instead ([#1734](https://github.com/badlogic/pi-mono/issues/1734))
- Removed legacy `source` fields from `Skill` and `PromptTemplate`. Use `sourceInfo.source` for provenance instead ([#1734](https://github.com/badlogic/pi-mono/issues/1734))
- Removed `ResourceLoader.getPathMetadata()`. Resource provenance is now attached directly to loaded resources via `sourceInfo` ([#1734](https://github.com/badlogic/pi-mono/issues/1734))
- Removed `extensionPath` from `RegisteredCommand` and `RegisteredTool`. Use `sourceInfo.path` for provenance instead ([#1734](https://github.com/badlogic/pi-mono/issues/1734))

#### Migration Notes

Resource, command, and tool provenance now use `sourceInfo` consistently.

Common updates:
- RPC `get_commands`: replace `path` and `location` with `sourceInfo.path`, `sourceInfo.scope`, and `sourceInfo.source`
- `SlashCommandInfo`: replace `command.path` and `command.location` with `command.sourceInfo`
- `Skill` and `PromptTemplate`: replace `.source` with `.sourceInfo.source`
- `RegisteredCommand` and `RegisteredTool`: replace `.extensionPath` with `.sourceInfo.path`
- Custom `ResourceLoader` implementations: remove `getPathMetadata()` and read provenance from loaded resources directly

Examples:
- `command.path` -> `command.sourceInfo.path`
- `command.location === "user"` -> `command.sourceInfo.scope === "user"`
- `skill.source` -> `skill.sourceInfo.source`
- `tool.extensionPath` -> `tool.sourceInfo.path`

### Changed

- Built-in tools now work like custom tools in extensions. To get built-in tool definitions, import `readToolDefinition` / `createReadToolDefinition()` and the equivalent `bash`, `edit`, `write`, `grep`, `find`, and `ls` exports from `@mariozechner/pi-coding-agent`.
- Cleaned up `buildSystemPrompt()` so built-in tool snippets and tool-local guidelines come from built-in `ToolDefinition` metadata, while cross-tool and global prompt rules stay in system prompt construction.
- Added structured `sourceInfo` to `pi.getAllTools()` results for built-in, SDK, and extension tools ([#1734](https://github.com/badlogic/pi-mono/issues/1734))

### Fixed

- Fixed extension command name conflicts so extensions with duplicate command names can load together. Conflicting extension commands now get numeric invocation suffixes in load order, for example `/review:1` and `/review:2` ([#1061](https://github.com/badlogic/pi-mono/issues/1061))
- Fixed slash command source attribution for extension commands, prompt templates, and skills in autocomplete and command discovery ([#1734](https://github.com/badlogic/pi-mono/issues/1734))
- Fixed auto-resized image handling to enforce the inline image size limit on the final base64 payload, return text-only fallbacks when resizing cannot produce a safe image, and avoid falling back to the original image in `read` and `@file` auto-resize paths ([#2055](https://github.com/badlogic/pi-mono/issues/2055))
- Fixed `pi update` for git packages to skip destructive reset, clean, and reinstall steps when the fetched target already matches the local checkout ([#2503](https://github.com/badlogic/pi-mono/issues/2503))
- Fixed print and JSON mode to take over stdout during non-interactive startup, keeping package-manager and other incidental chatter off protocol/output stdout ([#2482](https://github.com/badlogic/pi-mono/issues/2482))
- Fixed cli-highlight auto-detection for languageless code blocks that misidentified prose as programming languages and colored random English words as keywords
- Fixed Anthropic thinking disable handling to send `thinking: { type: "disabled" }` for reasoning-capable models when thinking is explicitly off ([#2022](https://github.com/badlogic/pi-mono/issues/2022))
- Fixed explicit thinking disable handling across Google, Google Vertex, Gemini CLI, OpenAI Responses, Azure OpenAI Responses, and OpenRouter-backed OpenAI-compatible completions ([#2490](https://github.com/badlogic/pi-mono/issues/2490))
- Fixed OpenAI Responses replay for foreign tool-call item IDs by hashing foreign IDs into bounded `fc_<hash>` IDs
- Fixed OpenAI-compatible completions streams to ignore null chunks instead of crashing ([#2466](https://github.com/badlogic/pi-mono/pull/2466) by [@Cheng-Zi-Qing](https://github.com/Cheng-Zi-Qing))
- Fixed `truncateToWidth()` performance for very large strings by streaming truncation ([#2447](https://github.com/badlogic/pi-mono/issues/2447))
- Fixed markdown heading styling being lost after inline code spans within headings

## [0.61.1] - 2026-03-20

### New Features

- Typed `tool_call` handler return values via `ToolCallEventResult` exports from the top-level package and core extension entry. See [docs/extensions.md](docs/extensions.md).
- Updated default models for `zai`, `cerebras`, `minimax`, and `minimax-cn`, and aligned MiniMax catalog coverage and limits with the current provider lineup. See [docs/models.md](docs/models.md) and [docs/providers.md](docs/providers.md).

### Added

- Added `ToolCallEventResult` to the `@mariozechner/pi-coding-agent` top-level and core extension exports so extension authors can type explicit `tool_call` handler return values ([#2458](https://github.com/badlogic/pi-mono/issues/2458))

### Changed

- Changed the default models for `zai`, `cerebras`, `minimax`, and `minimax-cn` to match the current provider lineup, and added missing `MiniMax-M2.1-highspeed` model entries with normalized MiniMax context limits ([#2445](https://github.com/badlogic/pi-mono/pull/2445) by [@1500256797](https://github.com/1500256797))

### Fixed

- Fixed `ctrl+z` suspend and `fg` resume reliability by keeping the process alive until the `SIGCONT` handler restores the TUI, avoiding immediate process exit in environments with no other live event-loop handles ([#2454](https://github.com/badlogic/pi-mono/issues/2454))
- Fixed `createAgentSession({ agentDir })` to derive the default persisted session path from the provided `agentDir`, keeping session storage aligned with settings, auth, models, and resource loading ([#2457](https://github.com/badlogic/pi-mono/issues/2457))
- Fixed shared keybinding resolution to stop user overrides from evicting unrelated default shortcuts such as selector confirm and editor cursor keys ([#2455](https://github.com/badlogic/pi-mono/issues/2455))
- Fixed Termux software keyboard height changes from forcing full-screen redraws and replaying TUI history on every toggle ([#2467](https://github.com/badlogic/pi-mono/issues/2467))
- Fixed project-local npm package updates to install npm `latest` instead of reusing stale saved dependency ranges, and added `Did you mean ...?` suggestions when `pi update <source>` omits the configured npm or git source prefix ([#2459](https://github.com/badlogic/pi-mono/issues/2459))

## [0.61.0] - 2026-03-20

### New Features

- Namespaced keybinding ids and a unified keybinding manager across the app and TUI. See [docs/keybindings.md](docs/keybindings.md) and [docs/extensions.md](docs/extensions.md).
- JSONL session export and import via `/export <path.jsonl>` and `/import <path.jsonl>`. See [README.md](README.md) and [docs/session.md](docs/session.md).
- Resizable sidebar in HTML share and export views. See [README.md](README.md).

### Breaking Changes

- Interactive keybinding ids are now namespaced, and `keybindings.json` now uses those same canonical namespaced ids. Older config files are migrated automatically on startup. Custom editors and extension UI components still receive an injected `keybindings: KeybindingsManager`. They do not call `getKeybindings()` or `setKeybindings()` themselves. Declaration merging applies to that injected type ([#2391](https://github.com/badlogic/pi-mono/issues/2391))
- Extension author migration: update `keyHint()`, `keyText()`, and injected `keybindings.matches(...)` calls from old built-in names like `"expandTools"`, `"selectConfirm"`, and `"interrupt"` to namespaced ids like `"app.tools.expand"`, `"tui.select.confirm"`, and `"app.interrupt"`. See [docs/keybindings.md](docs/keybindings.md) for the full list. `pi.registerShortcut("ctrl+shift+p", ...)` is unchanged because extension shortcuts still use raw key combos, not keybinding ids.

### Added

- Added `gpt-5.4-mini` to the `openai-codex` model catalog ([#2334](https://github.com/badlogic/pi-mono/pull/2334) by [@justram](https://github.com/justram))
- Added JSONL session export and import via `/export <path.jsonl>` and `/import <path.jsonl>` ([#2356](https://github.com/badlogic/pi-mono/pull/2356) by [@hjanuschka](https://github.com/hjanuschka))
- Added a resizable sidebar to HTML share and export views ([#2435](https://github.com/badlogic/pi-mono/pull/2435) by [@dmmulroy](https://github.com/dmmulroy))

### Fixed

- Tests for session-selector-rename and tree-selector are now keybinding-agnostic, resetting editor keybindings to defaults before each test so user `keybindings.json` cannot cause failures ([#2360](https://github.com/badlogic/pi-mono/issues/2360))
- Fixed custom `keybindings.json` overrides to shadow conflicting default shortcuts globally, so bindings such as `cursorUp: ["up", "ctrl+p"]` no longer leave default actions like model cycling active ([#2391](https://github.com/badlogic/pi-mono/issues/2391))
- Fixed concurrent `edit` and `write` mutations targeting the same file to run serially, preventing interleaved file writes from overwriting each other ([#2327](https://github.com/badlogic/pi-mono/issues/2327))
- Fixed RPC mode to redirect unexpected stdout writes to stderr so JSONL responses remain parseable ([#2388](https://github.com/badlogic/pi-mono/issues/2388))
- Fixed auto-retry with tool-using retry responses so `session.prompt()` waits for the full retry loop, including tool execution, before returning ([#2440](https://github.com/badlogic/pi-mono/pull/2440) by [@pasky](https://github.com/pasky))
- Fixed `/model` to refresh scoped model lists after `models.json` changes, avoiding stale selector contents ([#2408](https://github.com/badlogic/pi-mono/pull/2408) by [@Perlence](https://github.com/Perlence))
- Fixed `validateToolArguments()` to fall back gracefully when AJV schema compilation is blocked in restricted runtimes such as Cloudflare Workers, allowing tool execution to proceed without schema validation ([#2395](https://github.com/badlogic/pi-mono/issues/2395))
- Fixed CLI startup to suppress process warnings from leaking into terminal, print, and RPC output ([#2404](https://github.com/badlogic/pi-mono/issues/2404))
- Fixed bash tool rendering to show elapsed time at the bottom of the tool block ([#2406](https://github.com/badlogic/pi-mono/issues/2406))
- Fixed custom theme file watching to reload updated theme contents from disk instead of keeping stale cached theme data ([#2417](https://github.com/badlogic/pi-mono/issues/2417), [#2003](https://github.com/badlogic/pi-mono/issues/2003))
- Fixed footer Git branch refreshes to run asynchronously so branch watcher updates do not block the UI ([#2418](https://github.com/badlogic/pi-mono/issues/2418))
- Fixed invalid extension provider registrations to surface an extension error without preventing other providers from loading ([#2431](https://github.com/badlogic/pi-mono/issues/2431))
- Fixed Windows bash execution hanging for commands that spawn detached descendants inheriting stdout/stderr handles, which caused `agent-browser` and similar commands to spin forever ([#2389](https://github.com/badlogic/pi-mono/pull/2389) by [@mrexodia](https://github.com/mrexodia))
- Fixed `google-vertex` API key resolution to ignore placeholder auth markers like `<authenticated>` and fall back to ADC instead of sending them as literal API keys ([#2335](https://github.com/badlogic/pi-mono/issues/2335))
- Fixed desktop clipboard text copy to prefer native OS clipboard integration before shell fallbacks, improving reliability on macOS and Windows ([#2347](https://github.com/badlogic/pi-mono/issues/2347))
- Fixed Bun Bedrock provider registration to survive provider resets and session reloads in compiled binaries ([#2350](https://github.com/badlogic/pi-mono/pull/2350) by [@unexge](https://github.com/unexge))
- Fixed OpenRouter reasoning requests to use the provider's nested reasoning payload, restoring thinking level support for OpenRouter models and custom compat settings ([#2298](https://github.com/badlogic/pi-mono/pull/2298) by [@PriNova](https://github.com/PriNova))
- Fixed Bedrock application inference profiles to support prompt caching when `AWS_BEDROCK_FORCE_CACHE=1` is set, covering profile ARNs that do not expose the underlying Claude model name ([#2346](https://github.com/badlogic/pi-mono/pull/2346) by [@haoqixu](https://github.com/haoqixu))

## [0.60.0] - 2026-03-18

### New Features

- Fork existing sessions directly from the CLI with `--fork <path|id>`, which copies a source session into a new session in the current project. See [README.md](README.md).
- Extensions and SDK callers can reuse pi's built-in local bash backend via `createLocalBashOperations()` for `user_bash` interception and custom bash integrations. See [docs/extensions.md#user_bash](docs/extensions.md#user_bash).
- Startup no longer updates unpinned npm and git packages automatically. Use `pi update` explicitly, while interactive mode checks for updates in the background and notifies you when newer packages are available. See [README.md](README.md).

### Breaking Changes

- Changed package startup behavior so installed unpinned packages are no longer checked or updated during startup. Use `pi update` to apply npm/git package updates, while interactive mode now checks for available package updates in the background and notifies you when updates are available ([#1963](https://github.com/badlogic/pi-mono/issues/1963))

### Added

- Added `--fork <path|id>` CLI flag to fork an existing session file or partial session UUID directly into a new session ([#2290](https://github.com/badlogic/pi-mono/issues/2290))
- Added `createLocalBashOperations()` export so extensions and SDK callers can wrap pi's built-in local bash backend for `user_bash` handling and other custom bash integrations ([#2299](https://github.com/badlogic/pi-mono/issues/2299))

### Fixed

- Fixed active model selection to refresh immediately after dynamic provider registrations or updates change the available model set ([#2291](https://github.com/badlogic/pi-mono/issues/2291))
- Fixed tmux xterm `modifyOtherKeys` matching for `Backspace`, `Escape`, and `Space`, and resolved raw `\x08` backspace ambiguity by treating Windows Terminal sessions differently from legacy terminals ([#2293](https://github.com/badlogic/pi-mono/issues/2293))
- Fixed Gemini 3 and Antigravity image tool results to stay inline as multimodal tool responses instead of being rerouted through separate follow-up messages ([#2052](https://github.com/badlogic/pi-mono/issues/2052))
- Fixed bundled Bedrock Claude 4.6 model metadata to use the correct 200K context window instead of 1M ([#2305](https://github.com/badlogic/pi-mono/issues/2305))
- Fixed `/reload` to reload keybindings from disk so changes in `keybindings.json` apply immediately ([#2309](https://github.com/badlogic/pi-mono/issues/2309))
- Fixed lazy built-in provider registration so compiled Bun binaries can still load providers on first use without eagerly bundling provider SDKs ([#2314](https://github.com/badlogic/pi-mono/issues/2314))
- Fixed built-in OAuth login flows to use aligned callback handling across Anthropic, Gemini CLI, Antigravity, and OpenAI Codex, and fixed OpenAI Codex login to complete immediately once the browser callback succeeds ([#2316](https://github.com/badlogic/pi-mono/issues/2316))
- Fixed OpenAI-compatible z.ai `network_error` responses to trigger error handling and retries instead of being treated as successful assistant output ([#2313](https://github.com/badlogic/pi-mono/issues/2313))
- Fixed print mode to merge piped stdin into the initial prompt when both stdin and an explicit prompt are provided ([#2315](https://github.com/badlogic/pi-mono/issues/2315))
- Fixed OpenAI Responses replay in coding-agent to normalize oversized resumed tool call IDs before sending them back to OpenAI Codex and other Responses-compatible targets ([#2328](https://github.com/badlogic/pi-mono/issues/2328))
- Fixed tmux extended-keys warning to stay hidden when the tmux server is unreachable, avoiding false startup warnings in sandboxed environments ([#2311](https://github.com/badlogic/pi-mono/pull/2311) by [@kaffarell](https://github.com/kaffarell))

## [0.59.0] - 2026-03-17

### New Features

- Faster startup by lazy-loading `@mariozechner/pi-ai` provider SDKs on first use instead of import time ([#2297](https://github.com/badlogic/pi-mono/issues/2297))
- Better provider retry behavior when providers return error messages as responses ([#2264](https://github.com/badlogic/pi-mono/issues/2264))
- Better terminal integration via OSC 133 command-executed markers ([#2242](https://github.com/badlogic/pi-mono/issues/2242))
- Better Git footer branch detection for repositories using reftable storage ([#2300](https://github.com/badlogic/pi-mono/issues/2300))

### Breaking Changes

- Changed custom tool system prompt behavior so extension and SDK tools are included in the default `Available tools` section only when they provide `promptSnippet`. Omitting `promptSnippet` now leaves the tool out of that section instead of falling back to `description` ([#2285](https://github.com/badlogic/pi-mono/issues/2285))

### Changed

- Lazy-load built-in `@mariozechner/pi-ai` provider modules and root provider wrappers so coding-agent startup no longer eagerly loads provider SDKs before first use ([#2297](https://github.com/badlogic/pi-mono/issues/2297))

### Fixed

- Fixed session title handling in `/tree`, compaction, and branch summarization so empty title clears render correctly and `session_info` entries stay out of summaries ([#2304](https://github.com/badlogic/pi-mono/pull/2304) by [@aliou](https://github.com/aliou))
- Fixed footer branch detection for Git repositories using reftable storage so branch names still appear correctly in the footer ([#2300](https://github.com/badlogic/pi-mono/issues/2300))
- Fixed rendered user messages to emit an OSC 133 command-executed marker after command output, improving terminal prompt integration ([#2242](https://github.com/badlogic/pi-mono/issues/2242))
- Fixed provider retry handling to treat provider-returned error messages as retryable failures instead of successful responses ([#2264](https://github.com/badlogic/pi-mono/issues/2264))
- Fixed Claude 4.6 context window overrides in bundled model metadata so coding-agent sees the intended model limits after generated catalogs are rebuilt ([#2286](https://github.com/badlogic/pi-mono/issues/2286))

## [0.58.4] - 2026-03-16

### Fixed

- Fixed steering messages to wait until the current assistant message's tool-call batch fully finishes instead of skipping pending tool calls.

## [0.58.3] - 2026-03-15

## [0.58.2] - 2026-03-15

### Added

- Improved settings, theme, thinking, and show-images selector layouts by using configurable select-list primary column sizing ([#2154](https://github.com/badlogic/pi-mono/pull/2154) by [@markusylisiurunen](https://github.com/markusylisiurunen))

### Fixed

- Fixed fuzzy `edit` matching to normalize Unicode compatibility variants before comparison, reducing false "oldText not found" failures for text such as CJK and full-width characters ([#2044](https://github.com/badlogic/pi-mono/issues/2044))
- Fixed `/model <ref>` exact matching and picker search to recognize canonical `provider/model` references when model IDs themselves contain `/`, such as LM Studio models like `unsloth/qwen3.5-35b-a3b` ([#2174](https://github.com/badlogic/pi-mono/issues/2174))
- Fixed Anthropic OAuth manual login and token refresh by using the localhost callback URI for pasted redirect/code flows and omitting `scope` from refresh-token requests ([#2169](https://github.com/badlogic/pi-mono/issues/2169))
- Fixed stale scrollback remaining after session switches by clearing the screen before wiping scrollback ([#2155](https://github.com/badlogic/pi-mono/pull/2155) by [@Perlence](https://github.com/Perlence))
- Fixed extra blank lines after markdown block elements in rendered output ([#2152](https://github.com/badlogic/pi-mono/pull/2152) by [@markusylisiurunen](https://github.com/markusylisiurunen))

## [0.58.1] - 2026-03-14

### Added

- Added `pi uninstall` alias for `pi install --uninstall` convenience

### Fixed

- Fixed OpenAI Codex websocket protocol to include required headers and properly terminate SSE streams on connection close ([#1961](https://github.com/badlogic/pi-mono/issues/1961))
- Fixed WSL clipboard image fallback to properly handle missing clipboard utilities and permission errors ([#1722](https://github.com/badlogic/pi-mono/issues/1722))
- Fixed extension `session_start` hook firing before TUI was ready, causing UI operations in `session_start` handlers to fail ([#2035](https://github.com/badlogic/pi-mono/issues/2035))
- Fixed Windows shell and path handling for package manager operations and autocomplete to properly handle drive letters and mixed path separators
- Fixed Bedrock prompt caching being enabled for non-Claude models, causing API errors ([#2053](https://github.com/badlogic/pi-mono/issues/2053))
- Fixed Qwen models via OpenAI-compatible providers by adding `qwen-chat-template` compat mode that uses Qwen's native chat template format ([#2020](https://github.com/badlogic/pi-mono/issues/2020))
- Fixed Bedrock unsigned thinking replay to handle edge cases with empty or malformed thinking blocks ([#2063](https://github.com/badlogic/pi-mono/issues/2063))
- Fixed headless clipboard fallback logging spurious errors in non-interactive environments ([#2056](https://github.com/badlogic/pi-mono/issues/2056))
- Fixed `models.json` provider compat flags not being honored when loading custom model definitions ([#2062](https://github.com/badlogic/pi-mono/issues/2062))
- Fixed xhigh reasoning effort detection for Claude Opus 4.6 to match by model ID instead of requiring explicit capability flag ([#2040](https://github.com/badlogic/pi-mono/issues/2040))
- Fixed prompt cwd containing Windows backslashes breaking bash tool execution by normalizing to forward slashes ([#2080](https://github.com/badlogic/pi-mono/issues/2080))
- Fixed editor paste to preserve literal content instead of normalizing newlines, preventing content corruption for text with embedded escape sequences ([#2064](https://github.com/badlogic/pi-mono/issues/2064))
- Fixed skill discovery recursing past skill root directories when nested SKILL.md files exist ([#2075](https://github.com/badlogic/pi-mono/issues/2075))
- Fixed tab completion to preserve `./` prefix when completing relative paths ([#2087](https://github.com/badlogic/pi-mono/issues/2087))
- Fixed npm package installs and lookups being tied to the active repository Node version by adding `npmCommand` as an argv-style settings override for package manager operations ([#2072](https://github.com/badlogic/pi-mono/issues/2072))
- Fixed `ctx.ui.getEditorText()` in the extension API returning paste markers (e.g., `[paste #1 +24 lines]`) instead of the actual pasted content ([#2084](https://github.com/badlogic/pi-mono/issues/2084))
- Fixed startup crash when downloading `fd`/`ripgrep` on first run by using `pipeline()` instead of `finished(readable.pipe(writable))` so stream errors from timeouts are caught properly, and increased the download timeout from 10s to 120s ([#2066](https://github.com/badlogic/pi-mono/issues/2066))

## [0.58.0] - 2026-03-14

### New Features

- Claude Opus 4.6, Sonnet 4.6, and related Bedrock models now use a 1M token context window (up from 200K) ([#2135](https://github.com/badlogic/pi-mono/pull/2135) by [@mitsuhiko](https://github.com/mitsuhiko)).
- Extension tool calls now execute in parallel by default, with sequential `tool_call` preflight preserved for extension interception.
- `GOOGLE_CLOUD_API_KEY` environment variable support for the `google-vertex` provider as an alternative to Application Default Credentials ([#1976](https://github.com/badlogic/pi-mono/pull/1976) by [@gordonhwc](https://github.com/gordonhwc)).
- Extensions can supply deterministic session IDs via `newSession()` ([#2130](https://github.com/badlogic/pi-mono/pull/2130) by [@zhahaoyu](https://github.com/zhahaoyu)).

### Added

- Added `GOOGLE_CLOUD_API_KEY` environment variable support for the `google-vertex` provider as an alternative to Application Default Credentials ([#1976](https://github.com/badlogic/pi-mono/pull/1976) by [@gordonhwc](https://github.com/gordonhwc))
- Added custom session ID support in `newSession()` for extensions that need deterministic session paths ([#2130](https://github.com/badlogic/pi-mono/pull/2130) by [@zhahaoyu](https://github.com/zhahaoyu))

### Changed

- Changed extension tool interception to use agent-core `beforeToolCall` and `afterToolCall` hooks instead of wrapper-based interception. Tool calls now execute in parallel by default, extension `tool_call` preflight still runs sequentially, and final tool results are emitted in assistant source order.
- Raised Claude Opus 4.6, Sonnet 4.6, and related Bedrock model context windows from 200K to 1M tokens ([#2135](https://github.com/badlogic/pi-mono/pull/2135) by [@mitsuhiko](https://github.com/mitsuhiko))

### Fixed

- Fixed `tool_call` extension handlers observing stale `sessionManager` state during multi-tool turns by draining queued agent events before each `tool_call` preflight. In parallel tool mode this guarantees state through the current assistant tool-calling message, but not sibling tool results from the same assistant message.
- Fixed interactive input fields backed by the TUI `Input` component to scroll by visual column width for wide Unicode text (CJK, fullwidth characters), preventing rendered line overflow and TUI crashes in places like search and filter inputs ([#1982](https://github.com/badlogic/pi-mono/issues/1982))
- Fixed `shift+tab` and other modified Tab bindings in tmux when `extended-keys-format` is left at the default `xterm`
- Fixed EXIF orientation not being applied during image convert and resize, causing JPEG and WebP images from phone cameras to display rotated or mirrored ([#2105](https://github.com/badlogic/pi-mono/pull/2105) by [@melihmucuk](https://github.com/melihmucuk))
- Fixed the default coding-agent system prompt to include only the current date in ISO format, not the current time, so prompt prefixes stay cacheable across reloads and resumed sessions ([#2131](https://github.com/badlogic/pi-mono/issues/2131))
- Fixed retry regex to match `server_error` and `internal_error` error types from providers, improving automatic retry coverage ([#2117](https://github.com/badlogic/pi-mono/pull/2117) by [@MadKangYu](https://github.com/MadKangYu))
- Fixed example extensions to support `PI_CODING_AGENT_DIR` environment variable for custom agent directory paths ([#2009](https://github.com/badlogic/pi-mono/pull/2009) by [@smithbm2316](https://github.com/smithbm2316))
- Fixed tool result images not being sent in `function_call_output` items for OpenAI Responses API providers, causing image data to be silently dropped in tool results ([#2104](https://github.com/badlogic/pi-mono/issues/2104))
- Fixed assistant content being sent as structured content blocks instead of plain strings in the `openai-completions` provider, causing errors with some OpenAI-compatible backends ([#2008](https://github.com/badlogic/pi-mono/pull/2008) by [@geraldoaax](https://github.com/geraldoaax))
- Fixed error details in OpenAI Responses `response.failed` handler to include status code, error code, and message instead of a generic failure ([#1956](https://github.com/badlogic/pi-mono/pull/1956) by [@drewburr](https://github.com/drewburr))
- Fixed GitHub Copilot device-code login polling to respect OAuth slow-down intervals, wait before the first token poll, and include a clearer clock-drift hint in WSL/VM environments when repeated slow-downs lead to timeout
- Fixed usage statistics not being captured for OpenAI-compatible providers that return usage in `choice.usage` instead of the standard `chunk.usage` (e.g., Moonshot/Kimi) ([#2017](https://github.com/badlogic/pi-mono/issues/2017))
- Fixed editor scroll indicator rendering crash in narrow terminal widths ([#2103](https://github.com/badlogic/pi-mono/pull/2103) by [@haoqixu](https://github.com/haoqixu))
- Fixed tab characters in editor and input paste not being normalized to spaces ([#2027](https://github.com/badlogic/pi-mono/pull/2027), [#1975](https://github.com/badlogic/pi-mono/pull/1975) by [@haoqixu](https://github.com/haoqixu))
- Fixed `wordWrapLine` overflow when wide characters (CJK, fullwidth) fall exactly at the wrap boundary ([#2082](https://github.com/badlogic/pi-mono/pull/2082) by [@haoqixu](https://github.com/haoqixu))
- Fixed paste markers not being treated as atomic segments in editor word wrapping and cursor navigation ([#2111](https://github.com/badlogic/pi-mono/pull/2111) by [@haoqixu](https://github.com/haoqixu))

## [0.57.1] - 2026-03-07

### New Features
- Tree branch folding and segment-jump navigation in `/tree`, with `Ctrl+←`/`Ctrl+→` and `Alt+←`/`Alt+→` shortcuts while `←`/`→` and `Page Up`/`Page Down` remain available for paging. See [docs/tree.md](docs/tree.md) and [docs/keybindings.md](docs/keybindings.md).
- `session_directory` extension event for customizing session directory paths before session manager creation. See [docs/extensions.md](docs/extensions.md).
- Digit keybindings (`0-9`) in the TUI keybinding system, including modified combos like `ctrl+1`. See [docs/keybindings.md](docs/keybindings.md).

### Added
- Added `/tree` branch folding and segment-jump navigation with `Ctrl+←`/`Ctrl+→` and `Alt+←`/`Alt+→`, while keeping `←`/`→` and `Page Up`/`Page Down` for paging ([#1724](https://github.com/badlogic/pi-mono/pull/1724) by [@Perlence](https://github.com/Perlence))
- Added `session_directory` extension event that fires before session manager creation, allowing extensions to customize the session directory path based on cwd and other factors. CLI `--session-dir` flag takes precedence over extension-provided paths ([#1730](https://github.com/badlogic/pi-mono/pull/1730) by [@hjanuschka](https://github.com/hjanuschka)).
- Added digit keys (`0-9`) to the keybinding system, including Kitty CSI-u and xterm `modifyOtherKeys` support for bindings like `ctrl+1` ([#1905](https://github.com/badlogic/pi-mono/issues/1905))

### Fixed
- Fixed custom tool collapsed/expanded rendering in HTML exports. Custom tools that define different collapsed vs expanded displays now render correctly in exported HTML, with expandable sections when both states differ and direct display when only expanded exists ([#1934](https://github.com/badlogic/pi-mono/pull/1934) by [@aliou](https://github.com/aliou))
- Fixed tmux startup guidance and keyboard setup warnings for modified key handling, including Ghostty `shift+enter=text:\n` remap guidance and tmux `extended-keys-format` detection ([#1872](https://github.com/badlogic/pi-mono/issues/1872))
- Fixed z.ai context overflow recovery so `model_context_window_exceeded` errors trigger auto-compaction instead of surfacing as unhandled stop reason failures ([#1937](https://github.com/badlogic/pi-mono/issues/1937))
- Fixed autocomplete selection ignoring typed text: highlight now follows the first prefix match as the user types, and exact matches are always selected on Enter ([#1931](https://github.com/badlogic/pi-mono/pull/1931) by [@aliou](https://github.com/aliou))
- Fixed slash-command Tab completion to immediately open argument completions when available ([#1481](https://github.com/badlogic/pi-mono/pull/1481) by [@barapa](https://github.com/barapa))
- Fixed explicit `pi -e <path>` extensions losing command and tool conflicts to discovered extensions by giving CLI-loaded extensions higher precedence ([#1896](https://github.com/badlogic/pi-mono/issues/1896))
- Fixed Windows external editor launch for `Ctrl+G` and `ctx.ui.editor()` so shell-based commands like `EDITOR="code --wait"` work correctly ([#1925](https://github.com/badlogic/pi-mono/issues/1925))

## [0.57.0] - 2026-03-07

### New Features

- Extensions can intercept and modify provider request payloads via `before_provider_request`. See [docs/extensions.md#before_provider_request](docs/extensions.md#before_provider_request).
- Extension UIs can use non-capturing overlays with explicit focus control via `OverlayOptions.nonCapturing` and `OverlayHandle.focus()` / `unfocus()` / `isFocused()`. See [docs/extensions.md](docs/extensions.md) and [../tui/README.md](../tui/README.md).
- RPC mode now uses strict LF-only JSONL framing for robust payload handling. See [docs/rpc.md](docs/rpc.md).

### Breaking Changes

- RPC mode now uses strict LF-delimited JSONL framing. Clients must split records on `\n` only instead of using generic line readers such as Node `readline`, which also split on Unicode separators inside JSON payloads ([#1911](https://github.com/badlogic/pi-mono/issues/1911))

### Added

- Added `before_provider_request` extension hook so extensions can inspect or replace provider payloads before requests are sent, with an example in `examples/extensions/provider-payload.ts`
- Added non-capturing overlay focus control for extension UIs via `OverlayOptions.nonCapturing` and `OverlayHandle.focus()` / `unfocus()` / `isFocused()` ([#1916](https://github.com/badlogic/pi-mono/pull/1916) by [@nicobailon](https://github.com/nicobailon))

### Changed

- Overlay compositing in extension UIs now uses focus order so focused overlays render on top while preserving stack semantics for show/hide behavior ([#1916](https://github.com/badlogic/pi-mono/pull/1916) by [@nicobailon](https://github.com/nicobailon))

### Fixed

- Fixed RPC mode stdin/stdout framing to use strict LF-delimited JSONL instead of `readline`, so payloads containing `U+2028` or `U+2029` no longer corrupt command or event streams ([#1911](https://github.com/badlogic/pi-mono/issues/1911))
- Fixed automatic overlay focus restoration in extension UIs to skip non-capturing overlays, and fixed overlay hide behavior to only reassign focus when the hidden overlay had focus ([#1916](https://github.com/badlogic/pi-mono/pull/1916) by [@nicobailon](https://github.com/nicobailon))
- Fixed `pi config` misclassifying `~/.agents/skills` as project-scoped in non-git directories under `$HOME`, so toggling those skills no longer writes project overrides to `.pi/settings.json` ([#1915](https://github.com/badlogic/pi-mono/issues/1915))

## [0.56.3] - 2026-03-06

### New Features

- `claude-sonnet-4-6` model available via the `google-antigravity` provider ([#1859](https://github.com/badlogic/pi-mono/issues/1859))
- Custom editors can now define their own `onEscape`/`onCtrlD` handlers without being overwritten by app defaults, enabling vim-mode extensions ([#1838](https://github.com/badlogic/pi-mono/issues/1838))
- Shift+Enter and Ctrl+Enter now work inside tmux via xterm modifyOtherKeys fallback ([docs/tmux.md](docs/tmux.md), [#1872](https://github.com/badlogic/pi-mono/issues/1872))
- Auto-compaction is now resilient to persistent API errors (e.g. 529 overloaded) and no longer retriggers spuriously after compaction ([#1834](https://github.com/badlogic/pi-mono/issues/1834), [#1860](https://github.com/badlogic/pi-mono/issues/1860))

### Added

- Added `claude-sonnet-4-6` model for the `google-antigravity` provider ([#1859](https://github.com/badlogic/pi-mono/issues/1859)).
- Added [tmux setup documentation](docs/tmux.md) for modified enter key support ([#1872](https://github.com/badlogic/pi-mono/issues/1872))

### Fixed

- Fixed custom editors having their `onEscape`/`onCtrlD` handlers unconditionally overwritten by app-level defaults, making vim-style escape handling impossible ([#1838](https://github.com/badlogic/pi-mono/issues/1838))
- Fixed auto-compaction retriggering on the first prompt after compaction due to stale pre-compaction assistant usage ([#1860](https://github.com/badlogic/pi-mono/issues/1860) by [@joelhooks](https://github.com/joelhooks))
- Fixed sessions never auto-compacting when hitting persistent API errors (e.g. 529 overloaded) by estimating context size from the last successful response ([#1834](https://github.com/badlogic/pi-mono/issues/1834))
- Fixed compaction summarization requests exceeding context limits by truncating tool results to 2k chars ([#1796](https://github.com/badlogic/pi-mono/issues/1796))
- Fixed `/new` leaving startup header content, including the changelog, visible after starting a fresh session ([#1880](https://github.com/badlogic/pi-mono/issues/1880))
- Fixed misleading docs and example implying that returning `{ isError: true }` from a tool's `execute` function marks the execution as failed; errors must be signaled by throwing ([#1881](https://github.com/badlogic/pi-mono/issues/1881))
- Fixed model switches through non-reasoning models to preserve the saved default thinking level instead of persisting a capability-forced `off` clamp ([#1864](https://github.com/badlogic/pi-mono/issues/1864))
- Fixed parallel pi processes failing with false "No API key found" errors due to immediate lockfile contention on `auth.json` and `settings.json` ([#1871](https://github.com/badlogic/pi-mono/issues/1871))
- Fixed OpenAI Responses reasoning replay regression that broke multi-turn reasoning continuity ([#1878](https://github.com/badlogic/pi-mono/issues/1878))

## [0.56.2] - 2026-03-05

### New Features

- GPT-5.4 support across `openai`, `openai-codex`, `azure-openai-responses`, and `opencode`, with `gpt-5.4` now the default for `openai` and `openai-codex` ([README.md](README.md), [docs/providers.md](docs/providers.md)).
- `treeFilterMode` setting to choose the default `/tree` filter mode (`default`, `no-tools`, `user-only`, `labeled-only`, `all`) ([docs/settings.md](docs/settings.md), [#1852](https://github.com/badlogic/pi-mono/pull/1852) by [@lajarre](https://github.com/lajarre)).
- Mistral native conversations integration with SDK-backed provider behavior, preserving Mistral-specific thinking and replay semantics ([README.md](README.md), [docs/providers.md](docs/providers.md), [#1716](https://github.com/badlogic/pi-mono/issues/1716)).

### Added

- Added `gpt-5.4` model availability for `openai`, `openai-codex`, `azure-openai-responses`, and `opencode` providers.
- Added `gpt-5.3-codex` fallback model availability for `github-copilot` until upstream model catalogs include it ([#1853](https://github.com/badlogic/pi-mono/issues/1853)).
- Added `treeFilterMode` setting to choose the default `/tree` filter mode (`default`, `no-tools`, `user-only`, `labeled-only`, `all`) ([#1852](https://github.com/badlogic/pi-mono/pull/1852) by [@lajarre](https://github.com/lajarre)).

### Changed

- Updated the default models for the `openai` and `openai-codex` providers to `gpt-5.4`.

### Fixed

- Fixed GPT-5.3 Codex follow-up turns dropping OpenAI Responses assistant `phase` metadata by preserving replayable signatures in session history and forwarding `phase` back to the Responses API ([#1819](https://github.com/badlogic/pi-mono/issues/1819)).
- Fixed OpenAI Responses replay to omit empty thinking blocks, avoiding invalid no-op reasoning items in follow-up turns.
- Updated Mistral integration to use the native SDK-backed provider and conversations API, including coding-agent model/provider wiring and Mistral setup documentation ([#1716](https://github.com/badlogic/pi-mono/issues/1716)).
- Fixed Antigravity reliability: endpoint cascade on 403/404, added autopush sandbox fallback, removed extra fingerprint headers ([#1830](https://github.com/badlogic/pi-mono/issues/1830)).
- Fixed `@mariozechner/pi-ai/oauth` extension imports in published installs by resolving the subpath directly from built `dist` files instead of package-root wrapper shims ([#1856](https://github.com/badlogic/pi-mono/issues/1856)).
- Fixed Gemini 3 multi-turn tool use losing structured context by using `skip_thought_signature_validator` sentinel for unsigned function calls instead of text fallback ([#1829](https://github.com/badlogic/pi-mono/issues/1829)).
- Fixed model selector filter not accepting typed characters in VS Code 1.110+ due to missing Kitty CSI-u printable decoding in the `Input` component ([#1857](https://github.com/badlogic/pi-mono/issues/1857))
- Fixed editor/footer visibility drift during terminal resize by forcing full redraws when terminal width or height changes ([#1844](https://github.com/badlogic/pi-mono/pull/1844) by [@ghoulr](https://github.com/ghoulr)).
- Fixed footer width truncation for wide Unicode text (session name, model, provider) to prevent TUI crashes from rendered lines exceeding terminal width ([#1833](https://github.com/badlogic/pi-mono/issues/1833)).
- Fixed Windows write preview background artifacts by normalizing CRLF content (`\r\n`) to LF for display rendering in tool output previews ([#1854](https://github.com/badlogic/pi-mono/issues/1854)).

## [0.56.1] - 2026-03-05

### Fixed

- Fixed extension alias fallback resolution to use ESM-aware resolution for `jiti` aliases in global installs ([#1821](https://github.com/badlogic/pi-mono/pull/1821) by [@Perlence](https://github.com/Perlence))
- Fixed markdown blockquote rendering to isolate blockquote styling from default text style, preventing style leakage.

## [0.56.0] - 2026-03-04

### New Features

- Added OpenCode Go provider support with `opencode-go` model defaults and `OPENCODE_API_KEY` environment variable support ([docs/providers.md](docs/providers.md), [#1757](https://github.com/badlogic/pi-mono/issues/1757)).
- Added `branchSummary.skipPrompt` setting to skip branch summarization prompts during tree navigation ([docs/settings.md](docs/settings.md), [#1792](https://github.com/badlogic/pi-mono/issues/1792)).
- Added `gemini-3.1-flash-lite-preview` fallback model availability for Google provider catalogs when upstream model metadata lags ([README.md](README.md), [#1785](https://github.com/badlogic/pi-mono/issues/1785)).

### Breaking Changes

- Changed scoped model thinking semantics. Scoped entries without an explicit `:<thinking>` suffix now inherit the current session thinking level when selected, instead of applying a startup-captured default.
- Moved Node OAuth runtime exports off the top-level `@mariozechner/pi-ai` entry. OAuth login and refresh must be imported from `@mariozechner/pi-ai/oauth` ([#1814](https://github.com/badlogic/pi-mono/issues/1814)).

### Added

- Added `branchSummary.skipPrompt` setting to skip the summary prompt when navigating branches ([#1792](https://github.com/badlogic/pi-mono/issues/1792)).
- Added OpenCode Go provider support with `opencode-go` model defaults and `OPENCODE_API_KEY` environment variable support ([#1757](https://github.com/badlogic/pi-mono/issues/1757)).
- Added `gemini-3.1-flash-lite-preview` fallback model availability in provider catalogs when upstream catalogs lag ([#1785](https://github.com/badlogic/pi-mono/issues/1785)).

### Changed

- Updated Antigravity Gemini 3.1 model metadata and request headers to match upstream behavior.

### Fixed

- Fixed IME hardware cursor positioning in the custom extension editor (`ctx.ui.editor()` / extension editor dialog) by propagating focus to the internal `Editor`, preventing the terminal cursor from getting stuck at the bottom-right during composition.
- Added OSC 133 semantic zone markers around rendered user messages to support terminal navigation between prompts in iTerm2, WezTerm, Kitty, Ghostty, and other compatible terminals ([#1805](https://github.com/badlogic/pi-mono/issues/1805)).
- Fixed markdown blockquotes dropping nested list content in the TUI renderer ([#1787](https://github.com/badlogic/pi-mono/issues/1787)).
- Fixed TUI width handling for regional indicator symbols to prevent wrap drift and stale characters during streaming ([#1783](https://github.com/badlogic/pi-mono/issues/1783)).
- Fixed Kitty CSI-u handling to ignore unsupported modifiers so modifier-only events do not insert printable characters ([#1807](https://github.com/badlogic/pi-mono/issues/1807)).
- Fixed single-line paste handling to insert text atomically and avoid repeated `@` autocomplete scans on large pastes ([#1812](https://github.com/badlogic/pi-mono/issues/1812)).
- Fixed extension loading with the new `@mariozechner/pi-ai/oauth` export path by aliasing the oauth subpath in the extension loader and development path mapping ([#1814](https://github.com/badlogic/pi-mono/issues/1814)).
- Fixed browser-safe provider loading regressions by preloading the Bedrock provider module in compiled Bun binaries and rebuilding binaries against fresh workspace dependencies ([#1814](https://github.com/badlogic/pi-mono/issues/1814)).
- Fixed GNU screen terminal detection by downgrading theme output to 256-color mode for `screen*` TERM values ([#1809](https://github.com/badlogic/pi-mono/issues/1809)).
- Fixed branch summarization queue handling so messages typed while summaries are generated are processed correctly ([#1803](https://github.com/badlogic/pi-mono/issues/1803)).
- Fixed compaction summary requests to avoid reasoning output for non-reasoning models ([#1793](https://github.com/badlogic/pi-mono/issues/1793)).
- Fixed overflow auto-compaction cascades so a single overflow does not trigger repeated compaction loops.
- Fixed `models.json` to allow provider-scoped custom model ids and model-level `baseUrl` overrides ([#1759](https://github.com/badlogic/pi-mono/issues/1759), [#1777](https://github.com/badlogic/pi-mono/issues/1777)).
- Fixed session selector display sanitization by stripping control characters from session display text ([#1747](https://github.com/badlogic/pi-mono/issues/1747)).
- Fixed Groq Qwen3 reasoning effort mapping for OpenAI-compatible models ([#1745](https://github.com/badlogic/pi-mono/issues/1745)).
- Fixed Bedrock `AWS_PROFILE` region resolution by honoring profile `region` values ([#1800](https://github.com/badlogic/pi-mono/issues/1800)).
- Fixed Gemini 3.1 thinking-level detection for `google` and `google-vertex` providers ([#1785](https://github.com/badlogic/pi-mono/issues/1785)).
- Fixed browser bundling compatibility for `@mariozechner/pi-ai` by removing Node-only side effects from default browser import paths ([#1814](https://github.com/badlogic/pi-mono/issues/1814)).
## [0.55.4] - 2026-03-02

### New Features

- Runtime tool registration now applies immediately in active sessions. Tools registered via `pi.registerTool()` after startup are available to `pi.getAllTools()` and the LLM without `/reload` ([docs/extensions.md](docs/extensions.md), [examples/extensions/dynamic-tools.ts](examples/extensions/dynamic-tools.ts), [#1720](https://github.com/badlogic/pi-mono/issues/1720)).
- Tool definitions can customize the default system prompt with `promptSnippet` (`Available tools`) and `promptGuidelines` (`Guidelines`) while the tool is active ([docs/extensions.md](docs/extensions.md), [#1720](https://github.com/badlogic/pi-mono/issues/1720)).
- Custom tool renderers can suppress transcript output without leaving extra spacing or empty transcript footprint in interactive rendering ([docs/extensions.md](docs/extensions.md), [#1719](https://github.com/badlogic/pi-mono/pull/1719)).

### Added

- Added optional `promptSnippet` to `ToolDefinition` for one-line entries in the default system prompt's `Available tools` section. Active extension tools appear there when registered and active ([#1237](https://github.com/badlogic/pi-mono/pull/1237) by [@semtexzv](https://github.com/semtexzv)).
- Added optional `promptGuidelines` to `ToolDefinition` so active tools can append tool-specific bullets to the default system prompt `Guidelines` section ([#1720](https://github.com/badlogic/pi-mono/issues/1720)).

### Fixed

- Fixed `pi.registerTool()` dynamic registration after session initialization. Tools registered in `session_start` and later handlers now refresh immediately, become active, and are visible to the LLM without `/reload` ([#1720](https://github.com/badlogic/pi-mono/issues/1720))
- Fixed session message persistence ordering by serializing `AgentSession` event processing, preventing `toolResult` entries from being written before their corresponding assistant tool-call messages when extension handlers are asynchronous ([#1717](https://github.com/badlogic/pi-mono/issues/1717))
- Fixed spacing artifacts when custom tool renderers intentionally suppress per-call transcript output, including extra blank rows in interactive streaming and non-zero transcript footprint for empty custom renders ([#1719](https://github.com/badlogic/pi-mono/pull/1719) by [@alasano](https://github.com/alasano))
- Fixed `session.prompt()` returning before retry completion by creating the retry promise synchronously at `agent_end` dispatch, which closes a race when earlier queued event handlers are async ([#1726](https://github.com/badlogic/pi-mono/pull/1726) by [@pasky](https://github.com/pasky))

## [0.55.3] - 2026-02-27

### Fixed

- Changed the default image paste keybinding on Windows to `alt+v` to avoid `ctrl+v` conflicts with terminal paste behavior ([#1682](https://github.com/badlogic/pi-mono/pull/1682) by [@mrexodia](https://github.com/mrexodia)).

## [0.55.2] - 2026-02-27

### New Features

- Extensions can dynamically remove custom providers via `pi.unregisterProvider(name)`, restoring any built-in models that were overridden, without requiring `/reload` ([docs](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/custom-provider.md)).
- `pi.registerProvider()` now takes effect immediately when called outside the initial extension load phase (e.g. from a command handler), removing the need for `/reload` after late registrations.

### Added

- `pi.unregisterProvider(name)` removes a dynamically registered provider and its models from the registry without requiring `/reload`. Built-in models that were overridden by the provider are restored ([#1669](https://github.com/badlogic/pi-mono/pull/1669) by [@aliou](https://github.com/aliou)).

### Fixed

- `pi.registerProvider()` now takes effect immediately when called after the initial extension load phase (e.g. from a command handler). Previously the registration sat in a pending queue that was never flushed until the next `/reload` ([#1669](https://github.com/badlogic/pi-mono/pull/1669) by [@aliou](https://github.com/aliou)).
- Fixed duplicate session headers when forking from a point before any assistant message. `createBranchedSession` now defers file creation to `_persist()` when the branched path has no assistant message, matching the `newSession()` contract ([#1672](https://github.com/badlogic/pi-mono/pull/1672) by [@w-winter](https://github.com/w-winter)).
- Fixed SIGINT being delivered to pi while the process is suspended (e.g. via `ctrl+z`), which could corrupt terminal state on resume ([#1668](https://github.com/badlogic/pi-mono/pull/1668) by [@aliou](https://github.com/aliou)).
- Fixed Z.ai thinking control using wrong parameter name, causing thinking to always be enabled and wasting tokens/latency ([#1674](https://github.com/badlogic/pi-mono/pull/1674) by [@okuyam2y](https://github.com/okuyam2y))
- Fixed `redacted_thinking` blocks being silently dropped during Anthropic streaming, and related issues with interleaved-thinking beta headers and temperature being sent alongside extended thinking ([#1665](https://github.com/badlogic/pi-mono/pull/1665) by [@tctev](https://github.com/tctev))
- Fixed `(external, cli)` user-agent flag causing 401 errors on Anthropic setup-token endpoint ([#1677](https://github.com/badlogic/pi-mono/pull/1677) by [@LazerLance777](https://github.com/LazerLance777))
- Fixed crash when OpenAI-compatible provider returns a chunk with no `choices` array ([#1671](https://github.com/badlogic/pi-mono/issues/1671))

## [0.55.1] - 2026-02-26

### New Features

- Added offline startup mode via `--offline` (or `PI_OFFLINE`) to disable startup network operations, with startup network timeouts to avoid hangs in restricted or offline environments.
- Added `gemini-3.1-pro-preview` model support to the `google-gemini-cli` provider ([#1599](https://github.com/badlogic/pi-mono/pull/1599) by [@audichuang](https://github.com/audichuang)).

### Fixed

- Fixed offline startup hangs by adding offline startup behavior and network timeouts during managed tool setup ([#1631](https://github.com/badlogic/pi-mono/pull/1631) by [@mcollina](https://github.com/mcollina))
- Fixed Windows VT input initialization in ESM by loading koffi via createRequire, avoiding runtime and bundling issues in end-user environments ([#1627](https://github.com/badlogic/pi-mono/pull/1627) by [@kaste](https://github.com/kaste))
- Fixed managed `fd`/`rg` bootstrap on Windows in Git Bash by using `extract-zip` for `.zip` archives, searching extracted layouts more robustly, and isolating extraction temp directories to avoid concurrent download races ([#1348](https://github.com/badlogic/pi-mono/issues/1348))
- Fixed extension loading on Windows when resolving `@sinclair/typebox` aliases so subpath imports like `@sinclair/typebox/compiler` resolve correctly.
- Fixed adaptive thinking for Claude Sonnet 4.6 in Anthropic and Bedrock providers, and clamped unsupported `xhigh` effort values to supported levels ([#1548](https://github.com/badlogic/pi-mono/pull/1548) by [@tctev](https://github.com/tctev))
- Fixed Vertex ADC credential detection race by avoiding caching a false negative during async import initialization ([#1550](https://github.com/badlogic/pi-mono/pull/1550) by [@jeremiahgaylord-web](https://github.com/jeremiahgaylord-web))
- Fixed subagent extension example to resolve user agents from the configured agent directory instead of hardcoded paths ([#1559](https://github.com/badlogic/pi-mono/pull/1559) by [@tianshuwang](https://github.com/tianshuwang))

## [0.55.0] - 2026-02-24

### Breaking Changes

- Resource precedence for extensions, skills, prompts, themes, and slash-command name collisions is now project-first (`cwd/.pi`) before user-global (`~/.pi/agent`). If you relied on global resources overriding project resources with the same names, rename or reorder your resources.
- Extension registration conflicts no longer unload the entire later extension. All extensions stay loaded, and conflicting command/tool/flag names are resolved by first registration in load order.

## [0.54.2] - 2026-02-23

### Fixed

- Fixed `.pi` folder being created unnecessarily when only reading settings. The folder is now only created when writing project-specific settings.
- Fixed extension-driven runtime theme changes to persist in settings so `/settings` reflects the active `currentTheme` after `ctx.ui.setTheme(...)` ([#1483](https://github.com/badlogic/pi-mono/pull/1483) by [@ferologics](https://github.com/ferologics))
- Fixed interactive mode freezes during large streaming `write` tool calls by using incremental syntax highlighting while partial arguments stream, with a final full re-highlight after tool-call arguments complete.

## [0.54.1] - 2026-02-22

### Fixed

- Externalized koffi from bun binary builds, reducing archive sizes by ~15MB per platform (e.g. darwin-arm64: 43MB -> 28MB). Koffi's Windows-only `.node` file is now shipped alongside the Windows binary only.

## [0.54.0] - 2026-02-19

### Added

- Added default skill auto-discovery for `.agents/skills` locations. Pi now discovers project skills from `.agents/skills` in `cwd` and ancestor directories (up to git repo root, or filesystem root when not in a repo), and global skills from `~/.agents/skills`, in addition to existing `.pi` skill paths.

## [0.53.1] - 2026-02-19

### Changed

- Added Gemini 3.1 model catalog entries for all built-in providers that currently expose it: `google`, `google-vertex`, `opencode`, `openrouter`, and `vercel-ai-gateway`.
- Added Claude Opus 4.6 Thinking to the `google-antigravity` model catalog.

## [0.53.0] - 2026-02-17

### Breaking Changes

- `SettingsManager` persistence semantics changed for SDK consumers. Setters now update in-memory state immediately and queue disk writes. Code that requires durable on-disk settings must call `await settingsManager.flush()`.
- `AuthStorage` constructor is no longer public. Use static factories (`AuthStorage.create(...)`, `AuthStorage.fromStorage(...)`, `AuthStorage.inMemory(...)`). This breaks code that used `new AuthStorage(...)` directly.

### Added

- Added `SettingsManager.drainErrors()` for caller-controlled settings I/O error handling without manager-side console output.
- Added auth storage backends (`FileAuthStorageBackend`, `InMemoryAuthStorageBackend`) and `AuthStorage.fromStorage(...)` for storage-first auth persistence wiring.
- Added Anthropic `claude-sonnet-4-6` model fallback entry to generated model definitions.

### Changed

- `SettingsManager` now uses scoped storage abstraction with per-scope locked read/merge/write persistence for global and project settings.

### Fixed

- Fixed project settings persistence to preserve unrelated external edits via merge-on-write, while still applying in-memory changes for modified keys.
- Fixed auth credential persistence to preserve unrelated external edits to `auth.json` via locked read/merge/write updates.
- Fixed auth load/persist error surfacing by buffering errors and exposing them via `AuthStorage.drainErrors()`.

## [0.52.12] - 2026-02-13

### Added

- Added `transport` setting (`"sse"`, `"websocket"`, `"auto"`) to `/settings` and `settings.json` for providers that support multiple transports (currently `openai-codex` via OpenAI Codex Responses).

### Changed

- Interactive mode now applies transport changes immediately to the active agent session.
- Settings migration now maps legacy `websockets: boolean` to the new `transport` setting.

## [0.52.11] - 2026-02-13

### Added

- Added MiniMax M2.5 model entries for `minimax`, `minimax-cn`, `openrouter`, and `vercel-ai-gateway` providers, plus `minimax-m2.5-free` for `opencode`.

## [0.52.10] - 2026-02-12

### New Features

- Extension terminal input interception via `terminal_input`, allowing extensions to consume or transform raw input before normal TUI handling. See [docs/extensions.md](docs/extensions.md).
- Expanded CLI model selection: `--model` now supports `provider/id`, fuzzy matching, and `:<thinking>` suffixes. See [README.md](README.md) and [docs/models.md](docs/models.md).
- Safer package source handling with stricter git source parsing and improved local path normalization. See [docs/packages.md](docs/packages.md).
- New built-in model definition `gpt-5.3-codex-spark` for OpenAI and OpenAI Codex providers.
- Improved OpenAI stream robustness for malformed trailing tool-call JSON in partial chunks.
- Added built-in GLM-5 model support via z.ai and OpenRouter provider catalogs.

### Breaking Changes

- `ContextUsage.tokens` and `ContextUsage.percent` are now `number | null`. After compaction, context token count is unknown until the next LLM response, so these fields return `null`. Extensions that read `ContextUsage` must handle the `null` case. Removed `usageTokens`, `trailingTokens`, and `lastUsageIndex` fields from `ContextUsage` (implementation details that should not have been public) ([#1382](https://github.com/badlogic/pi-mono/pull/1382) by [@ferologics](https://github.com/ferologics))
- Git source parsing is now strict without `git:` prefix: only protocol URLs are treated as git (`https://`, `http://`, `ssh://`, `git://`). Shorthand sources like `github.com/org/repo` and `git@github.com:org/repo` now require the `git:` prefix. ([#1426](https://github.com/badlogic/pi-mono/issues/1426))

### Added

- Added extension event forwarding for message and tool execution lifecycles (`message_start`, `message_update`, `message_end`, `tool_execution_start`, `tool_execution_update`, `tool_execution_end`) ([#1375](https://github.com/badlogic/pi-mono/pull/1375) by [@sumeet](https://github.com/sumeet))
- Added `terminal_input` extension event to intercept, consume, or transform raw terminal input before normal TUI handling.
- Added `gpt-5.3-codex-spark` model definition for OpenAI and OpenAI Codex providers (research preview).

### Changed

- Routed GitHub Copilot Claude 4.x models through Anthropic Messages API, with updated Copilot header handling for Claude model requests.

### Fixed

- Fixed context usage percentage in footer showing stale pre-compaction values. After compaction the footer now shows `?/200k` until the next LLM response provides accurate usage ([#1382](https://github.com/badlogic/pi-mono/pull/1382) by [@ferologics](https://github.com/ferologics))
- Fixed `_checkCompaction()` using the first compaction entry instead of the latest, which could cause incorrect overflow detection with multiple compactions ([#1382](https://github.com/badlogic/pi-mono/pull/1382) by [@ferologics](https://github.com/ferologics))
- `--model` now works without `--provider`, supports `provider/id` syntax, fuzzy matching, and `:<thinking>` suffix (e.g., `--model sonnet:high`, `--model openai/gpt-4o`) ([#1350](https://github.com/badlogic/pi-mono/pull/1350) by [@mitsuhiko](https://github.com/mitsuhiko))
- Fixed local package path normalization for extension sources while tightening git source parsing rules ([#1426](https://github.com/badlogic/pi-mono/issues/1426))
- Fixed extension terminal input listeners not being cleared during session resets, which could leave stale handlers active.
- Fixed Termux bootstrap package name for `fd` installation ([#1433](https://github.com/badlogic/pi-mono/pull/1433))
- Fixed `@` file autocomplete fuzzy matching to prioritize path-prefix and segment matches for nested paths ([#1423](https://github.com/badlogic/pi-mono/issues/1423))
- Fixed OpenAI streaming tool-call parsing to tolerate malformed trailing JSON in partial chunks ([#1424](https://github.com/badlogic/pi-mono/issues/1424))

## [0.52.9] - 2026-02-08

### New Features

- Extensions can trigger a full runtime reload via `ctx.reload()`, useful for hot-reloading configuration or restarting the agent. See [docs/extensions.md](docs/extensions.md) and the [`reload-runtime` example](examples/extensions/reload-runtime.ts) ([#1371](https://github.com/badlogic/pi-mono/issues/1371))
- Short CLI disable aliases: `-ne` (`--no-extensions`), `-ns` (`--no-skills`), and `-np` (`--no-prompt-templates`) for faster interactive usage and scripting.
- `/export` HTML now includes collapsible tool input schemas (parameter names, types, and descriptions), improving session review and sharing workflows ([#1416](https://github.com/badlogic/pi-mono/pull/1416) by [@marchellodev](https://github.com/marchellodev)).
- `pi.getAllTools()` now exposes tool parameters in addition to name and description, enabling richer extension integrations ([#1416](https://github.com/badlogic/pi-mono/pull/1416) by [@marchellodev](https://github.com/marchellodev)).

### Added

- Added `ctx.reload()` to the extension API for programmatic runtime reload ([#1371](https://github.com/badlogic/pi-mono/issues/1371))
- Added short aliases for disable flags: `-ne` for `--no-extensions`, `-ns` for `--no-skills`, `-np` for `--no-prompt-templates`
- `/export` HTML now includes tool input schema (parameter names, types, descriptions) in a collapsible section under each tool ([#1416](https://github.com/badlogic/pi-mono/pull/1416) by [@marchellodev](https://github.com/marchellodev))
- `pi.getAllTools()` now returns tool parameters in addition to name and description ([#1416](https://github.com/badlogic/pi-mono/pull/1416) by [@marchellodev](https://github.com/marchellodev))

### Fixed

- Fixed extension source parsing so dot-prefixed local paths (for example `.pi/extensions/foo.ts`) are treated as local paths instead of git URLs
- Fixed fd/rg download failing on Windows due to `unzip` not being available; now uses `tar` for both `.tar.gz` and `.zip` extraction, with proper error reporting ([#1348](https://github.com/badlogic/pi-mono/issues/1348))
- Fixed RPC mode documentation incorrectly stating `ctx.hasUI` is `false`; it is `true` because dialog and fire-and-forget UI methods work via the RPC sub-protocol. Also documented missing unsupported/degraded methods (`pasteToEditor`, `getAllThemes`, `getTheme`, `setTheme`) ([#1411](https://github.com/badlogic/pi-mono/pull/1411) by [@aliou](https://github.com/aliou))
- Fixed `rg` not available in bash tool by downloading it at startup alongside `fd` ([#1348](https://github.com/badlogic/pi-mono/issues/1348))
- Fixed `custom-compaction` example to use `ModelRegistry` ([#1387](https://github.com/badlogic/pi-mono/issues/1387))
- Google providers now support full JSON Schema in tool declarations (anyOf, oneOf, const, etc.) ([#1398](https://github.com/badlogic/pi-mono/issues/1398) by [@jarib](https://github.com/jarib))
- Reverted incorrect Antigravity model change: `claude-opus-4-6-thinking` back to `claude-opus-4-5-thinking` (model does not exist on Antigravity endpoint)
- Updated the Antigravity system instruction to a more compact version for Google Gemini CLI compatibility
- Corrected opencode context windows for Claude Sonnet 4 and 4.5 ([#1383](https://github.com/badlogic/pi-mono/issues/1383))
- Fixed subagent example unknown-agent errors to include available agent names ([#1414](https://github.com/badlogic/pi-mono/pull/1414) by [@dnouri](https://github.com/dnouri))

## [0.52.8] - 2026-02-07

### New Features

- Emacs-style kill ring (`ctrl+k`/`ctrl+y`/`alt+y`) and undo (`ctrl+z`) in the editor input ([#1373](https://github.com/badlogic/pi-mono/pull/1373) by [@Perlence](https://github.com/Perlence))
- OpenRouter `auto` model alias (`openrouter:auto`) for automatic model routing ([#1361](https://github.com/badlogic/pi-mono/pull/1361) by [@yogasanas](https://github.com/yogasanas))
- Extensions can programmatically paste content into the editor via `pasteToEditor` in the extension UI context. See [docs/extensions.md](docs/extensions.md) ([#1351](https://github.com/badlogic/pi-mono/pull/1351) by [@kaofelix](https://github.com/kaofelix))
- `pi <package> --help` and invalid subcommands now show helpful output instead of failing silently ([#1347](https://github.com/badlogic/pi-mono/pull/1347) by [@ferologics](https://github.com/ferologics))

### Added

- Added `pasteToEditor` to extension UI context for programmatic editor paste ([#1351](https://github.com/badlogic/pi-mono/pull/1351) by [@kaofelix](https://github.com/kaofelix))
- Added package subcommand help and friendly error messages for invalid commands ([#1347](https://github.com/badlogic/pi-mono/pull/1347) by [@ferologics](https://github.com/ferologics))
- Added OpenRouter `auto` model alias for automatic model routing ([#1361](https://github.com/badlogic/pi-mono/pull/1361) by [@yogasanas](https://github.com/yogasanas))
- Added kill ring (ctrl+k/ctrl+y/alt+y) and undo (ctrl+z) support to the editor input ([#1373](https://github.com/badlogic/pi-mono/pull/1373) by [@Perlence](https://github.com/Perlence))

### Changed

- Replaced Claude Opus 4.5 with Opus 4.6 as default model ([#1345](https://github.com/badlogic/pi-mono/pull/1345) by [@calvin-hpnet](https://github.com/calvin-hpnet))

### Fixed

- Fixed temporary git package caches (`-e <git-url>`) to refresh on cache hits for unpinned sources, including detached/no-upstream checkouts
- Fixed aborting retries when an extension customizes the editor ([#1364](https://github.com/badlogic/pi-mono/pull/1364) by [@Perlence](https://github.com/Perlence))
- Fixed autocomplete not propagating to custom editors created by extensions ([#1372](https://github.com/badlogic/pi-mono/pull/1372) by [@Perlence](https://github.com/Perlence))
- Fixed extension shutdown to use clean TUI shutdown path, preventing orphaned processes

## [0.52.7] - 2026-02-06

### New Features

- Per-model overrides in `models.json` via `modelOverrides`, allowing customization of built-in provider models without replacing provider model lists. See [docs/models.md#per-model-overrides](docs/models.md#per-model-overrides).
- `models.json` provider `models` now merge with built-in models by `id`, so custom models can be added or replace matching built-ins without full provider replacement. See [docs/models.md#overriding-built-in-providers](docs/models.md#overriding-built-in-providers).
- Bedrock proxy support for unauthenticated endpoints via `AWS_BEDROCK_SKIP_AUTH` and `AWS_BEDROCK_FORCE_HTTP1`. See [docs/providers.md](docs/providers.md).

### Breaking Changes

- Changed `models.json` provider `models` behavior from full replacement to merge-by-id with built-in models. Built-in models are now kept by default, and custom models upsert by `id`.

### Added

- Added `modelOverrides` in `models.json` to customize individual built-in models per provider without full provider replacement ([#1332](https://github.com/badlogic/pi-mono/pull/1332) by [@charles-cooper](https://github.com/charles-cooper))
- Added `AWS_BEDROCK_SKIP_AUTH` and `AWS_BEDROCK_FORCE_HTTP1` environment variables for connecting to unauthenticated Bedrock proxies ([#1320](https://github.com/badlogic/pi-mono/pull/1320) by [@virtuald](https://github.com/virtuald))

### Fixed

- Fixed extra spacing between thinking-only assistant content and subsequent tool execution blocks when assistant messages contain no text
- Fixed queued steering/follow-up/custom messages remaining stuck after threshold auto-compaction by resuming the agent loop when Agent-level queues still contain pending messages ([#1312](https://github.com/badlogic/pi-mono/pull/1312) by [@ferologics](https://github.com/ferologics))
- Fixed `tool_result` extension handlers to chain result patches across handlers instead of last-handler-wins behavior ([#1280](https://github.com/badlogic/pi-mono/issues/1280))
- Fixed compromised auth lock files being handled gracefully instead of crashing auth storage initialization ([#1322](https://github.com/badlogic/pi-mono/issues/1322))
- Fixed Bedrock adaptive thinking handling for Claude Opus 4.6 with interleaved thinking beta responses ([#1323](https://github.com/badlogic/pi-mono/pull/1323) by [@markusylisiurunen](https://github.com/markusylisiurunen))
- Fixed OpenAI Responses API requests to use `store: false` by default to avoid server-side history logging ([#1308](https://github.com/badlogic/pi-mono/issues/1308))
- Fixed interactive mode startup by initializing autocomplete after resources are loaded ([#1328](https://github.com/badlogic/pi-mono/issues/1328))
- Fixed `modelOverrides` merge behavior for nested objects and documented usage details ([#1062](https://github.com/badlogic/pi-mono/issues/1062))

## [0.52.6] - 2026-02-05

### Breaking Changes

- Removed `/exit` command handling. Use `/quit` to exit ([#1303](https://github.com/badlogic/pi-mono/issues/1303))

### Fixed

- Fixed `/quit` being shadowed by fuzzy slash command autocomplete matches from skills by adding `/quit` to built-in command autocomplete ([#1303](https://github.com/badlogic/pi-mono/issues/1303))
- Fixed local package source parsing and settings normalization regression that misclassified relative paths as git URLs and prevented globally installed local packages from loading after restart ([#1304](https://github.com/badlogic/pi-mono/issues/1304))

## [0.52.5] - 2026-02-05

### Fixed

- Fixed thinking level capability detection so Anthropic Opus 4.6 models expose `xhigh` in selectors and cycling

## [0.52.4] - 2026-02-05

### Fixed

- Fixed extensions setting not respecting `package.json` `pi.extensions` manifest when directory is specified directly ([#1302](https://github.com/badlogic/pi-mono/pull/1302) by [@hjanuschka](https://github.com/hjanuschka))

## [0.52.3] - 2026-02-05

### Fixed

- Fixed git package parsing fallback for unknown hosts so enterprise git sources like `git:github.tools.sap/org/repo` are treated as git packages instead of local paths
- Fixed git package `@ref` parsing for shorthand, HTTPS, and SSH source formats, including branch refs with slashes
- Fixed Bedrock default model ID from `us.anthropic.claude-opus-4-6-v1:0` to `us.anthropic.claude-opus-4-6-v1`
- Fixed Bedrock Opus 4.6 model metadata (IDs, cache pricing) and added missing EU profile
- Fixed Claude Opus 4.6 context window metadata to 200000 for Anthropic and OpenCode providers

## [0.52.2] - 2026-02-05

### Changed

- Updated default model for `anthropic` provider to `claude-opus-4-6`
- Updated default model for `openai-codex` provider to `gpt-5.3-codex`
- Updated default model for `amazon-bedrock` provider to `us.anthropic.claude-opus-4-6-v1:0`
- Updated default model for `vercel-ai-gateway` provider to `anthropic/claude-opus-4-6`
- Updated default model for `opencode` provider to `claude-opus-4-6`

## [0.52.1] - 2026-02-05

## [0.52.0] - 2026-02-05

### New Features

- Claude Opus 4.6 model support.
- GPT-5.3 Codex model support (OpenAI Codex provider only).
- SSH URL support for git packages. See [docs/packages.md](docs/packages.md).
- `auth.json` API keys now support shell command resolution (`!command`) and environment variable lookup. See [docs/providers.md](docs/providers.md).
- Model selectors now display the selected model name.

### Added

- API keys in `auth.json` now support shell command resolution (`!command`) and environment variable lookup, matching the behavior in `models.json`
- Added `minimal-mode.ts` example extension demonstrating how to override built-in tool rendering for a minimal display mode
- Added Claude Opus 4.6 model to the model catalog
- Added GPT-5.3 Codex model to the model catalog (OpenAI Codex provider only)
- Added SSH URL support for git packages ([#1287](https://github.com/badlogic/pi-mono/pull/1287) by [@markusn](https://github.com/markusn))
- Model selectors now display the selected model name ([#1275](https://github.com/badlogic/pi-mono/pull/1275) by [@haoqixu](https://github.com/haoqixu))

### Fixed

- Fixed HTML export losing indentation in ANSI-rendered tool output (e.g. JSON code blocks in custom tool results) ([#1269](https://github.com/badlogic/pi-mono/pull/1269) by [@aliou](https://github.com/aliou))
- Fixed images being silently dropped when `prompt()` is called with both `images` and `streamingBehavior` during streaming. `steer()`, `followUp()`, and the corresponding RPC commands now accept optional images. ([#1271](https://github.com/badlogic/pi-mono/pull/1271) by [@aliou](https://github.com/aliou))
- CLI `--help`, `--version`, `--list-models`, and `--export` now exit even if extensions keep the event loop alive ([#1285](https://github.com/badlogic/pi-mono/pull/1285) by [@ferologics](https://github.com/ferologics))
- Fixed crash when models send malformed tool arguments (objects instead of strings) ([#1259](https://github.com/badlogic/pi-mono/issues/1259))
- Fixed custom message expand state not being respected ([#1258](https://github.com/badlogic/pi-mono/pull/1258) by [@Gurpartap](https://github.com/Gurpartap))
- Fixed skill loader to respect .gitignore, .ignore, and .fdignore when scanning directories

## [0.51.6] - 2026-02-04

### New Features

- Configurable resume keybinding action for opening the session resume selector. See [docs/keybindings.md](docs/keybindings.md). ([#1249](https://github.com/badlogic/pi-mono/pull/1249) by [@juanibiapina](https://github.com/juanibiapina))

### Added

- Added `resume` as a configurable keybinding action, allowing users to bind a key to open the session resume selector (like `newSession`, `tree`, and `fork`) ([#1249](https://github.com/badlogic/pi-mono/pull/1249) by [@juanibiapina](https://github.com/juanibiapina))

### Changed

- Slash command menu now triggers on the first line even when other lines have content, allowing commands to be prepended to existing text ([#1227](https://github.com/badlogic/pi-mono/pull/1227) by [@aliou](https://github.com/aliou))

### Fixed

- Ignored unknown skill frontmatter fields when loading skills
- Fixed `/reload` not picking up changes in global settings.json ([#1241](https://github.com/badlogic/pi-mono/issues/1241))
- Fixed forked sessions to persist the user message after forking
- Fixed forked sessions to write to new session files instead of the parent ([#1242](https://github.com/badlogic/pi-mono/issues/1242))
- Fixed local package removal to normalize paths before comparison ([#1243](https://github.com/badlogic/pi-mono/issues/1243))
- Fixed OpenAI Codex Responses provider to respect configured baseUrl ([#1244](https://github.com/badlogic/pi-mono/issues/1244))
- Fixed `/settings` crashing in narrow terminals by handling small widths in the settings list ([#1246](https://github.com/badlogic/pi-mono/pull/1246) by [@haoqixu](https://github.com/haoqixu))
- Fixed Unix bash detection to fall back to PATH lookup when `/bin/bash` is unavailable, including Termux setups ([#1230](https://github.com/badlogic/pi-mono/pull/1230) by [@VaclavSynacek](https://github.com/VaclavSynacek))

## [0.51.5] - 2026-02-04

### Changed

- Changed Bedrock model generation to drop legacy workarounds now handled upstream ([#1239](https://github.com/badlogic/pi-mono/pull/1239) by [@unexge](https://github.com/unexge))

### Fixed

- Fixed Windows package installs regression by using shell execution instead of `.cmd` resolution ([#1220](https://github.com/badlogic/pi-mono/issues/1220))

## [0.51.4] - 2026-02-03

### New Features

- Share URLs now default to pi.dev, graciously donated by exe.dev.

### Changed

- Share URLs now use pi.dev by default while pi.dev and buildwithpi.ai continue to work.

### Fixed

- Fixed input scrolling to avoid splitting emoji sequences ([#1228](https://github.com/badlogic/pi-mono/pull/1228) by [@haoqixu](https://github.com/haoqixu))

## [0.51.3] - 2026-02-03

### New Features

- Command discovery for extensions via `ExtensionAPI.getCommands()`, with `commands.ts` example for invocation patterns. See [docs/extensions.md#pigetcommands](docs/extensions.md#pigetcommands) and [examples/extensions/commands.ts](examples/extensions/commands.ts).
- Local path support for `pi install` and `pi remove`, with relative path resolution against the settings file. See [docs/packages.md#local-paths](docs/packages.md#local-paths).

### Breaking Changes

- RPC `get_commands` response and `SlashCommandSource` type: renamed `"template"` to `"prompt"` for consistency with the rest of the codebase

### Added

- Added `ExtensionAPI.getCommands()` to let extensions list available slash commands (extensions, prompt templates, skills) for invocation via `prompt` ([#1210](https://github.com/badlogic/pi-mono/pull/1210) by [@w-winter](https://github.com/w-winter))
- Added `commands.ts` example extension and exported `SlashCommandInfo` types for command discovery integrations ([#1210](https://github.com/badlogic/pi-mono/pull/1210) by [@w-winter](https://github.com/w-winter))
- Added local path support for `pi install` and `pi remove` with relative paths stored against the target settings file ([#1216](https://github.com/badlogic/pi-mono/issues/1216))

### Fixed

- Fixed default thinking level persistence so settings-derived defaults are saved and restored correctly
- Fixed Windows package installs by resolving `npm.cmd` when `npm` is not directly executable ([#1220](https://github.com/badlogic/pi-mono/issues/1220))
- Fixed xhigh thinking level support check to accept gpt-5.2 model IDs ([#1209](https://github.com/badlogic/pi-mono/issues/1209))

## [0.51.2] - 2026-02-03

### New Features

- Extension tool output expansion controls via ExtensionUIContext getToolsExpanded and setToolsExpanded. See [docs/extensions.md](docs/extensions.md) and [docs/rpc.md](docs/rpc.md).

### Added

- Added ExtensionUIContext getToolsExpanded and setToolsExpanded for controlling tool output expansion ([#1199](https://github.com/badlogic/pi-mono/pull/1199) by [@academo](https://github.com/academo))
- Added install method detection to show package manager specific update instructions ([#1203](https://github.com/badlogic/pi-mono/pull/1203) by [@Itsnotaka](https://github.com/Itsnotaka))

### Fixed

- Fixed Kitty key release events leaking to parent shell over slow SSH connections by draining stdin for up to 1s on exit ([#1204](https://github.com/badlogic/pi-mono/issues/1204))
- Fixed legacy newline handling in the editor to preserve previous newline behavior
- Fixed @ autocomplete to include hidden paths
- Fixed submit fallback to honor configured keybindings
- Fixed extension commands conflicting with built-in commands by skipping them ([#1196](https://github.com/badlogic/pi-mono/pull/1196) by [@haoqixu](https://github.com/haoqixu))
- Fixed @-prefixed tool paths failing to resolve by stripping the prefix ([#1206](https://github.com/badlogic/pi-mono/issues/1206))
- Fixed install method detection to avoid stale cached results

## [0.51.1] - 2026-02-02

### New Features

- **Extension API switchSession**: Extensions can now programmatically switch sessions via `ctx.switchSession(sessionPath)`. See [docs/extensions.md](docs/extensions.md). ([#1187](https://github.com/badlogic/pi-mono/issues/1187))
- **Clear on shrink setting**: New `terminal.clearOnShrink` setting keeps the editor and footer pinned to the bottom of the terminal when content shrinks. May cause some flicker due to redraws. Disabled by default. Enable via `/settings` or `PI_CLEAR_ON_SHRINK=1` env var.

### Fixed

- Fixed scoped models not finding valid credentials after logout ([#1194](https://github.com/badlogic/pi-mono/pull/1194) by [@terrorobe](https://github.com/terrorobe))
- Fixed Ctrl+D exit closing the parent SSH session due to stdin buffer race condition ([#1185](https://github.com/badlogic/pi-mono/issues/1185))
- Fixed emoji cursor positioning in editor input ([#1183](https://github.com/badlogic/pi-mono/pull/1183) by [@haoqixu](https://github.com/haoqixu))

## [0.51.0] - 2026-02-01

### Breaking Changes

- **Extension tool signature change**: `ToolDefinition.execute` now uses `(toolCallId, params, signal, onUpdate, ctx)` parameter order to match `AgentTool.execute`. Previously it was `(toolCallId, params, onUpdate, ctx, signal)`. This makes wrapping built-in tools trivial since the first four parameters now align. Update your extensions by swapping the `signal` and `onUpdate` parameters:
  ```ts
  // Before
  async execute(toolCallId, params, onUpdate, ctx, signal) { ... }

  // After
  async execute(toolCallId, params, signal, onUpdate, ctx) { ... }
  ```

### New Features

- **Android/Termux support**: Pi now runs on Android via Termux. Install with:
  ```bash
  pkg install nodejs termux-api git
  npm install -g @mariozechner/pi-coding-agent
  mkdir -p ~/.pi/agent
  echo "You are running on Android in Termux." > ~/.pi/agent/AGENTS.md
  ```
  Clipboard operations fall back gracefully when `termux-api` is unavailable. ([#1164](https://github.com/badlogic/pi-mono/issues/1164))
- **Bash spawn hook**: Extensions can now intercept and modify bash commands before execution via `pi.setBashSpawnHook()`. Adjust the command string, working directory, or environment variables. See [docs/extensions.md](docs/extensions.md). ([#1160](https://github.com/badlogic/pi-mono/pull/1160) by [@mitsuhiko](https://github.com/mitsuhiko))
- **Linux ARM64 musl support**: Pi now runs on Alpine Linux ARM64 (linux-arm64-musl) via updated clipboard dependency.
- **Nix/Guix support**: `PI_PACKAGE_DIR` environment variable overrides the package path for content-addressed package managers where store paths tokenize poorly. See [README.md#environment-variables](README.md#environment-variables). ([#1153](https://github.com/badlogic/pi-mono/pull/1153) by [@odysseus0](https://github.com/odysseus0))
- **Named session filter**: `/resume` picker now supports filtering to show only named sessions via Ctrl+N. Configurable via `toggleSessionNamedFilter` keybinding. See [docs/keybindings.md](docs/keybindings.md). ([#1128](https://github.com/badlogic/pi-mono/pull/1128) by [@w-winter](https://github.com/w-winter))
- **Typed tool call events**: Extension developers can narrow `ToolCallEvent` types using `isToolCallEventType()` for better TypeScript support. See [docs/extensions.md#tool-call-events](docs/extensions.md#tool-call-events). ([#1147](https://github.com/badlogic/pi-mono/pull/1147) by [@giuseppeg](https://github.com/giuseppeg))
- **Extension UI Protocol**: Full RPC documentation and examples for extension dialogs and notifications, enabling headless clients to support interactive extensions. See [docs/rpc.md#extension-ui-protocol](docs/rpc.md#extension-ui-protocol). ([#1144](https://github.com/badlogic/pi-mono/pull/1144) by [@aliou](https://github.com/aliou))

### Added

- Added Linux ARM64 musl (Alpine Linux) support via clipboard dependency update
- Added Android/Termux support with graceful clipboard fallback ([#1164](https://github.com/badlogic/pi-mono/issues/1164))
- Added bash tool spawn hook support for adjusting command, cwd, and env before execution ([#1160](https://github.com/badlogic/pi-mono/pull/1160) by [@mitsuhiko](https://github.com/mitsuhiko))
- Added typed `ToolCallEvent.input` per tool with `isToolCallEventType()` type guard for narrowing built-in tool events ([#1147](https://github.com/badlogic/pi-mono/pull/1147) by [@giuseppeg](https://github.com/giuseppeg))
- Exported `discoverAndLoadExtensions` from package to enable extension testing without a local repo clone ([#1148](https://github.com/badlogic/pi-mono/issues/1148))
- Added Extension UI Protocol documentation to RPC docs covering all request/response types for extension dialogs and notifications ([#1144](https://github.com/badlogic/pi-mono/pull/1144) by [@aliou](https://github.com/aliou))
- Added `rpc-demo.ts` example extension exercising all RPC-supported extension UI methods ([#1144](https://github.com/badlogic/pi-mono/pull/1144) by [@aliou](https://github.com/aliou))
- Added `rpc-extension-ui.ts` TUI example client demonstrating the extension UI protocol with interactive dialogs ([#1144](https://github.com/badlogic/pi-mono/pull/1144) by [@aliou](https://github.com/aliou))
- Added `PI_PACKAGE_DIR` environment variable to override package path for content-addressed package managers (Nix, Guix) where store paths tokenize poorly ([#1153](https://github.com/badlogic/pi-mono/pull/1153) by [@odysseus0](https://github.com/odysseus0))
- `/resume` session picker now supports named-only filter toggle (default Ctrl+N, configurable via `toggleSessionNamedFilter`) to show only named sessions ([#1128](https://github.com/badlogic/pi-mono/pull/1128) by [@w-winter](https://github.com/w-winter))

### Fixed

- Fixed `pi update` not updating npm/git packages when called without arguments ([#1151](https://github.com/badlogic/pi-mono/issues/1151))
- Fixed `models.json` validation requiring fields documented as optional. Model definitions now only require `id`; all other fields (`name`, `reasoning`, `input`, `cost`, `contextWindow`, `maxTokens`) have sensible defaults. ([#1146](https://github.com/badlogic/pi-mono/issues/1146))
- Fixed models resolving relative paths in skill files from cwd instead of skill directory by adding explicit guidance to skills preamble ([#1136](https://github.com/badlogic/pi-mono/issues/1136))
- Fixed tree selector losing focus state when navigating entries ([#1142](https://github.com/badlogic/pi-mono/pull/1142) by [@Perlence](https://github.com/Perlence))
- Fixed `cacheRetention` option not being passed through in `buildBaseOptions` ([#1154](https://github.com/badlogic/pi-mono/issues/1154))
- Fixed OAuth login/refresh not using HTTP proxy settings (`HTTP_PROXY`, `HTTPS_PROXY` env vars) ([#1132](https://github.com/badlogic/pi-mono/issues/1132))
- Fixed `pi update <source>` installing packages locally when the source is only registered globally ([#1163](https://github.com/badlogic/pi-mono/pull/1163) by [@aliou](https://github.com/aliou))
- Fixed tree navigation with summarization overwriting editor content typed during the summarization wait ([#1169](https://github.com/badlogic/pi-mono/pull/1169) by [@aliou](https://github.com/aliou))

## [0.50.9] - 2026-02-01

### Added

- Added `titlebar-spinner.ts` example extension that shows a braille spinner animation in the terminal title while the agent is working.
- Added `PI_AI_ANTIGRAVITY_VERSION` environment variable documentation to help text ([#1129](https://github.com/badlogic/pi-mono/issues/1129))
- Added `cacheRetention` stream option with provider-specific mappings for prompt cache controls, defaulting to short retention ([#1134](https://github.com/badlogic/pi-mono/issues/1134))

## [0.50.8] - 2026-02-01

### Added

- Added `newSession`, `tree`, and `fork` keybinding actions for `/new`, `/tree`, and `/fork` commands. All unbound by default. ([#1114](https://github.com/badlogic/pi-mono/pull/1114) by [@juanibiapina](https://github.com/juanibiapina))
- Added `retry.maxDelayMs` setting to cap maximum server-requested retry delay. When a provider requests a longer delay (e.g., Google's "quota will reset after 5h"), the request fails immediately with an informative error instead of waiting silently. Default: 60000ms (60 seconds). ([#1123](https://github.com/badlogic/pi-mono/issues/1123))
- `/resume` session picker: new "Threaded" sort mode (now default) displays sessions in a tree structure based on fork relationships. Compact one-line format with message count and age on the right. ([#1124](https://github.com/badlogic/pi-mono/pull/1124) by [@pasky](https://github.com/pasky))
- Added Qwen CLI OAuth provider extension example. ([#940](https://github.com/badlogic/pi-mono/pull/940) by [@4h9fbZ](https://github.com/4h9fbZ))
- Added OAuth `modifyModels` hook support for extension-registered providers at registration time. ([#940](https://github.com/badlogic/pi-mono/pull/940) by [@4h9fbZ](https://github.com/4h9fbZ))
- Added Qwen thinking format support for OpenAI-compatible completions via `enable_thinking`. ([#940](https://github.com/badlogic/pi-mono/pull/940) by [@4h9fbZ](https://github.com/4h9fbZ))
- Added sticky column tracking for vertical cursor navigation so the editor restores the preferred column when moving across short lines. ([#1120](https://github.com/badlogic/pi-mono/pull/1120) by [@Perlence](https://github.com/Perlence))
- Added `resources_discover` extension hook to supply additional skills, prompts, and themes on startup and reload.

### Fixed

- Fixed `switchSession()` appending spurious `thinking_level_change` entry to session log on resume. `setThinkingLevel()` is now idempotent. ([#1118](https://github.com/badlogic/pi-mono/issues/1118))
- Fixed clipboard image paste on WSL2/WSLg writing invalid PNG files when clipboard provides `image/bmp` format. BMP images are now converted to PNG before saving. ([#1112](https://github.com/badlogic/pi-mono/pull/1112) by [@lightningRalf](https://github.com/lightningRalf))
- Fixed Kitty keyboard protocol base layout fallback so non-QWERTY layouts do not trigger wrong shortcuts ([#1096](https://github.com/badlogic/pi-mono/pull/1096) by [@rytswd](https://github.com/rytswd))

## [0.50.7] - 2026-01-31

### Fixed

- Multi-file extensions in packages now work correctly. Package resolution now uses the same discovery logic as local extensions: only `index.ts` (or manifest-declared entries) are loaded from subdirectories, not helper modules. ([#1102](https://github.com/badlogic/pi-mono/issues/1102))

## [0.50.6] - 2026-01-30

### Added

- Added `ctx.getSystemPrompt()` to extension context for accessing the current effective system prompt ([#1098](https://github.com/badlogic/pi-mono/pull/1098) by [@kaofelix](https://github.com/kaofelix))

### Fixed

- Fixed empty rows appearing below footer when content shrinks (e.g., closing `/tree`, clearing multi-line editor) ([#1095](https://github.com/badlogic/pi-mono/pull/1095) by [@marckrenn](https://github.com/marckrenn))
- Fixed terminal cursor remaining hidden after exiting TUI via `stop()` when a render was pending ([#1099](https://github.com/badlogic/pi-mono/pull/1099) by [@haoqixu](https://github.com/haoqixu))

## [0.50.5] - 2026-01-30

## [0.50.4] - 2026-01-30

### New Features

- **OSC 52 clipboard support for SSH/mosh** - The `/copy` command now works over remote connections using the OSC 52 terminal escape sequence. No more clipboard frustration when using pi over SSH. ([#1069](https://github.com/badlogic/pi-mono/issues/1069) by [@gturkoglu](https://github.com/gturkoglu))
- **Vercel AI Gateway routing** - Route requests through Vercel's AI Gateway with provider failover and load balancing. Configure via `vercelGatewayRouting` in models.json. ([#1051](https://github.com/badlogic/pi-mono/pull/1051) by [@ben-vargas](https://github.com/ben-vargas))
- **Character jump navigation** - Bash/Readline-style character search: Ctrl+] jumps forward to the next occurrence of a character, Ctrl+Alt+] jumps backward. ([#1074](https://github.com/badlogic/pi-mono/pull/1074) by [@Perlence](https://github.com/Perlence))
- **Emacs-style Ctrl+B/Ctrl+F navigation** - Alternative keybindings for word navigation (cursor word left/right) in the editor. ([#1053](https://github.com/badlogic/pi-mono/pull/1053) by [@ninlds](https://github.com/ninlds))
- **Line boundary navigation** - Editor jumps to line start when pressing Up at first visual line, and line end when pressing Down at last visual line. ([#1050](https://github.com/badlogic/pi-mono/pull/1050) by [@4h9fbZ](https://github.com/4h9fbZ))
- **Performance improvements** - Optimized image line detection and box rendering cache in the TUI for better rendering performance. ([#1084](https://github.com/badlogic/pi-mono/pull/1084) by [@can1357](https://github.com/can1357))
- **`set_session_name` RPC command** - Headless clients can now set the session display name programmatically. ([#1075](https://github.com/badlogic/pi-mono/pull/1075) by [@dnouri](https://github.com/dnouri))
- **Disable double-escape behavior** - New `"none"` option for `doubleEscapeAction` setting completely disables the double-escape shortcut. ([#973](https://github.com/badlogic/pi-mono/issues/973) by [@juanibiapina](https://github.com/juanibiapina))

### Added

- Added "none" option to `doubleEscapeAction` setting to disable double-escape behavior entirely ([#973](https://github.com/badlogic/pi-mono/issues/973) by [@juanibiapina](https://github.com/juanibiapina))
- Added OSC 52 clipboard support for SSH/mosh sessions. `/copy` now works over remote connections. ([#1069](https://github.com/badlogic/pi-mono/issues/1069) by [@gturkoglu](https://github.com/gturkoglu))
- Added Vercel AI Gateway routing support via `vercelGatewayRouting` in models.json ([#1051](https://github.com/badlogic/pi-mono/pull/1051) by [@ben-vargas](https://github.com/ben-vargas))
- Added Ctrl+B and Ctrl+F keybindings for cursor word left/right navigation in the editor ([#1053](https://github.com/badlogic/pi-mono/pull/1053) by [@ninlds](https://github.com/ninlds))
- Added character jump navigation: Ctrl+] jumps forward to next character, Ctrl+Alt+] jumps backward ([#1074](https://github.com/badlogic/pi-mono/pull/1074) by [@Perlence](https://github.com/Perlence))
- Editor now jumps to line start when pressing Up at first visual line, and line end when pressing Down at last visual line ([#1050](https://github.com/badlogic/pi-mono/pull/1050) by [@4h9fbZ](https://github.com/4h9fbZ))
- Optimized image line detection and box rendering cache for better TUI performance ([#1084](https://github.com/badlogic/pi-mono/pull/1084) by [@can1357](https://github.com/can1357))
- Added `set_session_name` RPC command for headless clients to set session display name ([#1075](https://github.com/badlogic/pi-mono/pull/1075) by [@dnouri](https://github.com/dnouri))

### Fixed

- Read tool now handles macOS filenames with curly quotes (U+2019) and NFD Unicode normalization ([#1078](https://github.com/badlogic/pi-mono/issues/1078))
- Respect .gitignore, .ignore, and .fdignore files when scanning package resources for skills, prompts, themes, and extensions ([#1072](https://github.com/badlogic/pi-mono/issues/1072))
- Fixed tool call argument defaults when providers omit inputs ([#1065](https://github.com/badlogic/pi-mono/issues/1065))
- Invalid JSON in settings.json no longer causes the file to be overwritten with empty settings ([#1054](https://github.com/badlogic/pi-mono/issues/1054))
- Config selector now shows folder name for extensions with duplicate display names ([#1064](https://github.com/badlogic/pi-mono/pull/1064) by [@Graffioh](https://github.com/Graffioh))

## [0.50.3] - 2026-01-29

### New Features

- **Kimi For Coding provider**: Access Moonshot AI's Anthropic-compatible coding API. Set `KIMI_API_KEY` environment variable. See [README.md#kimi-for-coding](README.md#kimi-for-coding).

### Added

- Added Kimi For Coding provider support (Moonshot AI's Anthropic-compatible coding API). Set `KIMI_API_KEY` environment variable. See [README.md#kimi-for-coding](README.md#kimi-for-coding).

### Fixed

- Resources now appear before messages when resuming a session, preventing loaded context from appearing at the bottom of the chat.

## [0.50.2] - 2026-01-29

### New Features

- **Hugging Face provider**: Access Hugging Face models via OpenAI-compatible Inference Router. Set `HF_TOKEN` environment variable. See [README.md#hugging-face](README.md#hugging-face).
- **Extended prompt caching**: `PI_CACHE_RETENTION=long` enables 1-hour caching for Anthropic (vs 5min default) and 24-hour for OpenAI (vs in-memory default). Only applies to direct API calls. See [README.md#prompt-caching](README.md#prompt-caching).
- **Configurable autocomplete height**: `autocompleteMaxVisible` setting (3-20 items, default 5) controls dropdown size. Adjust via `/settings` or `settings.json`.
- **Shell-style keybindings**: `alt+b`/`alt+f` for word navigation, `ctrl+d` for delete character forward. See [docs/keybindings.md](docs/keybindings.md).
- **RPC `get_commands`**: Headless clients can now list available commands programmatically. See [docs/rpc.md](docs/rpc.md).

### Added

- Added Hugging Face provider support via OpenAI-compatible Inference Router ([#994](https://github.com/badlogic/pi-mono/issues/994))
- Added `PI_CACHE_RETENTION` environment variable to control cache TTL for Anthropic (5m vs 1h) and OpenAI (in-memory vs 24h). Set to `long` for extended retention. ([#967](https://github.com/badlogic/pi-mono/issues/967))
- Added `autocompleteMaxVisible` setting for configurable autocomplete dropdown height (3-20 items, default 5) ([#972](https://github.com/badlogic/pi-mono/pull/972) by [@masonc15](https://github.com/masonc15))
- Added `/files` command to list all file operations (read, write, edit) in the current session
- Added shell-style keybindings: `alt+b`/`alt+f` for word navigation, `ctrl+d` for delete character forward (when editor has text) ([#1043](https://github.com/badlogic/pi-mono/issues/1043) by [@jasonish](https://github.com/jasonish))
- Added `get_commands` RPC method for headless clients to list available commands ([#995](https://github.com/badlogic/pi-mono/pull/995) by [@dnouri](https://github.com/dnouri))

### Changed

- Improved `extractCursorPosition` performance in TUI: scans lines in reverse order, early-outs when cursor is above viewport ([#1004](https://github.com/badlogic/pi-mono/pull/1004) by [@can1357](https://github.com/can1357))
- Autocomplete improvements: better handling of partial matches and edge cases ([#1024](https://github.com/badlogic/pi-mono/pull/1024) by [@Perlence](https://github.com/Perlence))

### Fixed

- External edits to `settings.json` are now preserved when pi reloads or saves unrelated settings. Previously, editing settings.json directly (e.g., removing a package from `packages` array) would be silently reverted on next pi startup when automatic setters like `setLastChangelogVersion()` triggered a save.
- Fixed custom header not displaying correctly with `quietStartup` enabled ([#1039](https://github.com/badlogic/pi-mono/pull/1039) by [@tudoroancea](https://github.com/tudoroancea))
- Empty array in package filter now disables all resources instead of falling back to manifest defaults ([#1044](https://github.com/badlogic/pi-mono/issues/1044))
- Auto-retry counter now resets after each successful LLM response instead of accumulating across tool-use turns ([#1019](https://github.com/badlogic/pi-mono/issues/1019))
- Fixed incorrect `.md` file names in warning messages ([#1041](https://github.com/badlogic/pi-mono/issues/1041) by [@llimllib](https://github.com/llimllib))
- Fixed provider name hidden in footer when terminal is narrow ([#981](https://github.com/badlogic/pi-mono/pull/981) by [@Perlence](https://github.com/Perlence))
- Fixed backslash input buffering causing delayed character display in editor ([#1037](https://github.com/badlogic/pi-mono/pull/1037) by [@Perlence](https://github.com/Perlence))
- Fixed markdown table rendering with proper row dividers and minimum column width ([#997](https://github.com/badlogic/pi-mono/pull/997) by [@tmustier](https://github.com/tmustier))
- Fixed OpenAI completions `toolChoice` handling ([#998](https://github.com/badlogic/pi-mono/pull/998) by [@williamtwomey](https://github.com/williamtwomey))
- Fixed cross-provider handoff failing when switching from OpenAI Responses API providers due to pipe-separated tool call IDs ([#1022](https://github.com/badlogic/pi-mono/issues/1022))
- Fixed 429 rate limit errors incorrectly triggering auto-compaction instead of retry with backoff ([#1038](https://github.com/badlogic/pi-mono/issues/1038))
- Fixed Anthropic provider to handle `sensitive` stop_reason returned by API ([#978](https://github.com/badlogic/pi-mono/issues/978))
- Fixed DeepSeek API compatibility by detecting `deepseek.com` URLs and disabling unsupported `developer` role ([#1048](https://github.com/badlogic/pi-mono/issues/1048))
- Fixed Anthropic provider to preserve input token counts when proxies omit them in `message_delta` events ([#1045](https://github.com/badlogic/pi-mono/issues/1045))
- Fixed `autocompleteMaxVisible` setting not persisting to `settings.json`

## [0.50.1] - 2026-01-26

### Fixed

- Git extension updates now handle force-pushed remotes gracefully instead of failing ([#961](https://github.com/badlogic/pi-mono/pull/961) by [@aliou](https://github.com/aliou))
- Extension `ctx.newSession({ setup })` now properly syncs agent state and renders messages after setup callback runs ([#968](https://github.com/badlogic/pi-mono/issues/968))
- Fixed extension UI bindings not initializing when starting with no extensions, which broke UI methods after `/reload`
- Fixed `/hotkeys` output to title-case extension hotkeys ([#969](https://github.com/badlogic/pi-mono/pull/969) by [@Perlence](https://github.com/Perlence))
- Fixed model catalog generation to exclude deprecated OpenCode Zen models ([#970](https://github.com/badlogic/pi-mono/pull/970) by [@DanielTatarkin](https://github.com/DanielTatarkin))
- Fixed git extension removal to prune empty directories

## [0.50.0] - 2026-01-26

### New Features

- Pi packages for bundling and installing extensions, skills, prompts, and themes. See [docs/packages.md](docs/packages.md).
- Hot reload (`/reload`) of resources including AGENTS.md, SYSTEM.md, APPEND_SYSTEM.md, prompt templates, skills, themes, and extensions. See [README.md#commands](README.md#commands) and [README.md#context-files](README.md#context-files).
- Custom providers via `pi.registerProvider()` for proxies, custom endpoints, OAuth or SSO flows, and non-standard streaming APIs. See [docs/custom-provider.md](docs/custom-provider.md).
- Azure OpenAI Responses provider support with deployment-aware model mapping. See [docs/providers.md#azure-openai](docs/providers.md#azure-openai).
- OpenRouter routing support for custom models via `openRouterRouting`. See [docs/providers.md#api-keys](docs/providers.md#api-keys) and [docs/models.md](docs/models.md).
- Skill invocation messages are now collapsible and skills can opt out of model invocation via `disable-model-invocation`. See [docs/skills.md#frontmatter](docs/skills.md#frontmatter).
- Session selector renaming and configurable keybindings. See [README.md#commands](README.md#commands) and [docs/keybindings.md](docs/keybindings.md).
- `models.json` headers can resolve environment variables and shell commands. See [docs/models.md#value-resolution](docs/models.md#value-resolution).
- `--verbose` CLI flag to override quiet startup. See [README.md#cli-reference](README.md#cli-reference).

Read the fully revamped docs in `README.md`, or have your clanker read them for you.

### SDK Migration Guide

There are multiple SDK breaking changes since v0.49.3. For the quickest migration, point your agent at `packages/coding-agent/docs/sdk.md`, the SDK examples in `packages/coding-agent/examples/sdk`, and the SDK source in `packages/coding-agent/src/core/sdk.ts` and related modules.

### Breaking Changes

- Header values in `models.json` now resolve environment variables (if a header value matches an env var name, the env var value is used). This may change behavior if a literal header value accidentally matches an env var name. ([#909](https://github.com/badlogic/pi-mono/issues/909))
- External packages (npm/git) are now configured via `packages` array in settings.json instead of `extensions`. Existing npm:/git: entries in `extensions` are auto-migrated. ([#645](https://github.com/badlogic/pi-mono/issues/645))
- Resource loading now uses `ResourceLoader` only and settings.json uses arrays for extensions, skills, prompts, and themes ([#645](https://github.com/badlogic/pi-mono/issues/645))
- Removed `discoverAuthStorage` and `discoverModels` from the SDK. `AuthStorage` and `ModelRegistry` now default to `~/.pi/agent` paths unless you pass an `agentDir` ([#645](https://github.com/badlogic/pi-mono/issues/645))

### Added

- Session renaming in `/resume` picker via `Ctrl+R` without opening the session ([#863](https://github.com/badlogic/pi-mono/pull/863) by [@svkozak](https://github.com/svkozak))
- Session selector keybindings are now configurable ([#948](https://github.com/badlogic/pi-mono/pull/948) by [@aos](https://github.com/aos))
- `disable-model-invocation` frontmatter field for skills to prevent agentic invocation while still allowing explicit `/skill:name` commands ([#927](https://github.com/badlogic/pi-mono/issues/927))
- Exposed `copyToClipboard` utility for extensions ([#926](https://github.com/badlogic/pi-mono/issues/926) by [@mitsuhiko](https://github.com/mitsuhiko))
- Skill invocation messages are now collapsible in chat output, showing collapsed by default with skill name and expand hint ([#894](https://github.com/badlogic/pi-mono/issues/894))
- Header values in `models.json` now support environment variables and shell commands, matching `apiKey` resolution ([#909](https://github.com/badlogic/pi-mono/issues/909))
- Added HTTP proxy environment variable support for API requests ([#942](https://github.com/badlogic/pi-mono/pull/942) by [@haoqixu](https://github.com/haoqixu))
- Added OpenRouter provider routing support for custom models via `openRouterRouting` compat field ([#859](https://github.com/badlogic/pi-mono/pull/859) by [@v01dpr1mr0s3](https://github.com/v01dpr1mr0s3))
- Added `azure-openai-responses` provider support for Azure OpenAI Responses API. ([#890](https://github.com/badlogic/pi-mono/pull/890) by [@markusylisiurunen](https://github.com/markusylisiurunen))
- Added changelog link to update notifications ([#925](https://github.com/badlogic/pi-mono/pull/925) by [@dannote](https://github.com/dannote))
- Added `--verbose` CLI flag to override quietStartup setting ([#906](https://github.com/badlogic/pi-mono/pull/906) by [@Perlence](https://github.com/Perlence))
- `markdown.codeBlockIndent` setting to customize code block indentation in rendered output
- Extension package management with `pi install`, `pi remove`, `pi update`, and `pi list` commands ([#645](https://github.com/badlogic/pi-mono/issues/645))
- Package filtering: selectively load resources from packages using object form in `packages` array ([#645](https://github.com/badlogic/pi-mono/issues/645))
- Glob pattern support with minimatch in package filters, top-level settings arrays, and pi manifest (e.g., `"!funky.json"`, `"*.ts"`) ([#645](https://github.com/badlogic/pi-mono/issues/645))
- `/reload` command to reload extensions, skills, prompts, and themes ([#645](https://github.com/badlogic/pi-mono/issues/645))
- `pi config` command with TUI to enable/disable package and top-level resources via patterns ([#938](https://github.com/badlogic/pi-mono/issues/938))
- CLI flags for `--skill`, `--prompt-template`, `--theme`, `--no-prompt-templates`, and `--no-themes` ([#645](https://github.com/badlogic/pi-mono/issues/645))
- Package deduplication: if same package appears in global and project settings, project wins ([#645](https://github.com/badlogic/pi-mono/issues/645))
- Unified collision reporting with `ResourceDiagnostic` type for all resource types ([#645](https://github.com/badlogic/pi-mono/issues/645))
- Show provider alongside the model in the footer if multiple providers are available
- Custom provider support via `pi.registerProvider()` with `streamSimple` for custom API implementations
- Added `custom-provider.ts` example extension demonstrating custom Anthropic provider with OAuth

### Changed

- `/resume` picker sort toggle moved to `Ctrl+S` to free `Ctrl+R` for rename ([#863](https://github.com/badlogic/pi-mono/pull/863) by [@svkozak](https://github.com/svkozak))
- HTML export: clicking a sidebar message now navigates to its newest leaf and scrolls to it, instead of truncating the branch ([#853](https://github.com/badlogic/pi-mono/pull/853) by [@mitsuhiko](https://github.com/mitsuhiko))
- HTML export: active path is now visually highlighted with dimmed off-path nodes ([#929](https://github.com/badlogic/pi-mono/pull/929) by [@hewliyang](https://github.com/hewliyang))
- Azure OpenAI Responses provider now uses base URL configuration with deployment-aware model mapping and no longer includes service tier handling
- `/reload` now re-renders the entire scrollback so updated extension components are visible immediately ([#928](https://github.com/badlogic/pi-mono/pull/928) by [@ferologics](https://github.com/ferologics))
- Skill, prompt template, and theme discovery now use settings and CLI path arrays instead of legacy filters ([#645](https://github.com/badlogic/pi-mono/issues/645))

### Fixed

- Extension `setWorkingMessage()` calls in `agent_start` handlers now work correctly; previously the message was silently ignored because the loading animation didn't exist yet ([#935](https://github.com/badlogic/pi-mono/issues/935))
- Fixed package auto-discovery to respect loader rules, config overrides, and force-exclude patterns
- Fixed /reload restoring the correct editor after reload ([#949](https://github.com/badlogic/pi-mono/pull/949) by [@Perlence](https://github.com/Perlence))
- Fixed distributed themes breaking `/export` ([#946](https://github.com/badlogic/pi-mono/pull/946) by [@mitsuhiko](https://github.com/mitsuhiko))
- Fixed startup hints to clarify thinking level selection and expanded thinking guidance
- Fixed SDK initial model resolution to use `findInitialModel` and default to Claude Opus 4.5 for Anthropic models
- Fixed no-models warning to include the `/model` instruction
- Fixed authentication error messages to point to the authentication documentation
- Fixed bash output hint lines to truncate to terminal width
- Fixed custom editors to honor the `paddingX` setting ([#936](https://github.com/badlogic/pi-mono/pull/936) by [@Perlence](https://github.com/Perlence))
- Fixed system prompt tool list to show only built-in tools
- Fixed package manager to check npm package versions before using cached copies
- Fixed package manager to run `npm install` after cloning git repositories with a package.json
- Fixed extension provider registrations to apply before model resolution
- Fixed editor multi-line insertion handling and lastAction tracking ([#945](https://github.com/badlogic/pi-mono/pull/945) by [@Perlence](https://github.com/Perlence))
- Fixed editor word wrapping to reserve a cursor column ([#934](https://github.com/badlogic/pi-mono/pull/934) by [@Perlence](https://github.com/Perlence))
- Fixed editor word wrapping to use single-pass backtracking for whitespace handling ([#924](https://github.com/badlogic/pi-mono/pull/924) by [@Perlence](https://github.com/Perlence))
- Fixed Kitty image ID allocation and cleanup to prevent image ID collisions
- Fixed overlays staying centered after terminal resizes ([#950](https://github.com/badlogic/pi-mono/pull/950) by [@nicobailon](https://github.com/nicobailon))
- Fixed streaming dispatch to use the model api type instead of hardcoded API defaults
- Fixed Google providers to default tool call arguments to an empty object when omitted
- Fixed OpenAI Responses streaming to handle `arguments.done` events on OpenAI-compatible endpoints ([#917](https://github.com/badlogic/pi-mono/pull/917) by [@williballenthin](https://github.com/williballenthin))
- Fixed OpenAI Codex Responses tool strictness handling after the shared responses refactor
- Fixed Azure OpenAI Responses streaming to guard deltas before content parts and correct metadata and handoff gating
- Fixed OpenAI completions tool-result image batching after consecutive tool results ([#902](https://github.com/badlogic/pi-mono/pull/902) by [@terrorobe](https://github.com/terrorobe))
- Off-by-one error in bash output "earlier lines" count caused by counting spacing newline as hidden content ([#921](https://github.com/badlogic/pi-mono/issues/921))
- User package filters now layer on top of manifest filters instead of replacing them ([#645](https://github.com/badlogic/pi-mono/issues/645))
- Auto-retry now handles "terminated" errors from Codex API mid-stream failures
- Follow-up queue (Alt+Enter) now sends full paste content instead of `[paste #N ...]` markers ([#912](https://github.com/badlogic/pi-mono/issues/912))
- Fixed Alt-Up not restoring messages queued during compaction ([#923](https://github.com/badlogic/pi-mono/pull/923) by [@aliou](https://github.com/aliou))
- Fixed session corruption when loading empty or invalid session files via `--session` flag ([#932](https://github.com/badlogic/pi-mono/issues/932) by [@armanddp](https://github.com/armanddp))
- Fixed extension shortcuts not firing when extension also uses `setEditorComponent()` ([#947](https://github.com/badlogic/pi-mono/pull/947) by [@Perlence](https://github.com/Perlence))
- Session "modified" time now uses last message timestamp instead of file mtime, so renaming doesn't reorder the recent list ([#863](https://github.com/badlogic/pi-mono/pull/863) by [@svkozak](https://github.com/svkozak))

## [0.49.3] - 2026-01-22

### Added

- `markdown.codeBlockIndent` setting to customize code block indentation in rendered output ([#855](https://github.com/badlogic/pi-mono/pull/855) by [@terrorobe](https://github.com/terrorobe))
- Added `inline-bash.ts` example extension for expanding `!{command}` patterns in prompts ([#881](https://github.com/badlogic/pi-mono/pull/881) by [@scutifer](https://github.com/scutifer))
- Added `antigravity-image-gen.ts` example extension for AI image generation via Google Antigravity ([#893](https://github.com/badlogic/pi-mono/pull/893) by [@ben-vargas](https://github.com/ben-vargas))
- Added `PI_SHARE_VIEWER_URL` environment variable for custom share viewer URLs ([#889](https://github.com/badlogic/pi-mono/pull/889) by [@andresaraujo](https://github.com/andresaraujo))
- Added Alt+Delete as hotkey for delete word forwards ([#878](https://github.com/badlogic/pi-mono/pull/878) by [@Perlence](https://github.com/Perlence))

### Changed

- Tree selector: changed label filter shortcut from `l` to `Shift+L` so users can search for entries containing "l" ([#861](https://github.com/badlogic/pi-mono/pull/861) by [@mitsuhiko](https://github.com/mitsuhiko))
- Fuzzy matching now scores consecutive matches higher for better search relevance ([#860](https://github.com/badlogic/pi-mono/pull/860) by [@mitsuhiko](https://github.com/mitsuhiko))

### Fixed

- Fixed error messages showing hardcoded `~/.pi/agent/` paths instead of respecting `PI_CODING_AGENT_DIR` ([#887](https://github.com/badlogic/pi-mono/pull/887) by [@aliou](https://github.com/aliou))
- Fixed `write` tool not displaying errors in the UI when execution fails ([#856](https://github.com/badlogic/pi-mono/issues/856))
- Fixed HTML export using default theme instead of user's active theme ([#870](https://github.com/badlogic/pi-mono/pull/870) by [@scutifer](https://github.com/scutifer))
- Show session name in the footer and terminal / tab title ([#876](https://github.com/badlogic/pi-mono/pull/876) by [@scutifer](https://github.com/scutifer))
- Fixed 256color fallback in Terminal.app to prevent color rendering issues ([#869](https://github.com/badlogic/pi-mono/pull/869) by [@Perlence](https://github.com/Perlence))
- Fixed viewport tracking and cursor positioning for overlays and content shrink scenarios
- Fixed autocomplete to allow searches with `/` characters (e.g., `folder1/folder2`) ([#882](https://github.com/badlogic/pi-mono/pull/882) by [@richardgill](https://github.com/richardgill))
- Fixed autolinked emails displaying redundant `(mailto:...)` suffix ([#888](https://github.com/badlogic/pi-mono/pull/888) by [@terrorobe](https://github.com/terrorobe))
- Fixed `@` file autocomplete adding space after directories, breaking continued autocomplete into subdirectories

## [0.49.2] - 2026-01-19

### Added

- Added widget placement option for extension widgets via `widgetPlacement` in `pi.addWidget()` ([#850](https://github.com/badlogic/pi-mono/pull/850) by [@marckrenn](https://github.com/marckrenn))
- Added AWS credential detection for ECS/Kubernetes environments: `AWS_CONTAINER_CREDENTIALS_RELATIVE_URI`, `AWS_CONTAINER_CREDENTIALS_FULL_URI`, `AWS_WEB_IDENTITY_TOKEN_FILE` ([#848](https://github.com/badlogic/pi-mono/issues/848))
- Add "quiet startup" setting to `/settings` ([#847](https://github.com/badlogic/pi-mono/pull/847) by [@unexge](https://github.com/unexge))

### Changed

- HTML export now includes JSONL download button, jump-to-last-message on click, and fixed missing labels ([#853](https://github.com/badlogic/pi-mono/pull/853) by [@mitsuhiko](https://github.com/mitsuhiko))
- Improved error message for OAuth authentication failures (expired credentials, offline) instead of generic 'No API key found' ([#849](https://github.com/badlogic/pi-mono/pull/849) by [@zedrdave](https://github.com/zedrdave))

### Fixed
- Fixed `/model` selector scope toggle so you can switch between all and scoped models when scoped models are saved ([#844](https://github.com/badlogic/pi-mono/issues/844))
- Fixed OpenAI Responses 400 error "reasoning without following item" when replaying aborted turns ([#838](https://github.com/badlogic/pi-mono/pull/838))
- Fixed pi exiting with code 0 when cancelling resume session selection

### Removed

- Removed `strictResponsesPairing` compat option from models.json schema (no longer needed)

## [0.49.1] - 2026-01-18

### Added

- Added `strictResponsesPairing` compat option for custom OpenAI Responses models on Azure ([#768](https://github.com/badlogic/pi-mono/pull/768) by [@prateekmedia](https://github.com/prateekmedia))
- Session selector (`/resume`) now supports path display toggle (`Ctrl+P`) and session deletion (`Ctrl+D`) with inline confirmation ([#816](https://github.com/badlogic/pi-mono/pull/816) by [@w-winter](https://github.com/w-winter))
- Added undo support in interactive mode with Ctrl+- hotkey. ([#831](https://github.com/badlogic/pi-mono/pull/831) by [@Perlence](https://github.com/Perlence))

### Changed

- Share URLs now use hash fragments (`#`) instead of query strings (`?`) to prevent session IDs from being sent to buildwithpi.ai ([#829](https://github.com/badlogic/pi-mono/pull/829) by [@terrorobe](https://github.com/terrorobe))
- API keys in `models.json` can now be retrieved via shell command using `!` prefix (e.g., `"apiKey": "!security find-generic-password -ws 'anthropic'"` for macOS Keychain) ([#762](https://github.com/badlogic/pi-mono/pull/762) by [@cv](https://github.com/cv))

### Fixed

- Fixed IME candidate window appearing in wrong position when filtering menus with Input Method Editor (e.g., Chinese IME). Components with search inputs now properly propagate focus state for cursor positioning. ([#827](https://github.com/badlogic/pi-mono/issues/827))
- Fixed extension shortcut conflicts to respect user keybindings when built-in actions are remapped. ([#826](https://github.com/badlogic/pi-mono/pull/826) by [@richardgill](https://github.com/richardgill))
- Fixed photon WASM loading in standalone compiled binaries.
- Fixed tool call ID normalization for cross-provider handoffs (e.g., Codex to Antigravity Claude) ([#821](https://github.com/badlogic/pi-mono/issues/821))

## [0.49.0] - 2026-01-17

### Added

- `pi.setLabel(entryId, label)` in ExtensionAPI for setting per-entry labels from extensions ([#806](https://github.com/badlogic/pi-mono/issues/806))
- Export `keyHint`, `appKeyHint`, `editorKey`, `appKey`, `rawKeyHint` for extensions to format keybinding hints consistently ([#802](https://github.com/badlogic/pi-mono/pull/802) by [@dannote](https://github.com/dannote))
- Exported `VERSION` from the package index and updated the custom-header example. ([#798](https://github.com/badlogic/pi-mono/pull/798) by [@tallshort](https://github.com/tallshort))
- Added `showHardwareCursor` setting to control cursor visibility while still positioning it for IME support. ([#800](https://github.com/badlogic/pi-mono/pull/800) by [@ghoulr](https://github.com/ghoulr))
- Added Emacs-style kill ring editing with yank and yank-pop keybindings, plus legacy Alt+letter handling and Alt+D delete word forward support in the interactive editor. ([#810](https://github.com/badlogic/pi-mono/pull/810) by [@Perlence](https://github.com/Perlence))
- Added `ctx.compact()` and `ctx.getContextUsage()` to extension contexts for programmatic compaction and context usage checks.
- Added documentation for delete word forward and kill ring keybindings in interactive mode. ([#810](https://github.com/badlogic/pi-mono/pull/810) by [@Perlence](https://github.com/Perlence))

### Changed

- Updated the default system prompt wording to clarify the pi harness and documentation scope.
- Simplified Codex system prompt handling to use the default system prompt directly for Codex instructions.

### Fixed

- Fixed photon module failing to load in ESM context with "require is not defined" error ([#795](https://github.com/badlogic/pi-mono/pull/795) by [@dannote](https://github.com/dannote))
- Fixed compaction UI not showing when extensions trigger compaction.
- Fixed orphaned tool results after errored assistant messages causing Codex API errors. When an assistant message has `stopReason: "error"`, its tool calls are now excluded from pending tool tracking, preventing synthetic tool results from being generated for calls that will be dropped by provider-specific converters. ([#812](https://github.com/badlogic/pi-mono/issues/812))
- Fixed Bedrock Claude max_tokens handling to always exceed thinking budget tokens, preventing compaction failures. ([#797](https://github.com/badlogic/pi-mono/pull/797) by [@pjtf93](https://github.com/pjtf93))
- Fixed Claude Code tool name normalization to match the Claude Code tool list case-insensitively and remove invalid mappings.

### Removed

- Removed `pi-internal://` path resolution from the read tool.

## [0.48.0] - 2026-01-16

### Added

- Added `quietStartup` setting to silence startup output (version header, loaded context info, model scope line). Changelog notifications are still shown. ([#777](https://github.com/badlogic/pi-mono/pull/777) by [@ribelo](https://github.com/ribelo))
- Added `editorPaddingX` setting for horizontal padding in input editor (0-3, default: 0)
- Added `shellCommandPrefix` setting to prepend commands to every bash execution, enabling alias expansion in non-interactive shells (e.g., `"shellCommandPrefix": "shopt -s expand_aliases"`) ([#790](https://github.com/badlogic/pi-mono/pull/790) by [@richardgill](https://github.com/richardgill))
- Added bash-style argument slicing for prompt templates ([#770](https://github.com/badlogic/pi-mono/pull/770) by [@airtonix](https://github.com/airtonix))
- Extension commands can provide argument auto-completions via `getArgumentCompletions` in `pi.registerCommand()` ([#775](https://github.com/badlogic/pi-mono/pull/775) by [@ribelo](https://github.com/ribelo))
- Bash tool now displays the timeout value in the UI when a timeout is set ([#780](https://github.com/badlogic/pi-mono/pull/780) by [@dannote](https://github.com/dannote))
- Export `getShellConfig` for extensions to detect user's shell environment ([#766](https://github.com/badlogic/pi-mono/pull/766) by [@dannote](https://github.com/dannote))
- Added `thinkingText` and `selectedBg` to theme schema ([#763](https://github.com/badlogic/pi-mono/pull/763) by [@scutifer](https://github.com/scutifer))
- `navigateTree()` now supports `replaceInstructions` option to replace the default summarization prompt entirely, and `label` option to attach a label to the branch summary entry ([#787](https://github.com/badlogic/pi-mono/pull/787) by [@mitsuhiko](https://github.com/mitsuhiko))

### Fixed

- Fixed crash during auto-compaction when summarization fails (e.g., quota exceeded). Now displays error message instead of crashing ([#792](https://github.com/badlogic/pi-mono/issues/792))
- Fixed `--session <UUID>` to search globally across projects if not found locally, with option to fork sessions from other projects ([#785](https://github.com/badlogic/pi-mono/pull/785) by [@ribelo](https://github.com/ribelo))
- Fixed standalone binary WASM loading on Linux ([#784](https://github.com/badlogic/pi-mono/issues/784))
- Fixed string numbers in tool arguments not being coerced to numbers during validation ([#786](https://github.com/badlogic/pi-mono/pull/786) by [@dannote](https://github.com/dannote))
- Fixed `--no-extensions` flag not preventing extension discovery ([#776](https://github.com/badlogic/pi-mono/issues/776))
- Fixed extension messages rendering twice on startup when `pi.sendMessage({ display: true })` is called during `session_start` ([#765](https://github.com/badlogic/pi-mono/pull/765) by [@dannote](https://github.com/dannote))
- Fixed `PI_CODING_AGENT_DIR` env var not expanding tilde (`~`) to home directory ([#778](https://github.com/badlogic/pi-mono/pull/778) by [@aliou](https://github.com/aliou))
- Fixed session picker hint text overflow ([#764](https://github.com/badlogic/pi-mono/issues/764))
- Fixed Kitty keyboard protocol shifted symbol keys (e.g., `@`, `?`) not working in editor ([#779](https://github.com/badlogic/pi-mono/pull/779) by [@iamd3vil](https://github.com/iamd3vil))
- Fixed Bedrock tool call IDs causing API errors from invalid characters ([#781](https://github.com/badlogic/pi-mono/pull/781) by [@pjtf93](https://github.com/pjtf93))

### Changed

- Hardware cursor is now disabled by default for better terminal compatibility. Set `PI_HARDWARE_CURSOR=1` to enable (replaces `PI_NO_HARDWARE_CURSOR=1` which disabled it).

## [0.47.0] - 2026-01-16

### Breaking Changes

- Extensions using `Editor` directly must now pass `TUI` as the first constructor argument: `new Editor(tui, theme)`. The `tui` parameter is available in extension factory functions. ([#732](https://github.com/badlogic/pi-mono/issues/732))

### Added

- **OpenAI Codex official support**: Full compatibility with OpenAI's Codex CLI models (`gpt-5.1`, `gpt-5.2`, `gpt-5.1-codex-mini`, `gpt-5.2-codex`). Features include static system prompt for OpenAI allowlisting, prompt caching via session ID, and reasoning signature retention across turns. Set `OPENAI_API_KEY` and use `--provider openai-codex` or select a Codex model. ([#737](https://github.com/badlogic/pi-mono/pull/737))
- `pi-internal://` URL scheme in read tool for accessing internal documentation. The model can read files from the coding-agent package (README, docs, examples) to learn about extending pi.
- New `input` event in extension system for intercepting, transforming, or handling user input before the agent processes it. Supports three result types: `continue` (pass through), `transform` (modify text/images), `handled` (respond without LLM). Handlers chain transforms and short-circuit on handled. ([#761](https://github.com/badlogic/pi-mono/pull/761) by [@nicobailon](https://github.com/nicobailon))
- Extension example: `input-transform.ts` demonstrating input interception patterns (quick mode, instant commands, source routing) ([#761](https://github.com/badlogic/pi-mono/pull/761) by [@nicobailon](https://github.com/nicobailon))
- Custom tool HTML export: extensions with `renderCall`/`renderResult` now render in `/share` and `/export` output with ANSI-to-HTML color conversion ([#702](https://github.com/badlogic/pi-mono/pull/702) by [@aliou](https://github.com/aliou))
- Direct filter shortcuts in Tree mode: Ctrl+D (default), Ctrl+T (no-tools), Ctrl+U (user-only), Ctrl+L (labeled-only), Ctrl+A (all) ([#747](https://github.com/badlogic/pi-mono/pull/747) by [@kaofelix](https://github.com/kaofelix))

### Changed

- Skill commands (`/skill:name`) are now expanded in AgentSession instead of interactive mode. This enables skill commands in RPC and print modes, and allows the `input` event to intercept `/skill:name` before expansion.

### Fixed

- Editor no longer corrupts terminal display when loading large prompts via `setEditorText`. Content now scrolls vertically with indicators showing lines above/below the viewport. ([#732](https://github.com/badlogic/pi-mono/issues/732))
- Piped stdin now works correctly: `echo foo | pi` is equivalent to `pi -p foo`. When stdin is piped, print mode is automatically enabled since interactive mode requires a TTY ([#708](https://github.com/badlogic/pi-mono/issues/708))
- Session tree now preserves branch connectors and indentation when filters hide intermediate entries so descendants attach to the nearest visible ancestor and sibling branches align. Fixed in both TUI and HTML export ([#739](https://github.com/badlogic/pi-mono/pull/739) by [@w-winter](https://github.com/w-winter))
- Added `upstream connect`, `connection refused`, and `reset before headers` patterns to auto-retry error detection ([#733](https://github.com/badlogic/pi-mono/issues/733))
- Multi-line YAML frontmatter in skills and prompt templates now parses correctly. Centralized frontmatter parsing using the `yaml` library. ([#728](https://github.com/badlogic/pi-mono/pull/728) by [@richardgill](https://github.com/richardgill))
- `ctx.shutdown()` now waits for pending UI renders to complete before exiting, ensuring notifications and final output are visible ([#756](https://github.com/badlogic/pi-mono/issues/756))
- OpenAI Codex provider now retries on transient errors (429, 5xx, connection failures) with exponential backoff ([#733](https://github.com/badlogic/pi-mono/issues/733))

## [0.46.0] - 2026-01-15

### Fixed

- Scoped models (`--models` or `enabledModels`) now remember the last selected model across sessions instead of always starting with the first model in the scope ([#736](https://github.com/badlogic/pi-mono/pull/736) by [@ogulcancelik](https://github.com/ogulcancelik))
- Show `bun install` instead of `npm install` in update notification when running under Bun ([#714](https://github.com/badlogic/pi-mono/pull/714) by [@dannote](https://github.com/dannote))
- `/skill` prompts now include the skill path ([#711](https://github.com/badlogic/pi-mono/pull/711) by [@jblwilliams](https://github.com/jblwilliams))
- Use configurable `expandTools` keybinding instead of hardcoded Ctrl+O ([#717](https://github.com/badlogic/pi-mono/pull/717) by [@dannote](https://github.com/dannote))
- Compaction turn prefix summaries now merge correctly ([#738](https://github.com/badlogic/pi-mono/pull/738) by [@vsabavat](https://github.com/vsabavat))
- Avoid unsigned Gemini 3 tool calls ([#741](https://github.com/badlogic/pi-mono/pull/741) by [@roshanasingh4](https://github.com/roshanasingh4))
- Fixed signature support for non-Anthropic models in Amazon Bedrock provider ([#727](https://github.com/badlogic/pi-mono/pull/727) by [@unexge](https://github.com/unexge))
- Keyboard shortcuts (Ctrl+C, Ctrl+D, etc.) now work on non-Latin keyboard layouts (Russian, Ukrainian, Bulgarian, etc.) in terminals supporting Kitty keyboard protocol with alternate key reporting ([#718](https://github.com/badlogic/pi-mono/pull/718) by [@dannote](https://github.com/dannote))

### Added

- Edit tool now uses fuzzy matching as fallback when exact match fails, tolerating trailing whitespace, smart quotes, Unicode dashes, and special spaces ([#713](https://github.com/badlogic/pi-mono/pull/713) by [@dannote](https://github.com/dannote))
- Support `APPEND_SYSTEM.md` to append instructions to the system prompt ([#716](https://github.com/badlogic/pi-mono/pull/716) by [@tallshort](https://github.com/tallshort))
- Session picker search: Ctrl+R toggles sorting between fuzzy match (default) and most recent; supports quoted phrase matching and `re:` regex mode ([#731](https://github.com/badlogic/pi-mono/pull/731) by [@ogulcancelik](https://github.com/ogulcancelik))
- Export `getAgentDir` for extensions ([#749](https://github.com/badlogic/pi-mono/pull/749) by [@dannote](https://github.com/dannote))
- Show loaded prompt templates on startup ([#743](https://github.com/badlogic/pi-mono/pull/743) by [@tallshort](https://github.com/tallshort))
- MiniMax China (`minimax-cn`) provider support ([#725](https://github.com/badlogic/pi-mono/pull/725) by [@tallshort](https://github.com/tallshort))
- `gpt-5.2-codex` models for GitHub Copilot and OpenCode Zen providers ([#734](https://github.com/badlogic/pi-mono/pull/734) by [@aadishv](https://github.com/aadishv))

### Changed

- Replaced `wasm-vips` with `@silvia-odwyer/photon-node` for image processing ([#710](https://github.com/badlogic/pi-mono/pull/710) by [@can1357](https://github.com/can1357))
- Extension example: `plan-mode/` shortcut changed from Shift+P to Ctrl+Alt+P to avoid conflict with typing capital P ([#746](https://github.com/badlogic/pi-mono/pull/746) by [@ferologics](https://github.com/ferologics))
- UI keybinding hints now respect configured keybindings across components ([#724](https://github.com/badlogic/pi-mono/pull/724) by [@dannote](https://github.com/dannote))
- CLI process title is now set to `pi` for easier process identification ([#742](https://github.com/badlogic/pi-mono/pull/742) by [@richardgill](https://github.com/richardgill))

## [0.45.7] - 2026-01-13

### Added

- Exported `highlightCode` and `getLanguageFromPath` for extensions ([#703](https://github.com/badlogic/pi-mono/pull/703) by [@dannote](https://github.com/dannote))

## [0.45.6] - 2026-01-13

### Added

- `ctx.ui.custom()` now accepts `overlayOptions` for overlay positioning and sizing (anchor, margins, offsets, percentages, absolute positioning) ([#667](https://github.com/badlogic/pi-mono/pull/667) by [@nicobailon](https://github.com/nicobailon))
- `ctx.ui.custom()` now accepts `onHandle` callback to receive the `OverlayHandle` for controlling overlay visibility ([#667](https://github.com/badlogic/pi-mono/pull/667) by [@nicobailon](https://github.com/nicobailon))
- Extension example: `overlay-qa-tests.ts` with 10 commands for testing overlay positioning, animation, and toggle scenarios ([#667](https://github.com/badlogic/pi-mono/pull/667) by [@nicobailon](https://github.com/nicobailon))
- Extension example: `doom-overlay/` - DOOM game running as an overlay at 35 FPS (auto-downloads WAD on first run) ([#667](https://github.com/badlogic/pi-mono/pull/667) by [@nicobailon](https://github.com/nicobailon))

## [0.45.5] - 2026-01-13

### Fixed

- Skip changelog display on fresh install (only show on upgrades)

## [0.45.4] - 2026-01-13

### Changed

- Light theme colors adjusted for WCAG AA compliance (4.5:1 contrast ratio against white backgrounds)
- Replaced `sharp` with `wasm-vips` for image processing (resize, PNG conversion). Eliminates native build requirements that caused installation failures on some systems. ([#696](https://github.com/badlogic/pi-mono/issues/696))

### Added

- Extension example: `summarize.ts` for summarizing conversations using custom UI and an external model ([#684](https://github.com/badlogic/pi-mono/pull/684) by [@scutifer](https://github.com/scutifer))
- Extension example: `question.ts` enhanced with custom UI for asking user questions ([#693](https://github.com/badlogic/pi-mono/pull/693) by [@ferologics](https://github.com/ferologics))
- Extension example: `plan-mode/` enhanced with explicit step tracking and progress widget ([#694](https://github.com/badlogic/pi-mono/pull/694) by [@ferologics](https://github.com/ferologics))
- Extension example: `questionnaire.ts` for multi-question input with tab bar navigation ([#695](https://github.com/badlogic/pi-mono/pull/695) by [@ferologics](https://github.com/ferologics))
- Experimental Vercel AI Gateway provider support: set `AI_GATEWAY_API_KEY` and use `--provider vercel-ai-gateway`. Token usage is currently reported incorrectly by Anthropic Messages compatible endpoint. ([#689](https://github.com/badlogic/pi-mono/pull/689) by [@timolins](https://github.com/timolins))

### Fixed

- Fix API key resolution after model switches by using provider argument ([#691](https://github.com/badlogic/pi-mono/pull/691) by [@joshp123](https://github.com/joshp123))
- Fixed z.ai thinking/reasoning: thinking toggle now correctly enables/disables thinking for z.ai models ([#688](https://github.com/badlogic/pi-mono/issues/688))
- Fixed extension loading in compiled Bun binary: extensions with local file imports now work correctly. Updated `@mariozechner/jiti` to v2.6.5 which bundles babel for Bun binary compatibility. ([#681](https://github.com/badlogic/pi-mono/issues/681))
- Fixed theme loading when installed via mise: use wrapper directory in release tarballs for compatibility with mise's `strip_components=1` extraction. ([#681](https://github.com/badlogic/pi-mono/issues/681))

## [0.45.3] - 2026-01-13

## [0.45.2] - 2026-01-13

### Fixed

- Extensions now load correctly in compiled Bun binary using `@mariozechner/jiti` fork with `virtualModules` support. Bundled packages (`@sinclair/typebox`, `@mariozechner/pi-tui`, `@mariozechner/pi-ai`, `@mariozechner/pi-coding-agent`) are accessible to extensions without filesystem node_modules.

## [0.45.1] - 2026-01-13

### Changed

- `/share` now outputs `buildwithpi.ai` session preview URLs instead of `pi.dev`

## [0.45.0] - 2026-01-13

### Added

- MiniMax provider support: set `MINIMAX_API_KEY` and use `minimax/MiniMax-M2.1` ([#656](https://github.com/badlogic/pi-mono/pull/656) by [@dannote](https://github.com/dannote))
- `/scoped-models`: Alt+Up/Down to reorder enabled models. Order is preserved when saving with Ctrl+S and determines Ctrl+P cycling order. ([#676](https://github.com/badlogic/pi-mono/pull/676) by [@thomasmhr](https://github.com/thomasmhr))
- Amazon Bedrock provider support (experimental, tested with Anthropic Claude models only) ([#494](https://github.com/badlogic/pi-mono/pull/494) by [@unexge](https://github.com/unexge))
- Extension example: `sandbox/` for OS-level bash sandboxing using `@anthropic-ai/sandbox-runtime` with per-project config ([#673](https://github.com/badlogic/pi-mono/pull/673) by [@dannote](https://github.com/dannote))
- Print mode JSON output now emits the session header as the first line.

## [0.44.0] - 2026-01-12

### Breaking Changes

- `pi.getAllTools()` now returns `ToolInfo[]` (with `name` and `description`) instead of `string[]`. Extensions that only need names can use `.map(t => t.name)`. ([#648](https://github.com/badlogic/pi-mono/pull/648) by [@carsonfarmer](https://github.com/carsonfarmer))

### Added

- Session naming: `/name <name>` command sets a display name shown in the session selector instead of the first message. Useful for distinguishing forked sessions. Extensions can use `pi.setSessionName()` and `pi.getSessionName()`. ([#650](https://github.com/badlogic/pi-mono/pull/650) by [@scutifer](https://github.com/scutifer))
- Extension example: `notify.ts` for desktop notifications via OSC 777 escape sequence ([#658](https://github.com/badlogic/pi-mono/pull/658) by [@ferologics](https://github.com/ferologics))
- Inline hint for queued messages showing the `Alt+Up` restore shortcut ([#657](https://github.com/badlogic/pi-mono/pull/657) by [@tmustier](https://github.com/tmustier))
- Page-up/down navigation in `/resume` session selector to jump by 5 items ([#662](https://github.com/badlogic/pi-mono/pull/662) by [@aliou](https://github.com/aliou))
- Fuzzy search in `/settings` menu: type to filter settings by label ([#643](https://github.com/badlogic/pi-mono/pull/643) by [@ninlds](https://github.com/ninlds))

### Fixed

- Session selector now stays open when current folder has no sessions, allowing Tab to switch to "all" scope ([#661](https://github.com/badlogic/pi-mono/pull/661) by [@aliou](https://github.com/aliou))
- Extensions using theme utilities like `getSettingsListTheme()` now work in dev mode with tsx

## [0.43.0] - 2026-01-11

### Breaking Changes

- Extension editor (`ctx.ui.editor()`) now uses Enter to submit and Shift+Enter for newlines, matching the main editor. Previously used Ctrl+Enter to submit. Extensions with hardcoded "ctrl+enter" hints need updating. ([#642](https://github.com/badlogic/pi-mono/pull/642) by [@mitsuhiko](https://github.com/mitsuhiko))
- Renamed `/branch` command to `/fork` ([#641](https://github.com/badlogic/pi-mono/issues/641))
  - RPC: `branch` → `fork`, `get_branch_messages` → `get_fork_messages`
  - SDK: `branch()` → `fork()`, `getBranchMessages()` → `getForkMessages()`
  - AgentSession: `branch()` → `fork()`, `getUserMessagesForBranching()` → `getUserMessagesForForking()`
  - Extension events: `session_before_branch` → `session_before_fork`, `session_branch` → `session_fork`
  - Settings: `doubleEscapeAction: "branch" | "tree"` → `"fork" | "tree"`
- `SessionManager.list()` and `SessionManager.listAll()` are now async, returning `Promise<SessionInfo[]>`. Callers must await them. ([#620](https://github.com/badlogic/pi-mono/pull/620) by [@tmustier](https://github.com/tmustier))

### Added
- `/resume` selector now toggles between current-folder and all sessions with Tab, showing the session cwd in the All view and loading progress. ([#620](https://github.com/badlogic/pi-mono/pull/620) by [@tmustier](https://github.com/tmustier))
- `SessionManager.list()` and `SessionManager.listAll()` accept optional `onProgress` callback for progress updates
- `SessionInfo.cwd` field containing the session's working directory (empty string for old sessions)
- `SessionListProgress` type export for progress callbacks
- `/scoped-models` command to enable/disable models for Ctrl+P cycling. Changes are session-only by default; press Ctrl+S to persist to settings.json. ([#626](https://github.com/badlogic/pi-mono/pull/626) by [@CarlosGtrz](https://github.com/CarlosGtrz))
- `model_select` extension hook fires when model changes via `/model`, model cycling, or session restore with `source` field and `previousModel` ([#628](https://github.com/badlogic/pi-mono/pull/628) by [@marckrenn](https://github.com/marckrenn))
- `ctx.ui.setWorkingMessage()` extension API to customize the "Working..." message during streaming ([#625](https://github.com/badlogic/pi-mono/pull/625) by [@nicobailon](https://github.com/nicobailon))
- Skill slash commands: loaded skills are registered as `/skill:name` commands for quick access. Toggle via `/settings` or `skills.enableSkillCommands` in settings.json. ([#630](https://github.com/badlogic/pi-mono/pull/630) by [@Dwsy](https://github.com/Dwsy))
- Slash command autocomplete now uses fuzzy matching (type `/skbra` to match `/skill:brave-search`)
- `/tree` branch summarization now offers three options: "No summary", "Summarize", and "Summarize with custom prompt". Custom prompts are appended as additional focus to the default summarization instructions. ([#642](https://github.com/badlogic/pi-mono/pull/642) by [@mitsuhiko](https://github.com/mitsuhiko))

### Fixed

- Missing spacer between assistant message and text editor ([#655](https://github.com/badlogic/pi-mono/issues/655))
- Session picker respects custom keybindings when using `--resume` ([#633](https://github.com/badlogic/pi-mono/pull/633) by [@aos](https://github.com/aos))
- Custom footer extensions now see model changes: `ctx.model` is now a getter that returns the current model instead of a snapshot from when the context was created ([#634](https://github.com/badlogic/pi-mono/pull/634) by [@ogulcancelik](https://github.com/ogulcancelik))
- Footer git branch not updating after external branch switches. Git uses atomic writes (temp file + rename), which changes the inode and breaks `fs.watch` on the file. Now watches the directory instead.
- Extension loading errors are now displayed to the user instead of being silently ignored ([#639](https://github.com/badlogic/pi-mono/pull/639) by [@aliou](https://github.com/aliou))

## [0.42.5] - 2026-01-11

### Fixed

- Reduced flicker by only re-rendering changed lines ([#617](https://github.com/badlogic/pi-mono/pull/617) by [@ogulcancelik](https://github.com/ogulcancelik)). No worries tho, there's still a little flicker in the VS Code Terminal. Praise the flicker.
- Cursor position tracking when content shrinks with unchanged remaining lines
- TUI renders with wrong dimensions after suspend/resume if terminal was resized while suspended ([#599](https://github.com/badlogic/pi-mono/issues/599))
- Pasted content containing Kitty key release patterns (e.g., `:3F` in MAC addresses) was incorrectly filtered out ([#623](https://github.com/badlogic/pi-mono/pull/623) by [@ogulcancelik](https://github.com/ogulcancelik))

## [0.42.4] - 2026-01-10

### Fixed

- Bash output expanded hint now says "(ctrl+o to collapse)" ([#610](https://github.com/badlogic/pi-mono/pull/610) by [@tallshort](https://github.com/tallshort))
- Fixed UTF-8 text corruption in remote bash execution (SSH, containers) by using streaming TextDecoder ([#608](https://github.com/badlogic/pi-mono/issues/608))

## [0.42.3] - 2026-01-10

### Changed

- OpenAI Codex: updated to use bundled system prompt from upstream

## [0.42.2] - 2026-01-10

### Added

- `/model <search>` now pre-filters the model selector or auto-selects on exact match. Use `provider/model` syntax to disambiguate (e.g., `/model openai/gpt-4`). ([#587](https://github.com/badlogic/pi-mono/pull/587) by [@zedrdave](https://github.com/zedrdave))
- `FooterDataProvider` for custom footers: `ctx.ui.setFooter()` now receives a third `footerData` parameter providing `getGitBranch()`, `getExtensionStatuses()`, and `onBranchChange()` for reactive updates ([#600](https://github.com/badlogic/pi-mono/pull/600) by [@nicobailon](https://github.com/nicobailon))
- `Alt+Up` hotkey to restore queued steering/follow-up messages back into the editor without aborting the current run ([#604](https://github.com/badlogic/pi-mono/pull/604) by [@tmustier](https://github.com/tmustier))

### Fixed

- Fixed LM Studio compatibility for OpenAI Responses tool strict mapping in the ai provider ([#598](https://github.com/badlogic/pi-mono/pull/598) by [@gnattu](https://github.com/gnattu))

## [0.42.1] - 2026-01-09

### Fixed

- Symlinked directories in `prompts/` folders are now followed when loading prompt templates ([#601](https://github.com/badlogic/pi-mono/pull/601) by [@aliou](https://github.com/aliou))

## [0.42.0] - 2026-01-09

### Added

- Added OpenCode Zen provider support. Set `OPENCODE_API_KEY` env var and use `opencode/<model-id>` (e.g., `opencode/claude-opus-4-5`).

## [0.41.0] - 2026-01-09

### Added

- Anthropic OAuth support is back! Use `/login` to authenticate with your Claude Pro/Max subscription.

## [0.40.1] - 2026-01-09

### Removed

- Anthropic OAuth support (`/login`). Use API keys instead.

## [0.40.0] - 2026-01-08

### Added

- Documentation on component invalidation and theme changes in `docs/tui.md`

### Fixed

- Components now properly rebuild their content on theme change (tool executions, assistant messages, bash executions, custom messages, branch/compaction summaries)

## [0.39.1] - 2026-01-08

### Fixed

- `setTheme()` now triggers a full rerender so previously rendered components update with the new theme colors
- `mac-system-theme.ts` example now polls every 2 seconds and uses `osascript` for real-time macOS appearance detection

## [0.39.0] - 2026-01-08

### Breaking Changes

- `before_agent_start` event now receives `systemPrompt` in the event object and returns `systemPrompt` (full replacement) instead of `systemPromptAppend`. Extensions that were appending must now use `event.systemPrompt + extra` pattern. ([#575](https://github.com/badlogic/pi-mono/issues/575))
- `discoverSkills()` now returns `{ skills: Skill[], warnings: SkillWarning[] }` instead of `Skill[]`. This allows callers to handle skill loading warnings. ([#577](https://github.com/badlogic/pi-mono/pull/577) by [@cv](https://github.com/cv))

### Added

- `ctx.ui.getAllThemes()`, `ctx.ui.getTheme(name)`, and `ctx.ui.setTheme(name | Theme)` methods for extensions to list, load, and switch themes at runtime ([#576](https://github.com/badlogic/pi-mono/pull/576))
- `--no-tools` flag to disable all built-in tools, allowing extension-only tool setups ([#557](https://github.com/badlogic/pi-mono/pull/557) by [@cv](https://github.com/cv))
- Pluggable operations for built-in tools enabling remote execution via SSH or other transports ([#564](https://github.com/badlogic/pi-mono/issues/564)). Interfaces: `ReadOperations`, `WriteOperations`, `EditOperations`, `BashOperations`, `LsOperations`, `GrepOperations`, `FindOperations`
- `user_bash` event for intercepting user `!`/`!!` commands, allowing extensions to redirect to remote systems ([#528](https://github.com/badlogic/pi-mono/issues/528))
- `setActiveTools()` in ExtensionAPI for dynamic tool management
- Built-in renderers used automatically for tool overrides without custom `renderCall`/`renderResult`
- `ssh.ts` example: remote tool execution via `--ssh user@host:/path`
- `interactive-shell.ts` example: run interactive commands (vim, git rebase, htop) with full terminal access via `!i` prefix or auto-detection
- Wayland clipboard support for `/copy` command using wl-copy with xclip/xsel fallback ([#570](https://github.com/badlogic/pi-mono/pull/570) by [@OgulcanCelik](https://github.com/OgulcanCelik))
- **Experimental:** `ctx.ui.custom()` now accepts `{ overlay: true }` option for floating modal components that composite over existing content without clearing the screen ([#558](https://github.com/badlogic/pi-mono/pull/558) by [@nicobailon](https://github.com/nicobailon))
- `AgentSession.skills` and `AgentSession.skillWarnings` properties to access loaded skills without rediscovery ([#577](https://github.com/badlogic/pi-mono/pull/577) by [@cv](https://github.com/cv))

### Fixed

- String `systemPrompt` in `createAgentSession()` now works as a full replacement instead of having context files and skills appended, matching documented behavior ([#543](https://github.com/badlogic/pi-mono/issues/543))
- Update notification for bun binary installs now shows release download URL instead of npm command ([#567](https://github.com/badlogic/pi-mono/pull/567) by [@ferologics](https://github.com/ferologics))
- ESC key now works during "Working..." state after auto-retry ([#568](https://github.com/badlogic/pi-mono/pull/568) by [@tmustier](https://github.com/tmustier))
- Abort messages now show correct retry attempt count (e.g., "Aborted after 2 retry attempts") ([#568](https://github.com/badlogic/pi-mono/pull/568) by [@tmustier](https://github.com/tmustier))
- Fixed Antigravity provider returning 429 errors despite available quota ([#571](https://github.com/badlogic/pi-mono/pull/571) by [@ben-vargas](https://github.com/ben-vargas))
- Fixed malformed thinking text in Gemini/Antigravity responses where thinking content appeared as regular text or vice versa. Cross-model conversations now properly convert thinking blocks to plain text. ([#561](https://github.com/badlogic/pi-mono/issues/561))
- `--no-skills` flag now correctly prevents skills from loading in interactive mode ([#577](https://github.com/badlogic/pi-mono/pull/577) by [@cv](https://github.com/cv))

## [0.38.0] - 2026-01-08

### Breaking Changes

- `ctx.ui.custom()` factory signature changed from `(tui, theme, done)` to `(tui, theme, keybindings, done)` for keybinding access in custom components
- `LoadedExtension` type renamed to `Extension`
- `LoadExtensionsResult.setUIContext()` removed, replaced with `runtime: ExtensionRuntime`
- `ExtensionRunner` constructor now requires `runtime: ExtensionRuntime` as second parameter
- `ExtensionRunner.initialize()` signature changed from options object to positional params `(actions, contextActions, commandContextActions?, uiContext?)`
- `ExtensionRunner.getHasUI()` renamed to `hasUI()`
- OpenAI Codex model aliases removed (`gpt-5`, `gpt-5-mini`, `gpt-5-nano`, `codex-mini-latest`). Use canonical IDs: `gpt-5.1`, `gpt-5.1-codex-mini`, `gpt-5.2`, `gpt-5.2-codex`. ([#536](https://github.com/badlogic/pi-mono/pull/536) by [@ghoulr](https://github.com/ghoulr))

### Added

- `--no-extensions` flag to disable extension discovery while still allowing explicit `-e` paths ([#524](https://github.com/badlogic/pi-mono/pull/524) by [@cv](https://github.com/cv))
- SDK: `InteractiveMode`, `runPrintMode()`, `runRpcMode()` exported for building custom run modes. See `docs/sdk.md`.
- `PI_SKIP_VERSION_CHECK` environment variable to disable new version notifications at startup ([#549](https://github.com/badlogic/pi-mono/pull/549) by [@aos](https://github.com/aos))
- `thinkingBudgets` setting to customize token budgets per thinking level for token-based providers ([#529](https://github.com/badlogic/pi-mono/pull/529) by [@melihmucuk](https://github.com/melihmucuk))
- Extension UI dialogs (`ctx.ui.select()`, `ctx.ui.confirm()`, `ctx.ui.input()`) now support a `timeout` option with live countdown display ([#522](https://github.com/badlogic/pi-mono/pull/522) by [@nicobailon](https://github.com/nicobailon))
- Extensions can now provide custom editor components via `ctx.ui.setEditorComponent()`. See `examples/extensions/modal-editor.ts` and `docs/tui.md` Pattern 7.
- Extension factories can now be async, enabling dynamic imports and lazy-loaded dependencies ([#513](https://github.com/badlogic/pi-mono/pull/513) by [@austinm911](https://github.com/austinm911))
- `ctx.shutdown()` is now available in extension contexts for requesting a graceful shutdown. In interactive mode, shutdown is deferred until the agent becomes idle (after processing all queued steering and follow-up messages). In RPC mode, shutdown is deferred until after completing the current command response. In print mode, shutdown is a no-op as the process exits automatically when prompts complete. ([#542](https://github.com/badlogic/pi-mono/pull/542) by [@kaofelix](https://github.com/kaofelix))

### Fixed

- Default thinking level from settings now applies correctly when `enabledModels` is configured ([#540](https://github.com/badlogic/pi-mono/pull/540) by [@ferologics](https://github.com/ferologics))
- External edits to `settings.json` while pi is running are now preserved when pi saves settings ([#527](https://github.com/badlogic/pi-mono/pull/527) by [@ferologics](https://github.com/ferologics))
- Overflow-based compaction now skips if error came from a different model or was already handled by a previous compaction ([#535](https://github.com/badlogic/pi-mono/pull/535) by [@mitsuhiko](https://github.com/mitsuhiko))
- OpenAI Codex context window reduced from 400k to 272k tokens to match Codex CLI defaults and prevent 400 errors ([#536](https://github.com/badlogic/pi-mono/pull/536) by [@ghoulr](https://github.com/ghoulr))
- Context overflow detection now recognizes `context_length_exceeded` errors.
- Key presses no longer dropped when input is batched over SSH ([#538](https://github.com/badlogic/pi-mono/issues/538))
- Clipboard image support now works on Alpine Linux and other musl-based distros ([#533](https://github.com/badlogic/pi-mono/issues/533))

## [0.37.8] - 2026-01-07

## [0.37.7] - 2026-01-07

## [0.37.6] - 2026-01-06

### Added

- Extension UI dialogs (`ctx.ui.select()`, `ctx.ui.confirm()`, `ctx.ui.input()`) now accept an optional `AbortSignal` to programmatically dismiss dialogs. Useful for implementing timeouts. See `examples/extensions/timed-confirm.ts`. ([#474](https://github.com/badlogic/pi-mono/issues/474))
- HTML export now shows bridge prompts in model change messages for Codex sessions ([#510](https://github.com/badlogic/pi-mono/pull/510) by [@mitsuhiko](https://github.com/mitsuhiko))

## [0.37.5] - 2026-01-06

### Added

- ExtensionAPI: `setModel()`, `getThinkingLevel()`, `setThinkingLevel()` methods for extensions to change model and thinking level at runtime ([#509](https://github.com/badlogic/pi-mono/issues/509))
- Exported truncation utilities for custom tools: `truncateHead`, `truncateTail`, `truncateLine`, `formatSize`, `DEFAULT_MAX_BYTES`, `DEFAULT_MAX_LINES`, `TruncationOptions`, `TruncationResult`
- New example `truncated-tool.ts` demonstrating proper output truncation with custom rendering for extensions
- New example `preset.ts` demonstrating preset configurations with model/thinking/tools switching ([#347](https://github.com/badlogic/pi-mono/issues/347))
- Documentation for output truncation best practices in `docs/extensions.md`
- Exported all UI components for extensions: `ArminComponent`, `AssistantMessageComponent`, `BashExecutionComponent`, `BorderedLoader`, `BranchSummaryMessageComponent`, `CompactionSummaryMessageComponent`, `CustomEditor`, `CustomMessageComponent`, `DynamicBorder`, `ExtensionEditorComponent`, `ExtensionInputComponent`, `ExtensionSelectorComponent`, `FooterComponent`, `LoginDialogComponent`, `ModelSelectorComponent`, `OAuthSelectorComponent`, `SessionSelectorComponent`, `SettingsSelectorComponent`, `ShowImagesSelectorComponent`, `ThemeSelectorComponent`, `ThinkingSelectorComponent`, `ToolExecutionComponent`, `TreeSelectorComponent`, `UserMessageComponent`, `UserMessageSelectorComponent`, plus utilities `renderDiff`, `truncateToVisualLines`
- `docs/tui.md`: Common Patterns section with copy-paste code for SelectList, BorderedLoader, SettingsList, setStatus, setWidget, setFooter
- `docs/tui.md`: Key Rules section documenting critical patterns for extension UI development
- `docs/extensions.md`: Exhaustive example links for all ExtensionAPI methods and events
- System prompt now references `docs/tui.md` for TUI component development

## [0.37.4] - 2026-01-06

### Added

- Session picker (`pi -r`) and `--session` flag now support searching/resuming by session ID (UUID prefix) ([#495](https://github.com/badlogic/pi-mono/issues/495) by [@arunsathiya](https://github.com/arunsathiya))
- Extensions can now replace the startup header with `ctx.ui.setHeader()`, see `examples/extensions/custom-header.ts` ([#500](https://github.com/badlogic/pi-mono/pull/500) by [@tudoroancea](https://github.com/tudoroancea))

### Changed

- Startup help text: fixed misleading "ctrl+k to delete line" to "ctrl+k to delete to end"
- Startup help text and `/hotkeys`: added `!!` shortcut for running bash without adding output to context

### Fixed

- Queued steering/follow-up messages no longer wipe unsent editor input ([#503](https://github.com/badlogic/pi-mono/pull/503) by [@tmustier](https://github.com/tmustier))
- OAuth token refresh failure no longer crashes app at startup, allowing user to `/login` to re-authenticate ([#498](https://github.com/badlogic/pi-mono/issues/498))

## [0.37.3] - 2026-01-06

### Added

- Extensions can now replace the footer with `ctx.ui.setFooter()`, see `examples/extensions/custom-footer.ts` ([#481](https://github.com/badlogic/pi-mono/issues/481))
- Session ID is now forwarded to LLM providers for session-based caching (used by OpenAI Codex for prompt caching).
- Added `blockImages` setting to prevent images from being sent to LLM providers ([#492](https://github.com/badlogic/pi-mono/pull/492) by [@jsinge97](https://github.com/jsinge97))
- Extensions can now send user messages via `pi.sendUserMessage()` ([#483](https://github.com/badlogic/pi-mono/issues/483))

### Fixed

- Add `minimatch` as a direct dependency for explicit imports.
- Status bar now shows correct git branch when running in a git worktree ([#490](https://github.com/badlogic/pi-mono/pull/490) by [@kcosr](https://github.com/kcosr))
- Interactive mode: Ctrl+V clipboard image paste now works on Wayland sessions by using `wl-paste` with `xclip` fallback ([#488](https://github.com/badlogic/pi-mono/pull/488) by [@ghoulr](https://github.com/ghoulr))

## [0.37.2] - 2026-01-05

### Fixed

- Extension directories in `settings.json` now respect `package.json` manifests, matching global extension behavior ([#480](https://github.com/badlogic/pi-mono/pull/480) by [@prateekmedia](https://github.com/prateekmedia))
- Share viewer: deep links now scroll to the target message when opened via `/share`
- Bash tool now handles spawn errors gracefully instead of crashing the agent (missing cwd, invalid shell path) ([#479](https://github.com/badlogic/pi-mono/pull/479) by [@robinwander](https://github.com/robinwander))

## [0.37.1] - 2026-01-05

### Fixed

- Share viewer: copy-link buttons now generate correct URLs when session is viewed via `/share` (iframe context)

## [0.37.0] - 2026-01-05

### Added

- Share viewer: copy-link button on messages to share URLs that navigate directly to a specific message ([#477](https://github.com/badlogic/pi-mono/pull/477) by [@lockmeister](https://github.com/lockmeister))
- Extension example: add `claude-rules` to load `.claude/rules/` entries into the system prompt ([#461](https://github.com/badlogic/pi-mono/pull/461) by [@vaayne](https://github.com/vaayne))
- Headless OAuth login: all providers now show paste input for manual URL/code entry, works over SSH without DISPLAY ([#428](https://github.com/badlogic/pi-mono/pull/428) by [@ben-vargas](https://github.com/ben-vargas), [#468](https://github.com/badlogic/pi-mono/pull/468) by [@crcatala](https://github.com/crcatala))

### Changed

- OAuth login UI now uses dedicated dialog component with consistent borders
- Assume truecolor support for all terminals except `dumb`, empty, or `linux` (fixes colors over SSH)
- OpenAI Codex clean-up: removed per-thinking-level model variants, thinking level is now set separately and the provider clamps to what each model supports internally (initial implementation in [#472](https://github.com/badlogic/pi-mono/pull/472) by [@ben-vargas](https://github.com/ben-vargas))

### Fixed

- Messages submitted during compaction are queued and delivered after compaction completes, preserving steering and follow-up behavior. Extension commands execute immediately during compaction. ([#476](https://github.com/badlogic/pi-mono/pull/476) by [@tmustier](https://github.com/tmustier))
- Managed binaries (`fd`, `rg`) now stored in `~/.pi/agent/bin/` instead of `tools/`, eliminating false deprecation warnings ([#470](https://github.com/badlogic/pi-mono/pull/470) by [@mcinteerj](https://github.com/mcinteerj))
- Extensions defined in `settings.json` were not loaded ([#463](https://github.com/badlogic/pi-mono/pull/463) by [@melihmucuk](https://github.com/melihmucuk))
- OAuth refresh no longer logs users out when multiple pi instances are running ([#466](https://github.com/badlogic/pi-mono/pull/466) by [@Cursivez](https://github.com/Cursivez))
- Migration warnings now ignore `fd.exe` and `rg.exe` in `tools/` on Windows ([#458](https://github.com/badlogic/pi-mono/pull/458) by [@carlosgtrz](https://github.com/carlosgtrz))
- CI: add `examples/extensions/with-deps` to workspaces to fix typecheck ([#467](https://github.com/badlogic/pi-mono/pull/467) by [@aliou](https://github.com/aliou))
- SDK: passing `extensions: []` now disables extension discovery as documented ([#465](https://github.com/badlogic/pi-mono/pull/465) by [@aliou](https://github.com/aliou))

## [0.36.0] - 2026-01-05

### Added

- Experimental: OpenAI Codex OAuth provider support: access Codex models via ChatGPT Plus/Pro subscription using `/login openai-codex` ([#451](https://github.com/badlogic/pi-mono/pull/451) by [@kim0](https://github.com/kim0))

## [0.35.0] - 2026-01-05

This release unifies hooks and custom tools into a single "extensions" system and renames "slash commands" to "prompt templates". ([#454](https://github.com/badlogic/pi-mono/issues/454))

**Before migrating, read:**

- [docs/extensions.md](docs/extensions.md) - Full API reference
- [README.md](README.md) - Extensions section with examples
- [examples/extensions/](examples/extensions/) - Working examples

### Extensions Migration

Hooks and custom tools are now unified as **extensions**. Both were TypeScript modules exporting a factory function that receives an API object. Now there's one concept, one discovery location, one CLI flag, one settings.json entry.

**Automatic migration:**

- `commands/` directories are automatically renamed to `prompts/` on startup (both `~/.pi/agent/commands/` and `.pi/commands/`)

**Manual migration required:**

1. Move files from `hooks/` and `tools/` directories to `extensions/` (deprecation warnings shown on startup)
2. Update imports and type names in your extension code
3. Update `settings.json` if you have explicit hook and custom tool paths configured

**Directory changes:**

```
# Before
~/.pi/agent/hooks/*.ts       →  ~/.pi/agent/extensions/*.ts
~/.pi/agent/tools/*.ts       →  ~/.pi/agent/extensions/*.ts
.pi/hooks/*.ts               →  .pi/extensions/*.ts
.pi/tools/*.ts               →  .pi/extensions/*.ts
```

**Extension discovery rules** (in `extensions/` directories):

1. **Direct files:** `extensions/*.ts` or `*.js` → loaded directly
2. **Subdirectory with index:** `extensions/myext/index.ts` → loaded as single extension
3. **Subdirectory with package.json:** `extensions/myext/package.json` with `"pi"` field → loads declared paths

```json
// extensions/my-package/package.json
{
  "name": "my-extension-package",
  "dependencies": { "zod": "^3.0.0" },
  "pi": {
    "extensions": ["./src/main.ts", "./src/tools.ts"]
  }
}
```

No recursion beyond one level. Complex packages must use the `package.json` manifest. Dependencies are resolved via jiti, and extensions can be published to and installed from npm.

**Type renames:**

- `HookAPI` → `ExtensionAPI`
- `HookContext` → `ExtensionContext`
- `HookCommandContext` → `ExtensionCommandContext`
- `HookUIContext` → `ExtensionUIContext`
- `CustomToolAPI` → `ExtensionAPI` (merged)
- `CustomToolContext` → `ExtensionContext` (merged)
- `CustomToolUIContext` → `ExtensionUIContext`
- `CustomTool` → `ToolDefinition`
- `CustomToolFactory` → `ExtensionFactory`
- `HookMessage` → `CustomMessage`

**Import changes:**

```typescript
// Before (hook)
import type { HookAPI, HookContext } from "@mariozechner/pi-coding-agent";
export default function (pi: HookAPI) { ... }

// Before (custom tool)
import type { CustomToolFactory } from "@mariozechner/pi-coding-agent";
const factory: CustomToolFactory = (pi) => ({ name: "my_tool", ... });
export default factory;

// After (both are now extensions)
import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
export default function (pi: ExtensionAPI) {
  pi.on("tool_call", async (event, ctx) => { ... });
  pi.registerTool({ name: "my_tool", ... });
}
```

**Custom tools now have full context access.** Tools registered via `pi.registerTool()` now receive the same `ctx` object that event handlers receive. Previously, custom tools had limited context. Now all extension code shares the same capabilities:

- `pi.registerTool()` - Register tools the LLM can call
- `pi.registerCommand()` - Register commands like `/mycommand`
- `pi.registerShortcut()` - Register keyboard shortcuts (shown in `/hotkeys`)
- `pi.registerFlag()` - Register CLI flags (shown in `--help`)
- `pi.registerMessageRenderer()` - Custom TUI rendering for message types
- `pi.on()` - Subscribe to lifecycle events (tool_call, session_start, etc.)
- `pi.sendMessage()` - Inject messages into the conversation
- `pi.appendEntry()` - Persist custom data in session (survives restart/branch)
- `pi.exec()` - Run shell commands
- `pi.getActiveTools()` / `pi.setActiveTools()` - Dynamic tool enable/disable
- `pi.getAllTools()` - List all available tools
- `pi.events` - Event bus for cross-extension communication
- `ctx.ui.confirm()` / `select()` / `input()` - User prompts
- `ctx.ui.notify()` - Toast notifications
- `ctx.ui.setStatus()` - Persistent status in footer (multiple extensions can set their own)
- `ctx.ui.setWidget()` - Widget display above editor
- `ctx.ui.setTitle()` - Set terminal window title
- `ctx.ui.custom()` - Full TUI component with keyboard handling
- `ctx.ui.editor()` - Multi-line text editor with external editor support
- `ctx.sessionManager` - Read session entries, get branch history

**Settings changes:**

```json
// Before
{
  "hooks": ["./my-hook.ts"],
  "customTools": ["./my-tool.ts"]
}

// After
{
  "extensions": ["./my-extension.ts"]
}
```

**CLI changes:**

```bash
# Before
pi --hook ./safety.ts --tool ./todo.ts

# After
pi --extension ./safety.ts -e ./todo.ts
```

### Prompt Templates Migration

"Slash commands" (markdown files defining reusable prompts invoked via `/name`) are renamed to "prompt templates" to avoid confusion with extension-registered commands.

**Automatic migration:** The `commands/` directory is automatically renamed to `prompts/` on startup (if `prompts/` doesn't exist). Works for both regular directories and symlinks.

**Directory changes:**

```
~/.pi/agent/commands/*.md    →  ~/.pi/agent/prompts/*.md
.pi/commands/*.md            →  .pi/prompts/*.md
```

**SDK type renames:**

- `FileSlashCommand` → `PromptTemplate`
- `LoadSlashCommandsOptions` → `LoadPromptTemplatesOptions`

**SDK function renames:**

- `discoverSlashCommands()` → `discoverPromptTemplates()`
- `loadSlashCommands()` → `loadPromptTemplates()`
- `expandSlashCommand()` → `expandPromptTemplate()`
- `getCommandsDir()` → `getPromptsDir()`

**SDK option renames:**

- `CreateAgentSessionOptions.slashCommands` → `.promptTemplates`
- `AgentSession.fileCommands` → `.promptTemplates`
- `PromptOptions.expandSlashCommands` → `.expandPromptTemplates`

### SDK Migration

**Discovery functions:**

- `discoverAndLoadHooks()` → `discoverAndLoadExtensions()`
- `discoverAndLoadCustomTools()` → merged into `discoverAndLoadExtensions()`
- `loadHooks()` → `loadExtensions()`
- `loadCustomTools()` → merged into `loadExtensions()`

**Runner and wrapper:**

- `HookRunner` → `ExtensionRunner`
- `wrapToolsWithHooks()` → `wrapToolsWithExtensions()`
- `wrapToolWithHooks()` → `wrapToolWithExtensions()`

**CreateAgentSessionOptions:**

- `.hooks` → removed (use `.additionalExtensionPaths` for paths)
- `.additionalHookPaths` → `.additionalExtensionPaths`
- `.preloadedHooks` → `.preloadedExtensions`
- `.customTools` type changed: `Array<{ path?; tool: CustomTool }>` → `ToolDefinition[]`
- `.additionalCustomToolPaths` → merged into `.additionalExtensionPaths`
- `.slashCommands` → `.promptTemplates`

**AgentSession:**

- `.hookRunner` → `.extensionRunner`
- `.fileCommands` → `.promptTemplates`
- `.sendHookMessage()` → `.sendCustomMessage()`

### Session Migration

**Automatic.** Session version bumped from 2 to 3. Existing sessions are migrated on first load:

- Message role `"hookMessage"` → `"custom"`

### Breaking Changes

- **Settings:** `hooks` and `customTools` arrays replaced with single `extensions` array
- **CLI:** `--hook` and `--tool` flags replaced with `--extension` / `-e`
- **Directories:** `hooks/`, `tools/` → `extensions/`; `commands/` → `prompts/`
- **Types:** See type renames above
- **SDK:** See SDK migration above

### Changed

- Extensions can have their own `package.json` with dependencies (resolved via jiti)
- Documentation: `docs/hooks.md` and `docs/custom-tools.md` merged into `docs/extensions.md`
- Examples: `examples/hooks/` and `examples/custom-tools/` merged into `examples/extensions/`
- README: Extensions section expanded with custom tools, commands, events, state persistence, shortcuts, flags, and UI examples
- SDK: `customTools` option now accepts `ToolDefinition[]` directly (simplified from `Array<{ path?, tool }>`)
- SDK: `extensions` option accepts `ExtensionFactory[]` for inline extensions
- SDK: `additionalExtensionPaths` replaces both `additionalHookPaths` and `additionalCustomToolPaths`

## [0.34.2] - 2026-01-04

## [0.34.1] - 2026-01-04

### Added

- Hook API: `ctx.ui.setTitle(title)` allows hooks to set the terminal window/tab title ([#446](https://github.com/badlogic/pi-mono/pull/446) by [@aliou](https://github.com/aliou))

### Changed

- Expanded keybinding documentation to list all 32 supported symbol keys with notes on ctrl+symbol behavior ([#450](https://github.com/badlogic/pi-mono/pull/450) by [@kaofelix](https://github.com/kaofelix))

## [0.34.0] - 2026-01-04

### Added

- Hook API: `pi.getActiveTools()` and `pi.setActiveTools(toolNames)` for dynamically enabling/disabling tools from hooks
- Hook API: `pi.getAllTools()` to enumerate all configured tools (built-in via --tools or default, plus custom tools)
- Hook API: `pi.registerFlag(name, options)` and `pi.getFlag(name)` for hooks to register custom CLI flags (parsed automatically)
- Hook API: `pi.registerShortcut(shortcut, options)` for hooks to register custom keyboard shortcuts using `KeyId` (e.g., `Key.shift("p")`). Conflicts with built-in shortcuts are skipped, conflicts between hooks logged as warnings.
- Hook API: `ctx.ui.setWidget(key, content)` for status displays above the editor. Accepts either a string array or a component factory function.
- Hook API: `theme.strikethrough(text)` for strikethrough text styling
- Hook API: `before_agent_start` handlers can now return `systemPromptAppend` to dynamically append text to the system prompt for that turn. Multiple hooks' appends are concatenated.
- Hook API: `before_agent_start` handlers can now return multiple messages (all are injected, not just the first)
- `/hotkeys` command now shows hook-registered shortcuts in a separate "Hooks" section
- New example hook: `plan-mode.ts` - Claude Code-style read-only exploration mode:
  - Toggle via `/plan` command, `Shift+P` shortcut, or `--plan` CLI flag
  - Read-only tools: `read`, `bash`, `grep`, `find`, `ls` (no `edit`/`write`)
  - Bash commands restricted to non-destructive operations (blocks `rm`, `mv`, `git commit`, `npm install`, etc.)
  - Interactive prompt after each response: execute plan, stay in plan mode, or refine
  - Todo list widget showing progress with checkboxes and strikethrough for completed items
  - Each todo has a unique ID; agent marks items done by outputting `[DONE:id]`
  - Progress updates via `agent_end` hook (parses completed items from final message)
  - `/todos` command to view current plan progress
  - Shows `⏸ plan` indicator in footer when in plan mode, `📋 2/5` when executing
  - State persists across sessions (including todo progress)
- New example hook: `tools.ts` - Interactive `/tools` command to enable/disable tools with session persistence
- New example hook: `pirate.ts` - Demonstrates `systemPromptAppend` to make the agent speak like a pirate
- Tool registry now contains all built-in tools (read, bash, edit, write, grep, find, ls) even when `--tools` limits the initially active set. Hooks can enable any tool from the registry via `pi.setActiveTools()`.
- System prompt now automatically rebuilds when tools change via `setActiveTools()`, updating tool descriptions and guidelines to match the new tool set
- Hook errors now display full stack traces for easier debugging
- Event bus (`pi.events`) for tool/hook communication: shared pub/sub between custom tools and hooks
- Custom tools now have `pi.sendMessage()` to send messages directly to the agent session without needing the event bus
- `sendMessage()` supports `deliverAs: "nextTurn"` to queue messages for the next user prompt

### Changed

- Removed image placeholders after copy & paste, replaced with inserting image file paths directly. ([#442](https://github.com/badlogic/pi-mono/pull/442) by [@mitsuhiko](https://github.com/mitsuhiko))

### Fixed

- Fixed potential text decoding issues in bash executor by using streaming TextDecoder instead of Buffer.toString()
- External editor (Ctrl-G) now shows full pasted content instead of `[paste #N ...]` placeholders ([#444](https://github.com/badlogic/pi-mono/pull/444) by [@aliou](https://github.com/aliou))

## [0.33.0] - 2026-01-04

### Breaking Changes

- **Key detection functions removed from `@mariozechner/pi-tui`**: All `isXxx()` key detection functions (`isEnter()`, `isEscape()`, `isCtrlC()`, etc.) have been removed. Use `matchesKey(data, keyId)` instead (e.g., `matchesKey(data, "enter")`, `matchesKey(data, "ctrl+c")`). This affects hooks and custom tools that use `ctx.ui.custom()` with keyboard input handling. ([#405](https://github.com/badlogic/pi-mono/pull/405))

### Added

- Clipboard image paste support via `Ctrl+V`. Images are saved to a temp file and attached to the message. Works on macOS, Windows, and Linux (X11). ([#419](https://github.com/badlogic/pi-mono/issues/419))
- Configurable keybindings via `~/.pi/agent/keybindings.json`. All keyboard shortcuts (editor navigation, deletion, app actions like model cycling, etc.) can now be customized. Supports multiple bindings per action. ([#405](https://github.com/badlogic/pi-mono/pull/405) by [@hjanuschka](https://github.com/hjanuschka))
- `/quit` and `/exit` slash commands to gracefully exit the application. Unlike double Ctrl+C, these properly await hook and custom tool cleanup handlers before exiting. ([#426](https://github.com/badlogic/pi-mono/pull/426) by [@ben-vargas](https://github.com/ben-vargas))

### Fixed

- Subagent example README referenced incorrect filename `subagent.ts` instead of `index.ts` ([#427](https://github.com/badlogic/pi-mono/pull/427) by [@Whamp](https://github.com/Whamp))

## [0.32.3] - 2026-01-03

### Fixed

- `--list-models` no longer shows Google Vertex AI models without explicit authentication configured
- JPEG/GIF/WebP images not displaying in terminals using Kitty graphics protocol (Kitty, Ghostty, WezTerm). The protocol requires PNG format, so non-PNG images are now converted before display.
- Version check URL typo preventing update notifications from working ([#423](https://github.com/badlogic/pi-mono/pull/423) by [@skuridin](https://github.com/skuridin))
- Large images exceeding Anthropic's 5MB limit now retry with progressive quality/size reduction ([#424](https://github.com/badlogic/pi-mono/pull/424) by [@mitsuhiko](https://github.com/mitsuhiko))

## [0.32.2] - 2026-01-03

### Added

- `$ARGUMENTS` syntax for custom slash commands as alternative to `$@` for all arguments joined. Aligns with patterns used by Claude, Codex, and OpenCode. Both syntaxes remain fully supported. ([#418](https://github.com/badlogic/pi-mono/pull/418) by [@skuridin](https://github.com/skuridin))

### Changed

- **Slash commands and hook commands now work during streaming**: Previously, using a slash command or hook command while the agent was streaming would crash with "Agent is already processing". Now:
  - Hook commands execute immediately (they manage their own LLM interaction via `pi.sendMessage()`)
  - File-based slash commands are expanded and queued via steer/followUp
  - `steer()` and `followUp()` now expand file-based slash commands and error on hook commands (hook commands cannot be queued)
  - `prompt()` accepts new `streamingBehavior` option (`"steer"` or `"followUp"`) to specify queueing behavior during streaming
  - RPC `prompt` command now accepts optional `streamingBehavior` field
    ([#420](https://github.com/badlogic/pi-mono/issues/420))

### Fixed

- Slash command argument substitution now processes positional arguments (`$1`, `$2`, etc.) before all-arguments (`$@`, `$ARGUMENTS`) to prevent recursive substitution when argument values contain dollar-digit patterns like `$100`. ([#418](https://github.com/badlogic/pi-mono/pull/418) by [@skuridin](https://github.com/skuridin))

## [0.32.1] - 2026-01-03

### Added

- Shell commands without context contribution: use `!!command` to execute a bash command that is shown in the TUI and saved to session history but excluded from LLM context. Useful for running commands you don't want the AI to see. ([#414](https://github.com/badlogic/pi-mono/issues/414))

### Fixed

- Edit tool diff not displaying in TUI due to race condition between async preview computation and tool execution

## [0.32.0] - 2026-01-03

### Breaking Changes

- **Queue API replaced with steer/followUp**: The `queueMessage()` method has been split into two methods with different delivery semantics ([#403](https://github.com/badlogic/pi-mono/issues/403)):
  - `steer(text)`: Interrupts the agent mid-run (Enter while streaming). Delivered after current tool execution.
  - `followUp(text)`: Waits until the agent finishes (Alt+Enter while streaming). Delivered only when agent stops.
- **Settings renamed**: `queueMode` setting renamed to `steeringMode`. Added new `followUpMode` setting. Old settings.json files are migrated automatically.
- **AgentSession methods renamed**:
  - `queueMessage()` → `steer()` and `followUp()`
  - `queueMode` getter → `steeringMode` and `followUpMode` getters
  - `setQueueMode()` → `setSteeringMode()` and `setFollowUpMode()`
  - `queuedMessageCount` → `pendingMessageCount`
  - `getQueuedMessages()` → `getSteeringMessages()` and `getFollowUpMessages()`
  - `clearQueue()` now returns `{ steering: string[], followUp: string[] }`
  - `hasQueuedMessages()` → `hasPendingMessages()`
- **Hook API signature changed**: `pi.sendMessage()` second parameter changed from `triggerTurn?: boolean` to `options?: { triggerTurn?, deliverAs? }`. Use `deliverAs: "followUp"` for follow-up delivery. Affects both hooks and internal `sendHookMessage()` method.
- **RPC API changes**:
  - `queue_message` command → `steer` and `follow_up` commands
  - `set_queue_mode` command → `set_steering_mode` and `set_follow_up_mode` commands
  - `RpcSessionState.queueMode` → `steeringMode` and `followUpMode`
- **Settings UI**: "Queue mode" setting split into "Steering mode" and "Follow-up mode"

### Added

- Configurable double-escape action: choose whether double-escape with empty editor opens `/tree` (default) or `/branch`. Configure via `/settings` or `doubleEscapeAction` in settings.json ([#404](https://github.com/badlogic/pi-mono/issues/404))
- Vertex AI provider (`google-vertex`): access Gemini models via Google Cloud Vertex AI using Application Default Credentials ([#300](https://github.com/badlogic/pi-mono/pull/300) by [@default-anton](https://github.com/default-anton))
- Built-in provider overrides in `models.json`: override just `baseUrl` to route a built-in provider through a proxy while keeping all its models, or define `models` to fully replace the provider ([#406](https://github.com/badlogic/pi-mono/pull/406) by [@yevhen](https://github.com/yevhen))
- Automatic image resizing: images larger than 2000x2000 are resized for better model compatibility. Original dimensions are injected into the prompt. Controlled via `/settings` or `images.autoResize` in settings.json. ([#402](https://github.com/badlogic/pi-mono/pull/402) by [@mitsuhiko](https://github.com/mitsuhiko))
- Alt+Enter keybind to queue follow-up messages while agent is streaming
- `Theme` and `ThemeColor` types now exported for hooks using `ctx.ui.custom()`
- Terminal window title now displays "pi - dirname" to identify which project session you're in ([#407](https://github.com/badlogic/pi-mono/pull/407) by [@kaofelix](https://github.com/kaofelix))

### Changed

- Editor component now uses word wrapping instead of character-level wrapping for better readability ([#382](https://github.com/badlogic/pi-mono/pull/382) by [@nickseelert](https://github.com/nickseelert))

### Fixed

- `/model` selector now opens instantly instead of waiting for OAuth token refresh. Token refresh is deferred until a model is actually used.
- Shift+Space, Shift+Backspace, and Shift+Delete now work correctly in Kitty-protocol terminals (Kitty, WezTerm, etc.) instead of being silently ignored ([#411](https://github.com/badlogic/pi-mono/pull/411) by [@nathyong](https://github.com/nathyong))
- `AgentSession.prompt()` now throws if called while the agent is already streaming, preventing race conditions. Use `steer()` or `followUp()` to queue messages during streaming.
- Ctrl+C now works like Escape in selector components, so mashing Ctrl+C will eventually close the program ([#400](https://github.com/badlogic/pi-mono/pull/400) by [@mitsuhiko](https://github.com/mitsuhiko))

## [0.31.1] - 2026-01-02

### Fixed

- Model selector no longer allows negative index when pressing arrow keys before models finish loading ([#398](https://github.com/badlogic/pi-mono/pull/398) by [@mitsuhiko](https://github.com/mitsuhiko))
- Type guard functions (`isBashToolResult`, etc.) now exported at runtime, not just in type declarations ([#397](https://github.com/badlogic/pi-mono/issues/397))

## [0.31.0] - 2026-01-02

This release introduces session trees for in-place branching, major API changes to hooks and custom tools, and structured compaction with file tracking.

### Session Tree

Sessions now use a tree structure with `id`/`parentId` fields. This enables in-place branching: navigate to any previous point with `/tree`, continue from there, and switch between branches while preserving all history in a single file.

**Existing sessions are automatically migrated** (v1 → v2) on first load. No manual action required.

New entry types: `BranchSummaryEntry` (context from abandoned branches), `CustomEntry` (hook state), `CustomMessageEntry` (hook-injected messages), `LabelEntry` (bookmarks).

See [docs/session.md](docs/session.md) for the file format and `SessionManager` API.

### Hooks Migration

The hooks API has been restructured with more granular events and better session access.

**Type renames:**

- `HookEventContext` → `HookContext`
- `HookCommandContext` is now a new interface extending `HookContext` with session control methods

**Event changes:**

- The monolithic `session` event is now split into granular events: `session_start`, `session_before_switch`, `session_switch`, `session_before_branch`, `session_branch`, `session_before_compact`, `session_compact`, `session_shutdown`
- `session_before_switch` and `session_switch` events now include `reason: "new" | "resume"` to distinguish between `/new` and `/resume`
- New `session_before_tree` and `session_tree` events for `/tree` navigation (hook can provide custom branch summary)
- New `before_agent_start` event: inject messages before the agent loop starts
- New `context` event: modify messages non-destructively before each LLM call
- Session entries are no longer passed in events. Use `ctx.sessionManager.getEntries()` or `ctx.sessionManager.getBranch()` instead

**API changes:**

- `pi.send(text, attachments?)` → `pi.sendMessage(message, triggerTurn?)` (creates `CustomMessageEntry`)
- New `pi.appendEntry(customType, data?)` for hook state persistence (not in LLM context)
- New `pi.registerCommand(name, options)` for custom slash commands (handler receives `HookCommandContext`)
- New `pi.registerMessageRenderer(customType, renderer)` for custom TUI rendering
- New `ctx.isIdle()`, `ctx.abort()`, `ctx.hasQueuedMessages()` for agent state (available in all events)
- New `ctx.ui.editor(title, prefill?)` for multi-line text editing with Ctrl+G external editor support
- New `ctx.ui.custom(component)` for full TUI component rendering with keyboard focus
- New `ctx.ui.setStatus(key, text)` for persistent status text in footer (multiple hooks can set their own)
- New `ctx.ui.theme` getter for styling text with theme colors
- `ctx.exec()` moved to `pi.exec()`
- `ctx.sessionFile` → `ctx.sessionManager.getSessionFile()`
- New `ctx.modelRegistry` and `ctx.model` for API key resolution

**HookCommandContext (slash commands only):**

- `ctx.waitForIdle()` - wait for agent to finish streaming
- `ctx.newSession(options?)` - create new sessions with optional setup callback
- `ctx.fork(entryId) - fork from a specific entry, creating a new session file
- `ctx.navigateTree(targetId, options?)` - navigate the session tree

These methods are only on `HookCommandContext` (not `HookContext`) because they can deadlock if called from event handlers that run inside the agent loop.

**Removed:**

- `hookTimeout` setting (hooks no longer have timeouts; use Ctrl+C to abort)
- `resolveApiKey` parameter (use `ctx.modelRegistry.getApiKey(model)`)

See [docs/hooks.md](docs/hooks.md) and [examples/hooks/](examples/hooks/) for the current API.

### Custom Tools Migration

The custom tools API has been restructured to mirror the hooks pattern with a context object.

**Type renames:**

- `CustomAgentTool` → `CustomTool`
- `ToolAPI` → `CustomToolAPI`
- `ToolContext` → `CustomToolContext`
- `ToolSessionEvent` → `CustomToolSessionEvent`

**Execute signature changed:**

```typescript
// Before (v0.30.2)
execute(toolCallId, params, signal, onUpdate)

// After
execute(toolCallId, params, onUpdate, ctx, signal?)
```

The new `ctx: CustomToolContext` provides `sessionManager`, `modelRegistry`, `model`, and agent state methods:

- `ctx.isIdle()` - check if agent is streaming
- `ctx.hasQueuedMessages()` - check if user has queued messages (skip interactive prompts)
- `ctx.abort()` - abort current operation (fire-and-forget)

**Session event changes:**

- `CustomToolSessionEvent` now only has `reason` and `previousSessionFile`
- Session entries are no longer in the event. Use `ctx.sessionManager.getBranch()` or `ctx.sessionManager.getEntries()` to reconstruct state
- Reasons: `"start" | "switch" | "branch" | "tree" | "shutdown"` (no separate `"new"` reason; `/new` triggers `"switch"`)
- `dispose()` method removed. Use `onSession` with `reason: "shutdown"` for cleanup

See [docs/custom-tools.md](docs/custom-tools.md) and [examples/custom-tools/](examples/custom-tools/) for the current API.

### SDK Migration

**Type changes:**

- `CustomAgentTool` → `CustomTool`
- `AppMessage` → `AgentMessage`
- `sessionFile` returns `string | undefined` (was `string | null`)
- `model` returns `Model | undefined` (was `Model | null`)
- `Attachment` type removed. Use `ImageContent` from `@mariozechner/pi-ai` instead. Add images directly to message content arrays.

**AgentSession API:**

- `branch(entryIndex: number)` → `branch(entryId: string)`
- `getUserMessagesForBranching()` returns `{ entryId, text }` instead of `{ entryIndex, text }`
- `reset()` → `newSession(options?)` where options has optional `parentSession` for lineage tracking
- `newSession()` and `switchSession()` now return `Promise<boolean>` (false if cancelled by hook)
- New `navigateTree(targetId, options?)` for in-place tree navigation

**Hook integration:**

- New `sendHookMessage(message, triggerTurn?)` for hook message injection

**SessionManager API:**

- Method renames: `saveXXX()` → `appendXXX()` (e.g., `appendMessage`, `appendCompaction`)
- `branchInPlace()` → `branch()`
- `reset()` → `newSession(options?)` with optional `parentSession` for lineage tracking
- `createBranchedSessionFromEntries(entries, index)` → `createBranchedSession(leafId)`
- `SessionHeader.branchedFrom` → `SessionHeader.parentSession`
- `saveCompaction(entry)` → `appendCompaction(summary, firstKeptEntryId, tokensBefore, details?)`
- `getEntries()` now excludes the session header (use `getHeader()` separately)
- `getSessionFile()` returns `string | undefined` (undefined for in-memory sessions)
- New tree methods: `getTree()`, `getBranch()`, `getLeafId()`, `getLeafEntry()`, `getEntry()`, `getChildren()`, `getLabel()`
- New append methods: `appendCustomEntry()`, `appendCustomMessageEntry()`, `appendLabelChange()`
- New branch methods: `branch(entryId)`, `branchWithSummary()`

**ModelRegistry (new):**

`ModelRegistry` is a new class that manages model discovery and API key resolution. It combines built-in models with custom models from `models.json` and resolves API keys via `AuthStorage`.

```typescript
import {
  discoverAuthStorage,
  discoverModels,
} from "@mariozechner/pi-coding-agent";

const authStorage = discoverAuthStorage(); // ~/.pi/agent/auth.json
const modelRegistry = discoverModels(authStorage); // + ~/.pi/agent/models.json

// Get all models (built-in + custom)
const allModels = modelRegistry.getAll();

// Get only models with valid API keys
const available = await modelRegistry.getAvailable();

// Find specific model
const model = modelRegistry.find("anthropic", "claude-sonnet-4-20250514");

// Get API key for a model
const apiKey = await modelRegistry.getApiKey(model);
```

This replaces the old `resolveApiKey` callback pattern. Hooks and custom tools access it via `ctx.modelRegistry`.

**Renamed exports:**

- `messageTransformer` → `convertToLlm`
- `SessionContext` alias `LoadedSession` removed

See [docs/sdk.md](docs/sdk.md) and [examples/sdk/](examples/sdk/) for the current API.

### RPC Migration

**Session commands:**

- `reset` command → `new_session` command with optional `parentSession` field

**Branching commands:**

- `branch` command: `entryIndex` → `entryId`
- `get_branch_messages` response: `entryIndex` → `entryId`

**Type changes:**

- Messages are now `AgentMessage` (was `AppMessage`)
- `prompt` command: `attachments` field replaced with `images` field using `ImageContent` format

**Compaction events:**

- `auto_compaction_start` now includes `reason` field (`"threshold"` or `"overflow"`)
- `auto_compaction_end` now includes `willRetry` field
- `compact` response includes full `CompactionResult` (`summary`, `firstKeptEntryId`, `tokensBefore`, `details`)

See [docs/rpc.md](docs/rpc.md) for the current protocol.

### Structured Compaction

Compaction and branch summarization now use a structured output format:

- Clear sections: Goal, Progress, Key Information, File Operations
- File tracking: `readFiles` and `modifiedFiles` arrays in `details`, accumulated across compactions
- Conversations are serialized to text before summarization to prevent the model from "continuing" them

The `before_compact` and `before_tree` hook events allow custom compaction implementations. See [docs/compaction.md](docs/compaction.md).

### Interactive Mode

**`/tree` command:**

- Navigate the full session tree in-place
- Search by typing, page with ←/→
- Filter modes (Ctrl+O): default → no-tools → user-only → labeled-only → all
- Press `l` to label entries as bookmarks
- Selecting a branch switches context and optionally injects a summary of the abandoned branch

**Entry labels:**

- Bookmark any entry via `/tree` → select → `l`
- Labels appear in tree view and persist as `LabelEntry`

**Theme changes (breaking for custom themes):**

Custom themes must add these new color tokens or they will fail to load:

- `selectedBg`: background for selected/highlighted items in tree selector and other components
- `customMessageBg`: background for hook-injected messages (`CustomMessageEntry`)
- `customMessageText`: text color for hook messages
- `customMessageLabel`: label color for hook messages (the `[customType]` prefix)

Total color count increased from 46 to 50. See [docs/themes.md](docs/themes.md) for the full color list and copy values from the built-in dark/light themes.

**Settings:**

- `enabledModels`: allowlist models in `settings.json` (same format as `--models` CLI)

### Added

- `ctx.ui.setStatus(key, text)` for hooks to display persistent status text in the footer ([#385](https://github.com/badlogic/pi-mono/pull/385) by [@prateekmedia](https://github.com/prateekmedia))
- `ctx.ui.theme` getter for styling status text and other output with theme colors
- `/share` command to upload session as a secret GitHub gist and get a shareable URL via pi.dev ([#380](https://github.com/badlogic/pi-mono/issues/380))
- HTML export now includes a tree visualization sidebar for navigating session branches ([#375](https://github.com/badlogic/pi-mono/issues/375))
- HTML export supports keyboard shortcuts: Ctrl+T to toggle thinking blocks, Ctrl+O to toggle tool outputs
- HTML export supports theme-configurable background colors via optional `export` section in theme JSON ([#387](https://github.com/badlogic/pi-mono/pull/387) by [@mitsuhiko](https://github.com/mitsuhiko))
- HTML export syntax highlighting now uses theme colors and matches TUI rendering
- **Snake game example hook**: Demonstrates `ui.custom()`, `registerCommand()`, and session persistence. See [examples/hooks/snake.ts](examples/hooks/snake.ts).
- **`thinkingText` theme token**: Configurable color for thinking block text. ([#366](https://github.com/badlogic/pi-mono/pull/366) by [@paulbettner](https://github.com/paulbettner))

### Changed

- **Entry IDs**: Session entries now use short 8-character hex IDs instead of full UUIDs
- **API key priority**: `ANTHROPIC_OAUTH_TOKEN` now takes precedence over `ANTHROPIC_API_KEY`
- HTML export template split into separate files (template.html, template.css, template.js) for easier maintenance

### Fixed

- HTML export now properly sanitizes user messages containing HTML tags like `<style>` that could break DOM rendering
- Crash when displaying bash output containing Unicode format characters like U+0600-U+0604 ([#372](https://github.com/badlogic/pi-mono/pull/372) by [@HACKE-RC](https://github.com/HACKE-RC))
- **Footer shows full session stats**: Token usage and cost now include all messages, not just those after compaction. ([#322](https://github.com/badlogic/pi-mono/issues/322))
- **Status messages spam chat log**: Rapidly changing settings (e.g., thinking level via Shift+Tab) would add multiple status lines. Sequential status updates now coalesce into a single line. ([#365](https://github.com/badlogic/pi-mono/pull/365) by [@paulbettner](https://github.com/paulbettner))
- **Toggling thinking blocks during streaming shows nothing**: Pressing Ctrl+T while streaming would hide the current message until streaming completed.
- **Resuming session resets thinking level to off**: Initial model and thinking level were not saved to session file, causing `--resume`/`--continue` to default to `off`. ([#342](https://github.com/badlogic/pi-mono/issues/342) by [@aliou](https://github.com/aliou))
- **Hook `tool_result` event ignores errors from custom tools**: The `tool_result` hook event was never emitted when tools threw errors, and always had `isError: false` for successful executions. Now emits the event with correct `isError` value in both success and error cases. ([#374](https://github.com/badlogic/pi-mono/issues/374) by [@nicobailon](https://github.com/nicobailon))
- **Edit tool fails on Windows due to CRLF line endings**: Files with CRLF line endings now match correctly when LLMs send LF-only text. Line endings are normalized before matching and restored to original style on write. ([#355](https://github.com/badlogic/pi-mono/issues/355) by [@Pratham-Dubey](https://github.com/Pratham-Dubey))
- **Edit tool fails on files with UTF-8 BOM**: Files with UTF-8 BOM marker could cause "text not found" errors since the LLM doesn't include the invisible BOM character. BOM is now stripped before matching and restored on write. ([#394](https://github.com/badlogic/pi-mono/pull/394) by [@prathamdby](https://github.com/prathamdby))
- **Use bash instead of sh on Unix**: Fixed shell commands using `/bin/sh` instead of `/bin/bash` on Unix systems. ([#328](https://github.com/badlogic/pi-mono/pull/328) by [@dnouri](https://github.com/dnouri))
- **OAuth login URL clickable**: Made OAuth login URLs clickable in terminal. ([#349](https://github.com/badlogic/pi-mono/pull/349) by [@Cursivez](https://github.com/Cursivez))
- **Improved error messages**: Better error messages when `apiKey` or `model` are missing. ([#346](https://github.com/badlogic/pi-mono/pull/346) by [@ronyrus](https://github.com/ronyrus))
- **Session file validation**: `findMostRecentSession()` now validates session headers before returning, preventing non-session JSONL files from being loaded
- **Compaction error handling**: `generateSummary()` and `generateTurnPrefixSummary()` now throw on LLM errors instead of returning empty strings
- **Compaction with branched sessions**: Fixed compaction incorrectly including entries from abandoned branches, causing token overflow errors. Compaction now uses `sessionManager.getPath()` to work only on the current branch path, eliminating 80+ lines of duplicate entry collection logic between `prepareCompaction()` and `compact()`
- **enabledModels glob patterns**: `--models` and `enabledModels` now support glob patterns like `github-copilot/*` or `*sonnet*`. Previously, patterns were only matched literally or via substring search. ([#337](https://github.com/badlogic/pi-mono/issues/337))

## [0.30.2] - 2025-12-26

### Changed

- **Consolidated migrations**: Moved auth migration from `AuthStorage.migrateLegacy()` to new `migrations.ts` module.

## [0.30.1] - 2025-12-26

### Fixed

- **Sessions saved to wrong directory**: In v0.30.0, sessions were being saved to `~/.pi/agent/` instead of `~/.pi/agent/sessions/<encoded-cwd>/`, breaking `--resume` and `/resume`. Misplaced sessions are automatically migrated on startup. ([#320](https://github.com/badlogic/pi-mono/issues/320) by [@aliou](https://github.com/aliou))
- **Custom system prompts missing context**: When using a custom system prompt string, project context files (AGENTS.md), skills, date/time, and working directory were not appended. ([#321](https://github.com/badlogic/pi-mono/issues/321))

## [0.30.0] - 2025-12-25

### Breaking Changes

- **SessionManager API**: The second parameter of `create()`, `continueRecent()`, and `list()` changed from `agentDir` to `sessionDir`. When provided, it specifies the session directory directly (no cwd encoding). When omitted, uses default (`~/.pi/agent/sessions/<encoded-cwd>/`). `open()` no longer takes `agentDir`. ([#313](https://github.com/badlogic/pi-mono/pull/313))

### Added

- **`--session-dir` flag**: Use a custom directory for sessions instead of the default `~/.pi/agent/sessions/<encoded-cwd>/`. Works with `-c` (continue) and `-r` (resume) flags. ([#313](https://github.com/badlogic/pi-mono/pull/313) by [@scutifer](https://github.com/scutifer))
- **Reverse model cycling and model selector**: Shift+Ctrl+P cycles models backward, Ctrl+L opens model selector (retaining text in editor). ([#315](https://github.com/badlogic/pi-mono/pull/315) by [@mitsuhiko](https://github.com/mitsuhiko))

## [0.29.1] - 2025-12-25

### Added

- **Automatic custom system prompt loading**: Pi now auto-loads `SYSTEM.md` files to replace the default system prompt. Project-local `.pi/SYSTEM.md` takes precedence over global `~/.pi/agent/SYSTEM.md`. CLI `--system-prompt` flag overrides both. ([#309](https://github.com/badlogic/pi-mono/issues/309))
- **Unified `/settings` command**: New settings menu consolidating thinking level, theme, queue mode, auto-compact, show images, hide thinking, and collapse changelog. Replaces individual `/thinking`, `/queue`, `/theme`, `/autocompact`, and `/show-images` commands. ([#310](https://github.com/badlogic/pi-mono/issues/310))

### Fixed

- **Custom tools/hooks with typebox subpath imports**: Fixed jiti alias for `@sinclair/typebox` to point to package root instead of entry file, allowing imports like `@sinclair/typebox/compiler` to resolve correctly. ([#311](https://github.com/badlogic/pi-mono/issues/311) by [@kim0](https://github.com/kim0))

## [0.29.0] - 2025-12-25

### Breaking Changes

- **Renamed `/clear` to `/new`**: The command to start a fresh session is now `/new`. Hook event reasons `before_clear`/`clear` are now `before_new`/`new`. Merry Christmas [@mitsuhiko](https://github.com/mitsuhiko)! ([#305](https://github.com/badlogic/pi-mono/pull/305))

### Added

- **Auto-space before pasted file paths**: When pasting a file path (starting with `/`, `~`, or `.`) after a word character, a space is automatically prepended. ([#307](https://github.com/badlogic/pi-mono/pull/307) by [@mitsuhiko](https://github.com/mitsuhiko))
- **Word navigation in input fields**: Added Ctrl+Left/Right and Alt+Left/Right for word-by-word cursor movement. ([#306](https://github.com/badlogic/pi-mono/pull/306) by [@kim0](https://github.com/kim0))
- **Full Unicode input**: Input fields now accept Unicode characters beyond ASCII. ([#306](https://github.com/badlogic/pi-mono/pull/306) by [@kim0](https://github.com/kim0))

### Fixed

- **Readline-style Ctrl+W**: Now skips trailing whitespace before deleting the preceding word, matching standard readline behavior. ([#306](https://github.com/badlogic/pi-mono/pull/306) by [@kim0](https://github.com/kim0))

## [0.28.0] - 2025-12-25

### Changed

- **Credential storage refactored**: API keys and OAuth tokens are now stored in `~/.pi/agent/auth.json` instead of `oauth.json` and `settings.json`. Existing credentials are automatically migrated on first run. ([#296](https://github.com/badlogic/pi-mono/issues/296))

- **SDK API changes** ([#296](https://github.com/badlogic/pi-mono/issues/296)):

  - Added `AuthStorage` class for credential management (API keys and OAuth tokens)
  - Added `ModelRegistry` class for model discovery and API key resolution
  - Added `discoverAuthStorage()` and `discoverModels()` discovery functions
  - `createAgentSession()` now accepts `authStorage` and `modelRegistry` options
  - Removed `configureOAuthStorage()`, `defaultGetApiKey()`, `findModel()`, `discoverAvailableModels()`
  - Removed `getApiKey` callback option (use `AuthStorage.setRuntimeApiKey()` for runtime overrides)
  - Use `getModel()` from `@mariozechner/pi-ai` for built-in models, `modelRegistry.find()` for custom models + built-in models
  - See updated [SDK documentation](docs/sdk.md) and [README](README.md)

- **Settings changes**: Removed `apiKeys` from `settings.json`. Use `auth.json` instead. ([#296](https://github.com/badlogic/pi-mono/issues/296))

### Fixed

- **Duplicate skill warnings for symlinks**: Skills loaded via symlinks pointing to the same file are now silently deduplicated instead of showing name collision warnings. ([#304](https://github.com/badlogic/pi-mono/pull/304) by [@mitsuhiko](https://github.com/mitsuhiko))

## [0.27.9] - 2025-12-24

### Fixed

- **Model selector and --list-models with settings.json API keys**: Models with API keys configured in settings.json (but not in environment variables) now properly appear in the /model selector and `--list-models` output. ([#295](https://github.com/badlogic/pi-mono/issues/295))

## [0.27.8] - 2025-12-24

### Fixed

- **API key priority**: OAuth tokens now take priority over settings.json API keys. Previously, an API key in settings.json would trump OAuth, causing users logged in with a plan (unlimited tokens) to be billed via PAYG instead.

## [0.27.7] - 2025-12-24

### Fixed

- **Thinking tag leakage**: Fixed Claude mimicking literal `</thinking>` tags in responses. Unsigned thinking blocks (from aborted streams) are now converted to plain text without `<thinking>` tags. The TUI still displays them as thinking blocks. ([#302](https://github.com/badlogic/pi-mono/pull/302) by [@nicobailon](https://github.com/nicobailon))

## [0.27.6] - 2025-12-24

### Added

- **Compaction hook improvements**: The `before_compact` session event now includes:

  - `previousSummary`: Summary from the last compaction (if any), so hooks can preserve accumulated context
  - `messagesToKeep`: Messages that will be kept after the summary (recent turns), in addition to `messagesToSummarize`
  - `resolveApiKey`: Function to resolve API keys for any model (checks settings, OAuth, env vars)
  - Removed `apiKey` string in favor of `resolveApiKey` for more flexibility

- **SessionManager API cleanup**:
  - Renamed `loadSessionFromEntries()` to `buildSessionContext()` (builds LLM context from entries, handling compaction)
  - Renamed `loadEntries()` to `getEntries()` (returns defensive copy of all session entries)
  - Added `buildSessionContext()` method to SessionManager

## [0.27.5] - 2025-12-24

### Added

- **HTML export syntax highlighting**: Code blocks in markdown and tool outputs (read, write) now have syntax highlighting using highlight.js with theme-aware colors matching the TUI.
- **HTML export improvements**: Render markdown server-side using marked (tables, headings, code blocks, etc.), honor user's chosen theme (light/dark), add image rendering for user messages, and style code blocks with TUI-like language markers. ([@scutifer](https://github.com/scutifer))

### Fixed

- **Ghostty inline images in tmux**: Fixed terminal detection for Ghostty when running inside tmux by checking `GHOSTTY_RESOURCES_DIR` env var. ([#299](https://github.com/badlogic/pi-mono/pull/299) by [@nicobailon](https://github.com/nicobailon))

## [0.27.4] - 2025-12-24

### Fixed

- **Symlinked skill directories**: Skills in symlinked directories (e.g., `~/.pi/agent/skills/my-skills -> /path/to/skills`) are now correctly discovered and loaded.

## [0.27.3] - 2025-12-24

### Added

- **API keys in settings.json**: Store API keys in `~/.pi/agent/settings.json` under the `apiKeys` field (e.g., `{ "apiKeys": { "anthropic": "sk-..." } }`). Settings keys take priority over environment variables. ([#295](https://github.com/badlogic/pi-mono/issues/295))

### Fixed

- **Allow startup without API keys**: Interactive mode no longer throws when no API keys are configured. Users can now start the agent and use `/login` to authenticate. ([#288](https://github.com/badlogic/pi-mono/issues/288))
- **`--system-prompt` file path support**: The `--system-prompt` argument now correctly resolves file paths (like `--append-system-prompt` already did). ([#287](https://github.com/badlogic/pi-mono/pull/287) by [@scutifer](https://github.com/scutifer))

## [0.27.2] - 2025-12-23

### Added

- **Skip conversation restore on branch**: Hooks can return `{ skipConversationRestore: true }` from `before_branch` to create the branched session file without restoring conversation messages. Useful for checkpoint hooks that restore files separately. ([#286](https://github.com/badlogic/pi-mono/pull/286) by [@nicobarray](https://github.com/nicobarray))

## [0.27.1] - 2025-12-22

### Fixed

- **Skill discovery performance**: Skip `node_modules` directories when recursively scanning for skills. Fixes ~60ms startup delay when skill directories contain npm dependencies.

### Added

- **Startup timing instrumentation**: Set `PI_TIMING=1` to see startup performance breakdown (interactive mode only).

## [0.27.0] - 2025-12-22

### Breaking

- **Session hooks API redesign**: Merged `branch` event into `session` event. `BranchEvent`, `BranchEventResult` types and `pi.on("branch", ...)` removed. Use `pi.on("session", ...)` with `reason: "before_branch" | "branch"` instead. `AgentSession.branch()` returns `{ cancelled }` instead of `{ skipped }`. `AgentSession.reset()` and `switchSession()` now return `boolean` (false if cancelled by hook). RPC commands `reset`, `switch_session`, and `branch` now include `cancelled` in response data. ([#278](https://github.com/badlogic/pi-mono/issues/278))

### Added

- **Session lifecycle hooks**: Added `before_*` variants (`before_switch`, `before_clear`, `before_branch`) that fire before actions and can be cancelled with `{ cancel: true }`. Added `shutdown` reason for graceful exit handling. ([#278](https://github.com/badlogic/pi-mono/issues/278))

### Fixed

- **File tab completion display**: File paths no longer get cut off early. Folders now show trailing `/` and removed redundant "directory"/"file" labels to maximize horizontal space. ([#280](https://github.com/badlogic/pi-mono/issues/280))

- **Bash tool visual line truncation**: Fixed bash tool output in collapsed mode to use visual line counting (accounting for line wrapping) instead of logical line counting. Now consistent with bash-execution.ts behavior. Extracted shared `truncateToVisualLines` utility. ([#275](https://github.com/badlogic/pi-mono/issues/275))

## [0.26.1] - 2025-12-22

### Fixed

- **SDK tools respect cwd**: Core tools (bash, read, edit, write, grep, find, ls) now properly use the `cwd` option from `createAgentSession()`. Added tool factory functions (`createBashTool`, `createReadTool`, etc.) for SDK users who specify custom `cwd` with explicit tools. ([#279](https://github.com/badlogic/pi-mono/issues/279))

## [0.26.0] - 2025-12-22

### Added

- **SDK for programmatic usage**: New `createAgentSession()` factory with full control over model, tools, hooks, skills, session persistence, and settings. Philosophy: "omit to discover, provide to override". Includes 12 examples and comprehensive documentation. ([#272](https://github.com/badlogic/pi-mono/issues/272))

- **Project-specific settings**: Settings now load from both `~/.pi/agent/settings.json` (global) and `<cwd>/.pi/settings.json` (project). Project settings override global with deep merge for nested objects. Project settings are read-only (for version control). ([#276](https://github.com/badlogic/pi-mono/pull/276))

- **SettingsManager static factories**: `SettingsManager.create(cwd?, agentDir?)` for file-based settings, `SettingsManager.inMemory(settings?)` for testing. Added `applyOverrides()` for programmatic overrides.

- **SessionManager static factories**: `SessionManager.create()`, `SessionManager.open()`, `SessionManager.continueRecent()`, `SessionManager.inMemory()`, `SessionManager.list()` for flexible session management.

## [0.25.4] - 2025-12-22

### Fixed

- **Syntax highlighting stderr spam**: Fixed cli-highlight logging errors to stderr when markdown contains malformed code fences (e.g., missing newlines around closing backticks). Now validates language identifiers before highlighting and falls back silently to plain text. ([#274](https://github.com/badlogic/pi-mono/issues/274))

## [0.25.3] - 2025-12-21

### Added

- **Gemini 3 preview models**: Added `gemini-3-pro-preview` and `gemini-3-flash-preview` to the google-gemini-cli provider. ([#264](https://github.com/badlogic/pi-mono/pull/264) by [@LukeFost](https://github.com/LukeFost))

- **External editor support**: Press `Ctrl+G` to edit your message in an external editor. Uses `$VISUAL` or `$EDITOR` environment variable. On successful save, the message is replaced; on cancel, the original is kept. ([#266](https://github.com/badlogic/pi-mono/pull/266) by [@aliou](https://github.com/aliou))

- **Process suspension**: Press `Ctrl+Z` to suspend pi and return to the shell. Resume with `fg` as usual. ([#267](https://github.com/badlogic/pi-mono/pull/267) by [@aliou](https://github.com/aliou))

- **Configurable skills directories**: Added granular control over skill sources with `enableCodexUser`, `enableClaudeUser`, `enableClaudeProject`, `enablePiUser`, `enablePiProject` toggles, plus `customDirectories` and `ignoredSkills` settings. ([#269](https://github.com/badlogic/pi-mono/pull/269) by [@nicobailon](https://github.com/nicobailon))

- **Skills CLI filtering**: Added `--skills <patterns>` flag for filtering skills with glob patterns. Also added `includeSkills` setting and glob pattern support for `ignoredSkills`. ([#268](https://github.com/badlogic/pi-mono/issues/268))

## [0.25.2] - 2025-12-21

### Fixed

- **Image shifting in tool output**: Fixed an issue where images in tool output would shift down (due to accumulating spacers) each time the tool output was expanded or collapsed via Ctrl+O.

## [0.25.1] - 2025-12-21

### Fixed

- **Gemini image reading broken**: Fixed the `read` tool returning images causing flaky/broken responses with Gemini models. Images in tool results are now properly formatted per the Gemini API spec.

- **Tab completion for absolute paths**: Fixed tab completion producing `//tmp` instead of `/tmp/`. Also fixed symlinks to directories (like `/tmp`) not getting a trailing slash, which prevented continuing to tab through subdirectories.

## [0.25.0] - 2025-12-20

### Added

- **Interruptible tool execution**: Queuing a message while tools are executing now interrupts the current tool batch. Remaining tools are skipped with an error result, and your queued message is processed immediately. Useful for redirecting the agent mid-task. ([#259](https://github.com/badlogic/pi-mono/pull/259) by [@steipete](https://github.com/steipete))

- **Google Gemini CLI OAuth provider**: Access Gemini 2.0/2.5 models for free via Google Cloud Code Assist. Login with `/login` and select "Google Gemini CLI". Uses your Google account with rate limits.

- **Google Antigravity OAuth provider**: Access Gemini 3, Claude (sonnet/opus thinking models), and GPT-OSS models for free via Google's Antigravity sandbox. Login with `/login` and select "Antigravity". Uses your Google account with rate limits.

### Changed

- **Model selector respects --models scope**: The `/model` command now only shows models specified via `--models` flag when that flag is used, instead of showing all available models. This prevents accidentally selecting models from unintended providers. ([#255](https://github.com/badlogic/pi-mono/issues/255))

### Fixed

- **Connection errors not retried**: Added "connection error" to the list of retryable errors so Anthropic connection drops trigger auto-retry instead of silently failing. ([#252](https://github.com/badlogic/pi-mono/issues/252))

- **Thinking level not clamped on model switch**: Fixed TUI showing xhigh thinking level after switching to a model that doesn't support it. Thinking level is now automatically clamped to model capabilities. ([#253](https://github.com/badlogic/pi-mono/issues/253))

- **Cross-model thinking handoff**: Fixed error when switching between models with different thinking signature formats (e.g., GPT-OSS to Claude thinking models via Antigravity). Thinking blocks without signatures are now converted to text with `<thinking>` delimiters.

## [0.24.5] - 2025-12-20

### Fixed

- **Input buffering in iTerm2**: Fixed Ctrl+C, Ctrl+D, and other keys requiring multiple presses in iTerm2. The cell size query response parser was incorrectly holding back keyboard input.

## [0.24.4] - 2025-12-20

### Fixed

- **Arrow keys and Enter in selector components**: Fixed arrow keys and Enter not working in model selector, session selector, OAuth selector, and other selector components when Caps Lock or Num Lock is enabled. ([#243](https://github.com/badlogic/pi-mono/issues/243))

## [0.24.3] - 2025-12-19

### Fixed

- **Footer overflow on narrow terminals**: Fixed footer path display exceeding terminal width when resizing to very narrow widths, causing rendering crashes. /arminsayshi

## [0.24.2] - 2025-12-20

### Fixed

- **More Kitty keyboard protocol fixes**: Fixed Backspace, Enter, Home, End, and Delete keys not working with Caps Lock enabled. The initial fix in 0.24.1 missed several key handlers that were still using raw byte detection. Now all key handlers use the helper functions that properly mask out lock key bits. ([#243](https://github.com/badlogic/pi-mono/issues/243))

## [0.24.1] - 2025-12-19

### Added

- **OAuth and model config exports**: Scripts using `AgentSession` directly can now import `getAvailableModels`, `getApiKeyForModel`, `findModel`, `login`, `logout`, and `getOAuthProviders` from `@mariozechner/pi-coding-agent` to reuse OAuth token storage and model resolution. ([#245](https://github.com/badlogic/pi-mono/issues/245))

- **xhigh thinking level for gpt-5.2 models**: The thinking level selector and shift+tab cycling now show xhigh option for gpt-5.2 and gpt-5.2-codex models (in addition to gpt-5.1-codex-max). ([#236](https://github.com/badlogic/pi-mono/pull/236) by [@theBucky](https://github.com/theBucky))

### Fixed

- **Hooks wrap custom tools**: Custom tools are now executed through the hook wrapper, so `tool_call`/`tool_result` hooks can observe, block, and modify custom tool executions (consistent with hook type docs). ([#248](https://github.com/badlogic/pi-mono/pull/248) by [@nicobailon](https://github.com/nicobailon))

- **Hook onUpdate callback forwarding**: The `onUpdate` callback is now correctly forwarded through the hook wrapper, fixing custom tool progress updates. ([#238](https://github.com/badlogic/pi-mono/pull/238) by [@nicobailon](https://github.com/nicobailon))

- **Terminal cleanup on Ctrl+C in session selector**: Fixed terminal not being properly restored when pressing Ctrl+C in the session selector. ([#247](https://github.com/badlogic/pi-mono/pull/247) by [@aliou](https://github.com/aliou))

- **OpenRouter models with colons in IDs**: Fixed parsing of OpenRouter model IDs that contain colons (e.g., `openrouter:meta-llama/llama-4-scout:free`). ([#242](https://github.com/badlogic/pi-mono/pull/242) by [@aliou](https://github.com/aliou))

- **Global AGENTS.md loaded twice**: Fixed global AGENTS.md being loaded twice when present in both `~/.pi/agent/` and the current directory. ([#239](https://github.com/badlogic/pi-mono/pull/239) by [@aliou](https://github.com/aliou))

- **Kitty keyboard protocol on Linux**: Fixed keyboard input not working in Ghostty on Linux when Num Lock is enabled. The Kitty protocol includes Caps Lock and Num Lock state in modifier values, which broke key detection. Now correctly masks out lock key bits when matching keyboard shortcuts. ([#243](https://github.com/badlogic/pi-mono/issues/243))

- **Emoji deletion and cursor movement**: Backspace, Delete, and arrow keys now correctly handle multi-codepoint characters like emojis. Previously, deleting an emoji would leave partial bytes, corrupting the editor state. ([#240](https://github.com/badlogic/pi-mono/issues/240))

## [0.24.0] - 2025-12-19

### Added

- **Subagent orchestration example**: Added comprehensive custom tool example for spawning and orchestrating sub-agents with isolated context windows. Includes scout/planner/reviewer/worker agents and workflow commands for multi-agent pipelines. ([#215](https://github.com/badlogic/pi-mono/pull/215) by [@nicobailon](https://github.com/nicobailon))

- **`getMarkdownTheme()` export**: Custom tools can now import `getMarkdownTheme()` from `@mariozechner/pi-coding-agent` to use the same markdown styling as the main UI.

- **`pi.exec()` signal and timeout support**: Custom tools and hooks can now pass `{ signal, timeout }` options to `pi.exec()` for cancellation and timeout handling. The result includes a `killed` flag when the process was terminated.

- **Kitty keyboard protocol support**: Shift+Enter, Alt+Enter, Shift+Tab, Ctrl+D, and all Ctrl+key combinations now work in Ghostty, Kitty, WezTerm, and other modern terminals. ([#225](https://github.com/badlogic/pi-mono/pull/225) by [@kim0](https://github.com/kim0))

- **Dynamic API key refresh**: OAuth tokens (GitHub Copilot, Anthropic OAuth) are now refreshed before each LLM call, preventing failures in long-running agent loops where tokens expire mid-session. ([#223](https://github.com/badlogic/pi-mono/pull/223) by [@kim0](https://github.com/kim0))

- **`/hotkeys` command**: Shows all keyboard shortcuts in a formatted table.

- **Markdown table borders**: Tables now render with proper top and bottom borders.

### Changed

- **Subagent example improvements**: Parallel mode now streams updates from all tasks. Chain mode shows all completed steps during streaming. Expanded view uses proper markdown rendering with syntax highlighting. Usage footer shows turn count.

- **Skills standard compliance**: Skills now adhere to the [Agent Skills standard](https://agentskills.io/specification). Validates name (must match parent directory, lowercase, max 64 chars), description (required, max 1024 chars), and frontmatter fields. Warns on violations but remains lenient. Prompt format changed to XML structure. Removed `{baseDir}` placeholder in favor of relative paths. ([#231](https://github.com/badlogic/pi-mono/issues/231))

### Fixed

- **JSON mode stdout flush**: Fixed race condition where `pi --mode json` could exit before all output was written to stdout, causing consumers to miss final events.

- **Symlinked tools, hooks, and slash commands**: Discovery now correctly follows symlinks when scanning for custom tools, hooks, and slash commands. ([#219](https://github.com/badlogic/pi-mono/pull/219), [#232](https://github.com/badlogic/pi-mono/pull/232) by [@aliou](https://github.com/aliou))

### Breaking Changes

- **Custom tools now require `index.ts` entry point**: Auto-discovered custom tools must be in a subdirectory with an `index.ts` file. The old pattern `~/.pi/agent/tools/mytool.ts` must become `~/.pi/agent/tools/mytool/index.ts`. This allows multi-file tools to import helper modules. Explicit paths via `--tool` or `settings.json` still work with any `.ts` file.

- **Hook `tool_result` event restructured**: The `ToolResultEvent` now exposes full tool result data instead of just text. ([#233](https://github.com/badlogic/pi-mono/pull/233))
  - Removed: `result: string` field
  - Added: `content: (TextContent | ImageContent)[]` - full content array
  - Added: `details: unknown` - tool-specific details (typed per tool via discriminated union on `toolName`)
  - `ToolResultEventResult.result` renamed to `ToolResultEventResult.text` (removed), use `content` instead
  - Hook handlers returning `{ result: "..." }` must change to `{ content: [{ type: "text", text: "..." }] }`
  - Built-in tool details types exported: `BashToolDetails`, `ReadToolDetails`, `GrepToolDetails`, `FindToolDetails`, `LsToolDetails`, `TruncationResult`
  - Type guards exported for narrowing: `isBashToolResult`, `isReadToolResult`, `isEditToolResult`, `isWriteToolResult`, `isGrepToolResult`, `isFindToolResult`, `isLsToolResult`

## [0.23.4] - 2025-12-18

### Added

- **Syntax highlighting**: Added syntax highlighting for markdown code blocks, read tool output, and write tool content. Uses cli-highlight with theme-aware color mapping and VS Code-style syntax colors. ([#214](https://github.com/badlogic/pi-mono/pull/214) by [@svkozak](https://github.com/svkozak))

- **Intra-line diff highlighting**: Edit tool now shows word-level changes with inverse highlighting when a single line is modified. Multi-line changes show all removed lines first, then all added lines.

### Fixed

- **Gemini tool result format**: Fixed tool result format for Gemini 3 Flash Preview which strictly requires `{ output: value }` for success and `{ error: value }` for errors. Previous format using `{ result, isError }` was rejected by newer Gemini models. ([#213](https://github.com/badlogic/pi-mono/issues/213), [#220](https://github.com/badlogic/pi-mono/pull/220))

- **Google baseUrl configuration**: Google provider now respects `baseUrl` configuration for custom endpoints or API proxies. ([#216](https://github.com/badlogic/pi-mono/issues/216), [#221](https://github.com/badlogic/pi-mono/pull/221) by [@theBucky](https://github.com/theBucky))

- **Google provider FinishReason**: Added handling for new `IMAGE_RECITATION` and `IMAGE_OTHER` finish reasons. Upgraded @google/genai to 1.34.0.

## [0.23.3] - 2025-12-17

### Fixed

- Check for compaction before submitting user prompt, not just after agent turn ends. This catches cases where user aborts mid-response and context is already near the limit.

### Changed

- Improved system prompt documentation section with clearer pointers to specific doc files for custom models, themes, skills, hooks, custom tools, and RPC.

- Cleaned up documentation:

  - `theme.md`: Added missing color tokens (`thinkingXhigh`, `bashMode`)
  - `skills.md`: Rewrote with better framing and examples
  - `hooks.md`: Fixed timeout/error handling docs, added import aliases section
  - `custom-tools.md`: Added intro with use cases and comparison table
  - `rpc.md`: Added missing `hook_error` event documentation
  - `README.md`: Complete settings table, condensed philosophy section, standardized OAuth docs

- Hooks loader now supports same import aliases as custom tools (`@sinclair/typebox`, `@mariozechner/pi-ai`, `@mariozechner/pi-tui`, `@mariozechner/pi-coding-agent`).

### Breaking Changes

- **Hooks**: `turn_end` event's `toolResults` type changed from `AppMessage[]` to `ToolResultMessage[]`. If you have hooks that handle `turn_end` events and explicitly type the results, update your type annotations.

## [0.23.2] - 2025-12-17

### Fixed

- Fixed Claude models via GitHub Copilot re-answering all previous prompts in multi-turn conversations. The issue was that assistant message content was sent as an array instead of a string, which Copilot's Claude adapter misinterpreted. Also added missing `Openai-Intent: conversation-edits` header and fixed `X-Initiator` logic to check for any assistant/tool message in history. ([#209](https://github.com/badlogic/pi-mono/issues/209))

- Detect image MIME type via file magic (read tool and `@file` attachments), not filename extension.

- Fixed markdown tables overflowing terminal width. Tables now wrap cell contents to fit available width instead of breaking borders mid-row. ([#206](https://github.com/badlogic/pi-mono/pull/206) by [@kim0](https://github.com/kim0))

## [0.23.1] - 2025-12-17

### Fixed

- Fixed TUI performance regression caused by Box component lacking render caching. Built-in tools now use Text directly (like v0.22.5), and Box has proper caching for custom tool rendering.

- Fixed custom tools failing to load from `~/.pi/agent/tools/` when pi is installed globally. Module imports (`@sinclair/typebox`, `@mariozechner/pi-tui`, `@mariozechner/pi-ai`) are now resolved via aliases.

## [0.23.0] - 2025-12-17

### Added

- **Custom tools**: Extend pi with custom tools written in TypeScript. Tools can provide custom TUI rendering, interact with users via `pi.ui` (select, confirm, input, notify), and maintain state across sessions via `onSession` callback. See [docs/custom-tools.md](docs/custom-tools.md) and [examples/custom-tools/](examples/custom-tools/). ([#190](https://github.com/badlogic/pi-mono/issues/190))

- **Hook and tool examples**: Added `examples/hooks/` and `examples/custom-tools/` with working examples. Examples are now bundled in npm and binary releases.

### Breaking Changes

- **Hooks**: Replaced `session_start` and `session_switch` events with unified `session` event. Use `event.reason` (`"start" | "switch" | "clear"`) to distinguish. Event now includes `entries` array for state reconstruction.

## [0.22.5] - 2025-12-17

### Fixed

- Fixed `--session` flag not saving sessions in print mode (`-p`). The session manager was never receiving events because no subscriber was attached.

## [0.22.4] - 2025-12-17

### Added

- `--list-models [search]` CLI flag to list available models with optional fuzzy search. Shows provider, model ID, context window, max output, thinking support, and image support. Only lists models with configured API keys. ([#203](https://github.com/badlogic/pi-mono/issues/203))

### Fixed

- Fixed tool execution showing green (success) background while still running. Now correctly shows gray (pending) background until the tool completes.

## [0.22.3] - 2025-12-16

### Added

- **Streaming bash output**: Bash tool now streams output in real-time during execution. The TUI displays live progress with the last 5 lines visible (expandable with ctrl+o). ([#44](https://github.com/badlogic/pi-mono/issues/44))

### Changed

- **Tool output display**: When collapsed, tool output now shows the last N lines instead of the first N lines, making streaming output more useful.

- Updated `@mariozechner/pi-ai` with X-Initiator header support for GitHub Copilot, ensuring agent calls are not deducted from quota. ([#200](https://github.com/badlogic/pi-mono/pull/200) by [@kim0](https://github.com/kim0))

### Fixed

- Fixed editor text being cleared during compaction. Text typed while compaction is running is now preserved. ([#179](https://github.com/badlogic/pi-mono/issues/179))
- Improved RGB to 256-color mapping for terminals without truecolor support. Now correctly uses grayscale ramp for neutral colors and preserves semantic tints (green for success, red for error, blue for pending) instead of mapping everything to wrong cube colors.
- `/think off` now actually disables thinking for all providers. Previously, providers like Gemini with "dynamic thinking" enabled by default would still use thinking even when turned off. ([#180](https://github.com/badlogic/pi-mono/pull/180) by [@markusylisiurunen](https://github.com/markusylisiurunen))

## [0.22.2] - 2025-12-15

### Changed

- Updated `@mariozechner/pi-ai` with interleaved thinking enabled by default for Anthropic Claude 4 models.

## [0.22.1] - 2025-12-15

_Dedicated to Peter's shoulder ([@steipete](https://twitter.com/steipete))_

### Changed

- Updated `@mariozechner/pi-ai` with interleaved thinking support for Anthropic models.

## [0.22.0] - 2025-12-15

### Added

- **GitHub Copilot support**: Use GitHub Copilot models via OAuth login (`/login` -> "GitHub Copilot"). Supports both github.com and GitHub Enterprise. Models are sourced from models.dev and include Claude, GPT, Gemini, Grok, and more. All models are automatically enabled after login. ([#191](https://github.com/badlogic/pi-mono/pull/191) by [@cau1k](https://github.com/cau1k))

### Fixed

- Model selector fuzzy search now matches against provider name (not just model ID) and supports space-separated tokens where all tokens must match

## [0.21.0] - 2025-12-14

### Added

- **Inline image rendering**: Terminals supporting Kitty graphics protocol (Kitty, Ghostty, WezTerm) or iTerm2 inline images now render images inline in tool output. Aspect ratio is preserved by querying terminal cell dimensions on startup. Toggle with `/show-images` command or `terminal.showImages` setting. Falls back to text placeholder on unsupported terminals or when disabled. ([#177](https://github.com/badlogic/pi-mono/pull/177) by [@nicobailon](https://github.com/nicobailon))

- **Gemini 3 Pro thinking levels**: Thinking level selector now works with Gemini 3 Pro models. Minimal/low map to Google's LOW, medium/high map to Google's HIGH. ([#176](https://github.com/badlogic/pi-mono/pull/176) by [@markusylisiurunen](https://github.com/markusylisiurunen))

### Fixed

- Fixed read tool failing on macOS screenshot filenames due to Unicode Narrow No-Break Space (U+202F) in timestamp. Added fallback to try macOS variant paths and consolidated duplicate expandPath functions into shared path-utils.ts. ([#181](https://github.com/badlogic/pi-mono/pull/181) by [@nicobailon](https://github.com/nicobailon))

- Fixed double blank lines rendering after markdown code blocks ([#173](https://github.com/badlogic/pi-mono/pull/173) by [@markusylisiurunen](https://github.com/markusylisiurunen))

## [0.20.1] - 2025-12-13

### Added

- **Exported skills API**: `loadSkillsFromDir`, `formatSkillsForPrompt`, and related types are now exported for use by other packages (e.g., mom).

## [0.20.0] - 2025-12-13

### Breaking Changes

- **Pi skills now use `SKILL.md` convention**: Pi skills must now be named `SKILL.md` inside a directory, matching Codex CLI format. Previously any `*.md` file was treated as a skill. Migrate by renaming `~/.pi/agent/skills/foo.md` to `~/.pi/agent/skills/foo/SKILL.md`.

### Added

- Display loaded skills on startup in interactive mode

## [0.19.1] - 2025-12-12

### Fixed

- Documentation: Added skills system documentation to README (setup, usage, CLI flags, settings)

## [0.19.0] - 2025-12-12

### Added

- **Skills system**: Auto-discover and load instruction files on-demand. Supports Claude Code (`~/.claude/skills/*/SKILL.md`), Codex CLI (`~/.codex/skills/`), and Pi-native formats (`~/.pi/agent/skills/`, `.pi/skills/`). Skills are listed in system prompt with descriptions, agent loads them via read tool when needed. Supports `{baseDir}` placeholder. Disable with `--no-skills` or `skills.enabled: false` in settings. ([#169](https://github.com/badlogic/pi-mono/issues/169))

- **Version flag**: Added `--version` / `-v` flag to display the current version and exit. ([#170](https://github.com/badlogic/pi-mono/pull/170))

## [0.18.2] - 2025-12-11

### Added

- **Auto-retry on transient errors**: Automatically retries requests when providers return overloaded, rate limit, or server errors (429, 500, 502, 503, 504). Uses exponential backoff (2s, 4s, 8s). Shows retry status in TUI with option to cancel via Escape. Configurable in `settings.json` via `retry.enabled`, `retry.maxRetries`, `retry.baseDelayMs`. RPC mode emits `auto_retry_start` and `auto_retry_end` events. ([#157](https://github.com/badlogic/pi-mono/issues/157))

- **HTML export line numbers**: Read tool calls in HTML exports now display line number ranges (e.g., `file.txt:10-20`) when offset/limit parameters are used, matching the TUI display format. Line numbers appear in yellow color for better visibility. ([#166](https://github.com/badlogic/pi-mono/issues/166))

### Fixed

- **Branch selector now works with single message**: Previously the branch selector would not open when there was only one user message. Now it correctly allows branching from any message, including the first one. This is needed for checkpoint hooks to restore state from before the first message. ([#163](https://github.com/badlogic/pi-mono/issues/163))

- **In-memory branching for `--no-session` mode**: Branching now works correctly in `--no-session` mode without creating any session files. The conversation is truncated in memory.

- **Git branch indicator now works in subdirectories**: The footer's git branch detection now walks up the directory hierarchy to find the git root, so it works when running pi from a subdirectory of a repository. ([#156](https://github.com/badlogic/pi-mono/issues/156))

## [0.18.1] - 2025-12-10

### Added

- **Mistral provider**: Added support for Mistral AI models. Set `MISTRAL_API_KEY` environment variable to use.

### Fixed

- Fixed print mode (`-p`) not exiting after output when custom themes are present (theme watcher now properly stops in print mode) ([#161](https://github.com/badlogic/pi-mono/issues/161))

## [0.18.0] - 2025-12-10

### Added

- **Hooks system**: TypeScript modules that extend agent behavior by subscribing to lifecycle events. Hooks can intercept tool calls, prompt for confirmation, modify results, and inject messages from external sources. Auto-discovered from `~/.pi/agent/hooks/*.ts` and `.pi/hooks/*.ts`. Thanks to [@nicobailon](https://github.com/nicobailon) for the collaboration on the design and implementation. ([#145](https://github.com/badlogic/pi-mono/issues/145), supersedes [#158](https://github.com/badlogic/pi-mono/pull/158))

- **`pi.send()` API**: Hooks can inject messages into the agent session from external sources (file watchers, webhooks, CI systems). If streaming, messages are queued; otherwise a new agent loop starts immediately.

- **`--hook <path>` CLI flag**: Load hook files directly for testing without modifying settings.

- **Hook events**: `session_start`, `session_switch`, `agent_start`, `agent_end`, `turn_start`, `turn_end`, `tool_call` (can block), `tool_result` (can modify), `branch`.

- **Hook UI primitives**: `ctx.ui.select()`, `ctx.ui.confirm()`, `ctx.ui.input()`, `ctx.ui.notify()` for interactive prompts from hooks.

- **Hooks documentation**: Full API reference at `docs/hooks.md`, shipped with npm package.

## [0.17.0] - 2025-12-09

### Changed

- **Simplified compaction flow**: Removed proactive compaction (aborting mid-turn when threshold approached). Compaction now triggers in two cases only: (1) overflow error from LLM, which compacts and auto-retries, or (2) threshold crossed after a successful turn, which compacts without retry.

- **Compaction retry uses `Agent.continue()`**: Auto-retry after overflow now uses the new `continue()` API instead of re-sending the user message, preserving exact context state.

- **Merged turn prefix summary**: When a turn is split during compaction, the turn prefix summary is now merged into the main history summary instead of being stored separately.

### Added

- **`isCompacting` property on AgentSession**: Check if auto-compaction is currently running.

- **Session compaction indicator**: When resuming a compacted session, displays "Session compacted N times" status message.

### Fixed

- **Block input during compaction**: User input is now blocked while auto-compaction is running to prevent race conditions.

- **Skip error messages in usage calculation**: Context size estimation now skips both aborted and error messages, as neither have valid usage data.

## [0.16.0] - 2025-12-09

### Breaking Changes

- **New RPC protocol**: The RPC mode (`--mode rpc`) has been completely redesigned with a new JSON protocol. The old protocol is no longer supported. See [`docs/rpc.md`](docs/rpc.md) for the new protocol documentation and [`test/rpc-example.ts`](test/rpc-example.ts) for a working example. Includes `RpcClient` TypeScript class for easy integration. ([#91](https://github.com/badlogic/pi-mono/issues/91))

### Changed

- **README restructured**: Reorganized documentation from 30+ flat sections into 10 logical groups. Converted verbose subsections to scannable tables. Consolidated philosophy sections. Reduced size by ~60% while preserving all information.

## [0.15.0] - 2025-12-09

### Changed

- **Major code refactoring**: Restructured codebase for better maintainability and separation of concerns. Moved files into organized directories (`core/`, `modes/`, `utils/`, `cli/`). Extracted `AgentSession` class as central session management abstraction. Split `main.ts` and `tui-renderer.ts` into focused modules. See `DEVELOPMENT.md` for the new code map. ([#153](https://github.com/badlogic/pi-mono/issues/153))

## [0.14.2] - 2025-12-08

### Added

- `/debug` command now includes agent messages as JSONL in the output

### Fixed

- Fix crash when bash command outputs binary data (e.g., `curl` downloading a video file)

## [0.14.1] - 2025-12-08

### Fixed

- Fix build errors with tsgo 7.0.0-dev.20251208.1 by properly importing `ReasoningEffort` type

## [0.14.0] - 2025-12-08

### Breaking Changes

- **Custom themes require new color tokens**: Themes must now include `thinkingXhigh` and `bashMode` color tokens. The theme loader provides helpful error messages listing missing tokens. See built-in themes (dark.json, light.json) for reference values.

### Added

- **OpenAI compatibility overrides in models.json**: Custom models using `openai-completions` API can now specify a `compat` object to override provider quirks (`supportsStore`, `supportsDeveloperRole`, `supportsReasoningEffort`, `maxTokensField`). Useful for LiteLLM, custom proxies, and other non-standard endpoints. ([#133](https://github.com/badlogic/pi-mono/issues/133), thanks @fink-andreas for the initial idea and PR)

- **xhigh thinking level**: Added `xhigh` thinking level for OpenAI codex-max models. Cycle through thinking levels with Shift+Tab; `xhigh` appears only when using a codex-max model. ([#143](https://github.com/badlogic/pi-mono/issues/143))

- **Collapse changelog setting**: Add `"collapseChangelog": true` to `~/.pi/agent/settings.json` to show a condensed "Updated to vX.Y.Z" message instead of the full changelog after updates. Use `/changelog` to view the full changelog. ([#148](https://github.com/badlogic/pi-mono/issues/148))

- **Bash mode**: Execute shell commands directly from the editor by prefixing with `!` (e.g., `!ls -la`). Output streams in real-time, is added to the LLM context, and persists in session history. Supports multiline commands, cancellation (Escape), truncation for large outputs, and preview/expand toggle (Ctrl+O). Also available in RPC mode via `{"type":"bash","command":"..."}`. ([#112](https://github.com/badlogic/pi-mono/pull/112), original implementation by [@markusylisiurunen](https://github.com/markusylisiurunen))

## [0.13.2] - 2025-12-07

### Changed

- **Tool output truncation**: All tools now enforce consistent truncation limits with actionable notices for the LLM. ([#134](https://github.com/badlogic/pi-mono/issues/134))
  - **Limits**: 2000 lines OR 50KB (whichever hits first), never partial lines
  - **read**: Shows `[Showing lines X-Y of Z. Use offset=N to continue]`. If first line exceeds 50KB, suggests bash command
  - **bash**: Tail truncation with temp file. Shows `[Showing lines X-Y of Z. Full output: /tmp/...]`
  - **grep**: Pre-truncates match lines to 500 chars. Shows match limit and line truncation notices
  - **find/ls**: Shows result/entry limit notices
  - TUI displays truncation warnings in yellow at bottom of tool output (visible even when collapsed)

## [0.13.1] - 2025-12-06

### Added

- **Flexible Windows shell configuration**: The bash tool now supports multiple shell sources beyond Git Bash. Resolution order: (1) custom `shellPath` in settings.json, (2) Git Bash in standard locations, (3) any bash.exe on PATH. This enables Cygwin, MSYS2, and other bash environments. Configure with `~/.pi/agent/settings.json`: `{"shellPath": "C:\\cygwin64\\bin\\bash.exe"}`.

### Fixed

- **Windows binary detection**: Fixed Bun compiled binary detection on Windows by checking for URL-encoded `%7EBUN` in addition to `$bunfs` and `~BUN` in `import.meta.url`. This ensures the binary correctly locates supporting files (package.json, themes, etc.) next to the executable.

## [0.12.15] - 2025-12-06

### Fixed

- **Editor crash with emojis/CJK characters**: Fixed crash when pasting or typing text containing wide characters (emojis like ✅, CJK characters) that caused line width to exceed terminal width. The editor now uses grapheme-aware text wrapping with proper visible width calculation.

## [0.12.14] - 2025-12-06

### Added

- **Double-Escape Branch Shortcut**: Press Escape twice with an empty editor to quickly open the `/branch` selector for conversation branching.

## [0.12.13] - 2025-12-05

### Changed

- **Faster startup**: Version check now runs in parallel with TUI initialization instead of blocking startup for up to 1 second. Update notifications appear in chat when the check completes.

## [0.12.12] - 2025-12-05

### Changed

- **Footer display**: Token counts now use M suffix for millions (e.g., `10.2M` instead of `10184k`). Context display shortened from `61.3% of 200k` to `61.3%/200k`.

### Fixed

- **Multi-key sequences in inputs**: Inputs like model search now handle multi-key sequences identically to the main prompt editor. ([#122](https://github.com/badlogic/pi-mono/pull/122) by [@markusylisiurunen](https://github.com/markusylisiurunen))
- **Line wrapping escape codes**: Fixed underline style bleeding into padding when wrapping long URLs. ANSI codes now attach to the correct content, and line-end resets only turn off underline (preserving background colors). ([#109](https://github.com/badlogic/pi-mono/issues/109))

### Added

- **Fuzzy search models and sessions**: Implemented a simple fuzzy search for models and sessions (e.g., `codexmax` now finds `gpt-5.1-codex-max`). ([#122](https://github.com/badlogic/pi-mono/pull/122) by [@markusylisiurunen](https://github.com/markusylisiurunen))
- **Prompt History Navigation**: Browse previously submitted prompts using Up/Down arrow keys when the editor is empty. Press Up to cycle through older prompts, Down to return to newer ones or clear the editor. Similar to shell history and Claude Code's prompt history feature. History is session-scoped and stores up to 100 entries. ([#121](https://github.com/badlogic/pi-mono/pull/121) by [@nicobailon](https://github.com/nicobailon))
- **`/resume` Command**: Switch to a different session mid-conversation. Opens an interactive selector showing all available sessions. Equivalent to the `--resume` CLI flag but can be used without restarting the agent. ([#117](https://github.com/badlogic/pi-mono/pull/117) by [@hewliyang](https://github.com/hewliyang))

## [0.12.11] - 2025-12-05

### Changed

- **Compaction UI**: Simplified collapsed compaction indicator to show warning-colored text with token count instead of styled banner. Removed redundant success message after compaction. ([#108](https://github.com/badlogic/pi-mono/issues/108))

### Fixed

- **Print mode error handling**: `-p` flag now outputs error messages and exits with code 1 when requests fail, instead of silently producing no output.
- **Branch selector crash**: Fixed TUI crash when user messages contained Unicode characters (like `✔` or `›`) that caused line width to exceed terminal width. Now uses proper `truncateToWidth` instead of `substring`.
- **Bash output escape sequences**: Fixed incomplete stripping of terminal escape sequences in bash tool output. `stripAnsi` misses some sequences like standalone String Terminator (`ESC \`), which could cause rendering issues when displaying captured TUI output.
- **Footer overflow crash**: Fixed TUI crash when terminal width is too narrow for the footer stats line. The footer now truncates gracefully instead of overflowing.

### Added

- **`authHeader` option in models.json**: Custom providers can set `"authHeader": true` to automatically add `Authorization: Bearer <apiKey>` header. Useful for providers that require explicit auth headers. ([#81](https://github.com/badlogic/pi-mono/issues/81))
- **`--append-system-prompt` Flag**: Append additional text or file contents to the system prompt. Supports both inline text and file paths. Complements `--system-prompt` for layering custom instructions without replacing the base system prompt. ([#114](https://github.com/badlogic/pi-mono/pull/114) by [@markusylisiurunen](https://github.com/markusylisiurunen))
- **Thinking Block Toggle**: Added `Ctrl+T` shortcut to toggle visibility of LLM thinking blocks. When toggled off, shows a static "Thinking..." label instead of full content. Useful for reducing visual clutter during long conversations. ([#113](https://github.com/badlogic/pi-mono/pull/113) by [@markusylisiurunen](https://github.com/markusylisiurunen))

## [0.12.10] - 2025-12-04

### Added

- Added `gpt-5.1-codex-max` model support

## [0.12.9] - 2025-12-04

### Added

- **`/copy` Command**: Copy the last agent message to clipboard. Works cross-platform (macOS, Windows, Linux). Useful for extracting text from rendered Markdown output. ([#105](https://github.com/badlogic/pi-mono/pull/105) by [@markusylisiurunen](https://github.com/markusylisiurunen))

## [0.12.8] - 2025-12-04

- Fix: Use CTRL+O consistently for compaction expand shortcut (not CMD+O on Mac)

## [0.12.7] - 2025-12-04

### Added

- **Context Compaction**: Long sessions can now be compacted to reduce context usage while preserving recent conversation history. ([#92](https://github.com/badlogic/pi-mono/issues/92), [docs](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/README.md#context-compaction))
  - `/compact [instructions]`: Manually compact context with optional custom instructions for the summary
  - `/autocompact`: Toggle automatic compaction when context exceeds threshold
  - Compaction summarizes older messages while keeping recent messages (default 20k tokens) verbatim
  - Auto-compaction triggers when context reaches `contextWindow - reserveTokens` (default 16k reserve)
  - Compacted sessions show a collapsible summary in the TUI (toggle with `o` key)
  - HTML exports include compaction summaries as collapsible sections
  - RPC mode supports `{"type":"compact"}` command and auto-compaction (emits compaction events)
- **Branch Source Tracking**: Branched sessions now store `branchedFrom` in the session header, containing the path to the original session file. Useful for tracing session lineage.

## [0.12.5] - 2025-12-03

### Added

- **Forking/Rebranding Support**: All branding (app name, config directory, environment variable names) is now configurable via `piConfig` in `package.json`. Forks can change `piConfig.name` and `piConfig.configDir` to rebrand the CLI without code changes. Affects CLI banner, help text, config paths, and error messages. ([#95](https://github.com/badlogic/pi-mono/pull/95))

### Fixed

- **Bun Binary Detection**: Fixed Bun compiled binary failing to start after Bun updated its virtual filesystem path format from `%7EBUN` to `$bunfs`. ([#95](https://github.com/badlogic/pi-mono/pull/95))

## [0.12.4] - 2025-12-02

### Added

- **RPC Termination Safeguard**: When running as an RPC worker (stdin pipe detected), the CLI now exits immediately if the parent process terminates unexpectedly. Prevents orphaned RPC workers from persisting indefinitely and consuming system resources.

## [0.12.3] - 2025-12-02

### Fixed

- **Rate limit handling**: Anthropic rate limit errors now trigger automatic retry with exponential backoff (base 10s, max 5 retries). Previously these errors would abort the request immediately.
- **Usage tracking during retries**: Retried requests now correctly accumulate token usage from all attempts, not just the final successful one. Fixes artificially low token counts when requests were retried.

## [0.12.2] - 2025-12-02

### Changed

- Removed support for gpt-4.5-preview and o3 models (not yet available)

## [0.12.1] - 2025-12-02

### Added

- **Models**: Added support for OpenAI's new models:
  - `gpt-4.1` (128K context)
  - `gpt-4.1-mini` (128K context)
  - `gpt-4.1-nano` (128K context)
  - `o3` (200K context, reasoning model)
  - `o4-mini` (200K context, reasoning model)

## [0.12.0] - 2025-12-02

### Added

- **`-p, --print` Flag**: Run in non-interactive batch mode. Processes input message or piped stdin without TUI, prints agent response directly to stdout. Ideal for scripting, piping, and CI/CD integration. Exits after first response.
- **`-P, --print-streaming` Flag**: Like `-p`, but streams response tokens as they arrive. Use `--print-streaming --no-markdown` for raw unformatted output.
- **`--print-turn` Flag**: Continue processing tool calls and agent turns until the agent naturally finishes or requires user input. Combine with `-p` for complete multi-turn conversations.
- **`--no-markdown` Flag**: Output raw text without Markdown formatting. Useful when piping output to tools that expect plain text.
- **Streaming Print Mode**: Added internal `printStreaming` option for streaming output in non-TUI mode.
- **RPC Mode `print` Command**: Send `{"type":"print","content":"text"}` to get formatted print output via `print_output` events.
- **Auto-Save in Print Mode**: Print mode conversations are automatically saved to the session directory, allowing later resumption with `--continue`.
- **Thinking level options**: Added `--thinking-off`, `--thinking-minimal`, `--thinking-low`, `--thinking-medium`, `--thinking-high` flags for directly specifying thinking level without the selector UI.

### Changed

- **Simplified RPC Protocol**: Replaced the `prompt` wrapper command with direct message objects. Send `{"role":"user","content":"text"}` instead of `{"type":"prompt","message":"text"}`. Better aligns with message format throughout the codebase.
- **RPC Message Handling**: Agent now processes raw message objects directly, with `timestamp` auto-populated if missing.

## [0.11.9] - 2025-12-02

### Changed

- Change Ctrl+I to Ctrl+P for model cycling shortcut to avoid collision with Tab key in some terminals

## [0.11.8] - 2025-12-01

### Fixed

- Absolute glob patterns (e.g., `/Users/foo/**/*.ts`) are now handled correctly. Previously the leading `/` was being stripped, causing the pattern to be interpreted relative to the current directory.

## [0.11.7] - 2025-12-01

### Fixed

- Fix read path traversal vulnerability. Paths are now validated to prevent reading outside the working directory or its parents. The `read` tool can read from `cwd`, its ancestors (for config files), and all descendants. Symlinks are resolved before validation.

## [0.11.6] - 2025-12-01

### Fixed

- Fix `--system-prompt <path>` allowing the path argument to be captured by the message collection, causing "file not found" errors.

## [0.11.5] - 2025-11-30

### Fixed

- Fixed fatal error "Cannot set properties of undefined (setting '0')" when editing empty files in the `edit` tool.
- Simplified `edit` tool output: Shows only "Edited file.txt" for successful edits instead of verbose search/replace details.
- Fixed fatal error in footer rendering when token counts contain NaN values due to missing usage data.

## [0.11.4] - 2025-11-30

### Fixed

- Fixed chat rendering crash when messages contain preformatted/styled text (e.g., thinking traces with gray italic styling). The markdown renderer now preserves existing ANSI escape codes when they appear before inline elements.

## [0.11.3] - 2025-11-29

### Fixed

- Fix file drop functionality for absolute paths

## [0.11.2] - 2025-11-29

### Fixed

- Fixed TUI crash when pasting content containing tab characters. Tabs are now converted to 4 spaces before insertion.
- Fixed terminal corruption after exit when shell integration sequences (OSC 133) appeared in bash output. These sequences are now stripped along with other ANSI codes.

## [0.11.1] - 2025-11-29

### Added

- Added `fd` integration for file path autocompletion. Now uses `fd` for faster fuzzy file search

### Fixed

- Fixed keyboard shortcuts Ctrl+A, Ctrl+E, Ctrl+K, Ctrl+U, Ctrl+W, and word navigation (Option+Arrow) not working in VS Code integrated terminal and some other terminal emulators

## [0.11.0] - 2025-11-29

### Added

- **File-based Slash Commands**: Create custom reusable prompts as `.txt` files in `~/.pi/slash-commands/`. Files become `/filename` commands with first-line descriptions. Supports `{{selection}}` placeholder for referencing selected/attached content.
- **`/branch` Command**: Create conversation branches from any previous user message. Opens a selector to pick a message, then creates a new session file starting from that point. Original message text is placed in the editor for modification.
- **Unified Content References**: Both `@path` in messages and `--file path` CLI arguments now use the same attachment system with consistent MIME type detection.
- **Drag & Drop Files**: Drop files onto the terminal to attach them to your message. Supports multiple files and both text and image content.

### Changed

- **Model Selector with Search**: The `/model` command now opens a searchable list. Type to filter models by name, use arrows to navigate, Enter to select.
- **Improved File Autocomplete**: File path completion after `@` now supports fuzzy matching and shows file/directory indicators.
- **Session Selector with Search**: The `--resume` and `--session` flags now open a searchable session list with fuzzy filtering.
- **Attachment Display**: Files added via `@path` are now shown as "Attached: filename" in the user message, separate from the prompt text.
- **Tab Completion**: Tab key now triggers file path autocompletion anywhere in the editor, not just after `@` symbol.

### Fixed

- Fixed autocomplete z-order issue where dropdown could appear behind chat messages
- Fixed cursor position when navigating through wrapped lines in the editor
- Fixed attachment handling for continued sessions to preserve file references

## [0.10.6] - 2025-11-28

### Changed

- Show base64-truncated indicator for large images in tool output

### Fixed

- Fixed image dimensions not being read correctly from PNG/JPEG/GIF files
- Fixed PDF images being incorrectly base64-truncated in display
- Allow reading files from ancestor directories (needed for monorepo configs)

## [0.10.5] - 2025-11-28

### Added

- Full multimodal support: attach images (PNG, JPEG, GIF, WebP) and PDFs to prompts using `@path` syntax or `--file` flag

### Fixed

- `@`-references now handle special characters in file names (spaces, quotes, unicode)
- Fixed cursor positioning issues with multi-byte unicode characters in editor

## [0.10.4] - 2025-11-28

### Fixed

- Removed padding on first user message in TUI to improve visual consistency.

## [0.10.3] - 2025-11-28

### Added

- Added RPC mode (`--rpc`) for programmatic integration. Accepts JSON commands on stdin, emits JSON events on stdout. See [RPC mode documentation](https://github.com/nicobailon/pi-mono/blob/main/packages/coding-agent/README.md#rpc-mode) for protocol details.

### Changed

- Refactored internal architecture to support multiple frontends (TUI, RPC) with shared agent logic.

## [0.10.2] - 2025-11-26

### Added

- Added thinking level persistence. Default level stored in `~/.pi/settings.json`, restored on startup. Per-session overrides saved in session files.
- Added model cycling shortcut: `Ctrl+I` cycles through available models (or scoped models with `-m` flag).
- Added automatic retry with exponential backoff for transient API errors (network issues, 500s, overload).
- Cumulative token usage now shown in footer (total tokens used across all messages in session).
- Added `--system-prompt` flag to override default system prompt with custom text or file contents.
- Footer now shows estimated total cost in USD based on model pricing.

### Changed

- Replaced `--models` flag with `-m/--model` supporting multiple values. Specify models as `provider/model@thinking` (e.g., `anthropic/claude-sonnet-4-20250514@high`). Multiple `-m` flags scope available models for the session.
- Thinking level border now persists visually after selector closes.
- Improved tool result display with collapsible output (default collapsed, expand with `Ctrl+O`).

## [0.10.1] - 2025-11-25

### Added

- Add custom model configuration via `~/.pi/models.json`

## [0.10.0] - 2025-11-25

Initial public release.

### Added

- Interactive TUI with streaming responses
- Conversation session management with `--continue`, `--resume`, and `--session` flags
- Multi-line input support (Shift+Enter or Option+Enter for new lines)
- Tool execution: `read`, `write`, `edit`, `bash`, `glob`, `grep`, `think`
- Thinking mode support for Claude with visual indicator and `/thinking` selector
- File path autocompletion with `@` prefix
- Slash command autocompletion
- `/export` command for HTML session export
- `/model` command for runtime model switching
- `/session` command for session statistics
- Model provider support: Anthropic (Claude), OpenAI, Google (Gemini)
- Git branch display in footer
- Message queueing during streaming responses
- OAuth integration for Gmail and Google Calendar access
- HTML export with syntax highlighting and collapsible sections
