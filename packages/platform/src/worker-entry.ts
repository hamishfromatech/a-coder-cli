// Opens a session worker: the kit opens the session's store and files in its directory, connects to the server with
// the principal the server minted, and loads the plugins' worker facets. Called by `worker.ts` (the entry Chord forks
// under Node) and by the engine's compiled CLI entry when it is re-run as an embedded worker.

import { startWorker } from "@earendil-works/chord/app";
import { API, KINDS } from "./config.ts";

export function openWorker(): void {
	startWorker({
		api: API,
		kinds: KINDS,
		onError: (error) => console.error("worker:", error),
	});
	// A compiled binary (Bun `--compile`) does not hold its event loop open for the IPC message listener alone: the
	// process would drain and exit 0 before its start message arrives. Hold it until the kit ends the process itself
	// (it exits explicitly on shutdown and on a fatal error).
	setInterval(() => {}, 1 << 30);
}
