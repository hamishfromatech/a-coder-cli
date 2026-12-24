import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { openNodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { openStore, sqliteBackend } from "@earendil-works/chord/store";
import { createModels, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { StoreStorage } from "@earendil-works/pi-durable/storage/store";
import { describe, expect, it } from "vitest";
import { openDurableSession } from "../../src/core/durable/session.ts";

const directories = new Set<string>();

async function tempDir(): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), "durable-session-"));
	directories.add(directory);
	return directory;
}

describe("session-scoped durable harness", () => {
	it("keeps one conversation open across turns and sees earlier answers", async () => {
		const dir = await tempDir();
		const cwd = await tempDir();
		directories.add(cwd);
		const store = await openStore(
			sqliteBackend(await openNodeSqliteDatabase(join(dir, "store.sqlite"))),
			BACKGROUND_CONTEXT,
		);
		const storage = await StoreStorage.open(store, "test.session", BACKGROUND_CONTEXT);
		const faux = fauxProvider();
		const models = createModels();
		models.setProvider(faux.provider);
		let seenContext = "";
		faux.setResponses([
			() => fauxAssistantMessage("first answer"),
			(context) => {
				seenContext = JSON.stringify(context.messages);
				return fauxAssistantMessage("second answer");
			},
		]);
		const session = await openDurableSession({
			storage,
			runId: "session-1",
			models,
			model: { provider: "faux", id: "faux-1" },
			cwd,
		});
		try {
			const first = await session.submit("first prompt");
			expect((await first.wait()).text).toContain("first answer");
			const second = await session.submit("second prompt");
			expect((await second.wait()).text).toContain("second answer");
			expect(seenContext).toContain("first answer");
			expect(seenContext).toContain("second prompt");
			expect(await session.lastAnswer()).toContain("second answer");
		} finally {
			await session.close();
			await session.close();
			await storage.close(BACKGROUND_CONTEXT);
			await store.close(BACKGROUND_CONTEXT);
			await rm(dir, { recursive: true, force: true });
			await rm(cwd, { recursive: true, force: true });
		}
	});

	it("passes instructions into the model context", async () => {
		const dir = await tempDir();
		const cwd = await tempDir();
		directories.add(cwd);
		const store = await openStore(
			sqliteBackend(await openNodeSqliteDatabase(join(dir, "store.sqlite"))),
			BACKGROUND_CONTEXT,
		);
		const storage = await StoreStorage.open(store, "test.instructions", BACKGROUND_CONTEXT);
		const faux = fauxProvider();
		const models = createModels();
		models.setProvider(faux.provider);
		let seenContext = "";
		faux.setResponses([
			(context) => {
				seenContext = JSON.stringify(context.messages);
				return fauxAssistantMessage("ok");
			},
		]);
		const session = await openDurableSession({
			storage,
			runId: "session-instructions",
			models,
			model: { provider: "faux", id: "faux-1" },
			cwd,
			instructions: "PROJECT RULES MUST BE FOLLOWED",
		});
		try {
			const submission = await session.submit("hello");
			expect((await submission.wait()).text).toBe("ok");
			expect(seenContext).toContain("PROJECT RULES MUST BE FOLLOWED");
		} finally {
			await session.close();
			await storage.close(BACKGROUND_CONTEXT);
			await store.close(BACKGROUND_CONTEXT);
			await rm(dir, { recursive: true, force: true });
			await rm(cwd, { recursive: true, force: true });
		}
	});

	it("queues a follow-up while a run is active and answers it after the first run", async () => {
		const dir = await tempDir();
		const cwd = await tempDir();
		directories.add(cwd);
		const store = await openStore(
			sqliteBackend(await openNodeSqliteDatabase(join(dir, "store.sqlite"))),
			BACKGROUND_CONTEXT,
		);
		const storage = await StoreStorage.open(store, "test.followup", BACKGROUND_CONTEXT);
		const faux = fauxProvider();
		const models = createModels();
		models.setProvider(faux.provider);
		let releaseFirst: (() => void) | undefined;
		const gate = new Promise<void>((resolve) => {
			releaseFirst = resolve;
		});
		faux.setResponses([
			async () => {
				await gate;
				return fauxAssistantMessage("first answer");
			},
			() => fauxAssistantMessage("second answer"),
		]);
		const session = await openDurableSession({
			storage,
			runId: "session-followup",
			models,
			model: { provider: "faux", id: "faux-1" },
			cwd,
		});
		try {
			const first = await session.submit("first prompt");
			await new Promise((resolve) => setTimeout(resolve, 20));
			const second = await session.submit("second prompt", { whenBusy: "followUp" });
			releaseFirst!();
			expect((await first.wait()).text).toContain("first answer");
			expect((await second.wait()).text).toContain("second answer");
		} finally {
			await session.close();
			await storage.close(BACKGROUND_CONTEXT);
			await store.close(BACKGROUND_CONTEXT);
			await rm(dir, { recursive: true, force: true });
			await rm(cwd, { recursive: true, force: true });
		}
	});
});
