# wing-breeze

A dot-field engine that dithers a transparent mark, makes it breathe and flap,
sheds particles from the dissolution edge, and loops seamlessly.

Ported from [Hermes Agent](https://github.com/NousResearch/hermes-agent)'s
`apps/desktop/src/lib/wing-breeze` (MIT, Copyright 2025 Nous Research), commit
`117acd8a560` ("add wing-breeze canvas loader"). The MIT notice is in
`LICENSE` in this directory.

Local changes:

- Imports use this app's relative paths; the reduced-motion check lives in
  `reduced-motion.ts`.
- `brand-ink.ts` reads the live `--pi-accent` instead of Hermes' Portal ink.
- `a-mark-bursts.json` retunes the flap, dissolve and particles for the
  A-Coder A mark (`src/assets/a-mark.png`).
- `engine.test.ts` is the upstream determinism/loop/transparency test.
