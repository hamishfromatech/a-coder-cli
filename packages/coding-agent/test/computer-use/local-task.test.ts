import { describe, expect, it } from "vitest";
import { buildControlIndex } from "../../src/core/tools/computer-use/control-index.ts";
import { routeLocalTask } from "../../src/core/tools/computer-use/local-task.ts";
import type { PlannerElementInfo } from "../../src/core/tools/computer-use/planner.ts";

function el(index: number, role: string, label: string): PlannerElementInfo {
	return { index, role, label };
}

const index = buildControlIndex([
	el(1, "button", "Search"),
	el(2, "button", "OK"),
	el(3, "button", "Next"),
	el(4, "button", "Next"),
]);

describe("routeLocalTask — scroll", () => {
	it("routes scroll up/down with a default amount", () => {
		const r = routeLocalTask("scroll down", index);
		expect(r.matched).toBe(true);
		expect(r.action).toMatchObject({ action: "scroll", direction: "down", amount: 3 });
		expect(routeLocalTask("scroll up", index).action).toMatchObject({ direction: "up" });
	});

	it("routes a smaller scroll", () => {
		expect(routeLocalTask("scroll down a bit", index).action).toMatchObject({ direction: "down", amount: 1 });
	});

	it("routes an explicit amount and clamps it to the wheel-tick range", () => {
		expect(routeLocalTask("scroll down 10", index).action).toMatchObject({ direction: "down", amount: 10 });
		expect(routeLocalTask("scroll down 400", index).action).toMatchObject({ direction: "down", amount: 50 });
	});
});

describe("routeLocalTask — keys", () => {
	it("routes single keys", () => {
		expect(routeLocalTask("press enter", index).action).toMatchObject({ action: "key", keys: "return" });
		expect(routeLocalTask("hit the escape key", index).action).toMatchObject({ action: "key", keys: "escape" });
		expect(routeLocalTask("press tab", index).action).toMatchObject({ action: "key", keys: "tab" });
	});

	it("routes combos and canonicalises modifiers", () => {
		expect(routeLocalTask("press cmd+s", index).action).toMatchObject({ action: "key", keys: "cmd+s" });
		expect(routeLocalTask("press ctrl+shift+tab", index).action).toMatchObject({
			action: "key",
			keys: "ctrl+shift+tab",
		});
		expect(routeLocalTask("press command s", index).action).toMatchObject({ action: "key", keys: "cmd+s" });
	});
});

describe("routeLocalTask — click by label", () => {
	it("routes a unique label to a click element", () => {
		const r = routeLocalTask("click search", index);
		expect(r.matched).toBe(true);
		expect(r.action).toMatchObject({ action: "click", element: 1 });
	});

	it("handles select with a leading article and a role suffix", () => {
		expect(routeLocalTask("select the OK button", index).action).toMatchObject({ action: "click", element: 2 });
	});

	it("falls back when the label is ambiguous", () => {
		const r = routeLocalTask("click next", index);
		expect(r.matched).toBe(false);
		expect(r.reason).toContain("matches 2 controls");
	});

	it("falls back when no control matches", () => {
		const r = routeLocalTask("click download", index);
		expect(r.matched).toBe(false);
		expect(r.reason).toContain("no visible control");
	});
});

describe("routeLocalTask — fallback", () => {
	it("does not match conversational or complex tasks", () => {
		expect(routeLocalTask("what is on the screen?", index).matched).toBe(false);
		expect(routeLocalTask("write a report", index).matched).toBe(false);
		expect(routeLocalTask("", index).matched).toBe(false);
	});

	it("strips polite phrasing", () => {
		expect(routeLocalTask("please scroll down", index).matched).toBe(true);
		expect(routeLocalTask("can you click search", index).action).toMatchObject({ element: 1 });
		expect(routeLocalTask("scroll down please", index).action).toMatchObject({ direction: "down" });
	});
});
