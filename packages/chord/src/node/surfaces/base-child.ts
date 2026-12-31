// The base process's child: builds and scans run here, in a process of its own (slice 7c §5, decision "A surface's
// base is built in a child"), answering one request over the IPC link its fork made.
//
// As a file (`base-child.js`, what `base-process.ts` forks under Node) it opens at once: a forked base child has an
// IPC link. A compiled binary (Bun `--compile`) has no entry file to fork: the app's CLI entry imports `runBaseChild`
// from `./base-child-run.ts` (no auto-run) and calls it when it was re-run with `CHORD_BASE_CHILD_EMBEDDED`.

import { runBaseChild } from "./base-child-run.ts";

if (typeof process.send === "function" && process.env.CHORD_BASE_CHILD_EMBEDDED !== "1") runBaseChild();
