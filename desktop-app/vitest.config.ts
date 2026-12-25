import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

/** Same monaco-root alias as vite.config.ts so tests that reach Monaco workers resolve `@monaco-editor-root`. */
function locateMonacoRoot(): string {
	const require = createRequire(import.meta.url);
	let dir = path.dirname(require.resolve("monaco-editor"));
	for (let steps = 0; steps < 8; steps += 1) {
		if (existsSync(path.join(dir, "package.json"))) return dir;
		const parent = path.dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	return path.resolve("node_modules/monaco-editor");
}

export default defineConfig({
	plugins: [react()],
	resolve: {
		alias: {
			"@monaco-editor-root": locateMonacoRoot(),
			"@a-coder/plugin-ui": fileURLToPath(new URL("../packages/platform/plugins-shared/index.ts", import.meta.url)),
			"@react-three/fiber": fileURLToPath(new URL("./node_modules/@react-three/fiber", import.meta.url)),
			three: fileURLToPath(new URL("./node_modules/three", import.meta.url)),
		},
	},
	test: {
		globals: true,
		environment: "jsdom",
		setupFiles: ["./src/test/setup.ts"],
		include: ["src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}"],
	},
});
