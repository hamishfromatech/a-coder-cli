#!/usr/bin/env node
/**
 * Ensure virtual-office-ui has its pinned dependencies installed.
 *
 * Why this exists: `npm run check` type-checks desktop-app, whose
 * FloorView.tsx imports `../../../../virtual-office-ui/src`, so tsc resolves
 * 'three', '@react-three/fiber' and friends from that folder's own
 * node_modules. A fresh checkout has none of them, and check used to die with
 * TS2307/TS7006 errors in virtual-office-ui/src/office3d.tsx until someone
 * manually ran `npm ci --ignore-scripts` inside the folder.
 *
 * Why not an npm workspace: CI installs this folder standalone (see the
 * "Install virtual-office-ui dependencies" steps in .github/workflows/ci.yml,
 * build-binaries.yml and desktop-build.yml), and running `npm ci` inside a
 * directory that is a root-workspace member destructively prunes the root
 * node_modules down to that folder's tree. Standalone mode with this folder's
 * committed package-lock.json is the arrangement every workflow already
 * assumes, so keep it.
 *
 * The guard makes this a no-op when deps are present; only a first run on a
 * fresh checkout touches the network (a short `npm ci`, ~10s warm/cold).
 */

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const voDir = join(repoRoot, "virtual-office-ui");
const requiredDeps = ["three", "@react-three/fiber", "@types/three"];

const missing = requiredDeps.filter((dep) => !existsSync(join(voDir, "node_modules", dep)));
if (missing.length === 0) {
	process.exit(0);
}

console.error(`bootstrap-virtual-office-ui: installing virtual-office-ui pinned deps (${missing.join(", ")} missing)`);

// Windows ships npm as npm.cmd; spawn without a shell cannot resolve the bare name.
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

const result = spawnSync(npm, ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], {
	cwd: voDir,
	stdio: "inherit",
});

if (result.error) {
	console.error(`bootstrap-virtual-office-ui: failed to launch npm (${result.error.message})`);
	process.exit(1);
}
if (result.status !== 0) {
	console.error(`bootstrap-virtual-office-ui: npm ci in virtual-office-ui exited with ${result.status}`);
	process.exit(result.status ?? 1);
}

console.error("bootstrap-virtual-office-ui: done");
