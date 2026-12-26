# Development Rules

## Conversational Style

- Keep answers short and concise
- No emojis in commits, issues, PR comments, or code
- No fluff or cheerful filler text (e.g., "Thanks @user" not "Thanks so much @user!")
- Technical prose only, be direct
- When the user asks a question, answer it first before making edits or running implementation commands.
- When responding to user feedback or an analysis, explicitly say whether you agree or disagree before saying what you changed.

## Code Quality

- Read files in full before wide-ranging changes, before editing files you have not fully inspected, and when asked to investigate or audit. Do not rely on search snippets for broad changes.
- No `any` unless absolutely necessary.
- Inline single-line helpers that have only one call site.
- Check node_modules for external API types; don't guess.
- **No inline imports** (`await import()`, `import("pkg").Type`, dynamic type imports). Top-level imports only.
- Never remove or downgrade code to fix type errors from outdated deps; upgrade the dep instead.
- Use only erasable TypeScript syntax (Node strip-only mode) in code checked by the root config (`packages/*/src`, `packages/*/test`, `packages/coding-agent/examples`): no parameter properties, `enum`, `namespace`/`module`, `import =`, `export =`, or other constructs needing JS emit. Use explicit fields with constructor assignments.
- Always ask before removing functionality or code that appears intentional.
- Do not preserve backward compatibility unless the user asks for it.
- Never hardcode key checks (e.g. `matchesKey(keyData, "ctrl+x")`). Add defaults to `DEFAULT_EDITOR_KEYBINDINGS` or `DEFAULT_APP_KEYBINDINGS` so they stay configurable.
- Never modify `packages/ai/src/models.generated.ts` directly; update `packages/ai/scripts/generate-models.ts` instead, then regenerate. Including the resulting `models.generated.ts` diff is always OK, even if regeneration includes unrelated upstream model metadata changes.

## Commands

- After code changes (not docs): `npm run check` (full output, no tail). Fix all errors, warnings, and infos before committing. Does not run tests.
- Never run `npm run build` or `npm test` unless requested by the user.
- Never run the full vitest suite directly: it includes e2e tests that activate when endpoint/auth env vars are present. For all non-e2e tests, run `./test.sh` from the repo root. Otherwise run specific tests from the package root: `node ../../node_modules/vitest/dist/cli.js --run test/specific.test.ts`.
- If you create or modify a test file, run it and iterate on test or implementation until it passes.
- For `packages/coding-agent/test/suite/`, use `test/suite/harness.ts` + the faux provider. No real provider APIs, keys, or paid tokens.
- Put issue-specific regressions under `packages/coding-agent/test/suite/regressions/` named `<issue-number>-<short-slug>.test.ts`.
- For ad-hoc scripts, `write` them to a temp file (e.g. `/tmp`), run, edit if needed, remove when done. Don't embed multi-line scripts in `bash` commands.
- Never commit unless the user asks.
- `npm run build` in `packages/ai` compiles from the committed model catalog (`src/providers/data/*.json`) and never re-fetches upstream. Refresh the catalog only explicitly (`npm --prefix packages/ai run generate-models`, or a release via `scripts/release.mjs`), review the diff, and commit it — unreviewed regeneration makes check/test see live upstream state and silently dirties git.
- Fresh checkouts: after root `npm ci`, just run `npm run check` — it self-bootstraps `virtual-office-ui`'s pinned deps on first use (`scripts/bootstrap-virtual-office-ui.mjs`). That folder is intentionally NOT an npm workspace: CI installs it standalone (several workflows do), and running `npm ci` inside a workspace member destructively prunes the root tree, so don't "fix" it by adding workspaces.
- tsx-based commands (e.g. `generate-models`) can fail under the Paperclip harness `$TMPDIR` with `Error: listen EINVAL: invalid argument .../tsx-501/*.pipe`. Not a repo bug: export `TMPDIR=/private/tmp/<dir>` and re-run.

## Dependency and Install Security

- Treat npm dep and lockfile changes as reviewed code. Direct external deps stay pinned to exact versions.
- Hydrate/update locally with `npm install --ignore-scripts`; clean/CI-style with `npm ci --ignore-scripts`. Don't run lifecycle scripts unless the user asks.
- If dep metadata changes, refresh `package-lock.json` with `npm install --package-lock-only --ignore-scripts`.
- If `packages/coding-agent/npm-shrinkwrap.json` needs regen, run `node scripts/generate-coding-agent-shrinkwrap.mjs` (verify with `--check` or `npm run check`). New deps with lifecycle scripts require review and an explicit allowlist entry in that script; never add one silently.
- Pre-commit blocks lockfile commits unless `PI_ALLOW_LOCKFILE_CHANGE=1`. Don't bypass unless the user wants the lockfile change committed.

## Git

**`main` is upstream-only. Never commit, push, tag, or release on `main`.** It exists so we can fetch upstream `earendil-works/pi` and see what to port into our CLI and desktop app; a local commit there destroys the ability to fast-forward and makes the next upstream sync a merge conflict. Every change to this fork — human, agent, or script — lands on `feat/desktop-unified-release`, and every `v*` tag is cut from that branch. Branches other than these two are fine for work in progress (the Paperclip agents use them), but they merge into `feat/desktop-unified-release` and never into `main`.

If a change would touch `main`, stop and raise it instead.

**Check branch sync before broad changes or release work.** Branches other than `feat/desktop-unified-release` are working branches, not release bases. Before starting a large migration/refactor, and again before integrating or releasing, run `git fetch origin`, compare the working branch against `origin/feat/desktop-unified-release` (`git merge-base` + `git rev-list --left-right --count`), and flag any meaningful behind/diverged state to the user immediately. Do not spend a large effort on a branch based on an older release commit; merge/rebase the latest `feat/desktop-unified-release` first or get explicit confirmation. Every working branch must be synced with the latest release branch before it lands there.

Multiple pi sessions may be running in this cwd at the same time, each modifying different files. Git operations that touch unstaged, staged, or untracked files outside your own changes will stomp on other sessions' work. Follow these rules:

Committing:

- Only commit files YOU changed in THIS session.
- Stage explicit paths (`git add <path1> <path2>`); never `git add -A` / `git add .`.
- Before committing, run `git status` and verify you are only staging your files.
- `packages/ai/src/models.generated.ts` may always be included alongside your files.
- Message format: `{feat,fix,docs}[(ai,tui,agent,coding-agent)]: <commit message> (optionally multiple lines)`. Message is informative and concise.

Never run (destroys other agents' work or bypasses checks):

- `git reset --hard`, `git checkout .`, `git clean -fd`, `git stash`, `git add -A`, `git add .`, `git commit --no-verify`.

If rebase conflicts occur:

- Resolve conflicts only in files you modified.
- If a conflict is in a file you did not modify, abort and ask the user.
- Never force push.

## Issues and PRs

See `CONTRIBUTING.md` for the contributor gate (auto-close workflows, `lgtm`/`lgtmi`, quality bar).

When reviewing PRs:

- Do not run `gh pr checkout`, `git switch`, or otherwise move the worktree to the PR branch unless the user explicitly asks.
- Use `gh pr view`, `gh pr diff`, `gh api`, and local `git show`/`git diff` against fetched refs to inspect PR metadata, commits, and patches without changing branches.
- If you need PR file contents, fetch/read them into temporary files or use `git show <ref>:<path>` without switching branches.

When creating issues:

- Add `pkg:*` labels for affected packages (`pkg:agent`, `pkg:ai`, `pkg:coding-agent`, `pkg:tui`); use all that apply.

When posting issue/PR comments:

- Write the comment to a temp file and post with `gh issue/pr comment --body-file` (never multi-line markdown via `--body`).
- Keep comments concise, technical, in the user's tone.
- End every AI-posted comment with the AI-generated disclaimer line specified by the originating prompt (e.g. `This comment is AI-generated by `/wr``).

When closing issues via commit:

- Include `fixes #<number>` or `closes #<number>` in the message so merging auto-closes the issue. For multiple issues, repeat the keyword per issue (`closes #1, closes #2`); a shared keyword (`closes #1, #2`) only closes the first.

## Testing pi Interactive Mode with tmux

Run the TUI in a controlled terminal (from the repo root):

```bash
tmux new-session -d -s pi-test -x 80 -y 24
tmux send-keys -t pi-test "./pi-test.sh" Enter
sleep 3 && tmux capture-pane -t pi-test -p     # capture after startup
tmux send-keys -t pi-test "your prompt here" Enter
tmux send-keys -t pi-test Escape               # special keys (also C-o for ctrl+o, etc.)
tmux kill-session -t pi-test
```

## Changelog

Location: `packages/*/CHANGELOG.md` (one per package).

Sections under `## [Unreleased]`: `### Breaking Changes` (API changes requiring migration), `### Added`, `### Changed`, `### Fixed`, `### Removed`.

Rules:

- All new entries go under `## [Unreleased]`. Read the full section first and append to existing subsections; never duplicate them.
- Released version sections (e.g. `## [0.12.2]`) are immutable; never modify them.

Attribution:

- Internal (from issues): `Fixed foo bar ([#123](https://github.com/earendil-works/pi-mono/issues/123))`
- External contributions: `Added feature X ([#456](https://github.com/earendil-works/pi-mono/pull/456) by [@username](https://github.com/username))`

## Releasing

**Lockstep versioning**: all packages share one version; every release updates all together. `patch` = fixes + additions, `minor` = breaking changes. No major releases.

**Verification**: every release runs [docs/release-verification.md](docs/release-verification.md) before the tag is pushed and after the release publishes. The runbook is board-gated and never pushes tags, publishes releases, or runs `npm publish`.

**What triggers a release**: pushing a `v*` tag (e.g. `v0.80.30`) triggers `.github/workflows/build-binaries.yml`, which builds CLI binaries + desktop installers (via `desktop-build.yml` workflow_call), stages a draft GitHub Release, runs `build`/`check`/`test`, publishes npm packages via OIDC trusted publishing **only when the `ENABLE_NPM_PUBLISH` repo variable is `true`** (default: off; no local `npm publish`/OTP needed), then publishes the GitHub Release. A bare branch push to `feat/desktop-unified-release` only builds test binaries as artifacts — it does not release.

**Bundled runtime tools are part of the release**: the desktop installer must carry the pinned tools from `desktop-app/src-tauri/deps-manifest.json` (MinGit for Windows — git plus the POSIX shell — `gh`, Python 3.12 from python-build-standalone, and `uv` everywhere; macOS and Linux use the OS/distro git). `npm run bundle:deps` stages them under `resources/bundle/deps/<platform>-<arch>/` before a desktop build. A release whose installer has no vendored bundle is incomplete. Bump the vendored versions and their SHA-256 digests deliberately in that manifest (and refresh the matching licence under `desktop-app/src-tauri/resources/deps-licenses/`); never point at `latest` or float the versions. The same script vendors the business MCP servers at the commit pinned in `BUSINESS_MCP_SHA`; bump that SHA deliberately and regenerate the catalogue with the drift test.

There are two release flows: a quick manual flow for fast iteration, and the full release script for proper changelog-managed releases.

### Quick release (on `feat/desktop-unified-release`)

There is one sanctioned quick-release path:

```bash
npm run release:quick -- --approval "<board approval reference>"
```

It must run from a clean `feat/desktop-unified-release` checkout whose HEAD equals `origin/feat/desktop-unified-release`, and it refuses to start without `--approval`. Add `--dry-run` to print the exact commands without changing anything.

The script runs, in order and fail-fast:

1. `npm run version:patch` (runs `scripts/bump-versions.mjs`, which bumps every manifest including `desktop-app/package.json`, `tauri.conf.json`, and `Cargo.toml`, then syncs sibling pins and refreshes the lockfiles; it is not `npm version` because npm re-resolves the lockfile mid-bump and ETARGETs on sibling pins that are not published yet)
2. `npm run shrinkwrap:coding-agent`
3. `npm run install-lock:coding-agent`
4. `git add -u`
5. `git commit -m "chore: version bump to <version>"`
6. `node scripts/verify-release.mjs pre-tag --version <version> --approval "<approval>"`
7. `git push origin HEAD`
8. `git tag -a v<version> -m "A-Coder <version>"`
9. `git push origin refs/tags/v<version>`

The pre-tag verify runs after the bump is committed (so the clean-tree gate sees a clean checkout) and before anything is pushed.

It refuses to continue when `v<version>` already exists locally or on origin, and it never deletes, moves, or re-pushes a tag. The tag push triggers the full CI release pipeline.

Run the gates yourself when needed:

```bash
node scripts/verify-release.mjs pre-tag --version <version> --approval "<approval>"
node scripts/verify-release.mjs post-publish --tag v<version>
```

### Tag naming

| Tag | Use | What it does |
| --- | --- | --- |
| `v<version>` | Every version bump, quick or full | Builds CLI binaries and desktop installers, stages and publishes the unified GitHub Release, and is what `releases/latest` must resolve to. |
| `desktop-v<version>` | Desktop-only change sets where the CLI version did not move | Builds desktop installers only. It does not release the CLI, does not create CLI assets, and takes "Latest" away from the CLI release. |

- `v<version>` is the ONLY tag an agent pushes for a version. A version bump always ships as `v<version>`.
- `desktop-v<version>` is never a substitute for `v<version>`.
- Never delete, move, or re-point a tag. When CI fails, fix forward with a new version, or re-run the same tag with `workflow_dispatch` in the GitHub Actions UI.
- Both tag paths are gated in CI: `build-binaries.yml` runs `verify-release.mjs pre-tag` in a `preflight` job and will not build or publish when it fails, and `desktop-build.yml` runs `tag-check` to require the tag version to match `package.json`, `desktop-app/package.json`, `tauri.conf.json`, and `Cargo.toml` before any build runner starts.

Why this is strict: a `desktop-v*` release holding GitHub's "Latest" breaks the CLI update check (it used to parse `desktop-v0.80.217` as a version), and an incomplete version bump (tauri/Cargo left behind) publishes a mislabeled desktop build after a full CI run.

### Full release (via release script, on `feat/desktop-unified-release`)

Use this for proper releases with changelog management. Requires a clean working tree on `feat/desktop-unified-release`. It never runs on `main`: `main` is upstream-only (see § Git), and the release script pushes the branch it is run on, which must be `feat/desktop-unified-release`.

1. **Update CHANGELOGs**: ask the user whether they ran the `/cl` prompt on the latest commit. If not, they must run `/cl` first to audit and update each package's `[Unreleased]` section before releasing.

2. **Local smoke test**: build an unpublished release and smoke test from outside the repo (so it can't resolve workspace files):
   ```bash
   npm run release:local -- --out /tmp/pi-local-release --force
   cd /tmp

   # Node package install smoke tests
   /tmp/pi-local-release/node/pi --help
   /tmp/pi-local-release/node/pi --version
   /tmp/pi-local-release/node/pi --list-models
   /tmp/pi-local-release/node/pi -p "Say exactly: ok"
   /tmp/pi-local-release/node/pi

   # Bun binary smoke tests
   /tmp/pi-local-release/bun/pi --help
   /tmp/pi-local-release/bun/pi --version
   /tmp/pi-local-release/bun/pi --list-models
   /tmp/pi-local-release/bun/pi -p "Say exactly: ok"
   /tmp/pi-local-release/bun/pi
   ```
   Verify both Node and Bun startup, model/account listing, interactive startup, and at least one real prompt with the intended default provider. The bare commands `/tmp/pi-local-release/node/pi` and `/tmp/pi-local-release/bun/pi` start interactive mode; run each in tmux, submit a prompt, and wait for the model reply before considering the interactive smoke test passed. Failures are release blockers unless the user explicitly accepts the risk.

3. **Run the release script**:
   ```bash
   PI_ALLOW_LOCKFILE_CHANGE=1 npm_config_min_release_age=0 npm run release:patch -- --approval "<board approval reference>"    # fixes + additions
   PI_ALLOW_LOCKFILE_CHANGE=1 npm_config_min_release_age=0 npm run release:minor -- --approval "<board approval reference>"    # breaking changes
   ```
   Use `npm_config_min_release_age=0` only for the release command. The repo's normal npm age gate can otherwise block the release lockfile refresh when the current workspace package version was published recently. Review any lockfile or shrinkwrap diffs the release creates before push.

   The release script bumps all package versions, updates changelogs (`[Unreleased]` → `[version] - date`, including `desktop-app/src/CHANGELOG.md`), regenerates release artifacts, runs `npm run check`, commits `Release vX.Y.Z`, runs `scripts/verify-release.mjs pre-tag` with the board approval reference, tags `vX.Y.Z`, adds fresh `## [Unreleased]` changelog sections, commits `Add [Unreleased] section for next cycle`, then pushes `feat/desktop-unified-release` and the tag. It refuses to run on `main` or without `--approval`. Do not rerun the release script after a tag was pushed.

### Desktop-only release

Pushing a `desktop-v*` tag (e.g. `desktop-v0.80.30`) triggers `desktop-build.yml`'s release job, which builds and publishes desktop installers as a standalone GitHub Release. Use this only when the desktop app changed and the CLI version did not move; it is never a substitute for a version bump, and the tag version must match every app manifest (`tag-check` fails before the build matrix starts otherwise). The unified `v*` tag flow already includes desktop installers in the same release, so this is only for desktop-only updates.

### After the release

- **CI publishes npm packages** (opt-in): the `publish-npm` job in `build-binaries.yml` uses npm trusted publishing through GitHub Actions OIDC with environment `npm-publish`. The publish step (and the npm upgrade that supports it) only run when the `ENABLE_NPM_PUBLISH` repo variable is `true` (default: off); `build`/`check`/`test` still run on every release to gate it. No local `npm publish`, `npm whoami`, OTP, or WebAuthn flow is required. The GitHub Release + `latest.json` (used by both auto-updaters) are published by the separate `publish-github-release` job, which does not depend on `publish-npm`, so auto-update works regardless of whether npm publishing is enabled.
- **If CI publish fails** (when enabled): inspect the failed `publish-npm` job. The publish helper is idempotent and skips package versions already present on npm, so rerun the tag workflow after fixing CI or transient npm issues. Do not rerun `npm run release:patch`/`npm run release:minor` or re-push the tag for the same version.
- **Confirm the update endpoint**: `node scripts/verify-release.mjs post-publish --tag v<version>` checks the release assets, the updater manifest, and that `releases/latest` resolves to the CLI release. If `latest` is a `desktop-v*` release, the updater-endpoint check reports SKIP with that tag; the CLI release must still be the one users see.
- **Install locally** to verify the release:
   ```bash
   curl -sSf https://raw.githubusercontent.com/hamishfromatech/pi-mono/feat/desktop-unified-release/install-a-coder.sh | bash
   a-coder --version
   ```

## User Override

If the user's instructions conflict with any rule in this document, ask for explicit confirmation before overriding. Only then execute their instructions.
