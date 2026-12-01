---
name: mcp-roblox-studio
description: Use when inspecting or scripting a Roblox place over MCP.
---

# Roblox Studio

The Roblox Studio MCP server talks to a Studio plugin over local HTTP. It reads
the place tree, reads and edits scripts, creates and deletes instances in bulk,
captures screenshots, runs Luau, and drives a playtest. The place lives in
Studio; this is a remote control, not a project on disk.

## Before the first call

- Requirements: the Studio plugin installed from the server's releases, and
  `Allow HTTP Requests` enabled in the experience's security settings. The
  plugin panel shows `Connected` when the bridge is up.
- The catalog pins `robloxstudio-mcp@latest`. The upstream repository was
  archived in 2026 and points at `Chrrxs/robloxstudio-mcp` as the maintained
  fork; if the plugin and the server disagree about tools, say which package is
  installed before changing it.
- A read-only inspector edition exists. This entry is the 43-tool write edition;
  if only read tools appear, the wrong package is configured.
- Tools appear as `mcp__roblox-studio__<tool>`. Enumerate the MCP tool list
  first; tool names and counts change between releases.

## Tools worth knowing

| Group | Tools |
| --- | --- |
| Structure | `get_file_tree`, `get_services`, `get_project_structure`, `get_instance_children`, `get_descendants`, `search_objects`, `search_by_property`, `get_selection` |
| Properties | `get_instance_properties`, `set_property`, `set_properties`, `mass_get_property`, `mass_set_property`, `get_attributes`, `set_attribute`, `get_tags`, `add_tag` |
| Scripts | `get_script_source`, `set_script_source`, `edit_script_lines`, `insert_script_lines`, `delete_script_lines`, `grep_scripts`, `find_and_replace_in_scripts` |
| Objects | `create_object`, `mass_create_objects`, `clone_object`, `smart_duplicate`, `mass_duplicate`, `delete_object`, `undo`, `redo` |
| Run | `get_place_info`, `start_playtest`, `get_playtest_output`, `stop_playtest`, `simulate_keyboard_input`, `simulate_mouse_input`, `execute_luau`, `get_output_log`, `capture_screenshot` |
| Assets | `insert_asset`, `search_assets`, `preview_asset`, `get_asset_details`, `upload_asset`, `export_build` |

## Workflows

### 1. Understand the place before editing

1. `get_place_info` for the place id and settings.
2. `get_services` and `get_file_tree` scoped to the service you need. Do not
   dump the whole DataModel.
3. `grep_scripts` or `search_objects` for the thing the task names.
4. `capture_screenshot` when a visual claim depends on it.

### 2. Read and change a script

1. `get_script_source` for the current text.
2. Prefer `edit_script_lines` or `insert_script_lines` for a targeted change.
   `set_script_source` replaces the file and is easy to get wrong.
3. `get_output_log` after the change. Studio surfaces script errors there, and a
   failed `require` or a typo is silent until you read it.
4. `capture_screenshot` or a playtest for anything visual.

### 3. Bulk edits

1. `search_objects` or `search_by_property` to get an exact id list first.
2. `mass_set_property` or `mass_create_objects` on that list. Report the count
   the tool returns.
3. `undo` exists. One bad bulk call is recoverable only if you noticed it;
   re-read a sample of the affected instances.

### 4. Playtest

1. `start_playtest`, then `get_playtest_output` for the server and client logs.
2. `simulate_keyboard_input` and `simulate_mouse_input` to reach the state under
   test, then `capture_screenshot`.
3. `stop_playtest`. Changes made inside a playtest session are discarded when it
   stops; re-apply the ones you meant to keep in edit mode and verify them.

## Hard rules

- Never edit a `.rbxl` or `.rbxlx` file by hand, and never try to patch a place
  on disk while Studio has it open. Studio owns the place.
- Ask before `delete_object`, `mass_duplicate` on a large selection, or any
  `execute_luau` that touches many instances. These do not ask twice.
- Run `execute_luau` only when no typed tool does the job, and keep it to one
  small change per call so `undo` can take it back.
- Do not assume the plugin is connected. A failed call means Studio is closed,
  the plugin is not installed, or HTTP requests are disabled; report which.
- Playtest output is not the saved game. Say plainly what persists and what was
  only observed in a test session.

## Documentation

https://github.com/boshyxd/robloxstudio-mcp
