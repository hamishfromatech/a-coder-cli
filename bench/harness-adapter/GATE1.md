# Gate 1 — headless CLI behind a token-recording proxy

**Issue:** THE-210 · **Date:** 8 Dec 2026 · **Owner:** Humphrey

Gate 1 as the board wrote it: *"A-Coder CLI runs headless in a Harbor sandbox against a
token-recording proxy, and its session JSONL is the training trace."*

Two legs, deliberately separated so the cheap one is not blocked by the expensive one:

| Leg | What it proves | State |
|---|---|---|
| **Host leg** | headless loop, proxy records every token, session JSONL carries per-turn usage, verifier runs outside the loop | **measured green** (8 Dec 2026) |
| **Sandbox leg** | the same inside a container with the task's own environment and a host-side proxy | **written, not run** - no Docker daemon on a contended host (see §4) |

---

## 1. Host leg — measured

Command (host, no container):

```bash
export UPSTREAM_AUTH_KEY=...           # existing ollama-cloud key, read from the CLI auth store; never printed
python3 bench/harness-adapter/gate1_run.py \
  --upstream https://ollama.com/v1 \
  --model local --force-model deepseek-v4.1-flash \
  --auth-env UPSTREAM_AUTH_KEY --agent-dir /tmp/g1agent \
  --out /tmp/the-210-gate1 --timeout 240
```

Harness: `a-coder-cli 0.80.226`, provider `vllm`, `--mode json`, `--permission-mode auto`,
the Paperclip exclusion list, no skills/extensions/MCP/context files. Task: a three-file
fixture (`main.js` has `a - b` instead of `a + b`, `test.js` asserts), verifier `node test.js`
run after the CLI exits and outside its loop.

Result (`/tmp/the-210-gate1/gate1-summary.json`):

```
elapsed_s                         10.0
cli_exit                          0
proxy requests                    6
proxy prompt / completion tokens  68,088 / 558
proxy tool calls                  7
session turns                     6   (5 toolUse, 1 stop)
session input + cacheRead         21,798 + 46,290 = 68,088
proxy / session token ratio       1.000
verifier exit                     0   (task solved)
all eight checks                  true
```

The 1.000 ratio is the point: the proxy counted exactly the tokens the CLI's own session
JSONL recorded, from six independent requests. A recorder that agrees to the token with the
harness store is fit to be the training trace.

What the proxy logs per request (`proxy.jsonl`): model asked for and model used, message and
tool counts, tool-call names, status, first-token and total latency, `usage` (prompt /
completion, cached tokens). It logs **no message content, no tool arguments, no keys**.

## 2. What the run surfaced about the harness

- **Wiring that works:** `--provider vllm` with the proxy on `127.0.0.1:8000` (the CLI's
  default vLLM base URL) needs no environment at all. `VLLM_BASE_URL` works **only** with a
  clean agent dir; with the shared `~/.a-coder/cli/agent` present, a stale stored value wins
  and the CLI silently talks to the wrong endpoint. The gate script therefore supports
  `--agent-dir` and the sandbox leg always uses a fresh one. This is the kind of thing that
  would have poisoned 50 probe steps with "connection error" and no data.
- **Model indirection:** the CLI asks for `local`; the proxy rewrites `model` to the real
  upstream id and logs both. One endpoint, swappable base model, no CLI flags to change
  between the gate and the probe.
- **Cost of the check:** 68k prompt tokens, 558 completion, 7 tool calls, 10 seconds - a
  rounding error on the provider account, not a budget event.
- Loop shape in this one run: 5 tool-use turns before stop, ~11k-token prompt per turn with
  ~10k cached. Consistent with the corpus measurement in the report (median 31 calls before
  the first edit) - short tasks still spend their calls.

## 3. Files

```
bench/harness-adapter/
  proxy/token_proxy.py     OpenAI-compatible recording proxy (streaming-safe, byte-faithful)
  proxy/fake_upstream.py   deterministic upstream for tests, no model spend
  gate1_run.py             host leg: proxy + CLI + session parse + verifier, eight checks
  preflight.py             host resource guard: free memory / swap / load, self-tested
  docker_gate1.sh          sandbox leg: build, run, exec CLI behind host proxy, verify
                           (`--check` = static validation, no Docker, no spend)
  harbor/task-a/           Harbor-layout bundle (task.toml, instruction.md,
                           environment/Dockerfile, repo/, tests/test.sh, solution/solve.sh)
  probe/                   the measured 50-step probe: plan, arithmetic, cost-curve parser
```

Known-untested in the bundle, state plainly:

- `harbor/task-a/environment/Dockerfile` installs the CLI with the repo's own
  `install-a-coder.sh`. The installer's version env var is not a stable contract; the first
  build must fail loudly if `a-coder-cli --version` is not the pin.
- `task.toml` follows Terminal-Bench/Harbor layout. It has **not** been validated against an
  installed `harbor` version, because installing Harbor was deferred with the Docker run.

## 4. Sandbox leg — why it did not run, and how it is now gated

The host had another company's ffmpeg render active and swap at **7,209 MB of 8,192 MB
(88%)** when this was written; load average 6-8 on 12 cores. The standing resource rule is a
hard stop on Docker work in that state, and starting a Colima VM would make it worse. The
Docker daemon is not running (`unix:///Users/hamishfromatech/.colima/default/docker.sock:
no such file or directory`).

Same state on 8 Dec 2026, 18:34: swap **5,302 of 6,144 MB (86.3%)**, free memory 65%, load
9.9 on 12 cores. Free memory is fine; swap is the failing number, and it has been for hours.

That judgement is now in the script rather than in my head:

- `preflight.py` measures free memory, swap and 1-minute load and exits **5** (contended)
or **6** (unmeasurable) unless free >= 25%, swap used <= 25% and load <= 2x cores.
`docker_gate1.sh` runs it before it touches Docker and refuses with `exit 5`.
- `preflight.py --self-test` drives the threshold logic with six synthetic readings,
including the exact 8 Dec state, so the guard itself is tested without a VM.
- `docker_gate1.sh --check` is a static mode: bundle files, shell syntax, Python compile,
preflight self-test, `task.toml` parse, daemon and key presence, then the live preflight.
No Docker, no network, no spend. **Measured green on 8 Dec 2026**: 16 PASS, 2 WARN (daemon,
key), live preflight STOP on swap only.

To finish gate 1, on a quiet host:

```bash
bash bench/harness-adapter/docker_gate1.sh --check        # first: is the host clear?
export UPSTREAM_AUTH_KEY=$(python3 -c "import json,os;print(json.load(open(os.path.expanduser('~/.a-coder/cli/agent/auth.json')))['ollama-cloud']['key'])")
bash bench/harness-adapter/docker_gate1.sh
```

It prints the same summary shape as the host leg plus `verifier_passed`, and exits non-zero
on any failed check.

## 5. Probe — deferred by the board, not by me

Board answer, 8 Dec 2026 05:33Z, to card `1a7d64f8` ("Who pays for the US$50 h200x2 probe?"):
**defer the probe**. No HF Jobs account is nominated, no token is installed, nothing is spent.
That card is answered — it will not be re-asked.

What that changes: `probe/` stays parked and correct. The gate-1 host leg, the sandbox leg and
its guard are unaffected, because neither spends money. The US$50 cost curve needs a new
board instruction naming the payer; the arithmetic in `probe/README.md` does not.

## 6. What gate 1 does not cover

Gate 2 (>=150 bundles through the six controls) and gate 3 (qualification at K=8) are
untouched by this. Real training stays unauthorised: the board's US$50 cap covers a cost
measurement only, and the probe itself is now deferred.
