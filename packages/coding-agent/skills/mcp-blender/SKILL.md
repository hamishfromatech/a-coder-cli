---
name: mcp-blender
description: Use when modelling or rendering in Blender over MCP.
---

# Blender

The Blender MCP server is a bridge into a Blender session the user already has
open. It does not render headlessly and it cannot start Blender. Scene work is
done by writing Python and running it through one tool; the other tools exist
to read the scene, look at the result, and pull in assets or generated meshes.

## Before the first call

- Requirements: `uv`, Blender 4.x, and the MCP for Blender add-on enabled. The
  add-on starts a socket server on port 9876 when Blender opens; the user can
  confirm it under the `N` panel, `MCP for Blender` tab.
- Tools appear as `mcp__blender__<tool>`. Enumerate them with the MCP tool list
  before calling anything. Names in this skill are the ones the server ships
  today; do not invent variants of them.
- If the first call fails to connect, stop. Report that Blender is closed or the
  add-on is not started. Do not retry a guessed port.

## Tools worth knowing

| Tool | Use |
| --- | --- |
| `get_addon_status` | Blender and add-on version, enabled libraries and generators. Call first when something is missing. |
| `get_scene_info` | Compact scene summary, one line per object. Select fields, drill in with `root` or `query`. |
| `execute_blender_code` | Run Python in the live session. This is how geometry, modifiers, materials, lighting and animation are actually changed. |
| `look` | Return an image the model can see: `viewport`, `camera`, `angles` or `frames`, shaded `solid`, `material`, `rendered`, `wireframe` or `xray`. |
| `search_assets` / `import_asset` | Poly Haven, Sketchfab and Poly Pizza assets, imported with their attribution properties. |
| `generate_3d` | Text or image to a mesh through Tripo, Hunyuan3D, Rodin or Meshy. |
| `generate_image`, `generate_video` | Stills and camera animation, when the task calls for them. |

## Workflows

### 1. Read the scene before changing it

1. `get_addon_status` when the session is new or a tool reports a missing
   library.
2. `get_scene_info` for the objects that matter, not the whole scene. Ask for
   the fields you need: transform, materials, modifiers, mesh statistics.
3. `look` from `viewport` or `angles` to see what the user sees before you
   touch anything. State what you found in one or two lines.

### 2. Build or adjust geometry

1. Write a small script that creates or edits one object, selects it, and
   leaves the 3D view in a sane state. One undoable unit per script.
2. Run it with `execute_blender_code`. Keep scripts short enough to read; a
   hung script freezes the user's Blender, not a sandbox.
3. Call `get_scene_info` again to confirm the object exists with the expected
   transform and topology. A returned dict is not proof the change landed.
4. `look` at the result before describing it as done.

### 3. Materials, lighting and camera

- Read existing material names from `get_scene_info` before assigning one.
- For a lighting or look change, set the camera and render engine first, then
  `look` with `source="camera"` and `shading="rendered"` to judge it.
- When the user asks for a file, render to an explicit path inside the project
  and `look` at that file before reporting success.

### 4. Bring in an asset or a generated mesh

1. `search_assets` with a source, a query and an asset type. Read the returned
   ids and licence fields.
2. `import_asset` with the id and the objects to apply it to. Keep the
   attribution properties the import writes.
3. Verify placement and scale with `get_scene_info`, then `look`.

## Hard rules

- Never edit a `.blend` file with shell tools or a text editor. Blender owns the
  file; all changes go through `execute_blender_code`.
- Save only when asked. Blender's undo stack is the user's safety net: push an
  undo step per script instead of calling `wm.save_mainfile` unasked.
- Ask before deleting objects, purging orphans, applying modifiers that destroy
  topology, or changing render settings that affect a shared file.
- Never call `bpy.ops.wm.quit_blender`, start modal operators, or loop forever.
- Do not assume Blender is running, and do not claim a render exists until
  `look` has returned the image.
- Keep the user's selection and active object intact unless the task is about
  them.

## Documentation

https://github.com/ahujasid/mcp-for-blender
