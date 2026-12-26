#!/usr/bin/env python3
"""Small on-device PTTS/Phonon text-to-speech backend for A-Coder Voice.

Starts a loopback OpenAI-compatible speech server using the `ptts` Python
package. The model loads in the background while `/health` and the voice
catalog are already available; `POST /v1/audio/speech` waits for loading and
returns WAV audio. Only the A-Coder platform server calls this process.
"""

from __future__ import annotations

import argparse
import io
import json
import os
import signal
import sys
import threading
import time
import traceback
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import urlsplit

try:
    import numpy as np
    import ptts
except Exception as exc:  # pragma: no cover - exercised through the platform manager
    sys.stderr.write(f"ptts backend unavailable: {type(exc).__name__}: {exc}\n")
    sys.exit(2)

OPENAI_VOICE_ALIASES = {"", "default", "alloy", "echo", "fable", "onyx", "nova", "shimmer"}
MAX_INPUT_CHARS = 20_000
MAX_BODY_BYTES = 2 * 1024 * 1024
LOAD_TIMEOUT_SECONDS = 180.0


class BackendState:
    def __init__(self, args: argparse.Namespace) -> None:
        self.args = args
        self.tts: Any = None
        self.ready = False
        self.error: str | None = None
        self.loading = False
        self.ready_event = threading.Event()
        self.synth_lock = threading.Lock()
        self.catalog_names = self._read_catalog()

    def _read_catalog(self) -> list[str]:
        names: set[str] = set()
        try:
            entries = ptts.catalog_voices()
        except Exception as exc:
            sys.stderr.write(f"ptts voice catalog unavailable: {type(exc).__name__}: {exc}\n")
            return []
        lang = (self.args.lang or "").strip().lower()
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            entry_lang = str(entry.get("language") or "").strip().lower()
            if lang not in ("", "none") and entry_lang not in ("", lang) and not entry_lang.startswith(lang + "-"):
                continue
            name = entry.get("name")
            if isinstance(name, str) and name.strip():
                names.add(name.strip())
        return sorted(names)

    def voices(self) -> list[str]:
        names = {"default", *self.catalog_names}
        if self.tts is not None:
            try:
                for name in self.tts.voices:
                    if isinstance(name, str) and name.strip():
                        names.add(name.strip())
            except Exception:
                pass
        return sorted(names, key=lambda name: (0 if name == "default" else 1, name.lower()))

    def load(self) -> None:
        self.loading = True
        started = time.time()
        try:
            threads = self.args.threads
            if threads is not None and threads > 0:
                ptts.set_num_threads(threads)
            kwargs: dict[str, Any] = {"lang": self.args.lang}
            if self.args.model:
                kwargs["model"] = self.args.model
            if self.args.device:
                kwargs["device"] = self.args.device
            if self.args.quant:
                kwargs["quant"] = self.args.quant
            if self.args.voice:
                kwargs["voice"] = self.args.voice
            self.tts = ptts.TTS(**kwargs)
            self.ready = True
            sys.stderr.write(f"ptts backend model loaded in {time.time() - started:.1f}s\n")
            sys.stderr.flush()
        except BaseException as exc:
            self.error = f"{type(exc).__name__}: {exc}"
            sys.stderr.write(f"ptts backend model load failed: {self.error}\n")
            sys.stderr.flush()
        finally:
            self.loading = False
            self.ready_event.set()


def encode_wav(pcm: Any, sample_rate: int) -> bytes:
    samples = np.asarray(pcm, dtype=np.float32)
    clipped = np.clip(samples, -1.0, 1.0)
    pcm16 = (clipped * 32767.0).astype("<i2")
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(sample_rate)
        wav.writeframes(pcm16.tobytes())
    return buffer.getvalue()


def error_payload(message: str, code: str = "ptts_error") -> dict[str, Any]:
    return {"error": {"message": message, "type": "server_error", "param": None, "code": code}}


def make_handler(state: BackendState) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        server_version = "A-Coder-PTTS/1.0"

        def log_message(self, fmt: str, *args: Any) -> None:
            sys.stderr.write("ptts-server: " + (fmt % args) + "\n")
            sys.stderr.flush()

        def _headers(self, status: int, content_type: str, length: int) -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(length))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()

        def _json(self, status: int, payload: Any) -> None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self._headers(status, "application/json; charset=utf-8", len(body))
            self.wfile.write(body)

        def do_GET(self) -> None:  # noqa: N802
            path = urlsplit(self.path).path
            if path == "/health":
                status = "ready" if state.ready else "error" if state.error else "loading"
                payload: dict[str, Any] = {
                    "ok": True,
                    "status": status,
                    "model": "phonon",
                    "voices": state.voices(),
                }
                if state.error:
                    payload["error"] = state.error
                if state.ready and state.tts is not None:
                    payload["sampleRate"] = state.tts.sample_rate
                self._json(200, payload)
                return
            if path == "/v1/models":
                self._json(
                    200,
                    {
                        "object": "list",
                        "data": [
                            {
                                "id": "phonon",
                                "object": "model",
                                "owned_by": "local",
                                "name": "PTTS Phonon",
                            }
                        ],
                    },
                )
                return
            if path == "/v1/audio/voices":
                self._json(200, {"voices": state.voices()})
                return
            self._json(404, error_payload("not found", "not_found"))

        def do_POST(self) -> None:  # noqa: N802
            path = urlsplit(self.path).path
            if path != "/v1/audio/speech":
                self._json(404, error_payload("not found", "not_found"))
                return
            try:
                length = int(self.headers.get("Content-Length") or "0")
                if length <= 0 or length > MAX_BODY_BYTES:
                    self._json(400, error_payload("invalid request body size", "invalid_request"))
                    return
                raw = self.rfile.read(length)
                body = json.loads(raw.decode("utf-8"))
                if not isinstance(body, dict):
                    raise ValueError("request body must be a JSON object")
                text = body.get("input")
                if not isinstance(text, str) or text.strip() == "":
                    raise ValueError("input must be a non-empty string")
                if len(text) > MAX_INPUT_CHARS:
                    raise ValueError(f"input is longer than {MAX_INPUT_CHARS} characters")
                if not state.ready_event.is_set():
                    state.ready_event.wait(LOAD_TIMEOUT_SECONDS)
                if state.error:
                    self._json(500, error_payload(f"PTTS model failed to load: {state.error}", "model_error"))
                    return
                if not state.ready or state.tts is None:
                    self._json(503, error_payload("PTTS model is still loading", "model_loading"))
                    return
                raw_voice = body.get("voice")
                selected_voice: str | None = None
                if isinstance(raw_voice, str):
                    candidate = raw_voice.strip()
                    if candidate.lower() not in OPENAI_VOICE_ALIASES:
                        selected_voice = candidate
                with state.synth_lock:
                    pcm = state.tts.synth(text, voice=selected_voice)
                    audio = encode_wav(pcm, state.tts.sample_rate)
                self._headers(200, "audio/wav", len(audio))
                self.wfile.write(audio)
            except ValueError as exc:
                self._json(400, error_payload(str(exc), "invalid_request"))
            except Exception as exc:  # pragma: no cover - runtime failures
                traceback.print_exc(file=sys.stderr)
                sys.stderr.flush()
                self._json(500, error_payload(f"{type(exc).__name__}: {exc}", "speech_failed"))

    return Handler


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="A-Coder local PTTS text-to-speech backend")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=0)
    parser.add_argument("--lang", default=os.environ.get("PTTS_LANG", "en"))
    parser.add_argument("--model", default=os.environ.get("PTTS_MODEL") or None)
    parser.add_argument("--device", default=os.environ.get("PTTS_DEVICE") or None)
    parser.add_argument("--quant", default=os.environ.get("PTTS_QUANT") or None)
    parser.add_argument("--voice", default=os.environ.get("PTTS_VOICE") or None)
    parser.add_argument("--threads", type=int, default=int(os.environ.get("PTTS_THREADS") or "0") or None)
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    state = BackendState(args)
    server = ThreadingHTTPServer((args.host, args.port), make_handler(state))
    server.daemon_threads = True
    actual_port = server.server_address[1]
    loader = threading.Thread(target=state.load, name="ptts-model-loader", daemon=True)
    loader.start()

    def stop(_signum: int, _frame: Any) -> None:
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    print(json.dumps({"listening": True, "port": actual_port, "host": args.host}), flush=True)
    try:
        server.serve_forever(poll_interval=0.25)
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
