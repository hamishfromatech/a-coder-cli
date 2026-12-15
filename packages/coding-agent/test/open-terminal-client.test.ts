import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	OpenTerminalClient,
	OpenTerminalError,
	readOpenTerminalApiKey,
	resolveOpenTerminalSettings,
} from "../src/core/open-terminal/client.ts";

function jsonResponse(value: unknown, status = 200): Response {
	return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("resolveOpenTerminalSettings", () => {
	const savedUrl = process.env.OPEN_TERMINAL_URL;
	afterEach(() => {
		if (savedUrl === undefined) delete process.env.OPEN_TERMINAL_URL;
		else process.env.OPEN_TERMINAL_URL = savedUrl;
	});

	it("is enabled only with a URL", () => {
		expect(resolveOpenTerminalSettings(undefined).enabled).toBe(false);
		expect(resolveOpenTerminalSettings({ enabled: true }).enabled).toBe(false);
		expect(resolveOpenTerminalSettings({ enabled: true, url: "http://x:8000/" })).toMatchObject({
			enabled: true,
			url: "http://x:8000",
		});
		// Env URL is a headless override and still requires the setting to be on.
		process.env.OPEN_TERMINAL_URL = "http://127.0.0.1:9000";
		expect(resolveOpenTerminalSettings({ enabled: false }).enabled).toBe(false);
		expect(resolveOpenTerminalSettings({ enabled: true })).toMatchObject({
			enabled: true,
			url: "http://127.0.0.1:9000",
		});
	});
});

describe("OpenTerminalClient", () => {
	it("sends the bearer key and session id, and parses JSON", async () => {
		const fetchMock = vi.fn(async () => jsonResponse({ features: { terminal: true } }));
		vi.stubGlobal("fetch", fetchMock);
		const client = new OpenTerminalClient({
			baseUrl: "http://127.0.0.1:8000/",
			apiKey: "secret",
			sessionId: "session-1",
		});

		await expect(client.config()).resolves.toEqual({ features: { terminal: true } });
		const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe("http://127.0.0.1:8000/api/config");
		const headers = new Headers(init.headers);
		expect(headers.get("authorization")).toBe("Bearer secret");
		expect(headers.get("x-session-id")).toBe("session-1");
	});

	it("applies the workspace cwd once per client", async () => {
		const fetchMock = vi.fn(async (input: string | URL | Request) => {
			const url = String(input);
			if (url.endsWith("/files/cwd")) return jsonResponse({ cwd: "/work" });
			return jsonResponse({ dir: "/work", writable: true, entries: [] });
		});
		vi.stubGlobal("fetch", fetchMock);
		const client = new OpenTerminalClient({
			baseUrl: "http://localhost:8000",
			sessionId: "s",
			workspace: "/work",
		});

		await client.listFiles(".");
		await client.listFiles(".");
		const cwdCalls = (fetchMock.mock.calls as unknown as Array<[string, RequestInit]>).filter(
			([url, init]) => url.endsWith("/files/cwd") && init.method === "POST",
		);
		expect(cwdCalls).toHaveLength(1);
	});

	it("surfaces FastAPI detail and status", async () => {
		vi.stubGlobal("fetch", async () => jsonResponse({ detail: "File not found" }, 404));
		const client = new OpenTerminalClient({ baseUrl: "http://localhost:8000", sessionId: "s" });
		await expect(client.readFile("missing.ts")).rejects.toMatchObject({
			name: "OpenTerminalError",
			message: "File not found",
			status: 404,
		});
		await expect(client.readFile("missing.ts")).rejects.toBeInstanceOf(OpenTerminalError);
	});

	it("returns image content for an image response and text otherwise", async () => {
		const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
		vi.stubGlobal("fetch", async (input: string | URL | Request) => {
			if (String(input).includes("image")) {
				return new Response(png, { status: 200, headers: { "content-type": "image/png" } });
			}
			return new Response("const a = 1;\n", {
				status: 200,
				headers: { "content-type": "text/plain; charset=utf-8" },
			});
		});
		const client = new OpenTerminalClient({ baseUrl: "http://localhost:8000", sessionId: "s" });

		await expect(client.readFile("image.png")).resolves.toMatchObject({ kind: "image", mimeType: "image/png" });
		const text = await client.readFile("a.ts");
		expect(text).toMatchObject({ kind: "text", text: "const a = 1;\n" });
	});

	it("unwraps the text-file JSON envelope instead of reading it as file content", async () => {
		vi.stubGlobal(
			"fetch",
			async () =>
				new Response(JSON.stringify({ path: "/home/user/a.ts", content: "const a = 1;\n", total_lines: 1 }), {
					status: 200,
					headers: { "content-type": "application/json" },
				}),
		);
		const client = new OpenTerminalClient({ baseUrl: "http://localhost:8000", sessionId: "s" });
		await expect(client.readFile("a.ts")).resolves.toEqual({ kind: "text", text: "const a = 1;\n", totalLines: 1 });
	});

	it("posts command options and clamps the wait", async () => {
		const fetchMock = vi.fn(async () =>
			jsonResponse({
				id: "p1",
				command: "ls",
				cwd: "/home/user",
				status: "done",
				exit_code: 0,
				output: [{ type: "stdout", data: "a\n" }],
				next_offset: 1,
				truncated: false,
			}),
		);
		vi.stubGlobal("fetch", fetchMock);
		const client = new OpenTerminalClient({ baseUrl: "http://localhost:8000", sessionId: "s" });

		const result = await client.execute({ command: "ls", waitSeconds: 999 });
		expect(result.next_offset).toBe(1);
		const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toContain("wait=300");
		expect(JSON.parse(String(init.body))).toEqual({ command: "ls" });
	});
});

describe("readOpenTerminalApiKey", () => {
	it("prefers the environment and falls back to the key file", () => {
		const dir = mkdtempSync(join(tmpdir(), "open-terminal-key-"));
		const saved = process.env.OPEN_TERMINAL_API_KEY;
		try {
			writeFileSync(join(dir, "open-terminal.json"), JSON.stringify({ apiKey: "file-key" }));
			chmodSync(join(dir, "open-terminal.json"), 0o600);
			delete process.env.OPEN_TERMINAL_API_KEY;
			expect(readOpenTerminalApiKey(dir)).toEqual({ apiKey: "file-key", source: "file" });
			process.env.OPEN_TERMINAL_API_KEY = "env-key";
			expect(readOpenTerminalApiKey(dir)).toEqual({ apiKey: "env-key", source: "env" });
		} finally {
			if (saved === undefined) delete process.env.OPEN_TERMINAL_API_KEY;
			else process.env.OPEN_TERMINAL_API_KEY = saved;
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
