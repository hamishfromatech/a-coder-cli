# A-Coder control plugin

The control plugin is the agent's self-extension surface. Its routes are owner-authenticated under `/api/control`.

## Plugin operations

- `GET /api/control/plugins` lists the installed/loaded plugins (via the local control socket).
- `POST /api/control/plugins/check` with `{ folder }` checks a plugin folder's manifest and facets.
- `POST /api/control/plugins/install`, `/update`, `/rollback`, `/apply`, `/toggle`, `/link`, `/unlink`, `/remove` stage an approval by default. Pass `{ approved: true }` only for direct owner calls.

## Approvals

Dangerous actions (plugin install/update/rollback/apply/toggle/link/unlink/remove and workspace tool switches) return
`{ approvalRequired: true, approval: { id, type, summary, ... } }`. The desktop/owner approves with
`POST /api/control/actions/:id/approve` (or refuses with `/deny`); listing pending requests is `GET /api/control/actions`.

## Tools

- Widgets: `POST /api/control/tools/widget.create`, `/widget.write`, `/widget.state`; `GET /api/control/tools/widget.read`.
- Canvases: `POST /api/control/tools/canvas.create`, `/canvas.update`; `GET /api/control/tools/canvas.read`.
- Documents: `POST /api/control/tools/document.create`, `/document.update`, `/document.comment`; `GET /api/control/tools/document.read`.
- Tool switches: `POST /api/control/tool-switches` with `{ workspace, switches }` (approval-gated).

## Docs as a plugin

`GET /api/control/docs` serves this README from the plugin's own folder, so agents can read the control surface as a
plugin (through `GET /api/control/tools/list` for the tool catalogue).
