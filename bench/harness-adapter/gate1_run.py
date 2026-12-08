#!/usr/bin/env python3
"""Gate 1 for THE-210: run the A-Coder CLI headless behind a token-recording proxy.

Checks, in order:
  1. the CLI completes a real agent loop with `--mode json` and exits 0;
  2. every model call traversed the proxy (proxy log has >= 1 request);
  3. the proxy saw real token counts (usage.prompt_tokens > 0);
  4. the CLI wrote a session JSONL that carries per-turn usage;
  5. proxy totals and session totals agree within a stated tolerance;
  6. the task was actually solved (verifier command exits 0 after the run).

The Harbor sandbox half of gate 1 is a separate step (`harbor_gate1.sh`) because
it needs a Docker daemon; this script proves the headless + proxy + trace leg.

Example (host, no sandbox - cheap live check):
  python3 gate1_run.py --model deepseek-v4.1-flash \
      --upstream https://ollama.com/v1 --out /tmp/gate1
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent

# Same exclusion list Paperclip's acoder_local adapter uses, so the surface the
# adapter is trained on is the surface the gate proves. Keep in sync with the
# brief (THE-210 dataset brief, section 2).
EXCLUDED = ",".join([
    "ask_user_question", "memory", "plan_mode", "schedule_task", "send_message",
    "spawn_subagent", "list_subagents", "get_subagent_status", "wait_subagent",
    "kill_subagent", "run_workflow", "task_create", "task_get", "task_list",
    "task_update", "team_create", "team_delete", "todo", "decide", "computer",
    "connections_search", "search_api", "call_api", "connection_request",
])


def free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def wait_http(port: int, timeout: float = 10.0) -> bool:
    import urllib.request

    end = time.time() + timeout
    while time.time() < end:
        try:
            urllib.request.urlopen(f"http://127.0.0.1:{port}/__health", timeout=0.5).read()
            return True
        except Exception:
            time.sleep(0.1)
    return False


def read_jsonl(path: Path) -> list[dict]:
    out = []
    if not path.exists():
        return out
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            out.append(json.loads(line))
        except Exception:
            pass
    return out


def session_totals(session_dir: Path) -> tuple[dict, Path | None]:
    files = sorted(session_dir.rglob("*.jsonl"), key=lambda p: p.stat().st_mtime)
    if not files:
        return {}, None
    newest = files[-1]
    tot = {"input": 0, "output": 0, "cacheRead": 0, "turns": 0, "tool_calls": 0, "stop": {}}
    for rec in read_jsonl(newest):
        if rec.get("type") != "message":
            continue
        msg = rec.get("message") or {}
        if msg.get("role") != "assistant":
            continue
        u = msg.get("usage") or {}
        tot["turns"] += 1
        tot["input"] += u.get("input") or 0
        tot["output"] += u.get("output") or 0
        tot["cacheRead"] += u.get("cacheRead") or 0
        stop = msg.get("stopReason") or "?"
        tot["stop"][stop] = tot["stop"].get(stop, 0) + 1
        for part in msg.get("content") or []:
            if isinstance(part, dict) and part.get("type") in ("toolCall", "tool_call"):
                tot["tool_calls"] += 1
    return tot, newest


def proxy_totals(path: Path) -> dict:
    reqs = read_jsonl(path)
    prompt = completion = tools = 0
    for r in reqs:
        u = r.get("usage") or {}
        prompt += u.get("prompt_tokens") or 0
        completion += u.get("completion_tokens") or 0
        tools += len([t for t in (r.get("tool_calls") or []) if t])
    return {"requests": len(reqs), "prompt": prompt, "completion": completion, "tool_calls": tools}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--cli", default=shutil.which("a-coder-cli") or "a-coder-cli")
    ap.add_argument("--provider", default="vllm")
    ap.add_argument("--model", default="local",
                    help="model id the CLI asks for; the proxy maps it to --force-model upstream")
    ap.add_argument("--force-model", default=None,
                    help="real upstream model id (defaults to --model)")
    ap.add_argument("--upstream", default="https://ollama.com/v1")
    ap.add_argument("--port", type=int, default=8000,
                    help="proxy port; 8000 is the CLI's default vLLM base URL, so it needs no env")
    ap.add_argument("--auth-env", default=None,
                    help="env var the proxy reads to set the upstream bearer token")
    ap.add_argument("--agent-dir", default=None,
                    help="A_CODER_CLI_CODING_AGENT_DIR for an isolated config (auth/settings)")
    ap.add_argument("--fixture", default=str(HERE / "fixtures" / ("mini-repo")))
    ap.add_argument("--prompt", default=(
        "Run `node test.js` in this directory. It fails. Fix main.js so the test "
        "passes. Do not edit test.js or package.json."
    ))
    ap.add_argument("--verifier", default="node test.js")
    ap.add_argument("--out", default="/tmp/the-210-gate1")
    ap.add_argument("--timeout", type=int, default=300)
    args = ap.parse_args()

    out = Path(args.out)
    if out.exists():
        shutil.rmtree(out)
    (out / "sessions").mkdir(parents=True)
    work = out / "work"
    shutil.copytree(args.fixture, work)

    proxy_log = out / "proxy.jsonl"
    port = args.port
    proxy_cmd = [sys.executable, str(HERE / "proxy" / "token_proxy.py"), "--port", str(port),
                 "--upstream", args.upstream, "--log", str(proxy_log), "--inject-usage",
                 "--force-model", args.force_model or args.model]
    if args.auth_env:
        proxy_cmd += ["--auth-env", args.auth_env]
    proxy = subprocess.Popen(proxy_cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    if not wait_http(port):
        print("FAIL proxy did not start", proxy.stdout.read() if proxy.stdout else "")
        proxy.kill()
        return 2

    env = dict(os.environ)
    env["VLLM_BASE_URL"] = f"http://127.0.0.1:{port}/v1"
    env["NO_COLOR"] = "1"
    if args.agent_dir:
        env["A_CODER_CLI_CODING_AGENT_DIR"] = args.agent_dir

    cmd = [
        args.cli,
        "-p", args.prompt,
        "--provider", args.provider,
        "--model", args.model,
        "--mode", "json",
        "--permission-mode", "auto",
        "--exclude-tools", EXCLUDED,
        "--no-extensions", "--no-skills", "--no-prompt-templates",
        "--no-context-files",
        "--session-dir", str(out / "sessions"),
    ]
    started = time.time()
    try:
        run = subprocess.run(cmd, cwd=work, env=env, capture_output=True, text=True,
                             timeout=args.timeout)
        timed_out = False
    except subprocess.TimeoutExpired as exc:
        run = subprocess.CompletedProcess(cmd, 124, exc.stdout or "", exc.stderr or "")
        timed_out = True
    elapsed = time.time() - started
    (out / "cli.stdout.json").write_text(run.stdout if isinstance(run.stdout, str) else "")
    (out / "cli.stderr.txt").write_text(run.stderr if isinstance(run.stderr, str) else "")
    (out / "cmd.txt").write_text(" ".join(cmd) + "\n")

    # Let the proxy flush its last line before shutdown.
    time.sleep(0.5)
    proxy.terminate()
    try:
        proxy.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proxy.kill()

    verify = subprocess.run(args.verifier, cwd=work, shell=True, capture_output=True, text=True)
    (out / "verifier.txt").write_text(f"exit={verify.returncode}\n{verify.stdout}\n{verify.stderr}")

    pt = proxy_totals(proxy_log)
    st, session_file = session_totals(out / "sessions")

    checks = {
        "cli_exit_0": run.returncode == 0 and not timed_out,
        "proxy_saw_requests": pt["requests"] >= 1,
        "proxy_saw_tokens": pt["prompt"] > 0 and pt["completion"] > 0,
        "session_written": session_file is not None,
        "session_has_usage": st.get("turns", 0) >= 1 and (st.get("input", 0) + st.get("output", 0)) > 0,
        "session_tool_calls": st.get("tool_calls", 0) >= 1,
        "task_solved": verify.returncode == 0,
    }
    # Proxy prompt_tokens counts the full rendered prompt each turn; the session
    # counts `input` plus separately tracked cacheRead. Allow 10% divergence.
    session_in = st.get("input", 0) + st.get("cacheRead", 0)
    ratio = (pt["prompt"] / session_in) if session_in else 0.0
    checks["token_totals_agree"] = session_in > 0 and 0.9 <= ratio <= 1.1

    summary = {
        "elapsed_s": round(elapsed, 1),
        "cli_exit": run.returncode,
        "timed_out": timed_out,
        "proxy": pt,
        "session": st,
        "session_file": str(session_file) if session_file else None,
        "proxy_prompt_over_session_input": round(ratio, 3),
        "verifier_exit": verify.returncode,
        "checks": checks,
        "passed": all(checks.values()),
    }
    (out / "gate1-summary.json").write_text(json.dumps(summary, indent=2) + "\n")

    print(json.dumps(summary, indent=2))
    if not summary["passed"]:
        print("\n--- cli.stdout (head) ---\n" + (run.stdout or "")[:2000])
        print("\n--- cli.stderr (tail) ---\n" + (run.stderr or "")[-3000:])
    return 0 if summary["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
