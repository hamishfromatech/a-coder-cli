import { describe, expect, it } from "vitest";
import { moveBefore, moveTabBefore, moveToSlot } from "./tab-order";

const tabs = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];

describe("moveTabBefore", () => {
	it("moves a tab to the target slot", () => {
		expect(moveTabBefore(tabs, "a", "c").map((tab) => tab.id)).toEqual(["b", "a", "c", "d"]);
		expect(moveTabBefore(tabs, "d", "b").map((tab) => tab.id)).toEqual(["a", "d", "b", "c"]);
	});

	it("returns the same list when nothing would move", () => {
		expect(moveTabBefore(tabs, "b", "b")).toBe(tabs);
		expect(moveTabBefore(tabs, "missing", "b")).toBe(tabs);
		expect(moveTabBefore(tabs, "b", "missing")).toBe(tabs);
	});
});

describe("moveToSlot", () => {
	it("moves an item to a final slot index and clamps", () => {
		expect(moveToSlot(tabs, (tab) => tab.id, "a", 2).map((tab) => tab.id)).toEqual(["b", "c", "a", "d"]);
		expect(moveToSlot(tabs, (tab) => tab.id, "d", 0).map((tab) => tab.id)).toEqual(["d", "a", "b", "c"]);
		expect(moveToSlot(tabs, (tab) => tab.id, "c", 99).map((tab) => tab.id)).toEqual(["a", "b", "d", "c"]);
		expect(moveToSlot(tabs, (tab) => tab.id, "b", 1)).toBe(tabs);
		expect(moveToSlot(tabs, (tab) => tab.id, "missing", 1)).toBe(tabs);
	});
});

describe("moveBefore", () => {
	it("reorders items by an arbitrary identity", () => {
		const sessions = [{ path: "/a" }, { path: "/b" }, { path: "/c" }];
		expect(moveBefore(sessions, (s) => s.path, "/c", "/a").map((s) => s.path)).toEqual([
			"/c",
			"/a",
			"/b",
		]);
	});
});
