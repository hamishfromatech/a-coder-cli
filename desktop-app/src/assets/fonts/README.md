# Bundled typefaces

Shipped with the app (no network fetch) so the desktop UI renders the same type
system on every platform:

- `inter-latin-wght-normal.woff2` — **Inter Variable**, UI and display headings. SIL Open Font License 1.1.
  Source: `@fontsource-variable/inter`.
- `newsreader-latin-wght-normal.woff2`, `newsreader-latin-wght-italic.woff2` — **Newsreader Variable**, legacy editorial display face (no longer loaded by the UI). SIL Open Font License 1.1.
  Source: `@fontsource-variable/newsreader`.
- `jetbrains-mono-latin-wght-normal.woff2` — **JetBrains Mono Variable**, code, numerals and metadata. SIL Open Font License 1.1.
  Source: `@fontsource-variable/jetbrains-mono`.

Latin subsets only. `@font-face` declarations live at the top of `src/index.css`.
