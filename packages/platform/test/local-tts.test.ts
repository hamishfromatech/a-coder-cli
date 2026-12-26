import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LocalTtsManager, pttsPythonCandidates } from "../plugins/voice/local-tts.ts";
import { DEFAULT_VOICE_SETTINGS } from "../plugins/voice/settings.ts";

const dirs: string[] = [];

afterEach(async () => {
	for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

const FAKE_BACKEND = `#!/usr/bin/env python3
import json, sys, threading
from http.server import BaseHTTPRequestHandler, HTTPServer
args = sys.argv[1:]
lang = args[args.index("--lang") + 1] if "--lang" in args else "en"
class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        if self.path == "/v1/audio/voices":
            body = json.dumps({"voices": ["default", "Easton", "Harper"]}).encode()
            self.send_response(200); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
        elif self.path == "/health":
            body = json.dumps({"ok": True, "status": "ready", "lang": lang}).encode()
            self.send_response(200); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
        else:
            self.send_response(404); self.end_headers()
    def do_POST(self):
        n = int(self.headers.get("Content-Length", "0")); body = json.loads(self.rfile.read(n))
        assert self.path == "/v1/audio/speech" and body.get("input")
        data = b"RIFF" + b"0" * 40
        self.send_response(200); self.send_header("Content-Type", "audio/wav"); self.send_header("Content-Length", str(len(data))); self.end_headers(); self.wfile.write(data)
server = HTTPServer(("127.0.0.1", 0), Handler)
print(json.dumps({"listening": True, "port": server.server_address[1]}), flush=True)
server.serve_forever()
`;

describe("local PTTS manager", () => {
	it("discovers explicit Python candidates and prefers the configured one", () => {
		const candidates = pttsPythonCandidates({ A_CODER_PTTS_PYTHON: "/custom/python", PATH: "" });
		expect(candidates[0]).toBe("/custom/python");
		expect(candidates).toContain("python3");
	});

	it("starts the loopback backend on demand and synthesizes WAV through it", async () => {
		const dir = await mkdtemp(join(tmpdir(), "acoder-local-tts-"));
		dirs.push(dir);
		const script = join(dir, "fake-ptts.py");
		await writeFile(script, FAKE_BACKEND, "utf8");
		const manager = new LocalTtsManager({ pythonCandidates: ["python3"] });
		const settings = {
			...DEFAULT_VOICE_SETTINGS,
			voiceTtsProvider: "local" as const,
			voiceTtsVoice: "Easton",
		};
		const voices = await manager.voices(script, settings);
		expect(voices).toEqual(["default", "Easton", "Harper"]);
		const audio = await manager.synthesize(script, settings, "Hello there.");
		expect(audio.mimeType).toBe("audio/wav");
		expect(Buffer.from(audio.audioBase64, "base64").subarray(0, 4).toString("utf8")).toBe("RIFF");
		await manager.dispose();
	});

	it("explains how to install ptts when the Python package is missing", async () => {
		const dir = await mkdtemp(join(tmpdir(), "acoder-local-tts-missing-"));
		dirs.push(dir);
		const script = join(dir, "missing-ptts.py");
		await writeFile(
			script,
			"import sys\nsys.stderr.write(\"ModuleNotFoundError: No module named 'ptts'\\n\")\nsys.exit(2)\n",
			"utf8",
		);
		const manager = new LocalTtsManager({ pythonCandidates: ["python3"] });
		await expect(manager.voices(script, DEFAULT_VOICE_SETTINGS)).rejects.toThrow(/uv tool install ptts/);
	});
});
