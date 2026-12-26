import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type PlatformServer, platformFetch, startPlatform } from "../src/index.ts";

const platforms: PlatformServer[] = [];

afterEach(async () => {
	for (const platform of platforms.splice(0)) await platform.close();
});

describe("legacy import", () => {
	it("imports engine sessions, cron jobs, office data and settings idempotently", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-legacy-test-"));
		const dataDir = join(base, "data");
		const configDir = join(base, "config");
		const agentDir = join(base, "engine-agent");
		const officeDir = join(base, "office");
		const workspaceDir = join(base, "workspace");
		await mkdir(join(agentDir, "sessions", "project-a"), { recursive: true });
		await mkdir(join(agentDir, "cron"), { recursive: true });
		await mkdir(join(agentDir, "skills", "demo-skill"), { recursive: true });
		await mkdir(join(agentDir, "prompts"), { recursive: true });
		await mkdir(join(officeDir, "huddles-data"), { recursive: true });
		await mkdir(workspaceDir, { recursive: true });
		await writeFile(
			join(agentDir, "skills", "demo-skill", "SKILL.md"),
			[
				"---",
				"name: demo-skill",
				"description: A demo skill for legacy import",
				"---",
				"",
				"# Demo skill",
				"",
				"Body.",
			].join("\n"),
		);
		await writeFile(join(agentDir, "prompts", "hello.md"), "Say hello to the user.\n");
		await writeFile(
			join(agentDir, "sessions", "project-a", "session-file.jsonl"),
			`${JSON.stringify({
				type: "session",
				version: 3,
				id: "legacy1",
				timestamp: new Date().toISOString(),
				cwd: workspaceDir,
			})}\n`,
		);
		await writeFile(
			join(agentDir, "cron", "jobs.json"),
			JSON.stringify([
				{
					id: "job1",
					name: "Nightly",
					prompt: "do it",
					cwd: workspaceDir,
					schedule: { kind: "daily", time: "08:00" },
					enabled: false,
				},
				{
					id: "job2",
					name: "No cwd",
					prompt: "other",
					cwd: "",
					schedule: { kind: "interval", minutes: 30 },
					enabled: true,
				},
			]),
		);
		await writeFile(
			join(agentDir, "settings.json"),
			JSON.stringify({
				theme: "dark",
				mcpServers: [
					{ name: "docs", url: "https://example.com/mcp" },
					{ name: "local", command: "local-server" },
				],
			}),
		);
		await writeFile(join(officeDir, "coworkers.json"), JSON.stringify([{ id: "cw1", name: "Ada", handle: "ada" }]));
		await writeFile(join(officeDir, "huddles.json"), JSON.stringify([{ id: "h1", name: "Standup" }]));
		await writeFile(join(officeDir, "errands.json"), JSON.stringify([{ id: "e1", name: "Errand" }]));

		const platform = await startPlatform({ dataDir, configDir, port: 0, reach: false });
		platforms.push(platform);

		const response = await platformFetch(platform, "/api/import/legacy", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ agentDir, officeDir }),
		});
		expect(response.status).toBe(200);
		const report = (await response.json()) as {
			readonly sessions: {
				readonly imported: { readonly id: string; readonly workspaceId?: string }[];
				readonly skipped: readonly string[];
			};
			readonly cron: { readonly imported: number; readonly skipped: number };
			readonly office: {
				readonly coworkers: number;
				readonly huddles: number;
				readonly errands: number;
				readonly skipped: number;
			};
			readonly mcp: { readonly imported: number; readonly skipped: number };
			readonly skills: { readonly imported: number; readonly skipped: number };
			readonly prompts: { readonly imported: number; readonly skipped: number };
			readonly settings: { readonly imported: boolean };
		};
		expect(report.sessions.imported).toEqual([expect.objectContaining({ id: "legacy1" })]);
		expect(report.sessions.imported[0]!.workspaceId).toBeDefined();
		expect(report.cron).toEqual({ imported: 2, skipped: 0 });
		expect(report.office).toEqual({ coworkers: 1, huddles: 1, errands: 1, skipped: 0 });
		expect(report.mcp).toEqual({ imported: 2, skipped: 0 });
		expect(report.skills).toEqual({ imported: 1, skipped: 0 });
		expect(report.prompts).toEqual({ imported: 1, skipped: 0 });
		expect(report.settings).toEqual({ imported: true });
		expect(JSON.parse(await readFile(join(dataDir, "settings.json"), "utf8"))).toMatchObject({ theme: "dark" });

		const workspaces = (await (await platformFetch(platform, "/api/things/workspaces")).json()) as {
			readonly id: string;
			readonly name: string;
			readonly cwd: string;
		}[];
		const projectWorkspace = workspaces.find((row) => row.cwd === workspaceDir);
		expect(projectWorkspace).toBeDefined();
		const projectThings = (await (
			await platformFetch(platform, `/api/things/workspaces/${projectWorkspace!.id}/things`)
		).json()) as { readonly kind: string; readonly name: string }[];
		expect(projectThings.map((row) => row.kind)).toContain("acoder.cron.job");
		expect(projectThings.map((row) => row.name)).toContain("Nightly");
		const officeWorkspace = workspaces.find((row) => row.name === "Office");
		expect(officeWorkspace).toBeDefined();
		const officeThings = (await (
			await platformFetch(platform, `/api/things/workspaces/${officeWorkspace!.id}/things`)
		).json()) as { readonly kind: string }[];
		expect(officeThings.map((row) => row.kind).sort()).toEqual([
			"acoder.cron.job",
			"acoder.office.coworker",
			"acoder.office.errand",
			"acoder.office.huddle",
		]);
		const configWorkspace = workspaces.find((row) => row.name === "Config");
		expect(configWorkspace).toBeDefined();
		const configThings = (await (
			await platformFetch(platform, `/api/things/workspaces/${configWorkspace!.id}/things`)
		).json()) as { readonly kind: string; readonly name: string; readonly data: string }[];
		expect(configThings.map((row) => row.kind).sort()).toEqual([
			"acoder.config.mcp-server",
			"acoder.config.mcp-server",
			"acoder.config.prompts",
			"acoder.config.skills",
		]);
		expect(configThings.map((row) => row.name).sort()).toEqual(["demo-skill", "docs", "hello", "local"]);
		const skillThing = configThings.find((row) => row.kind === "acoder.config.skills");
		expect(JSON.parse(skillThing!.data)).toMatchObject({
			name: "demo-skill",
			description: "A demo skill for legacy import",
			path: join(agentDir, "skills", "demo-skill", "SKILL.md"),
		});
		const promptThing = configThings.find((row) => row.kind === "acoder.config.prompts");
		expect(JSON.parse(promptThing!.data)).toEqual({ name: "hello", path: join(agentDir, "prompts", "hello.md") });

		const sessions = (await (await platformFetch(platform, "/api/sessions")).json()) as {
			readonly id: string;
			readonly workspaceName?: string;
		}[];
		expect(sessions.find((row) => row.id === "legacy1")?.workspaceName).toBeDefined();

		const second = await platformFetch(platform, "/api/import/legacy", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ agentDir, officeDir }),
		});
		const secondReport = (await second.json()) as typeof report;
		expect(secondReport.sessions.imported).toEqual([]);
		expect(secondReport.sessions.skipped).toEqual(["legacy1"]);
		expect(secondReport.cron).toEqual({ imported: 0, skipped: 2 });
		expect(secondReport.office.skipped).toBe(3);
		expect(secondReport.mcp).toEqual({ imported: 0, skipped: 2 });
		expect(secondReport.skills).toEqual({ imported: 0, skipped: 1 });
		expect(secondReport.prompts).toEqual({ imported: 0, skipped: 1 });
		expect(secondReport.settings).toEqual({ imported: false });

		await platform.close();
		await rm(base, { recursive: true, force: true });
	}, 120_000);
});
