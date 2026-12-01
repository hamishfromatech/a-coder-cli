---
name: mcp-figma-oauth
description: Use when building UI from a Figma frame with OAuth.
---

# Figma (official OAuth server)

This entry connects to Figma's own remote MCP server at
`https://mcp.figma.com/mcp` over HTTP, using browser OAuth instead of a
personal token. It returns a React and Tailwind representation of the selected
node, the variables behind it, a screenshot, and Code Connect context for
components already mapped in the file.

## Before the first call

- Requirements: a Figma account and a client the server accepts. Dynamic client
  registration is refused for some generic clients; if sign-in fails, use the
  token-based `figma` entry instead.
- The server is remote and rate-limited. Seats with view or collaboration
  permissions on paid plans get a small monthly allowance; a 429 means the
  budget is spent, not that the request was malformed.
- Tools appear as `mcp__figma-oauth__<tool>`. Read the MCP tool list before
  calling: the server adds tools over time, and `whoami` is the cheapest check
  that the session is signed in.

## Tools

| Tool | Use |
| --- | --- |
| `whoami` | Confirm the signed-in account before a long session. |
| `get_design_context` | Structured React and Tailwind representation of a node or selection. Start here. |
| `get_metadata` | High-level node map with sizes and positions. Use when the context is too large or truncated. |
| `get_screenshot` | Visual reference for the exact node. |
| `get_variable_defs` | Colors, spacing, radii and typography variables used by the selection. |
| `create_design_system_rules` | Generate project rules that teach the assistant the file's design system. |
| `get_code_connect_map`, `get_code_connect_suggestions`, `add_code_connect_map` | Reuse existing components instead of rebuilding them. |
| `get_comments` | Review notes attached to the node. |

## Workflows

### 1. Fetch in the documented order

1. `get_design_context` for the exact node the user selected or linked.
2. If the response is large or truncated, `get_metadata` for the node map, then
   re-fetch only the nodes you need with `get_design_context`.
3. `get_screenshot` for the visual reference of the same node.
4. Only then download assets and start implementing.

Passing a whole page instead of the frame is the usual cause of truncated
output and a wrong layout.

### 2. Get the tokens right

1. Run `get_variable_defs` on the same selection.
2. Map those variables to the project's existing theme. Do not create a second
   set of color or spacing constants that duplicates them.
3. Where a variable has no project equivalent, add one named after the Figma
   variable so the next pass can match it.

### 3. Reuse mapped components

1. `get_code_connect_map` before writing a new component. It lists the nodes
   that already point at code.
2. `get_code_connect_suggestions` when the node is unmapped but looks like
   something the codebase already has.
3. `add_code_connect_map` only when the user wants the mapping persisted in
   Figma; it writes to the file.

### 4. Implement and compare

1. Build structure, then type, then color and states.
2. Compare the result against `get_screenshot`. Name the differences you kept
   and why.
3. Do not claim pixel accuracy from the structured context alone.

## Hard rules

- Never invent node ids, file keys or variable names. They come from the link or
  from a tool response.
- `add_code_connect_map` and `create_design_system_rules` write to Figma or the
  project. Ask before using them unless the user asked for exactly that.
- Do not run `get_design_context` repeatedly on a large page to "get more"; use
  `get_metadata` and narrow the node.
- Never put OAuth tokens in a file, a script or a commit. The engine stores them
  under its own agent directory.
- Do not assume the server is signed in. `whoami` first after a restart or an
  auth error.

## Documentation

https://github.com/figma/mcp-server-guide
