#!/bin/bash
# THE-210 gate 1, sandbox leg: A-Coder CLI headless inside a container, behind
# the token-recording proxy on the host, graded by the task's verifier.
#
# This is the part of gate 1 that requires a Docker daemon. It does not use the
# Harbor CLI (Harbor adds the task lifecycle; this script proves the same three
# things: headless CLI, proxied tokens, out-of-loop verifier).
#
# Requires: docker daemon running, upstream key in $UPSTREAM_AUTH_KEY.
# Usage:
#   export UPSTREAM_AUTH_KEY=...
#   bash docker_gate1.sh [--upstream https://ollama.com/v1] [--model deepseek-v4.1-flash]
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
TASK="$HERE/harbor/task-a"
UPSTREAM="https://ollama.com/v1"
MODEL="deepseek-v4.1-flash"
IMAGE="the-210-gate1-task-a"
NAME="the-210-gate1"
PORT=8000
OUT="${OUT:-/tmp/the-210-gate1-sandbox}"

while [ $# -gt 0 ]; do
  case "$1" in
    --upstream) UPSTREAM="$2"; shift 2 ;;
    --model) MODEL="$2"; shift 2 ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done

if ! docker info >/dev/null 2>&1; then
  echo "FAIL: no Docker daemon. Start one (colima start / Docker Desktop) and re-run." >&2
  exit 3
fi
if [ -z "${UPSTREAM_AUTH_KEY:-}" ]; then
  echo "FAIL: UPSTREAM_AUTH_KEY is not set." >&2
  exit 4
fi

rm -rf "$OUT"; mkdir -p "$OUT/sessions"
docker rm -f "$NAME" >/dev/null 2>&1 || true

echo "== build =="
docker build -q -t "$IMAGE" "$TASK" >/dev/null

echo "== container =="
docker run -d --rm --name "$NAME" \
  --add-host=host.docker.internal:host-gateway \
  -v "$OUT/sessions:/sessions" \
  "$IMAGE" >/dev/null

echo "== proxy =="
python3 "$HERE/proxy/token_proxy.py" --host 0.0.0.0 --port "$PORT" \
  --upstream "$UPSTREAM" --log "$OUT/proxy.jsonl" --inject-usage \
  --force-model "$MODEL" --auth-env UPSTREAM_AUTH_KEY \
  > "$OUT/proxy.stdout" 2>&1 &
PROXY_PID=$!
trap 'kill $PROXY_PID 2>/dev/null || true; docker rm -f "$NAME" >/dev/null 2>&1 || true' EXIT
sleep 1

echo "== agent =="
START=$(python3 -c 'import time;print(time.time())')
docker exec -e VLLM_BASE_URL="http://host.docker.internal:$PORT/v1" \
  -e A_CODER_CLI_CODING_AGENT_DIR=/tmp/acoder-agent \
  -e NO_COLOR=1 \
  "$NAME" bash -lc '
    mkdir -p /tmp/acoder-agent
    a-coder-cli -p "Run `node test.js` in /app. It fails. Fix main.js so the test passes. Do not edit test.js or package.json." \
      --provider vllm --model local --mode json --permission-mode auto \
      --exclude-tools ask_user_question,memory,plan_mode,schedule_task,send_message,spawn_subagent,list_subagents,get_subagent_status,wait_subagent,kill_subagent,run_workflow,task_create,task_get,task_list,task_update,team_create,team_delete,todo,decide,computer,connections_search,search_api,call_api,connection_request \
      --no-extensions --no-skills --no-prompt-templates --no-context-files \
      --session-dir /sessions
  ' > "$OUT/cli.stdout.json" 2> "$OUT/cli.stderr.txt"
echo "agent exit: $?"; ELAPSED=$(python3 -c "import time;print(round(time.time()-$START,1))")

echo "== verifier =="
docker cp "$TASK/tests/test.sh" "$NAME:/tmp/verifier.sh"
set +e
docker exec "$NAME" bash /tmp/verifier.sh; VERIFY=$?
set -e
echo "verifier exit: $VERIFY"

kill $PROXY_PID 2>/dev/null || true
sleep 0.5

python3 - "$OUT" "$ELAPSED" "$VERIFY" <<'PY'
import json, sys, pathlib
out = pathlib.Path(sys.argv[1]); elapsed = sys.argv[2]; verify = int(sys.argv[3])
reqs = [json.loads(l) for l in (out/"proxy.jsonl").read_text().splitlines() if l.strip()]
prompt = sum((r.get("usage") or {}).get("prompt_tokens") or 0 for r in reqs)
completion = sum((r.get("usage") or {}).get("completion_tokens") or 0 for r in reqs)
tools = sum(len([t for t in (r.get("tool_calls") or []) if t]) for r in reqs)
summary = {
  "elapsed_s": float(elapsed),
  "proxy_requests": len(reqs),
  "prompt_tokens": prompt,
  "completion_tokens": completion,
  "tool_calls": tools,
  "verifier_exit": verify,
  "checks": {
    "proxy_saw_requests": len(reqs) >= 1,
    "proxy_saw_tokens": prompt > 0 and completion > 0,
    "verifier_passed": verify == 0,
  },
}
summary["passed"] = all(summary["checks"].values())
(out/"gate1-sandbox-summary.json").write_text(json.dumps(summary, indent=2)+"\n")
print(json.dumps(summary, indent=2))
sys.exit(0 if summary["passed"] else 1)
PY
