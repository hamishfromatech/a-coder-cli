import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cloneEntries } from "../src/core/cow-worktree.ts";

const exists = async (target: string): Promise<boolean> =>
	stat(target).then(
		() => true,
		() => false,
	);

describe("copy-on-write cloning of a worktree's ignored state", () => {
	it("clones the entries it is given, creating the parents they need", async () => {
		const source = await mkdtemp(join(tmpdir(), "pi-cow-src-"));
		const dest = await mkdtemp(join(tmpdir(), "pi-cow-dst-"));
		try {
			await mkdir(join(source, "node_modules", "pkg"), { recursive: true });
			await writeFile(join(source, "node_modules", "pkg", "index.js"), "module.exports = 1\n");
			await writeFile(join(source, ".env"), "KEY=1\n");

			const result = await cloneEntries(source, dest, ["node_modules/pkg/index.js", ".env"]);
			expect(result.cloned).toBeGreaterThan(0);
			expect(result.reason).toBeUndefined();
			expect((await readdir(join(dest, "node_modules", "pkg"))).sort()).toEqual(["index.js"]);
			expect(await readFile(join(dest, ".env"), "utf8")).toBe("KEY=1\n");
		} finally {
			await rm(source, { recursive: true, force: true });
			await rm(dest, { recursive: true, force: true });
		}
	});

	it("leaves an entry the destination already holds alone", async () => {
		const source = await mkdtemp(join(tmpdir(), "pi-cow-src-"));
		const dest = await mkdtemp(join(tmpdir(), "pi-cow-dst-"));
		try {
			await writeFile(join(source, ".env"), "from-source\n");
			await writeFile(join(dest, ".env"), "checked-out\n");

			const result = await cloneEntries(source, dest, [".env"]);
			expect(result.cloned).toBe(0);
			expect(await readFile(join(dest, ".env"), "utf8")).toBe("checked-out\n");
			expect(await exists(join(dest, ".env"))).toBe(true);
		} finally {
			await rm(source, { recursive: true, force: true });
			await rm(dest, { recursive: true, force: true });
		}
	});

	it("reports a clone that cannot happen instead of throwing", async () => {
		const source = await mkdtemp(join(tmpdir(), "pi-cow-src-"));
		const dest = await mkdtemp(join(tmpdir(), "pi-cow-dst-"));
		try {
			// A platform with no copy-on-write clone (Windows), or an entry that is not there.
			const result = await cloneEntries(source, dest, ["missing.txt"]);
			expect(result.cloned).toBe(0);
			expect(result.reason?.length).toBeGreaterThan(0);
		} finally {
			await rm(source, { recursive: true, force: true });
			await rm(dest, { recursive: true, force: true });
		}
	});
});
