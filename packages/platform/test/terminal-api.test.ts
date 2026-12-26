import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type PlatformServer, platformFetch, startPlatform } from "../src/index.ts";

const platforms: PlatformServer[] = [];
const servers: Server[] = [];
const previousEnv = {
	agentDir: process.env.A_CODER_CLI_CODING_AGENT_DIR,
	docker: process.env.A_CODER_DOCKER,
};

afterEach(async () => {
	for (const platform of platforms.splice(0)) await platform.close();
	for (const server of servers.splice(0)) await new Promise<void>((resolve) => server.close(() => resolve()));
	if (previousEnv.agentDir === undefined) delete process.env.A_CODER_CLI_CODING_AGENT_DIR;
	else process.env.A_CODER_CLI_CODING_AGENT_DIR = previousEnv.agentDir;
	if (previousEnv.docker === undefined) delete process.env.A_CODER_DOCKER;
	else process.env.A_CODER_DOCKER = previousEnv.docker;
});

async function jsonFetch<T>(platform: PlatformServer, path: string, method: string, body?: unknown): Promise<T> {
	const response = await platformFetch(platform, path, {
		method,
		...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
	});
	const text = await response.text();
	if (response.status >= 400) throw new Error(`${response.status}: ${text}`);
	return (text === "" ? null : JSON.parse(text)) as T;
}

describe("terminal plugin API", () => {
	it("saves Open Terminal settings, probes a server and reports Docker status", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-terminal-api-"));
		const agentDir = join(base, "agent");
		await mkdir(agentDir, { recursive: true });
		process.env.A_CODER_CLI_CODING_AGENT_DIR = agentDir;
		const stub = createServer((request, response) => {
			if (request.url === "/health") {
				response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ status: "ok" }));
				return;
			}
			if (request.url === "/api/config") {
				response.writeHead(200, { "content-type": "application/json" }).end(
					JSON.stringify({
						features: {
							terminal: true,
							notebooks: false,
							system: false,
							git: true,
							events: false,
							agents: false,
							browser: false,
							desktop: false,
						},
					}),
				);
				return;
			}
			response.writeHead(404).end();
		});
		servers.push(stub);
		await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()));
		const address = stub.address();
		if (address === null || typeof address === "string") throw new Error("no stub port");
		const url = `http://127.0.0.1:${address.port}`;

		const platform = await startPlatform({
			dataDir: join(base, "data"),
			configDir: join(base, "config"),
			port: 0,
			reach: false,
			cron: false,
		});
		platforms.push(platform);

		const initial = await jsonFetch<{ configured: boolean; connected: boolean }>(
			platform,
			"/api/terminal/open/status",
			"GET",
		);
		expect(initial).toMatchObject({ configured: false, connected: false });

		const tested = await jsonFetch<{ connected: boolean; features: { terminal: boolean } }>(
			platform,
			"/api/terminal/open/test",
			"POST",
			{ url, apiKey: "test-key-1234567890" },
		);
		expect(tested.connected).toBe(true);
		expect(tested.features.terminal).toBe(true);

		const saved = await jsonFetch<{ configured: boolean; enabled: boolean; connected: boolean; hasApiKey: boolean }>(
			platform,
			"/api/terminal/open/settings",
			"POST",
			{ url, workspace: "/workspace", apiKey: "test-key-1234567890", enabled: true },
		);
		expect(saved).toMatchObject({ configured: true, enabled: true, connected: true, hasApiKey: true });
		const settings = JSON.parse(await readFile(join(agentDir, "settings.json"), "utf8"));
		expect(settings.openTerminal).toEqual({ enabled: true, url, workspace: "/workspace" });
		const key = JSON.parse(await readFile(join(agentDir, "open-terminal.json"), "utf8"));
		expect(key.apiKey).toBe("test-key-1234567890");

		// A fake docker CLI exercises status/logs/action without touching a real daemon.
		const docker = join(base, "fake-docker");
		await writeFile(
			docker,
			`#!/bin/sh
case "$1" in
  --version) echo "Docker version 27.0.0"; exit 0 ;;
  version) echo "27.0.0"; exit 0 ;;
  inspect) echo "/a-coder-open-terminal|ghcr.io/open-webui/open-terminal:latest|true|running"; exit 0 ;;
  port) echo "127.0.0.1:18080"; exit 0 ;;
  logs) echo "sandbox logs"; exit 0 ;;
  start|stop|rm) echo ok; exit 0 ;;
esac
exit 0
`,
		);
		await chmod(docker, 0o755);
		process.env.A_CODER_DOCKER = docker;
		const dockerStatus = await jsonFetch<{
			dockerInstalled: boolean;
			daemonRunning: boolean;
			container: { name: string; port: number; running: boolean };
		}>(platform, "/api/terminal/docker/status", "GET");
		expect(dockerStatus).toMatchObject({
			dockerInstalled: true,
			daemonRunning: true,
			container: { name: "a-coder-open-terminal", port: 18080, running: true },
		});
		const logs = await jsonFetch<{ logs: string }>(platform, "/api/terminal/docker/logs?tail=5", "GET");
		expect(logs.logs).toBe("sandbox logs");
		await jsonFetch(platform, "/api/terminal/docker/action", "POST", { action: "stop" });
		await rm(base, { recursive: true, force: true });
	}, 120_000);
});
