# Bundled engine and runtime tools

`scripts/stage-desktop-engine.mjs` writes `engine.tar.gz` and `engine.version`
here during `npm run tauri:build` / CI. `scripts/vendor-desktop-deps.mjs`
writes `deps/<platform>-<arch>/deps.tar.gz`, `deps.version`, the bundled
licence texts/notices, and the pinned `business-mcp-servers/` tree here.

Both archives are intentionally ignored: they are large and platform-specific.

When an archive is absent (for example a source build without a matching
release), the desktop still builds and falls back to system tools / a
first-launch engine download. The vendored tools are pinned in
`desktop-app/src-tauri/deps-manifest.json` (git for Windows, gh, Python 3.12,
uv); bump versions and SHA-256 digests there deliberately.
