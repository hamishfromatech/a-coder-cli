// Points esbuild at the native binary the release archive ships beside the engine (`esbuild/esbuild[.exe]`).
//
// The engine's compiled bundle embeds esbuild's JavaScript, but esbuild's JS locates its native binary through
// `require.resolve` of the `esbuild` / `@esbuild/<platform>` packages in node_modules — which a shipped engine has
// none of (a dev checkout only works because the repo's node_modules is at or above the cwd). esbuild reads
// `ESBUILD_BINARY_PATH` once, when its module is evaluated, so this must run before any module that imports esbuild:
// the Bun entry imports this file first.

import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

if (process.env.ESBUILD_BINARY_PATH === undefined && import.meta.url.includes("/$bunfs/")) {
	const file = join(dirname(process.execPath), "esbuild", process.platform === "win32" ? "esbuild.exe" : "esbuild");
	if (existsSync(file)) process.env.ESBUILD_BINARY_PATH = file;
}
