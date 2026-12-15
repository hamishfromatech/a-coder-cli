import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { decodeImageForBlocks, renderImageBlocks } from "../src/utils/image-blocks.ts";

function image(width: number, height: number, pixels: number[]): { width: number; height: number; pixels: Uint8Array } {
	return { width, height, pixels: new Uint8Array(pixels) };
}

describe("renderImageBlocks", () => {
	it("renders two pixels per cell with truecolor escapes", () => {
		const bitmap = image(2, 2, [255, 0, 0, 255, 255, 0, 0, 255, 0, 0, 255, 255, 0, 0, 255, 255]);

		const lines = renderImageBlocks(bitmap, {
			maxWidthCells: 2,
			cellWidthPx: 10,
			cellHeightPx: 20,
			trueColor: true,
		});

		expect(lines).toHaveLength(1);
		expect(lines[0].replace(/\x1b\[[0-9;]*m/g, "")).toBe("▀▀");
		expect(lines[0]).toContain("\x1b[38;2;255;0;0m");
		expect(lines[0]).toContain("\x1b[48;2;0;0;255m");
	});

	it("uses the xterm 256-colour cube when truecolor is off", () => {
		const bitmap = image(1, 2, [255, 0, 0, 255, 0, 255, 0, 255]);
		const lines = renderImageBlocks(bitmap, {
			maxWidthCells: 1,
			cellWidthPx: 10,
			cellHeightPx: 20,
			trueColor: false,
		});

		expect(lines[0]).toContain("\x1b[38;5;196m");
		expect(lines[0]).toContain("\x1b[48;5;46m");
	});

	it("composites transparent pixels onto the supplied background", () => {
		const bitmap = image(1, 2, [255, 0, 0, 0, 255, 0, 0, 255]);
		const lines = renderImageBlocks(bitmap, {
			maxWidthCells: 1,
			cellWidthPx: 10,
			cellHeightPx: 20,
			trueColor: true,
			background: [10, 20, 30],
		});

		expect(lines[0]).toContain("\x1b[38;2;10;20;30m");
		expect(lines[0]).toContain("\x1b[48;2;255;0;0m");
	});

	it("decodes a real PNG into a bounded preview", async () => {
		const path = resolve(import.meta.dirname, "../../../desktop-app/public/app-icon.png");
		const bitmap = await decodeImageForBlocks(readFileSync(path).toString("base64"), "image/png");

		expect(bitmap).not.toBeNull();
		expect(bitmap?.width).toBeLessThanOrEqual(160);
		expect(bitmap?.height).toBeLessThanOrEqual(160);
		expect(bitmap?.pixels.length).toBe((bitmap?.width ?? 0) * (bitmap?.height ?? 0) * 4);
	});

	it("caps tall images to the row budget without exceeding the width", () => {
		const pixels = new Uint8Array(8 * 40 * 4).fill(128);
		const lines = renderImageBlocks(
			{ width: 8, height: 40, pixels },
			{
				maxWidthCells: 20,
				maxHeightCells: 5,
				cellWidthPx: 10,
				cellHeightPx: 20,
			},
		);

		expect(lines).toHaveLength(5);
		const stripped = lines.map((line) => line.replace(/\x1b\[[0-9;]*m/g, ""));
		for (const line of stripped) expect(line.length).toBeLessThanOrEqual(20);
	});
});
