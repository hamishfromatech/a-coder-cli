import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type PlatformHarness, startPlatformHarness } from "./harness.ts";

const harnesses: PlatformHarness[] = [];
const dirs: string[] = [];

afterEach(async () => {
	for (const harness of harnesses.splice(0)) await harness.close();
	for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function start(): Promise<PlatformHarness> {
	const harness = await startPlatformHarness();
	harnesses.push(harness);
	return harness;
}

async function writeClaudePlugin(folder: string, name = "claude-demo"): Promise<void> {
	await mkdir(join(folder, ".claude-plugin"), { recursive: true });
	await mkdir(join(folder, "skills", "demo-skill"), { recursive: true });
	await mkdir(join(folder, "commands"), { recursive: true });
	await mkdir(join(folder, "agents"), { recursive: true });
	await mkdir(join(folder, "hooks"), { recursive: true });
	await writeFile(
		join(folder, ".claude-plugin", "plugin.json"),
		JSON.stringify({
			name,
			displayName: "Claude demo",
			description: "A Claude Code plugin used by the extension marketplace tests.",
			version: "1.2.3",
			author: { name: "Test Author" },
			keywords: ["demo", "claude"],
		}),
	);
	await writeFile(join(folder, "skills", "demo-skill", "SKILL.md"), "# Demo skill\n\nUse this skill.\n");
	await writeFile(join(folder, "commands", "review.md"), "Review the current diff.\n");
	await writeFile(join(folder, "agents", "helper.md"), "---\nname: helper\ndescription: Helps\n---\nYou help.\n");
	await writeFile(
		join(folder, "hooks", "hooks.json"),
		JSON.stringify({
			hooks: {
				PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo ok" }] }],
			},
		}),
	);
	await writeFile(
		join(folder, ".mcp.json"),
		JSON.stringify({ mcpServers: { demo: { command: "node", args: ["server.js"] } } }),
	);
}

describe("extension marketplace", () => {
	it("lists built-in extensions with user-facing metadata", async () => {
		const harness = await start();
		const listed = await harness.json<{
			ok: boolean;
			extensions: { name: string; title: string; kind: string; builtIn: boolean; enabled: boolean }[];
		}>("/api/extensions");
		expect(listed.status).toBe(200);
		expect(listed.body.ok).toBe(true);
		const ide = listed.body.extensions.find((entry) => entry.name === "ide");
		const voice = listed.body.extensions.find((entry) => entry.name === "voice");
		expect(ide).toMatchObject({ title: "IDE", kind: "builtin", builtIn: true, enabled: true });
		expect(voice).toMatchObject({ title: "Voice", kind: "builtin", builtIn: true, enabled: true });
		expect(listed.body.extensions.some((entry) => entry.name === "hello")).toBe(false);
	});

	it("installs, toggles, removes and counts a local Claude plugin", async () => {
		const harness = await start();
		const root = await mkdtemp(join(tmpdir(), "acoder-claude-plugin-"));
		dirs.push(root);
		const pluginFolder = join(root, "claude-demo");
		await writeClaudePlugin(pluginFolder);

		const installed = await harness.json<{
			ok: boolean;
			extension: { name: string; enabled: boolean; components: Record<string, number> };
			extensions: { name: string; kind: string; enabled: boolean; components: Record<string, number> }[];
		}>("/api/extensions/install", "POST", {
			source: { kind: "claude-local", path: pluginFolder },
		});
		expect(installed.status).toBe(200);
		expect(installed.body.ok).toBe(true);
		expect(installed.body.extension).toMatchObject({ name: "claude-demo", enabled: true });
		expect(installed.body.extension.components).toEqual({
			skills: 1,
			commands: 1,
			agents: 1,
			hooks: 1,
			mcpServers: 1,
		});
		expect(installed.body.extensions.find((entry) => entry.name === "claude-demo")).toMatchObject({
			kind: "claude",
			enabled: true,
		});

		const disabled = await harness.json<{ ok: boolean; enabled: boolean }>("/api/extensions/toggle", "POST", {
			name: "claude-demo",
			enabled: false,
		});
		expect(disabled.body).toMatchObject({ ok: true, enabled: false });

		const listed = await harness.json<{ extensions: { name: string; enabled: boolean }[] }>("/api/extensions");
		expect(listed.body.extensions.find((entry) => entry.name === "claude-demo")?.enabled).toBe(false);

		const removed = await harness.json<{ ok: boolean }>("/api/extensions/remove", "POST", { name: "claude-demo" });
		expect(removed.body.ok).toBe(true);
		const after = await harness.json<{ extensions: { name: string }[] }>("/api/extensions");
		expect(after.body.extensions.some((entry) => entry.name === "claude-demo")).toBe(false);
	});

	it("reads a Claude-style marketplace, installs an entry, and removes the source", async () => {
		const harness = await start();
		const root = await mkdtemp(join(tmpdir(), "acoder-claude-marketplace-"));
		dirs.push(root);
		await mkdir(join(root, ".claude-plugin"), { recursive: true });
		await writeFile(
			join(root, ".claude-plugin", "marketplace.json"),
			JSON.stringify({
				name: "Test marketplace",
				plugins: [
					{
						name: "market-demo",
						description: "Marketplace test plugin",
						version: "0.2.0",
						source: "./plugins/market-demo",
						category: "Development",
						tags: ["market"],
					},
				],
			}),
		);
		await writeClaudePlugin(join(root, "plugins", "market-demo"), "market-demo");

		const added = await harness.json<{ ok: boolean; source: { id: string; name: string } }>(
			"/api/extensions/marketplace",
			"POST",
			{ url: root },
		);
		expect(added.body.ok).toBe(true);
		expect(added.body.source.name).toBe("Test marketplace");

		const marketplace = await harness.json<{
			ok: boolean;
			entries: { id: string; name: string; marketplaceName: string; installed: boolean; source: unknown }[];
		}>("/api/extensions/marketplace");
		const entry = marketplace.body.entries.find((item) => item.name === "market-demo");
		expect(entry).toMatchObject({
			id: `${added.body.source.id}:market-demo`,
			marketplaceName: "Test marketplace",
			installed: false,
		});
		expect(entry?.source).toEqual({ kind: "claude-local", path: join(root, "plugins", "market-demo") });

		const installed = await harness.json<{ ok: boolean; extension: { name: string } }>(
			"/api/extensions/install",
			"POST",
			{ marketplaceId: added.body.source.id, name: "market-demo" },
		);
		expect(installed.body).toMatchObject({ ok: true, extension: { name: "market-demo" } });

		const afterInstall = await harness.json<{ entries: { name: string; installed: boolean }[] }>(
			"/api/extensions/marketplace",
		);
		expect(afterInstall.body.entries.find((item) => item.name === "market-demo")?.installed).toBe(true);

		const removed = await harness.json<{ ok: boolean }>(
			`/api/extensions/marketplace/${encodeURIComponent(added.body.source.id)}`,
			"DELETE",
		);
		expect(removed.body.ok).toBe(true);
		const afterRemove = await harness.json<{ entries: { name: string }[] }>("/api/extensions/marketplace");
		expect(afterRemove.body.entries.some((item) => item.name === "market-demo")).toBe(false);
	});

	it("rejects an install that is not a Claude plugin", async () => {
		const harness = await start();
		const root = await mkdtemp(join(tmpdir(), "acoder-not-claude-"));
		dirs.push(root);
		const result = await harness.json<{ ok: boolean; error: string }>("/api/extensions/install", "POST", {
			source: { kind: "claude-local", path: root },
		});
		expect(result.body.ok).toBe(false);
		expect(result.body.error).toContain("not a Claude plugin");
	});
});
