# Changelog

## [Unreleased]

### Added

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
