# Decision Models (System One)

Decision models answer typed questions — they do not chat, reason in prose, or generate text. One non-autoregressive scoring pass turns a `state` (text or JSON) plus 1–64 named questions into answers with probabilities: `choice` (pick among described options), `noul` (bare true/false), and `score` (an index on an ordered legend). They are very fast (~150–270 ms typically) and nearly free to run, which makes them the right tool for offloading judgments the agent or the product needs constantly.

a-coder uses them in four places:

1. The `decide` tool — the agent can route a judgment through a decision model instead of burning a full LLM call.
2. The auto-mode permission classifier — when a decision model is available, ambiguous tool calls are gated on `verdict` (allow/block), `risk` (ordinal), and `reversible` (noul). The static-policy heuristics stay first in line; the decision model replaces the LLM classifier only for calls the static rules neither allow nor deny.
3. Smart auto-continue — at a length stop, after compaction, or at a normal pause, a decision model answers `next` (done / ask_user / blocked / continue) and `progress` (noul). The policy continues only when the unfinished-work and progress probabilities clear the configured thresholds, with a consecutive-continuation cap. The model never writes the continuation; it only gates the action.
4. Scheduled-run triage — after a scheduled task finishes, a decision model answers `outcome` (ok / no_work / needs_user / failed), `notify`, `retry`, and `pause`. The recommendation is stored on the run and shown in the CLI/Desktop; it does not silently change the schedule. Set `cron.triage: false` to turn it off.

Decision-model catalogs are refreshed from the providers' live APIs instead of relying on frozen lists:

- **Ollama / Ollama Cloud** — `GET /api/tags`, keeping models whose `capabilities` includes `decision` (local uses no key; cloud sends `Authorization: Bearer $OLLAMA_API_KEY`). Ollama Cloud currently reports `clef:27b` and `clef-2:35b-a3b`.
- **OpenRouter** — `GET https://openrouter.ai/api/v1/models?output_modalities=decisions`; rows carry context window, input modalities and pricing, and post to `POST https://openrouter.ai/api/v1/decisions`.
- **TypeSafe** — `GET {base}/models` with the account API key; the returned model names/aliases are listed directly.
- **LM Studio** — native `GET /api/v0/models` first, then OpenAI-compatible `/models`; known decision families or explicit `decision` capabilities are kept.
- **llama.cpp / Unsloth** — `GET /models`, keeping known decision families or explicit `decision` capabilities.

Static fallback rows remain for offline/cold-start use until a refresh succeeds.

## Wire

All hosts speak the System One wire (same request/response shape, `POST` JSON):

| Host | Endpoint | Auth | Models |
|------|----------|------|--------|
| Ollama (local) | `POST {base}/systemone` | none | Discovered from `/api/tags` `capabilities: ["decision"]`: `clef-flash`, `clef`, `clef-2`, `nimble`, `tev1`, `pplx-decider`, `strands-decider`, `kev`, `laya`, etc. |
| Ollama Cloud | `POST https://ollama.com/v1/systemone` | `OLLAMA_API_KEY` | Discovered from `https://ollama.com/api/tags` `capabilities: ["decision"]`: `clef:27b`, `clef-2:35b-a3b` (vision) |
| LM Studio (local) | `POST {base}/systemone` | none | Refresh from native `/api/v0/models` (fallback `/models`); `clef-flash`/`clef`/`clef-2`/`nimble` fallback rows |
| llama.cpp server (local) | `POST {base}/systemone` | none | Refresh from `/models`; `clef-flash`/`clef`/`clef-2`/`nimble` fallback rows |
| Unsloth (local) | `POST {base}/systemone` | none | Refresh from `/models`; `clef-flash`/`clef`/`clef-2`/`nimble` fallback rows |
| TypeSafe (cloud) | `POST https://api.typesafe.ai/v1/systemone` | `TYPESAFE_API_KEY` | Discovered from `GET https://api.typesafe.ai/v1/models` (`jev-latest`, `jev-1.16`, …); `jev-latest`/`jev-1.16` fallback rows |
| OpenRouter | `POST https://openrouter.ai/api/v1/decisions` | `OPENROUTER_API_KEY` | Discovered from `GET /api/v1/models?output_modalities=decisions`: `cloudflare/clef-2`, `typesafe/jev-1.16`, `nvidia/nemotron-3.5-decision-8b`, `openai/gpt-6-luna-decisions`, etc. |

Host notes: Ollama caps the request body at 64 KiB without images (the API layer enforces this) and accepts 1–64 named questions (`keep_alive` honored; other hosts ignore unknown fields); images are base64 PNG/JPEG/WebP and require a vision-capable model (Clef); answers are not passed into later questions; every response echoes the served model id, and a response served from a different model family is rejected.

## Setup

Zero-config path: `ollama pull clef-flash` — that's it. The `decide` tool and the auto-mode classifier probe the keyless local servers (Ollama, LM Studio, llama.cpp, Unsloth) once per session and use the first one that answers.

Cloud fallback: `export OPENROUTER_API_KEY=...` enables the OpenRouter Decisions models; `export TYPESAFE_API_KEY=...` for TypeSafe direct (early access); `OLLAMA_API_KEY` or a stored `ollama-cloud` credential enables Ollama Cloud decision models including `clef-2:35b-a3b`.

Explicit pick (optional, settings.json):

```json
{
  "decisions": { "provider": "ollama", "model": "clef-flash" }
}
```

`settings.decisions.provider/model` pins the decision model used by the `decide` tool, auto-mode gating, and smart auto-continue unless `autoContinue.provider/model` overrides it. `decide` arguments can override per call. Scheduled-run triage is local-first: without an explicit `decisions` target it only uses a keyless local System One server, so task summaries are not sent to a cloud model by default.

## The `decide` tool

Read-only and approval-free. Parameters:

- `state` — everything to be judged, as a string or a compact JSON object or array (serialized as text; not chat messages; the model cannot fetch tool results, so summarize what it needs).
- `questions` — 1–16 named questions. Each has `instructions` and, per type:
  - `choice`: `criteria` — `{option: description}` with **2–26 options**; a `null` description lets the option name stand for itself. On ties the winner follows option order, so put the safest/preferred option first.
  - `noul`: optional `criteria` — `{"true": ..., "false": ...}` descriptions. The answer `noul` is the probability the answer is true.
  - `score`: `criteria` — ordered level descriptions, lowest first, numbered from 0 (**2–26 levels**). The answer `score` is the probability-weighted level (fractional), and `legend`/`probabilities` break it down per level.
- Optional `provider`/`model` overrides.

The result card shows each question's answer with the probability bar and confidence; the raw answers JSON is included for downstream use.

`confidence` is how concentrated the answer distribution is — **not** the chance the answer is right. It is displayed but never used to threshold decisions; the classifier gates on the chosen option's probability and the conservative policy instead.

Example questions the model may be asked: "Which route applies to this request?" (choice over your destinations), "Does this error look transient?" (noul), "How far along is the task?" (score with `["not started", "started", "almost", "done"]`).

## Smart auto-continue

Settings:

```json
{
  "decisions": { "provider": "ollama", "model": "nimble-v3" },
  "autoContinue": {
    "mode": "smart",
    "minContinueProbability": 0.7,
    "minProgressProbability": 0.55,
    "maxConsecutive": 2
  }
}
```

Modes (default `smart` when `autoContinue` is not configured at all — with no reachable decision model, smart degrades to the legacy deterministic behavior, so the default is safe either way):

- `off` — explicitly disabled; only the legacy one-shot length nudge remains.
- `compaction` — decide after compaction; `compaction.autoContinue` remains the fallback when no model is reachable.
- `smart` — decide after length stops, compaction, a normal agent pause, and an empty assistant turn that follows a tool result.

Each decision is one batch of typed questions: `next` (done / ask_user / blocked / continue), `progress` (noul), and `completion` (a 7-level score from "not started" to "fully done", normalized to 0–1). The state also carries a per-prompt decision trajectory — earlier decisions, their continue lean, and their completion scores — so the policy judges movement, not just a snapshot.

Local hard guards run before the decision model call, so an already-decided state never spends a decision turn:

- The smart-continuation cap (`maxConsecutive`) counts continuations whose checkpoint reported no progress. A continuation with real progress does not consume the cap.
- Three or more trailing errored tool results stop the run.
- Four or more identical trailing tool calls (same tool + same arguments) stop the run as a detected loop.
- Context at 85% of the model's window stops the run instead of continuing into overflow.
- When the completion score does not rise across two continuations, the run has plateaued and stops.

Model-backed rules:

- A `done` or `blocked` answer stops.
- An empty assistant turn after a tool result is treated as a dropped completion, not as `done`: the policy continues when the tool made progress, unless the model reports a block or asks for the user. With no decision model available, local guards still apply and that empty post-tool stop gets one deterministic continuation.
- When the agent's own plan (todo / task list) reports every item complete, a weaker `done` vote is accepted.
- Progress evidence is the `progress` noul above `minProgressProbability`, **or** a rising completion score on the trajectory.
- The continue lean is averaged with the previous checkpoint's lean (hysteresis), so a single jittery score near the threshold cannot flip the action.
- Unattended runs (scheduled tasks bind the session) cannot wait on input: an `ask_user` verdict degrades to `stop`.
- An explicit user abort, pending approval, authentication failure, and failed overflow recovery are never auto-continued.

Every decision emits `auto_continue_decision` with the question probabilities, progress, completion, progressed verdict, model, and latency. The CLI shows a status line; the desktop shows a toast and the settings panel exposes the mode/model.

## Auto-mode classifier

`autoMode.enabled` keeps its existing meaning (opt-in) and all circuit breakers (`maxConsecutiveFailures`, `maxConsecutiveBlocks`) apply to both engines. Preference: static policy → decision model (when reachable) → LLM classifier (your session model). A decision-based block degrades to a prompt exactly like the LLM path, and the reason line carries the engine and probability, e.g. `Auto-mode classifier (clef-flash p=0.94): ...`.