#!/usr/bin/env python3
"""Host resource preflight for the gate-1 sandbox leg (THE-210).

Starting a Colima/Docker VM on a 32 GB Mac that other companies share is the
kind of job the standing resource rule says to refuse when the host is already
under pressure. On 8 Dec 2026 the sandbox leg was skipped by hand for exactly
that reason (swap 88%, another company's render live, load 6-8 on 12 cores);
this file turns that judgement into a check the script runs for you.

Hard stops (any one fails the preflight):
  * free memory  < 25 %
  * swap used    > 25 %
  * 1-min load   > 2 x CPU count

Exit: 0 clear, 5 contended, 6 cannot measure.
No Docker, no network, no writes.

Usage:
  python3 preflight.py            # human output
  python3 preflight.py --json     # machine output
  python3 preflight.py --self-test
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys

THRESHOLDS = {
    "free_pct_min": 25.0,
    "swap_used_pct_max": 25.0,
    "load_max": None,  # 2 x cpu count, resolved at runtime
}


def _run(cmd: list[str], timeout: int = 15) -> str:
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        return p.stdout or ""
    except Exception:
        return ""


def free_pct() -> float | None:
    """Free memory as a percentage, macOS first, then Linux."""
    out = _run(["memory_pressure"])
    m = re.search(r"System-wide memory free percentage:\s*(\d+(?:\.\d+)?)%", out)
    if m:
        return float(m.group(1))
    # Linux fallback: MemAvailable / MemTotal
    try:
        with open("/proc/meminfo") as fh:
            info = {}
            for line in fh:
                k, _, v = line.partition(":")
                info[k.strip()] = float(v.split()[0])
        total = info.get("MemTotal", 0.0)
        avail = info.get("MemAvailable", 0.0)
        if total:
            return round(100.0 * avail / total, 1)
    except OSError:
        pass
    return None


def swap() -> tuple[float, float, float | None]:
    """(used_mb, total_mb, used_pct) or (0, 0, None) when unknown."""
    out = _run(["sysctl", "-n", "vm.swapusage"])
    m = re.search(r"total = ([\d.]+)M\s+used = ([\d.]+)M", out)
    if m:
        total, used = float(m.group(1)), float(m.group(2))
        return used, total, (round(100.0 * used / total, 1) if total else 0.0)
    try:
        with open("/proc/meminfo") as fh:
            info = {}
            for line in fh:
                k, _, v = line.partition(":")
                info[k.strip()] = float(v.split()[0])
        total_kb = info.get("SwapTotal", 0.0)
        free_kb = info.get("SwapFree", 0.0)
        if total_kb:
            total, used = total_kb / 1024.0, (total_kb - free_kb) / 1024.0
            return used, total, round(100.0 * used / total, 1)
        return 0.0, 0.0, 0.0
    except OSError:
        return 0.0, 0.0, None


def ncpu() -> int:
    try:
        return len(os.sched_getaffinity(0))  # type: ignore[attr-defined]
    except AttributeError:
        return os.cpu_count() or 1


def measure() -> dict:
    load1 = os.getloadavg()[0]
    used, total, used_pct = swap()
    return {
        "free_pct": free_pct(),
        "swap_used_mb": used,
        "swap_total_mb": total,
        "swap_used_pct": used_pct,
        "load1": round(load1, 2),
        "ncpu": ncpu(),
    }


def evaluate(m: dict, thresholds: dict | None = None) -> dict:
    """Pure function so the self-test can drive it with synthetic readings."""
    t = dict(THRESHOLDS)
    if thresholds:
        t.update(thresholds)
    load_max = t["load_max"] if t["load_max"] is not None else 2.0 * m["ncpu"]

    checks = []
    if m["free_pct"] is None:
        checks.append({"check": "free_memory", "ok": False, "detail": "could not measure free memory"})
    else:
        ok = m["free_pct"] >= t["free_pct_min"]
        checks.append({
            "check": "free_memory", "ok": ok,
            "detail": f'{m["free_pct"]}% free (floor {t["free_pct_min"]:g}%)',
        })

    if m["swap_used_pct"] is None:
        checks.append({"check": "swap", "ok": False, "detail": "could not measure swap"})
    else:
        ok = m["swap_used_pct"] <= t["swap_used_pct_max"]
        checks.append({
            "check": "swap", "ok": ok,
            "detail": (
                f'{m["swap_used_mb"]:.0f} of {m["swap_total_mb"]:.0f} MB used '
                f'({m["swap_used_pct"]:g}%, ceiling {t["swap_used_pct_max"]:g}%)'
            ),
        })

    ok = m["load1"] <= load_max
    checks.append({
        "check": "load", "ok": ok,
        "detail": f'1-min load {m["load1"]:g} on {m["ncpu"]} cores (ceiling {load_max:g})',
    })

    return {"measured": m, "checks": checks, "clear": all(c["ok"] for c in checks)}


def self_test() -> int:
    cases = [
        ("quiet host", {"free_pct": 62.0, "swap_used_mb": 100, "swap_total_mb": 8192,
                        "swap_used_pct": 1.2, "load1": 2.0, "ncpu": 12}, True),
        ("8 Dec 2026 state", {"free_pct": 30.0, "swap_used_mb": 7209, "swap_total_mb": 8192,
                              "swap_used_pct": 88.0, "load1": 7.0, "ncpu": 12}, False),
        ("load alone trips", {"free_pct": 70.0, "swap_used_mb": 10, "swap_total_mb": 8192,
                              "swap_used_pct": 0.1, "load1": 24.5, "ncpu": 12}, False),
        ("low memory alone trips", {"free_pct": 12.0, "swap_used_mb": 10, "swap_total_mb": 8192,
                                    "swap_used_pct": 0.1, "load1": 1.0, "ncpu": 12}, False),
        ("edge ok", {"free_pct": 25.0, "swap_used_mb": 2048, "swap_total_mb": 8192,
                     "swap_used_pct": 25.0, "load1": 24.0, "ncpu": 12}, True),
        ("unmeasurable", {"free_pct": None, "swap_used_mb": 0, "swap_total_mb": 0,
                          "swap_used_pct": None, "load1": 1.0, "ncpu": 12}, False),
    ]
    failed = 0
    for name, m, expect in cases:
        got = evaluate(m)["clear"]
        flag = "ok  " if got == expect else "FAIL"
        print(f"{flag} {name}: clear={got} expected={expect}")
        if got != expect:
            failed += 1
    return 0 if failed == 0 else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--json", action="store_true", help="machine-readable output")
    ap.add_argument("--self-test", action="store_true", help="run threshold cases, no measurement")
    args = ap.parse_args()

    if args.self_test:
        sys.exit(self_test())

    result = evaluate(measure())
    if args.json:
        print(json.dumps(result, indent=2))
    else:
        for c in result["checks"]:
            print(f'{"PASS" if c["ok"] else "STOP"} {c["check"]}: {c["detail"]}')
        print("preflight: " + ("clear to start a container" if result["clear"]
                               else "HOST CONTENDED - do not start a container here"))

    if result["clear"]:
        return 0
    if all("could not measure" in c["detail"] for c in result["checks"] if not c["ok"]):
        return 6
    return 5


if __name__ == "__main__":
    sys.exit(main())
