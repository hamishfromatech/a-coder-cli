import { describe, expect, it } from "vitest";
import {
	applyCanvasElementOp,
	elementEndpoint,
	parseCanvasState,
	parsePresenceSelection,
	resizeElementBox,
	smoothSvgPath,
	type CanvasElement,
} from "./canvas-model.ts";

const box: CanvasElement = {
	id: "box",
	type: "rect",
	x: 100,
	y: 100,
	width: 120,
	height: 80,
	text: "",
};

describe("canvas model", () => {
	it("parses paint styling and text elements while recovering legacy strokes", () => {
		const state = parseCanvasState({
			elements: [
				{
					id: "t1",
					type: "text",
					x: 5,
					y: 6,
					text: "Title",
					fontSize: 24,
					textColor: "#fbbf24",
				},
				{
					id: "s1",
					type: "rect",
					fill: "#60a5fa",
					fillOpacity: 0.18,
					radius: 16,
					dashed: true,
				},
				{
					id: "s2",
					type: "note",
					text: "",
					points: [
						{ x: 0, y: 0 },
						{ x: 10, y: 10 },
					],
				},
			],
		});
		expect(state.elements[0]).toMatchObject({
			type: "text",
			fontSize: 24,
			textColor: "#fbbf24",
			width: 180,
			height: 40,
		});
		expect(state.elements[1]).toMatchObject({
			fill: "#60a5fa",
			fillOpacity: 0.18,
			radius: 16,
			dashed: true,
		});
		expect(state.elements[2]?.type).toBe("stroke");
	});

	it("smoothes strokes with cubic segments and keeps short strokes simple", () => {
		expect(smoothSvgPath([])).toBe("");
		expect(smoothSvgPath([{ x: 0, y: 0 }])).toBe("M 0 0 l 0.01 0");
		expect(smoothSvgPath([{ x: 0, y: 0 }, { x: 10, y: 5 }])).toBe("M 0 0 L 10 5");
		const path = smoothSvgPath([
			{ x: 0, y: 0 },
			{ x: 10, y: 8 },
			{ x: 20, y: 2 },
		]);
		expect(path).toContain(" C ");
		expect(path.endsWith("20 2")).toBe(true);
	});

	it("resizes boxes from each corner without collapsing them", () => {
		expect(resizeElementBox(box, "se", { x: 260, y: 220 })).toMatchObject({ x: 100, y: 100, width: 160, height: 120 });
		expect(resizeElementBox(box, "nw", { x: 60, y: 70 })).toMatchObject({ x: 60, y: 70, width: 160, height: 110 });
		expect(resizeElementBox(box, "nw", { x: 500, y: 500 })).toMatchObject({ x: 196, y: 156, width: 24, height: 24 });
	});

	it("moves line endpoints, applies element ops and parses presence selection", () => {
		const line: CanvasElement = {
			id: "l1",
			type: "arrow",
			x: 10,
			y: 20,
			width: 30,
			height: 40,
			text: "",
			points: [
				{ x: 0, y: 0 },
				{ x: 30, y: 40 },
			],
		};
		expect(elementEndpoint(line, 1)).toEqual({ x: 40, y: 60 });
		const moved = applyCanvasElementOp([line], {
			upsert: [{ ...line, x: 25, y: 30, points: [{ x: 0, y: 0 }, { x: 15, y: 10 }] }],
		});
		expect(moved[0]).toMatchObject({ x: 25, y: 30 });
		expect(parsePresenceSelection(["a", 2, "b", ""])).toEqual(["a", "b"]);
	});
});
