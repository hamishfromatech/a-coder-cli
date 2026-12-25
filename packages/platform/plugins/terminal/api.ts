// Platform client for the Terminal plugin's Open Terminal and Docker routes.

import { platformRequest } from "@earendil-works/a-coder-platform/v1/web";
import type { OpenTerminalDockerStatus, OpenTerminalStatus } from "@a-coder/desktop-host";

async function terminalJson<T>(
	method: "GET" | "POST",
	path: string,
	body?: Record<string, unknown>,
): Promise<T> {
	const response = await platformRequest<T>(method, path, body);
	if (response.status < 200 || response.status >= 300) {
		const raw = response.body;
		let reason: unknown;
		if (typeof raw === "string") reason = raw;
		else if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
			const record = raw as { readonly message?: unknown; readonly error?: unknown };
			reason = record.message ?? record.error;
		}
		const text = typeof reason === "string" ? reason.trim() : "";
		throw new Error(text !== "" ? text : `Terminal request failed (${response.status})`);
	}
	return response.body;
}

export async function getOpenTerminal(): Promise<OpenTerminalStatus> {
	return await terminalJson<OpenTerminalStatus>("GET", "/api/terminal/open/status");
}

export async function testOpenTerminal(url: string, apiKey?: string): Promise<OpenTerminalStatus> {
	return await terminalJson<OpenTerminalStatus>("POST", "/api/terminal/open/test", {
		url,
		...(apiKey === undefined || apiKey === "" ? {} : { apiKey }),
	});
}

export async function setOpenTerminal(patch: {
	readonly enabled?: boolean;
	readonly url?: string;
	readonly workspace?: string;
	readonly apiKey?: string | null;
}): Promise<OpenTerminalStatus> {
	return await terminalJson<OpenTerminalStatus>("POST", "/api/terminal/open/settings", patch);
}

export async function openTerminalDockerStatus(name?: string): Promise<OpenTerminalDockerStatus> {
	const suffix = name === undefined ? "" : `?name=${encodeURIComponent(name)}`;
	return await terminalJson<OpenTerminalDockerStatus>("GET", `/api/terminal/docker/status${suffix}`);
}

export async function openTerminalDockerSetup(args: {
	readonly name?: string;
	readonly image?: string;
	readonly apiKey: string;
	readonly port?: number;
}): Promise<{ readonly name: string; readonly image: string; readonly port: number }> {
	return await terminalJson("POST", "/api/terminal/docker/setup", { ...args });
}

export async function openTerminalDockerAction(
	action: "start" | "stop" | "remove",
	name?: string,
): Promise<void> {
	await terminalJson("POST", "/api/terminal/docker/action", {
		action,
		...(name === undefined ? {} : { name }),
	});
}

export async function openTerminalDockerLogs(name?: string, tail?: number): Promise<string> {
	const params = new URLSearchParams();
	if (name !== undefined) params.set("name", name);
	if (tail !== undefined) params.set("tail", String(tail));
	const suffix = params.size > 0 ? `?${params.toString()}` : "";
	return (await terminalJson<{ readonly logs: string }>("GET", `/api/terminal/docker/logs${suffix}`)).logs;
}

export async function openTerminalInstallDocker(): Promise<string> {
	return (await terminalJson<{ readonly message: string }>("POST", "/api/terminal/docker/install")).message;
}
