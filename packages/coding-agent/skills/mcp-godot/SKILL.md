---
name: mcp-godot
description: Use when running or editing a Godot project over MCP.
---

# Godot

The Godot MCP server launches the editor, runs projects in debug mode, captures
their output, and builds scenes by adding nodes through Godot's own API. It is
the feedback loop: run, read the errors, fix, run again.

## Before the first call

- Requirements: Node.js 18 or newer and a Godot install. The server finds Godot
  automatically; set `GODOT_PATH` to the executable when it does not.
- Godot projects are directories with a `project.godot`. Tool calls take a
  project path; confirm it rather than assuming the current directory is one.
- Tools appear as `mcp__godot__<tool>`. Enumerate them with the MCP tool list
  before calling. The list below is the documented set, not a promise that a
  newer server has not added one.

## Tools

| Tool | Use |
| --- | --- |
| `list_projects` | Find Godot projects under a directory. |
| `get_project_info` | Structure, scenes, scripts and settings for one project. |
| `get_godot_version` | Confirm the engine version before relying on 4.x-only behavior. |
| `launch_editor` | Open the editor for a project. |
| `run_project`, `stop_project` | Start and stop a debug run. |
| `get_debug_output` | The output and errors captured from the run. |
| `create_scene` | New scene with a chosen root node type. |
| `add_node` | Add a node with properties and a parent path. |
| `load_sprite` | Load a texture into a `Sprite2D`. |
| `save_scene` | Save, optionally as a variant. |
| `export_mesh_library` | Export a 3D scene as a `MeshLibrary` for `GridMap`. |
| `get_uid`, `update_project_uids` | Read and repair UID references on Godot 4.4+. |

## Workflows

### 1. Find and understand the project

1. `list_projects` when the user only gave a folder.
2. `get_project_info` for scene and script paths. Read the main scene and the
   autoloads before proposing changes.
3. `get_godot_version` when the task depends on 4.4+ features or UIDs.

### 2. Build a scene

1. `create_scene` with the root type the gameplay needs (`Node2D`, `Node3D`,
   `Control`).
2. `add_node` one branch at a time, parents before children, with explicit
   properties. Use the node path the tool returns as the parent for the next
   call.
3. `load_sprite` for textures, so the resource is imported by Godot rather than
   referenced as a loose file path.
4. `save_scene` to the project's scene folder, then read the scene back through
   `get_project_info` or by opening it in the editor.

### 3. Run and fix

1. `run_project` starts a debug instance.
2. `get_debug_output` after startup and again after the interaction you are
   testing. Errors are the deliverable of this step, not a formality.
3. Fix the script, then rerun. Do not stack fixes on an unread error log.
4. `stop_project` when done; a leaked debug instance holds the project lock.

### 4. UIDs and references (Godot 4.4+)

- `get_uid` for one file, `update_project_uids` to resave references after a
  move. Use them instead of hand-editing `uid://` strings.

## Hard rules

- Never edit `.tscn`, `.tres`, `.import` or `.godot/` by hand when a tool covers
  the change. These are Godot-owned formats; hand edits break node paths, UIDs
  and the import cache.
- Do not create or move files inside `.godot/` at all.
- Ask before deleting scenes, changing project settings that affect input maps
  or rendering, or running a project that will open a window on the user's
  desktop.
- Verify a scene by reading it back or running it. A `save_scene` response is not
  proof the node tree is what you intended.
- Do not assume Godot is installed or that a project is open. Report a missing
  engine or a failed launch instead of retrying with a guessed path.

## Documentation

https://github.com/Coding-Solo/godot-mcp
