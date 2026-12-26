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
	it("combines identity, AGENTS.md, a skills index and a prompt-template index", async () => {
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
		const promptsDir = join(agentDir, "prompts");
		await mkdir(promptsDir, { recursive: true });
		await writeFile(
			join(promptsDir, "hello.md"),
			["---", "description: Greets someone.", "argument-hint: <name>", "---", "", "Hello $1"].join("\n"),
			"utf8",
		);

		const instructions = await buildDurableInstructions({ cwd, agentDir });
		expect(instructions).toContain("You are A-Coder, an expert coding and computer-use assistant.");
		expect(instructions).toContain("# Project rules");
		expect(instructions).toContain("Follow the house style.");
		expect(instructions).toContain("## Skills");
		expect(instructions).toContain("test-skill");
		expect(instructions).toContain("A test skill for durable instructions.");
		expect(instructions).toContain("## Prompt Templates");
		expect(instructions).toContain("- /hello: Greets someone. <name>");
		expect(instructions).toContain("A-Coder documentation");
		expect(instructions).toContain("Documentation index:");
	});

	it("always carries the identity and documentation sections", async () => {
		const cwd = await tempDir();
		const agentDir = await tempDir();
		const instructions = await buildDurableInstructions({ cwd, agentDir });
		expect(instructions).toContain("You are A-Coder, an expert coding and computer-use assistant.");
		expect(instructions).toContain("A-Coder documentation (read only when the user asks about A-Coder itself");
		// Bundled default skills may exist, so only the template index (no bundled defaults) is asserted absent.
		expect(instructions).not.toContain("## Prompt Templates");
	});
});
