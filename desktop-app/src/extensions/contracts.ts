// Desktop-side types for the platform web extension contracts. The registry names and shapes mirror
// `packages/platform/src/api/v1/web.ts`; plugin web facets contribute through those helpers and the desktop host
// composes the same registries by name.

import type { ComponentType, ReactNode } from "react";

export type WebComponent<P = Record<string, never>> = ComponentType<P>;

export type RouteShape<V> = {
	parse(piece: readonly string[]): { readonly value: V; readonly inner: readonly string[] } | undefined;
	format(value: V): readonly string[];
};

export type ViewRoute<V> = { readonly value: V; readonly piece: readonly string[] };

export type TableItem<I> = { readonly value: I; readonly plugin: string };

export const REGISTRY = {
	components: "acoder.components",
	thingPages: "acoder.things.pages",
	workspacePages: "acoder.things.workspace-pages",
	apps: "acoder.apps",
	codingRailSections: "acoder.coding.rail-sections",
	codingRailActions: "acoder.coding.rail-actions",
	sessionParts: "acoder.session.parts",
	composerParts: "acoder.composer.parts",
	entryRenderers: "acoder.transcript.entry-renderers",
	toolCards: "acoder.transcript.tool-cards",
	fileViewers: "acoder.files.viewers",
	preferenceSections: "acoder.preferences.sections",
	titleBarItems: "acoder.title-bar.items",
	rightSidebarPanels: "acoder.right-sidebar.panels",
	modeViews: "acoder.mode-views",
} as const;

export type ComponentToken<Props extends object = object> = ((props: Props) => ReactNode) & {
	readonly kind: "acoder.component-token";
	readonly name: string;
	readonly "~props"?: (props: Props) => Props;
};

export type ComponentEntry = {
	readonly token: ComponentToken<object>;
	readonly component: WebComponent<object>;
	readonly replaces?: true;
};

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

export type RailActionContext = Record<string, unknown>;
export type RailActionLinks = { readonly open: (path: string) => void };

export type RailAction = {
	readonly id: string;
	readonly title: string;
	readonly order: number;
	readonly appliesTo?: (row: RailRow) => boolean;
	readonly run: (row: RailRow, ctx: RailActionContext, links: RailActionLinks) => Promise<void>;
};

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

export type ToolCallStatus = "pending" | "running" | "success" | "error" | "done" | "parked" | "cancelled" | "interrupted";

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

export type ModeViewProps = { readonly projectPath: string; readonly cwd?: string };

export type ModeViewEntry = {
	readonly id: string;
	readonly title?: string;
	readonly component: WebComponent<ModeViewProps>;
};

export type ComponentTokenChildrenProps = { readonly id?: string; readonly children?: ReactNode };
