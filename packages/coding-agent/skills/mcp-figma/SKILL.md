---
name: mcp-figma
description: Use when building UI from a Figma frame with a token.
---

# Figma (personal access token)

This entry runs the Framelink Figma server, which reads a file through Figma's
REST API with a personal access token and returns a simplified layout and style
tree. It is read-only: nothing here edits a Figma file. It is the default Figma
entry because the official OAuth server refuses some generic clients.

## Before the first call

- Requirements: a Figma personal access token in `FIGMA_API_KEY`, either in the
  environment or in the server's `env` block. The catalog resolves
  `${FIGMA_API_KEY}` at connect time.
- If the server reports a 403, the token is missing, expired, or lacks access to
  that file. Report which, and stop.
- Tools appear as `mcp__figma__<tool>`. Enumerate the MCP tool list first; the
  server ships only the two tools below.
- Image downloads land under the server's `IMAGE_DIR`. This catalog entry does
  not set it, so the default is the server process's current directory. Set
  `IMAGE_DIR` in the server env if the user wants assets beside the project.

## Tools

| Tool | Use |
| --- | --- |
| `get_figma_data` | Simplified node tree for a file and optional node: `fileKey`, `nodeId`, `depth`. |
| `download_figma_images` | Save image and icon fills: `fileKey`, `nodes[]`, `localPath`, `pngScale`. |

`nodeId` accepts the URL form `1234-5678` or the API form `1234:5678`. Nested
instance nodes keep their semicolon-joined id; pass it whole.

## Workflows

### 1. Get the design data

1. Take `fileKey` from the URL: `figma.com/design/<fileKey>/...`.
2. Take `node-id` from the query string when the user linked a frame. Convert
   `-` to `:` only if the server asks; both forms are accepted.
3. Call `get_figma_data` for that node. Do not pass `depth` unless the user
   asked for it or the response was too large.
4. If the response is truncated, re-fetch the one node you need rather than the
   whole file.

### 2. Download the images the frame needs

1. Read the image fills from the returned tree. Each carries a `nodeId` and,
   where relevant, an `imageRef` or `gifRef`.
2. Call `download_figma_images` with the nodes, the file name for each
   (`png`, `svg` or `gif`), and a `localPath` relative to `IMAGE_DIR`.
3. Use the path the tool returns. If it is outside the project, copy the file
   into the project and say so.

### 3. Implement the design

1. Map the returned styles to the project's existing tokens and components
   before adding new ones. The tree gives colors, spacing, radii and type, not
   your design system.
2. Build structure first, then type, then color and states.
3. Compare against the screenshot the user supplied or the Figma file, and name
   the differences you chose to keep.

## Hard rules

- Never invent a `fileKey`, `nodeId`, `imageRef` or `gifRef`. They come from the
  URL or from the returned tree.
- Do not paste a screenshot into the conversation as a substitute for
  `get_figma_data`; the structured tree is the point of this server.
- The simplified tree is not the full Figma document. If the user needs
  variables, Code Connect mappings or comments, that is the official OAuth
  entry, not this one.
- Respect rate limits. Re-fetch a node only when the data is stale or missing,
  not once per file you edit.
- Never write Figma credentials into a project file, a script or a commit.

## Documentation

https://github.com/glips/figma-context-mcp
