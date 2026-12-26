import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import {
	ExtensionHost,
	ExtensionProvider,
	WebFacetLoader,
	evaluateWebFacet,
	useApps,
	usePreferenceSections,
	type PlatformWebFacetManifest,
	type PlatformWebFacetScript,
	type WebFacetClient,
} from "./index";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
const containers: HTMLElement[] = [];

afterEach(() => {
	for (const root of roots.splice(0)) act(() => root.unmount());
	for (const container of containers.splice(0)) container.remove();
	for (const style of document.head.querySelectorAll("style[data-plugin-web-facet]")) style.remove();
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

function facetScript(body: string): string {
	return `(function (require, module, exports) {
	var api = require("@earendil-works/a-coder-platform/v1/web");
	var React = require("react");
	var jsx = require("react/jsx-runtime");
	${body}
	})`;
}

function pageScript(text: string, name = "demo"): string {
	return facetScript(`
		function Page() {
			return jsx.jsx("div", { "data-page": ${JSON.stringify(name)}, children: ${JSON.stringify(text)} });
		}
		exports.default = api.defineFacet(function (_host, self) {
			api.appView(self, { id: ${JSON.stringify(name)}, title: ${JSON.stringify(name)}, component: Page });
			api.preferenceSection(self, { name: ${JSON.stringify(name)}, title: ${JSON.stringify(name)}, order: 10, component: Page });
		});
	`);
}

class FakeWebFacetClient implements WebFacetClient {
	manifestValue: PlatformWebFacetManifest = { version: "v0", plugins: [] };
	readonly scripts = new Map<string, PlatformWebFacetScript | Error>();

	async manifest(): Promise<PlatformWebFacetManifest> {
		return this.manifestValue;
	}

	async script(name: string, digest: string): Promise<PlatformWebFacetScript> {
		const found = this.scripts.get(`${name}:${digest}`);
		if (found instanceof Error) throw found;
		if (found === undefined) throw new Error(`missing script ${name}:${digest}`);
		return found;
	}

	setPlugin(name: string, digest: string, source: string, css?: string): void {
		this.scripts.set(`${name}:${digest}`, { name, digest, source });
		this.manifestValue = {
			version: digest,
			plugins: [...this.manifestValue.plugins.filter((plugin) => plugin.name !== name), { name, digest, ...(css === undefined ? {} : { css }) }],
		};
	}

	removePlugin(name: string): void {
		this.manifestValue = {
			version: `removed-${name}`,
			plugins: this.manifestValue.plugins.filter((plugin) => plugin.name !== name),
		};
	}
}

function PreferenceHarness() {
	const sections = usePreferenceSections();
	return (
		<div data-preference-harness>
			{sections.map(({ value, plugin }) => {
				const Section = value.component;
				return (
					<div key={`${plugin}:${value.name}`} data-section={value.name}>
						<Section piece={[]} />
					</div>
				);
			})}
		</div>
	);
}

function AppsHarness() {
	const apps = useApps();
	return (
		<div data-apps-harness>
			{[...apps.byId.values()].map(({ value, plugin }) => {
				const App = value.component;
				return (
					<div key={`${plugin}:${value.id}`} data-app={value.id}>
						<App />
					</div>
				);
			})}
		</div>
	);
}

describe("desktop plugin web facets", () => {
	it("evaluates a compiled facet with host React and the platform API shim", () => {
		const contributions = evaluateWebFacet(pageScript("Evaluated page", "eval"), "eval-plugin");
		expect(contributions.map(({ registry }) => registry).sort()).toEqual([
			"acoder.apps",
			"acoder.preferences.sections",
		]);
		expect(contributions.find(({ registry }) => registry === "acoder.apps")?.value).toMatchObject([
			{ id: "eval", title: "eval" },
		]);
		expect(() => evaluateWebFacet("(function (require, module, exports) { require(\"nope\"); })", "bad")).toThrow(
			/unavailable host package "nope"/,
		);
		expect(() => evaluateWebFacet("(function (require, module, exports) { exports.default = {}; })", "bad")).toThrow(
			/not a facet/,
		);
	});

	it("loads a plugin page into the host, renders it with hooks, updates it and removes it live", async () => {
		const host = new ExtensionHost();
		const client = new FakeWebFacetClient();
		client.setPlugin("demo", "d1", pageScript("Demo page v1"));
		const loader = new WebFacetLoader(host, client);
		const first = await loader.refresh();
		expect(first).toEqual({ version: "d1", applied: ["demo"], removed: [], failed: [] });
		expect(host.preferenceSections().map(({ value }) => value.name)).toEqual(["demo"]);
		expect(host.apps().byId.get("demo")?.value.title).toBe("demo");

		const container = mount(
			<ExtensionProvider host={host}>
				<PreferenceHarness />
				<AppsHarness />
			</ExtensionProvider>,
		);
		expect(container.textContent).toContain("Demo page v1");
		expect(container.querySelector("[data-section='demo'] [data-page='demo']")?.textContent).toBe("Demo page v1");
		expect(container.querySelector("[data-app='demo'] [data-page='demo']")?.textContent).toBe("Demo page v1");

		client.setPlugin("demo", "d2", pageScript("Demo page v2"), ".demo { color: red; }");
		let result: Awaited<ReturnType<WebFacetLoader["refresh"]>> | undefined;
		await act(async () => {
			result = await loader.refresh();
		});
		expect(result).toEqual({ version: "d2", applied: ["demo"], removed: [], failed: [] });
		expect(container.textContent).toContain("Demo page v2");
		expect(container.textContent).not.toContain("Demo page v1");
		const style = document.head.querySelector<HTMLStyleElement>("style[data-plugin-web-facet='demo']");
		expect(style?.textContent).toBe(".demo { color: red; }");
		expect(style?.getAttribute("data-digest")).toBe("d2");

		// A second refresh without a manifest change does not re-evaluate anything.
		const unchanged = await loader.refresh();
		expect(unchanged).toEqual({ version: "d2", applied: [], removed: [], failed: [] });

		client.removePlugin("demo");
		await act(async () => {
			result = await loader.refresh();
		});
		expect(result).toEqual({ version: "removed-demo", applied: [], removed: ["demo"], failed: [] });
		expect(container.textContent).toBe("");
		expect(document.head.querySelector("style[data-plugin-web-facet='demo']")).toBeNull();
	});

	it("runs a plugin page's React hooks from the host and keeps the previous page on a failed reload", async () => {
		const host = new ExtensionHost();
		const client = new FakeWebFacetClient();
		const counterPage = facetScript(`
			function Page() {
				var state = React.useState(0);
				var count = state[0];
				var setCount = state[1];
				return jsx.jsxs("div", {
					children: [
						jsx.jsx("span", { "data-testid": "greet-count", children: "Greet (" + count + ")" }),
						jsx.jsx("button", { "data-testid": "hello-greet", onClick: function () { setCount(count + 1); }, children: "Greet" })
					]
				});
			}
			exports.default = api.defineFacet(function (_host, self) {
				api.preferenceSection(self, { name: "hello", title: "Hello", component: Page });
			});
		`);
		client.setPlugin("hello", "h1", counterPage);
		const loader = new WebFacetLoader(host, client);
		await loader.refresh();
		const container = mount(
			<ExtensionProvider host={host}>
				<PreferenceHarness />
			</ExtensionProvider>,
		);
		expect(container.querySelector("[data-testid='greet-count']")?.textContent).toBe("Greet (0)");
		act(() => {
			container
				.querySelector<HTMLButtonElement>("[data-testid='hello-greet']")
				?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		expect(container.querySelector("[data-testid='greet-count']")?.textContent).toBe("Greet (1)");

		// A digest mismatch fails this plugin and keeps the previous page rendered.
		client.manifestValue = { version: "h2", plugins: [{ name: "hello", digest: "h2" }] };
		client.scripts.set("hello:h2", { name: "hello", digest: "wrong", source: pageScript("Broken", "hello") });
		const failed = await loader.refresh();
		expect(failed.failed).toEqual([{ name: "hello", error: "script digest mismatch (wrong != h2)" }]);
		expect(loader.errors().get("hello")).toBe("script digest mismatch (wrong != h2)");
		expect(container.querySelector("[data-testid='greet-count']")?.textContent).toBe("Greet (1)");
	});
});
