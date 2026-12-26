/**
 * Code mode for the session-scoped Durable harness: a durable session installs the `codemode` tool into the same
 * registry as the coding (and MCP) tools, so a long-lived conversation can write one JavaScript script that calls the
 * tools it was offered instead of issuing one tool call per step.
 *
 * The tool itself is the durable code mode extension (`@earendil-works/pi-durable/codemode`), the same one the project
 * service installs: it records a script's start data and journal so an interrupted script resumes rather than starting
 * over, and it lists the conversation's callable tools in the `codemode` prompt section.
 *
 * The one runtime piece it needs is a sandbox to run scripts in. `CodemodeSandbox` is the Node one — a QuickJS VM in a
 * worker thread, created lazily per script — and it is a seam here so registration can be exercised without starting a
 * worker: tests pass their own sandbox, or none at all and never run a script.
 */

import { CodemodeSandbox, type CodemodeSandboxBase } from "@earendil-works/pi-codemode";
import type { Registry } from "@earendil-works/pi-durable";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";

export interface DurableCodemodeOptions {
	/** Runs the scripts; defaults to `new CodemodeSandbox()` (QuickJS in a worker thread). Test seam. */
	readonly sandbox?: CodemodeSandboxBase;
	/** Estimated tokens the tool declarations in the `codemode` section may use. Default 0: namespaces and names only. */
	readonly inlineBudget?: number;
	/** Give scripts `models.*`: the model catalog, classifiers, and image generation. Default true. */
	readonly models?: boolean;
	/** The token budget of a script's output when its options line sets no `max_output_tokens`. */
	readonly maxOutputTokens?: number;
}

export interface DurableCodemodeInstallation {
	/** Whether code mode was installed; `false` when the session did not ask for it. */
	readonly installed: boolean;
	/**
	 * Names of the tools the extension installed, in install order: `codemode` plus the `pi.codemode.*` tools its
	 * globals call (empty when not installed). Only `codemode` is offered to the model; the rest are script-only.
	 */
	readonly toolNames: readonly string[];
	/**
	 * Close the sandbox, if this installation created it. A sandbox passed in as an option belongs to the caller.
	 * Called when the session closes; idempotent.
	 */
	close(): Promise<void>;
}

const NOT_INSTALLED: DurableCodemodeInstallation = {
	installed: false,
	toolNames: [],
	async close() {},
};

/**
 * Install code mode into `registry` when `options` asks for it: `true` installs with the defaults, an object installs
 * with those settings. Omitted or `false` installs nothing — code mode is opt-in, since it changes what the model is
 * offered and how the prompt reads.
 */
export function installDurableCodemode(
	registry: Registry,
	options?: boolean | DurableCodemodeOptions,
): DurableCodemodeInstallation {
	if (options === undefined || options === false) return NOT_INSTALLED;
	const settings = options === true ? {} : options;
	// The sandbox starts no worker until a script runs, so a session that never writes one costs nothing.
	const owned = settings.sandbox === undefined ? new CodemodeSandbox() : undefined;
	const extension = createCodemodeExtension({
		sandbox: settings.sandbox ?? owned!,
		...(settings.inlineBudget === undefined ? {} : { inlineBudget: settings.inlineBudget }),
		...(settings.models === undefined ? {} : { models: settings.models }),
		...(settings.maxOutputTokens === undefined ? {} : { maxOutputTokens: settings.maxOutputTokens }),
	});
	registry.install(extension);
	return {
		installed: true,
		toolNames: (extension.tools ?? []).map((tool) => tool.name),
		async close() {
			await owned?.close().catch(() => {});
		},
	};
}
