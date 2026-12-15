import { describe, expect, test } from "vitest";
import { shouldPollDarwinWatchers } from "../src/utils/fs-watch.ts";

describe("shouldPollDarwinWatchers", () => {
	test("polls on Darwin under Bun", () => {
		expect(shouldPollDarwinWatchers("darwin", { bun: "1.3.13" } as unknown as NodeJS.ProcessVersions)).toBe(true);
	});

	test("keeps fs.watch on Darwin under Node", () => {
		expect(shouldPollDarwinWatchers("darwin", {} as unknown as NodeJS.ProcessVersions)).toBe(false);
	});

	test("keeps fs.watch on non-Darwin Bun", () => {
		expect(shouldPollDarwinWatchers("linux", { bun: "1.3.13" } as unknown as NodeJS.ProcessVersions)).toBe(false);
	});
});
