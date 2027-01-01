#!/usr/bin/env node
// First: esbuild reads ESBUILD_BINARY_PATH when its module is evaluated (imported below through Chord).
import "./esbuild-env.ts";
import { openWorker } from "@earendil-works/a-coder-platform/worker";
import { runBaseChild } from "@earendil-works/chord/surfaces";
import { registerBunOAuthFlows } from "@earendil-works/pi-ai/bun-oauth";
import { registerEngineExternals } from "../cli/engine-externals.ts";

import { APP_NAME } from "../config.ts";

process.title = APP_NAME;
process.emitWarning = (() => {}) as typeof process.emitWarning;

// The platform server this binary runs forks plugin workers and surface base children. Under Node those are entry
// files; a compiled binary (Bun `--compile`) has none on disk, so Chord re-runs this executable with a marker and the
// entry opens the worker or the base child instead of the CLI. The imports are static: the build resolves them, where
// a dynamic import would look for the package on disk.
if (process.env.CHORD_WORKER_EMBEDDED === "1") {
	registerEngineExternals();
	openWorker();
} else if (process.env.CHORD_BASE_CHILD_EMBEDDED === "1") {
	runBaseChild();
} else {
	// Register statically bundled OAuth flows so compiled Bun binaries never hit
	// the runtime dynamic-import fallback in auth/oauth/load.ts (unresolvable
	// from inside the standalone executable, "/$bunfs/root/<bin>").
	registerBunOAuthFlows();

	const { restoreSandboxEnv } = await import("./restore-sandbox-env.ts");

	restoreSandboxEnv();

	await import("./register-bedrock.ts");
	await import("../cli.ts");
}
