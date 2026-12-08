#!/usr/bin/env python3
"""Deterministic fake upstream for testing token_proxy.py without a model call.

Speaks just enough OpenAI chat-completions to exercise both the streaming and
non-streaming paths, including a tool call and a usage block.
"""

from __future__ import annotations

import argparse
import json
import time
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def do_GET(self):
        sys.stderr.write("GET %s\n" % self.path); sys.stderr.flush()
        body = json.dumps({"data": [{"id": "fake-model", "object": "model"}], "object": "list"}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        sys.stderr.write("POST %s\n" % self.path); sys.stderr.flush()
        n = int(self.headers.get("Content-Length") or 0)
        doc = json.loads(self.rfile.read(n) or b"{}")
        if not doc.get("stream"):
            body = json.dumps({
                "id": "cmpl-fake", "object": "chat.completion", "created": int(time.time()),
                "model": doc.get("model", "fake-model"),
                "choices": [{"index": 0, "finish_reason": "tool_calls",
                             "message": {"role": "assistant", "content": None,
                                         "tool_calls": [{"id": "call_1", "type": "function",
                                                         "function": {"name": "bash",
                                                                      "arguments": "{\"command\":\"echo hi\"}"}}]}}],
                "usage": {"prompt_tokens": 4321, "completion_tokens": 17, "total_tokens": 4338},
            }).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True
        model = doc.get("model", "fake-model")

        def send(obj):
            self.wfile.write(b"data: " + json.dumps(obj).encode() + b"\n\n")
            self.wfile.flush()

        send({"id": "c1", "object": "chat.completion.chunk", "model": model,
              "choices": [{"index": 0, "delta": {"role": "assistant"}}]})
        send({"id": "c1", "object": "chat.completion.chunk", "model": model,
              "choices": [{"index": 0, "delta": {"tool_calls": [
                  {"index": 0, "id": "call_1", "type": "function",
                   "function": {"name": "read", "arguments": "{\"path\":\"a\"}"}}]}}]})
        for _ in range(7):
            send({"id": "c1", "object": "chat.completion.chunk", "model": model,
                  "choices": [{"index": 0, "delta": {"content": "x"}}]})
        if (doc.get("stream_options") or {}).get("include_usage"):
            send({"id": "c1", "object": "chat.completion.chunk", "model": model, "choices": [],
                  "usage": {"prompt_tokens": 4321, "completion_tokens": 9, "total_tokens": 4330}})
        self.wfile.write(b"data: [DONE]\n\n")
        self.wfile.flush()


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8799)
    a = ap.parse_args()
    print(json.dumps({"fake_upstream": a.port}), flush=True)
    ThreadingHTTPServer(("127.0.0.1", a.port), H).serve_forever()
