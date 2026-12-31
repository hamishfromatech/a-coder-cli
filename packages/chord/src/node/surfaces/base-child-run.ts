// What the base child does: answer one build or scan request over this process's IPC link, then exit.
//
// Kept apart from `base-child.ts` (its entry) so that importing `runBaseChild` from the app's compiled CLI entry
// does not carry the entry's auto-run side effect: every child the server forks (a plugin worker too) has an IPC
// link, so a module that opens whenever `process.send` exists would answer the worker's start message and exit.

import type { BaseAnswer, BaseRequest } from "./base-process.ts";
import { buildHere } from "./bundle.ts";
import { scanHere } from "./node-base.ts";

/** Answers one build or scan request over this process's IPC link, then exits. */
export function runBaseChild(): void {
	// A compiled binary's event loop is not held open by the IPC listener alone: without this the process would
	// drain and exit 0 before its request arrives. It exits explicitly once it answered `answer`.
	setInterval(() => {}, 1 << 30);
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
