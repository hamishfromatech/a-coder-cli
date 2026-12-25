// Publishing plugin web facets for the desktop renderer: web kind builds are served as one manifest of plugin scripts
// (by content digest) under `<dataDir>/server/web-facets/`. The platform server's `web` rollout step publishes after
// every apply, and the built-in `web` plugin's server facet reads these files for the renderer.

import { createHash } from "node:crypto";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PluginFailure, ReloadReport } from "@earendil-works/chord";
import type { PluginScript } from "@earendil-works/chord/plugins";

/** One published plugin web facet as the manifest lists it. */
export type PublishedWebFacet = {
	readonly name: string;
	readonly digest: string;
	readonly css?: string;
};

/** The manifest served at `/api/web/facets`; `version` changes whenever any plugin's script or stylesheet did. */
export type WebFacetManifest = {
	readonly version: string;
	readonly plugins: readonly PublishedWebFacet[];
};

/** One published script body, served at `/api/web/facets/:name/:digest`. */
export type PublishedWebFacetScript = {
	readonly name: string;
	readonly digest: string;
	readonly source: string;
};

type Entry = PublishedWebFacet & { readonly source: string };

export type WebFacetPublication = {
	readonly plugins: ReloadReport["plugins"];
	readonly failed: readonly PluginFailure[];
};

/** Where web facet scripts and the manifest are stored (`<dataDir>/server/web-facets`). */
export function webFacetsDir(dataDir: string): string {
	return join(dataDir, "server", "web-facets");
}

export function webFacetScriptFile(dataDir: string, name: string, digest: string): string {
	return join(webFacetsDir(dataDir), `${encodeURIComponent(name).replace(/%/g, "_")}-${digest}.js`);
}

export class WebFacetPublisher {
	readonly #dataDir: string;
	#entries = new Map<string, Entry>();
	#manifest: WebFacetManifest = { version: digestOf([]), plugins: [] };
	#queue: Promise<void> = Promise.resolve();

	constructor(dataDir: string) {
		this.#dataDir = dataDir;
	}

	/** The manifest of the last publication in this process. */
	manifest(): WebFacetManifest {
		return this.#manifest;
	}

	/**
	 * Takes `scripts` (the complete web kind set) as the current one: writes each successful script and the manifest.
	 * Failed builds keep a plugin's previous script when it had one; a plugin gone from the set is removed.
	 */
	async publish(scripts: readonly PluginScript[]): Promise<WebFacetPublication> {
		const failed: PluginFailure[] = [];
		const next = new Map<string, Entry>();
		for (const { plugin, built } of [...scripts].sort((a, b) => a.plugin.name.localeCompare(b.plugin.name))) {
			if (built.kind === "script") {
				next.set(plugin.name, {
					name: plugin.name,
					digest: built.digest,
					...(built.css === undefined ? {} : { css: built.css.text }),
					source: built.source,
				});
				continue;
			}
			failed.push({ plugin: plugin.name, error: new Error(built.errors.join("\n")) });
			const kept = this.#entries.get(plugin.name);
			if (kept !== undefined) next.set(plugin.name, kept);
		}
		const before = this.#entries;
		const added = [...next.keys()].filter((name) => !before.has(name));
		const changed = [...next]
			.filter(([name, now]) => {
				const old = before.get(name);
				return old !== undefined && (old.digest !== now.digest || old.css !== now.css || old.source !== now.source);
			})
			.map(([name]) => name);
		const removed = [...before.keys()].filter((name) => !next.has(name));
		this.#entries = next;
		const plugins = [...next.values()]
			.map(({ name, digest, css }) => ({ name, digest, ...(css === undefined ? {} : { css }) }))
			.sort((a, b) => a.name.localeCompare(b.name));
		this.#manifest = { version: digestOf(plugins), plugins };
		const write = async (): Promise<void> => {
			const dir = webFacetsDir(this.#dataDir);
			await mkdir(dir, { recursive: true, mode: 0o700 });
			for (const entry of next.values()) {
				const target = webFacetScriptFile(this.#dataDir, entry.name, entry.digest);
				const temp = `${target}.${process.pid}.tmp`;
				await writeFile(temp, entry.source, { mode: 0o600 });
				await rename(temp, target);
			}
			const manifestPath = join(dir, "manifest.json");
			const temp = `${manifestPath}.${process.pid}.tmp`;
			await writeFile(temp, `${JSON.stringify(this.#manifest, null, 2)}\n`, { mode: 0o600 });
			await rename(temp, manifestPath);
		};
		const run = this.#queue.then(write, write);
		this.#queue = run.then(
			() => undefined,
			() => undefined,
		);
		await run;
		return { plugins: { added, changed, removed }, failed };
	}
}

function digestOf(plugins: readonly PublishedWebFacet[]): string {
	return createHash("sha256")
		.update(JSON.stringify(plugins.map(({ name, digest, css }) => [name, digest, css ?? null])))
		.digest("hex");
}
