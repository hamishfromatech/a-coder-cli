import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "../../..");
const read = (path: string): string => readFileSync(join(root, path), "utf8");

describe("installer and desktop CLI layout", () => {
	it("uses the a-coder command and lib/a-coder layout in both installers", () => {
		const sh = read("install-a-coder.sh");
		expect(sh).toContain('LIB_DIR="$INSTALL_DIR/lib/a-coder"');
		expect(sh).toContain('COMMAND="$BIN_DIR/a-coder"');
		expect(sh).toContain('ln -s "../lib/a-coder/pi" "$COMMAND"');
		expect(sh).toContain('ln -s "../cli/lib/a-coder/pi" "$LEGACY_BIN_DIR/a-coder"');
		expect(sh).toContain("a-coder.sh");
		expect(sh).toContain("a-coder.zsh");
		expect(sh).not.toContain('LIB_DIR="$INSTALL_DIR/lib/a-coder-cli"');
		expect(sh).not.toContain("BIN_DIR/a-coder-cli");

		const ps = read("Install-A-Coder.ps1");
		expect(ps).toContain('@"%~dp0..\\lib\\a-coder\\pi.exe" %*');
		expect(ps).toContain('@"%~dp0..\\cli\\lib\\a-coder\\pi.exe" %*');
		expect(ps).toContain("a-coder.cmd");
		expect(ps).not.toContain("lib\\a-coder-cli");
	});

	it("keeps the desktop bootstrap and CLI resolver on the same layout", () => {
		const cli = read("desktop-app/src-tauri/src/cli.rs");
		expect(cli).toContain('.join("lib").join("a-coder")');
		expect(cli).toContain('format!("a-coder{}", suffix)');
		expect(cli).toContain('for name in ["a-coder", "pi"]');
		expect(cli).not.toContain('"a-coder-cli"');

		const bootstrap = read("desktop-app/src-tauri/src/bootstrap.rs");
		expect(bootstrap).toContain('install_dir.join("lib").join("a-coder")');
		expect(bootstrap).toContain('symlink("../lib/a-coder/pi", &command)');
		expect(bootstrap).toContain('symlink("../cli/lib/a-coder/pi", &legacy)');
		expect(bootstrap).not.toContain('"a-coder-cli"');

		const tauri = JSON.parse(read("desktop-app/src-tauri/tauri.conf.json")) as {
			readonly productName?: string;
			readonly app?: { readonly windows?: readonly { readonly title?: string }[] };
		};
		expect(tauri.productName).toBe("A-Coder Desktop");
		expect(tauri.app?.windows?.[0]?.title).toBe("A-Coder Desktop");
	});

	it("pins the a-coder bin while preserving config paths and environment variables", () => {
		const pkg = JSON.parse(read("packages/coding-agent/package.json")) as {
			readonly bin?: Record<string, string>;
			readonly piConfig?: {
				readonly name?: string;
				readonly configDir?: string;
				readonly userConfigDir?: string;
				readonly envPrefix?: string;
			};
		};
		expect(pkg.bin).toEqual({ "a-coder": "./dist/cli.js" });
		expect(pkg.piConfig).toMatchObject({
			name: "a-coder",
			configDir: ".a-coder-cli",
			userConfigDir: ".a-coder/cli",
			envPrefix: "A_CODER_CLI",
		});
		const localRelease = read("scripts/local-release.mjs");
		expect(localRelease).toContain('join("node_modules", ".bin", "a-coder")');
		expect(localRelease).not.toContain('"a-coder-cli"');
	});
});
