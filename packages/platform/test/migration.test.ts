// Migration hardening: read-only backup before cutover, dual-write of platform session writes into the
// legacy transcript, and a restore drill that re-imports from the backup.
import { cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type PlatformServer, platformFetch, startPlatform } from "../src/index.ts";

const platforms: PlatformServer[] = [];

afterEach(async () => {
	for (const platform of platforms.splice(0)) await platform.close();
});

type ImportReport = {
	readonly backup: { readonly path: string; readonly created: boolean; readonly files: number };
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

/** A legacy engine tree: one session with a header and one message, one cron job, skills, prompts, settings. */
async function makeLegacyFixture(base: string): Promise<{
	agentDir: string;
	officeDir: string;
	workspaceDir: string;
	sessionFile: string;
	sessionText: string;
}> {
	const agentDir = join(base, "agent");
	const officeDir = join(base, "office");
	const workspaceDir = join(base, "workspace");
	await mkdir(join(agentDir, "sessions", "project-a"), { recursive: true });
	await mkdir(join(agentDir, "cron"), { recursive: true });
	await mkdir(join(agentDir, "skills", "demo-skill"), { recursive: true });
	await mkdir(join(agentDir, "prompts"), { recursive: true });
	await mkdir(officeDir, { recursive: true });
	await mkdir(workspaceDir, { recursive: true });
	const sessionText =
		`${JSON.stringify({
			type: "session",
			version: 3,
			id: "legacy-dual",
			timestamp: new Date().toISOString(),
			cwd: workspaceDir,
		})}\n` +
		`${JSON.stringify({
			type: "message",
			id: "msg_legacy_1",
			parentId: null,
			timestamp: new Date().toISOString(),
			message: { role: "user", content: "legacy prompt", timestamp: Date.now() },
		})}\n`;
	const sessionFile = join(agentDir, "sessions", "project-a", "session-file.jsonl");
	await writeFile(sessionFile, sessionText);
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
		]),
	);
	await writeFile(
		join(agentDir, "skills", "demo-skill", "SKILL.md"),
		["---", "name: demo-skill", "description: A demo skill", "---", "", "Body.", ""].join("\n"),
	);
	await writeFile(join(agentDir, "prompts", "hello.md"), "Say hello to the user.\n");
	await writeFile(
		join(agentDir, "settings.json"),
		JSON.stringify({ theme: "dark", mcpServers: [{ name: "docs", url: "https://example.com/mcp" }] }),
	);
	await writeFile(join(officeDir, "coworkers.json"), JSON.stringify([{ id: "cw1", name: "Ada", handle: "ada" }]));
	await writeFile(join(officeDir, "huddles.json"), JSON.stringify([{ id: "h1", name: "Standup" }]));
	await writeFile(join(officeDir, "errands.json"), JSON.stringify([{ id: "e1", name: "Errand" }]));
	return { agentDir, officeDir, workspaceDir, sessionFile, sessionText };
}

async function importLegacy(platform: PlatformServer, agentDir: string, officeDir: string): Promise<ImportReport> {
	const response = await platformFetch(platform, "/api/import/legacy", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ agentDir, officeDir }),
	});
	expect(response.status).toBe(200);
	return (await response.json()) as ImportReport;
}

async function jsonlLines(file: string): Promise<Record<string, unknown>[]> {
	const text = await readFile(file, "utf8");
	return text
		.split("\n")
		.filter((line) => line.trim() !== "")
		.map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe("legacy migration hardening", () => {
	it("backs up the legacy sources read-only once per source pair", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-migration-backup-"));
		const fixture = await makeLegacyFixture(base);
		const dataDir = join(base, "data");
		const platform = await startPlatform({ dataDir, configDir: join(base, "config"), port: 0, reach: false });
		platforms.push(platform);

		const report = await importLegacy(platform, fixture.agentDir, fixture.officeDir);
		expect(report.backup.created).toBe(true);
		// sessions tree (1) + cron (1) + skill (1) + prompt (1) + settings (1) + office files (3) + marker (1).
		expect(report.backup.files).toBe(9);

		const backupSession = join(report.backup.path, "agent", "sessions", "project-a", "session-file.jsonl");
		expect(await readFile(backupSession, "utf8")).toBe(fixture.sessionText);
		expect((await stat(backupSession)).mode & 0o777).toBe(0o444);
		const marker = JSON.parse(await readFile(join(report.backup.path, "source.json"), "utf8")) as {
			readonly agentDir: string;
			readonly officeDir: string;
			readonly backedUpAt: string;
		};
		expect(marker.agentDir).toBe(fixture.agentDir);
		expect(marker.officeDir).toBe(fixture.officeDir);
		expect(new Date(marker.backedUpAt).toString()).not.toBe("Invalid Date");

		// The legacy folder keeps changing after the cutover: the snapshot must not follow.
		await writeFile(fixture.sessionFile, `${fixture.sessionText}{"type":"message","id":"msg_later"}\n`);
		const second = await importLegacy(platform, fixture.agentDir, fixture.officeDir);
		expect(second.backup.created).toBe(false);
		expect(second.backup.path).toBe(report.backup.path);
		expect(await readFile(backupSession, "utf8")).toBe(fixture.sessionText);

		await rm(base, { recursive: true, force: true });
	}, 120_000);

	it("dual-writes platform session turns and renames into the legacy transcript", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-migration-dual-"));
		const fixture = await makeLegacyFixture(base);
		const dataDir = join(base, "data");
		const platform = await startPlatform({
			dataDir,
			configDir: join(base, "config"),
			port: 0,
			reach: false,
			session: { cwd: fixture.workspaceDir, agentDir: fixture.agentDir, faux: true, durable: true },
		});
		platforms.push(platform);

		await importLegacy(platform, fixture.agentDir, fixture.officeDir);

		// The sidecar records the legacy source for dual-write mirroring.
		const meta = JSON.parse(await readFile(join(dataDir, "sessions", "legacy-dual.json"), "utf8")) as {
			readonly legacyFile?: string;
			readonly cwd?: string;
		};
		expect(meta.legacyFile).toBe(fixture.sessionFile);
		expect(meta.cwd).toBe(fixture.workspaceDir);

		const platformFile = join(dataDir, "sessions", "legacy-dual.jsonl");
		const beforeLegacy = await jsonlLines(fixture.sessionFile);
		expect(beforeLegacy).toHaveLength(2);

		const turn = await platformFetch(platform, "/api/sessions/legacy-dual/turn", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ prompt: "hello legacy" }),
		});
		expect(turn.status).toBe(200);
		expect(await turn.json()).toMatchObject({ reply: "Echo: hello legacy" });

		const legacyAfterTurn = await jsonlLines(fixture.sessionFile);
		const platformAfterTurn = await jsonlLines(platformFile);
		expect(legacyAfterTurn).toHaveLength(4);
		expect(platformAfterTurn).toHaveLength(4);
		expect(legacyAfterTurn.slice(2)).toEqual(platformAfterTurn.slice(2));
		expect(legacyAfterTurn[2]).toMatchObject({ type: "message", message: { role: "user", content: "hello legacy" } });
		expect(legacyAfterTurn[3]).toMatchObject({ type: "message", message: { role: "assistant" } });
		// The mirrored entries chain onto the legacy transcript's last id.
		expect(legacyAfterTurn[2]!.parentId).toBe("msg_legacy_1");

		const rename = await platformFetch(platform, "/api/sessions/legacy-dual/rename", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ name: "Renamed legacy" }),
		});
		expect(rename.status).toBe(200);
		const legacyAfterRename = await jsonlLines(fixture.sessionFile);
		const platformAfterRename = await jsonlLines(platformFile);
		expect(legacyAfterRename).toHaveLength(5);
		expect(platformAfterRename).toHaveLength(5);
		expect(legacyAfterRename[4]).toMatchObject({ type: "session_info", name: "Renamed legacy" });
		expect(legacyAfterRename[4]).toEqual(platformAfterRename[4]);

		await rm(base, { recursive: true, force: true });
	}, 120_000);

	it("restores the read-only backup into a fresh agent dir and re-imports cleanly", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-migration-restore-"));
		const fixture = await makeLegacyFixture(base);
		const platform = await startPlatform({
			dataDir: join(base, "data"),
			configDir: join(base, "config"),
			port: 0,
			reach: false,
		});
		platforms.push(platform);

		const report = await importLegacy(platform, fixture.agentDir, fixture.officeDir);
		expect(report.sessions.imported.map((row) => row.id)).toEqual(["legacy-dual"]);

		// Restore drill: copy the backup tree into a fresh pair of directories and import from those.
		const base2 = await mkdtemp(join(tmpdir(), "acoder-migration-restore2-"));
		try {
			const agentDir2 = join(base2, "agent");
			const officeDir2 = join(base2, "office");
			await cp(join(report.backup.path, "agent"), agentDir2, { recursive: true });
			await cp(join(report.backup.path, "office"), officeDir2, { recursive: true });
			const platform2 = await startPlatform({
				dataDir: join(base2, "data"),
				configDir: join(base2, "config"),
				port: 0,
				reach: false,
			});
			platforms.push(platform2);

			const restored = await importLegacy(platform2, agentDir2, officeDir2);
			expect(restored.backup.created).toBe(true);
			// The fresh platform has nothing to dedupe against, so a faithful backup re-imports
			// exactly what the original import consumed.
			expect(restored.sessions.imported.map((row) => row.id)).toEqual(["legacy-dual"]);
			expect(restored.sessions.skipped).toEqual([]);
			expect(restored.cron).toEqual({ imported: 1, skipped: 0 });
			expect(restored.office).toEqual({ coworkers: 1, huddles: 1, errands: 1, skipped: 0 });
			expect(restored.mcp).toEqual({ imported: 1, skipped: 0 });
			expect(restored.skills).toEqual({ imported: 1, skipped: 0 });
			expect(restored.prompts).toEqual({ imported: 1, skipped: 0 });
			expect(restored.settings.imported).toBe(true);
			const sessions = (await (await platformFetch(platform2, "/api/sessions")).json()) as {
				readonly id: string;
			}[];
			expect(sessions.map((row) => row.id)).toContain("legacy-dual");
		} finally {
			await rm(base2, { recursive: true, force: true });
		}

		await rm(base, { recursive: true, force: true });
	}, 120_000);
});
