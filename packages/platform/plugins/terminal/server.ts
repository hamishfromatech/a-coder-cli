// The Terminal plugin's server facet: Open Terminal configuration/probe routes and the local Docker container
// lifecycle (status/setup/start/stop/remove/logs/install) moved out of the Tauri shell.

import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { defineFacet, type JsonValue } from "@earendil-works/a-coder-platform/v1";
import { Http, type HttpRoute, type HttpResponse } from "@earendil-works/a-coder-platform/v1/server";
import {
	getAgentDir,
	OpenTerminalClient,
	type OpenTerminalFeatures,
	type OpenTerminalSettings,
	readOpenTerminalApiKey,
	resolveOpenTerminalSettings,
	writeOpenTerminalApiKey,
} from "@earendil-works/pi-coding-agent/open-terminal";

const execFileAsync = promisify(execFile);
const CONTAINER_NAME = "a-coder-open-terminal";
const VOLUME_NAME = "a-coder-open-terminal";
const DEFAULT_IMAGE = "ghcr.io/open-webui/open-terminal:latest";
const CONTAINER_PORT = 8000;
const DOCKER_DOCS = "https://docs.docker.com/engine/install/";

type DockerStatus = {
	readonly dockerInstalled: boolean;
	readonly daemonRunning: boolean;
	readonly version?: string;
	readonly container?: {
		readonly name: string;
		readonly image: string;
		readonly running: boolean;
		readonly status: string;
		readonly port?: number;
	};
};

type OpenTerminalStatus = {
	readonly configured: boolean;
	readonly enabled: boolean;
	readonly connected: boolean;
	readonly url?: string;
	readonly workspace?: string;
	readonly hasApiKey: boolean;
	readonly features?: OpenTerminalFeatures;
	readonly error?: string;
};

function route(
	handler: (request: Parameters<HttpRoute>[0], ctx: Parameters<HttpRoute>[1]) => Promise<HttpResponse>,
): HttpRoute {
	return async (request, ctx) => {
		try {
			return await handler(request, ctx);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return { kind: "error", status: message === "denied" ? 403 : 400, message };
		}
	};
}

function bodyObject(value: unknown): Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		throw new Error("expected a JSON object");
	}
	return value as Record<string, unknown>;
}

function optionalString(body: Record<string, unknown>, key: string): string | undefined {
	const value = body[key];
	if (value === undefined) return undefined;
	if (typeof value !== "string") throw new Error(`${key} must be a string`);
	return value;
}

function optionalBoolean(body: Record<string, unknown>, key: string): boolean | undefined {
	const value = body[key];
	if (value === undefined) return undefined;
	if (typeof value !== "boolean") throw new Error(`${key} must be a boolean`);
	return value;
}

async function readSettingsFile(agentDir: string): Promise<Record<string, unknown>> {
	const path = join(agentDir, "settings.json");
	try {
		const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
		if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
			return parsed as Record<string, unknown>;
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
	}
	return {};
}

async function readOpenTerminalSettings(agentDir: string): Promise<OpenTerminalSettings> {
	const settings = await readSettingsFile(agentDir);
	const raw = settings.openTerminal;
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return {};
	return raw as OpenTerminalSettings;
}

async function writeOpenTerminalSettings(
	agentDir: string,
	patch: OpenTerminalSettings,
	clearApiKey = false,
	apiKey?: string,
): Promise<OpenTerminalSettings> {
	if (apiKey !== undefined || clearApiKey) {
		writeOpenTerminalApiKey(agentDir, clearApiKey ? null : (apiKey ?? null));
	}
	const path = join(agentDir, "settings.json");
	const settings = await readSettingsFile(agentDir);
	const current = (settings.openTerminal as OpenTerminalSettings | undefined) ?? {};
	const next: OpenTerminalSettings = { ...current };
	if (patch.enabled !== undefined) next.enabled = patch.enabled;
	if (patch.url !== undefined) {
		const url = patch.url.trim().replace(/\/+$/, "");
		if (url) next.url = url;
		else delete next.url;
	}
	if (patch.workspace !== undefined) {
		const workspace = patch.workspace.trim();
		if (workspace) next.workspace = workspace;
		else delete next.workspace;
	}
	settings.openTerminal = next;
	await mkdir(dirname(path), { recursive: true, mode: 0o700 });
	const temp = `${path}.${process.pid}.tmp`;
	await writeFile(temp, `${JSON.stringify(settings, null, "\t")}\n`, { mode: 0o600 });
	await rename(temp, path);
	return next;
}

async function openTerminalStatus(options: {
	url?: string;
	apiKey?: string;
	workspace?: string;
	enabled?: boolean;
	hasApiKey: boolean;
}): Promise<OpenTerminalStatus> {
	const configured = Boolean(options.url);
	const base = {
		configured,
		enabled: configured && options.enabled === true,
		...(options.url ? { url: options.url } : {}),
		...(options.workspace ? { workspace: options.workspace } : {}),
		hasApiKey: options.hasApiKey,
	};
	if (!configured || !options.url) return { ...base, connected: false, error: "No Open Terminal URL configured." };
	const client = new OpenTerminalClient({
		baseUrl: options.url,
		apiKey: options.apiKey,
		sessionId: "status",
		timeoutMs: 5_000,
	});
	try {
		await client.health();
		const config = await client.config();
		return { ...base, connected: true, features: config.features };
	} catch (error) {
		return { ...base, connected: false, error: error instanceof Error ? error.message : String(error) };
	}
}

async function statusForSettings(settings: OpenTerminalSettings): Promise<OpenTerminalStatus> {
	const resolved = resolveOpenTerminalSettings(settings);
	const key = readOpenTerminalApiKey(getAgentDir());
	return await openTerminalStatus({
		url: resolved.url,
		workspace: resolved.workspace,
		enabled: resolved.enabled,
		apiKey: key.apiKey,
		hasApiKey: Boolean(key.apiKey),
	});
}

function validateUrl(rawUrl: string): void {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		throw new Error("url must be a full http(s) URL, e.g. http://127.0.0.1:8000");
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new Error("url must start with http:// or https://");
	}
}

function dockerProgram(): string {
	const custom = process.env.A_CODER_DOCKER?.trim();
	if (custom) return custom;
	if (process.platform === "darwin") {
		const bundled = "/Applications/Docker.app/Contents/Resources/bin/docker";
		if (existsSync(bundled)) return bundled;
	}
	if (process.platform === "win32") {
		const programFiles = process.env.ProgramFiles ?? "C:\\Program Files";
		const candidate = join(programFiles, "Docker", "Docker", "resources", "bin", "docker.exe");
		if (existsSync(candidate)) return candidate;
	}
	return "docker";
}

async function runDocker(args: readonly string[]): Promise<string> {
	try {
		const { stdout } = await execFileAsync(dockerProgram(), [...args], {
			timeout: 60_000,
			maxBuffer: 8 * 1024 * 1024,
			env: { ...process.env, DOCKER_CLI_HINTS: "false" },
		});
		return stdout.trim();
	} catch (error) {
		const record = error as { readonly stderr?: string; readonly stdout?: string; readonly message?: string };
		const stderr = (record.stderr ?? "").trim();
		const stdout = (record.stdout ?? "").trim();
		throw new Error(stderr !== "" ? stderr : stdout !== "" ? stdout : (record.message ?? "docker command failed"));
	}
}

function validateContainerName(name: string): void {
	if (name === "" || name.length > 63 || !/^[A-Za-z0-9._-]+$/.test(name)) {
		throw new Error("Container name must be 1-63 letters, digits, dots, dashes or underscores");
	}
}

function validateImage(image: string): void {
	if (image === "" || image.startsWith("-") || image.length > 200) throw new Error("Invalid image reference");
	if (image.startsWith("ghcr.io/open-webui/open-terminal:")) {
		const tag = image.slice("ghcr.io/open-webui/open-terminal:".length);
		if (tag === "" || !/^[A-Za-z0-9._-]+$/.test(tag)) throw new Error("Invalid Open Terminal image tag");
	}
}

function validateApiKey(key: string): void {
	if (key.length < 16 || key.length > 128 || !/^[A-Za-z0-9_-]+$/.test(key)) {
		throw new Error("API key must be 16-128 letters, digits, dashes or underscores");
	}
}

async function freeLocalPort(): Promise<number> {
	return await new Promise((resolve, reject) => {
		const server = createServer();
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			if (address === null || typeof address === "string") {
				server.close();
				reject(new Error("No free TCP port"));
				return;
			}
			const port = address.port;
			server.close(() => resolve(port));
		});
	});
}

async function containerInfo(name: string): Promise<DockerStatus["container"]> {
	let raw: string;
	try {
		raw = await runDocker(["inspect", "--format", "{{.Name}}|{{.Config.Image}}|{{.State.Running}}|{{.State.Status}}", name]);
	} catch {
		return undefined;
	}
	const [rawName, image, running, status] = raw.split("|");
	if (rawName === undefined || image === undefined || running === undefined || status === undefined) return undefined;
	const port = await runDocker(["port", rawName.replace(/^\//, ""), "8000/tcp"])
		.then((mapping) => {
			const line = mapping.split("\n")[0] ?? "";
			const value = Number.parseInt(line.slice(line.lastIndexOf(":") + 1).trim(), 10);
			return Number.isFinite(value) ? value : undefined;
		})
		.catch(() => undefined);
	return {
		name: rawName.replace(/^\//, ""),
		image,
		running: running === "true",
		status,
		...(port === undefined ? {} : { port }),
	};
}

async function dockerStatus(name?: string): Promise<DockerStatus> {
	const containerName = name ?? CONTAINER_NAME;
	const version = await runDocker(["version", "--format", "{{.Server.Version}}"]).catch(() => undefined);
	const daemonRunning = version !== undefined;
	let dockerInstalled = false;
	try {
		await execFileAsync(dockerProgram(), ["--version"], { timeout: 10_000 });
		dockerInstalled = true;
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		dockerInstalled = code !== "ENOENT";
	}
	return {
		dockerInstalled,
		daemonRunning,
		...(version === undefined || version === "" ? {} : { version }),
		...(dockerInstalled && daemonRunning ? { container: await containerInfo(containerName) } : {}),
	};
}

function installDocker(): string {
	if (process.platform === "darwin") {
		spawn("brew", ["install", "--cask", "docker"], { detached: true, stdio: "ignore" }).unref();
		spawn("open", ["-a", "Docker"], { detached: true, stdio: "ignore" }).unref();
		return "Installing Docker Desktop with Homebrew. Approve any system prompt, then wait for Docker to start.";
	}
	if (process.platform === "win32") {
		spawn("winget", ["install", "-e", "--id", "Docker.DockerDesktop"], { detached: true, stdio: "ignore" }).unref();
		return "Installing Docker Desktop with winget. Approve any system prompt, then wait for Docker to start.";
	}
	throw new Error(`Install Docker Engine from the official docs, then come back here: ${DOCKER_DOCS}`);
}

export default defineFacet((_host, self) => {
	self.contribute(Http, {
		routes: {
			"GET /api/terminal/open/status": route(async () => {
				const status = await statusForSettings(await readOpenTerminalSettings(getAgentDir()));
				return { kind: "json", value: status as unknown as JsonValue };
			}),
			"POST /api/terminal/open/test": route(async (request) => {
				const body = bodyObject(await request.json());
				const rawUrl = (optionalString(body, "url") ?? "").trim().replace(/\/+$/, "");
				if (rawUrl === "") throw new Error("url is required");
				validateUrl(rawUrl);
				const supplied = optionalString(body, "apiKey")?.trim();
				const key = supplied !== undefined && supplied !== "" ? supplied : readOpenTerminalApiKey(getAgentDir()).apiKey;
				const settings = await readOpenTerminalSettings(getAgentDir());
				const status = await openTerminalStatus({
					url: rawUrl,
					workspace: settings.workspace,
					enabled: true,
					apiKey: key,
					hasApiKey: Boolean(key),
				});
				return { kind: "json", value: status as unknown as JsonValue };
			}),
			"POST /api/terminal/open/settings": route(async (request) => {
				const body = bodyObject(await request.json());
				const rawUrl = optionalString(body, "url");
				const url = rawUrl === undefined ? undefined : rawUrl.trim().replace(/\/+$/, "");
				if (url) validateUrl(url);
				const rawApiKey = body.apiKey;
				if (rawApiKey !== undefined && rawApiKey !== null && typeof rawApiKey !== "string") {
					throw new Error("apiKey must be a string or null");
				}
				const apiKey = typeof rawApiKey === "string" ? rawApiKey : undefined;
				const enabled = optionalBoolean(body, "enabled");
				const workspace = optionalString(body, "workspace");
				const settings = await writeOpenTerminalSettings(
					getAgentDir(),
					{
						...(enabled === undefined ? {} : { enabled }),
						...(url === undefined ? {} : { url }),
						...(workspace === undefined ? {} : { workspace }),
					},
					rawApiKey === null,
					apiKey,
				);
				const status = await statusForSettings(settings);
				return { kind: "json", value: status as unknown as JsonValue };
			}),
			"GET /api/terminal/docker/status": route(async (request) => {
				const name = (request.query.get("name") ?? "").trim() || undefined;
				return { kind: "json", value: (await dockerStatus(name)) as unknown as JsonValue };
			}),
			"POST /api/terminal/docker/setup": route(async (request) => {
				const body = bodyObject(await request.json());
				const name = optionalString(body, "name") ?? CONTAINER_NAME;
				const image = optionalString(body, "image") ?? DEFAULT_IMAGE;
				const apiKey = optionalString(body, "apiKey") ?? "";
				const requestedPort = typeof body.port === "number" ? body.port : undefined;
				validateContainerName(name);
				validateImage(image);
				validateApiKey(apiKey);
				if ((await containerInfo(name)) !== undefined) {
					throw new Error(
						`A container named ${name} already exists. Remove it first (that deletes the sandbox files) or connect to it.`,
					);
				}
				const port = requestedPort === undefined || requestedPort === 0 ? await freeLocalPort() : requestedPort;
				spawn(
					dockerProgram(),
					[
						"run",
						"-d",
						"--name",
						name,
						"--restart",
						"unless-stopped",
						"-p",
						`127.0.0.1:${port}:${CONTAINER_PORT}`,
						"-v",
						`${VOLUME_NAME}:/home/user`,
						"-e",
						`OPEN_TERMINAL_API_KEY=${apiKey}`,
						image,
					],
					{ detached: true, stdio: "ignore", env: { ...process.env, DOCKER_CLI_HINTS: "false" } },
				).unref();
				return { kind: "json", value: { name, image, port } };
			}),
			"POST /api/terminal/docker/action": route(async (request) => {
				const body = bodyObject(await request.json());
				const action = optionalString(body, "action") ?? "";
				const name = optionalString(body, "name") ?? CONTAINER_NAME;
				validateContainerName(name);
				const args =
					action === "start"
						? ["start", name]
						: action === "stop"
							? ["stop", name]
							: action === "remove"
								? ["rm", "-f", name]
								: undefined;
				if (args === undefined) throw new Error(`Unknown action: ${action}`);
				await runDocker(args);
				return { kind: "json", value: { ok: true } };
			}),
			"GET /api/terminal/docker/logs": route(async (request) => {
				const name = (request.query.get("name") ?? "").trim() || CONTAINER_NAME;
				const rawTail = Number.parseInt(request.query.get("tail") ?? "30", 10);
				const tail = Math.min(500, Math.max(1, Number.isFinite(rawTail) ? rawTail : 30));
				validateContainerName(name);
				const logs = await runDocker(["logs", "--tail", String(tail), name]);
				return { kind: "json", value: { logs } };
			}),
			"POST /api/terminal/docker/install": route(async () => {
				const message = installDocker();
				return { kind: "json", value: { message } };
			}),
		},
	});
});
