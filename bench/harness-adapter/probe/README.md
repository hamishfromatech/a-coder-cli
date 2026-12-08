# Measured 50-step cost probe — Qwen3.8-27B on h200x2 (THE-210)

**Board decision (8 Dec 2026):** base model **Qwen3.8-27B**; a **US$50 cap** on a measured
50-step h200x2 probe, **strictly after gate 1 passes**; deliverable is a **cost curve**
(cost, step time, tokens per step), **not a checkpoint**. Gates 2 and 3 still stand before
any real training.

Status: **deferred by the board (8 Dec 2026, 05:33Z).** Card `1a7d64f8` was answered with
"defer the probe": no HF account is nominated and no token is installed, so nothing is
submitted and nothing is spent. The tooling below stays correct and parked. Re-opening it
needs a new board instruction naming the payer - it is not a question I re-ask.

---

## 1. What the probe is

A 50-step async-GRPO LoRA run of the A-Coder CLI harness loop on `Qwen/Qwen3.8-27B`,
with the production configuration, instrumented to report:

| Metric | Source | Frequency |
|---|---|---|
| wall-clock per step | trainer loop timestamps | every step |
| prompt / completion tokens per step | the same token proxy used in gate 1 (`bench/harness-adapter/proxy/token_proxy.py`) writing to a mounted volume | every request |
| tool calls per rollout | proxy tool-call counter | every request |
| USD per step, cumulative USD | wall-clock x $0.1667/min | every step |
| peak VRAM per GPU | `nvidia-smi --query-gpu` sampler | every 10 s |
| loss, mean reward, reward spread within group | TRL trainer log | every step |

No weights are saved. A checkpoint write adds I/O and minutes that the cost curve should not
carry; the real run's save cost is measured separately when it is authorised.

## 2. The cap, in hours

- HF Jobs `h200x2` = **$0.1667/min = $10.00/h** (cited: HF Jobs pricing / hardware table, read 8 Dec 2026).
- US$50 buys **5.00 h = 300 min** of job wall clock, including image pull and model download.
- Budget startup at 8 min (image ~6 GB, weights ~56 GB from the Hub cache) -> **~292 min of training**.
- 50 steps in 292 min = **<= 5.84 min/step**, sustained, or the cap stops the run before step 50.

The probe therefore needs a hard stop, not a hope: the wrapper must abort at **280 min** or
**$46.60** cumulative, whichever comes first, and report the curve up to that point.

## 3. The per-step budget in tokens (arithmetic, not measured)

Let `B` = rollout tokens produced in one step across the whole group (G rollouts).

- Training pass (LoRA still back-props the full model): `FLOPs_train ~= 6 * N * B`, N = 27.8e9.
- Generation: `FLOPs_gen ~= 2 * N * B_gen`, but decode is bandwidth-bound. Assume an
  effective **30% of peak** for training and **3-5x worse than 30% MFU for decode**.
- 2x H200 bf16 dense peak ~= **1.98 PFLOPS** (990 TFLOPS each, cited spec).

| B (tokens/step) | train s | gen s (assumed 0.3B of B) | total s/step | 50 steps | cost |
|---:|---:|---:|---:|---:|---:|
| 0.70M | 198 | 65-100 | 263-298 | 3.7-4.1 h | $37-41 |
| 0.85M | 240 | 79-121 | 319-361 | 4.4-5.0 h | $44-50 |
| 1.00M | 283 | 93-143 | 376-426 | 5.2-5.9 h | $52-59 |
| 1.50M | 424 | 139-214 | 563-638 | 7.8-8.9 h | $78-89 |

So the probe fits under $50 only at roughly **<= 0.85M rollout tokens per step**, i.e. an
average episode of ~106k tokens across 8 rollouts - about 25-30 model calls at 4k context
each. If our real task bundles run longer than that, the honest answer from the probe is
"$50 buys ~40 steps", which is still a usable curve. These numbers are estimates; the probe
exists to replace them, and its first ten steps will show how wrong they are.

## 4. Command shape

```bash
hf jobs run --flavor h200x2 --timeout 5h \
  -v hf://buckets/<org>/the-210-probe:/out \
  -e AC_UPSTREAM=https://<proxy-host>/v1 -e AC_MODEL=Qwen/Qwen3.8-27B \
  -e MAX_STEPS=50 -e MAX_USD=46.60 \
  ghcr.io/<org>/the-210-probe:<tag>
```

Image contents: TRL async GRPO trainer, transformers, peft, the token proxy, the 150-bundle
task set from gate 2 (a 50-step probe only needs enough bundles to cover 50 steps x G=8
distinct tasks, so ~10-20 bundles with mixed rewards is sufficient **for the probe**;
gate 2's 150 is a training-run requirement, not a probe requirement).

The probe is a cost measurement, so a small, cheap task set is correct here. Record which
bundles it used.

## 5. What is still missing

1. **A payer, by board decision - now deferred.** `hf auth whoami` on this machine returns
   `Error: Not logged in`, and no HF token with Jobs billing is available to this agent.
   The board answered the payer card with "defer the probe"; no spend is authorised until a
   later instruction names the account. If one does, the token goes in as a Paperclip secret
   (name it `hf_jobs_token`), never in a comment.
2. **Gate 1 is not complete.** The host leg is measured green (see
   `bench/harness-adapter/GATE1.md`); the sandbox leg needs a Docker daemon and a host that
   passes `bench/harness-adapter/preflight.py` (free memory >= 25%, swap used <= 25%, load
   <= 2x cores). It has failed the swap check every run since 8 Dec; the script now refuses
   with exit 5 instead of relying on me to notice. One command when the box is quiet:
   `bash bench/harness-adapter/docker_gate1.sh`.

## 6. What the probe will not settle

- Whether the adapter actually helps (that is gates 2-3 and a real run).
- Whether h200x2 is the cheapest shape: `h200x1` halves the price but not the step time for
  a 27.8B dense model that already fits in one GPU's 141 GB, so 1x might be **cheaper per
  step** if it is not throughput-bound. Worth one 5-step probe side by side, inside the same
  cap, before committing the 50.
