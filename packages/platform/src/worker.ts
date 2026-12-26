// A session worker's entry: the kit opens the session's store and files in its directory, connects to the server
// with the principal the server minted, and loads the plugins' worker facets.

import { startWorker } from "@earendil-works/chord/app";
import { API, KINDS } from "./config.ts";

startWorker({
	api: API,
	kinds: KINDS,
	onError: (error) => console.error("worker:", error),
});
