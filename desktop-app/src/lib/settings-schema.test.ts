import { describe, expect, it } from "vitest";
import { listNavGroups, listNavItems, SETTINGS_SECTIONS } from "./settings-schema";

describe("settings navigation", () => {
	it("covers every nav page exactly once", () => {
		const expected = [...new Set(SETTINGS_SECTIONS.map((section) => section.navId))];
		const actual = listNavItems().map((item) => item.id);
		expect(actual.sort()).toEqual(expected.sort());
		expect(new Set(actual).size).toBe(actual.length);
	});

	it("puts the everyday pages first", () => {
		const groups = listNavGroups();
		expect(groups[0]?.label).toBe("App");
		expect(groups[0]?.items.map((item) => item.id)).toEqual([
			"general",
			"account",
		]);
		const flat = listNavItems().map((item) => item.id);
		expect(flat.indexOf("general")).toBeLessThan(flat.indexOf("advanced"));
	});

	it("labels every group and keeps only non-empty groups", () => {
		for (const group of listNavGroups()) {
			expect(group.label.length).toBeGreaterThan(0);
			expect(group.items.length).toBeGreaterThan(0);
		}
	});
});

describe("scheduled task durability", () => {
	it("exposes the crash-proof runs toggle and syncs it at runtime", () => {
		const fields = SETTINGS_SECTIONS.flatMap((section) => section.fields ?? []);
		const durable = fields.find((field) => field.path === "cron.durable");
		expect(durable).toMatchObject({
			kind: "toggle",
			runtimeSync: "cronDurable",
			advanced: true,
		});
	});
});

describe("recipe settings", () => {
	const fields = SETTINGS_SECTIONS.find((section) => section.navId === "recipes")?.fields ?? [];

	it("exposes recipe switches, save scope and model pickers", () => {
		expect(fields.find((field) => field.path === "recipe.enabled")).toMatchObject({
			kind: "toggle",
			runtimeSync: "recipe",
		});
		expect(fields.find((field) => field.path === "recipe.models")).toMatchObject({
			kind: "toggle",
			runtimeSync: "recipe",
		});
		expect(fields.find((field) => field.path === "recipe.defaultScope")).toMatchObject({
			kind: "select",
			runtimeSync: "recipe",
		});
		expect(fields.find((field) => field.path === "recipe.chatModel")).toMatchObject({
			kind: "custom",
			widget: "recipeChatModel",
			runtimeSync: "recipe",
		});
		expect(fields.find((field) => field.path === "recipe.decisionModel")).toMatchObject({
			kind: "custom",
			widget: "recipeDecisionModel",
			runtimeSync: "recipe",
		});
	});

	it("lives in the Assistant group", () => {
		const assistant = listNavGroups().find((group) => group.label === "Assistant");
		expect(assistant?.items.map((item) => item.id)).toContain("recipes");
	});
});

describe("IDE settings", () => {
	const fields = SETTINGS_SECTIONS.find((section) => section.navId === "ide")?.cards?.flatMap((card) => card.fields) ?? [];

	it("offers a FIM-only completion model picker", () => {
		expect(fields.find((field) => field.path === "prediction.model")).toMatchObject({
			kind: "custom",
			widget: "fimModel",
		});
	});

	it("syncs every engine prediction setting at runtime", () => {
		for (const path of [
			"prediction.enabled",
			"prediction.debounceMs",
			"prediction.maxTokens",
			"prediction.timeoutMs",
			"prediction.suffixLimit",
		]) {
			expect(fields.find((field) => field.path === path), path).toMatchObject({ runtimeSync: "prediction" });
		}
	});

	it("has a desktop-local editor card and lives in the workspace group", () => {
		expect(fields.find((field) => field.path === "ideEditor")?.widget).toBe("ideEditor");
		const workspace = listNavGroups().find((group) => group.label === "Workspace");
		expect(workspace?.items.map((item) => item.id)).toContain("ide");
	});
});
