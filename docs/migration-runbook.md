# Migration runbook: legacy A-Coder data to the platform

This runbook moves an existing A-Coder installation (JSONL sessions, cron jobs, office data, MCP servers, skills,
prompts and settings) into the platform data directory. It is safe to rerun: records already imported are skipped.

## Scope and layout

| Legacy source | Platform destination | Notes |
| --- | --- | --- |
| `~/.a-coder/cli/agent/sessions/**/*.jsonl` | `<dataDir>/sessions/<id>.jsonl` + Things session rows | Legacy source paths are recorded so later platform writes dual-write the legacy JSONL file. |
| `~/.a-coder/cli/agent/cron/jobs.json` | Things kind `acoder.cron.job` per job's workspace | Workspace is matched by `cwd`, or the Office workspace when empty. |
| `~/.a-coder/cli/office/{coworkers,huddles,errands}.json` | Things `acoder.office.coworker`, `acoder.office.huddle`, `acoder.office.errand` | Imported into the Office workspace. |
| `~/.a-coder/cli/agent/settings.json` | `<dataDir>/settings.json` and `acoder.config.mcp-server` things | Copied once; MCP server configs are also listed in the Config workspace. |
| `~/.a-coder/cli/agent/skills/*/SKILL.md` | Things `acoder.config.skills` | Pointers retain the original skill path. |
| `~/.a-coder/cli/agent/prompts/*.md` / `prompts.json` | Things `acoder.config.prompts` | Pointers retain the original prompt path. |

The default platform data directory is `~/.local/share/a-coder` (`ACODER_DATA_DIR` overrides it); the platform config
directory is `~/.config/a-coder` (`ACODER_CONFIG_DIR`). Legacy config paths are kept unchanged for compatibility.

## Before cutover

1. Stop desktop apps, CLI sessions and running agents that write to the legacy directories.
2. Take a platform backup snapshot if this instance already has data: `POST /api/backup/create` with the owner bearer
   token (routes are served by the running platform server; see `docs/release-verification.md` for finding
   `<dataDir>/server.json` and `<dataDir>/owner-token`).
3. Copy the legacy profile aside as a cold backup:

   ```bash
   cp -R ~/.a-coder/cli/agent /path/to/backup/agent
   cp -R ~/.a-coder/cli/office /path/to/backup/office
   ```

   The importer also writes a read-only snapshot of every legacy source it reads under
   `<dataDir>/backups/legacy/<key>/` before importing.

## Import

Start the platform server if it is not already running:

```bash
a-coder server
# or: a-coder-platform start --data-dir ~/.local/share/a-coder
```

Run the import with explicit paths (defaults: `~/.a-coder/cli/agent` and its sibling `office` directory):

```bash
a-coder import legacy \
  --agent-dir ~/.a-coder/cli/agent \
  --office-dir ~/.a-coder/cli/office
# or: a-coder-platform import legacy --agent-dir ... --office-dir ... --json
```

The report lists `backup`, `sessions` (`imported`, `skipped`, `errors`), `cron`, `office`, `mcp`, `skills`,
`prompts`, `settings`. Re-running the command imports nothing new and reports the existing records as skipped.

## Verify

1. Check the import report has no session errors and the expected counts.
2. Open A-Coder Desktop, connect to the platform server, and confirm:
   - workspaces and sessions are listed; opening an imported session shows its transcript;
   - cron jobs, office roster, MCP servers, skills and prompts appear under their workspaces;
   - `GET /api/sessions`, `GET /api/things/workspaces` and `GET /api/things/workspaces/<id>/things` return the records.
3. Run a short prompt in one imported session and confirm it completes and the legacy transcript file receives the
   mirrored entries (dual-write).
4. If a legacy settings file contains plaintext provider or MCP credentials, move them into the encrypted vault
   (`PUT /api/secrets/<name>`) and remove them from plaintext settings. Vault values are AES-256-GCM encrypted in
   `<dataDir>/secrets.json`; `vault.key` is mode `0600`.

## Cutover and retirement

After verification, keep the legacy directories read-only for a retention window. Imported sessions continue to
dual-write their legacy JSONL files, so rollback stays possible; cron, office, MCP and settings changes made after
import are only in the platform stores. Archive or remove the legacy directories once the retention window ends.

## Rollback

1. Stop the platform server (`a-coder server stop` or `a-coder-platform stop`).
2. Restore the platform data directory from the snapshot taken before import (`POST /api/backup/restore` while a
   server is running, or copy the snapshot directory back into `<dataDir>` while stopped).
3. The original legacy directories were not modified by the import, so legacy A-Coder can be started again
   immediately.
4. Remove `<dataDir>/sessions` and the imported Things only through the restored snapshot; do not delete legacy
   source files during rollback.

## Plugin and feature cutover

Fork features now load from built-in plugin facets (Review, Files, Browser, Terminal, Office, Voice, Schedule,
Learn, IDE, Workflows). Existing desktop preferences and host state stay readable through the host bridge. If a
plugin was installed from a source, its lock entry is in `<configDir>/plugin-lock.json`; check for updates with
`a-coder-platform plugin updates`, apply with `plugin update`, and use `plugin rollback` to restore the previous
copy if an update fails. Policy (`policy.json`) and `plugin-trust.json` remain closed and fail closed on unknown
fields.
