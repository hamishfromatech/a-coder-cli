import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildPermissionPreview } from "../src/modes/rpc/rpc-mode.ts";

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
			const content =
				Array.from({ length: 3000 }, (_, index) => `export const value${index} = ${index};`).join("\n") + "\n";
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
				Array.from({ length: 40 }, (_, i) => `const a${i} = ${i};`).join("\n") + "\n",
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
