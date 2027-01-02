# virtual-office-ui

A "digital twin" floor view for Your Office — inspired by openclaw-office
(MIT, WW-AI-Lab), freshly implemented for a-coder's engine contract.

One floor plan in two renderers: glass-walled meeting rooms, reception,
a galley kitchen, staff lockers, a print station, a central collaboration
table and lounge decor around the desk rows. Both views share walk animations,
collaboration links, live speech (newest speaker only), and status auras
(thinking / tool calling).

## Layout

- `src/types.ts` — the feed contract (`VirtualOfficeFeed`) the host provides
- `src/geometry.ts` — zones, desk slots, meeting seats (six table chairs plus eighteen standing spots), walk paths (pure)
- `src/store.ts` — zustand store: derives status/bubbles/links from the feed,
  animates walks with one rAF loop per store. Motion is written in a single
  batched state update per frame; `visualVersion` changes only on feeds, so
  renderers that read positions in their own loop (the 3D scene) skip walk
  ticks. `dispose()` stops the loop and drops bookkeeping.
- `src/avatar.tsx` — procedural SVG faces from the engine's Face model
  (shape + color, user uploads override) with status-driven features
- `src/VirtualOffice.tsx` — the 2D scene (zones, furniture, links, avatars).
  The static shell/furniture are memoized on the theme; only links, avatars,
  the clock, and the room banner reconcile on motion.
- `src/furniture2d.tsx` — SVG furniture pieces
- `src/palette.ts` — themes + status hues shared by both views (idle loops
  respect `prefers-reduced-motion`)
- `src/customize.ts` — user customisation: look presets and per-surface colour
  overrides, plus backdrops (preset gradients, solid colour, or an image),
  resolved onto `Palette` for both views and persisted in localStorage under
  `a-coder.office.style`. The `Style` button in `OfficeView` opens the popover;
  hosts pass `onPickBackdropImage` and `resolveImageSrc` for file-path backdrops.
- `src/customize.ts` — user customisation: look presets and per-surface colour
  overrides, plus backdrops (preset gradients, solid colour, or an image), all
  resolved onto `Palette` for both views and persisted in localStorage under
  `a-coder.office.style`. The `Style` button in `OfficeView` opens the popover;
  hosts pass `onPickBackdropImage` and `resolveImageSrc` for file-path backdrops.
- `src/office3d.tsx` — the 3D scene (three + @react-three/fiber, no drei):
  glass meeting rooms with acoustic lower panels, ceiling beams and linear
  pendants, reception/kitchen/lockers, capsule characters with walk bob and
  status auras, emissive monitors, canvas-texture labels, soft shadow maps and
  a stable drag/zoom orbit camera. Scene re-renders follow `visualVersion`,
  not positions; bubbles expire on wall-clock time; rendering pauses while the
  document is hidden.
- `src/OfficeView.tsx` — 2D/3D switcher (3D is lazy-loaded). It owns one floor
  store for both renderers, remembers the last view per client, and draws the
  status legend. `onCoworkerClick` makes avatars clickable in both views.
- `src/mock.ts` — mock scenario + loop for standalone development
- `src/dev-main.tsx` + `index.html` + `vite.config.ts` — standalone dev harness

## Run standalone

```sh
cd virtual-office-ui
npm install --ignore-scripts
npm run dev          # http://localhost:1425 — mock office day on a loop
```

## Views

`<OfficeView feed theme />` renders a segmented 2D/3D toggle; `3D` code-splits
so three.js only loads when chosen. `<VirtualOffice>` (2D) and `<Office3D>` are
also exported standalone.

## Embed (desktop)

```tsx
import { VirtualOffice, type VirtualOfficeFeed } from "../../virtual-office-ui/src";

<VirtualOffice feed={feed} theme={theme} />;
```

The feed maps from office RPC state:

- `coworkers` — roster snapshot entries (id/name/handle/title/face)
- `activity` — recent `office_activity` events (ascending)
- `roomLog` — the selected huddle's log
- `roomRunning` / `roomMembers` — the huddle's drive state and members
- `roomName` — banner label while a drive runs

Engine side: `office_activity` events (turn lifecycle, tool calls, completed
speech) are emitted by the office service and pushed over RPC.