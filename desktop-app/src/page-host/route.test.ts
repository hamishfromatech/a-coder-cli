import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addressStringOf, stateOf, subscribeHistory } from "./history-bus";
import {
	atPath,
	closeModalRoute,
	currentAddress,
	formatAddress,
	formatModal,
	formatRoute,
	homePath,
	modalRouteOf,
	modalRoutePath,
	navigate,
	openModalRoute,
	pageHref,
	pageOf,
	pageUrl,
	parseAddress as parse,
	redirect,
	replaceAddress,
	replaceModalRoute,
	startPageHistory,
	targetPath,
	useAddress,
	useModalRouteAddress,
	useRoute,
	useScreenId,
	type Face,
} from "./route";

beforeEach(() => {
	window.history.replaceState(null, "", "/");
});

afterEach(() => {
	vi.useRealTimers();
});

describe("page address grammar", () => {
	it("parses and formats workspace, thing, settings, view and piece addresses", () => {
		const target = { kind: "workspace", path: ["team", "alpha"] } as const;
		expect(parse("/w/team/alpha").route).toEqual({ kind: "target", target, face: { kind: "none" }, piece: [] });
		expect(formatRoute(parse("/w/team/alpha").route)).toBe("/w/team/alpha");

		const withThing = "/w/team/alpha/t/th_9";
		expect(parse(withThing).route).toEqual({
			kind: "target",
			target: { kind: "thing", path: ["team", "alpha"], thing: "th_9" },
			face: { kind: "none" },
			piece: [],
		});
		expect(formatRoute(parse(withThing).route)).toBe(withThing);

		const settings = parse("/w/team/alpha/t/th_9/settings");
		expect(settings.route).toMatchObject({
			kind: "target",
			target: { kind: "thing", path: ["team", "alpha"], thing: "th_9" },
			face: { kind: "settings" },
		});
		expect(formatRoute(settings.route)).toBe("/w/team/alpha/t/th_9/settings");

		const app = parse("/w/team/alpha?app=board");
		expect(app.route).toEqual({
			kind: "target",
			target,
			face: { kind: "app", app: "board" },
			piece: [],
		});
		expect(formatRoute(app.route)).toBe("/w/team/alpha?app=board");

		expect(parse("/w/team/alpha?view=timeline").route).toEqual({
			kind: "target",
			target,
			face: { kind: "view", view: "timeline" },
			piece: [],
		});
		expect(formatRoute(parse("/w/team/alpha/-/chat/s1").route)).toBe("/w/team/alpha/-/chat/s1");
	});

	it("encodes segments, reserved piece segments and deep-link arrivals", () => {
		const target = { kind: "workspace", path: ["my team"] } as const;
		expect(targetPath(target)).toBe("/w/my%20team");
		expect(parse("/w/my%20team").route).toMatchObject({ kind: "target", target: { path: ["my team"] } });

		const piece = targetPath({ kind: "thing", path: ["team"], thing: "t1" }, { kind: "view", view: "v" }, [
			"chat",
			"-",
			"a b",
		]);
		expect(piece).toBe("/w/team/t/t1/-/chat/%2D/a%20b?view=v");
		expect(parse(piece).route).toEqual({
			kind: "target",
			target: { kind: "thing", path: ["team"], thing: "t1" },
			face: { kind: "view", view: "v" },
			piece: ["chat", "-", "a b"],
		});

		const arrival = atPath(target, { kind: "settings" }, ["p"]);
		expect(arrival).toBe("/at/w/my%20team/settings/-/p");
		expect(parse(arrival).route).toEqual({
			kind: "at",
			target,
			face: { kind: "settings" },
			piece: ["p"],
		});

		expect(homePath(["home"], "board")).toBe("/-/home?app=board");
		expect(parse("/-/home?app=board").route).toEqual({ kind: "home", app: "board", piece: ["home"] });
		expect(parse("/").route).toEqual({ kind: "home", piece: [] });
	});

	it("reads non page-host hashes as home and reports unknown or conflicting addresses", () => {
		expect(parse("#/w/team").route).toMatchObject({ kind: "target" });
		expect(parse("/w").route.kind).toBe("unknown");
		expect(parse("/w/team/t").route.kind).toBe("unknown");
		expect(parse("/w/team/settings?app=x").route.kind).toBe("unknown");
		expect(parse("/w/team?app=a&view=b").route.kind).toBe("unknown");
		expect(parse("/at/x").route.kind).toBe("unknown");
		expect(parse("/nope/deep").route).toEqual({ kind: "unknown", raw: "/nope/deep" });
		expect(formatRoute(parse("/nope/deep").route)).toBe("/nope/deep");
		expect(() =>
			formatRoute({
				kind: "target",
				target: { kind: "workspace", path: ["t"] },
				face: { kind: "none" },
				piece: [],
			}),
		).toThrow(RangeError);
	});

	it("parses modal routes, malformed overlays and sheet overlays as trailing query parameters", () => {
		const address = parse("/w/team?modal=inspect/t1/-/logs&sheet=details&app=board");
		expect(address.route).toMatchObject({ face: { kind: "app", app: "board" } });
		expect(address.modal).toEqual({
			kind: "modal-route",
			route: { id: "inspect", inner: ["t1"], piece: ["logs"] },
		});
		expect(address.sheet).toEqual({ kind: "sheet", id: "details" });
		const formatted = formatAddress(address);
		expect(formatted).toBe("/w/team?app=board&modal=inspect/t1/-/logs&sheet=details");
		expect(parse(formatted).sheet).toEqual({ kind: "sheet", id: "details" });
		expect(pageOf(address)).toBe("/w/team?app=board");

		expect(modalRouteOf("a/b/-/p")).toEqual({ kind: "modal-route", route: { id: "a", inner: ["b"], piece: ["p"] } });
		expect(modalRouteOf("a//b")).toEqual({ kind: "malformed", raw: "a//b" });
		expect(modalRouteOf(undefined)).toEqual({ kind: "none" });
		expect(parse("/w/team?sheet=a%2Fb").sheet).toEqual({ kind: "sheet", id: "a/b" });
		expect(parse("/w/team?sheet=%E0%A4%A").sheet.kind).toBe("malformed");

		expect(formatModal({ id: "inspect", inner: ["t1"], piece: ["-"] })).toBe("inspect/t1/-/%2D");
		expect(parse(`?modal=${formatModal({ id: "inspect", inner: [], piece: ["-"] })}`).modal).toEqual({
			kind: "modal-route",
			route: { id: "inspect", inner: [], piece: ["-"] },
		});
		expect(modalRoutePath("/w/team?modal=old/-/x", { id: "new", inner: [], piece: [] })).toBe("/w/team?modal=new");
	});

	it("builds shareable hrefs and absolute URLs", () => {
		expect(pageHref("/w/team?app=board")).toBe("#/w/team?app=board");
		expect(pageUrl("/w/team?app=board", "http://localhost:1420/#/old")).toBe(
			"http://localhost:1420/#/w/team?app=board",
		);
	});
});

describe("page history", () => {
	beforeEach(() => {
		startPageHistory(window);
	});

	it("pushes screens and replaces in place while keeping overlays on redirect", () => {
		const screen0 = stateOf(window).pageScreenId;
		navigate("/w/team?app=board");
		expect(addressStringOf(window)).toBe("/w/team?app=board");
		const screen1 = stateOf(window).pageScreenId;
		expect(screen1).not.toBe(screen0);
		openModalRoute("inspect/t1");
		expect(addressStringOf(window)).toBe("/w/team?app=board&modal=inspect/t1");
		expect(stateOf(window).pageScreenId).toBe(screen1);
		expect(typeof stateOf(window).modalBase).toBe("string");
		const screenModal = stateOf(window).pageScreenId;

		redirect("/w/team/settings");
		expect(addressStringOf(window)).toBe("/w/team/settings?modal=inspect/t1");
		expect(stateOf(window).pageScreenId).toBe(screenModal);

		replaceModalRoute("inspect/t2/-/log");
		expect(addressStringOf(window)).toBe("/w/team/settings?modal=inspect/t2/-/log");
		replaceModalRoute(null);
		expect(addressStringOf(window)).toBe("/w/team/settings");

		navigate("/w/other");
		expect(currentAddress(window).route).toMatchObject({ kind: "target", target: { path: ["other"] } });
		expect(currentAddress(window).modal).toEqual({ kind: "none" });
		expect(stateOf(window).modalBase).toBeUndefined();
	});

	it("closes a pushed modal with Back and a replaced modal in place", async () => {
		navigate("/w/team");
		openModalRoute("inspect/a");
		expect(currentAddress(window).modal.kind).toBe("modal-route");
		closeModalRoute();
		await vi.waitFor(() => {
			expect(currentAddress(window).modal).toEqual({ kind: "none" });
		});
		expect(addressStringOf(window)).toBe("/w/team");

		replaceModalRoute({ id: "inspect", inner: ["b"], piece: [] });
		expect(stateOf(window).modalBase).toBeUndefined();
		closeModalRoute();
		expect(currentAddress(window).modal).toEqual({ kind: "none" });
		expect(addressStringOf(window)).toBe("/w/team");
	});

	it("replacing the whole address clears stale overlay state", () => {
		navigate("/w/team");
		openModalRoute("inspect/a");
		expect(stateOf(window).modalBase).toBeDefined();
		replaceAddress("/w/team?app=board");
		expect(addressStringOf(window)).toBe("/w/team?app=board");
		expect(currentAddress(window).modal).toEqual({ kind: "none" });
		expect(stateOf(window).modalBase).toBeUndefined();
	});

	it("notifies subscribers and exports the page hooks", () => {
		const seen: string[] = [];
		const stop = subscribeHistory(window, () => seen.push(addressStringOf(window)));
		navigate("/w/team?app=board");
		openModalRoute("inspect/a");
		expect(seen).toEqual(["/w/team?app=board", "/w/team?app=board&modal=inspect/a"]);
		stop();
		expect(typeof useRoute).toBe("function");
		expect(typeof useAddress).toBe("function");
		expect(typeof useModalRouteAddress).toBe("function");
		expect(typeof useScreenId).toBe("function");
		const face: Face = { kind: "view", view: "logs" };
		expect(parse(`/w/team?view=${face.view}`).route.kind).toBe("target");
	});
});
