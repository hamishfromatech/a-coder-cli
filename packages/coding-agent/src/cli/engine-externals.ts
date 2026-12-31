// The engine's modules the platform's plugins import under `chord.external` (`@earendil-works/pi-coding-agent/...`,
// `@earendil-works/pi-ai`), registered with the platform as this process's own instances. In a compiled binary (Bun
// `--compile`) they are the embedded modules: resolving the package from disk would load a second copy whose own
// imports have no `node_modules` to resolve from. Both the server and a plugin worker (the same binary re-run) call it.

import { registerEngineModules } from "@earendil-works/a-coder-platform/v1/server";
import * as piAi from "@earendil-works/pi-ai";
import * as piAiCompat from "@earendil-works/pi-ai/compat";
import * as durable from "../core/durable/runner.ts";
import * as inference from "../core/inference/index.ts";
import * as learn from "../core/learn/index.ts";
import * as models from "../core/model-catalog.ts";
import * as openTerminal from "../core/open-terminal/index.ts";
import * as tasks from "../core/tasks/index.ts";
import * as voice from "../core/voice-local/index.ts";
import * as engine from "../index.ts";
import * as rpcMode from "../modes/rpc/rpc-mode.ts";

const ENGINE_PACKAGE = "@earendil-works/pi-coding-agent";

/** Registers the engine's exported modules under the specifiers the platform's plugins import. */
export function registerEngineExternals(): void {
	registerEngineModules({
		"@earendil-works/pi-ai": piAi,
		"@earendil-works/pi-ai/compat": piAiCompat,
		[ENGINE_PACKAGE]: engine,
		[`${ENGINE_PACKAGE}/durable`]: durable,
		[`${ENGINE_PACKAGE}/inference`]: inference,
		[`${ENGINE_PACKAGE}/learn`]: learn,
		[`${ENGINE_PACKAGE}/models`]: models,
		[`${ENGINE_PACKAGE}/open-terminal`]: openTerminal,
		[`${ENGINE_PACKAGE}/rpc-mode`]: rpcMode,
		[`${ENGINE_PACKAGE}/tasks`]: tasks,
		[`${ENGINE_PACKAGE}/voice`]: voice,
	});
}
