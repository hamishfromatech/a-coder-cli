import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type PlatformServer, platformFetch, startPlatform } from "../src/index.ts";

const platforms: PlatformServer[] = [];
const previousAgentDir = process.env.A_CODER_CLI_CODING_AGENT_DIR;

afterEach(async () => {
	for (const platform of platforms.splice(0)) await platform.close();
	if (previousAgentDir === undefined) delete process.env.A_CODER_CLI_CODING_AGENT_DIR;
	else process.env.A_CODER_CLI_CODING_AGENT_DIR = previousAgentDir;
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

describe("learn plugin routes", () => {
	it("reads, records, resets and lists lessons through the platform server", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-learn-test-"));
		const agentDir = join(base, "agent");
		await mkdir(join(agentDir, "learn", "lessons"), { recursive: true });
		await writeFile(join(agentDir, "learn", "lessons", "intro-abc123.md"), "# Intro to variables\n\nBody\n");
		process.env.A_CODER_CLI_CODING_AGENT_DIR = agentDir;
		const platform = await startPlatform({
			dataDir: join(base, "data"),
			configDir: join(base, "config"),
			port: 0,
			reach: false,
		});
		platforms.push(platform);

		const initial = await jsonFetch<{
			progress: { global: { lessonsCompleted: number } };
			badges: { id: string; unlocked: boolean }[];
		}>(platform, "/api/learn/progress", "GET");
		expect(initial.progress.global.lessonsCompleted).toBe(0);
		expect(initial.badges.find((badge) => badge.id === "first-lesson")?.unlocked).toBe(false);

		const recorded = await jsonFetch<{
			progress: { global: { lessonsCompleted: number; badges: string[] } };
			badges: { id: string; unlocked: boolean }[];
		}>(platform, "/api/learn/record", "POST", {
			kind: "lesson",
			threadId: "thread-1",
			lessonId: "lesson-1",
			sectionId: "s1",
			completed: true,
		});
		expect(recorded.progress.global.lessonsCompleted).toBe(1);
		expect(recorded.progress.global.badges).toContain("first-lesson");
		expect(recorded.badges.find((badge) => badge.id === "first-lesson")?.unlocked).toBe(true);

		const lessons = await jsonFetch<{ lessons: { id: string; title: string; path: string }[] }>(
			platform,
			"/api/learn/lessons",
			"GET",
		);
		expect(lessons.lessons).toEqual([
			expect.objectContaining({
				id: "intro-abc123",
				title: "Intro to variables",
				path: join(agentDir, "learn", "lessons", "intro-abc123.md"),
			}),
		]);

		const readLesson = await jsonFetch<{ content: string }>(platform, "/api/learn/read", "POST", {
			path: join(agentDir, "learn", "lessons", "intro-abc123.md"),
		});
		expect(readLesson.content).toContain("Intro to variables");

		const bad = await platformFetch(platform, "/api/learn/record", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ kind: "bogus", threadId: "t" }),
		});
		expect(bad.status).toBe(400);

		const reset = await jsonFetch<{ progress: { global: { lessonsCompleted: number; badges: string[] } } }>(
			platform,
			"/api/learn/reset",
			"POST",
			{ scope: "all" },
		);
		expect(reset.progress.global.lessonsCompleted).toBe(0);
		expect(reset.progress.global.badges).toEqual([]);
		await rm(base, { recursive: true, force: true });
	}, 120_000);
});
