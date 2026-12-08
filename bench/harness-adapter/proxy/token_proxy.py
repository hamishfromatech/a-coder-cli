#!/usr/bin/env python3
"""Token-recording proxy for the A-Coder CLI harness adapter (THE-210, gate 1).

The CLI is pointed at this proxy as an OpenAI-compatible base URL
(`VLLM_BASE_URL=http://127.0.0.1:<port>/v1`). The proxy forwards each request
byte-faithfully to the real upstream and appends one JSON line per request to
a JSONL log:

  model, stream flag, message/tool counts, tool names, status, latency,
  first-token latency, prompt/completion tokens (from upstream `usage`
  when present, else estimated from SSE chunk counts and request bytes),
  and the ids the client sent.

It never stores API keys, message content, or tool arguments - only shapes
and counts. Auth headers are forwarded unchanged; the proxy holds no
credential of its own.

Usage:
  python3 token_proxy.py --port 8787 --upstream https://ollama.com/v1 \
      --log /tmp/proxy.jsonl [--inject-usage]

`--inject-usage` adds `stream_options.include_usage=true` to streaming
requests so OpenAI-compatible upstreams return exact token usage in the
final SSE chunk. The forwarded body is otherwise unchanged.
"""

from __future__ import annotations

import argparse
import http.client
import json
import os
import ssl
import sys
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

LOG_LOCK = threading.Lock()


class Config:
    upstream: str = "https://ollama.com/v1"
    log_path: str = "/tmp/token_proxy.jsonl"
    inject_usage: bool = False
    force_model: str | None = None
    auth_env: str | None = None


def now_ms() -> int:
    return int(time.time() * 1000)


def classify(body: bytes) -> dict:
    """Shape of the request: model, stream, message/tool counts. No content."""
    try:
        doc = json.loads(body)
    except Exception:
        return {"parse_error": True}
    msgs = doc.get("messages") or []
    tools = doc.get("tools") or []
    tool_names = []
    for t in tools:
        try:
            tool_names.append(t["function"]["name"])
        except Exception:
            tool_names.append("?")
    roles = {}
    for m in msgs:
        r = m.get("role", "?") if isinstance(m, dict) else "?"
        roles[r] = roles.get(r, 0) + 1
    return {
        "model": doc.get("model"),
        "stream": bool(doc.get("stream")),
        "n_messages": len(msgs),
        "roles": roles,
        "n_tools": len(tools),
        "tool_names": tool_names,
        "max_tokens": doc.get("max_tokens") or doc.get("max_completion_tokens"),
        "request_bytes": len(body),
        # ~4 bytes/token is only a fallback when upstream reports no usage.
        "prompt_tokens_est": max(1, len(body) // 4),
    }


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "token-proxy/1.0"

    # -- helpers ---------------------------------------------------------
    def log_message(self, fmt, *args):  # quieter default logging
        if os.environ.get("TOKEN_PROXY_VERBOSE"):
            sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    def _log(self, rec: dict) -> None:
        with LOG_LOCK:
            with open(Config.log_path, "a", encoding="utf-8") as fh:
                fh.write(json.dumps(rec, sort_keys=True) + "\n")

    def _upstream_conn(self):
        u = urlsplit(Config.upstream)
        if u.scheme == "https":
            ctx = ssl.create_default_context()
            return (
                http.client.HTTPSConnection(u.hostname, u.port or 443, timeout=600, context=ctx),
                u.path.rstrip("/"),
            )
        return http.client.HTTPConnection(u.hostname, u.port or 80, timeout=600), u.path.rstrip("/")

    @staticmethod
    def _join(base: str, path: str) -> str:
        # Upstream base already carries /v1 (e.g. https://ollama.com/v1); the
        # client does too. Do not send /v1/v1/... upstream.
        if base.endswith("/v1") and path.startswith("/v1"):
            path = path[3:]
        return base + path

    def _headers(self, body_len: int | None = None) -> dict:
        h = {}
        for k, v in self.headers.items():
            lk = k.lower()
            if lk in ("host", "content-length", "connection", "accept-encoding", "authorization"):
                continue
            h[k] = v
        if Config.auth_env:
            token = os.environ.get(Config.auth_env)
            if token:
                h["Authorization"] = f"Bearer {token}"
        if body_len is not None:
            h["Content-Length"] = str(body_len)
        h["Accept-Encoding"] = "identity"
        return h

    # -- verbs -----------------------------------------------------------
    def do_GET(self):
        if self.path == "/__stats":
            self._stats()
            return
        if self.path == "/__health":
            self._send_json(200, {"ok": True, "upstream": Config.upstream})
            return
        req_id = uuid.uuid4().hex[:12]
        started = now_ms()
        conn, base = self._upstream_conn()
        try:
            conn.request("GET", self._join(base, self.path), headers=self._headers())
            resp = conn.getresponse()
            body = resp.read()
            status = resp.status
        except Exception as exc:  # upstream unreachable
            self._log({"req_id": req_id, "ts": started, "method": "GET", "path": self.path,
                       "error": repr(exc)})
            self._send_json(502, {"error": "upstream_unreachable", "detail": repr(exc)})
            return
        finally:
            try:
                conn.close()
            except Exception:
                pass
        self._log({"req_id": req_id, "ts": started, "method": "GET", "path": self.path,
                   "status": status, "resp_bytes": len(body),
                   "latency_ms": now_ms() - started})
        self.send_response(status)
        self.send_header("Content-Type", resp.getheader("Content-Type", "application/json"))
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        req_id = uuid.uuid4().hex[:12]
        started = now_ms()
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else b""
        shape = classify(body)
        rec = {"req_id": req_id, "ts": started, "method": "POST", "path": self.path, **shape}

        if (Config.inject_usage and shape.get("stream")) or Config.force_model:
            try:
                doc = json.loads(body)
                if Config.inject_usage and doc.get("stream"):
                    doc["stream_options"] = {**(doc.get("stream_options") or {}), "include_usage": True}
                if Config.force_model:
                    rec["requested_model"] = doc.get("model")
                    doc["model"] = Config.force_model
                body = json.dumps(doc).encode()
            except Exception:
                pass

        conn, base = self._upstream_conn()
        try:
            conn.request("POST", self._join(base, self.path), body=body, headers=self._headers(len(body)))
            resp = conn.getresponse()
        except Exception as exc:
            rec.update({"error": repr(exc), "latency_ms": now_ms() - started})
            self._log(rec)
            self._send_json(502, {"error": "upstream_unreachable", "detail": repr(exc)})
            return

        ctype = resp.getheader("Content-Type", "application/json")
        rec["status"] = resp.status
        rec["upstream_content_type"] = ctype

        if "text/event-stream" in ctype:
            self._relay_stream(resp, rec, started)
        else:
            raw = resp.read()
            try:
                doc = json.loads(raw)
                rec["usage"] = doc.get("usage") or {}
                rec["finish_reason"] = ((doc.get("choices") or [{}])[0] or {}).get("finish_reason")
                tcs = ((doc.get("choices") or [{}])[0].get("message") or {}).get("tool_calls") or []
                rec["tool_calls"] = [((tc.get("function") or {}).get("name")) for tc in tcs]
            except Exception:
                rec["parse_error"] = True
            rec["resp_bytes"] = len(raw)
            rec["latency_ms"] = now_ms() - started
            self._log(rec)
            self.send_response(resp.status)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
        try:
            conn.close()
        except Exception:
            pass

    # -- streaming -------------------------------------------------------
    def _relay_stream(self, resp, rec: dict, started: int) -> None:
        self.send_response(resp.status)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True

        chunks = 0
        tool_names: list[str] = []
        usage = None
        first_token_ms = None
        raw_bytes = 0
        try:
            while True:
                line = resp.readline()
                if not line:
                    break
                raw_bytes += len(line)
                self.wfile.write(line)
                self.wfile.flush()
                if not line.startswith(b"data:"):
                    continue
                payload = line[5:].strip()
                if payload == b"[DONE]":
                    continue
                try:
                    doc = json.loads(payload)
                except Exception:
                    continue
                if doc.get("usage"):
                    usage = doc["usage"]
                choices = doc.get("choices") or []
                if choices:
                    delta = choices[0].get("delta") or {}
                    tcs = delta.get("tool_calls") or []
                    for tc in tcs:
                        name = (tc.get("function") or {}).get("name")
                        if name:
                            tool_names.append(name)
                    if (delta.get("content") or delta.get("reasoning_content") or tcs) and first_token_ms is None:
                        first_token_ms = now_ms() - started
                chunks += 1
        except (BrokenPipeError, ConnectionResetError):
            rec["client_disconnected"] = True
        finally:
            rec["stream_chunks"] = chunks
            rec["completion_tokens_est"] = chunks
            rec["first_token_ms"] = first_token_ms
            rec["usage"] = usage or {}
            if not usage:
                rec["usage_source"] = "estimated_from_chunks"
            rec["tool_calls"] = tool_names
            rec["resp_bytes"] = raw_bytes
            rec["latency_ms"] = now_ms() - started
            self._log(rec)

    # -- misc ------------------------------------------------------------
    def _send_json(self, status: int, doc: dict) -> None:
        raw = json.dumps(doc).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _stats(self) -> None:
        n = prompt = completion = 0
        tools = 0
        try:
            with open(Config.log_path, encoding="utf-8") as fh:
                for line in fh:
                    try:
                        r = json.loads(line)
                    except Exception:
                        continue
                    n += 1
                    u = r.get("usage") or {}
                    prompt += u.get("prompt_tokens") or 0
                    completion += u.get("completion_tokens") or 0
                    tools += len([t for t in (r.get("tool_calls") or []) if t])
        except FileNotFoundError:
            pass
        self._send_json(200, {"requests": n, "prompt_tokens": prompt,
                              "completion_tokens": completion, "tool_calls": tools})


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8787)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--upstream", default=Config.upstream)
    ap.add_argument("--log", default=Config.log_path)
    ap.add_argument("--inject-usage", action="store_true")
    ap.add_argument("--force-model", default=None,
                    help="rewrite the request's model field to this upstream model id")
    ap.add_argument("--auth-env", default=None,
                    help="env var whose value is sent as the upstream bearer token")
    args = ap.parse_args()

    Config.upstream = args.upstream.rstrip("/")
    Config.log_path = args.log
    Config.inject_usage = args.inject_usage
    Config.force_model = args.force_model
    Config.auth_env = args.auth_env
    os.makedirs(os.path.dirname(os.path.abspath(Config.log_path)) or ".", exist_ok=True)
    open(Config.log_path, "a").close()

    srv = ThreadingHTTPServer((args.host, args.port), Handler)
    print(json.dumps({"listening": f"http://{args.host}:{args.port}/v1",
                      "upstream": Config.upstream, "log": Config.log_path}), flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
