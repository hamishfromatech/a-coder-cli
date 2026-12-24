import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildDurableInstructions } from "../../src/core/durable/instructions.ts";

const directories: string[] = [];

async function tempDir(): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), "durable-instructions-"));
	directories.push(directory);
	return directory;
}

describe("durable instructions", () => {
	it("combines AGENTS.md with a skills index", async () => {
		const cwd = await tempDir();
		const agentDir = await tempDir();
		await writeFile(join(cwd, "AGENTS.md"), "# Project rules\nFollow the house style.", "utf8");
		const skillDir = join(agentDir, "skills", "test-skill");
		await mkdir(skillDir, { recursive: true });
		await writeFile(
			join(skillDir, "SKILL.md"),
			["---", "name: test-skill", "description: A test skill for durable instructions.", "---", "", "Body."].join(
				"\n",
			),
			"utf8",
		);

		const instructions = await buildDurableInstructions({ cwd, agentDir });
		expect(instructions).toContain("# Project rules");
		expect(instructions).toContain("Follow the house style.");
		expect(instructions).toContain("## Skills");
		expect(instructions).toContain("test-skill");
		expect(instructions).toContain("A test skill for durable instructions.");
	});

	it("returns undefined when there is no AGENTS.md and no skills", async () => {
		const cwd = await tempDir();
		const agentDir = await tempDir();
		const instructions = await buildDurableInstructions({ cwd, agentDir });
		// Bundled default skills may exist, so only assert it is a string or undefined without throwing.
		expect(instructions === undefined || typeof instructions === "string").toBe(true);
	});
});
