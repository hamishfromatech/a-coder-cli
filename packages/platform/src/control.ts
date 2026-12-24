// The local control socket: a newline-delimited JSON channel beside the owner token file. The operating system
// user is the boundary (socket mode 0600, token file mode 0600); no network listener is opened for control.

import { createHash } from "node:crypto";
import { chmod, rm } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type ControlRequest = {
	readonly command: string;
	readonly [key: string]: unknown;
};

export type ControlResponse = {
	readonly ok: boolean;
	readonly error?: string;
	readonly [key: string]: unknown;
};

/** A short, stable socket path: a hashed temp file because unix socket paths are limited to ~104 bytes. */
export function controlSocketPath(dataDir: string): string {
	const hash = createHash("sha256").update(dataDir).digest("hex").slice(0, 16);
	return process.platform === "win32"
		? `\\\\.\\pipe\\a-coder-control-${hash}`
		: join(tmpdir(), `a-coder-control-${hash}.sock`);
}

export function serverInfoPath(dataDir: string): string {
	return join(dataDir, "server.json");
}

export type ControlServer = {
	readonly path: string;
	close(): Promise<void>;
};

/** Serves one request per line on `path`; a request handler that throws answers `{ ok: false, error }`. */
export async function startControlServer(
	path: string,
	dispatch: (request: ControlRequest) => Promise<ControlResponse> | ControlResponse,
): Promise<ControlServer> {
	if (process.platform !== "win32") await rm(path, { force: true });
	const sockets = new Set<Socket>();
	const server = createServer((socket) => {
		sockets.add(socket);
		socket.setEncoding("utf8");
		socket.on("close", () => sockets.delete(socket));
		socket.on("error", () => sockets.delete(socket));
		let buffer = "";
		socket.on("data", (chunk: string) => {
			buffer += chunk;
			let newline = buffer.indexOf("\n");
			while (newline >= 0) {
				const line = buffer.slice(0, newline);
				buffer = buffer.slice(newline + 1);
				newline = buffer.indexOf("\n");
				if (line.trim() === "") continue;
				void answer(socket, line, dispatch);
			}
		});
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(path, () => {
			server.off("error", reject);
			resolve();
		});
	});
	if (process.platform !== "win32") await chmod(path, 0o600);
	return {
		path,
		close: () =>
			new Promise<void>((resolve) => {
				for (const socket of sockets) socket.destroy();
				server.close(() => resolve());
			}),
	};
}

async function answer(
	socket: Socket,
	line: string,
	dispatch: (request: ControlRequest) => Promise<ControlResponse> | ControlResponse,
): Promise<void> {
	let response: ControlResponse;
	try {
		const parsed: unknown = JSON.parse(line);
		if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
			response = { ok: false, error: "request must be a JSON object" };
		} else {
			const request = parsed as ControlRequest;
			if (typeof request.command !== "string") response = { ok: false, error: "request.command must be a string" };
			else response = await dispatch(request);
		}
	} catch (error) {
		response = { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
	if (socket.destroyed) return;
	socket.write(`${JSON.stringify(response)}\n`);
}

/** Sends one request to a running server's control socket and returns its answer. */
export function controlRequest(dataDir: string, request: ControlRequest, timeoutMs = 10_000): Promise<ControlResponse> {
	return new Promise((resolve, reject) => {
		const socket = createConnection(controlSocketPath(dataDir));
		let buffer = "";
		let settled = false;
		const finish = (error: Error | undefined, response?: ControlResponse): void => {
			if (settled) return;
			settled = true;
			socket.destroy();
			if (error !== undefined) reject(error);
			else resolve(response!);
		};
		const timer = setTimeout(() => {
			finish(new Error(`control request timed out after ${timeoutMs}ms`));
		}, timeoutMs);
		timer.unref();
		socket.setEncoding("utf8");
		socket.on("error", (error) => {
			clearTimeout(timer);
			finish(error);
		});
		socket.on("connect", () => {
			socket.write(`${JSON.stringify(request)}\n`);
		});
		socket.on("data", (chunk: string) => {
			buffer += chunk;
			const newline = buffer.indexOf("\n");
			if (newline < 0) return;
			clearTimeout(timer);
			const line = buffer.slice(0, newline);
			try {
				const parsed: unknown = JSON.parse(line);
				if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
					finish(new Error("control answer is not a JSON object"));
				} else {
					finish(undefined, parsed as ControlResponse);
				}
			} catch (error) {
				finish(error instanceof Error ? error : new Error(String(error)));
			}
		});
		socket.on("close", () => {
			clearTimeout(timer);
			if (!settled) finish(new Error("control connection closed before an answer"));
		});
	});
}
