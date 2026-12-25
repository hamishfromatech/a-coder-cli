import {
	createContext,
	createElement,
	useContext,
	useEffect,
	useSyncExternalStore,
	type ReactNode,
} from "react";
import {
	REGISTRY,
	type AppsValue,
	type CodingRailSection,
	type ComponentEntry,
	type ComponentToken,
	type ComposerPart,
	type EntryRendererEntry,
	type FileViewer,
	type ModeViewEntry,
	type PreferenceSection,
	type RightSidebarPanelEntry,
	type RailAction,
	type SessionPart,
	type TableItem,
	type ThingPageEntry,
	type TitleBarItemEntry,
	type ToolCardEntry,
	type WebComponent,
	type WorkspacePageEntry,
} from "./contracts.ts";
import { defaultExtensionHost, ExtensionHost, type ExtensionConflict } from "./host.ts";

const TOKEN_HOST = Symbol.for("acoder.component-token-host");

const HostContext = createContext<ExtensionHost>(defaultExtensionHost);

function TokenHostResolver({ token, props }: { token: ComponentToken<object>; props: object }): ReactNode {
	const component = useComponent(token);
	if (component === undefined) return null;
	return createElement(component, props);
}

function installTokenHost(): void {
	const globals = globalThis as Record<symbol, unknown>;
	if (typeof globals[TOKEN_HOST] === "function") return;
	globals[TOKEN_HOST] = (token: ComponentToken<object>, props: object) =>
		createElement(TokenHostResolver, { token, props });
}

installTokenHost();

/** Provides an ExtensionHost to the shell; omitting it uses the default host. */
export function ExtensionProvider({
	host = defaultExtensionHost,
	children,
}: {
	host?: ExtensionHost;
	children: ReactNode;
}) {
	useEffect(() => {
		installTokenHost();
	}, []);
	return <HostContext.Provider value={host}>{children}</HostContext.Provider>;
}

export function useExtensionHost(): ExtensionHost {
	return useContext(HostContext);
}

function useHostVersion(host: ExtensionHost): number {
	return useSyncExternalStore(host.subscribe, host.getVersion, host.getVersion);
}

export function useExtensionConflicts(): readonly ExtensionConflict[] {
	const host = useExtensionHost();
	useHostVersion(host);
	return host.getConflicts();
}

export function useComponents(): ReadonlyMap<string, TableItem<ComponentEntry>> {
	const host = useExtensionHost();
	useHostVersion(host);
	return host.components();
}

export function useComponent<Props extends object>(token: ComponentToken<Props>): WebComponent<Props> | undefined {
	const components = useComponents();
	return components.get(token.name)?.value.component as WebComponent<Props> | undefined;
}

export function useThingPages(): ReadonlyMap<string, TableItem<ThingPageEntry>> {
	const host = useExtensionHost();
	useHostVersion(host);
	return host.thingPages();
}

export function useWorkspacePages(): ReadonlyMap<string, TableItem<WorkspacePageEntry>> {
	const host = useExtensionHost();
	useHostVersion(host);
	return host.workspacePages();
}

export function useApps(): AppsValue {
	const host = useExtensionHost();
	useHostVersion(host);
	return host.apps();
}

export function useCodingRailSections(slot?: CodingRailSection["slot"]): readonly TableItem<CodingRailSection>[] {
	const host = useExtensionHost();
	useHostVersion(host);
	const sections = host.codingRailSections();
	return slot === undefined ? sections : sections.filter(({ value }) => value.slot === slot);
}

export function useRailActions(): readonly TableItem<RailAction>[] {
	const host = useExtensionHost();
	useHostVersion(host);
	return host.codingRailActions();
}

export function useSessionParts(slot?: SessionPart["slot"]): readonly TableItem<SessionPart>[] {
	const host = useExtensionHost();
	useHostVersion(host);
	const parts = host.sessionParts();
	return slot === undefined ? parts : parts.filter(({ value }) => value.slot === slot);
}

export function useComposerParts(slot?: ComposerPart["slot"]): readonly TableItem<ComposerPart>[] {
	const host = useExtensionHost();
	useHostVersion(host);
	const parts = host.composerParts();
	return slot === undefined ? parts : parts.filter(({ value }) => value.slot === slot);
}

export function useEntryRenderers(): ReadonlyMap<string, TableItem<EntryRendererEntry>> {
	const host = useExtensionHost();
	useHostVersion(host);
	return host.entryRenderers();
}

export function useToolCards(): ReadonlyMap<string, TableItem<ToolCardEntry>> {
	const host = useExtensionHost();
	useHostVersion(host);
	return host.toolCards();
}

export function useFileViewers(): ReadonlyMap<string, TableItem<FileViewer>> {
	const host = useExtensionHost();
	useHostVersion(host);
	return host.fileViewers();
}

export function usePreferenceSections(): readonly TableItem<PreferenceSection>[] {
	const host = useExtensionHost();
	useHostVersion(host);
	return host.preferenceSections();
}

export function useTitleBarItems(slot?: "start" | "end"): readonly TableItem<TitleBarItemEntry>[] {
	const host = useExtensionHost();
	useHostVersion(host);
	const items = host.titleBarItems();
	return slot === undefined ? items : items.filter(({ value }) => (value.slot ?? "start") === slot);
}

export function useRightSidebarPanels(): readonly TableItem<RightSidebarPanelEntry>[] {
	const host = useExtensionHost();
	useHostVersion(host);
	return host.rightSidebarPanels();
}

export function useModeViews(): ReadonlyMap<string, TableItem<ModeViewEntry>> {
	const host = useExtensionHost();
	useHostVersion(host);
	return host.modeViews();
}

export function useModeView<Props extends object>(id: string): WebComponent<Props> | undefined {
	const views = useModeViews();
	return views.get(id)?.value.component as WebComponent<Props> | undefined;
}

export { REGISTRY, defaultExtensionHost, ExtensionHost };
