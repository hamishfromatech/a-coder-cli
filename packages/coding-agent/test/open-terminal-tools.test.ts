import { describe, expect, it, vi } from "vitest";
import type { OpenTerminalClient } from "../src/core/open-terminal/client.ts";
import { createSandboxToolDefinitions, type OpenTerminalToolOptions } from "../src/core/tools/open-terminal.ts";

function clientFrom(partial: Partial<Record<keyof OpenTerminalClient, unknown>>): OpenTerminalClient {
	return partial as unknown as OpenTerminalClient;
}

function optionsFor(client: OpenTerminalClient): OpenTerminalToolOptions {
	return { getClient: () => client };
}

const callContext = {} as never;

describe("sandbox_command", () => {
	it("polls a running process and returns its output and exit code", async () => {
		const execute = vi.fn(async () => ({
			id: "p1",
			command: "npm test",
			cwd: "/home/user",
			status: "running" as const,
			exit_code: null,
			output: [{ type: "stdout", data: "run\n" }],
			next_offset: 1,
			truncated: false,
		}));
		const processStatus = vi.fn(async () => ({
			id: "p1",
			command: "npm test",
			cwd: "/home/user",
			status: "done" as const,
			exit_code: 0,
			output: [{ type: "stdout", data: "ok\n" }],
			next_offset: 2,
			truncated: false,
		}));
		const tool = createSandboxToolDefinitions(optionsFor(clientFrom({ execute, processStatus }))).sandbox_command;

		const result = await tool.execute("t", { command: "npm test", timeout: 5 }, undefined, undefined, callContext);
		const text = (result.content[0] as { text: string }).text;
		expect(text).toBe("run\nok\n");
		expect(result.details).toMatchObject({ processId: "p1", status: "done", exitCode: 0 });
		// The first call returns immediately; output arrives by polling.
		expect(execute).toHaveBeenCalledWith({ command: "npm test", cwd: undefined, waitSeconds: 0 });
		expect(processStatus).toHaveBeenCalledWith("p1", { waitSeconds: 5, offset: 1 });
	});

	it("returns a process id for background runs", async () => {
		const execute = vi.fn(async () => ({
			id: "p2",
			command: "vite",
			cwd: "/home/user/app",
			status: "running" as const,
			exit_code: null,
			output: [],
			next_offset: 0,
			truncated: false,
		}));
		const tool = createSandboxToolDefinitions(optionsFor(clientFrom({ execute }))).sandbox_command;
		const result = await tool.execute("t", { command: "vite", background: true }, undefined, undefined, callContext);
		expect(result.details).toMatchObject({ processId: "p2", status: "running" });
		expect((result.content[0] as { text: string }).text).toContain("sandbox_process");
	});
});

describe("sandbox_edit", () => {
	it("applies an exact-text edit to the remote file and reports a diff", async () => {
		const readFile = vi.fn(async () => ({ kind: "text" as const, text: "const a = 1;\n" }));
		const writeFile = vi.fn(async () => {});
		const tool = createSandboxToolDefinitions(optionsFor(clientFrom({ readFile, writeFile }))).sandbox_edit;

		const result = await tool.execute(
			"t",
			{ path: "src/a.ts", edits: [{ oldText: "const a = 1;", newText: "const a = 2;" }] },
			undefined,
			undefined,
			callContext,
		);
		expect(writeFile).toHaveBeenCalledWith("src/a.ts", "const a = 2;\n");
		const text = (result.content[0] as { text: string }).text;
		expect(text).toContain("-1 const a = 1;");
		expect(text).toContain("+1 const a = 2;");
	});

	it("fails before writing when the target text is missing", async () => {
		const readFile = vi.fn(async () => ({ kind: "text" as const, text: "const a = 1;\n" }));
		const writeFile = vi.fn(async () => {});
		const tool = createSandboxToolDefinitions(optionsFor(clientFrom({ readFile, writeFile }))).sandbox_edit;

		await expect(
			tool.execute(
				"t",
				{ path: "src/a.ts", edits: [{ oldText: "nope", newText: "x" }] },
				undefined,
				undefined,
				callContext,
			),
		).rejects.toThrow(/Could not find|not found|No exact match/i);
		expect(writeFile).not.toHaveBeenCalled();
	});
});

describe("sandbox_files", () => {
	it("formats a directory listing with a trailing slash for directories", async () => {
		const listFiles = vi.fn(async () => ({
			dir: "/home/user/app",
			writable: true,
			entries: [
				{ name: "src", type: "directory" as const, size: 0, modified: 0 },
				{ name: "package.json", type: "file" as const, size: 12, modified: 0 },
			],
		}));
		const tool = createSandboxToolDefinitions(optionsFor(clientFrom({ listFiles }))).sandbox_files;
		const result = await tool.execute("t", { action: "list", path: "." }, undefined, undefined, callContext);
		const text = (result.content[0] as { text: string }).text;
		expect(text).toContain("src/");
		expect(text).toContain("package.json  (12 B)");
	});

	it("relativises grep matches against the search root", async () => {
		const grep = vi.fn(async () => ({
			path: "/home/user/app",
			matches: [{ file: "/home/user/app/src/a.ts", line: 3, content: "const a = 1;" }],
			truncated: false,
		}));
		const tool = createSandboxToolDefinitions(optionsFor(clientFrom({ grep }))).sandbox_files;
		const result = await tool.execute("t", { action: "grep", pattern: "const" }, undefined, undefined, callContext);
		expect((result.content[0] as { text: string }).text).toContain("src/a.ts:3: const a = 1;");
	});
});

describe("sandbox_read", () => {
	it("returns an image block for image files", async () => {
		const readFile = vi.fn(async () => ({
			kind: "image" as const,
			data: Buffer.from([1, 2, 3]),
			mimeType: "image/png",
		}));
		const tool = createSandboxToolDefinitions(optionsFor(clientFrom({ readFile }))).sandbox_read;
		const result = await tool.execute("t", { path: "shot.png" }, undefined, undefined, callContext);
		expect(result.content).toHaveLength(2);
		expect(result.content[1]).toMatchObject({ type: "image", mimeType: "image/png" });
	});
});

describe("connection gate", () => {
	it("explains how to connect when no client is configured", async () => {
		const tool = createSandboxToolDefinitions({ getClient: () => undefined }).sandbox_read;
		await expect(tool.execute("t", { path: "a.ts" }, undefined, undefined, callContext)).rejects.toThrow(
			/Settings → Capabilities/,
		);
	});
});
