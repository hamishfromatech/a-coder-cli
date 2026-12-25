// The desktop extension host: plugins (and tests) contribute values to named registries; the host composes each
// registry deterministically by plugin name and reports duplicate keys once per conflict. It mirrors Chord's registry
// table helpers without depending on Chord's React/runtime version.

import {
	REGISTRY,
	type AppEntry,
	type AppsValue,
	type CodingRailSection,
	type ComponentEntry,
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

export type RegistryContribution = { readonly registry: string; readonly value: unknown };

export type ExtensionConflict = {
	readonly registry: string;
	readonly message: string;
	readonly plugins: readonly string[];
};

type Report = (conflict: { readonly message: string; readonly plugins: readonly string[] }) => void;

type RegistryEntry = {
	readonly plugin: string;
	readonly index: number;
	readonly value: unknown;
};

function itemsOf<T>(value: unknown): readonly T[] {
	if (Array.isArray(value)) return value as readonly T[];
	return value === undefined || value === null ? [] : [value as T];
}

export class ExtensionHost {
	private readonly plugins = new Map<string, readonly RegistryContribution[]>();
	private readonly listeners = new Set<() => void>();
	private readonly cache = new Map<string, { readonly version: number; readonly value: unknown }>();
	private conflicts: ExtensionConflict[] = [];
	private conflictKeys = new Set<string>();
	private version = 0;

	readonly subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	};

	readonly getVersion = (): number => this.version;

	/** Replaces one plugin's contributions (live apply / reload). */
	applyPlugin(plugin: string, contributions: readonly RegistryContribution[]): void {
		this.plugins.set(plugin, [...contributions]);
		this.invalidate();
	}

	removePlugin(plugin: string): void {
		if (this.plugins.delete(plugin)) this.invalidate();
	}

	/** Adds one contribution under a plugin name. */
	add(plugin: string, registry: string, value: unknown): void {
		const current = this.plugins.get(plugin) ?? [];
		this.plugins.set(plugin, [...current, { registry, value }]);
		this.invalidate();
	}

	reset(): void {
		this.plugins.clear();
		this.invalidate();
	}

	registeredPlugins(): readonly string[] {
		return [...this.plugins.keys()].sort((a, b) => a.localeCompare(b));
	}

	/** Conflicts found by compositions since the last change of the host. */
	getConflicts(): readonly ExtensionConflict[] {
		return [...this.conflicts];
	}

	components(): ReadonlyMap<string, TableItem<ComponentEntry>> {
		return this.composed(REGISTRY.components, (entries, report) => {
			const replacements = new Map<string, TableItem<ComponentEntry>>();
			const plains = new Map<string, TableItem<ComponentEntry>>();
			for (const entry of entries) {
				for (const component of itemsOf<ComponentEntry>(entry.value)) {
					const key = component.token.name;
					const bucket = component.replaces === true ? replacements : plains;
					const existing = bucket.get(key);
					if (existing !== undefined) {
						report({ message: `"${key}" is contributed twice`, plugins: [existing.plugin, entry.plugin] });
						continue;
					}
					bucket.set(key, { value: component, plugin: entry.plugin });
				}
			}
			const result = new Map<string, TableItem<ComponentEntry>>();
			for (const key of new Set([...replacements.keys(), ...plains.keys()])) {
				const chosen = replacements.get(key) ?? plains.get(key);
				if (chosen !== undefined) result.set(key, chosen);
			}
			return result;
		});
	}

	component(name: string): WebComponent<object> | undefined {
		return this.components().get(name)?.value.component;
	}

	thingPages(): ReadonlyMap<string, TableItem<ThingPageEntry>> {
		return this.composed(REGISTRY.thingPages, (entries, report) =>
			this.keyed<ThingPageEntry>(entries, (entry) => entry.kind, report),
		);
	}

	workspacePages(): ReadonlyMap<string, TableItem<WorkspacePageEntry>> {
		return this.composed(REGISTRY.workspacePages, (entries, report) =>
			this.keyed<WorkspacePageEntry>(entries, (entry) => entry.kind, report),
		);
	}

	apps(): AppsValue {
		return this.composed(REGISTRY.apps, (entries, report) => {
			const byId = this.keyed<AppEntry>(entries, (app) => app.id, report);
			return { byId, first: [...byId.values()].find(({ value }) => value.listed !== false)?.value };
		});
	}

	codingRailSections(): readonly TableItem<CodingRailSection>[] {
		return this.composed(REGISTRY.codingRailSections, (entries, report) =>
			this.keyedOrdered<CodingRailSection>(
				entries,
				(section) => section.part,
				(section) => section.order,
				report,
			),
		);
	}

	codingRailActions(): readonly TableItem<RailAction>[] {
		return this.composed(REGISTRY.codingRailActions, (entries, report) =>
			this.keyedOrdered<RailAction>(
				entries,
				(action) => action.id,
				(action) => action.order,
				report,
			),
		);
	}

	sessionParts(): readonly TableItem<SessionPart>[] {
		return this.composed(REGISTRY.sessionParts, (entries, report) =>
			this.keyedOrdered<SessionPart>(
				entries,
				(part) => part.part,
				(part) => part.order ?? 50,
				report,
			),
		);
	}

	composerParts(): readonly TableItem<ComposerPart>[] {
		return this.composed(REGISTRY.composerParts, (entries, report) =>
			this.keyedOrdered<ComposerPart>(
				entries,
				(part) => part.part,
				(part) => part.order ?? 50,
				report,
			),
		);
	}

	entryRenderers(): ReadonlyMap<string, TableItem<EntryRendererEntry>> {
		return this.composed(REGISTRY.entryRenderers, (entries, report) =>
			this.keyed<EntryRendererEntry>(entries, (entry) => entry.kind, report),
		);
	}

	toolCards(): ReadonlyMap<string, TableItem<ToolCardEntry>> {
		return this.composed(REGISTRY.toolCards, (entries, report) =>
			this.keyed<ToolCardEntry>(entries, (entry) => entry.tool, report),
		);
	}

	fileViewers(): ReadonlyMap<string, TableItem<FileViewer>> {
		return this.composed(REGISTRY.fileViewers, (entries, report) =>
			this.keyed<FileViewer>(entries, (entry) => entry.viewer, report),
		);
	}

	preferenceSections(): readonly TableItem<PreferenceSection>[] {
		return this.composed(REGISTRY.preferenceSections, (entries, report) =>
			this.keyedOrdered<PreferenceSection>(
				entries,
				(section) => section.name,
				(section) => section.order ?? 50,
				report,
			),
		);
	}

	titleBarItems(): readonly TableItem<TitleBarItemEntry>[] {
		return this.composed(REGISTRY.titleBarItems, (entries, report) =>
			this.keyedOrdered<TitleBarItemEntry>(
				entries,
				(item) => item.id,
				(item) => item.order ?? 50,
				report,
			),
		);
	}

	rightSidebarPanels(): readonly TableItem<RightSidebarPanelEntry>[] {
		return this.composed(REGISTRY.rightSidebarPanels, (entries, report) =>
			this.keyedOrdered<RightSidebarPanelEntry>(
				entries,
				(panel) => panel.id,
				(panel) => panel.order ?? 100,
				report,
			),
		);
	}

	modeViews(): ReadonlyMap<string, TableItem<ModeViewEntry>> {
		return this.composed(REGISTRY.modeViews, (entries, report) =>
			this.keyed<ModeViewEntry>(entries, (entry) => entry.id, report),
		);
	}

	/** Forces every built-in registry to compose, collecting all conflicts for diagnostics. */
	composeAll(): void {
		this.components();
		this.thingPages();
		this.workspacePages();
		this.apps();
		this.codingRailSections();
		this.codingRailActions();
		this.sessionParts();
		this.composerParts();
		this.entryRenderers();
		this.toolCards();
		this.fileViewers();
		this.preferenceSections();
		this.titleBarItems();
		this.rightSidebarPanels();
		this.modeViews();
	}

	private composed<T>(registry: string, compose: (entries: readonly RegistryEntry[], report: Report) => T): T {
		const cached = this.cache.get(registry);
		if (cached !== undefined && cached.version === this.version) return cached.value as T;
		const entries = this.entriesFor(registry);
		const value = compose(entries, (conflict) => this.report(registry, conflict));
		this.cache.set(registry, { version: this.version, value });
		return value;
	}

	private entriesFor(registry: string): readonly RegistryEntry[] {
		const entries: RegistryEntry[] = [];
		for (const plugin of this.registeredPlugins()) {
			const list = this.plugins.get(plugin) ?? [];
			for (let index = 0; index < list.length; index += 1) {
				const contribution = list[index];
				if (contribution !== undefined && contribution.registry === registry) {
					entries.push({ plugin, index, value: contribution.value });
				}
			}
		}
		return entries;
	}

	private keyed<I>(entries: readonly RegistryEntry[], keyOf: (item: I) => string, report: Report): Map<string, TableItem<I>> {
		const map = new Map<string, TableItem<I>>();
		for (const entry of entries) {
			for (const item of itemsOf<I>(entry.value)) {
				const key = keyOf(item);
				const existing = map.get(key);
				if (existing !== undefined) {
					report({ message: `"${key}" is contributed twice`, plugins: [existing.plugin, entry.plugin] });
					continue;
				}
				map.set(key, { value: item, plugin: entry.plugin });
			}
		}
		return map;
	}

	private keyedOrdered<I>(
		entries: readonly RegistryEntry[],
		keyOf: (item: I) => string,
		orderOf: (item: I) => number,
		report: Report,
	): readonly TableItem<I>[] {
		type Candidate = { readonly item: TableItem<I>; readonly order: number; readonly plugin: string; readonly sequence: number };
		const map = new Map<string, Candidate>();
		let sequence = 0;
		for (const entry of entries) {
			for (const item of itemsOf<I>(entry.value)) {
				const key = keyOf(item);
				const existing = map.get(key);
				if (existing !== undefined) {
					report({ message: `"${key}" is contributed twice`, plugins: [existing.plugin, entry.plugin] });
					continue;
				}
				map.set(key, {
					item: { value: item, plugin: entry.plugin },
					order: orderOf(item),
					plugin: entry.plugin,
					sequence,
				});
				sequence += 1;
			}
		}
		return [...map.values()]
			.sort((a, b) => a.order - b.order || a.plugin.localeCompare(b.plugin) || a.sequence - b.sequence)
			.map(({ item }) => item);
	}

	private report(registry: string, conflict: { readonly message: string; readonly plugins: readonly string[] }): void {
		const key = `${registry}\u0000${conflict.message}\u0000${conflict.plugins.join(",")}`;
		if (this.conflictKeys.has(key)) return;
		this.conflictKeys.add(key);
		this.conflicts.push({ registry, ...conflict });
	}

	private invalidate(): void {
		this.version += 1;
		this.cache.clear();
		this.conflicts = [];
		this.conflictKeys = new Set();
		for (const listener of [...this.listeners]) listener();
	}
}

/** The host components use when no ExtensionProvider is mounted (tests and first render). */
export const defaultExtensionHost = new ExtensionHost();
