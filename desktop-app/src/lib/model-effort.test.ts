import { describe, expect, it } from "vitest";
import { readModelEffort, rememberModelEffort } from "./model-effort";

function memoryStorage() {
	const data = new Map<string, string>();
	return {
		getItem: (key: string) => data.get(key) ?? null,
		setItem: (key: string, value: string) => {
			data.set(key, value);
		},
	};
}

describe("model effort presets", () => {
	it("remembers an effort per model and reads it back", () => {
		const storage = memoryStorage();
		expect(readModelEffort("inception", "mercury-3", storage)).toBeUndefined();
		rememberModelEffort("inception", "mercury-3", "high", storage);
		rememberModelEffort("amaara", "auto", "off", storage);
		expect(readModelEffort("inception", "mercury-3", storage)).toBe("high");
		expect(readModelEffort("amaara", "auto", storage)).toBe("off");
		expect(readModelEffort("inception", "other", storage)).toBeUndefined();
	});

	it("ignores corrupt or unknown stored values", () => {
		const storage = memoryStorage();
		storage.setItem("a-coder:model-effort-presets", '{"inception/mercury-3":"ultra","amaara/auto":"low"}');
		expect(readModelEffort("inception", "mercury-3", storage)).toBeUndefined();
		expect(readModelEffort("amaara", "auto", storage)).toBe("low");
		storage.setItem("a-coder:model-effort-presets", "not json");
		expect(readModelEffort("amaara", "auto", storage)).toBeUndefined();
	});
});
