---
name: dissolving-dot-mark
description: Use when building a loading screen, empty-state hero, or transition where a logo or mark breaks into dither dots, breathes or flaps, sheds particles, and dissolves. Works for web apps, Tauri/Electron desktop shells, and any canvas-based UI.
---

# Dissolving dot mark

A mark is sampled from a transparent PNG into a grid of dots. A small flap rig
moves the grid in 3D, a seeded noise front eats dots away, and the eaten dots
become particles. The loop closes exactly, so it runs forever without a seam.
On exit, dissolve strength is driven to 100%, the copy fades, and the caller
unmounts the canvas.

The reference implementation is in `assets/mark-breeze/` and in the A-Coder
desktop app at `desktop-app/src/lib/wing-breeze/`. It is ported from Hermes
Agent's wing-breeze engine (MIT, Nous Research; licence included).

## What you get

- `engine.ts` — pure renderer: alpha/luminance sampling, Bayer dither, flap
  rig, dissolve front, particles, deterministic loop.
- `dom.ts` — canvas sizing × devicePixelRatio, ResizeObserver, visibility
  pause, reduced-motion still frame, inert fallback if the picture or canvas
  is unavailable.
- `wing-breeze.tsx` — React canvas wrapper with live settings updates.
- `MarkDissolve.tsx` — drop-in wrapper with a `dissolving` prop and completion
  callback.
- `brand-ink.ts` — optional live CSS accent colour.
- `mark-preset.json`, `mark-source.png` — a working striped A preset and source.

## Build it

1. **Draw the source.** Start with a transparent PNG. The engine's `redither`
   mode uses premultiplied luminance: white/opaque is dense, transparent is
   clear, grey is partial. That means internal transparent gaps become texture.
   For a letter or logo, generate a white SVG at 1024px, rasterise it, and use
   a rotated stripe mask if you want an engraved/dithered look. Keep the
   artwork inside a square or 16:10 canvas with breathing room for particles.
2. **Copy the engine.** Take `assets/mark-breeze/` into the app and fix relative
   imports. It is framework-free apart from the two React wrappers.
3. **Write a preset.** Start from `mark-preset.json` and change:
   - `wing.widthPct` — mark width as a percentage of the canvas.
   - `wing.dotSize` — 1 for crisp dither at normal window sizes; 2 for a
     coarser, cheaper field.
   - `wing.offsetXPct/offsetYPct` — centre the artwork.
   - `flap.shoulderXPct/YPct` — the hinge. A horizontal wing uses a left
     shoulder. A vertical monogram usually uses bottom-centre.
   - `flap.amplitudeDeg`, `outerBendDeg`, `outerLagDeg`, `twistDeg` — small for
     a monogram (3–8°), larger for a wing (12–20°).
   - `dissolve.strengthPct` — the resting amount of eaten dots (10–25%).
   - `dissolve.fromAngleDeg` — where the dissolve enters.
   - `particles` and `emission` — how much dust, wind and lift.
   - `loop.durationSec` — keep it long enough for one full flap and particle
     lifecycle.
4. **Mount it.** Use `<WingBreeze src={markUrl} settings={settings} />` inside a
   sized CSS box. Do not give the canvas zero size before mount.
5. **Exit.** Set `dissolving` true. The component eases dissolve to 100 over
   1100ms. Keep the hero mounted until ~1150ms, then unmount it. For the same
   clock at the screen level, use the parent overlay's own timer rather than
   waiting on a canvas that may not have mounted.
6. **Fade the copy and surface.** Fade the headline/tagline quickly; fade the
   whole hero surface on the tail of the dissolve so the next screen is
   revealed rather than cut. `EmptyState.css` and `ConnectingOverlay.css` in
   the A-Coder app show the timing.

## The first-message transition

When an empty chat gets its first message, do not swap the hero for the
transcript in one frame. Keep the hero as an absolutely positioned overlay,
start the dissolve when `messages` or `streamingMessage` becomes non-empty,
and remove the overlay after the dissolve. Set `pointer-events: none` while it
leaves.

Do **not** replay the dissolve when history loads into an existing session.
Track whether the surface entered a loading state; if it did, the content is
history, so remove the hero immediately. Reduced motion should also jump
straight to the transcript with no dissolve.

## Tuning

- Vertical A/monogram: bottom-centre shoulder, `amplitudeDeg` 4–7,
  `viewTiltDeg` 0, `outerBendDeg` 0–5, `twistDeg` 0–4, `lighting` 0.3–0.7.
- Horizontal wing: left shoulder, `amplitudeDeg` 14–20, `viewTiltDeg` 30–40,
  `outerBendDeg` 12–18, `twistDeg` 8–12.
- Bigger mark: increase `widthPct`, not `dotSize` first.
- More drama: raise `dissolve.strengthPct`, `particles.amountPct` and
  `emission.shedPerBurstPct`; keep `loop.durationSec` whole-cycle friendly.
- Calmer: lower `amplitudeDeg`, `particles.spread` and `gust`.
- Tint: pass `ink` (e.g. live `--pi-accent`) or leave the source's own colour.

## Pitfalls

- The canvas must have a real CSS size before `mountWingBreeze`; otherwise the
  first frame is 16×16.
- Cap the rendered canvas on retina displays; 1px dots at 2000px are expensive.
- Never use `Math.random` in the engine or the loop will not seam. Use the
  seeded hash and integer cycles.
- Do not unmount on `onReady`; the engine may hand back an inert handle in
  tests or a blocked canvas.
- Clean up the RAF, ResizeObserver and visibility listener on unmount. React
  StrictMode mounts twice in development.
- Server-side render: import the client component only in a browser boundary.
- The canvas is decorative. Mark it `aria-hidden`; keep the real headline and
  status text in the DOM.
- Under reduced motion, draw one still frame and skip the dissolve entirely.

## Verify

- Render t=0, a quarter loop, half loop and t=duration. Frame 0 must equal the
  last frame.
- Check transparent pixels stay transparent when `background: null`.
- Resize the window and confirm the mark re-centres without stretching.
- Hide the tab, return, and confirm it resumes (or stays paused if it was
  paused).
- Test with the picture blocked: the page must still render, with no unhandled
  rejection.
- Test reduced motion: no dissolve, still mark, no animation loop.
- For the first-message case, verify an empty new session shows the hero, the
  first send dissolves it, and a session switched in with history does not
  dissolve.

## Reference in this repo

- Engine and wrappers: `desktop-app/src/lib/wing-breeze/`
- Boot overlay: `desktop-app/src/components/ConnectingOverlay.tsx`
- Empty-chat hero: `desktop-app/src/components/MessageList.tsx` + `EmptyState.css`
- Shared React mark: `desktop-app/src/components/AMarkBreeze.tsx`
- Source/preset: `desktop-app/src/assets/a-mark.png`,
  `desktop-app/src/lib/wing-breeze/a-mark-bursts.json`
