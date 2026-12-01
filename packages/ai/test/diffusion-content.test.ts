import { describe, expect, it } from "vitest";
import { resolveCumulativeContent } from "../src/utils/diffusion-content.ts";

describe("resolveCumulativeContent", () => {
	it("turns a longer cumulative text into its appended suffix", () => {
		expect(resolveCumulativeContent("The answer", "The answer is 4")).toEqual({
			delta: " is 4",
			replace: false,
			changed: true,
		});
	});

	it("flags a mid-text rewrite as a replacement with no delta", () => {
		expect(resolveCumulativeContent("The answer is 5", "The answer is 4")).toEqual({
			delta: "",
			replace: true,
			changed: true,
		});
	});

	it("flags a shrunk text as a replacement with no delta", () => {
		expect(resolveCumulativeContent("The answer is 42", "The answer is 4")).toEqual({
			delta: "",
			replace: true,
			changed: true,
		});
	});

	it("reports an identical step as unchanged", () => {
		expect(resolveCumulativeContent("The answer is 4", "The answer is 4")).toEqual({
			delta: "",
			replace: false,
			changed: false,
		});
	});
});
