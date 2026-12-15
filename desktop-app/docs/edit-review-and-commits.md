# Reviewing edits and committing from the desktop

A-Coder Desktop reviews a change **before** it is written, and can write the commit message for you.

## Diff review before writing

When the permission mode is `ask` or `auto` and the agent wants to run `edit` or `write`, the approval card shows the diff it would apply — the file path, `+added / −removed` counts, and the changed lines. Nothing has touched disk at that point.

- **Allow** applies the change.
- **Deny** leaves the file untouched.

The diff is computed from the tool arguments against the file on disk, so what you see is what would be written. If the preview cannot be computed (the file moved, the search text no longer matches), the card still appears — it just shows the reason string instead of a diff.

> The desktop's default permission mode is `allow`, which never prompts. Switch to `ask` in the status bar if you want to review every edit, or use `auto` to have the policy rules and the classifier decide.

## Quick edit

With a file open in the IDE view:

| Key | Action |
|-----|--------|
| `⌘K` / `Ctrl+K` | Quick edit: type an instruction for the selection (or the whole file) |
| `⌘L` / `Ctrl+L` | Send the selection to the composer as context |
| `⌘I` / `Ctrl+I` | Explain the file |

Quick edit sends straight to the agent. The change comes back as the approval card above, so nothing is written unreviewed.

> `⌘K` is also Monaco's chord prefix, so chord sequences that begin with `⌘K` no longer fire inside the editor.

## Commit messages

Stage some files, then in the IDE view's Source control panel:

1. Press the sparkle button in the commit box. A-Coder sends the staged diff to the current model as a one-shot completion.
2. Edit the message if you want.
3. Press **Commit** (or `⌘⏎`).

The message is one imperative line, at most 72 characters, with no `feat:`-style prefix and no emoji. If the diff genuinely needs a body, it arrives after a blank line.

The generation is a plain completion: no tools, no session, no prompt-cache write, capped at 256 output tokens. A diff larger than 24 KB is truncated with a marker, and the stat line is always included so the model knows the full scope.

## Learn Mode

Diff review, quick edit and commit messages all work in `learn` mode too — but the mode has no terminal and no scheduling, so a lesson can never run an arbitrary command. See [Agent modes and Learn Mode](modes.md).
