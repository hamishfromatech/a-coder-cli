import { visibleWidth } from "@earendil-works/pi-tui";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { AgentSession } from "../src/core/agent-session.ts";
import type { ReadonlyFooterDataProvider } from "../src/core/footer-data-provider.ts";
import { FooterComponent } from "../src/modes/interactive/components/footer.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

beforeAll(() => {
	initTheme("dark", false);
});

function makeSession(): AgentSession {
	const session = {
		state: {
			model: { id: "test-model", provider: "test", contextWindow: 200_000, reasoning: false },
			thinkingLevel: "off",
		},
		sessionManager: {
			getEntries: () => [
				{ type: "compaction" },
				{
					type: "message",
					message: {
						role: "assistant",
						usage: { input: 1_000, output: 200, cacheRead: 0, cacheWrite: 0, cost: { total: 0.01 } },
					},
				},
			],
			getHeader: () => ({
				type: "session",
				id: "s1",
				timestamp: new Date(Date.now() - 90_000).toISOString(),
				cwd: "/tmp/project",
			}),
			getSessionName: () => undefined,
			getCwd: () => "/tmp/project",
		},
		getContextUsage: () => ({ percent: 10, contextWindow: 200_000 }),
		modelRegistry: { isUsingOAuth: () => false },
		listSubAgents: () => [{ status: "running" }, { status: "running" }, { status: "done" }],
	} as unknown as AgentSession;

	return session;
}

function makeFooterData(): ReadonlyFooterDataProvider {
	return {
		getGitBranch: () => "main",
		getExtensionStatuses: () => new Map<string, string>(),
		getAvailableProviderCount: () => 1,
		onBranchChange: () => () => {},
	} as unknown as ReadonlyFooterDataProvider;
}

function render(footer: FooterComponent, width: number): string {
	return stripAnsi(footer.render(width).join("\n"));
}

describe("footer operational segments", () => {
	afterEach(() => {
		// No shared state; the session is per test.
	});

	it("shows session duration, compaction count and running subagents", () => {
		const footer = new FooterComponent(makeSession(), makeFooterData());
		const out = render(footer, 160);
		expect(out).toContain("1m"); // 90s session -> whole-minute format
		expect(out).toContain("⟳ 1");
		expect(out).toContain("⛓ 2");
	});

	it("uses one slot for live elapsed and idle-since", () => {
		const footer = new FooterComponent(makeSession(), makeFooterData());
		footer.setTurnTiming(Date.now() - 5_000, undefined);
		const live = render(footer, 160);
		expect(live).toContain("⏱");
		expect(live).not.toContain("✓ ");

		footer.setTurnTiming(undefined, Date.now() - 5_000);
		const idle = render(footer, 160);
		expect(idle).toContain("✓");
		expect(idle).not.toContain("⏱");
	});

	it("keeps the new segments inside an 80-column line", () => {
		const footer = new FooterComponent(makeSession(), makeFooterData());
		footer.setTurnTiming(Date.now() - 5_000, undefined);
		for (const line of footer.render(80)) {
			expect(visibleWidth(line)).toBeLessThanOrEqual(80);
		}
		expect(render(footer, 80)).toContain("⏱");
	});

	it("hides background counts when they are zero", () => {
		const session = makeSession() as unknown as {
			listSubAgents: () => { status: string }[];
		};
		session.listSubAgents = () => [];
		const footer = new FooterComponent(session as unknown as AgentSession, makeFooterData());
		footer.setActiveTaskCount(0);
		const out = render(footer, 160);
		expect(out).not.toContain("⛓");
		expect(out).not.toContain("▸");
	});
});
