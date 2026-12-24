import type { Model } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import type { ExtensionAPI } from "../../src/core/extensions/types.ts";
import { isVirtualModel } from "../../src/core/virtual-models.ts";
import { createHarness, type Harness } from "./harness.ts";

describe("extension virtual models", () => {
	it("registers and unregisters a virtual model through the extension API", async () => {
		let api: ExtensionAPI | undefined;
		let harness: Harness | undefined;
		harness = await createHarness({
			extensionFactories: [
				(pi) => {
					api = pi;
					pi.registerVirtualModel({
						provider: "router",
						id: "smart",
						name: "Smart Router",
						thinkingLevels: ["off", "high"],
						route: () => ({
							model: harness!.getModel() as Model<any>,
							thinkingLevel: "off",
						}),
					});
				},
			],
		});
		try {
			const registered = harness.session.modelRegistry.getModelOfType("chat", "router", "smart");
			expect(registered).toBeDefined();
			expect(isVirtualModel(registered!)).toBe(true);
			expect(registered?.name).toBe("Smart Router");
			expect(harness.session.modelRuntime?.getModelOfType("chat", "router", "smart")).toBe(registered);

			api?.unregisterVirtualModel("router", "smart");
			expect(harness.session.modelRegistry.getModelOfType("chat", "router", "smart")).toBeUndefined();
		} finally {
			harness.cleanup();
		}
	});
});
