import type { FacetSelf } from "@earendil-works/chord";
import { describe, expect, it } from "vitest";
import {
	Apps,
	appView,
	CodingRailActions,
	CodingRailSections,
	type ComponentEntry,
	Components,
	ComposerParts,
	componentOf,
	composeApps,
	composeComponents,
	composerPart,
	defineComponent,
	defineFacet,
	EntryRenderers,
	entryRenderer,
	FileViewers,
	fileViewer,
	ModeViews,
	modeView,
	PreferenceSections,
	preferenceSection,
	type RegistryTable,
	RightSidebarPanels,
	railAction,
	rightSidebarPanel,
	SessionParts,
	sessionPart,
	setComponentTokenHost,
	ThingPages,
	TitleBarItems,
	ToolCards,
	thingPage,
	titleBarItem,
	toolCard,
	WorkspacePages,
	workspacePage,
} from "../src/api/v1/web.ts";

const Empty = () => null;

function table<C>(entries: readonly { readonly plugin: string; readonly value: C }[]): RegistryTable<C> {
	return entries.map(({ plugin, value }) => ({ plugin, version: 1, value }));
}

function collectingSelf(): { self: FacetSelf; contributions: { registry: string; value: unknown }[] } {
	const contributions: { registry: string; value: unknown }[] = [];
	const self = {
		contribute(registry: { readonly name: string }, value: unknown) {
			contributions.push({ registry: registry.name, value });
		},
	} as unknown as FacetSelf;
	return { self, contributions };
}

describe("web component tokens", () => {
	it("defines tokens that delegate to the installed host renderer", () => {
		const token = defineComponent<{ readonly label: string }>("acoder.test-badge");
		expect(token.kind).toBe("acoder.component-token");
		expect(token.name).toBe("acoder.test-badge");
		const calls: { token: string; label: string }[] = [];
		const uninstall = setComponentTokenHost((hosted, props) => {
			calls.push({ token: hosted.name, label: (props as { readonly label: string }).label });
			return null;
		});
		try {
			expect(token({ label: "hello" })).toBeNull();
			expect(calls).toEqual([{ token: "acoder.test-badge", label: "hello" }]);
		} finally {
			uninstall();
		}
		expect(token({ label: "after" })).toBeNull();
	});

	it("prefers replacements over plain implementations and reports duplicates naming both plugins", () => {
		const token = defineComponent<Record<string, never>>("acoder.test-card");
		const other = defineComponent<Record<string, never>>("acoder.test-other");
		const PlainA = () => null;
		const PlainB = () => null;
		const Replacement = () => null;
		const ReplacementTwo = () => null;
		const entries: ComponentEntry[] = [componentOf(token, PlainA), componentOf(other, PlainB)];
		const tableEntries = table([
			{ plugin: "alpha", value: [entries[0]!, componentOf(other, PlainA)] },
			{ plugin: "beta", value: [componentOf(token, PlainB)] },
			{ plugin: "gamma", value: [componentOf(token, Replacement, { replaces: true })] },
			{ plugin: "omega", value: [componentOf(token, ReplacementTwo, { replaces: true })] },
		]);
		const conflicts: string[] = [];
		const resolved = composeComponents(tableEntries, {
			report: (conflict) => conflicts.push(`${conflict.message} [${conflict.plugins.join(",")}]`),
		});
		expect(resolved.get("acoder.test-card")?.value.component).toBe(Replacement);
		expect(resolved.get("acoder.test-other")?.value.component).toBe(PlainA);
		expect(resolved.get("acoder.test-card")?.value.replaces).toBe(true);
		expect(conflicts).toEqual([
			'"acoder.test-card" is contributed twice [alpha,beta]',
			'"acoder.test-card" is contributed twice [gamma,omega]',
		]);
	});

	it("exports the registry tokens and helper contributions under stable names", () => {
		expect(Components.name).toBe("acoder.components");
		expect(ThingPages.name).toBe("acoder.things.pages");
		expect(WorkspacePages.name).toBe("acoder.things.workspace-pages");
		expect(Apps.name).toBe("acoder.apps");
		expect(CodingRailSections.name).toBe("acoder.coding.rail-sections");
		expect(CodingRailActions.name).toBe("acoder.coding.rail-actions");
		expect(SessionParts.name).toBe("acoder.session.parts");
		expect(ComposerParts.name).toBe("acoder.composer.parts");
		expect(EntryRenderers.name).toBe("acoder.transcript.entry-renderers");
		expect(ToolCards.name).toBe("acoder.transcript.tool-cards");
		expect(FileViewers.name).toBe("acoder.files.viewers");
		expect(PreferenceSections.name).toBe("acoder.preferences.sections");
		expect(TitleBarItems.name).toBe("acoder.title-bar.items");
		expect(RightSidebarPanels.name).toBe("acoder.right-sidebar.panels");
		expect(ModeViews.name).toBe("acoder.mode-views");
	});
});

describe("web registry helpers", () => {
	it("batches array contributions per registry within one facet", () => {
		const facet = defineFacet((_host, self) => {
			thingPage(self, { kind: "acoder.note", title: "Note" });
			thingPage(self, { kind: "acoder.board", title: "Board" });
			workspacePage(self, { kind: "acoder.project", title: "Project" });
			appView(self, { id: "board", title: "Board", component: Empty });
			railAction(self, { id: "a", title: "A", order: 1, run: async () => {} });
			composerPart(self, { slot: "controls", part: "p.one", component: Empty });
			composerPart(self, { slot: "controls", part: "p.two", component: Empty });
			entryRenderer(self, "acoder.entry", Empty);
			entryRenderer(self, { kind: "acoder.entry2" }, Empty);
			toolCard(self, "first_tool", { component: Empty });
			toolCard(self, "second_tool", { component: Empty });
			fileViewer(self, { viewer: "v", title: "V", extensions: ["v"], holds: "text", component: Empty });
			preferenceSection(self, { name: "prefs", title: "Prefs", component: Empty });
			titleBarItem(self, { id: "chip", title: "Chip", component: Empty });
			rightSidebarPanel(self, { id: "learn", title: "Learn", component: Empty });
			modeView(self, { id: "ide", component: Empty });
			sessionPart(self, { slot: "header", part: "header", component: Empty });
			sessionPart(self, { slot: "side", part: "side", title: "Side", component: Empty });
		});
		const { self, contributions } = collectingSelf();
		const setup = facet.setup as unknown as (host: object, self: FacetSelf) => void;
		setup({}, self);
		expect(contributions).toHaveLength(13);
		const byRegistry = new Map(contributions.map(({ registry, value }) => [registry, value as unknown[]]));
		expect(byRegistry.get(ThingPages.name)?.map((entry) => (entry as { kind: string }).kind)).toEqual([
			"acoder.note",
			"acoder.board",
		]);
		expect(byRegistry.get(WorkspacePages.name)).toHaveLength(1);
		expect(byRegistry.get(Apps.name)).toHaveLength(1);
		expect(byRegistry.get(CodingRailActions.name)).toHaveLength(1);
		expect(byRegistry.get(ComposerParts.name)).toHaveLength(2);
		expect(byRegistry.get(EntryRenderers.name)?.map((entry) => (entry as { kind: string }).kind)).toEqual([
			"acoder.entry",
			"acoder.entry2",
		]);
		expect(byRegistry.get(ToolCards.name)?.map((entry) => (entry as { tool: string }).tool)).toEqual([
			"first_tool",
			"second_tool",
		]);
		expect(byRegistry.get(SessionParts.name)).toHaveLength(2);
		expect(byRegistry.get(RightSidebarPanels.name)).toHaveLength(1);
		expect(byRegistry.get(ModeViews.name)).toHaveLength(1);
	});

	it("composes apps keeping the first by plugin name and picks the first listed app", () => {
		const conflicts: string[] = [];
		const apps = composeApps(
			table([
				{
					plugin: "alpha",
					value: [
						{ id: "hidden", title: "Hidden", component: Empty, listed: false },
						{ id: "board", title: "Board", component: Empty },
					],
				},
				{ plugin: "beta", value: [{ id: "board", title: "Beta board", component: Empty }] },
			]),
			{ report: (conflict) => conflicts.push(conflict.message) },
		);
		expect(apps.byId.get("board")?.plugin).toBe("alpha");
		expect(apps.byId.get("board")?.value.title).toBe("Board");
		expect(apps.first?.id).toBe("board");
		expect(conflicts).toEqual(['"board" is contributed twice']);
	});
});
