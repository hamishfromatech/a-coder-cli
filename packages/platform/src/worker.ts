// A session worker's entry: the kit opens the session's store and files in its directory, connects to the server
// with the principal the server minted, and loads the plugins' worker facets.
//
// Two ways a worker of this kind starts, one `openWorker()` call:
// - Under Node, Chord forks (a bundle of) this file as the entry: it opens the worker at once, below.
// - A compiled binary (Bun `--compile`) has no entry file to fork: Chord re-runs the executable with
//   `CHORD_WORKER_EMBEDDED` set, and the CLI entry imports `./worker-entry.ts` (the opening without this file's
//   call to it) and calls `openWorker()` there. That import is static: the build resolves it, where a dynamic one
//   would look for the package on disk.

import { openWorker } from "./worker-entry.ts";

openWorker();
