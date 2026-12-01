import { setReducedMotion, visibleWidth } from "@earendil-works/pi-tui";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ActivityFeedComponent } from "../src/modes/interactive/components/activity-feed.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

beforeAll(() => {
	initTheme("a-tech", false);
});

let feed: ActivityFeedComponent | undefined;

afterEach(() => {
	feed?.dispose();
	feed = undefined;
	setReducedMotion(false);
});

describe("ActivityFeedComponent", () => {
	it("renders one running-tool row and clears on completion", () => {
		feed = new ActivityFeedComponent(() => {});
		feed.start("1", "read", { path: "src/core/agent-session.ts" });

		const lines = feed.render(100);
		expect(lines).toHaveLength(1);
		const line = stripAnsi(lines[0]);
		expect(line).toContain("┊");
		expect(line).toContain("▤"); // a-tech's per-tool glyph
		expect(line).toContain("read");
		expect(line).toContain("agent-session.ts");

		feed.finish("1");
		expect(feed.render(100)).toEqual([]);
	});

	it("truncates a long detail from the end and never wraps", () => {
		feed = new ActivityFeedComponent(() => {});
		feed.start("2", "bash", { command: `npm run ${"x".repeat(200)}` });
		for (const width of [100, 80, 40, 20, 8]) {
			const lines = feed.render(width);
			expect(lines).toHaveLength(1);
			expect(visibleWidth(lines[0])).toBeLessThanOrEqual(width);
			expect(lines[0]).not.toContain("\n");
		}
		const wide = stripAnsi(feed.render(60)[0]);
		expect(wide).toContain("…");
		expect(wide).not.toContain("x".repeat(100));
	});

	it("shows the most recent tool while several run in parallel", () => {
		feed = new ActivityFeedComponent(() => {});
		feed.start("a", "grep", { pattern: "first" });
		feed.start("b", "ls", { path: "src" });
		expect(stripAnsi(feed.render(100)[0])).toContain("ls");
		feed.finish("b");
		expect(stripAnsi(feed.render(100)[0])).toContain("grep");
	});

	it("respects reduced motion by rendering no spinner frame", () => {
		setReducedMotion(true);
		feed = new ActivityFeedComponent(() => {});
		feed.start("3", "read", { path: "README.md" });
		const line = stripAnsi(feed.render(100)[0]);
		for (const frame of ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]) {
			expect(line).not.toContain(frame);
		}
	});
});
