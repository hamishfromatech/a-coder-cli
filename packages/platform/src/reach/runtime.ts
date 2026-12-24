// The real Reach runtime over Node's child_process: commands with bounded output/timeouts and long-lived tunnel
// processes whose stdout/stderr are split into lines.

import { execFile, spawn } from "node:child_process";
import type { ReachChild, ReachRuntime, RunOptions, RunResult, SpawnOptions } from "./types.ts";

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_OUTPUT = 1024 * 1024;

export function nodeReachRuntime(env: Readonly<Record<string, string | undefined>> = process.env): ReachRuntime {
	return {
		env,
		run(command: string, args: readonly string[], options: RunOptions = {}): Promise<RunResult> {
			return new Promise((resolve) => {
				execFile(
					command,
					[...args],
					{
						env: { ...env, ...options.env },
						timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
						maxBuffer: MAX_OUTPUT,
					},
					(error, stdout, stderr) => {
						if (error === null) {
							resolve({ code: 0, stdout: String(stdout), stderr: String(stderr) });
							return;
						}
						const code = error.code;
						resolve({
							code: typeof code === "number" ? code : 127,
							stdout: String(stdout ?? ""),
							stderr: `${String(stderr ?? "")}${stderr ? "" : error.message}`,
						});
					},
				);
			});
		},
		spawn(command: string, args: readonly string[], options: SpawnOptions = {}): ReachChild {
			const child = spawn(command, [...args], {
				env: { ...env, ...options.env },
				stdio: ["ignore", "pipe", "pipe"],
			});
			const lineListeners: ((line: string, stream: "stdout" | "stderr") => void)[] = [];
			const exitListeners: ((code: number | null, signal: string | null) => void)[] = [];
			let exited = false;
			const buffers: Record<"stdout" | "stderr", string> = { stdout: "", stderr: "" };
			const emit = (stream: "stdout" | "stderr", chunk: string): void => {
				buffers[stream] += chunk;
				let newline = buffers[stream].indexOf("\n");
				while (newline >= 0) {
					const line = buffers[stream].slice(0, newline).replace(/\r$/, "");
					buffers[stream] = buffers[stream].slice(newline + 1);
					newline = buffers[stream].indexOf("\n");
					for (const listener of lineListeners) listener(line, stream);
				}
			};
			child.stdout?.setEncoding("utf8");
			child.stderr?.setEncoding("utf8");
			child.stdout?.on("data", (chunk: string) => emit("stdout", chunk));
			child.stderr?.on("data", (chunk: string) => emit("stderr", chunk));
			const finish = (code: number | null, signal: string | null): void => {
				if (exited) return;
				exited = true;
				for (const stream of ["stdout", "stderr"] as const) {
					if (buffers[stream].length > 0) {
						const rest = buffers[stream];
						buffers[stream] = "";
						for (const listener of lineListeners) listener(rest, stream);
					}
				}
				for (const listener of exitListeners) listener(code, signal);
			};
			child.once("exit", (code, signal) => finish(code, signal));
			child.once("error", (error) => {
				for (const listener of lineListeners) listener(error.message, "stderr");
				finish(127, null);
			});
			return {
				get exited() {
					return exited;
				},
				onLine(listener) {
					lineListeners.push(listener);
				},
				onExit(listener) {
					exitListeners.push(listener);
				},
				kill() {
					if (!exited) child.kill("SIGTERM");
				},
			};
		},
	};
}
