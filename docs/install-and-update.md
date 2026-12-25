# Install, update and release validation

## CLI install

Install from a unified GitHub Release with the script (macOS, Linux, Windows via Git Bash / WSL):

```bash
curl -sSf https://raw.githubusercontent.com/hamishfromatech/a-coder-cli/feat/desktop-unified-release/install-a-coder.sh | bash
a-coder --version
```

The script downloads `pi-<platform>-<arch>.tar.gz` / `.zip`, extracts the whole engine tree to
`~/.a-coder/cli/lib/a-coder/`, links `~/.a-coder/cli/bin/a-coder` to `pi`, and writes bash/zsh completions under
`~/.a-coder/cli/etc/`. It falls back to `npm install -g @earendil-works/pi-coding-agent` when no release archive is
reachable. PowerShell users run `Install-A-Coder.ps1`; it installs the same layout with `a-coder.cmd`.

Existing config paths stay compatible with older installs: project config is `.a-coder-cli`, user config is
`~/.a-coder/cli` (`~/.a-coder/cli/agent` for agent state), and `A_CODER_CLI_*` environment variables keep their names.

## Desktop app

Download the macOS `.dmg`, Linux `.deb`/`.rpm`/`.AppImage` or Windows `-setup.exe`/`.msi` from the GitHub Release.
The app is **A-Coder Desktop** (`a-coder-desktop`). Its packaged engine archive is staged by
`scripts/stage-desktop-engine.mjs` and includes the `pi-env` execution daemon at
`bin/pi-env-<platform>-<arch>/pi-env[.exe]` when the desktop build passes `--daemon`; on first launch the app
extracts the engine into `~/.a-coder/cli/lib/a-coder/` and uses the same `a-coder` shim layout as the CLI installer.
Installed desktop builds update through the Tauri updater using `latest.json`; CLI installs update through the install
script or `a-coder update`.

## Platform server and daemon

Start the loopback platform server in the foreground with:

```bash
a-coder server --data-dir ~/.local/share/a-coder
# equivalent standalone command: a-coder-platform start
```

The server writes `<dataDir>/server.json` (URL, control socket, owner token file) and stays loopback-only; remote
access is opt-in through `a-coder reach on tailscale|cloudflare`. For remote project execution, the bundled
`pi-env` daemon can be installed as the user service with `pi-env install` (its service setup is implemented by the
`packages/env/daemon` crate) and is also shipped inside A-Coder Desktop's engine archive.

## Releasing and validating

1. Run `npm run check` and `./test.sh`.
2. Run `node scripts/verify-release.mjs pre-tag --version <version> --approval "<ref>" --run-checks` for the exact
   candidate tag; it checks lockstep versions, changelogs, branch/clean tree and release notes inputs.
3. Build local artifacts with `npm run release:local -- --out /tmp/a-coder-local-release --force`, then smoke test the
   node, Bun binary and isolated installs from outside the repository.
4. After publishing, run `node scripts/verify-release.mjs post-publish --tag v<version> --install-smoke` to verify
   release assets, `latest.json`, updater URLs and the install script.
5. Validate installer/desktop layout invariants with the coding-agent tests
   (`packages/coding-agent/test/installer-layout.test.ts`, `installer-script-ascii.test.ts`) and the desktop dependency
   manifest test (`desktop-app/src/test/deps-manifest.test.ts`).
6. Migration from legacy data is covered in [migration-runbook.md](migration-runbook.md).
