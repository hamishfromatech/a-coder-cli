import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OpenTerminalClient } from "../src/core/open-terminal/client.ts";
import { applyAcceptedHunks, buildPermissionPreview, resolveHunkApproval } from "../src/modes/rpc/rpc-mode.ts";

describe("permission preview", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "pi-preview-"));
		writeFileSync(join(dir, "a.ts"), "const x = 1;\nconst y = 2;\n", "utf-8");
	});

	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	it("diffs an edit without touching the file", async () => {
		const preview = await buildPermissionPreview(
			"edit",
			{ path: "a.ts", edits: [{ oldText: "const y = 2;", newText: "const y = 3;" }] },
			dir,
		);
		expect(preview?.path).toBe("a.ts");
		expect(preview?.added).toBe(1);
		expect(preview?.removed).toBe(1);
		expect(preview?.diff).toContain("const y = 3;");
		// The file must be untouched: the whole point is deciding before writing.
		expect(await import("node:fs").then((fs) => fs.readFileSync(join(dir, "a.ts"), "utf-8"))).toContain(
			"const y = 2;",
		);
	});

	it("accepts the legacy single-edit argument shape", async () => {
		const preview = await buildPermissionPreview(
			"edit",
			{ path: "a.ts", oldText: "const x = 1;", newText: "const x = 9;" },
			dir,
		);
		expect(preview?.diff).toContain("const x = 9;");
	});

	it("returns undefined for an edit that cannot resolve", async () => {
		const preview = await buildPermissionPreview(
			"edit",
			{ path: "a.ts", edits: [{ oldText: "not in the file", newText: "x" }] },
			dir,
		);
		expect(preview).toBeUndefined();
	});

	it("diffs a write against the existing file", async () => {
		const preview = await buildPermissionPreview(
			"write",
			{ path: "a.ts", content: "const x = 1;\nconst y = 2;\nconst z = 3;\n" },
			dir,
		);
		expect(preview?.added).toBe(1);
		expect(preview?.removed).toBe(0);
	});

	it("treats a new file as an all-added diff", async () => {
		const preview = await buildPermissionPreview("write", { path: "new.ts", content: "a\nb\n" }, dir);
		expect(preview?.added).toBe(2);
		expect(preview?.removed).toBe(0);
	});

	it("returns undefined when a write changes nothing", async () => {
		const preview = await buildPermissionPreview(
			"write",
			{ path: "a.ts", content: "const x = 1;\nconst y = 2;\n" },
			dir,
		);
		expect(preview).toBeUndefined();
	});

	it("ignores non-mutating tools", async () => {
		expect(await buildPermissionPreview("bash", { command: "rm -rf /" }, dir)).toBeUndefined();
		expect(await buildPermissionPreview("read", { path: "a.ts" }, dir)).toBeUndefined();
	});
});
describe("preview size", () => {
	it("caps a large change instead of shipping all of it to the approval card", async () => {
		// A generated file, fixture or lockfile would otherwise put megabytes into one RPC frame
		// and make a component that gates the agent jank while the diff renders.
		const dir = mkdtempSync(join(tmpdir(), "pi-preview-"));
		try {
			writeFileSync(join(dir, "generated.ts"), "export const marker = 1;\n", "utf-8");

			// A `write` replaces the whole file, so every line below is an addition: the diff is
			// large even though only one edit was requested.
			const content = `${Array.from({ length: 3000 }, (_, index) => `export const value${index} = ${index};`).join("\n")}\n`;
			const preview = await buildPermissionPreview("write", { path: "generated.ts", content }, dir);

			expect(preview).toBeDefined();
			if (!preview) return;
			expect(preview.truncated).toBe(true);
			expect(preview.diff.length).toBeLessThanOrEqual(24_100); // cut on a line boundary
			// The counts still describe the whole change, not only what is rendered.
			expect(preview.added).toBeGreaterThan(2900);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("leaves an ordinary edit uncut", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-preview-"));
		try {
			writeFileSync(
				join(dir, "small.ts"),
				`${Array.from({ length: 40 }, (_, i) => `const a${i} = ${i};`).join("\n")}\n`,
				"utf-8",
			);
			const preview = await buildPermissionPreview(
				"edit",
				{ path: "small.ts", oldText: "const a0 = 0;", newText: "const a0 = 1;" },
				dir,
			);

			expect(preview?.truncated).toBeUndefined();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("per-hunk approval", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "pi-hunks-"));
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	function seed(name: string, content: string): void {
		writeFileSync(join(dir, name), content, "utf-8");
	}

	it("exposes one hunk per edit, so a reviewer can drop an individual change", async () => {
		seed("app.ts", "const a = 1;\nconst b = 2;\nconst c = 3;\n");
		const preview = await buildPermissionPreview(
			"edit",
			{
				path: "app.ts",
				edits: [
					{ oldText: "const a = 1;", newText: "const a = 10;" },
					{ oldText: "const c = 3;", newText: "const c = 30;" },
				],
			},
			dir,
		);

		expect(preview?.hunks?.map((hunk) => hunk.id)).toEqual(["e0", "e1"]);
		expect(preview?.hunks?.map((hunk) => hunk.index)).toEqual([0, 1]);
		// Each slice is its own diff, not the union of both: that is what makes the choice mean
		// something once the caller filters `edits`.
		expect(preview?.hunks?.[0]?.diff).toContain("const a = 10;");
		expect(preview?.hunks?.[0]?.diff).not.toContain("const c = 30;");
	});

	it("does not offer a choice when there is only one edit", async () => {
		seed("one.ts", "const a = 1;\n");
		const preview = await buildPermissionPreview(
			"edit",
			{ path: "one.ts", edits: [{ oldText: "const a = 1;", newText: "const a = 2;" }] },
			dir,
		);
		expect(preview?.diff).toContain("const a = 2;");
		expect(preview?.hunks).toBeUndefined();
	});

	it("does not offer a choice for a write, which is atomic", async () => {
		seed("whole.ts", "old\n");
		const preview = await buildPermissionPreview("write", { path: "whole.ts", content: "new\n" }, dir);
		expect(preview?.hunks).toBeUndefined();
	});

	it("keeps only the accepted edits", () => {
		const args: Record<string, unknown> = {
			path: "app.ts",
			edits: [
				{ oldText: "a", newText: "1" },
				{ oldText: "b", newText: "2" },
				{ oldText: "c", newText: "3" },
			],
		};
		expect(applyAcceptedHunks(args, ["e0", "e2"])).toBe(true);
		expect(args.edits).toEqual([
			{ oldText: "a", newText: "1" },
			{ oldText: "c", newText: "3" },
		]);
	});

	it("treats an empty selection as a refusal instead of running an empty edit", () => {
		const args: Record<string, unknown> = { path: "app.ts", edits: [{ oldText: "a", newText: "1" }] };
		expect(applyAcceptedHunks(args, [])).toBe(false);
	});

	it("leaves a call without an edits array alone", () => {
		const args: Record<string, unknown> = { path: "app.ts" };
		expect(applyAcceptedHunks(args, ["e0"])).toBe(true);
	});
});

describe("resolveHunkApproval", () => {
	const call = (): Record<string, unknown> => ({
		path: "app.ts",
		edits: [
			{ oldText: "a", newText: "1" },
			{ oldText: "b", newText: "2" },
		],
	});

	it("treats a missing selection as approval of everything", () => {
		const args = call();
		expect(resolveHunkApproval(args, true, undefined)).toBe(true);
		expect(args.edits).toHaveLength(2);
	});

	it("does not touch the call when the reviewer denied it", () => {
		const args = call();
		expect(resolveHunkApproval(args, false, ["e0"])).toBe(false);
		// A denial must not leave the call half-filtered for anything that runs later.
		expect(args.edits).toHaveLength(2);
	});

	it("keeps only the accepted edits", () => {
		const args = call();
		expect(resolveHunkApproval(args, true, ["e1"])).toBe(true);
		expect(args.edits).toEqual([{ oldText: "b", newText: "2" }]);
	});
});

describe("sandbox permission preview", () => {
	function remoteClient(text: string | Error): OpenTerminalClient {
		return {
			readFile: async () => {
				if (text instanceof Error) throw text;
				return { kind: "text" as const, text };
			},
		} as unknown as OpenTerminalClient;
	}

	it("diffs a sandbox edit against the remote file", async () => {
		const preview = await buildPermissionPreview(
			"sandbox_edit",
			{ path: "src/a.ts", edits: [{ oldText: "const a = 1;", newText: "const a = 2;" }] },
			"/tmp",
			remoteClient("const a = 1;\n"),
		);
		expect(preview?.added).toBe(1);
		expect(preview?.removed).toBe(1);
		expect(preview?.diff).toContain("-1 const a = 1;");
		expect(preview?.diff).toContain("+1 const a = 2;");
	});

	it("diffs a sandbox write and offers per-edit hunks for a multi-edit call", async () => {
		const write = await buildPermissionPreview(
			"sandbox_write",
			{ path: "a.ts", content: "one\ntwo\n" },
			"/tmp",
			remoteClient("one\n"),
		);
		expect(write?.diff).toContain("+2 two");

		const multi = await buildPermissionPreview(
			"sandbox_edit",
			{
				path: "a.ts",
				edits: [
					{ oldText: "one", newText: "ONE" },
					{ oldText: "two", newText: "TWO" },
				],
			},
			"/tmp",
			remoteClient("one\ntwo\n"),
		);
		expect(multi?.hunks?.map((hunk) => hunk.id)).toEqual(["e0", "e1"]);
		// A subset selection filters the same edits the sandbox tool receives.
		const args = {
			path: "a.ts",
			edits: [
				{ oldText: "one", newText: "ONE" },
				{ oldText: "two", newText: "TWO" },
			],
		};
		expect(resolveHunkApproval(args, true, ["e1"])).toBe(true);
		expect(args.edits).toEqual([{ oldText: "two", newText: "TWO" }]);
	});

	it("shows no preview rather than a wrong one when the remote read fails", async () => {
		const preview = await buildPermissionPreview(
			"sandbox_edit",
			{ path: "a.ts", edits: [{ oldText: "x", newText: "y" }] },
			"/tmp",
			remoteClient(new Error("unreachable")),
		);
		expect(preview).toBeUndefined();
	});
});
