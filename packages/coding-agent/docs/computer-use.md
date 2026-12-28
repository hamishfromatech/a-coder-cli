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
- **Admission guard** — every posted action is bound to the exact capture it was planned from. Before any input the guard re-validates the target window, the element index (refusing an index the current capture never listed), and coordinate capture bindings; an approved action is re-checked against the live target after the confirmation dialog, so a window switch or control change while the user decides fails closed. The driver's own `element_token` / `ui_tree_revision` / `capture_id` checks remain the last line of defense.
- **Freshness before input** — after the planner returns an action the loop re-captures the target and compares an accessibility-state signature (elements, native state, window identity, tree revision) with the capture the plan was made from. If the screen changed while the model was thinking, the plan is stale: nothing is posted, the loop records `stale_plan` and re-plans from the fresh capture. A screen that keeps changing fails closed as `stuck` after three consecutive stale re-plans. (Freefall's `needs_replan` / Opensky's revalidate-before-input.)
- **Settle and outcome verification** — after an action the loop polls the screen until the digest stabilises or a bounded deadline expires (asking the wait questions meanwhile) instead of waiting a fixed interval. Each action is then classified `done` / `changed_elsewhere` / `unchanged` / `unconfirmed` / `failed`; when the driver reports native control state (`checked` / `selected` / `expanded`), a toggle/tab/menu click is verified against the state it should have produced, degrading to the decision model otherwise.
- **Takeover and abort safety** — an execution epoch is checked after every await (capture, planner, decision, confirmation, dispatch) and bumped on Stop, so a late screenshot or model reply from a cancelled run is discarded. When the driver exposes pointer/front-window signals, the loop samples them around planner work and returns `status: "takeover"` (posting nothing) if the user moved the pointer or switched windows mid-plan; with no such signals it degrades to the abort signal plus the admission checks. Confirmation dialogs receive the run's abort signal.
- **Limits and recovery** — `max_steps` (1–30, default 12); repeating the same click/scroll/type without a *confirmed* effect (no screen change, or the expected effect explicitly unconfirmed) stops as `stuck` rather than looping; planner malformed replies are retried up to four attempts; and every result returns a compact history of actions, outcome class, verification and screen-change flags. Typed text is reduced to a character count in history/traces.
- `capture` accepts `fresh: true` to force pixels even when the previous frame was byte-identical; the planner loop uses it for every observation.

### Deterministic fast path

Explicit single-action tasks skip the planner entirely. A local **control index** (built from the current capture's accessibility elements) and a **task router** recognise:

- `scroll up|down|left|right` (optionally `a bit` / an amount, clamped to the wheel-tick range);
- a simple key or combo (`press enter`, `press cmd+s`, `hit the escape key`);
- `click|select|tap <label>` when the label matches **exactly one** control (ambiguity, a missing control, or any conversational/complex phrasing falls back to the planner).

The local action still passes the same admission guard, risk floor, takeover check, settle and verification as a planner action, then the task returns. This keeps common one-liners cheap (no screenshot round-trip, no model call) without weakening the safety gates.

### `run_steps` state checkpoints

`run_steps` batches (what a saved recipe uses for desktop steps) accept `expect` and `wait_for` checkpoints in addition to input actions:

```json
{ "action": "run_steps", "steps": [
  { "action": "click", "element": 3 },
  { "action": "wait_for", "state": "checked", "label": "Enable", "timeout_ms": 4000 },
  { "action": "expect", "state": "selected", "element": 1 }
] }
```

`state` is one of `selected` / `unselected` / `checked` / `unchecked` / `expanded` / `collapsed`; the control is named by `element` or `label`. A checkpoint captures fresh accessibility state and **fails closed** — stopping the batch — when the control is missing, the driver does not report that state, or the state does not match. `expect` checks once; `wait_for` polls until `timeout_ms`. This is how a recipe asserts a checkpoint before continuing rather than trusting that a click landed.

`run_steps` (and `desktop.batch`) validates the **whole batch** before the first step runs — an unsupported action, an invalid state condition, a `capture_after` on a step or a blocked input pattern in any step rejects the batch with nothing executed (`completed: 0`, `failedStep`). While running it checks the abort signal before each step and just before input is sent, and re-checks that the sticky target window is still the one the batch started on (a `focus_app` step legitimately switches it).

### Recipe learning (opt-in)

`computer` action `task` accepts `learn_recipe: true`. After a *successful* run the loop captures the actions it took into a sanitized recipe **draft**, shown for review and written to the project recipe store (`.a-coder-cli/recipes/`) only on explicit approval — it is never auto-authored, and a declined or UI-less run leaves the draft in the result for manual saving.

The draft is a starting point, not a finished recipe:

- Each control is recorded by **label and role** (re-found at runtime in a fresh capture through a `byLabel` helper) rather than the capture-specific element index, so it stays replayable.
- Typed values, credentials, pixel coordinates and runtime secrets become named `args.*` **placeholders**; screenshots are never embedded. Labels and app names are recorded as escaped string literals, so adversarial text cannot break out of the generated source.
- Because learned recipes sit against the hand-authored-recipe philosophy, this is strictly opt-in. Review and edit the draft — fill the placeholders, simplify the re-captures, add `expect`/`wait_for` checkpoints — before saving it with the `recipe` tool.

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