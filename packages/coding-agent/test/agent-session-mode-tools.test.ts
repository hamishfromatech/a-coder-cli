import { describe, expect, it } from "vitest";

import { createTestSession } from "./utilities.ts";

/**
 * A mode narrows the tool set while it is active and must hand it back exactly as it was.
 *
 * The failure this pins: entering a mode replaces the active set with its allowlist, so on the
 * way out every tool outside that subset looks "newly discovered" to the registry rebuild and
 * gets switched on. Switching Learn back to Default used to leave `computer` active even when
 * computer use is disabled, plus all six teaching tools and any MCP tool in the session.
 */
describe("agent mode tool restore", () => {
	it("restores exactly the pre-mode tool set when leaving a mode", () => {
		const { session, cleanup } = createTestSession();
		try {
			const before = new Set(session.getActiveToolNames());

			session.setAgentMode("learn");
			const during = new Set(session.getActiveToolNames());
			// Learn has an allowlist, so some tools must have been dropped for this to mean anything.
			expect(during.size).toBeLessThan(before.size);

			session.setAgentMode("default");
			const after = new Set(session.getActiveToolNames());

			expect([...after].sort()).toEqual([...before].sort());
		} finally {
			cleanup();
		}
	});

	it("does not re-enable a tool the pre-mode session did not have", () => {
		const { session, cleanup } = createTestSession({ settingsOverrides: { computerUse: false } });
		try {
			session.setAgentMode("learn");
			session.setAgentMode("default");

			expect(session.getActiveToolNames()).not.toContain("computer");
		} finally {
			cleanup();
		}
	});
});
