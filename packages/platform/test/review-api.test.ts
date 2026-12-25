import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { type PlatformServer, platformFetch, startPlatform } from "../src/index.ts";

const execFileAsync = promisify(execFile);
const platforms: PlatformServer[] = [];

afterEach(async () => {
	for (const platform of platforms.splice(0)) await platform.close();
});

async function jsonFetch<T>(platform: PlatformServer, path: string, method: string, body?: unknown): Promise<T> {
	const response = await platformFetch(platform, path, {
		method,
		...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
	});
	const text = await response.text();
	if (response.status >= 400) throw new Error(`${response.status}: ${text}`);
	return (text === "" ? null : JSON.parse(text)) as T;
}

describe("review plugin API", () => {
	it("serves git diffs, latest-turn edits, safe text reads and persisted comments", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-review-api-"));
		const repo = join(base, "repo");
		const dataDir = join(base, "data");
		await mkdir(repo, { recursive: true });
		await writeFile(join(repo, "file.txt"), "one\n");
		await execFileAsync("git", ["init", "-q", "-b", "main"], { cwd: repo });
		await execFileAsync("git", ["-c", "user.email=t@example.com", "-c", "user.name=T", "add", "file.txt"], {
			cwd: repo,
		});
		await execFileAsync("git", ["-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-qm", "init"], {
			cwd: repo,
		});
		await writeFile(join(repo, "file.txt"), "two\n");
		await writeFile(join(repo, "new.txt"), "added\n");
		await mkdir(join(dataDir, "sessions"), { recursive: true });
		const diff = "  1 old\n-2 before\n+2 after";
		await writeFile(
			join(dataDir, "sessions", "s1.jsonl"),
			[
				JSON.stringify({ type: "session", version: 3, id: "s1", timestamp: new Date().toISOString(), cwd: repo }),
				JSON.stringify({ type: "message", message: { role: "user", content: "edit file" } }),
				JSON.stringify({
					type: "message",
					message: {
						role: "assistant",
						content: [{ type: "toolCall", id: "c1", name: "edit", arguments: { file_path: "file.txt" } }],
					},
				}),
				JSON.stringify({
					type: "message",
					message: {
						role: "toolResult",
						toolCallId: "c1",
						isError: false,
						details: { diff },
						content: [],
					},
				}),
			].join("\n"),
		);
		const platform = await startPlatform({
			dataDir,
			configDir: join(base, "config"),
			port: 0,
			reach: false,
			cron: false,
		});
		platforms.push(platform);

		const status = await jsonFetch<{
			status: {
				unstaged: { path: string; status: string }[];
				untracked: { path: string; status: string }[];
			};
		}>(platform, `/api/review/git/status?cwd=${encodeURIComponent(repo)}`, "GET");
		expect(status.status.unstaged).toEqual([expect.objectContaining({ path: "file.txt", status: "modified" })]);
		expect(status.status.untracked).toEqual([expect.objectContaining({ path: "new.txt", status: "untracked" })]);

		const fileDiff = await jsonFetch<{ diff: string }>(
			platform,
			`/api/review/git/diff?cwd=${encodeURIComponent(repo)}&path=file.txt`,
			"GET",
		);
		expect(fileDiff.diff).toContain("+two");
		const content = await jsonFetch<{ content: string }>(
			platform,
			`/api/review/read-text?path=${encodeURIComponent(join(repo, "new.txt"))}`,
			"GET",
		);
		expect(content.content).toBe("added\n");

		const branch = await jsonFetch<{ base: string | null; diff: string }>(
			platform,
			`/api/review/git/branch-diff?cwd=${encodeURIComponent(repo)}`,
			"GET",
		);
		expect(branch.diff).toContain("+two");

		const turn = await jsonFetch<{ files: { path: string; added: number; removed: number; source: string }[] }>(
			platform,
			`/api/review/turn?cwd=${encodeURIComponent(repo)}`,
			"GET",
		);
		expect(turn.files).toEqual([expect.objectContaining({ path: "file.txt", source: "turn" })]);

		const comment = {
			id: "review-1",
			projectPath: repo,
			path: "file.txt",
			line: 2,
			body: "rename this",
			createdAt: 123,
			resolved: false,
		};
		await jsonFetch(platform, "/api/review/comments", "POST", comment);
		const listed = await jsonFetch<{ comments: { id: string; body: string; resolved: boolean }[] }>(
			platform,
			`/api/review/comments?projectPath=${encodeURIComponent(repo)}`,
			"GET",
		);
		expect(listed.comments).toEqual([expect.objectContaining({ id: "review-1", resolved: false })]);
		const updated = await jsonFetch<{ comment: { resolved: boolean } }>(
			platform,
			"/api/review/comments/review-1",
			"PATCH",
			{ resolved: true, body: "fixed" },
		);
		expect(updated.comment.resolved).toBe(true);
		await jsonFetch(platform, "/api/review/comments/review-1", "DELETE");
		const after = await jsonFetch<{ comments: unknown[] }>(platform, "/api/review/comments", "GET");
		expect(after.comments).toEqual([]);
		await rm(base, { recursive: true, force: true });
	}, 120_000);
});
