// Page-only API v1 (`@earendil-works/a-coder-platform/v1/web`). Plugins declare web facets against these contracts;
// the desktop renderer (and later the browser page host) composes the registries by registry name. All registry
// contributions in this module are arrays so one facet can contribute many entries through `defineFacet`'s batching.

import type { FacetSelf } from "@earendil-works/chord";
import {
	type ComposeContext,
	keyedEntries,
	orderedEntries,
	type RegistryTable,
	type TableItem,
} from "@earendil-works/chord";
import type { ComponentType, ReactNode } from "react";
import * as v1 from "../v1.ts";

export * from "../v1.ts";
export { keyedEntries, orderedEntries };

/** A platform server response for page hosts that call owner routes directly. */
export type PlatformClientResponse<T = unknown> = {
	readonly status: number;
	readonly body: T;
};

/**
 * Page-host default for authenticated platform routes: same-origin fetch. Desktop replaces this through its
 * host module shim (Rust proxy); the PWA host supplies its token and direct fetch implementation.
 */
export async function platformRequest<T = unknown>(
	method: string,
	path: string,
	body?: unknown,
): Promise<PlatformClientResponse<T>> {
	const response = await fetch(path, {
		method,
		headers: body === undefined ? undefined : { "content-type": "application/json" },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	const text = await response.text();
	return { status: response.status, body: (text === "" ? undefined : parseResponseBody(text)) as T };
}

/** Raw bytes from an authenticated platform route (media previews, downloads). */
export type PlatformBytesResponse = {
	readonly status: number;
	readonly mime: string;
	readonly bytes: Uint8Array;
	readonly text?: string;
};

/** Authenticated bytes request: same-origin fetch in browsers; desktop replaces it through its host module shim. */
export async function platformRequestBytes(method: string, path: string): Promise<PlatformBytesResponse> {
	const response = await fetch(path, { method });
	const mime = response.headers.get("content-type") ?? "application/octet-stream";
	if (response.status >= 200 && response.status < 300) {
		return { status: response.status, mime, bytes: new Uint8Array(await response.arrayBuffer()) };
	}
	return { status: response.status, mime, bytes: new Uint8Array(), text: await response.text() };
}

/** Routes answer JSON on success and the plain-text reason on failure; the text is kept so callers can report it. */
function parseResponseBody(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}
export type { ComposeContext, RegistryTable, TableItem };

/** A page component supplied by a plugin. Structural so the platform package needs no React runtime. */
export type WebComponent<P = Record<string, never>> = ComponentType<P>;

/** A route piece a view formats and parses (segments of the address after the thing/workspace/app id). */
export type RouteShape<V> = {
	parse(piece: readonly string[]): { readonly value: V; readonly inner: readonly string[] } | undefined;
	format(value: V): readonly string[];
};

/** A view shape's parsed value, as a route host hands it to a component. */
export type ViewRoute<V> = { readonly value: V; readonly piece: readonly string[] };

// ---------------------------------------------------------------------------------------------------------------
// Component tokens. A token is both its registry key and a React component that renders the implementation the host
// composed. The host installs the renderer through a Symbol.for slot so plugin bundles never import host React code.
// ---------------------------------------------------------------------------------------------------------------

export type ComponentToken<Props extends object = object> = ((props: Props) => ReactNode) & {
	readonly kind: "acoder.component-token";
	readonly name: string;
	readonly "~props"?: (props: Props) => Props;
};

type ComponentTokenHost = (token: ComponentToken<object>, props: object) => ReactNode;
const TOKEN_HOST = Symbol.for("acoder.component-token-host");

function componentTokenHost(): ComponentTokenHost | undefined {
	const value = (globalThis as Record<symbol, unknown>)[TOKEN_HOST];
	return typeof value === "function" ? (value as ComponentTokenHost) : undefined;
}

/** Installs (or removes) the host's token renderer. Returns an uninstall that is a no-op when replaced. */
export function setComponentTokenHost(host: ComponentTokenHost | undefined): () => void {
	const globals = globalThis as Record<symbol, unknown>;
	globals[TOKEN_HOST] = host;
	return () => {
		if (globals[TOKEN_HOST] === host) globals[TOKEN_HOST] = undefined;
	};
}

/** Defines a component token named `name`; its props are the component's by type. */
export function defineComponent<Props extends object>(name: string): ComponentToken<Props> {
	const token = ((props: Props) =>
		componentTokenHost()?.(token as unknown as ComponentToken<object>, props) ?? null) as ComponentToken<Props>;
	Object.defineProperties(token, {
		kind: { value: "acoder.component-token" },
		name: { value: name },
	});
	return token;
}

/** One component implementation offered for a token. `replaces` wins over plain implementations. */
export type ComponentEntry = {
	readonly token: ComponentToken<object>;
	readonly component: WebComponent<object>;
	readonly replaces?: true;
};

export function componentOf<Props extends object>(
	token: ComponentToken<Props>,
	component: WebComponent<Props>,
	options: { readonly replaces?: true } = {},
): ComponentEntry {
	const entry: ComponentEntry =
		options.replaces === true
			? {
					token: token as unknown as ComponentToken<object>,
					component: component as unknown as WebComponent<object>,
					replaces: true,
				}
			: {
					token: token as unknown as ComponentToken<object>,
					component: component as unknown as WebComponent<object>,
				};
	return entry;
}

export const Components = v1.defineRegistry<readonly ComponentEntry[], ReadonlyMap<string, TableItem<ComponentEntry>>>(
	"acoder.components",
	{ version: 1 },
);

/**
 * Resolves the component table: per token the first `replaces` wins, else the first plain implementation. Duplicates
 * of either kind are reported naming both plugins; the earlier plugin name wins.
 */
export function composeComponents(
	table: RegistryTable<readonly ComponentEntry[]>,
	{ report }: ComposeContext,
): ReadonlyMap<string, TableItem<ComponentEntry>> {
	type Candidate = { readonly item: TableItem<ComponentEntry>; readonly key: number };
	const replacements = new Map<string, Candidate>();
	const plains = new Map<string, Candidate>();
	let sequence = 0;
	for (const entry of table) {
		for (const component of entry.value) {
			const item: TableItem<ComponentEntry> = { value: component, plugin: entry.plugin };
			const key = component.token.name;
			const bucket = component.replaces === true ? replacements : plains;
			const existing = bucket.get(key);
			if (existing !== undefined) {
				if (existing.key > sequence) {
					bucket.set(key, { item: existing.item, key: sequence });
					report({ message: `"${key}" is contributed twice`, plugins: [item.plugin, existing.item.plugin] });
				} else {
					report({ message: `"${key}" is contributed twice`, plugins: [existing.item.plugin, item.plugin] });
				}
				sequence += 1;
				continue;
			}
			const kept: Candidate = { item, key: sequence };
			bucket.set(key, kept);
			sequence += 1;
		}
	}
	const result = new Map<string, TableItem<ComponentEntry>>();
	const keys = new Set([...replacements.keys(), ...plains.keys()]);
	for (const key of keys) {
		const chosen = replacements.get(key) ?? plains.get(key);
		if (chosen !== undefined) result.set(key, chosen.item);
	}
	return result;
}

// ---------------------------------------------------------------------------------------------------------------
// Thing and workspace pages.
// ---------------------------------------------------------------------------------------------------------------

export type ThingViewProps = {
	readonly thing: string;
	readonly workspace: string;
	readonly route?: ViewRoute<unknown>;
};

export type ThingViewEntry = {
	readonly id: string;
	readonly title?: string;
	readonly component: WebComponent<ThingViewProps>;
	readonly read?: readonly string[];
};

export type ThingPageEntry = {
	readonly kind: string;
	readonly title?: string;
	readonly icon?: WebComponent;
	readonly views?: readonly ThingViewEntry[];
	readonly settings?: WebComponent<{ readonly thing: string; readonly workspace: string }>;
	readonly status?: WebComponent<{ readonly thing: string; readonly workspace: string }>;
	readonly make?: WebComponent;
	readonly hiddenLine?: string;
	readonly configuration?: boolean;
};

export const ThingPages = v1.defineRegistry<readonly ThingPageEntry[], ReadonlyMap<string, TableItem<ThingPageEntry>>>(
	"acoder.things.pages",
	{ version: 1 },
);

/** Registers a thing kind's page look (title, icon, views, Settings/status parts, make step). */
export function thingPage(self: Pick<FacetSelf, "contribute">, entry: ThingPageEntry): void {
	self.contribute(ThingPages, [entry]);
}

export type WorkspaceViewProps = {
	readonly workspace: string;
	readonly route?: ViewRoute<unknown>;
};

export type WorkspaceViewEntry = {
	readonly id: string;
	readonly title?: string;
	readonly component: WebComponent<WorkspaceViewProps>;
	readonly read?: readonly string[];
};

export type WorkspacePageEntry = {
	readonly kind: string;
	readonly title?: string;
	readonly icon?: WebComponent;
	readonly views?: readonly WorkspaceViewEntry[];
	readonly make?: WebComponent;
	readonly fixedLine?: string;
};

export const WorkspacePages = v1.defineRegistry<
	readonly WorkspacePageEntry[],
	ReadonlyMap<string, TableItem<WorkspacePageEntry>>
>("acoder.things.workspace-pages", { version: 1 });

/** Registers a workspace kind's page look. */
export function workspacePage(self: Pick<FacetSelf, "contribute">, entry: WorkspacePageEntry): void {
	self.contribute(WorkspacePages, [entry]);
}

// ---------------------------------------------------------------------------------------------------------------
// Apps.
// ---------------------------------------------------------------------------------------------------------------

export type AppProps = { readonly route?: ViewRoute<unknown> };

export type AppEntry = {
	readonly id: string;
	readonly title: string;
	readonly icon?: WebComponent;
	readonly component: WebComponent<AppProps>;
	readonly route?: RouteShape<unknown>;
	readonly listed?: boolean;
	readonly chrome?: "app";
};

export type AppsValue = {
	readonly byId: ReadonlyMap<string, TableItem<AppEntry>>;
	readonly first: AppEntry | undefined;
};

export const Apps = v1.defineRegistry<readonly AppEntry[], AppsValue>("acoder.apps", { version: 1 });

/** Composes app registrations: first by plugin name wins an id; `first` is the first listed app. */
export function composeApps(table: RegistryTable<readonly AppEntry[]>, context: ComposeContext): AppsValue {
	const keyed = keyedEntries(
		table,
		(value) => Object.fromEntries(value.map((entry) => [entry.id, entry])),
		context.report,
	);
	return { byId: keyed, first: [...keyed.values()].find(({ value }) => value.listed !== false)?.value };
}

/** Registers a page app. */
export function appView(self: Pick<FacetSelf, "contribute">, entry: AppEntry): void {
	self.contribute(Apps, [entry]);
}

// ---------------------------------------------------------------------------------------------------------------
// Coding rail sections and row actions.
// ---------------------------------------------------------------------------------------------------------------

export type RailRow = {
	readonly kind: "workspace" | "thing" | "session";
	readonly id: string;
	readonly workspace?: string;
	readonly thing?: string;
	readonly workspaceKind?: string;
	readonly thingKind?: string;
	readonly name: string;
	readonly path?: readonly string[];
};

export type CodingRailSectionProps = { readonly root: string; readonly model: unknown };

export type CodingRailSection = {
	readonly part: string;
	readonly order: number;
	readonly component: WebComponent<CodingRailSectionProps>;
} & ({ readonly slot: "header"; readonly title?: never } | { readonly slot: "body"; readonly title?: string });

export const CodingRailSections = v1.defineRegistry<readonly CodingRailSection[], readonly CodingRailSection[]>(
	"acoder.coding.rail-sections",
	{ version: 1 },
);

/** Contributes a rail section; the host orders by `order` with ties in plugin order. */
export function codingRailSection(self: Pick<FacetSelf, "contribute">, section: CodingRailSection): void {
	self.contribute(CodingRailSections, [section]);
}

export type RailActionContext = Record<string, unknown>;
export type RailActionLinks = { readonly open: (path: string) => void };

export type RailAction = {
	readonly id: string;
	readonly title: string;
	readonly order: number;
	readonly appliesTo?: (row: RailRow) => boolean;
	readonly run: (row: RailRow, ctx: RailActionContext, links: RailActionLinks) => Promise<void>;
};

export const CodingRailActions = v1.defineRegistry<readonly RailAction[], readonly RailAction[]>(
	"acoder.coding.rail-actions",
	{ version: 1 },
);

/** Contributes a rail row menu action. */
export function railAction(self: Pick<FacetSelf, "contribute">, action: RailAction): void {
	self.contribute(CodingRailActions, [action]);
}

// ---------------------------------------------------------------------------------------------------------------
// Session, composer and transcript parts.
// ---------------------------------------------------------------------------------------------------------------

export type SessionPartProps = { readonly session: string; readonly conversation?: string };
export type SidePartProps = {
	readonly session: string;
	readonly conversation?: string;
	readonly piece: readonly string[];
	readonly onPiece?: (piece: readonly string[]) => void;
};

export type SessionPart =
	| {
			readonly slot: "header";
			readonly part: string;
			readonly order?: number;
			readonly component: WebComponent<SessionPartProps>;
	  }
	| {
			readonly slot: "side";
			readonly part: string;
			readonly title?: string;
			readonly icon?: WebComponent;
			readonly order?: number;
			readonly placement?: "beside" | "over";
			readonly opens?: "menu" | "auto";
			readonly component: WebComponent<SidePartProps>;
	  };

export const SessionParts = v1.defineRegistry<readonly SessionPart[], readonly SessionPart[]>("acoder.session.parts", {
	version: 1,
});

/** Contributes a session header item or side view. */
export function sessionPart(self: Pick<FacetSelf, "contribute">, part: SessionPart): void {
	self.contribute(SessionParts, [part]);
}

export type ComposerPartProps = {
	readonly session?: string;
	readonly conversation?: string;
	readonly text?: string;
};

export type AttacherProps = {
	readonly onAttach?: (files: readonly File[]) => void;
};

export type TextSourceItem = { readonly key: string; readonly label: string; readonly insert: string };
export type TextSourceReport = {
	readonly query: string;
	readonly done?: boolean;
	readonly error?: string;
	readonly items: readonly TextSourceItem[];
};
export type TextSourceProps = {
	readonly query: string;
	readonly report: (found: TextSourceReport) => void;
};

export type ComposerPart =
	| {
			readonly slot: "controls" | "footer" | "below";
			readonly part: string;
			readonly order?: number;
			readonly component: WebComponent<ComposerPartProps>;
	  }
	| {
			readonly slot: "attach";
			readonly part: string;
			readonly order?: number;
			readonly component: WebComponent<AttacherProps>;
	  }
	| {
			readonly slot: "suggestions";
			readonly part: string;
			readonly order?: number;
			readonly trigger: string;
			readonly title?: string;
			readonly component: WebComponent<TextSourceProps>;
	  };

export const ComposerParts = v1.defineRegistry<readonly ComposerPart[], readonly ComposerPart[]>(
	"acoder.composer.parts",
	{ version: 1 },
);

/** Contributes a composer part. */
export function composerPart(self: Pick<FacetSelf, "contribute">, part: ComposerPart): void {
	self.contribute(ComposerParts, [part]);
}

export type EntryRecordLike = Record<string, unknown> & { readonly id?: string; readonly kind?: string };

export type EntryRendererProps<D = unknown> = {
	readonly entry: { readonly kind: string; readonly data: D };
	readonly committed?: EntryRecordLike;
	readonly session: string;
	readonly conversation?: string;
};

export type EntryRendererEntry = {
	readonly kind: string;
	readonly component: WebComponent<EntryRendererProps>;
};

export const EntryRenderers = v1.defineRegistry<
	readonly EntryRendererEntry[],
	ReadonlyMap<string, TableItem<EntryRendererEntry>>
>("acoder.transcript.entry-renderers", { version: 1 });

/** Registers the renderer for an entry kind. */
export function entryRenderer<D>(
	self: Pick<FacetSelf, "contribute">,
	entry: string | { readonly kind: string },
	component: WebComponent<EntryRendererProps<D>>,
): void {
	const kind = typeof entry === "string" ? entry : entry.kind;
	self.contribute(EntryRenderers, [{ kind, component: component as unknown as WebComponent<EntryRendererProps> }]);
}

export type ToolCallStatus =
	| "pending"
	| "running"
	| "success"
	| "error"
	| "done"
	| "parked"
	| "cancelled"
	| "interrupted";

export type ToolCallView = {
	readonly id?: string;
	readonly name: string;
	readonly arguments: Record<string, unknown>;
	readonly status?: ToolCallStatus;
	readonly result?: unknown;
	readonly details?: unknown;
};

export type ToolCardProps = {
	readonly call: ToolCallView;
	readonly session?: string;
	readonly conversation?: string;
};

export type ToolCard = {
	readonly component: WebComponent<ToolCardProps>;
	readonly order?: number;
};

export type ToolCardEntry = { readonly tool: string; readonly card: ToolCard };

export const ToolCards = v1.defineRegistry<readonly ToolCardEntry[], ReadonlyMap<string, TableItem<ToolCardEntry>>>(
	"acoder.transcript.tool-cards",
	{ version: 1 },
);

/** Gives a tool's calls a custom card in every transcript. */
export function toolCard(self: Pick<FacetSelf, "contribute">, tool: string, card: ToolCard): void {
	self.contribute(ToolCards, [{ tool, card }]);
}

// ---------------------------------------------------------------------------------------------------------------
// File viewers and preferences.
// ---------------------------------------------------------------------------------------------------------------

export type ViewedFile = {
	readonly name: string;
	readonly path: string;
	readonly size: number;
	readonly text: () => Promise<string | undefined>;
};

export type ViewerStatus =
	| { readonly kind: "loading" }
	| { readonly kind: "shown" }
	| { readonly kind: "failed"; readonly text: string };

export type FileViewerProps = {
	readonly file: ViewedFile;
	readonly onStatus: (status: ViewerStatus) => void;
	readonly line?: number;
};

export type FileViewer = {
	readonly viewer: string;
	readonly title: string;
	readonly extensions: readonly string[];
	readonly holds: "text" | "bytes";
	readonly component: WebComponent<FileViewerProps>;
};

export const FileViewers = v1.defineRegistry<readonly FileViewer[], ReadonlyMap<string, TableItem<FileViewer>>>(
	"acoder.files.viewers",
	{ version: 1 },
);

/** Adds a file viewer for the given lower-case extensions. */
export function fileViewer(self: Pick<FacetSelf, "contribute">, viewer: FileViewer): void {
	self.contribute(FileViewers, [viewer]);
}

export type PreferenceSectionProps = {
	readonly piece: readonly string[];
	readonly onPiece?: (piece: readonly string[]) => void;
};

export type PreferenceSection = {
	readonly name: string;
	readonly title: string;
	readonly icon?: WebComponent;
	readonly order?: number;
	readonly component: WebComponent<PreferenceSectionProps>;
};

export const PreferenceSections = v1.defineRegistry<readonly PreferenceSection[], readonly PreferenceSection[]>(
	"acoder.preferences.sections",
	{ version: 1 },
);

/** Adds a section to Settings under the plugin's group. */
export function preferenceSection(self: Pick<FacetSelf, "contribute">, section: PreferenceSection): void {
	self.contribute(PreferenceSections, [section]);
}

// ---------------------------------------------------------------------------------------------------------------
// Title bar items.
// ---------------------------------------------------------------------------------------------------------------

export type TitleBarItemProps = {
	readonly session?: string;
	readonly workspace?: string;
};

export type TitleBarItemEntry = {
	readonly id: string;
	readonly title?: string;
	readonly slot?: "start" | "end";
	readonly order?: number;
	readonly component: WebComponent<TitleBarItemProps>;
};

export const TitleBarItems = v1.defineRegistry<readonly TitleBarItemEntry[], readonly TitleBarItemEntry[]>(
	"acoder.title-bar.items",
	{ version: 1 },
);

/** Contributes a control to the window title bar. */
export function titleBarItem(self: Pick<FacetSelf, "contribute">, item: TitleBarItemEntry): void {
	self.contribute(TitleBarItems, [item]);
}

/** Component token for a single title-bar control placed by a view. */
export const TitleBarItem = defineComponent<{ readonly id?: string; readonly children?: ReactNode }>(
	"acoder.title-bar-item",
);
// ---------------------------------------------------------------------------------------------------------------
// Right sidebar panels.
// ---------------------------------------------------------------------------------------------------------------

export type RightSidebarPanelProps = { readonly projectPath: string | null; readonly sessionId?: string | null };

export type RightSidebarPanelEntry = {
	readonly id: string;
	readonly title: string;
	readonly short?: string;
	readonly icon?: WebComponent<{ readonly className?: string; readonly "aria-hidden"?: boolean }>;
	readonly order?: number;
	readonly indicator?: WebComponent;
	readonly component: WebComponent<RightSidebarPanelProps>;
};

export const RightSidebarPanels = v1.defineRegistry<
	readonly RightSidebarPanelEntry[],
	readonly RightSidebarPanelEntry[]
>("acoder.right-sidebar.panels", { version: 1 });

/** Contributes a right-sidebar panel (tab and content) to the shell. */
export function rightSidebarPanel(self: Pick<FacetSelf, "contribute">, panel: RightSidebarPanelEntry): void {
	self.contribute(RightSidebarPanels, [panel]);
}
// ---------------------------------------------------------------------------------------------------------------
// Full-shell mode views.
// ---------------------------------------------------------------------------------------------------------------

export type ModeViewProps = { readonly projectPath: string; readonly cwd?: string };

export type ModeViewEntry = {
	readonly id: string;
	readonly title?: string;
	readonly component: WebComponent<ModeViewProps>;
};

export const ModeViews = v1.defineRegistry<readonly ModeViewEntry[], ReadonlyMap<string, TableItem<ModeViewEntry>>>(
	"acoder.mode-views",
	{ version: 1 },
);

/** Contributes a full-shell mode view (for example the IDE workspace). */
export function modeView(self: Pick<FacetSelf, "contribute">, entry: ModeViewEntry): void {
	self.contribute(ModeViews, [entry]);
}
