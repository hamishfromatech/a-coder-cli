/**
 * `a-coder server`, `a-coder reach` and `a-coder platform` — the A-Coder platform server and its local controls.
 *
 * `server` starts the loopback platform server; its subcommands map to the platform CLI:
 *   a-coder server [--data-dir <dir>] [--root <plugins>] [--port <port>]
 *   a-coder server status|apply|stop|paths|help
 *   a-coder server plugin list|on|off|link|unlink|install|new|check ...
 *   a-coder server reach status|on|off ...
 * `a-coder reach ...` is a shortcut for `a-coder server reach ...`; `a-coder platform ...` passes straight through.
 */

import { runPlatformCli } from "@earendil-works/a-coder-platform/cli";
import { registerEngineExternals } from "./engine-externals.ts";

const SERVER_SUBCOMMANDS = new Set([
	"start",
	"status",
	"apply",
	"stop",
	"paths",
	"help",
	"plugin",
	"extension",
	"reach",
	"things",
	"session",
	"sessions",
	"import",
]);

/** Maps the coding-agent CLI arguments to the platform CLI arguments, or undefined when not ours. */
export function platformCliArgs(args: readonly string[]): readonly string[] | undefined {
	const first = args[0];
	if (first === "reach") return ["reach", ...args.slice(1)];
	if (first === "extension") return ["extension", ...args.slice(1)];
	if (first === "things") return ["things", ...args.slice(1)];
	if (first === "session" || first === "sessions") return ["session", ...args.slice(1)];
	if (first === "import") return ["import", ...args.slice(1)];
	if (first === "platform") {
		const rest = args.slice(1);
		return rest.length === 0 || rest[0] === "--help" || rest[0] === "-h" ? ["--help"] : rest;
	}
	if (first !== "server") return undefined;
	const second = args[1];
	if (second === undefined || second.startsWith("-") || second === "-h") {
		return ["start", ...args.slice(1)];
	}
	if (SERVER_SUBCOMMANDS.has(second)) return [second, ...args.slice(2)];
	return ["start", ...args.slice(1)];
}

export async function handlePlatformCommand(args: string[]): Promise<boolean> {
	const mapped = platformCliArgs(args);
	if (mapped === undefined) return false;
	registerEngineExternals();
	const code = await runPlatformCli(mapped);
	process.exit(code);
}
