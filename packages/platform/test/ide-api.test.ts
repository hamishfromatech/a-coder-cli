import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { type PlatformServer, platformFetch, startPlatform } from "../src/index.ts";

const exec = promisify(execFile);
const platforms: PlatformServer[] = [];
const previousAgentDir = process.env.A_CODER_CLI_CODING_AGENT_DIR;

afterEach(async () => {
	for (const platform of platforms.splice(0)) await platform.close();
	if (previousAgentDir === undefined) delete process.env.A_CODER_CLI_CODING_AGENT_DIR;
	else process.env.A_CODER_CLI_CODING_AGENT_DIR = previousAgentDir;
});

async function jsonFetch<T>(platform: PlatformServer, path: string, body: unknown): Promise<T> {
	const response = await platformFetch(platform, path, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
	const text = await response.text();
	if (response.status >= 400) throw new Error(`${response.status}: ${text}`);
	return (text === "" ? null : JSON.parse(text)) as T;
}

describe("ide plugin API", () => {
	it("serves file operations, workspace search and git source control routes", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-ide-api-"));
		const root = join(base, "repo");
		await mkdir(join(root, "src"), { recursive: true });
		const platform = await startPlatform({
			dataDir: join(base, "data"),
			configDir: join(base, "config"),
			port: 0,
			reach: false,
			cron: false,
		});
		platforms.push(platform);

		const file = join(root, "src", "app.ts");
		await jsonFetch(platform, "/api/ide/files/create-file", { path: file });
		await jsonFetch(platform, "/api/ide/files/write", {
			path: file,
			content: "const answer = 42;\n// needle here\n",
		});
		expect(await readFile(file, "utf8")).toContain("needle here");
		const read = await jsonFetch<{ content: string }>(platform, "/api/ide/files/read", { path: file });
		expect(read.content).toContain("const answer");
		const rawResponse = await platformFetch(platform, `/api/ide/files/raw?path=${encodeURIComponent(file)}`);
		expect(rawResponse.status).toBe(200);
		expect(await rawResponse.text()).toContain("needle here");
		const info = await jsonFetch<{ size: number; mimeType: string }>(platform, "/api/ide/files/info", { path: file });
		expect(info.size).toBeGreaterThan(0);
		const list = await jsonFetch<{ entries: { name: string; is_dir: boolean }[] }>(
			platform,
			"/api/ide/files/list-dir",
			{
				path: join(root, "src"),
			},
		);
		expect(list.entries).toEqual([expect.objectContaining({ name: "app.ts", is_dir: false })]);
		const indexed = await jsonFetch<{ files: string[] }>(platform, "/api/ide/files/index", { root });
		expect(indexed.files).toEqual(["src/app.ts"]);
		const search = await jsonFetch<{ matches: { path: string; line: number; text: string }[] }>(
			platform,
			"/api/ide/files/search",
			{ root, query: "needle", wholeWord: true },
		);
		expect(search.matches).toEqual([
			expect.objectContaining({ path: "src/app.ts", line: 2, text: "// needle here" }),
		]);

		const dir = join(root, "newdir");
		await jsonFetch(platform, "/api/ide/files/create-dir", { path: dir });
		await jsonFetch(platform, "/api/ide/files/rename", { from: file, to: join(dir, "moved.ts") });
		expect(await readFile(join(dir, "moved.ts"), "utf8")).toContain("needle here");
		await jsonFetch(platform, "/api/ide/files/delete", { path: join(dir, "moved.ts"), isDir: false });

		// Git routes on a fresh repository.
		const gitDir = join(base, "gitrepo");
		await mkdir(gitDir, { recursive: true });
		await exec("git", ["init", "-q", "-b", "main"], { cwd: gitDir });
		// The commit route runs `git commit` as the repository is configured, so the fixture brings its own identity:
		// a developer machine derives one from the account, but a CI runner has an empty ident name and git refuses
		// the commit ("Author identity unknown"). Setting it here keeps the route under test untouched — a real IDE
		// commit must keep failing without an identity rather than be attributed to a fixture author.
		await exec("git", ["config", "user.name", "Fixture"], { cwd: gitDir });
		await exec("git", ["config", "user.email", "fixture@example.com"], { cwd: gitDir });
		await exec("git", ["config", "commit.gpgsign", "false"], { cwd: gitDir });
		await jsonFetch(platform, "/api/ide/files/write", { path: join(gitDir, "a.txt"), content: "one\n" });
		await jsonFetch(platform, "/api/ide/git/stage", { cwd: gitDir, paths: ["a.txt"] });
		const commit = await jsonFetch<{ hash: string }>(platform, "/api/ide/git/commit", {
			cwd: gitDir,
			message: "init",
		});
		expect(commit.hash).toMatch(/^[0-9a-f]{7,}$/);
		await jsonFetch(platform, "/api/ide/files/write", { path: join(gitDir, "a.txt"), content: "two\n" });
		const status = await jsonFetch<{ status: { unstaged: { path: string }[] } }>(platform, "/api/ide/git/status", {
			cwd: gitDir,
		});
		expect(status.status.unstaged).toEqual([expect.objectContaining({ path: "a.txt" })]);
		const diff = await jsonFetch<{ diff: string }>(platform, "/api/ide/git/diff", {
			cwd: gitDir,
			path: "a.txt",
		});
		expect(diff.diff).toContain("+two");
		const head = await jsonFetch<{ content: string | null }>(platform, "/api/ide/git/file-content", {
			cwd: gitDir,
			path: "a.txt",
			rev: "HEAD",
		});
		expect(head.content).toBe("one\n");
		await jsonFetch(platform, "/api/ide/git/stage", { cwd: gitDir, paths: ["a.txt"] });
		const staged = await jsonFetch<{ diff: string; truncated: boolean }>(platform, "/api/ide/git/staged-diff", {
			cwd: gitDir,
			limit: 5,
		});
		expect(staged.truncated).toBe(true);
		expect(staged.diff).toContain("... [diff truncated]");
		await jsonFetch(platform, "/api/ide/git/unstage", { cwd: gitDir, paths: ["a.txt"] });
		await jsonFetch(platform, "/api/ide/git/discard", { cwd: gitDir, path: "a.txt" });
		const branch = await jsonFetch<{ base: string | null; diff: string }>(platform, "/api/ide/git/branch-diff", {
			cwd: gitDir,
		});
		expect(typeof branch.diff).toBe("string");
		// Integrated terminal PTY service: spawn a shell, write a command and poll output.
		const spawned = await jsonFetch<{ id: number }>(platform, "/api/ide/pty/spawn", { cwd: root });
		await jsonFetch(platform, "/api/ide/pty/write", { id: spawned.id, data: "echo HELLO_PTY\nexit\n" });
		let output = "";
		let exitCode: number | null = null;
		for (let attempt = 0; attempt < 50; attempt += 1) {
			const response = await platformFetch(platform, `/api/ide/pty/output?id=${spawned.id}&after=0&wait=500`);
			const body = (await response.json()) as {
				readonly chunks: { readonly data: string }[];
				readonly exitCode: number | null;
			};
			output = body.chunks.map((chunk) => chunk.data).join("");
			exitCode = body.exitCode;
			if (output.includes("HELLO_PTY") && exitCode !== null) break;
		}
		expect(output).toContain("HELLO_PTY");
		await jsonFetch(platform, "/api/ide/pty/kill", { id: spawned.id });
		await rm(base, { recursive: true, force: true });
	}, 120_000);

	it("reports disabled prediction from the prediction route", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-ide-prediction-"));
		const agentDir = join(base, "agent");
		await mkdir(agentDir, { recursive: true });
		await writeFile(join(agentDir, "settings.json"), JSON.stringify({ prediction: { enabled: false } }));
		process.env.A_CODER_CLI_CODING_AGENT_DIR = agentDir;
		const platform = await startPlatform({
			dataDir: join(base, "data"),
			configDir: join(base, "config"),
			port: 0,
			reach: false,
			cron: false,
		});
		platforms.push(platform);
		const prediction = await jsonFetch<{ text: string; rejected?: boolean; reason?: string }>(
			platform,
			"/api/ide/prediction",
			{ text: "const answer = ", cursorOffset: 15 },
		);
		expect(prediction).toMatchObject({ text: "", rejected: true, reason: "prediction disabled" });
		const cancelled = await jsonFetch<{ cancelled: boolean }>(platform, "/api/ide/prediction/cancel", {
			requestToken: "missing-token",
		});
		expect(cancelled.cancelled).toBe(false);
		await rm(base, { recursive: true, force: true });
	});
});
