// Shared platform test harness: temp data/config dirs, a started server with automatic cleanup, owner-authenticated
// JSON helpers, a public POST helper, and workspace creation.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type PlatformOptions, type PlatformServer, platformFetch, startPlatform } from "../src/index.ts";

export type PlatformHarness = {
	readonly platform: PlatformServer;
	readonly base: string;
	readonly dataDir: string;
	readonly configDir: string;
	readonly workspace: string;
	readonly startedAt: number;
	json<T>(path: string, method?: string, body?: unknown): Promise<{ status: number; body: T }>;
	publicJson<T>(path: string, body: unknown): Promise<{ status: number; body: T }>;
	close(): Promise<void>;
};

export async function startPlatformHarness(
	options: Omit<PlatformOptions, "dataDir" | "configDir"> = {},
	workspaceName = "Harness",
): Promise<PlatformHarness> {
	const base = await mkdtemp(join(tmpdir(), "acoder-harness-"));
	const dataDir = join(base, "data");
	const configDir = join(base, "config");
	const startedAt = Date.now();
	const platform = await startPlatform({
		...options,
		dataDir,
		configDir,
		port: 0,
		reach: false,
	});
	const json = async <T>(path: string, method = "GET", body?: unknown): Promise<{ status: number; body: T }> => {
		const response = await platformFetch(platform, path, {
			method,
			...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
		});
		const text = await response.text();
		let parsed: unknown = null;
		if (text !== "") {
			try {
				parsed = JSON.parse(text);
			} catch {
				parsed = text;
			}
		}
		return { status: response.status, body: parsed as T };
	};
	const publicJson = async <T>(path: string, body: unknown): Promise<{ status: number; body: T }> => {
		const response = await fetch(new URL(path, platform.info.url), {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		});
		const text = await response.text();
		let parsed: unknown = text;
		try {
			parsed = JSON.parse(text);
		} catch {
			// plain text answer
		}
		return { status: response.status, body: parsed as T };
	};
	const workspace = await json<{ readonly id: string }>("/api/things/workspaces", "POST", {
		kind: "acoder.coding.project",
		name: workspaceName,
		private: false,
	});
	if (workspace.status !== 200) {
		await platform.close();
		await rm(base, { recursive: true, force: true });
		throw new Error(`harness could not create workspace: ${workspace.status}`);
	}
	let closed = false;
	return {
		platform,
		base,
		dataDir,
		configDir,
		workspace: workspace.body.id,
		startedAt,
		json,
		publicJson,
		close: async () => {
			if (closed) return;
			closed = true;
			await platform.close();
			await rm(base, { recursive: true, force: true });
		},
	};
}
