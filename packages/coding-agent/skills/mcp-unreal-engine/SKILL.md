---
name: mcp-unreal-engine
description: Use when building levels or Blueprints in Unreal over MCP.
---

# Unreal Engine

EngineWire runs inside the Unreal Editor as a C++ plugin and serves MCP on
`127.0.0.1:3000`. Every capability is reachable through one MCP tool named
`unreal`, with four operations: `search`, `describe`, `execute`, `configure`.
There is no long list of tools to memorise, and guessing a capability name is
the main way to waste a turn.

## Before the first call

- Requirements: Unreal Engine 5.0 through 5.8, the EngineWire plugin enabled,
  and `Enable Native MCP Server` turned on under Project Settings, Plugins,
  EngineWire, Native MCP. The status bar shows `MCP :3000 (N)` when it is up.
- The catalog entry is the HTTP route. The client needs the project's
  capability token unless the project disabled it; a 401 means the token, not a
  wrong URL.
- Tools appear as `mcp__unreal-engine__unreal`. Enumerate the MCP tool list to
  confirm the server is connected before calling anything.
- Unreal compiles shaders and can take a long time. The catalog sets a
  two-minute timeout; a timeout is not a failed operation, so read state back
  before retrying.

## The gateway, in order

1. `{ "operation": "search", "query": "spawn actor" }` with two to four plain
   words. Every row returns a ready-to-send `nextCall`.
2. `{ "operation": "describe", "tool": "control_actor", "action": "spawn" }` for
   the exact parameter contract. Do this before the first call to a capability
   you have not used in this session.
3. `{ "operation": "execute", "tool": "control_actor", "action": "spawn",
   "params": { ... } }` with only declared parameters. An undeclared name is
   refused with the allowed list.
4. `configure` only changes which internal tool groups are enabled. It never
   touches the editor.

A capability can also be addressed as `"capability": "control_actor.spawn"`.
The receipt in the response lists what changed, with handles you can use next.

## Workflows

### 1. Find the editor's current state

- Search for the thing you need, for example `get level actors`,
  `current level`, or `read log`. Describe it, execute it.
- Read the returned data before planning. Do not assume an empty level, a
  particular map, or that Play-In-Editor is stopped.
- Use `inspect` capabilities to read any UObject's properties when a summary is
  not enough.

### 2. Build or change a level

1. Open or create the level first (`manage_level`), then read its name back.
2. Spawn actors in one call when the layout is repetitive; the batch form exists
   so a hundred placements are one receipt.
3. Set transforms, materials and attachments through the same tool family.
4. Save the level explicitly. Unreal does not autosave a level you edited
   through the plugin.
5. Verify with a read capability and, for a visual claim, a screenshot from
   `control_editor`.

### 3. Blueprints and UI

- `manage_blueprint` creates Blueprints, variables, components and event
  graphs. Build graphs in one batch where possible.
- For UMG, lay out widgets and take the preview image the tool returns. Look at
  it before saying the layout is correct.
- After a graph change, compile through the tool and read the compiler result.
  A graph that was written is not a graph that compiles.

### 4. Play and verify

1. Start Play-In-Editor through `control_editor`.
2. Drive synthetic input, then take a screenshot the model can see.
3. Read the log for errors and warnings.
4. Stop PIE and say what the screenshot actually showed.

## Hard rules

- Never edit `.uasset`, `.umap`, `.uexp` or Blueprint bytecode by hand. Use the
  gateway, or write a Python/editor script and run it through the plugin.
- Search and describe before executing. Do not invent capability ids, parameter
  names, or class paths.
- Deletes and risky writes need the `consentGrant` from `describe`, passed back
  as a top-level `consent` field. Ask the user before you fetch that grant for a
  destructive operation.
- Save the level when the user asked for a saved result, and say when you did
  not save.
- Do not assume the editor is running or that the plugin is enabled. A
  connection failure is a report, not a reason to try another port.

## Documentation

https://github.com/ChiR24/Unreal_mcp
