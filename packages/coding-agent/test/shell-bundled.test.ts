import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getShellConfig } from "../src/utils/shell.ts";

/** The desktop app points the engine at its bundled shell with this env var so
 *  a system Git for Windows cannot shadow it. That precedence is cross-platform
 *  in getShellConfig, so it is testable on macOS/Linux too. */
describe("getShellConfig bundled shell", () => {
	const previous = process.env.A_CODER_BUNDLED_BASH;

	afterEach(() => {
		if (previous === undefined) delete process.env.A_CODER_BUNDLED_BASH;
		else process.env.A_CODER_BUNDLED_BASH = previous;
	});

	it("prefers the desktop-bundled shell over the platform default", () => {
		const dir = mkdtempSync(join(tmpdir(), "ac-bundled-bash-"));
		const bash = join(dir, "bash");
		writeFileSync(bash, "#!/bin/sh\n");
		try {
			process.env.A_CODER_BUNDLED_BASH = bash;
			const config = getShellConfig();
			expect(config.shell).toBe(bash);
			expect(config.args).toEqual(["-c"]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("ignores a bundled path that does not exist", () => {
		process.env.A_CODER_BUNDLED_BASH = "/nonexistent/a-coder/bash";
		const config = getShellConfig();
		expect(config.shell).not.toBe("/nonexistent/a-coder/bash");
	});

	it("still honours an explicit shellPath over the bundle", () => {
		const dir = mkdtempSync(join(tmpdir(), "ac-explicit-bash-"));
		const explicit = join(dir, "bash");
		const bundled = join(dir, "bundled-bash");
		writeFileSync(explicit, "#!/bin/sh\n");
		writeFileSync(bundled, "#!/bin/sh\n");
		try {
			process.env.A_CODER_BUNDLED_BASH = bundled;
			expect(getShellConfig(explicit).shell).toBe(explicit);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
