import { type FSWatcher, type WatchListener, watch } from "node:fs";

export const FS_WATCH_RETRY_DELAY_MS = 5000;

/**
 * Bun's macOS fs.watch backend runs a CoreFoundation run-loop thread
 * (`CFThreadLoop`). Its teardown is unstable in the shipped Bun runtime and can
 * abort in pthread TSD cleanup while process exit waits to join that thread.
 * Poll instead on Darwin under Bun; Node's fs.watch remains for dev/tests.
 */
export function shouldPollDarwinWatchers(
	platform: NodeJS.Platform = process.platform,
	versions: NodeJS.ProcessVersions = process.versions,
): boolean {
	return platform === "darwin" && typeof versions.bun === "string";
}

export function closeWatcher(watcher: FSWatcher | null | undefined): void {
	if (!watcher) {
		return;
	}

	try {
		watcher.close();
	} catch {
		// Ignore watcher close errors
	}
}

export function watchWithErrorHandler(
	path: string,
	listener: WatchListener<string>,
	onError: () => void,
): FSWatcher | null {
	try {
		const watcher = watch(path, listener);
		watcher.on("error", onError);
		return watcher;
	} catch {
		onError();
		return null;
	}
}
