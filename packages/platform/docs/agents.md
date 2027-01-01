# Agents: decisions for sessions that own other sessions

Input for the agent (swarm) work in the platform session plugin, the coding-agent tools and the desktop app.
Decisions taken from the study of Void 0.2.86 (`docs/plans/void-swarm-adoption.md`, not committed) applied to what
this repository already has. Later entries supersede earlier ones.

## Vocabulary

- **Session** is the unit, in every user-facing word: the list, the tabs, the board, the tool copy. Never "task",
  never "swarm" — Void renamed its rows to "session" four times and still says `task` in code and docs.
- **Agent**: a session whose `parentId` is set. It has a tab and is nested under its parent.
- **Background agent**: an in-process sub-agent of a session (`spawn_subagent` detached), shown as a card, not a
  session. It stays what it is; the agent work does not turn every helper into a session worker.
- Tools are named for what they do (`start_agent`, `move_session`), not for asking (`propose_*`): acceptance does
  the thing.

## Model

- **An agent is a platform session with a parent.** No new runtime: the session plugin already owns sessions,
  workers and turns.
- **Parentage is about reporting, not about where a session works.** `parentId` says whom an agent reports to;
  worktree, branch and cwd are separate facts. An agent's worktree is its own (see Worktrees).
- **Nesting is unbounded.** An agent may own agents at any depth; a background agent owns nothing and asks the
  user nothing (its approvals are asked in its parent's session).
- **The family** of a session is itself, every agent in its subtree, and each non-root parent's background agents.
  Background agents are reachable only from their own parent's family.

## State

- Parentage lives in the session **meta sidecar** (`<dataDir>/sessions/<id>.json`), never in the transcript header:
  `listSessionFiles` reads every JSONL in full on every listing, and a header there would make listing worse.
  New fields: `parentId`, `role` (`session` | `agent`), `owed`, `tabOrder`, `stoppedBy`.
- **`owed`** marks a session whose turn somebody else began: `true` (its report goes to its parent) or `"moved"`
  (it came under a new parent mid-turn: the new parent hears the result once and never waits on it). Absent means
  nothing is owed.
- **`stoppedBy`** is `user`, `parent` or `quit`. A session the user stopped is not woken by an agent report; one
  its parent stopped gets no report at all.
- Both are **persisted**, because the platform server outlives its workers and a restart has to reconcile what was
  owed. Void keeps `batches`, `held`, `seen`, `waiting` and `parents` in process-local maps and reconciles them
  only partly at boot; we persist what must survive and derive the rest.
- Session ids are JSONL file stems, so they must match `^[A-Za-z0-9._-]+$`. Child ids are generated, not taken
  from a title.

## Addressing

- Every agent tool accepts an **id**.
- A **title** is accepted when it is unique among the parent's children; titles are the human way to name an agent
  and are what the desktop shows. An ambiguous name is an error that lists the ids, never a guess.
- Tab position is never an address: the user reorders tabs.

## Delivery

- One primitive, in the platform server: append the message (carrying who sent it) **before** waking anyone, then
  either start a turn (target idle), steer it (`deliver({ mode: "steer" })`, target busy), or save without waking
  (target stopped by the user).
- **Shipped**: `POST /api/sessions/:id/message` (one session's text to another) and `POST /api/sessions/:id/report`
  (an agent's report to the session it reports to). Reports are held in the parent's meta sidecar — `owed` plus
  `pendingReports` — and go as **one** message after a two-second window, so several agents finishing together wake
  their parent once. A report that cannot be sent stays held rather than lost.
- **Deferred work goes through the server, not the request.** A facet route's context settles with its response, so
  anything started in a route and sent later fails with `ctx.get after its call settled`. The platform therefore
  installs a server-lifetime delivery hook (`setSessionDelivery`, beside `setSessionAdmin`) that closes over the
  app's own context; the report flush calls that. Holding reports in a route is fine, sending them is not.
- Still ahead: sender identity as an app-sourced transcript message kind (a protocol change, so today the sender
  rides in the text), sparing a session the user stopped from being woken, and a startup sweep for reports held
  across a restart (they persist; only the timer does not).
- **A worker cannot reach a sibling session.** Every cross-session operation goes through a platform route; the
  worker only ever talks to its own session and to the server.
- **Reports**: an agent's report is a transcript message, app-sourced, whose body is its **final answer only** —
  progress never reaches the parent. Metadata (sender, kind) rides alongside so the renderer can strip it.
- **Batching**: reports wait in a per-parent queue in the platform server; the queue flushes when the parent is
  idle and nothing it began still runs, and **one wake covers the whole batch**. While the parent is mid-reply the
  reports are held and flushed at the end of that reply.
- Ordering is expressed through the durable harness's per-session submission queue. Void's `settleOwed` /
  `claimReport` re-entrancy guards exist because many independent writers share one mutable store behind a
  serialising queue; we do not reimplement them.

## Reach (who may act on whom)

- A session's **own subtree**: act silently, no card.
- **Any other session of this owner on this computer**: needs a `reason` and a card the user answers; the call is
  refused if it was aborted or the user typed meanwhile.
- **Never**: another owner's session, another computer's, PR bots, plugins. We have no multi-device model, so
  Void's cross-device paths have nothing to attach to.

## Worktrees

- An agent session gets its own worktree with `createAgentWorktree`, which now clones the repository's gitignored
  state copy-on-write (`src/core/cow-worktree.ts`) so the agent has the dependencies it needs to run.
- Location stays `<gitRoot>/.a-coder-cli/worktrees/<slug>` with branch `worktree-<slug>` — the existing convention,
  and CoW cloning makes the copy cheap.
- The meta sidecar records the base commit, so "commits your parent's branch doesn't have" is answerable. Without
  that record the line cannot be said honestly and is not shown.

## Out of scope

- Hosted review bots (Void's `apps/bots`: GitHub App, CDK, Supabase, Bedrock). If we review pull requests it is
  with `gh` from the user's account.
- Team sync and cross-device chat/memory sharing: our platform is single-owner and local, with a loopback token.
- Transcript forking (copying a whole conversation with new ids): we have session fork; adding transcript copies
  doubles storage and complicates compaction for no current use case.
- Side chats, review runs, previews and the rest of Void's subsystems that its swarm code is tangled with.
