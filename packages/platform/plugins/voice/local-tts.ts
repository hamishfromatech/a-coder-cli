// On-device text-to-speech through a small Python backend (`ptts_server.py`)
// using the `ptts` Phonon package. The platform voice facet starts the backend
// on demand on a loopback port, keeps it warm across sentences and stops it
// when the platform server exits. Users only need `ptts` installed in Python
// (`uv tool install ptts` or `pip install ptts`); the default model downloads
// and caches on first use.

import { spawn, type ChildProcess } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import type { VoiceSettings } from "./settings.ts";

export interface LocalTtsAudio {
	readonly audioBase64: string;
	readonly mimeType: string;
}

export interface LocalTtsManagerOptions {
	/** Explicit Python interpreters to try, in order; defaults to discovering ptts's own environment. */
	readonly pythonCandidates?: readonly string[];
	/** How long to wait for the Python process to bind its loopback port. */
	readonly startupTimeoutMs?: number;
	/** Per-request synthesis timeout. */
	readonly requestTimeoutMs?: number;
}

const DEFAULT_STARTUP_TIMEOUT_MS = 20_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 180_000;
const MAX_STDERR_TAIL = 4096;
const liveBackends = new Set<ChildProcess>();
let exitHookInstalled = false;

function trackBackend(child: ChildProcess): void {
	liveBackends.add(child);
	child.once("exit", () => liveBackends.delete(child));
	if (exitHookInstalled) return;
	exitHookInstalled = true;
	process.once("exit", () => {
		for (const live of liveBackends) live.kill();
	});
}

function isExecutable(path: string): boolean {
	try {
		accessSync(path, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

function addCandidate(target: string[], candidate: string | undefined | null): void {
	const value = candidate?.trim();
	if (!value || target.includes(value)) return;
	target.push(value);
}

/**
 * Find Python interpreters likely to have `ptts` installed. `uv tool install
 * ptts` and `pip install ptts` both expose a `ptts` command whose interpreter
 * sits beside it (a uv tool venv or the pip environment), so resolve that
 * command's symlink/shebang first, then fall back to PATH python commands.
 */
export function pttsPythonCandidates(env: Readonly<Record<string, string | undefined>> = process.env): string[] {
	const candidates: string[] = [];
	addCandidate(candidates, env.A_CODER_PTTS_PYTHON);
	addCandidate(candidates, env.ACODER_PTTS_PYTHON);
	const names = process.platform === "win32" ? ["ptts.exe", "ptts.cmd", "ptts.bat", "ptts"] : ["ptts"];
	const directories = new Set<string>();
	for (const directory of (env.PATH ?? "").split(delimiter)) {
		if (directory !== "") directories.add(directory);
	}
	// Packaged desktop apps launched from Finder/Explorer often have a minimal PATH; uv installs ptts in
	// ~/.local/bin and its venv under the uv tools directory, so look there even when PATH omits them.
	const home = env.HOME ?? env.USERPROFILE ?? homedir();
	if (home) directories.add(join(home, ".local", "bin"));
	for (const directory of directories) {
		for (const name of names) {
			const command = join(directory, name);
			if (!existsSync(command)) continue;
			try {
				const real = realpathSync(command);
				try {
					const firstLine = readFileSync(real, "utf8").split(/\r?\n/, 1)[0] ?? "";
					if (firstLine.startsWith("#!")) {
						const interpreter = firstLine.slice(2).trim().split(/\s+/)[0];
						addCandidate(candidates, interpreter);
					}
				} catch {
					// A binary command (no shebang): look beside it below.
				}
				const base = dirname(real);
				const pythonNames =
					process.platform === "win32"
						? ["python.exe", "python3.exe"]
						: ["python3", "python3.14", "python3.13", "python3.12", "python"];
				for (const pythonName of pythonNames) {
					const python = join(base, pythonName);
					if (isExecutable(python)) addCandidate(candidates, python);
				}
			} catch {
				// Unreadable symlink: try the generic candidates below.
			}
		}
	}
	const uvRoots = [
		...((env.XDG_DATA_HOME ?? "") === "" ? [] : [join(env.XDG_DATA_HOME ?? "", "uv", "tools", "ptts")]),
		...((env.APPDATA ?? "") === "" ? [] : [join(env.APPDATA ?? "", "uv", "tools", "ptts")]),
		...((env.LOCALAPPDATA ?? "") === "" ? [] : [join(env.LOCALAPPDATA ?? "", "uv", "tools", "ptts")]),
		...(home === "" ? [] : [join(home, ".local", "share", "uv", "tools", "ptts")]),
	];
	for (const root of uvRoots) {
		const pythonNames =
			process.platform === "win32"
				? ["python.exe", "python3.exe"]
				: ["python3", "python3.14", "python3.13", "python3.12", "python"];
		for (const pythonName of pythonNames) {
			const python = join(root, process.platform === "win32" ? "Scripts" : "bin", pythonName);
			if (isExecutable(python)) addCandidate(candidates, python);
		}
	}
	if (process.platform === "win32") {
		addCandidate(candidates, "python");
		addCandidate(candidates, "python3");
		addCandidate(candidates, "py");
	} else {
		addCandidate(candidates, "python3");
		addCandidate(candidates, "python");
	}
	return candidates;
}

function isInstallError(message: string): boolean {
	return /No module named ['"]?ptts|ModuleNotFoundError|ptts backend unavailable/i.test(message);
}

function installHint(detail?: string): string {
	const suffix = detail ? ` (${detail.split(/\r?\n/).find((line) => line.trim() !== "") ?? ""})` : "";
	return `Local text-to-speech needs the ptts Python package. Install it with \`uv tool install ptts\` (or \`pip install ptts\`), then try again.${suffix}`;
}

/** Model argument for the local backend: only path-like or hf:// values, never the custom-endpoint default name. */
function localModelArgument(settings: VoiceSettings): string | undefined {
	const value = settings.voiceTtsModel.trim();
	if (value === "" || value === "gpt-4o-mini-tts") return undefined;
	if (value.startsWith("hf://") || value.startsWith("/") || value.startsWith(".") || value.startsWith("~")) return value;
	if (existsSync(value)) return value;
	return undefined;
}

export class LocalTtsManager {
	private readonly options: LocalTtsManagerOptions;
	private child: ChildProcess | undefined;
	private port: number | undefined;
	private configKey: string | undefined;
	private starting: Promise<void> | undefined;
	private stderrTail = "";

	constructor(options: LocalTtsManagerOptions = {}) {
		this.options = options;
	}

	private baseUrl(): string {
		if (this.port === undefined) throw new Error("Local text-to-speech backend is not running.");
		return `http://127.0.0.1:${this.port}`;
	}

	private configFor(settings: VoiceSettings): { readonly key: string; readonly args: string[] } {
		const lang = (process.env.A_CODER_PTTS_LANG ?? "en").trim() || "en";
		const model = localModelArgument(settings);
		const key = `${lang}|${model ?? ""}`;
		const args = ["--lang", lang];
		if (model !== undefined) args.push("--model", model);
		return { key, args };
	}

	private async stop(): Promise<void> {
		const child = this.child;
		this.child = undefined;
		this.port = undefined;
		this.configKey = undefined;
		if (child !== undefined && child.exitCode === null) {
			child.kill();
		}
	}

	private async probe(candidate: string, args: readonly string[]): Promise<number | undefined> {
		const child = spawn(candidate, args, {
			stdio: ["ignore", "pipe", "pipe"],
			env: { ...process.env, PYTHONUNBUFFERED: "1" },
		});
		let stderr = "";
		let settled = false;
		const result = await new Promise<number | "spawn-error" | "exited" | "timeout">((resolve) => {
			const finish = (value: number | "spawn-error" | "exited" | "timeout") => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				resolve(value);
			};
			const timer = setTimeout(
				() => finish("timeout"),
				this.options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS,
			);
			child.once("error", () => finish("spawn-error"));
			child.once("exit", () => finish("exited"));
			child.stderr?.on("data", (chunk: Buffer) => {
				stderr = (stderr + chunk.toString("utf8")).slice(-MAX_STDERR_TAIL);
			});
			let buffer = "";
			child.stdout?.on("data", (chunk: Buffer) => {
				buffer += chunk.toString("utf8");
				let newline = buffer.indexOf("\n");
				while (newline >= 0) {
					const line = buffer.slice(0, newline).trim();
					buffer = buffer.slice(newline + 1);
					if (line.startsWith("{")) {
						try {
							const parsed = JSON.parse(line) as { readonly listening?: unknown; readonly port?: unknown };
							if (parsed.listening === true && typeof parsed.port === "number" && parsed.port > 0) {
								finish(parsed.port);
								return;
							}
						} catch {
							// Not the readiness line.
						}
					}
					newline = buffer.indexOf("\n");
				}
			});
		});
		if (result === "timeout" || result === "spawn-error" || result === "exited") {
			this.stderrTail = stderr.trim() || this.stderrTail;
			if (child.exitCode === null) child.kill();
			if (result === "timeout" && stderr.trim() === "") this.stderrTail = "backend startup timed out";
			return undefined;
		}
		this.stderrTail = stderr.trim();
		this.child = child;
		this.port = result;
		// Keep draining the pipes after readiness so the process never blocks on output.
		child.stdout?.resume();
		child.stderr?.on("data", (chunk: Buffer) => {
			this.stderrTail = (this.stderrTail + chunk.toString("utf8")).slice(-MAX_STDERR_TAIL);
		});
		trackBackend(child);
		child.once("exit", () => {
			if (this.child === child) {
				this.child = undefined;
				this.port = undefined;
				this.configKey = undefined;
			}
		});
		return result;
	}

	private async ensure(scriptPath: string, settings: VoiceSettings): Promise<void> {
		const config = this.configFor(settings);
		if (this.child !== undefined && this.child.exitCode === null && this.port !== undefined && this.configKey === config.key) {
			return;
		}
		if (this.starting !== undefined) {
			await this.starting;
			if (this.child !== undefined && this.child.exitCode === null && this.port !== undefined && this.configKey === config.key) {
				return;
			}
		}
		this.starting = this.start(scriptPath, config.key, config.args).finally(() => {
			this.starting = undefined;
		});
		await this.starting;
	}

	private async start(scriptPath: string, configKey: string, args: readonly string[]): Promise<void> {
		await this.stop();
		const candidates = this.options.pythonCandidates ?? pttsPythonCandidates();
		if (candidates.length === 0) throw new Error(installHint());
		let lastError = "";
		for (const candidate of candidates) {
			const port = await this.probe(candidate, [scriptPath, ...args]);
			if (port !== undefined) {
				this.configKey = configKey;
				return;
			}
			const tail = this.stderrTail;
			if (tail !== "") lastError = tail;
			if (!isInstallError(tail) && tail !== "backend startup timed out" && tail !== "") {
				// A real backend failure (e.g. bad model path) is more useful than trying more interpreters.
				throw new Error(`Local text-to-speech could not start: ${tail.split(/\r?\n/).slice(-1)[0] ?? tail}`);
			}
		}
		if (isInstallError(lastError)) throw new Error(installHint(lastError));
		throw new Error(
			lastError === "" ? installHint() : `Local text-to-speech could not start: ${lastError.split(/\r?\n/).slice(-1)[0] ?? lastError}`,
		);
	}

	async voices(scriptPath: string, settings: VoiceSettings): Promise<string[]> {
		await this.ensure(scriptPath, settings);
		const response = await fetch(`${this.baseUrl()}/v1/audio/voices`, {
			signal: AbortSignal.timeout(10_000),
		});
		if (!response.ok) throw new Error(`Local text-to-speech voices failed (${response.status}).`);
		const parsed = (await response.json()) as { readonly voices?: unknown };
		if (!Array.isArray(parsed.voices)) return ["default"];
		const names = parsed.voices.filter((voice): voice is string => typeof voice === "string" && voice !== "");
		return names.length > 0 ? names : ["default"];
	}

	async synthesize(scriptPath: string, settings: VoiceSettings, text: string): Promise<LocalTtsAudio> {
		if (text.trim() === "") throw new Error("Nothing to synthesize");
		await this.ensure(scriptPath, settings);
		const voice = settings.voiceTtsVoice.trim();
		const response = await fetch(`${this.baseUrl()}/v1/audio/speech`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				input: text,
				...(voice === "" ? {} : { voice }),
				response_format: "wav",
			}),
			signal: AbortSignal.timeout(this.options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS),
		});
		if (!response.ok) {
			let detail = `status ${response.status}`;
			try {
				const body = (await response.json()) as { readonly error?: { readonly message?: unknown } };
				if (typeof body.error?.message === "string") detail = body.error.message;
			} catch {
				const textBody = await response.text().catch(() => "");
				if (textBody.trim() !== "") detail = textBody.slice(0, 200);
			}
			throw new Error(`Local text-to-speech failed: ${detail}`);
		}
		const bytes = Buffer.from(await response.arrayBuffer());
		const mimeType = response.headers.get("content-type")?.split(";")[0]?.trim() || "audio/wav";
		return { audioBase64: bytes.toString("base64"), mimeType };
	}

	async dispose(): Promise<void> {
		await this.stop();
	}
}

export const localTts = new LocalTtsManager();
