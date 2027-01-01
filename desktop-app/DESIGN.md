# Desktop Design System

Conventions for the Tauri desktop app (`desktop-app`). Read this before adding a component, panel, or style. The rule of thumb: **one source per concern, tokens over literals, flat over boxed.** If you reach for a raw color, a one-off shadow, a bespoke button, or a hardcoded `px-*` on a control — stop, there's already a primitive for it.

This file owns the visual and interaction contract. Read [`AGENTS.md`](../../AGENTS.md) for architecture, state, and testing rules.

This doc contains two kinds of content, maintained differently:

- **Principles** (flatness, intent, feedback, motion) are durable. They hold as components come and go.
- **Named contracts** (tokens, component variants, primitive names) are the design system's current API. They are maintained *with* the code: if you change a primitive, token, or variant, update its entry here **in the same change** — a stale name in this file is a bug, exactly like a stale type.

When a rule and the code disagree, fix whichever is wrong rather than forking a one-off at the call site.

## Principles

1. **Flat, not boxed.** No card-in-card, no divider borders inside a panel. Group with whitespace and a single hairline, never nested rounded boxes.
2. **No modal dialogs.** Content destinations are pages or inline panel views, never centered dialog boxes on a dimmed backdrop. Popovers, dropdowns, the command palette, the find bar, image lightboxes and the guided tour float on layered soft shadow + a `--pi-border` hairline; they never block the rest of the app.
3. **One primitive per concern.** One `Button`, one set of control variants, one `PageShell`, one `Badge`. Migrate onto them; don't fork.
4. **Tokens, not literals.** Reference CSS vars (`--pi-*`, `--font-*`), never raw hex / ad-hoc rgba in components.
5. **Style lives in the primitive.** Variants and sizes own padding, radius, color, chrome. Call sites pass a `variant`/`size`, not `className` overrides that re-specify those.
6. **Intent before automation.** Surface useful actions and previews, but do not open panes, move focus, or navigate because a tool happened to produce something.
7. **Immediate feedback.** Direct manipulation updates the view first. Network or disk persistence reconciles afterward and rolls back visibly on failure.

### Adapted from Void

The rules below are adapted from Void's desktop design doc ([voideditor/void](https://github.com/voideditor/void), MIT, Glass
Devtools, Inc.). Only the transferable rules come across — not Void's token set, component catalogue, or product decisions.

- **Quiet.** Borders and fills mark three things and nothing else: something you can act on, something floating over the page
  (a menu, a popover), and a block of content (code, a tool call). Text and alignment carry every other boundary. This sharpens
  rule 1 above: flat is not the same as borderless.
- **Nothing freezes.** A click is answered in the next frame. What a frame draws goes by what is on screen, never by how much
  exists behind it: a long list draws only what is near the view and leaves the rest as empty room of the same height; work
  that scales with the size of the data runs off the main thread; late content fills in without moving anything.
- **Nothing waits to show.** A made thing appears whole in its first frame, in the form it will be saved — its title, its
  chrome, its composer, its work already under way — while the slow part of making it is still going. Nothing arrives a frame
  late, or only after a read completes.
- **Nothing under a fade.** A scroll area fades at an edge only where there is more past it. Content reached by a link, a
  search, or the keyboard stops clear of that edge (`scroll-padding-block`), never under it. Reserve a stable scrollbar gutter
  so nothing shifts sideways when a scrollbar appears.
- **On the grid.** Sizes and spacing are multiples of 4 (2 for a nudge). Icons sit on the optical middle of the lowercase
  letters beside them, and everything lands on whole pixels.
- **Few words.** No label repeats what is already visible, and no description nobody needs. Tooltips name icon-only buttons.
- **A heading is never lighter than its rows.** A section title, group label, or table head carries the same text color as
  what it names. A heading's rank comes from face, size and weight, not from a dimmer color.
- **Keyboard focus.** Tab and Shift+Tab draw a 2px solid accent ring on the focused control, offset from it; a pointer press
  clears the ring. Once a modal, popover, or confirm strip closes, no ring shows wherever focus lands, until the next Tab.
  Neither focus nor selection may shift the layout.
- **One way to do each thing.** A pane's actions live in its own bar, at the right. A choice taken from a list looks like a
  menu's choices, wherever that list is, and "nothing to show" is worded the same in every pane. This is about placement, not
  entry points — see *One action, one home* below.

## Information Architecture

- **Chat is the home surface.** The transcript and composer stay primary; tools, previews, files, and settings complement the conversation.
- **Home is a launch surface, not a dashboard.** `HomeDashboard` renders in the main column beside the rail and sidebar: a hero composer, then only recent sessions, what waits for you, the next scheduled run, and one row of quick actions.
- **Sidebar is the map.** The 40px left rail carries Home, Sessions, Scheduled, Capabilities and More (Office, Learning, Browser, Voice), with the attention orb and Settings pinned at the bottom. The drawer lists Home / Sessions / Scheduled, the recent sessions, the projects, and pins the working-directory switcher at bottom-left with its git branch and permission-mode chip. The sidebar can be pinned (always visible) or hover-rail (collapsed until mouse nears). Opening/closing either drawer animates width/opacity over 300ms with fixed-width inner content (no text reflow); resizing disables the transition.
- **Right sidebar is tool context.** A calm tab strip keeps only the daily drivers — **Review** (which owns git change review — there is no separate Git tab), Files, Tasks and Projects. Every other panel (Web, Office, Voice, Schedule, Log, Learn, Widgets, Docs, Canvas, Share and plugin panels) lives behind the single `⋯` More menu; an active overflow panel stays pinned beside the primary tabs so its context is never lost. The menu includes **Customize pinned tabs**, which toggles any panel in or out of the pinned strip and persists the selection locally (with Reset to the Review/Files/Tasks/Projects defaults). Projects is the durable-project attach/inbox surface: parked approvals and questions waiting for a person at the top, the project list with plan progress and usage, and an attached project view with its plan checklist, compact durable transcript and Run/Resume/Stop controls; the tab carries a count of parked requests. Review is the change set as a navigable surface: scope (Turn / Working), filter, Unified / Split diff, line hover `+` comments, and threads that attach to the composer as cards. Resizable drawer; Review widens itself to 472px when opened. Canvas is a shared sketch surface rather than a form: when a board is open it fills the entire right-sidebar panel, with the board list moved into a compact header menu (switch/create/delete canvases plus a back chevron to the list) instead of occupying space above the board. A compact two-row toolbar holds the drawing tools (Select, Pen, Rectangle, Ellipse, Line, Arrow, Text, Eraser), Undo/Redo, **Ask A-Coder**, fullscreen expand, a paint swatch row, brush sizes and shape Fill, with Note/Card/Text insertion and zoom/reset on the right. The board uses world-space elements on a quiet grid, shows collaborator cursors/names and selection highlights, renders corner resize and endpoint handles only for the selected element, and puts text/radius/font controls in a narrow selection inspector. Keep tool chrome compact; the drawing surface is the primary content.
- **Settings is a page; pickers are overlays.** Settings renders as a durable destination in the main
  column (`SettingsPanel variant="page"`: rail → settings nav → page header → sections) and keeps a
  `Back to chat` action. The model picker is a dropdown anchored to its trigger (composer model pill, Home chip, ⌘P, `/model`) — one shared `ModelDropdown`, never a centered modal. Reasoning effort follows Hermes' hover-options pattern: hovering a model row opens a small `Options` flyout beside the list with a `Thinking` switch and a vertical `Effort` list (Minimal / Low / Medium / High / Max), with options the model's `thinkingLevelMap` marks null disabled. Models whose catalog reports `reasoning: false` show no chevron or flyout. The chosen effort is remembered per model (re-applied when that model is picked again, including via cycle); the active row carries a star on the left and an inline effort badge + check on the right (`XHIGH ✓`), and the composer pill shows the active effort as a mono micro-caption. Session list (`SessionsPage`), Changelog, Memory, Teams and Command Center are main-column pages (`PageShell`), never overlays.
- **Status is one control.** The 28px status bar is a single quiet line with no hairline dividers: left is the
  connection dot, the working folder, the thinking level (mono micro-caption), permission badge, agent
  mode (Layers icon) and plan/agent indicators; right is one mono `Context %` control that opens the
  session stats sheet, then background processes, streaming states, and a faint mono `Ready` marker.
  Context, token, cost and message counts never sit inline.
- **Composer delivery is visible.** A quiet `Send / Steer / Queue` pill sits in the composer footer and
  decides what Enter does while a turn is running (steer by default). Queued prompts surface as a thin
  `Queued · N` stack above the composer. Review comments ride inside the composer as removable cards;
  file attachments stay as specimen labels below it.
- **One action, one home.** A command may have keyboard, palette, and visible affordances, but they invoke the same action and state. Do not fork behavior per entry point.

Switching projects is a popover, not a dialog: `ProjectSwitcher` anchors above the bottom-left
project card (or falls back to the bottom-left corner when opened from the palette or Home), with a
filter field, recent projects, `Choose folder…` and Clear.

**Session tabs behave like browser tabs.** One row in the titlebar carries open sessions: click to switch, **+** opens a new session tab (platform sessions stay open in their own tabs instead of replacing the active one), close with the X or middle-click, **⇧⌘T** reopens the last closed tab, and **⇧⌘[ / ⇧⌘]** cycles tabs. Drag any tab by its label (not the close/menu buttons) to reorder; the drop slot follows the pointer across the strip. Active tabs show status (streaming pulse, background unread/running), the platform badge in platform mode, and inline rename; engine tabs also carry the session-actions caret.

The titlebar right side is kept to four controls: the `Jump to… ⌘K` pill, the IDE workspace toggle, one right-sidebar toggle, and one overflow (`⋯`) menu. Right-sidebar tabs live only in the panel's own tab strip; browser, review and files are not duplicated as titlebar icons. The overflow menu owns Memory, Compact context, Open browser panel, Floating chat, Copy/Clone/Fork/Export and the simple/advanced switch. The command palette remains the single keyboard entry point.

Navigation must preserve context. A background session finishing, a tool result arriving, or a project refresh may update badges and cached data; it must not replace the foreground transcript or steal focus.

## Surfaces & Elevation

Floating popovers (model-picker, project-switcher, find bar, palette, notifications, confirm strip) use:

```
background: var(--pi-surface-overlay)
border-radius: 14px
box-shadow:
  0 1px 1px rgba(0, 0, 0, 0.04),
  0 4px 12px rgba(0, 0, 0, 0.16),
  0 16px 48px rgba(0, 0, 0, 0.28)
border: 1px solid var(--pi-border)
```

The `.pi-card-overlay` utility class provides this. Don't add per-overlay `shadow-[…]` or `border-*` one-offs; if elevation needs to change, change the token or the utility class.

## Stroke & Color Tokens

| Token | Use |
| --- | --- |
| `--pi-bg` | Deepest chrome — chat background |
| `--pi-surface` | Sidebar / panels |
| `--pi-surface-raised` | Cards, editor, in-panel surfaces |
| `--pi-surface-overlay` | Popovers / floating strips |
| `--pi-border` | Hairline for all bordered surfaces |
| `--pi-border-strong` | Emphasized hairline (focus, active) |
| `--pi-text` | Primary text |
| `--pi-text-secondary` | Secondary / supporting text |
| `--pi-text-muted` | Muted / tertiary text |
| `--pi-text-faint` | Faint / quaternary text |
| `--pi-accent` | Brand/accent color (Nous blue) |
| `--pi-accent-hover` | Accent on hover |
| `--pi-accent-soft` | Accent fill at 14% opacity |
| `--pi-accent-ring` | Focus ring accent |
| `--pi-success` | Success / positive status |
| `--pi-warning` | Warning / caution status |
| `--pi-error` | Error / destructive status |

Never hardcode `border-gray-*`, `bg-white`, `text-black`, etc. The only sanctioned literal is the grain overlay in `index.css`.

## Z-Index Ladder

Use Tailwind's `z-*` utilities with these semantic levels:

| Level | Z-Index | Use |
| --- | --- | --- |
| Base | 0 | Normal content |
| Sticky | 10 | Sticky headers, toolbars |
| Sidebar | 20 | Left/right sidebars |
| Overlay | 30 | Modal backdrop, drawer |
| Modal | 40 | Modal content, popover |
| Toast | 50 | Toast notifications |
| Top | 60 | Find bar, command palette |
| Tooltip | 70 | Tooltips, dropdown menus |
| Crash | 9999 | Error boundary overlay |

Use the semantic classes where possible (`z-overlay`, `z-modal`, etc.) rather than numeric `z-[30]`.

## Typography

| Token | Use |
| --- | --- |
| `--font-display` | Page titles, workspace and agent names only — **Inter Variable** semibold (restrained corporate sans), tracked tight |
| `--font-sans` | UI text — **Inter Variable** (bundled, offline), kerning/ligatures on |
| `--font-mono` | Code, numerals, signal text — **JetBrains Mono Variable** (bundled, offline) |
| `--conversation-text-font-size` | Body text in chat (0.875rem × chat text scale) |
| `--conversation-tool-font-size` | Tool captions (0.75rem × chat text scale) |

Inter Variable and JetBrains Mono Variable are bundled as Latin-subset variable woff2 files in `src/assets/fonts/` (OFL, see the README there) with `@font-face` declarations at the top of `src/index.css`, so every platform renders the same professional type system with no network fetch. Do not add remote font URLs; do not rely on system fonts as the primary face. The UI scale (Tailwind `4xs`–`sm`) is deliberately business-readable: 10.5/11.5/12.5/13/15px.

Three roles, one utility each: `.pi-display`/`.pi-h1`/`.pi-h2` (display semibold), `.pi-eyebrow` (sans, uppercase, 600 weight, `.12em`) for section labels and table headers, `.pi-meta` (mono, tabular, 12px) for timestamps, paths, counts and statuses. Tailwind's `font-sans`/`font-mono`/`font-serif` map to the three tokens, so a heading picks up the display face without a new class.

Use `font-mono` for code blocks, inline code, and numerical stats (tabular figures). The `.pi-tabular` utility sets `font-variant-numeric: tabular-nums`; body copy uses proportional lining numerals. Never set `cv11`/`ss01` on Inter — keep default glyph shapes.

## Buttons — one component

`src/components/ui/Button.tsx` is the single source. Pick a `variant` + `size`; do **not** pass `h-*`, `px-*`, `py-*`, or icon-size overrides.

**Variants:** `default` (primary), `secondary` (soft fill — the default non-primary look), `destructive` (danger action), `outline` (transparent + ring, no fill), `ghost` (invisible until hover), `link` (inline link styling).

**Sizes:** `default`, `sm`, `lg`, `icon` (square, for icon-only buttons).

## No modal dialogs — pages and inline surfaces

There is no modal dialog primitive (`ui/Modal.tsx` was removed on purpose). Every destination is one of:

- **Main-column page** via `src/components/ui/PageShell.tsx`: eyebrow → display title → quiet description → optional header actions/close → flat scrollable body. Used by Settings, Capabilities, Memory, Changelog, Sessions, Teams, Command Center, Project Trust and First Run Setup.

**Onboarding is a simulated chat, one question at a time.** The welcome page (`OnboardingFlow`) and in-app setup (`FirstRunSetup`) share the transcript grammar: assistant rows with the A-Coder Desktop avatar, right-aligned user bubbles, and lettered choice cards (A/B/C — click or press the letter). The welcome chat picks the workspace and trust decision; the in-app chat selects provider/model, asks about on-device vs bring-your-own voice, takes a typed or voice-note profile plus links, visits those links in the real desktop browser, returns selectable suggestion cards, applies the selected extensions and installs a tailored profile Claude plugin, then hands off to the guided tour. Progress rows (browsing links, setup steps) live in the transcript; the right sidebar browser is shown during link reading and its previous state restored afterwards.
- **Inline panel view** inside the owning right-sidebar panel: Cron editor/detail/run values, Office editors/details and task-run details replace the panel's content with a header `Back` action instead of opening a dialog.
- **Docked strip / bar** in the surface it belongs to: `UpdateBanner` under the titlebar, browser agent-ask and external-handoff permission strips above the page, dirty-file save strip in the IDE editor, inline quick-edit bar, composer approval prompt (`ApprovalPrompt`) and approval cards, and the non-modal confirm strip (`ConfirmHost`, docked above the status bar with no backdrop or focus trap).
- **Popover / palette** anchored to a trigger: `ModelDropdown` (with hover `Options` flyout), `ProjectSwitcher`, command palette, find bar, overflow menus, context menus, image lightboxes and the guided tour. These float on `.pi-card-overlay` styling; they never dim or trap the whole window.

Page/inline headers keep the editorial pattern: mono `.pi-eyebrow` kicker above a `font-serif` heading (`22–32px`, tight tracking), a quiet 2xs description, a hairline bottom border, flat body padding (`px-6`/`px-7` on pages, `px-3`/`px-4` inside the sidebar), and a hairline footer with right-aligned `Button` actions. No gradient icon tiles, no centered hero blocks. Keep bodies flat — `divide-y` rows or a single raised field (`.rounded-pi-lg bg-pi-surface-raised`), not stacked bordered cards.

**Composer stack is a ledger.** `QueuePanel`, `TodoPanel`, `TaskPanel` and `RuntimePanel` share one grammar above the composer: a hairline top border, a mono uppercase header (`Queued · N`, `Tasks 2/5`, `Task graph`, `Agents`) with tabular counts and a live accent dot, and hairline-divided rows underneath. No rounded cards, no `backdrop-blur` boxes.

**Command Center** (`CommandCenter.tsx`) renders as a main-column page: eyebrow + serif `Command center` header, a left section index with an accent tick on the active item, flat hairline lists and borderless stat rows. The Browser start page is a quiet editorial launch surface (eyebrow, serif `Where to?`, underline address field, hairline recent rows).

**Running tasks** live in the right sidebar's `Tasks` tab (`TasksPanel`), not a dialog; `a-coder:open-subagents` routes there.

## Icons

Lucide icons are used throughout. Import from `lucide-react`:

```tsx
import { Search, Settings, ChevronRight } from 'lucide-react'
```

Icon size should match the containing button's `size`:
- `icon` button → `className="size-4"` (16px)
- `default` button → `className="size-5"` (20px)
- `lg` button → `className="size-6"` (24px)

## Transcript — the work log

A turn that calls tools renders one `WorkLog` (`src/components/WorkLog.tsx`) instead of a
stack of tool cards:

- while it runs the header counts up (`Working · 6s`) and the rows are open;
- when it settles it folds to one quiet line (`Worked for 6s`) the reader can reopen;
- the open/closed toggle lives in the session view store, so a row the reader opened stays
  open when the streaming row becomes the committed one;
- a pending approval always forces the log open — never hide an actionable row;
- reasoning inside a turn is part of the log; a structured question
  (`ask_user_question`) is a deliverable and renders outside it.

Tool rows inside the fold use `RichToolCall variant="row"`: no rail, no per-row card.

User messages are right-aligned glass bubbles that hug their content (`w-fit`, `max-w-[70%]`), with a uniform 12px rounded-rectangle shape; the hairline strengthens on hover as the action row reveals. Assistant prose stays borderless and full-width. The composer is one rounded surface with a 2px accent edge on its
bottom edge (`.pi-accent-edge`) — quiet at rest, lit on focus.

## Animation & Motion

- **Respect reduced motion.** All animations must include a `prefers-reduced-motion` fallback (see `index.css`).
- **Fast feedback.** Hover/focus transitions: 120-150ms. Activation (press): 75ms. Hover paint is instant (`hover-paint`); only the return eases. Use one hover token set everywhere: raised surface (`bg-pi-surface-raised`), primary text, accent for primary buttons (`bg-pi-accent-hover`) — never `brightness-*` filters or ad-hoc `bg-pi-text/[...]` fills.
- **Entrance animations.** Popovers/strips: 150-200ms ease-out. Avoid long entrances that delay interaction.
- **One activity dot.** `src/components/ui/ActivityDot.tsx` is the only status dot. It reserves a fixed-size slot whether or not it draws, so a row never shifts, and it renders nothing when the subject is quiet — there is no idle ring. `state="working"` and `state="waiting"` are the only moving states, and they share one keyframe (`.pi-activity-dot`, a calm 2s opacity breath that holds still under `prefers-reduced-motion`). Never hand-roll `animate-pulse` on a dot, never stack a second `animation` shorthand on the same element, and never pair two dots that mean the same thing.

## Dark Mode

The app defaults to dark mode. Light mode is activated by adding the `.light` class to `<html>` or `<body>`. All tokens have both dark and light variants defined in `index.css`. Never write color logic that branches on theme — the tokens handle it.

## Checklist

Before shipping a new component or panel:

- [ ] Uses only CSS tokens (`--pi-*`), never raw colors
- [ ] Uses existing primitives (Button, PageShell, Badge) — or extends them, not forks
- [ ] Has no card-in-card (flat surfaces, single hairline)
- [ ] Uses `variant`/`size` props, not `className` overrides for core styles
- [ ] Respects `prefers-reduced-motion`
- [ ] Dark and light modes both work (test by toggling `.light`)
- [ ] No z-index conflicts (use the ladder above)