#!/usr/bin/env python3
"""Turn a probe run's step events + token-proxy log into the cost curve the board asked for.

Inputs
  --events  JSONL, one object per completed trainer step:
              {"step": 1, "ts": 1767225600.0, "prompt_tokens": 812345,
               "completion_tokens": 98765, "reward_mean": 0.31, "reward_std": 0.42}
            (`ts` may be epoch seconds or an ISO-8601 string). Tokens may be omitted;
            they are then summed from `--proxy` between consecutive step timestamps.
  --proxy   the token proxy JSONL written by bench/harness-adapter/proxy/token_proxy.py
  --rate-per-min  0.1667 (h200x2, cited HF Jobs pricing, read 8 Dec 2026)
  --first-step-ts  optional epoch of job start; time before step 1 is billed as startup

Outputs (in --out, default ./probe-out)
  cost-curve.csv   step,t_sec,cum_s,prompt,completion,cost_usd,cum_usd,reward_mean
  summary.json     totals, per-step mean/median, projected 50-step cost, cap verdict

Exit 1 when the cap is exceeded or the projection exceeds the cap, so a wrapper can stop.
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import json
import pathlib
import statistics
import sys


def to_epoch(v) -> float:
    if isinstance(v, (int, float)):
        return float(v)
    return dt.datetime.fromisoformat(str(v).replace("Z", "+00:00")).timestamp()


def load_events(path: pathlib.Path) -> list[dict]:
    rows = [json.loads(l) for l in path.read_text().splitlines() if l.strip()]
    for r in rows:
        r["_ts"] = to_epoch(r.get("ts"))
    rows.sort(key=lambda r: r["_ts"])
    return rows


def proxy_tokens(rows: list[dict]) -> list[tuple[float, int, int]]:
    out = []
    if not rows:
        return out
    for r in rows:
        ts = r.get("ts")
        if not isinstance(ts, (int, float)):
            continue
        u = r.get("usage") or {}
        out.append((float(ts), u.get("prompt_tokens") or 0, u.get("completion_tokens") or 0))
    out.sort()
    return out


def sum_between(samples, lo: float, hi: float) -> tuple[int, int]:
    p = c = 0
    for ts, pp, cc in samples:
        if lo < ts <= hi:
            p += pp
            c += cc
    return p, c


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--events", required=True)
    ap.add_argument("--proxy", default=None)
    ap.add_argument("--rate-per-min", type=float, default=0.1667)
    ap.add_argument("--first-step-ts", type=float, default=None,
                    help="job start epoch; time before step 1 is startup, still billed")
    ap.add_argument("--steps-planned", type=int, default=50)
    ap.add_argument("--cap-usd", type=float, default=50.0)
    ap.add_argument("--out", default="probe-out")
    args = ap.parse_args()

    events = load_events(pathlib.Path(args.events))
    if not events:
        print("no events", file=sys.stderr)
        return 2
    proxy = proxy_tokens([json.loads(l) for l in pathlib.Path(args.proxy).read_text().splitlines() if l.strip()]) \
        if args.proxy else []

    start = args.first_step_ts if args.first_step_ts is not None else events[0]["_ts"]
    out = pathlib.Path(args.out)
    out.mkdir(parents=True, exist_ok=True)

    prev = start
    cum_s = 0.0
    rows = []
    for ev in events:
        t = ev["_ts"]
        step_s = max(0.0, t - prev)
        prev = t
        cum_s += step_s
        p = ev.get("prompt_tokens")
        c = ev.get("completion_tokens")
        if (p is None or c is None) and proxy:
            p, c = sum_between(proxy, t - step_s, t)
        p, c = int(p or 0), int(c or 0)
        cost = step_s / 60.0 * args.rate_per_min
        rows.append({
            "step": ev.get("step"),
            "t_sec": round(step_s, 1),
            "cum_s": round(cum_s, 1),
            "prompt": p,
            "completion": c,
            "tokens": p + c,
            "cost_usd": round(cost, 4),
            "cum_usd": round(cum_s / 60.0 * args.rate_per_min, 4),
            "reward_mean": ev.get("reward_mean"),
        })

    csv_path = out / "cost-curve.csv"
    with csv_path.open("w", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=list(rows[0].keys()))
        w.writeheader()
        w.writerows(rows)

    steps = [r["t_sec"] for r in rows]
    total_usd = cum_s / 60.0 * args.rate_per_min
    mean_step = statistics.mean(steps)
    projected = total_usd + (args.steps_planned - len(rows)) * mean_step / 60.0 * args.rate_per_min
    summary = {
        "steps_completed": len(rows),
        "startup_s": round(events[0]["_ts"] - start, 1),
        "mean_step_s": round(mean_step, 1),
        "median_step_s": round(statistics.median(steps), 1),
        "mean_tokens_per_step": round(statistics.mean([r["tokens"] for r in rows]), 0),
        "usd_spent": round(total_usd, 2),
        "usd_per_step": round(mean_step / 60.0 * args.rate_per_min, 4),
        "projected_usd_for_50": round(projected, 2),
        "cap_usd": args.cap_usd,
        "within_cap": projected <= args.cap_usd,
        "rate_per_min": args.rate_per_min,
    }
    (out / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")
    print(json.dumps(summary, indent=2))
    return 0 if summary["within_cap"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
