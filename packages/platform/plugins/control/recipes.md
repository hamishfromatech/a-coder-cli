# Plugin recipes

- Server facet: `defineFacet((host, self) => { self.contribute(Http, { routes: { "GET /hello": async () => ({ kind: "json", value: { ok: true } }) } }); })`.
- Worker facet: serve a local contract with `host.serve(Type, factory)` and read its tables with `self.table(Table)`.
- Web facet: `defineFacet((_host, self) => { preferenceSection(self, { name: "my-panel", title: "My panel", component: Panel }); })`; the desktop loads it live after `apply`.
- Tools for agents: expose `/api/control/tools/*` routes or a `control` action; widgets/canvases/documents already have tool routes.
- Dangerous actions: stage an approval (`GET /api/control/actions`, `POST /api/control/actions/:id/approve|deny`).
- Install/update/rollback: `a-coder-platform plugin install --git <repo> --ref <ref>` / `--npm <pkg> --version <v>`, `plugin update`, `plugin rollback <name>`; check read-only availability first with `a-coder-platform plugin updates [name]` or `GET /api/control/plugins/updates`; rollback uses the backups in `<dataDir>/plugin-backups/`.
- Trust: keep external dependencies pinned; lockfile changes require `PI_ALLOW_LOCKFILE_CHANGE=1`; device policy files (`policy.json`) deny untrusted plugins and allowlisted sources.
