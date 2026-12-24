import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { openNodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { openStore, sqliteBackend } from "@earendil-works/chord/store";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, getCurrentTools } from "@earendil-works/pi-ai";
import { createRegistry } from "@earendil-works/pi-durable";
import { StoreStorage } from "@earendil-works/pi-durable/storage/store";
import { afterAll, describe, expect, it } from "vitest";
import { openDurableSession } from "../../src/core/durable/session.ts";
import {
	DURABLE_SUBAGENT_EXTENSION,
	DURABLE_SUBAGENT_TOOL,
	installDurableSubagent,
} from "../../src/core/durable/subagent.ts";

const directories = new Set<string>();

async function tempDir(): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), "durable-subagent-"));
	directories.add(directory);
	return directory;
}

afterAll(async () => {
	for (const directory of directories) await rm(directory, { recursive: true, force: true });
});

async function openSession(runId: string, options: { subagent?: boolean } = {}) {
	const dir = await tempDir();
	const cwd = await tempDir();
	const store = await openStore(
		sqliteBackend(await openNodeSqliteDatabase(join(dir, "store.sqlite"))),
		BACKGROUND_CONTEXT,
	);
	const storage = await StoreStorage.open(store, `test.${runId}`, BACKGROUND_CONTEXT);
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	const session = await openDurableSession({
		storage,
		runId,
		models,
		model: { provider: "faux", id: "faux-1" },
		cwd,
		...(options.subagent === undefined ? {} : { subagent: options.subagent }),
	});
	return {
		session,
		faux,
		async cleanup() {
			await session.close();
			await storage.close(BACKGROUND_CONTEXT);
			await store.close(BACKGROUND_CONTEXT);
		},
	};
}

describe("durable subagent tool", () => {
	it("installs the subagent extension and tool unless turned off", () => {
		const registry = createRegistry();
		const installed = installDurableSubagent(registry);
		expect(installed).toEqual({ installed: true, toolNames: [DURABLE_SUBAGENT_TOOL] });
		expect(registry.snapshot().extension(DURABLE_SUBAGENT_EXTENSION)).toBeDefined();
		expect(
			registry
				.snapshot()
				.tools()
				.map((entry) => entry.tool.name),
		).toContain(DURABLE_SUBAGENT_TOOL);

		const off = createRegistry();
		expect(installDurableSubagent(off, false)).toEqual({ installed: false, toolNames: [] });
		expect(off.snapshot().extension(DURABLE_SUBAGENT_EXTENSION)).toBeUndefined();
		expect(off.snapshot().tools()).toEqual([]);
	});

	it("delegates a task to a child conversation and returns its answer", async () => {
		const { session, faux, cleanup } = await openSession("subagent-delegate");
		try {
			let parentTools: string[] = [];
			let childTools: string[] = [];
			let childContext = "";
			let parentAnswerContext = "";
			faux.setResponses([
				(context) => {
					parentTools = getCurrentTools(context.messages).map((tool) => tool.name);
					return fauxAssistantMessage(
						[fauxToolCall(DURABLE_SUBAGENT_TOOL, { task: "Name three prime numbers." }, { id: "call-1" })],
						{ stopReason: "toolUse" },
					);
				},
				(context) => {
					childTools = getCurrentTools(context.messages).map((tool) => tool.name);
					childContext = JSON.stringify(context.messages);
					return fauxAssistantMessage("2, 3, and 5.");
				},
				(context) => {
					parentAnswerContext = JSON.stringify(context.messages);
					return fauxAssistantMessage("The subagent says: 2, 3, and 5.");
				},
			]);
			const submission = await session.submit("delegate the prime question");
			expect((await submission.wait()).text).toBe("The subagent says: 2, 3, and 5.");
			expect(parentTools).toContain(DURABLE_SUBAGENT_TOOL);
			expect(childContext).toContain("Name three prime numbers.");
			// The child keeps the coding tools but is not offered the subagent tool, so it cannot delegate further.
			expect(childTools).toContain("read");
			expect(childTools).not.toContain(DURABLE_SUBAGENT_TOOL);
			expect(parentAnswerContext).toContain("2, 3, and 5.");
		} finally {
			await cleanup();
		}
	});

	it("leaves the tool out of the model's tools when subagent is false", async () => {
		const { session, faux, cleanup } = await openSession("subagent-off", { subagent: false });
		try {
			let offered: string[] = [];
			faux.setResponses([
				(context) => {
					offered = getCurrentTools(context.messages).map((tool) => tool.name);
					return fauxAssistantMessage("no delegation");
				},
			]);
			const submission = await session.submit("hello");
			expect((await submission.wait()).text).toBe("no delegation");
			expect(offered).toContain("read");
			expect(offered).not.toContain(DURABLE_SUBAGENT_TOOL);
		} finally {
			await cleanup();
		}
	});
});
