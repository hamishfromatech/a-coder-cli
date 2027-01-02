// Loading plugin web facets into the desktop extension host: a compiled facet script is evaluated with host-provided
// modules (React and the platform web API shim), its default facet setup is run, and its registry contributions are
// applied to the host. Scripts are cached by digest so a live apply only evaluates the plugins that changed.

import * as React from "react";
import * as ReactDOM from "react-dom";
import * as jsxRuntime from "react/jsx-runtime";
import {
	platformWebFacetScript,
	platformWebFacets,
	type PlatformWebFacetManifest,
	type PlatformWebFacetScript,
} from "../lib/platform-server.ts";
import { ExtensionHost } from "./host.ts";
import type { RegistryContribution } from "./host.ts";
export type { PlatformWebFacetManifest, PlatformWebFacetScript } from "../lib/platform-server.ts";
import * as webApiShim from "./web-api-shim.ts";
import * as lucide from "lucide-react";
import * as monaco from "monaco-editor";
import * as zustand from "zustand";
import * as zustandMiddleware from "zustand/middleware";
import * as tauriCore from "@tauri-apps/api/core";
import * as tauriEvent from "@tauri-apps/api/event";
import * as tauriShell from "@tauri-apps/plugin-shell";
import * as xterm from "@xterm/xterm";
import * as xtermFit from "@xterm/addon-fit";
import * as xtermLinks from "@xterm/addon-web-links";
import * as three from "three";
import * as r3f from "@react-three/fiber";
import * as sharedUi from "../../../packages/platform/plugins-shared/index.ts";
import * as realtimeProtocol from "@earendil-works/a-coder-platform/v1/realtime";
import { MarkdownTextContent } from "../components/markdown/MarkdownText.tsx";
import { MermaidPreview } from "../components/panels/MermaidPreview.tsx";
const LazyPdfJsPreview = React.lazy(() =>
	import("../components/panels/PdfJsPreview.tsx").then((module) => ({ default: module.PdfJsPreview })),
);

function PdfJsPreview(props: { readonly fullPath: string; readonly onOpenExternal?: () => void }) {
	return React.createElement(
		React.Suspense,
		{
			fallback: React.createElement(
				"div",
				{ className: "flex h-full items-center justify-center text-2xs text-pi-text-muted" },
				"Loading PDF…",
			),
		},
		React.createElement(LazyPdfJsPreview, props),
	);
}
import { PrismLight as SyntaxHighlighter } from "react-syntax-highlighter";
import oneLight from "react-syntax-highlighter/dist/esm/styles/prism/one-light";
import vscDarkPlus from "react-syntax-highlighter/dist/esm/styles/prism/vsc-dark-plus";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { OfficeView as OfficeViewBase, type OfficeViewProps } from "../../../virtual-office-ui/src/index.ts";

// Backdrop images are stored as paths and resolved per render, so the picker and
// resolver live at module scope to keep their identity stable.
const pickOfficeBackdropImage = async (): Promise<string | null> => {
	const picked = await openDialog({
		multiple: false,
		directory: false,
		filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "gif", "avif", "bmp"] }],
	});
	return typeof picked === "string" && picked !== "" ? picked : null;
};

function resolveOfficeImageSrc(value: string): string {
	return /^(https?:|data:|blob:|asset:)/.test(value) ? value : tauriCore.convertFileSrc(value);
}

function HostedOfficeView(props: OfficeViewProps): React.ReactElement {
	return React.createElement(OfficeViewBase, {
		onPickBackdropImage: pickOfficeBackdropImage,
		resolveImageSrc: resolveOfficeImageSrc,
		...props,
	});
}

const pluginUi = {
	...sharedUi,
	MarkdownTextContent,
	MermaidPreview,
	PdfJsPreview,
	SyntaxHighlighter,
	oneLight,
	vscDarkPlus,
	OfficeView: HostedOfficeView,
};

export type WebFacetClient = {
	manifest(): Promise<PlatformWebFacetManifest>;
	script(name: string, digest: string): Promise<PlatformWebFacetScript>;
};

const defaultClient: WebFacetClient = {
	manifest: platformWebFacets,
	script: platformWebFacetScript,
};

type FacetWrapper = (
	require: (specifier: string) => unknown,
	module: { exports: unknown },
	exports: unknown,
) => void;

type FacetModule = {
	readonly setup?: unknown;
};

function hostModules(pluginName: string): Readonly<Record<string, unknown>> {
	const api = webApiShim as unknown as Readonly<Record<string, unknown>>;
	return {
		react: React,
		"react/jsx-runtime": jsxRuntime,
		"react/jsx-dev-runtime": jsxRuntime,
		"react-dom": ReactDOM,
		"@earendil-works/a-coder-platform/v1": api,
		"@earendil-works/a-coder-platform/v1/web": api,
		"@earendil-works/a-coder-platform/v1/realtime": realtimeProtocol,
		"@a-coder/plugin-ui": pluginUi,
		"lucide-react": lucide,
		"monaco-editor": monaco,
		"zustand": zustand,
		"zustand/middleware": zustandMiddleware,
		"@tauri-apps/api/core": tauriCore,
		"@tauri-apps/api/event": tauriEvent,
		"@tauri-apps/plugin-shell": tauriShell,
		"@xterm/xterm": xterm,
		"@xterm/addon-fit": xtermFit,
		"@xterm/addon-web-links": xtermLinks,
		"three": three,
		"@react-three/fiber": r3f,
		"@earendil-works/chord/plugins": {
			pluginFile: (path: string) => {
				throw new Error(`plugin "${pluginName}": pluginFile("${path}") is not available in the desktop renderer`);
			},
		},
	};
}

/**
 * Evaluates one compiled web facet script (Chord's wrapped CommonJS form) and runs its default facet setup, returning
 * the registry contributions it declared. Throws on a bad module shape or setup error.
 */
export function evaluateWebFacet(
	source: string,
	pluginName: string,
	extraModules: Readonly<Record<string, unknown>> = {},
): readonly RegistryContribution[] {
	const base = hostModules(pluginName);
	void extraModules;
	const modules: Readonly<Record<string, unknown>> = base;
	const requireModule = (specifier: string): unknown => {
		if (Object.hasOwn(modules, specifier)) return modules[specifier];
		throw new Error(`plugin "${pluginName}" requires unavailable host package "${specifier}"`);
	};
	let wrapper: FacetWrapper;
	try {
		// The build output is one function expression: `(function (require, module, exports) { ... })`.
		wrapper = new Function(`"use strict"; return ${source};`)() as FacetWrapper;
	} catch (error) {
		throw new Error(
			`plugin "${pluginName}": web facet script did not compile: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	const module = { exports: {} as unknown };
	wrapper(requireModule, module, module.exports);
	const exported = module.exports as { readonly default?: unknown } | null;
	const facet = (exported?.default ?? module.exports) as FacetModule | null;
	if (facet === null || typeof facet !== "object" || typeof facet.setup !== "function") {
		throw new Error(`plugin "${pluginName}": its web facet default export is not a facet (defineFacet)`);
	}
	const contributions: RegistryContribution[] = [];
	const self = {
		contribute(registry: { readonly name: string }, value: unknown) {
			contributions.push({ registry: registry.name, value });
		},
	};
	const host = {
		serve() {},
		references() {
			return { value: [] };
		},
		principalKey() {
			return "";
		},
	};
	facet.setup(host, self);
	return contributions;
}

export type WebFacetLoadResult = {
	readonly version: string;
	readonly applied: readonly string[];
	readonly removed: readonly string[];
	readonly failed: readonly { readonly name: string; readonly error: string }[];
};

export type WebFacetLoaderOptions = {
	readonly onError?: (message: string) => void;
};

/** Keeps the desktop extension host in sync with the platform server's published web facet manifest. */
export class WebFacetLoader {
	readonly #host: ExtensionHost;
	readonly #client: WebFacetClient;
	readonly #onError: ((message: string) => void) | undefined;
	readonly #digests = new Map<string, string>();
	readonly #styles = new Map<string, HTMLStyleElement>();
	readonly #errors = new Map<string, string>();
	#running: Promise<WebFacetLoadResult> | undefined;
	#timer: ReturnType<typeof setInterval> | undefined;

	constructor(host: ExtensionHost, client: WebFacetClient = defaultClient, options: WebFacetLoaderOptions = {}) {
		this.#host = host;
		this.#client = client;
		this.#onError = options.onError;
	}

	/** Evaluation errors by plugin name from the latest refresh. */
	errors(): ReadonlyMap<string, string> {
		return new Map(this.#errors);
	}

	/** Loads the current manifest and applies any new or changed plugin scripts. Concurrent calls share one refresh. */
	refresh(): Promise<WebFacetLoadResult> {
		if (this.#running !== undefined) return this.#running;
		const run = this.#refresh();
		this.#running = run;
		return run.finally(() => {
			if (this.#running === run) this.#running = undefined;
		});
	}

	/** Refreshes now and then every `intervalMs`; returns the stop function. */
	start(intervalMs = 2000): () => void {
		this.#poll();
		this.#timer = setInterval(() => this.#poll(), intervalMs);
		return () => {
			if (this.#timer !== undefined) clearInterval(this.#timer);
			this.#timer = undefined;
		};
	}

	#poll(): void {
		void this.refresh().catch((error: unknown) => {
			const message = error instanceof Error ? error.message : String(error);
			this.#onError?.(message);
		});
	}

	async #refresh(): Promise<WebFacetLoadResult> {
		const manifest = await this.#client.manifest();
		const seen = new Set<string>();
		const applied: string[] = [];
		const removed: string[] = [];
		const failed: { name: string; error: string }[] = [];
		for (const plugin of manifest.plugins) {
			seen.add(plugin.name);
			if (this.#digests.get(plugin.name) === plugin.digest) continue;
			try {
				const script = await this.#client.script(plugin.name, plugin.digest);
				if (script.digest !== plugin.digest) {
					throw new Error(`script digest mismatch (${script.digest} != ${plugin.digest})`);
				}
				const contributions = evaluateWebFacet(script.source, plugin.name);
				this.#host.applyPlugin(plugin.name, contributions);
				this.#digests.set(plugin.name, plugin.digest);
				this.#applyStyle(plugin.name, plugin.digest, plugin.css);
				this.#errors.delete(plugin.name);
				applied.push(plugin.name);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				failed.push({ name: plugin.name, error: message });
				this.#errors.set(plugin.name, message);
				this.#onError?.(message);
			}
		}
		for (const name of [...this.#digests.keys()]) {
			if (seen.has(name)) continue;
			this.#host.removePlugin(name);
			this.#digests.delete(name);
			this.#applyStyle(name, undefined, undefined);
			this.#errors.delete(name);
			removed.push(name);
		}
		return { version: manifest.version, applied, removed, failed };
	}

	#applyStyle(name: string, digest: string | undefined, css: string | undefined): void {
		const existing = this.#styles.get(name);
		if (digest === undefined || css === undefined) {
			existing?.remove();
			this.#styles.delete(name);
			return;
		}
		const style = existing ?? document.createElement("style");
		if (existing === undefined) {
			style.setAttribute("data-plugin-web-facet", name);
			document.head.appendChild(style);
			this.#styles.set(name, style);
		}
		style.setAttribute("data-digest", digest);
		style.textContent = css;
	}
}
