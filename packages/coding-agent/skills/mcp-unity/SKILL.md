---
name: mcp-unity
description: Use when inspecting or changing a Unity project over MCP.
---

# Unity

MCP for Unity connects to a Unity Editor that is already open, through the
package's bridge. It exposes scene, GameObject, component, asset, script,
prefab, build and profiler operations. The editor does the work; this skill is
about choosing operations and verifying them, not about tool schemas.

## Before the first call

- Requirements: Unity Editor 2021.3 LTS through 6.x with the MCP for Unity
  package installed, Python 3.10+ and `uv` for the server process.
- The editor must be open with the bridge running. If a call fails to connect,
  report that instead of retrying.
- Tools appear as `mcp__unity__<tool>`. Enumerate them with the MCP tool list
  first. `manage_tools` controls which tool groups are visible; the core group
  is always on, and groups such as animation, asset generation, ProBuilder and
  profiling may be off.
- `set_active_instance` picks the editor when several are open. Check it before
  a write if the user has more than one project open.

## Tools worth knowing

| Tool | Use |
| --- | --- |
| `manage_editor` | Editor state, play mode, settings. |
| `manage_scene` | Create, open, save and query scenes. |
| `manage_gameobject` | Create, find, modify and delete GameObjects. |
| `manage_components` | Add, remove and set component properties. |
| `find_gameobjects` | Find by name, tag, layer, component or path. Use it instead of listing everything. |
| `manage_asset` | Import, create, move and delete project assets. |
| `manage_prefabs` | Create and edit prefabs without opening a scene. |
| `create_script`, `apply_text_edits`, `script_apply_edits` | Create and edit C# scripts. Prefer the structured edit path over whole-file rewrites. |
| `validate_script`, `refresh_unity`, `read_console` | Compile, refresh the asset database, then read what the compiler said. |
| `batch_execute` | Several operations in one round trip. Use it for repetitive scene assembly. |
| `execute_menu_item` | A real editor menu item, when no tool covers the operation. |
| `manage_build`, `manage_profiler` | Player builds and profiling sessions. |

## Workflows

### 1. Inspect a project

1. `manage_scene` to see which scene is open.
2. `find_gameobjects` for the objects the task names, scoped by name, tag or
   component, rather than walking the whole hierarchy.
3. `manage_components` on the few objects that matter. Report paths and the
   components you actually read.

### 2. Change a scene

1. If the user has unsaved scene changes, say so; do not save over their work
   unasked.
2. Create or modify through `manage_gameobject` and `manage_components`.
3. Verify by reading the object back, not by trusting the write response.
4. Leave the scene dirty and say so, or save through `manage_scene` when the
   user asked for it.

### 3. Edit scripts

1. `create_script` for a new file, or the structured edit tool for an existing
   one. Do not rewrite a file with shell tools: Unity tracks GUIDs and `.meta`
   files, and out-of-band edits race the asset database.
2. `validate_script`, then `refresh_unity`, then `read_console`.
3. Fix every compile error before moving on. A scene change that depends on a
   script that did not compile has not happened.
4. For editor automation, `execute_menu_item` is preferable to inventing a
   custom tool; `execute_custom_tool` only runs tools the project registered.

### 4. Assets, prefabs and builds

- `manage_asset` for imports and moves. Read the returned asset path.
- `manage_prefabs` for prefab edits; do not hand-edit prefab YAML.
- `manage_build` for a player build. Confirm the target platform and scene list
  before starting a long build, and report the output path it returns.

## Hard rules

- Never edit `.unity`, `.prefab`, `.asset`, `.meta` or `Library/` by hand. Those
  are editor-owned formats with GUID references.
- Do not enter play mode without asking. Play mode changes are discarded when
  it stops, and domain reloads interrupt the bridge.
- Always end a script change with `refresh_unity` plus `read_console`; a silent
  compile failure is the most common false success here.
- Do not assume the editor is open, and do not claim an object or asset exists
  until a read tool returns it.
- Ask before deleting assets, removing components, or changing build settings
  that affect the shared project.

## Documentation

https://github.com/CoplayDev/unity-mcp
