// The host API module a plugin's compiled web facet receives for `@earendil-works/a-coder-platform/v1/web`. It mirrors
// the contract helpers and registry names of the platform package; contributions go straight into the desktop host.

import { platformRequest as requestPlatform, platformRequestBytes as requestPlatformBytes } from "../lib/platform-server.ts";
import type { ComponentToken } from "./contracts.ts";

export type WebFacetRegistry = { readonly kind: "registry"; readonly name: string; readonly version: number };
export type WebFacetSelf = { contribute(registry: WebFacetRegistry, value: unknown): void };
export type WebFacet = { setup(host: unknown, self: WebFacetSelf): void };

export function defineFacet(setup: (host: unknown, self: WebFacetSelf) => void): WebFacet {
	return { setup };
}

export function defineRegistry<C = unknown, V = unknown>(name: string, options: { readonly version: number }): WebFacetRegistry {
	void (null as unknown as C);
	void (null as unknown as V);
	return { kind: "registry", name, version: options.version };
}

export const Components = defineRegistry("acoder.components", { version: 1 });
export const ThingPages = defineRegistry("acoder.things.pages", { version: 1 });
export const WorkspacePages = defineRegistry("acoder.things.workspace-pages", { version: 1 });
export const Apps = defineRegistry("acoder.apps", { version: 1 });
export const CodingRailSections = defineRegistry("acoder.coding.rail-sections", { version: 1 });
export const CodingRailActions = defineRegistry("acoder.coding.rail-actions", { version: 1 });
export const SessionParts = defineRegistry("acoder.session.parts", { version: 1 });
export const ComposerParts = defineRegistry("acoder.composer.parts", { version: 1 });
export const EntryRenderers = defineRegistry("acoder.transcript.entry-renderers", { version: 1 });
export const ToolCards = defineRegistry("acoder.transcript.tool-cards", { version: 1 });
export const FileViewers = defineRegistry("acoder.files.viewers", { version: 1 });
export const PreferenceSections = defineRegistry("acoder.preferences.sections", { version: 1 });
export const TitleBarItems = defineRegistry("acoder.title-bar.items", { version: 1 });
export const RightSidebarPanels = defineRegistry("acoder.right-sidebar.panels", { version: 1 });
export const ModeViews = defineRegistry("acoder.mode-views", { version: 1 });

const TOKEN_HOST = Symbol.for("acoder.component-token-host");

export function defineComponent<Props extends object>(name: string): ComponentToken<Props> {
	const token = ((props: Props) => {
		const host = (globalThis as Record<symbol, unknown>)[TOKEN_HOST];
		if (typeof host !== "function") return null;
		return (host as (token: ComponentToken<object>, props: object) => unknown)(
			token as unknown as ComponentToken<object>,
			props,
		);
	}) as ComponentToken<Props>;
	Object.defineProperties(token, {
		kind: { value: "acoder.component-token" },
		name: { value: name },
	});
	return token;
}

export function componentOf<Props extends object>(
	token: ComponentToken<Props>,
	component: (props: Props) => unknown,
	options: { readonly replaces?: true } = {},
): { readonly token: ComponentToken<object>; readonly component: unknown; readonly replaces?: true } {
	return {
		token: token as unknown as ComponentToken<object>,
		component,
		...(options.replaces === true ? { replaces: true as const } : {}),
	};
}

export function thingPage(self: WebFacetSelf, entry: unknown): void {
	self.contribute(ThingPages, [entry]);
}
export function workspacePage(self: WebFacetSelf, entry: unknown): void {
	self.contribute(WorkspacePages, [entry]);
}
export function appView(self: WebFacetSelf, entry: unknown): void {
	self.contribute(Apps, [entry]);
}
export function codingRailSection(self: WebFacetSelf, section: unknown): void {
	self.contribute(CodingRailSections, [section]);
}
export function railAction(self: WebFacetSelf, action: unknown): void {
	self.contribute(CodingRailActions, [action]);
}
export function sessionPart(self: WebFacetSelf, part: unknown): void {
	self.contribute(SessionParts, [part]);
}
export function composerPart(self: WebFacetSelf, part: unknown): void {
	self.contribute(ComposerParts, [part]);
}
export function entryRenderer(
	self: WebFacetSelf,
	entry: string | { readonly kind: string },
	component: unknown,
): void {
	const kind = typeof entry === "string" ? entry : entry.kind;
	self.contribute(EntryRenderers, [{ kind, component }]);
}
export function toolCard(self: WebFacetSelf, tool: string, card: unknown): void {
	self.contribute(ToolCards, [{ tool, card }]);
}
export function fileViewer(self: WebFacetSelf, viewer: unknown): void {
	self.contribute(FileViewers, [viewer]);
}
export function preferenceSection(self: WebFacetSelf, section: unknown): void {
	self.contribute(PreferenceSections, [section]);
}
export function titleBarItem(self: WebFacetSelf, item: unknown): void {
	self.contribute(TitleBarItems, [item]);
}
export function rightSidebarPanel(self: WebFacetSelf, panel: unknown): void {
	self.contribute(RightSidebarPanels, [panel]);
}
export function modeView(self: WebFacetSelf, entry: unknown): void {
	self.contribute(ModeViews, [entry]);
}

export type PlatformClientResponse<T = unknown> = { readonly status: number; readonly body: T };

/** Authenticated platform server request for plugin web facets: the desktop routes it through the Rust proxy. */
export async function platformRequest<T = unknown>(
	method: string,
	path: string,
	body?: unknown,
): Promise<PlatformClientResponse<T>> {
	return await requestPlatform<T>(method, path, body);
}

export type PlatformBytesResponse = {
	readonly status: number;
	readonly mime: string;
	readonly bytes: Uint8Array;
	readonly text?: string;
};

export async function platformRequestBytes(method: string, path: string): Promise<PlatformBytesResponse> {
	return await requestPlatformBytes(method, path);
}

export const TitleBarItem = defineComponent<Record<string, unknown>>("acoder.title-bar-item");
