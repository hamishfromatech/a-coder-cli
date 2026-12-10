# Inline completions (FIM ghost text)

The editor shows a grey continuation of the code you are typing. Accept it with `Tab`.

## How to turn it on

Settings → **Code editor** has both of the switches under **Inline completions**:

1. **Engine** — `prediction.enabled`. This is the real gate; without it every request is
   refused with `prediction disabled`. The page also sets `prediction.model`, and the model
   picker lists only providers with a fill-in-the-middle endpoint, because a chat model
   would be accepted and then refused on every keystroke.
2. **Editor** — the "Inline completions" row in the editor settings popover (the slider
   icon in the workspace bar). This is a per-computer mute on top of the engine gate; the
   settings page flips it along with the engine switch so the two do not disagree.

Then open a file in a supported language, type, and wait about a quarter of a second.

## What the settings page configures

Under **Inline completions**, in the scope selector (global or project):

| Setting | Default | Effect |
|---|---|---|
| `prediction.enabled` | off | Master switch for the engine gate |
| `prediction.model` | chat model | `provider/modelId` used for completions; only FIM-capable models are listed |
| `prediction.debounceMs` | 250 ms | Quiet time before a request leaves |
| `prediction.maxTokens` | 300 | Completion budget; the engine clamps it to 16–4096 |
| `prediction.timeoutMs` | 3000 ms | Give up rather than hang on a local server |
| `prediction.suffixLimit` | 2000 | Characters after the caret sent to the server |

Under **Editor**, the per-computer preferences from the popover: font size, tab size,
minimap, word wrap, rendered whitespace and auto-save. Those are stored in the desktop's
UI store and apply immediately; they do not follow the global/project scope.

A `prediction.model` that is saved but not currently listed stays selectable and is
labelled unavailable: signing out or a catalog that is still loading must not silently
change which model answers your completions.

## Which languages

Completion is offered in programming languages only — TypeScript/JavaScript/TSX/JSX,
Python, Rust, Go, Java, Kotlin, C#, C/C++, Objective-C, PHP, Ruby, Swift, Dart, Elixir,
Haskell, Lua, Perl, R, Scala, Zig, Solidity, Shell and SQL.

JSON, YAML, TOML, Markdown, HTML, XML and CSS are excluded on purpose. FIM does not know
what file it is editing, so in a config file or a README it will invent content that
looks right, has no linter to catch it, and nobody asked for. Widening the list is one
array in `desktop-app/src/lib/fim/language-gating.ts`.

## What it will not do

- **Complete over a selection.** A selection is an explicit edit; ghost text over it is
  noise.
- **Complete inside a string or comment**, even when those were opened on an earlier line
  (a template literal, a `/* */` block). The engine refuses these and reports the reason.
- **Complete less than a few characters into a line.** Too little context and the answer
  is a guess.

Refusals are silent by design: autocomplete that explains why it stopped is annoying at
the speed you type.

## What a real server says

Tested against servers running on this machine (`packages/coding-agent/scripts/fim-live-smoke.ts`,
a throwaway, not part of CI):

- **Ollama**: `/api/generate` accepts `suffix`, but only for models trained for insert. A
  model that was not answers `400 … does not support insert`. Support is per-model here,
  not per-provider, so a refusal from Ollama means pick another model — the error is passed
  through verbatim rather than hidden.
- **LM Studio**: reached correctly at `/v1/completions` with a base ending in `/v1`; with no
  model loaded it says so.

Two of these were caught by smoke-testing rather than by unit tests, which cannot know what
a server actually speaks: Ollama's per-model restriction, and a base URL ending in `/v1`
being joined into `/v1/v1/completions`. Both are now pinned by tests.

## Latency and cancellation

A request goes out after the configured pause (`prediction.debounceMs`, 250 ms by default,
read at each schedule so the settings page can change it while an editor is open). Typing a
whole identifier collapses into one request, not several.

When a newer request starts, the engine is told to abort the old one rather than letting
it finish and be thrown away — otherwise every keystroke landing during a round trip costs
a server call whose answer we discard. Requests also time out (engine-side, 3 s by default)
so nothing hangs on a half-awake local model server, and shutting the app down cancels
everything still in flight.

A failed or timed-out request is invisible: autocomplete that errors out is worse than one
that says nothing.

## Where the code lives

| File | Job |
|------|-----|
| `src/lib/fim/prediction-controller.ts` | Debounce, cancellation and sanitisation. No Monaco or Tauri imports — it takes a transport function. |
| `src/lib/fim/inline-completion-provider.ts` | Turns a caret into ghost text; maps results to an insertable completion. |
| `src/lib/fim/language-gating.ts` | Which languages and which positions are worth asking about. |
| `src/lib/fim/monaco-inline-types.ts` | The slice of Monaco's inline completions contract used here. |
| `packages/coding-agent/src/core/prediction/` | Engine side: protocol builders, capability table, cursor-safety lexing, HTTP client. |

### Why the local types

`monaco-editor` 0.57 ships a type root re-exporting a curated list that does not include
`InlineCompletions` or `InlineCompletionsProvider`. None of `monaco.InlineCompletions`,
`monaco.editor.InlineCompletions` or a deep import resolves — all three were checked
against the installed package. So `monaco-inline-types.ts` mirrors the two fields we rely
on, and there is exactly one cast in `EditorGroup.tsx` at the registration call.

### Why insert-only

Completion always inserts at the caret; it never replaces text. FIM models generate what
comes after the cursor, so they have already seen the word being typed. Replacing text
would need a guarantee that the server returns the full suffix intact, and servers may cut
the suffix mid-token.

### Testing rule

`src/lib/fim/` is testable in plain Node because nothing there imports Monaco or Tauri at
runtime — Monaco types are imported type-only. Do not add a value import of `monaco-editor`
to these files; the tests stop running under jsdom and the suite goes red for the wrong
reason.
