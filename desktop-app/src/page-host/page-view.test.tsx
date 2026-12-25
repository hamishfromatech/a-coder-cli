import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addressStringOf } from "./history-bus";
import { atPath, homePath, navigate, NO_FACE, startPageHistory, targetPath, useRoute } from "./route";
import {
	pageViewAt,
	resolvePageView,
	usePageView,
	type PageHost,
	type PageShown,
	type PageViewResolution,
	type ResolvedPageTarget,
} from "./page-view";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const target = { kind: "workspace", path: ["team"] } as const;
const thingTarget = { kind: "thing", path: ["team"], thing: "t1" } as const;

function ready(value: ResolvedPageTarget): { kind: "ready"; value: ResolvedPageTarget } {
	return { kind: "ready", value };
}

function makeHost(overrides: Partial<PageHost> = {}): PageHost {
	const resolved = new Map<string, ResolvedPageTarget | "loading" | "unavailable">([
		[targetPath(target), { target, workspace: { id: "team" } }],
		[targetPath(thingTarget), { target: thingTarget, workspace: { id: "team" }, thing: { id: "t1" } }],
		[targetPath({ kind: "workspace", path: ["moved"] }), { target, workspace: { id: "team" }, canonical: target }],
		[targetPath({ kind: "workspace", path: ["loading"] }), "loading"],
		[targetPath({ kind: "workspace", path: ["gone"] }), "unavailable"],
	]);
	return {
		hasApp: (id) => id === "board" || id === "notes",
		hasView: (id) => id === "timeline",
		appIds: () => ["board", "notes"],
		resolveTarget: (routeTarget) => {
			const value = resolved.get(targetPath(routeTarget));
			if (value === undefined) return { kind: "unavailable", why: "missing" };
			if (value === "loading") return { kind: "loading" };
			if (value === "unavailable") return { kind: "unavailable", why: "gone" };
			return ready(value);
		},
		...overrides,
	};
}

function shownAt(address: string, host = makeHost()): PageViewResolution {
	return pageViewAt(host, address);
}

beforeEach(() => {
	window.history.replaceState(null, "", "/");
});

describe("resolvePageView", () => {
	it("resolves home and unknown routes", () => {
		expect(shownAt("/").shown).toEqual({ kind: "nothing" });
		expect(shownAt("/nope").shown).toEqual({ kind: "unknown", raw: "/nope" });
		const homeApp = shownAt("/?app=board");
		expect(homeApp.shown).toMatchObject({
			kind: "app",
			app: "board",
			face: { kind: "app", app: "board" },
			path: "/?app=board",
			apps: ["board", "notes"],
		});
		expect(homeApp.redirect).toBeUndefined();
	});

	it("redirects missing apps and views to the address without them, keeping the piece", () => {
		expect(shownAt("/w/team?app=missing")).toEqual({ shown: { kind: "loading" }, redirect: "/w/team" });
		expect(shownAt("/w/team/-/chat/s1?app=missing")).toEqual({
			shown: { kind: "loading" },
			redirect: "/w/team/-/chat/s1",
		});
		expect(shownAt("/w/team?view=missing")).toEqual({ shown: { kind: "loading" }, redirect: "/w/team" });
		expect(shownAt("/?app=missing")).toEqual({ shown: { kind: "loading" }, redirect: "/" });
		expect(shownAt(`/w/team?view=nope`).redirect).toBe("/w/team");
	});

	it("passes loading and unavailable targets through", () => {
		expect(shownAt("/w/loading").shown).toEqual({ kind: "loading" });
		expect(shownAt("/w/gone").shown).toEqual({ kind: "unavailable", why: "gone" });
		expect(shownAt("/w/missing").shown).toEqual({ kind: "unavailable", why: "missing" });
	});

	it("resolves target settings, views, pieces and apps", () => {
		const settings = shownAt("/w/team/settings");
		expect(settings.redirect).toBeUndefined();
		expect(settings.shown).toMatchObject({
			kind: "target",
			face: { kind: "settings" },
			path: "/w/team/settings",
			area: "main",
			content: { kind: "settings" },
		});
		expect((settings.shown as Extract<PageShown, { kind: "target" }>).target.workspace).toEqual({ id: "team" });

		const defaultTarget = shownAt("/w/team/-/chat/s1");
		expect(defaultTarget.shown).toMatchObject({
			kind: "target",
			face: { kind: "none" },
			piece: ["chat", "s1"],
			content: { kind: "none" },
			area: "main",
		});

		const view = shownAt("/w/team/t/t1?view=timeline");
		expect(view.redirect).toBeUndefined();
		expect(view.shown).toMatchObject({
			kind: "target",
			face: { kind: "view", view: "timeline" },
			content: { kind: "view", view: "timeline" },
		});

		const app = shownAt("/w/team/t/t1?app=board");
		expect(app.redirect).toBeUndefined();
		expect(app.shown).toMatchObject({
			kind: "app",
			app: "board",
			target: { target: thingTarget },
			face: { kind: "app", app: "board" },
			path: "/w/team/t/t1",
			piece: [],
			apps: ["board", "notes"],
		});

		const appWithPiece = shownAt("/w/team/-/notes/n1?app=notes");
		expect(appWithPiece.shown).toMatchObject({ kind: "app", path: "/w/team/-/notes/n1", piece: ["notes", "n1"] });
	});

	it("resolves /at arrivals once and replaces them with the target address", () => {
		const arrival = shownAt(atPath(target, { kind: "settings" }, ["p"]));
		expect(arrival.redirect).toBe(targetPath(target, { kind: "settings" }, ["p"]));
		expect(arrival.shown).toMatchObject({
			kind: "target",
			face: { kind: "settings" },
			area: "page",
			piece: ["p"],
		});
		const appArrival = shownAt(atPath(target, { kind: "app", app: "board" }));
		expect(appArrival.redirect).toBe("/w/team?app=board");
		expect(appArrival.shown).toMatchObject({ kind: "app", app: "board" });
	});

	it("follows moved targets to their canonical address", () => {
		const moved = shownAt("/w/moved?view=timeline");
		expect(moved.redirect).toBe("/w/team?view=timeline");
		expect(moved.shown).toMatchObject({
			kind: "target",
			target: { target, workspace: { id: "team" } },
			face: { kind: "view", view: "timeline" },
		});
	});

	it("resolves the home app view route when the view exists", () => {
		const view = resolvePageView(makeHost(), {
			kind: "home",
			view: "timeline",
			piece: [],
		});
		expect(view.shown).toMatchObject({ kind: "target", face: { kind: "view", view: "timeline" } });
	});
});

describe("usePageView", () => {
	let container: HTMLDivElement;
	let root: Root;
	let last: PageShown;

	function Probe(props: { host: PageHost }): null {
		last = usePageView(props.host);
		useRoute();
		return null;
	}

	beforeEach(() => {
		startPageHistory(window);
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
	});

	it("replaces /at arrivals with the canonical target address", async () => {
		navigate(atPath(target, { kind: "settings" }));
		await act(async () => {
			root.render(<Probe host={makeHost()} />);
		});
		await vi.waitFor(() => {
			expect(addressStringOf(window)).toBe("/w/team/settings");
		});
		expect(last.kind).toBe("target");
		expect(last).toMatchObject({ face: { kind: "settings" } });
	});

	it("redirects a missing app while keeping modal and sheet overlays", async () => {
		navigate("/w/team?app=missing&sheet=details");
		await act(async () => {
			root.render(<Probe host={makeHost()} />);
		});
		await vi.waitFor(() => {
			expect(addressStringOf(window)).toBe("/w/team?sheet=details");
		});
		expect(last.kind).toBe("target");
	});

	it("keeps the previous app page drawn while the next target loads", async () => {
		navigate("/w/team?app=board");
		await act(async () => {
			root.render(<Probe host={makeHost()} />);
		});
		expect(last).toMatchObject({ kind: "app", app: "board" });
		act(() => {
			navigate("/w/loading?app=board");
		});
		expect(last).toMatchObject({ kind: "app", app: "board" });
		expect(resolvePageView(makeHost(), { kind: "target", target: { kind: "workspace", path: ["loading"] }, face: NO_FACE, piece: [] }).shown).toEqual({
			kind: "loading",
		});
		expect(homePath([])).toBe("/");
		expect(targetPath(target)).toBe("/w/team");
	});
});
