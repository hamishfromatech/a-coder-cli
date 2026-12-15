# mark-breeze

Reference implementation for a dither-dot mark that breathes, flaps, sheds
particles and dissolves. Ported from Hermes Agent's wing-breeze (MIT, Nous
Research); see `LICENSE`.

- `engine.ts` — pure, deterministic renderer. No DOM, no dependencies.
- `dom.ts` — canvas/DPR/ResizeObserver/visibility/reduced-motion glue.
- `wing-breeze.tsx` — thin React wrapper around the engine.
- `MarkDissolve.tsx` — drop-in component with a `dissolving` prop.
- `brand-ink.ts` — reads a live CSS accent colour (optional).
- `mark-preset.json` — the A-Coder A preset.
- `mark-source.png` — the A-Coder A source: white stripes, transparent gaps.

Copy this folder into the target app (or take only the files you need), change
the relative imports if your layout differs, and replace the source and preset.
