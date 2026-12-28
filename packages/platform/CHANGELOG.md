# Changelog

## [Unreleased]

### Changed

- **Platform sessions get `platform` system-prompt guidance.** Session workers now create their `AgentSession` with `surface: "platform"`, so the prompt includes the platform-specific panel, collaborative-tool, Capabilities and recipe/planner guidance while avoiding Desktop-only assumptions.

### Added

- **Realtime Computer Use (voice).** Voice calls can drive the desktop hands-free when `voiceRealtimeComputerUse` is on — the voice-call cousin of the chat-based `computer` tool. A **Realtime Computer Use** toggle in the right-sidebar Voice panel (persisted in voice settings) adds realtime guidance to the call's system-prompt addendum, and the call loop answers pending tool approvals itself — read-only computer actions (capture, list apps/windows, wait, doctor, zoom) are auto-approved, every other computer action is asked aloud and answered with a spoken yes/no (re-asked when unclear). Other tools' approvals stay on the desktop prompt. Added `GET /api/voice/session/approvals` and `POST /api/voice/session/approvals/respond`.
- **Paint-ready canvas elements.** Canvas element normalization now accepts `text` elements (plain labels) and validates paint styling fields — `fill`, `fillOpacity`, `textColor`, `fontSize`, `radius`, `dashed`, `opacity`, `strokeWidth` — while keeping stable-id element merges so users and agents can draw strokes, wireframe shapes, labels and notes concurrently.
- **Local speech-to-text provider with pi-voice.** Added `voiceSttProvider` (`local` or `custom`) and `voiceSttLocalModel` (default `parakeet-unified-en-0.6b`) to voice settings. In local mode the voice facet transcribes browser recordings through the coding-agent `./voice` pi-voice transcribe.cpp core, exposes `/api/voice/local/stt/models|status|download` for the catalog, download progress and status, and decodes recorded webm/opus audio with ffmpeg. Custom OpenAI-compatible STT endpoints remain unchanged.
- **Local on-device text-to-speech with PTTS/Phonon.** Added `voiceTtsProvider` (`local` or `custom`) to voice settings and a small bundled Python backend (`plugins/voice/ptts_server.py`) that loads the `ptts` Phonon package in the background and serves an OpenAI-compatible loopback speech API (`/v1/audio/speech`, `/v1/audio/voices`, `/health`). The voice facet manages the process on demand, exposes `GET /api/voice/local/voices` for the voice picker, synthesizes WAV through local PTTS when `local` is selected, and keeps custom OpenAI-compatible endpoints unchanged. Existing settings files with a custom TTS URL stay on `custom`.
- **Agent platform tools and collaborative canvas element ops.** Platform session workers inject the coding-agent platform extension with the platform data directory and active prepared workspace, so desktop chat agents can call widget/canvas/document/project tools directly. Canvas updates accept `elementOps` (`upsert` by stable element id and `remove` ids) that merge against the latest server state without overwriting unrelated or concurrent edits, and prepared workspaces are carried into worker start data.
- **Extensions marketplace and Claude plugin support.** Added the owner-facing extension catalogue and `/api/extensions` routes (list, install, toggle, update, rollback, remove), built-in extension metadata for IDE/Voice/Browser/Terminal/Office and the other platform features, Claude Code `.claude-plugin/plugin.json` installs from local folders or git, Claude-style `.claude-plugin/marketplace.json` catalog sources, persistent extension state, and the `a-coder extension` CLI alias for the underlying plugin commands.
- **Claude plugin resources in sessions.** Platform session workers pass enabled Claude plugin folders to the coding agent resource loader so their skills, commands, agents, hooks and MCP servers are available to sessions.

### Fixed

- **Voice calls bind the session you are chatting in.** `GET /api/voice/session` now accepts an explicit `sessionId`, and the Voice panel passes the active platform session id when starting a call. Previously a call always picked the newest transcript file for the folder, which could be an older session on a different model than the one chosen in the model picker.

- **Platform server runs from the Bun-compiled CLI.** Session transcript search now uses the portable Chord SQLite adapter (`openNodeSqliteDatabase`, exported from `@earendil-works/a-coder-platform/v1/server`) instead of importing `node:sqlite`, which Bun does not provide. Combined with the Chord Bun compatibility fixes, `a-coder server` now starts and serves health, sessions, transcript search, turns and worker facets from the installed CLI binary.

- **Platform session model and thinking level controls.** `SessionConversation` now exposes `setModel` (HTTP `POST /api/sessions/:id/model`) and `setThinkingLevel` (HTTP `POST /api/sessions/:id/thinking-level`), and session status reports the active model's `thinkingLevel` and supported `thinkingLevels`; the desktop syncs composer model/effort to the active platform worker before turns and restores the remembered effort preset.

- **Platform session rewind endpoint for message retry.** `SessionConversation` now exposes `rewind` (HTTP `POST /api/sessions/:id/rewind`) to move the active branch back to just before the Nth non-empty user message in place, emitting a reload and returning the message text; the desktop retry and edit actions use it so they affect the active platform session rather than the legacy engine session.

- **Stale `server.json` after shutdown.** The platform server now removes `server.json` on normal exit/close only when it still names its own process (and handles `SIGHUP`), so a stopped server no longer leaves desktop clients retrying a dead loopback port.

## [0.81.0] - 2026-12-26

### Added

- **Authenticated PWA shell.** Device/invite verification now issues a Chord device session token for the paired browser, and the PWA shell stores it in session storage to list sessions, read transcripts and send turns through the platform session API without cookies.
- **Shared plugin UI toolkit and desktop-host removal.** Added `@a-coder/plugin-ui` backed by `packages/platform/plugins-shared` (primitives, toast/confirm/escape/haptics singletons, plugin-local files/monaco helpers, orb, heavy UI components supplied by the page host), moved all plugin web facets off `@a-coder/desktop-host`, and deleted the legacy desktop-host declarations/modules and heavy host bridge.
- **Browser plugin local store/native bindings.** Moved the embedded-browser store, recent-pages store, native Tauri bindings, native-hole helpers and browser permission commands into the Browser plugin; desktop shell modules re-export them and the shell/plugin copies sync through events. Browser web facets now share `@tauri-apps/api/event` and `@tauri-apps/plugin-shell`, and the plugin server exposes `/api/browser/settings` for PWA link-target hydration.
- **Voice screen share plugin-local.** Moved screen-share state/capture into the Voice plugin: native desktop capture uses the Tauri core host module when present, with a `getDisplayMedia` + canvas fallback for web/PWA hosts; shared plugin web facets can now import `@tauri-apps/api/core`.
- **IDE plugin-local store.** The IDE web facet now owns its persisted workspace/editor state and syncs it with the desktop shell IDE store through the shared window event contract, removing another large store import from the host bridge.
- **IDE/Learn UI store cleanup.** Added plugin-local UI stores for artifact selection and lesson selection, moved interface-mode/right-sidebar actions to shared window events handled by the desktop shell, and served prediction debounce settings through a platform route instead of the desktop settings store.
- **Office/Voice host-bridge cleanup.** Office huddle calls read voice tuning/endpoint availability from the Voice plugin server settings, the office speech proxy falls back to the shared `voice-settings.json` with optional per-coworker voice overrides, desktop preferences are read from persisted settings via a local hook, and Office/Voice call cues use plugin-local Web Audio synthesis instead of the host sound bank.
- **Plugin shell cleanup.** Cron and workflows open log/worktree paths through plugin server routes; cron/workflows/office open session files through the shared `a-coder:open-session` desktop shell event; Office huddles stop the standalone voice call through an event instead of importing the desktop voice-call store.
- **IDE predictions and commit messages over platform routes.** Added authenticated raw-bytes requests (`platformRequestBytes` plus Tauri `platform_request_bytes`), platform routes for inline FIM prediction/cancel and commit-message generation backed by a lightweight coding-agent `./inference` subpath, and migrated the IDE artifact media previews, editor quick edit, predictions and commit-message generation off legacy desktop RPC/Tauri asset URLs.
- **Learn panel cleanup.** Added lesson read/open routes and moved Learn panel/tool-card lesson reading, editor opening and session-thread selection onto platform routes instead of legacy desktop RPC/session store.
- **Terminal Open Terminal and Docker routes.** Added the terminal plugin server facet for Open Terminal settings/status/probe and local Docker container status/setup/action/logs/install; the Open Terminal panel uses a plugin-local `platformRequest` client instead of legacy desktop RPC and Tauri Docker commands.
- **IDE web client on platform routes.** Added the IDE plugin platform API/store bridge (`api.ts`/`actions.ts`) and moved explorer, quick open, search, git panel/diff, artifact reads, workspace info and the integrated PTY terminal off desktop native RPC onto the platform IDE routes.
- **Running tasks go through the platform API.** Added the workflows plugin server facet resolving a project path to its most recent session (`GET /api/tasks`) and session task snapshot/action routes (kill/remove/rerun sub-agent, stop workflow run); the Tasks panel now polls a plugin-local platform store instead of the desktop session store and legacy RPC.
- **Voice calls on the platform API.** Added the voice plugin server facet (`/api/voice/settings`, `/api/voice/transcribe`, `/api/voice/synthesize` and `/api/voice/session` for the call's session, spoken turns, follow-ups, prompt addendum and event feed): the STT/TTS provider endpoints and API keys stay on the server, and the Voice panel runs its own call controller over `platformRequest` instead of the desktop voice store and legacy RPC bridge. `SessionConversation` gained `voiceTurn` turns (the configured auxiliary voice model bound for one turn only) and a session-scoped `setAddendum`, and `deliver` now queues steer/follow-up messages onto a streaming wrapped `AgentSession`.
- **Office goes through the platform API.** Added the office plugin server facet (roster/coworker/huddle/errand/snapshot/search routes, huddle messages and stop, speech proxy, available models) and moved the Office panel, floor view, editors, huddle call and read state to plugin-local stores over `platformRequest`.
- **IDE server services.** Added platform routes for filesystem operations (read/write/info/list/index/search/mkdir/create/rename/delete/reveal), git source control (status/stage/unstage/discard/staged-diff/commit/file-content/diff/branch-diff) and a buffered PTY terminal service (`/api/ide/pty/spawn|write|resize|kill|output`) for headless IDE clients.
- **Review goes through the platform API.** Added the review plugin server facet (`/api/review/git/status|diff|branch-diff`, `/api/review/read-text`, `/api/review/turn` and persisted comment CRUD) backed by git and platform session files; the Review panel, diff helpers and comment store now use `platformRequest` instead of legacy git RPC, the session store and the desktop review store.
- **Scheduled jobs on the platform API.** The cron plugin now has a server facet over `acoder.cron.job` things (`/api/cron/jobs`, runs, revisions, restore and run-now), with structured run history/revisions in `<dataDir>/cron/state.json`; the Scheduled panel uses a plugin-local store over `platformRequest` instead of the legacy cron RPC and desktop cron store. The scheduler records structured runs for due jobs.
- **Learn goes through the platform API.** The learn plugin now has a server facet (`GET /api/learn/progress`, `POST /api/learn/record`, `POST /api/learn/reset`, `GET /api/learn/lessons`) backed by the coding agent `LearnProgressStore`; `@earendil-works/a-coder-platform/v1/web` exports `platformRequest` (desktop maps it to the Rust proxy) and the Learn panel store no longer uses the legacy desktop RPC bridge.
- **Plugin update checks.** `a-coder-platform plugin updates [name]`, `GET /api/control/plugins/updates` and `checkPluginUpdates()` compare locked git/npm plugins with their remote ref or configured npm registry without changing the installed copy; failures are reported per plugin.
- **PWA assets.** The installable shell manifest now carries an SVG icon at `/chord/pwa/icon.svg`, cached by the service worker and referenced by the shell.
- **Release documentation.** Added `docs/install-and-update.md` and `docs/migration-runbook.md` covering CLI/desktop/daemon installs, updater validation and legacy data cutover/rollback.
- Initial `@earendil-works/a-coder-platform` package: Chord 1.11 app-kit server on loopback with owner auth,
  one worker process per session, built-in plugin facets (hello and reach), local control socket
  (`status`, `apply`, `stop`), CLI (`start`, `plugin new|check|list`, `reach status|on|off`, `paths`).
- Reach providers: Tailscale (`serve`/`funnel`), Cloudflare Tunnel (named or quick), and local; active provider
  host names update Chord's HTTP admission guard through the reach plugin's writable contribution.

### Changed (continued)

- Plugin host: live `plugins.json` switches (`plugin on|off`), closed `policy.json` (`plugins.required`,
  `plugins.deny`), required-plugin protection, local folder links (`plugin link|unlink|remove`), git/npm installs,
  and persisted apply records (`server/last-apply.json`).
- Main CLI routing: `a-coder server`, `a-coder reach`, `a-coder things`, and `a-coder platform` map to the platform
  CLI (`packages/coding-agent/src/cli/platform-command.ts`).
- Things first slice: workspaces, things, roles, ticks, private cut-off, session-agent Editor/Participant cap,
  Chord tables, `/api/things/*` HTTP routes, and `a-coder things` debug commands.
- Chord app kit accepts `pluginSelection` (`select` hook); base child resolves its sibling first so test runners
  without `import.meta.resolve` work; tutorial example registered as a workspace.

### Added (session worker)

- `plugins/session`: one coding-agent `AgentSession` per session worker over the legacy JSONL session file
  (`<dataDir>/sessions/<id>.jsonl`), restored on worker/server restart; deterministic faux-provider mode for tests.
- `SessionConversation` remote contract and HTTP routes `/api/sessions/:id/{turn,transcript,abort,cancel}` and
  `GET /api/sessions/:id`; `a-coder session ...` CLI commands; `a-coder session` CLI mapping.
