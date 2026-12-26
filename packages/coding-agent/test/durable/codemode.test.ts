// Tests of the code mode tool a session-scoped durable harness installs: the registration itself, and the wiring into
// `openDurableSession` (the model is offered `codemode` and the prompt gains its section). No script is ever run, so no
// QuickJS worker starts: the sandbox launches one per script and nothing else.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { openNodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { openStore, sqliteBackend } from "@earendil-works/chord/store";
import {
	createModels,
	fauxAssistantMessage,
	fauxProvider,
	getCurrentSystemMessage,
	getCurrentTools,
} from "@earendil-works/pi-ai";
import type { CodemodeSandboxBase } from "@earendil-works/pi-codemode";
import { createRegistry } from "@earendil-works/pi-durable";
import { StoreStorage } from "@earendil-works/pi-durable/storage/store";
import { describe, expect, it, vi } from "vitest";
// Imported through the durable barrel, so the re-export is covered too.
import { type DurableSession, installDurableCodemode, openDurableSession } from "../../src/core/durable/runner.ts";

/** A session opened over a faux model, recording what the first request was offered. */
interface SessionFixture {
	readonly session: DurableSession;
	readonly seen: { tools: string[]; sections: string[] };
	close(): Promise<void>;
}

async function openFixture(options: { readonly runId: string; readonly codemode?: boolean }): Promise<SessionFixture> {
	const dir = await mkdtemp(join(tmpdir(), "durable-codemode-"));
	const cwd = await mkdtemp(join(tmpdir(), "durable-codemode-cwd-"));
	const store = await openStore(
		sqliteBackend(await openNodeSqliteDatabase(join(dir, "store.sqlite"))),
		BACKGROUND_CONTEXT,
	);
	const storage = await StoreStorage.open(store, options.runId, BACKGROUND_CONTEXT);
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	const seen: { tools: string[]; sections: string[] } = { tools: [], sections: [] };
	faux.setResponses([
		(context) => {
			seen.tools = getCurrentTools(context.messages).map((tool) => tool.name);
			const system = getCurrentSystemMessage(context.messages);
			seen.sections = Object.keys(system?.sections ?? {});
			return fauxAssistantMessage("answered");
		},
	]);
	const session = await openDurableSession({
		storage,
		runId: options.runId,
		models,
		model: { provider: "faux", id: "faux-1" },
		cwd,
		...(options.codemode === undefined ? {} : { codemode: options.codemode }),
	});
	return {
		session,
		seen,
		async close() {
			await session.close();
			await storage.close(BACKGROUND_CONTEXT);
			await store.close(BACKGROUND_CONTEXT);
			await rm(dir, { recursive: true, force: true });
			await rm(cwd, { recursive: true, force: true });
		},
	};
}

describe("durable code mode", () => {
	it("installs nothing unless the session asks for it", async () => {
		const registry = createRegistry();
		for (const options of [undefined, false] as const) {
			const installation = installDurableCodemode(registry, options);
			expect(installation.installed).toBe(false);
			expect(installation.toolNames).toEqual([]);
			await installation.close();
		}
		expect(registry.snapshot().extension("codemode")).toBeUndefined();
		expect(registry.snapshot().tools()).toEqual([]);
	});

	it("installs the codemode tool and its prompt section when enabled", () => {
		const registry = createRegistry();
		const installation = installDurableCodemode(registry, true);
		expect(installation.installed).toBe(true);
		expect(installation.toolNames[0]).toBe("codemode");
		// The code mode globals are script-only tools beside `codemode`.
		expect(installation.toolNames.length).toBeGreaterThan(1);
		const extension = registry.snapshot().extension("codemode");
		expect(extension?.name).toBe("codemode");
		expect(extension?.sections?.map((section) => section.key)).toContain("codemode");
		const tool = registry
			.snapshot()
			.tools()
			.find((entry) => entry.tool.name === "codemode");
		expect(tool?.tool).toMatchObject({ name: "codemode", callers: ["model"], replay: "safe" });
	});

	it("passes the code mode options through: no `models.*` globals when they are off", () => {
		const withModels = createRegistry();
		expect(installDurableCodemode(withModels, true).toolNames).toContain("pi.codemode.models.classify");
		const withoutModels = createRegistry();
		const installation = installDurableCodemode(withoutModels, { models: false, inlineBudget: 2_000 });
		expect(installation.toolNames).toEqual(["codemode"]);
		expect(
			withoutModels
				.snapshot()
				.tools()
				.map((entry) => entry.tool.name),
		).toEqual(["codemode"]);
	});

	it("returns the same empty installation for an install that was not asked for", async () => {
		const registry = createRegistry();
		const first = installDurableCodemode(registry);
		const second = installDurableCodemode(registry, false);
		expect(first).toBe(second);
		expect(await first.close()).toBeUndefined();
	});

	it("closes the sandbox it created, and leaves a caller's sandbox alone", async () => {
		const close = vi.fn(async () => {});
		const sandbox = { close } as unknown as CodemodeSandboxBase;
		const injected = installDurableCodemode(createRegistry(), { sandbox });
		await injected.close();
		expect(close).not.toHaveBeenCalled();
		// A sandbox it made itself is closed, and closing twice is harmless.
		const owned = installDurableCodemode(createRegistry(), true);
		await owned.close();
		await owned.close();
		expect(owned.toolNames[0]).toBe("codemode");
	});

	it("offers `codemode` to the model and adds its prompt section when the session enables it", async () => {
		const fixture = await openFixture({ runId: "session-codemode-on", codemode: true });
		try {
			const submission = await fixture.session.submit("write a script");
			expect((await submission.wait()).text).toBe("answered");
			expect(fixture.seen.tools).toContain("codemode");
			// The coding tools are still offered beside it.
			expect(fixture.seen.tools).toContain("read");
			expect(fixture.seen.sections).toContain("codemode");
		} finally {
			await fixture.close();
		}
	});

	it("leaves `codemode` out of the session when it is not enabled", async () => {
		const fixture = await openFixture({ runId: "session-codemode-off" });
		try {
			const submission = await fixture.session.submit("write a script");
			expect((await submission.wait()).text).toBe("answered");
			expect(fixture.seen.tools).not.toContain("codemode");
			expect(fixture.seen.sections).not.toContain("codemode");
		} finally {
			await fixture.close();
		}
	});
});
