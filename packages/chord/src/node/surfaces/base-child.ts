// The base process's child: builds and scans run here, in a process of its own (slice 7c §5, decision "A surface's
// base is built in a child"), answering one request over the IPC link its fork made.
//
// As a file (`base-child.js`, what `base-process.ts` forks under Node) it opens at once. A compiled binary (Bun
// `--compile`) has no entry file to fork: the app's CLI entry imports this module statically and calls `runBaseChild()`
// when it was re-run as the embedded base child (`CHORD_BASE_CHILD_EMBEDDED`); a static import is one the build
// resolves, where a dynamic one would look for the package on disk.

import type { BaseAnswer, BaseRequest } from "./base-process.ts";
import { buildHere } from "./bundle.ts";
import { scanHere } from "./node-base.ts";

/** Answers one build or scan request over this process's IPC link, then exits. */
export function runBaseChild(): void {
	process.once("message", (request: BaseRequest) => {
		const work: Promise<BaseAnswer> =
			request.kind === "build"
				? buildHere(request).then((bundle) => ({ kind: "built", bundle }))
				: scanHere(request.entry, request.conditions).then((inputs) => ({ kind: "scanned", inputs }));
		void work.then(answer, (error: unknown) => answer(failure(error)));
	});
}

function answer(message: BaseAnswer): void {
	process.send?.(message, () => process.exit(0));
}

function failure(error: unknown): BaseAnswer {
	const { errors, warnings } = (typeof error === "object" && error !== null ? error : {}) as {
		readonly errors?: unknown;
		readonly warnings?: unknown;
	};
	const message = error instanceof Error ? error.message : String(error);
	return { kind: "failed", message, errors: errors ?? [], warnings: warnings ?? [] };
}

// Forked as the base child under Node (a bundle of this file, with the IPC link its fork made): open at once. A
// compiled binary re-runs its executable with `CHORD_BASE_CHILD_EMBEDDED` and the CLI entry calls `runBaseChild()`
// itself, so the marker means this import is not the fork.
if (typeof process.send === "function" && process.env.CHORD_BASE_CHILD_EMBEDDED !== "1") runBaseChild();
