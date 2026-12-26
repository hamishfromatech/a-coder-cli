# A-Coder Platform

The local-first platform server for A-Coder Desktop: one loopback server per user, session workers, plugin
facets (`server.ts`, `worker.ts`, `web.tsx`) built and applied live, and an owner-authenticated HTTP surface.
The architecture follows [Pi Roam](https://github.com/earendil-works/pi) (MIT, Earendil Works) and is built on
[Chord](https://github.com/earendil-works/pi/tree/main/packages/chord) v1.11 (also MIT).

## Commands

```bash
a-coder-platform start [--data-dir <dir>] [--root <plugins-dir>] [--port <port>]
a-coder-platform status
a-coder-platform apply
a-coder-platform stop
a-coder-platform plugin list | on|off <name> | link <folder> | unlink <name> | remove <name> | install --git/--npm | updates [name] | update <name> | rollback <name>
a-coder-platform plugin new <folder> | plugin check <folder>
a-coder-platform reach status | reach on tailscale [--funnel] | reach on cloudflare [--quick | --token <t> --hostname <h>] | reach off <provider>
a-coder-platform session status | transcript | turn <id> <prompt...> | abort | cancel
a-coder-platform things kinds | list | get <id> | ticks <id> | create-workspace | create-thing
a-coder-platform paths
```

`start` prints the loopback URL, a single-use owner link, the data directory and the local control socket path.
The server always binds `127.0.0.1`; remote reach is opt-in through the Reach providers:

- **Tailscale** (`tailscale serve` on the tailnet by default; `funnel` only when explicitly asked).
- **Cloudflare Tunnel** (named tunnel with `TUNNEL_TOKEN` from the environment/vault, or an ephemeral quick tunnel).
- **Local** (loopback only, always active).

When a provider becomes active it contributes its host name to Chord's HTTP admission guard; when it stops, the
host is removed and existing links through it are terminated by Chord.

## Built-in plugin fixture

`plugins/hello` exercises the full path: a remote contract (`Hello`), a worker facet with a persisted document in
the session worker's SQLite store, a server facet with a public `/health` route plus owner-authenticated
`GET/POST /hello/:id`, and a web facet. `plugins/reach` owns the writable HTTP host allowlist used by the reach
manager. `plugins/things` stores workspaces, things, roles and ticks in three Chord tables and serves
`/api/things/*` (core kinds: `acoder.coding.project`, `acoder.sessions.session`, `acoder.coding.review-comment`,
`acoder.cron.job`). `plugins/session` wraps today's coding-agent `AgentSession` in the session worker over the legacy
JSONL session file (`<dataDir>/sessions/<id>.jsonl`); routes `POST /api/sessions/:id/turn`,
`GET /api/sessions/:id`, `GET /api/sessions/:id/transcript`, `POST /api/sessions/:id/abort|cancel`. History survives
server/worker restarts. Session workers default to the coding-agent's real settings/auth; pass `session: { cwd,
agentDir, faux }` in `startPlatform` to use the deterministic faux provider in tests.

## Data and configuration

- Data: `ACODER_DATA_DIR` or `~/.local/share/a-coder` (Chord server store, per-session worker stores, files,
  `owner-token`, `server.json`).
- Config: `ACODER_CONFIG_DIR` or `~/.config/a-coder`: `plugins.json` (live switches: `off`/`on`) and `policy.json`
  (`plugins.required`, `plugins.deny`; closed, fails closed on unknown fields). Apply records are written to
  `<dataDir>/server/last-apply.json`.

## Operations

- Install and update notes: [docs/install-and-update.md](../../docs/install-and-update.md)
- Legacy data migration runbook: [docs/migration-runbook.md](../../docs/migration-runbook.md)
