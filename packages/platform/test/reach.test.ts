import { mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	CloudflareReach,
	LocalReach,
	type PlatformServer,
	type ReachChild,
	ReachManager,
	type ReachRuntime,
	type RunOptions,
	type RunResult,
	requestServer,
	type SpawnOptions,
	startPlatform,
	TailscaleReach,
} from "../src/index.ts";

type RunCall = {
	readonly command: string;
	readonly args: readonly string[];
	readonly env?: Readonly<Record<string, string | undefined>>;
};

class FakeChild implements ReachChild {
	exited = false;
	killed = false;
	readonly lineListeners: ((line: string, stream: "stdout" | "stderr") => void)[] = [];
	readonly exitListeners: ((code: number | null, signal: string | null) => void)[] = [];

	onLine(listener: (line: string, stream: "stdout" | "stderr") => void): void {
		this.lineListeners.push(listener);
	}

	onExit(listener: (code: number | null, signal: string | null) => void): void {
		this.exitListeners.push(listener);
	}

	emitLine(line: string, stream: "stdout" | "stderr" = "stderr"): void {
		if (this.exited) return;
		for (const listener of this.lineListeners) listener(line, stream);
	}

	exit(code: number | null = 0, signal: string | null = null): void {
		if (this.exited) return;
		this.exited = true;
		for (const listener of this.exitListeners) listener(code, signal);
	}

	kill(): void {
		this.killed = true;
		this.exit(0, "SIGTERM");
	}
}

class FakeRuntime implements ReachRuntime {
	readonly env: Readonly<Record<string, string | undefined>> = {};
	readonly runs: RunCall[] = [];
	readonly spawns: {
		readonly command: string;
		readonly args: readonly string[];
		readonly options?: SpawnOptions;
		readonly child: FakeChild;
	}[] = [];
	runImpl: (command: string, args: readonly string[]) => Promise<RunResult> = async () => ({
		code: 127,
		stdout: "",
		stderr: "not found",
	});
	spawnImpl: (command: string, args: readonly string[]) => FakeChild = () => new FakeChild();

	async run(command: string, args: readonly string[], options?: RunOptions): Promise<RunResult> {
		this.runs.push({ command, args: [...args], ...(options?.env === undefined ? {} : { env: options.env }) });
		return this.runImpl(command, args);
	}

	spawn(command: string, args: readonly string[], options?: SpawnOptions): ReachChild {
		const child = this.spawnImpl(command, args);
		this.spawns.push({ command, args: [...args], ...(options === undefined ? {} : { options }), child });
		return child;
	}
}

function ok(stdout = ""): RunResult {
	return { code: 0, stdout, stderr: "" };
}

function failed(stderr = "not found"): RunResult {
	return { code: 127, stdout: "", stderr };
}

async function hostHealth(port: number, host: string): Promise<{ status: number; body: string }> {
	return new Promise((resolve, reject) => {
		const request = httpRequest({ host: "127.0.0.1", port, path: "/health", headers: { host } }, (response) => {
			let body = "";
			response.setEncoding("utf8");
			response.on("data", (chunk: string) => {
				body += chunk;
			});
			response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
		});
		request.on("error", reject);
		request.end();
	});
}

const platforms: PlatformServer[] = [];

afterEach(async () => {
	for (const platform of platforms.splice(0)) await platform.close();
});

describe("Tailscale reach", () => {
	it("reports the tailnet hostname and starts/stops tailscale serve", async () => {
		const runtime = new FakeRuntime();
		runtime.runImpl = async (command, args) => {
			if (command === "tailscale" && args.join(" ") === "status --json") {
				return ok(JSON.stringify({ BackendState: "Running", Self: { DNSName: "studio.tail1234.ts.net." } }));
			}
			if (command === "tailscale") return ok();
			return failed();
		};
		const provider = new TailscaleReach(runtime);
		const before = await provider.status();
		expect(before).toMatchObject({
			id: "tailscale",
			available: true,
			active: false,
			allowedHosts: [],
		});

		const active = await provider.start({ localUrl: "http://127.0.0.1:4310", port: 4310 });
		expect(active).toMatchObject({
			active: true,
			baseUrl: "https://studio.tail1234.ts.net",
			allowedHosts: ["studio.tail1234.ts.net"],
		});
		expect(runtime.runs.some((call) => call.args.join(" ") === "serve --bg --https=443 http://127.0.0.1:4310")).toBe(
			true,
		);

		const funnel = await provider.start({ localUrl: "http://127.0.0.1:4310", port: 4310, mode: "funnel" });
		expect(funnel.active).toBe(true);
		expect(runtime.runs.some((call) => call.args.join(" ") === "funnel --bg --https=443 http://127.0.0.1:4310")).toBe(
			true,
		);

		const stopped = await provider.stop();
		expect(stopped.active).toBe(false);
		expect(stopped.allowedHosts).toEqual([]);
		expect(runtime.runs.some((call) => call.args.join(" ") === "funnel --https=443 off")).toBe(true);
	});

	it("explains how to install or connect Tailscale when unavailable", async () => {
		const runtime = new FakeRuntime();
		const provider = new TailscaleReach(runtime);
		const status = await provider.status();
		expect(status.available).toBe(false);
		expect(status.hint).toContain("Install Tailscale");
		await expect(provider.start({ localUrl: "http://127.0.0.1:4310", port: 4310 })).rejects.toThrow(
			/Install Tailscale/,
		);
	});
});

describe("Cloudflare Tunnel reach", () => {
	it("starts a quick tunnel, reads its URL and allows its host", async () => {
		const runtime = new FakeRuntime();
		runtime.runImpl = async (_command, args) =>
			args[0] === "--version" ? ok("cloudflared version 2026.10.6 (built 2026-10-29)\n") : failed();
		runtime.spawnImpl = () => {
			const child = new FakeChild();
			queueMicrotask(() => {
				child.emitLine("INF |  https://blue-fox.trycloudflare.com  |", "stderr");
			});
			return child;
		};
		const provider = new CloudflareReach(runtime);
		const before = await provider.status();
		expect(before.available).toBe(true);
		expect(before.active).toBe(false);

		const status = await provider.start({ localUrl: "http://127.0.0.1:4310", port: 4310, quick: true });
		expect(status).toMatchObject({
			active: true,
			baseUrl: "https://blue-fox.trycloudflare.com",
			allowedHosts: ["blue-fox.trycloudflare.com"],
		});
		expect(runtime.spawns[0]!.args).toEqual(["tunnel", "--no-autoupdate", "--url", "http://127.0.0.1:4310"]);

		const stopped = await provider.stop();
		expect(stopped.active).toBe(false);
		expect(runtime.spawns[0]!.child.killed).toBe(true);
	});

	it("runs a named tunnel with the token in the environment, never in argv", async () => {
		const runtime = new FakeRuntime();
		runtime.runImpl = async (_command, args) =>
			args[0] === "--version" ? ok("cloudflared version 2026.10.6\n") : failed();
		runtime.spawnImpl = () => {
			const child = new FakeChild();
			queueMicrotask(() => child.emitLine("INF Registered tunnel connection connIndex=0", "stderr"));
			return child;
		};
		const provider = new CloudflareReach(runtime);
		const status = await provider.start({
			localUrl: "http://127.0.0.1:4310",
			port: 4310,
			token: "super-secret-token",
			hostname: "https://coder.example.com/path",
		});
		expect(status).toMatchObject({
			active: true,
			baseUrl: "https://coder.example.com",
			allowedHosts: ["coder.example.com"],
		});
		const spawn = runtime.spawns[0]!;
		expect(spawn.args).toEqual(["tunnel", "--no-autoupdate", "run"]);
		expect(spawn.args.join(" ")).not.toContain("super-secret-token");
		expect(spawn.options?.env?.TUNNEL_TOKEN).toBe("super-secret-token");
		await provider.stop();
	});
});

describe("Reach manager and platform integration", () => {
	it("updates the HTTP host allowlist when a tunnel becomes active and takes it back when it closes", async () => {
		const dataDir = await mkdtemp(join(tmpdir(), "acoder-reach-test-"));
		const runtime = new FakeRuntime();
		runtime.runImpl = async (command, args) => {
			if (command === "cloudflared" && args[0] === "--version") return ok("cloudflared version 2026.10.6\n");
			if (command === "tailscale") return failed();
			return failed();
		};
		runtime.spawnImpl = () => {
			const child = new FakeChild();
			queueMicrotask(() => child.emitLine("INF | https://amber-otter.trycloudflare.com |", "stderr"));
			return child;
		};
		const platform = await startPlatform({
			dataDir,
			configDir: join(dataDir, "config"),
			port: 0,
			reach: { runtime },
		});
		platforms.push(platform);
		expect(platform.reach).toBeDefined();

		const before = await hostHealth(platform.info.port, "amber-otter.trycloudflare.com");
		expect(before.status).not.toBe(200);

		const enabled = await requestServer(dataDir, { command: "reach on", provider: "cloudflare", quick: true });
		expect(enabled.ok).toBe(true);
		expect(enabled.reach).toMatchObject({
			active: true,
			baseUrl: "https://amber-otter.trycloudflare.com",
			allowedHosts: ["amber-otter.trycloudflare.com"],
		});
		const during = await hostHealth(platform.info.port, "amber-otter.trycloudflare.com");
		expect(during.status).toBe(200);
		expect(JSON.parse(during.body)).toEqual({ ok: true, service: "a-coder-platform" });

		const disabled = await requestServer(dataDir, { command: "reach off", provider: "cloudflare" });
		expect(disabled.ok).toBe(true);
		const after = await hostHealth(platform.info.port, "amber-otter.trycloudflare.com");
		expect(after.status).not.toBe(200);

		const statuses = await requestServer(dataDir, { command: "reach status" });
		expect(statuses.ok).toBe(true);
		const ids = (statuses.reach as { readonly id: string }[]).map((status) => status.id);
		expect(ids).toEqual(["local", "tailscale", "cloudflare"]);

		await platform.close();
		await rm(dataDir, { recursive: true, force: true });
	}, 120_000);

	it("composes providers and reports allowed hosts only for active ones", async () => {
		const runtime = new FakeRuntime();
		runtime.runImpl = async (command, args) => {
			if (command === "tailscale" && args.join(" ") === "status --json") {
				return ok(JSON.stringify({ BackendState: "Running", Self: { DNSName: "box.tailnet.ts.net." } }));
			}
			if (command === "tailscale") return ok();
			return failed();
		};
		const manager = new ReachManager({
			localUrl: "http://127.0.0.1:4310",
			port: 4310,
			providers: [new LocalReach("http://127.0.0.1:4310"), new TailscaleReach(runtime)],
		});
		expect(await manager.allowedHosts()).toEqual([]);
		const status = await manager.enable("tailscale");
		expect(status.active).toBe(true);
		expect(await manager.allowedHosts()).toEqual(["box.tailnet.ts.net"]);
		await manager.disable("tailscale");
		expect(await manager.allowedHosts()).toEqual([]);
		await manager.close();
	});
});
