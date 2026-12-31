// The app's API and facet kinds, shared by the server process and each worker process. `API.modules` maps the
// specifiers plugins import to this process's modules; the app kit keeps them external in facet builds and hands
// these objects to each facet when it evaluates.

import type { AppApi, AppKind } from "@earendil-works/chord/app";
import type { HostPackages } from "@earendil-works/chord/plugins";
import * as server from "./api/v1/server.ts";
import * as web from "./api/v1/web.ts";
import * as worker from "./api/v1/worker.ts";
import * as v1 from "./api/v1.ts";

/**
 * The host packages of the engine the plugins import under `chord.external` (`@earendil-works/pi-coding-agent/...`):
 * the engine itself registers them at start (`registerEngineModules`), as the modules it already holds. In a compiled
 * binary they are the embedded ones: a plugin resolving the package from disk would load a second copy whose own
 * imports have no `node_modules` to resolve from. The platform does not import them itself: by bare name through the
 * workspace, that pulls a second copy of the engine into the binary.
 */

/** Registers the engine's exported modules under their package specifiers; called once by the engine at start. */
export function registerEngineModules(modules: HostPackages): void {
	Object.assign(API.modules, modules);
}

export const API: AppApi = {
	name: "@earendil-works/a-coder-platform",
	versions: ["v1"],
	modules: {
		"@earendil-works/a-coder-platform/v1": v1,
		"@earendil-works/a-coder-platform/v1/server": server,
		"@earendil-works/a-coder-platform/v1/worker": worker,
		"@earendil-works/a-coder-platform/v1/web": web,
	},
};

export const KINDS: Readonly<Record<string, AppKind>> = {
	server: { platform: "node" },
	worker: { platform: "node" },
	web: {
		platform: "browser",
		// Host packages the desktop renderer supplies to plugin web facets; builds keep these imports external.
		packages: {
			react: {},
			"react/jsx-runtime": {},
			"react-dom": {},
			"react-dom/client": {},
			"lucide-react": {},
			"monaco-editor": {},
			zustand: {},
			"zustand/middleware": {},
			"@a-coder/plugin-ui": {},
			// The realtime voice protocol, which plugin web facets import; the desktop renderer supplies it (web-facets).
			"@earendil-works/a-coder-platform/v1/realtime": {},
			"@tauri-apps/api/core": {},
			"@tauri-apps/api/event": {},
			"@tauri-apps/plugin-shell": {},
			"@xterm/xterm": {},
			"@xterm/addon-fit": {},
			"@xterm/addon-web-links": {},
			three: {},
			"@react-three/fiber": {},
		},
	},
};
