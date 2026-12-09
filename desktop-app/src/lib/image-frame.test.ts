import { describe, expect, it } from "vitest";
import { fitAspectFrame, fitImageFrame, formatDimensions, IMAGE_FRAME_CAP } from "./image-frame";

describe("reserved image frames", () => {
	it("caps a portrait image by the frame height", () => {
		// 9:16, 900 × 1600 natural.
		const frame = fitImageFrame(900, 1600)!;
		expect(frame).toBeDefined();
		expect(frame.height).toBe(IMAGE_FRAME_CAP.maxHeightPx);
		expect(frame.width).toBe(Math.round(IMAGE_FRAME_CAP.maxHeightPx * (900 / 1600)));
		expect(frame.width).toBeLessThan(IMAGE_FRAME_CAP.maxWidthPx);
	});

	it("caps a landscape image by the frame width", () => {
		// 16:9, 1600 × 900 natural.
		const frame = fitImageFrame(1600, 900)!;
		expect(frame.width).toBe(IMAGE_FRAME_CAP.maxWidthPx);
		expect(frame.height).toBe(Math.round(IMAGE_FRAME_CAP.maxWidthPx * (900 / 1600)));
		expect(frame.height).toBeLessThan(IMAGE_FRAME_CAP.maxHeightPx);
	});

	it("never upscales an image smaller than the cap", () => {
		expect(fitImageFrame(320, 200)).toEqual({ width: 320, height: 200, aspect: 1.6 });
	});

	it("reserves nothing without a usable intrinsic size", () => {
		expect(fitImageFrame(undefined, 900)).toBeUndefined();
		expect(fitImageFrame(0, 0)).toBeUndefined();
	});

	it("reserves a ratio-only frame for a pending generated image", () => {
		const portrait = fitAspectFrame(9 / 16);
		expect(portrait.height).toBe(IMAGE_FRAME_CAP.maxHeightPx);
		const landscape = fitAspectFrame(16 / 9);
		expect(landscape.width).toBe(IMAGE_FRAME_CAP.maxWidthPx);
		expect(landscape.height).toBe(Math.round(IMAGE_FRAME_CAP.maxWidthPx * (9 / 16)));
	});

	it("formats the mono dimension signal", () => {
		expect(formatDimensions(1024, 768)).toBe("1024×768");
		expect(formatDimensions(undefined, 768)).toBeUndefined();
	});
});
