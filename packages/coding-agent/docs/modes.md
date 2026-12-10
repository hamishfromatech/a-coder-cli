# Agent modes and Learn Mode

A **mode** is a named bundle of two things: an extra system-prompt overlay and a tool allowlist. It changes both how the agent answers and what it is allowed to do. Output styles are the weaker cousin: they reshape tone only, and never change tools.

Three modes ship with A-Coder:

| Mode | Tools | Use it for |
|------|-------|-----------|
| `default` | the session's normal set | everyday agent work |
| `learn` | read/search, the teaching tools, and `edit`/`write` — no terminal | tutoring, exercises, quizzes |
| custom | whatever the mode file declares | team-specific workflows |

## Switching modes

In the terminal:

```
/mode                     # pick from a list
/mode learn               # switch
/mode learn beginner      # switch and set the level
/mode default
```

In A-Coder Desktop, use the **mode chip** in the status bar. Choosing a mode from the chip applies to that session only; `/mode` in the CLI also saves it as the default for new sessions.

The active mode is written to the session file, so resuming a Learn session restores it. Switching back to `default` restores the normal tool set — nothing is left behind from the previous mode.

## Learn Mode

Learn Mode turns the agent into a tutor. It refuses to hand over a finished solution before you have attempted the exercise, and it has tools for handing work to you instead of doing it for you.

### Levels

`beginner`, `intermediate`, `advanced`. The level changes the vocabulary of every explanation:

- **beginner** — no jargon, real-world analogies, every term defined.
- **intermediate** — technical terms, defined briefly on first use.
- **advanced** — trade-offs, edge cases, performance, no preamble.

Set it with `/mode learn <level>`, or from the level submenu on the desktop mode chip.

### Teaching tools

All of them are auto-approved: a lesson should never stop to ask for permission.

| Tool | What it does |
|------|--------------|
| `teach_concept` | Definition, analogy, worked example, common mistake. |
| `explain_code` | Line-by-line explanation at your level. |
| `create_exercise` | Renders an editor in the chat. You write, press Check, and get instant validation plus progressive hints. |
| `create_quiz` | A quiz with typed answers, per-question feedback, and a score. |
| `create_lesson_plan` | A multi-step learning path. |
| `display_lesson` | Writes a Markdown lesson and opens it in the reader. |

`create_exercise` and `create_quiz` carry their whole payload in the tool result, so grading happens offline — no follow-up model call, no network.

### Grading rules

- Exercises are compared **whitespace-insensitively**: `a - 1` and `a-1` are the same answer. Comments are ignored. String literals are compared exactly, so `"a b"` is not `"ab"`.
- Quizzes grade single-choice case-insensitively, multi-select as an exact set in any order, and text answers whitespace-insensitively.

### Progress

Progress is stored in `<agentDir>/learn/progress.json` (default `~/.a-coder/cli/agent/learn/progress.json`) and survives restarts.

Tracked: lessons completed, exercises solved, quizzes taken, time spent, current and longest streak, and badges.

- A **streak** counts local calendar days with any recorded activity. One day counts once.
- **Badges** unlock from nine rules (first lesson, five lessons, ten exercises, perfect quiz, three-day streak, and so on).

In the desktop, the **Learning** tab in the right sidebar shows the dashboard and the lesson list. Opening a lesson in the reader records it as completed — "completed" means delivered, not scrolled to the bottom.

Lessons themselves are Markdown files in `<agentDir>/learn/lessons/`, titled from their first heading, so they also open in any editor.

## Custom modes

Drop a Markdown file in one of these directories:

```
<agentDir>/modes/<name>.md            (user scope)
<cwd>/.a-coder-cli/modes/<name>.md    (project scope, wins)
```

The file is the prompt. A first line starting with `# ` becomes the one-line description, and `tools:` / `disallowed:` lines set the allowlist:

```markdown
# Reviewer
tools: read, grep, find, ls
disallowed: bash

Review the diff and point out risks. Do not modify anything.
```

An empty `tools:` list means "inherit the session's normal tools". A list naming no registered tool fails closed — a broken mode file grants nothing rather than everything.

`/reload` picks up new mode files without restarting.
