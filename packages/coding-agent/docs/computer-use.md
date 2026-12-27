# Computer Use

The opt-in `computer` tool lets the agent see and drive the desktop: screenshots with clickable element indices, mouse/keyboard input, window and display management. It is disabled by default and gated behind a disclaimer in `/settings`.

## Enabling

| Setting | Effect |
|---------|--------|
| `computerUse` (settings) | `true` enables the tool in new sessions |
| `A_CODER_CLI_COMPUTER_USE=1` (env) | Override without touching settings |

## The cua-driver backend

The tool is a client for [cua-driver](https://github.com/trycua/cua) (the `cua-driver-rs` releases) — an external MCP server binary that performs the actual desktop control. a-coder never bundles it; you install it once per machine.

a-coder resolves the binary in this order:

1. `A_CODER_CUA_DRIVER_CMD` — explicit path override
2. `cua-driver` on `PATH` (`where` on Windows, `which` elsewhere)
3. `<agent-dir>/bin/` — `~/.a-coder/cli/agent/bin/cua-driver` (`cua-driver.exe` on Windows)

### Installing

If the driver is missing, every `computer` call fails with `code: "backend_unavailable"` plus an `install` object matched to your platform/arch: the release asset name, direct URL, the agent bin dir, and copy-pasteable install commands. Run them as-is, or install manually:

**macOS (Apple Silicon):**

```bash
mkdir -p ~/.a-coder/cli/agent/bin
tmp=$(mktemp -d) && cd "$tmp"
curl -fsSL "https://github.com/trycua/cua/releases/download/cua-driver-rs-v0.33.3/cua-driver-rs-0.33.3-darwin-arm64.tar.gz" -o driver.tar.gz
tar -xzf driver.tar.gz
find "$tmp" -name 'cua-driver*' -type f -perm -u+x -exec mv {} ~/.a-coder/cli/agent/bin/cua-driver \;
```

Linux/Windows follow the same shape (`.zip` for Windows; use the `windows-x86_64`/`windows-arm64` asset and place the binary in `%USERPROFILE%\.a-coder\cli\agent\bin`). Release tags advance — prefer the `install.commands` a failed call hands you, or browse the [releases page](https://github.com/trycua/cua/releases?q=cua-driver-rs).

TCC grants (macOS) — Accessibility and Screen Recording — are requested by the driver on first interact; `action: "doctor"` reports their status afterward.

### Driver contract

The bridge between this tool and the driver is discovery-driven: every optional argument is sent only when the live `tools/list` schema advertises it.

- `capture` asks for `tree_format: "elements"` (the driver's default is a markdown tree with no structured list), `include_screenshot: false` in `ax` mode, and `max_elements` when supported. The response's `degraded_reason` and `truncated` flag are surfaced in the capture text.
- Element actions send the snapshot's `element_token` and omit `element_index`, matching the driver's rule that action tools refuse an index from a newer snapshot. A stale token is reported as `stale_element_token`, which the tool turns into "capture again".
- Element actions also send the read's `ui_tree_revision` when the driver advertises it, so a tree that changed after the capture is refused with `stale_revision` before any input is delivered.
- `type` can target an element (`element` + `text`), which maps to `type_text`'s `element_token` and writes the UIA value. This is required for Windows XAML / WinUI3 / UWP controls, whose CoreInput dispatcher does not receive background `WM_CHAR`.
- `double_click` uses `click(count: 2)` when the driver advertises that field but has no separate `double_click` tool.
- In `vision` mode the standalone screenshot fallback does not inherit the window-state `capture_id`; its pixels are a different image and cannot be admitted against the tree capture.
- A `background_unavailable` refusal means nothing was executed; the verdict says to re-issue the same action with `delivery_mode: "foreground"` (a separate approval), never to retry blind.
- `tools/list` is followed across pages, and a driver process that dies is respawned: read-only calls replay once, mutations report an unknown outcome and are never replayed.
- Driver sessions expire after five minutes idle. If a call is rejected with `session ... has ended`, the client calls `start_session` with the same label and retries that rejected call once. The driver did not execute the rejected call, so replaying it is safe for reads and input actions alike.
- Key combos are split without sorting the non-modifier key, so `cmd+a` cannot be mistaken for a modifier. Canonical `alt`/`super` are translated to the connected platform's vocabulary (macOS `option`/`cmd`, Windows `alt`/`win`, Linux `alt`/`super`); Command on Linux/Windows maps to `super`/`ctrl`.
- On Linux, `type` accepts `coordinate` (pixel-focus then type) and `delay_ms` (0–200 ms between characters) for Electron inputs and debounced search boxes.
- Input actions address the target the current way — `target: {kind: "window", pid, window_id}` — when the driver advertises it; otherwise legacy flat `pid`/`window_id` (the two forms cannot be combined).
- `capture since_last=true` asks for a diff since the previous snapshot of the same window: only changed rows are listed, and the tool says explicitly that the new snapshot invalidates the previous tokens, so re-capture before acting on an unlisted element.
- `zoom` crops a region of the last capture at native resolution (`zoom_rect: [x1, y1, x2, y2]`, corners not size, max 500 px wide, 20% padding). A coordinate click afterwards carries `from_zoom: true`, so the driver maps it back into window space; element indices and tokens are unchanged.

## Planner loop (Freefall-inspired)

`computer` action `task` runs a multi-step observe → plan → act → verify loop instead of one-shot tool calls. It is for interactive, visual or exploratory desktop work; use saved [automation recipes](./recipes.md) only for deterministic workflows that should be replayed, scheduled or shared.

```json
{ "action": "task", "task": "In Notes create a note saying hello", "max_steps": 12, "run_mode": "act" }
```

- **Planner model** — the session's active chat model sees the newest screenshot plus accessibility text and returns one JSON step: `{ thought, done, action, expect, summary }`. Allowed actions are click/double/right/middle-click, drag, scroll, type, key, set_value, wait, focus_app and `launch_app`. `launch_app` opens an installed app in the background via cua-driver (`app` name or `bundle_id`) and targets its window without stealing focus. The planner validates required action arguments before execution and retries a malformed JSON reply once. Screenshot pixels are passed when the model accepts images; otherwise the loop uses accessibility text only.
- **Decision model** — the fast System One decision layer (`decisionModels`, the same models used by auto-mode and permission checks) answers bounded typed questions: risk score + irreversible + credential predicates before each action, loading/opening/agent-acting while settling, and `step_done` to verify an expected effect or a planner completion claim. If a vision-capable decision model is available, it also runs an **early-done** check overlapped with the next planner call and cancels that call when the task is already complete. A decision-model failure falls back to the local safety floor and never blocks the loop; a completion claim without a verdict is reported as unverified.
- **Local safety floor + confirmations** — password/credential/card entry, Send/Submit/Delete/Pay/Sign-in controls, closing/quitting shortcuts, card-number digits, and Return after typing into a commit context always require confirmation, whatever the decision model scores. A decision-model risk score ≥ 0.6 or irreversible/credential judgment also asks. In the TUI/RPC desktop session a confirmation dialog is used; when no UI is available the loop fails closed with `status: "needs_confirmation"` and the `pendingAction` instead of executing.
- **Modes** — `run_mode: "act"` (default) runs the loop; `"dry_run"` returns the next planned action without posting input; `"guide"` returns an explanation/summary and never acts.
- **Limits and recovery** — `max_steps` (1–30, default 12), repeated identical action with no screen change stops as `stuck`, planner malformed replies are retried once, and every result returns a compact history of actions, verification and screen-change flags. Typed text is reduced to a character count in history/traces.
- `capture` accepts `fresh: true` to force pixels even when the previous frame was byte-identical; the planner loop uses it for every observation.

## Reading a tool card

The TUI and desktop cards summarize the action before the payload:

```text
computer capture Safari · SOM · diff
computer cmd+shift+click Safari · #12
computer type into Safari · "hello world"
computer drag Safari · (10, 20) → (30, 40)
```

Settled results lead with the outcome:

```text
✓ Safari · 42 elements · SOM · screenshot
✓ click · done · Safari
⚠ click · verify · Safari
  Re-capture and check the result BEFORE any retry.
✗ type · current window · no_target
  No active window — call capture(app=...) first.
```

Expanding the card shows the full driver payload; the collapsed view never dumps raw JSON.

## Diagnostics

```text
computer action=doctor
```

Free, read-only: reports driver health (`overall=ok|degraded`), driver version, and per-check status (window reachability, TCC accessibility, TCC screen recording) with hints. On an older driver build it falls back to `check_permissions`.

## Security posture

- Input actions require approval (the settings screen shows the disclaimer; RPC/desktop surfaces prompt the same way).
- The driver child process runs with telemetry disabled and provider secrets (`*_API_KEY`, AWS credentials, …) stripped from its environment.
- Destructive key combos are hard-blocked before approval is even considered.