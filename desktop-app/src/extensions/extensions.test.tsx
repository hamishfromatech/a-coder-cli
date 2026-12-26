import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import {
	ExtensionComposerSlot,
	ExtensionProvider,
	ExtensionRailSlot,
	ExtensionSessionHeaderSlot,
	ExtensionTitleBarSlot,
	REGISTRY,
	ExtensionHost,
	type ComponentToken,
	type PreferenceSection,
} from "./index";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
const containers: HTMLElement[] = [];

afterEach(() => {
	for (const root of roots.splice(0)) act(() => root.unmount());
	for (const container of containers.splice(0)) container.remove();
});

function mount(node: React.ReactNode): HTMLElement {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	roots.push(root);
	containers.push(container);
	act(() => root.render(node));
	return container;
}

const TOKEN_HOST = Symbol.for("acoder.component-token-host");

function makeToken<Props extends object>(name: string): ComponentToken<Props> {
	const token = ((props: Props) => {
		const host = (globalThis as Record<symbol, unknown>)[TOKEN_HOST];
		if (typeof host !== "function") return null;
		return (host as (token: ComponentToken<object>, props: object) => React.ReactNode)(
			token as unknown as ComponentToken<object>,
			props,
		);
	}) as unknown as ComponentToken<Props>;
	Object.defineProperties(token, {
		kind: { value: "acoder.component-token" },
		name: { value: name },
	});
	return token;
}

const Empty = () => null;

describe("ExtensionHost composition", () => {
	it("orders sections deterministically by order then plugin name and reports duplicates", () => {
		const first = new ExtensionHost();
		first.applyPlugin("beta", [
			{
				registry: REGISTRY.composerParts,
				value: [
					{ slot: "controls", part: "beta.two", order: 10, component: Empty },
					{ slot: "controls", part: "shared", order: 20, component: Empty },
				],
			},
		]);
		first.applyPlugin("alpha", [
			{
				registry: REGISTRY.composerParts,
				value: [
					{ slot: "controls", part: "alpha.one", order: 50, component: Empty },
					{ slot: "controls", part: "shared", order: 20, component: Empty },
				],
			},
		]);
		const second = new ExtensionHost();
		second.applyPlugin("alpha", [
			{
				registry: REGISTRY.composerParts,
				value: [
					{ slot: "controls", part: "alpha.one", order: 50, component: Empty },
					{ slot: "controls", part: "shared", order: 20, component: Empty },
				],
			},
		]);
		second.applyPlugin("beta", [
			{
				registry: REGISTRY.composerParts,
				value: [
					{ slot: "controls", part: "beta.two", order: 10, component: Empty },
					{ slot: "controls", part: "shared", order: 20, component: Empty },
				],
			},
		]);
		const parts = first.composerParts();
		expect(parts.map(({ value }) => value.part)).toEqual(["beta.two", "shared", "alpha.one"]);
		expect(parts.map(({ plugin }) => plugin)).toEqual(["beta", "alpha", "alpha"]);
		expect(second.composerParts().map(({ value }) => value.part)).toEqual(
			parts.map(({ value }) => value.part),
		);
		expect(first.getConflicts()).toEqual([
			{
				registry: REGISTRY.composerParts,
				message: '"shared" is contributed twice',
				plugins: ["alpha", "beta"],
			},
		]);
	});

	it("resolves component tokens with replacements winning over plain implementations", () => {
		const host = new ExtensionHost();
		const token = makeToken<{ label: string }>("test.card");
		const Plain = ({ label }: { label: string }) => <span>plain:{label}</span>;
		const Replaced = ({ label }: { label: string }) => <span>replaced:{label}</span>;
		const Other = () => <span>other</span>;
		host.applyPlugin("zeta", [
			{ registry: REGISTRY.components, value: [{ token, component: Plain }, { token: makeToken("test.other"), component: Other }] },
		]);
		expect(host.component("test.card")).toBe(Plain);

		host.applyPlugin("beta", [{ registry: REGISTRY.components, value: [{ token, component: Replaced, replaces: true }] }]);
		expect(host.component("test.card")).toBe(Replaced);
		expect(host.getConflicts()).toEqual([]);

		const Token = token;
		const container = mount(
			<ExtensionProvider host={host}>
				<Token label="hello" />
			</ExtensionProvider>,
		);
		expect(container.textContent).toBe("replaced:hello");

		// A second plain implementation from another plugin is reported and does not win.
		host.applyPlugin("alpha", [{ registry: REGISTRY.components, value: [{ token, component: Plain }] }]);
		expect(host.component("test.card")).toBe(Replaced);
		expect(host.getConflicts()).toEqual([
			{
				registry: REGISTRY.components,
				message: '"test.card" is contributed twice',
				plugins: ["alpha", "zeta"],
			},
		]);
	});

	it("reports duplicate replacements naming both plugins", () => {
		const host = new ExtensionHost();
		const token = makeToken("dup.replace");
		const One = () => <span>one</span>;
		const Two = () => <span>two</span>;
		host.applyPlugin("second", [
			{ registry: REGISTRY.components, value: [{ token, component: Two, replaces: true }] },
		]);
		host.applyPlugin("first", [
			{ registry: REGISTRY.components, value: [{ token, component: One, replaces: true }] },
		]);
		expect(host.component("dup.replace")).toBe(One);
		expect(host.getConflicts()).toEqual([
			{
				registry: REGISTRY.components,
				message: '"dup.replace" is contributed twice',
				plugins: ["first", "second"],
			},
		]);
	});

	it("composes every registry kind and collects conflicts in one pass", () => {
		const host = new ExtensionHost();
		host.applyPlugin("alpha", [
			{
				registry: REGISTRY.thingPages,
				value: [
					{ kind: "acoder.note", title: "Note", views: [{ id: "main", component: Empty }] },
				],
			},
			{
				registry: REGISTRY.workspacePages,
				value: [{ kind: "acoder.project", title: "Project", views: [{ id: "overview", component: Empty }] }],
			},
			{
				registry: REGISTRY.apps,
				value: [
					{ id: "zeta", title: "Zeta", component: Empty, listed: false },
					{ id: "board", title: "Board", component: Empty },
				],
			},
			{
				registry: REGISTRY.codingRailSections,
				value: [
					{ part: "alpha.body", slot: "body", order: 20, title: "Pinned", component: Empty },
					{ part: "alpha.header", slot: "header", order: 5, component: Empty },
				],
			},
			{
				registry: REGISTRY.codingRailActions,
				value: [
					{
						id: "alpha.open",
						title: "Open",
						order: 10,
						run: async () => {},
					},
				],
			},
			{
				registry: REGISTRY.sessionParts,
				value: [
					{ slot: "header", part: "alpha.status", component: Empty },
					{ slot: "side", part: "alpha.side", title: "Side", order: 20, component: Empty },
				],
			},
			{
				registry: REGISTRY.entryRenderers,
				value: [{ kind: "alpha.entry", component: Empty }],
			},
			{
				registry: REGISTRY.toolCards,
				value: [{ tool: "alpha_tool", card: { component: Empty } }],
			},
			{
				registry: REGISTRY.fileViewers,
				value: [
					{
						viewer: "alpha.text",
						title: "Text",
						extensions: ["txt"],
						holds: "text",
						component: Empty,
					},
				],
			},
			{
				registry: REGISTRY.preferenceSections,
				value: [{ name: "alpha-prefs", title: "Alpha prefs", order: 30, component: Empty }],
			},
			{
				registry: REGISTRY.titleBarItems,
				value: [{ id: "alpha.chip", slot: "end", order: 10, component: Empty }],
			},
		]);
		host.applyPlugin("beta", [
			{ registry: REGISTRY.thingPages, value: [{ kind: "acoder.note", title: "Beta note" }] },
			{ registry: REGISTRY.apps, value: [{ id: "board", title: "Beta board", component: Empty }] },
			{ registry: REGISTRY.titleBarItems, value: [{ id: "alpha.chip", slot: "end", component: Empty }] },
			{ registry: REGISTRY.toolCards, value: [{ tool: "alpha_tool", card: { component: Empty } }] },
		]);
		host.composeAll();
		const conflicts = host.getConflicts();
		expect(conflicts.map((conflict) => `${conflict.registry}:${conflict.plugins.join("+")}`)).toEqual([
			`${REGISTRY.thingPages}:alpha+beta`,
			`${REGISTRY.apps}:alpha+beta`,
			`${REGISTRY.toolCards}:alpha+beta`,
			`${REGISTRY.titleBarItems}:alpha+beta`,
		]);

		expect(host.thingPages().get("acoder.note")?.plugin).toBe("alpha");
		expect(host.workspacePages().get("acoder.project")?.value.views?.[0]?.id).toBe("overview");
		expect(host.apps().byId.get("board")?.plugin).toBe("alpha");
		expect(host.apps().first?.id).toBe("board");
		expect(host.codingRailSections().map(({ value }) => value.part)).toEqual(["alpha.header", "alpha.body"]);
		expect(host.codingRailActions().map(({ value }) => value.id)).toEqual(["alpha.open"]);
		expect(host.sessionParts().map(({ value }) => value.part)).toEqual(["alpha.side", "alpha.status"]);
		expect(host.entryRenderers().get("alpha.entry")?.plugin).toBe("alpha");
		expect(host.toolCards().get("alpha_tool")?.plugin).toBe("alpha");
		expect(host.fileViewers().get("alpha.text")?.value.extensions).toEqual(["txt"]);
		expect(host.preferenceSections().map(({ value }) => value.name)).toEqual(["alpha-prefs"]);
		expect(host.titleBarItems().map(({ value }) => value.id)).toEqual(["alpha.chip"]);
	});

	it("applies plugin changes live and notifies subscribers", () => {
		const host = new ExtensionHost();
		const versions: number[] = [];
		const unsubscribe = host.subscribe(() => versions.push(host.getVersion()));
		host.applyPlugin("alpha", [
			{
				registry: REGISTRY.composerParts,
				value: [{ slot: "controls", part: "alpha.voice", component: () => <span>voice on</span> }],
			},
		]);
		host.add("alpha", REGISTRY.titleBarItems, [{ id: "alpha.chip", slot: "end", component: () => <span>chip</span> }]);
		host.removePlugin("alpha");
		unsubscribe();
		expect(versions.length).toBe(3);
		expect(versions[0]).toBeLessThan(versions[1]!);
		expect(versions[1]).toBeLessThan(versions[2]!);
	});

	it("renders title bar, composer, rail and session header slots and updates them live", () => {
		const host = new ExtensionHost();
		const contribution = (label: string) => [
			{
				registry: REGISTRY.titleBarItems,
				value: [{ id: "alpha.chip", slot: "start", order: 1, component: () => <span>title:{label}</span> }],
			},
			{
				registry: REGISTRY.composerParts,
				value: [{ slot: "controls", part: "alpha.control", order: 1, component: () => <span>control:{label}</span> }],
			},
			{
				registry: REGISTRY.codingRailSections,
				value: [{ part: "alpha.rail", slot: "body", order: 1, title: "Plugin", component: () => <span>rail:{label}</span> }],
			},
			{
				registry: REGISTRY.sessionParts,
				value: [{ slot: "header", part: "alpha.status", order: 1, component: () => <span>session:{label}</span> }],
			},
		];
		host.applyPlugin("alpha", contribution("one"));
		const container = mount(
			<ExtensionProvider host={host}>
				<ExtensionTitleBarSlot slot="start" session="s1" />
				<ExtensionComposerSlot slot="controls" session="s1" />
				<ExtensionRailSlot slot="body" root="/w/one" />
				<ExtensionSessionHeaderSlot session="s1" />
			</ExtensionProvider>,
		);
		expect(container.textContent).toBe("title:onecontrol:onePluginrail:onesession:one");
		expect(container.querySelector("[data-extension-titlebar-item='alpha.chip']")).not.toBeNull();
		expect(container.querySelector("[data-extension-rail-section='alpha.rail']")).not.toBeNull();
		expect(container.querySelector("[data-extension-session-part='alpha.status']")).not.toBeNull();
		expect(container.querySelector("[data-extension-composer-slot='controls']")).not.toBeNull();

		act(() => host.applyPlugin("alpha", contribution("two")));
		expect(container.textContent).toContain("title:two");
		expect(container.textContent).toContain("control:two");
		expect(container.textContent).toContain("rail:two");
		expect(container.textContent).toContain("session:two");

		act(() => host.removePlugin("alpha"));
		expect(container.textContent).toBe("");
	});

	it("orders preference sections and exposes them to hooks", () => {
		const host = new ExtensionHost();
		const sections: PreferenceSection[] = [
			{ name: "beta", title: "Beta", order: 20, component: Empty },
			{ name: "alpha", title: "Alpha", order: 10, component: Empty },
		];
		host.applyPlugin("plugin-a", [{ registry: REGISTRY.preferenceSections, value: sections }]);
		expect(host.preferenceSections().map(({ value }) => value.name)).toEqual(["alpha", "beta"]);
	});
});
