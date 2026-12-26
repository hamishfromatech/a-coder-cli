// Open Terminal sandbox subpath for host plugins: client, credential file helpers, settings resolution and the
// coding-agent default agent directory, without loading the CLI entrypoint.

export { getAgentDir } from "../../config.ts";
export {
	createOpenTerminalClient,
	OPEN_TERMINAL_KEY_FILE,
	OpenTerminalClient,
	type OpenTerminalClientOptions,
	type OpenTerminalConfig,
	OpenTerminalError,
	type OpenTerminalFeatures,
	type OpenTerminalSettings,
	type ResolvedOpenTerminalSettings,
	readOpenTerminalApiKey,
	resolveOpenTerminalSettings,
	writeOpenTerminalApiKey,
} from "./client.ts";
