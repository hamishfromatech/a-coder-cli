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

	it("steers a running turn with a second prompt", async () => {
		const dir = await tempDir();
		const cwd = await tempDir();
		directories.add(cwd);
		const store = await openStore(
			sqliteBackend(await openNodeSqliteDatabase(join(dir, "store.sqlite"))),
			BACKGROUND_CONTEXT,
		);
		const storage = await StoreStorage.open(store, "test.steer", BACKGROUND_CONTEXT);
		const faux = fauxProvider();
		const models = createModels();
		models.setProvider(faux.provider);
		let releaseFirst: (() => void) | undefined;
		const gate = new Promise<void>((resolve) => {
			releaseFirst = resolve;
		});
		let seenContext = "";
		faux.setResponses([
			async () => {
				await gate;
				return fauxAssistantMessage("first answer");
			},
			(context) => {
				seenContext = JSON.stringify(context.messages);
				return fauxAssistantMessage("steered answer");
			},
		]);
		const session = await openDurableSession({
			storage,
			runId: "session-steer",
			models,
			model: { provider: "faux", id: "faux-1" },
			cwd,
		});
		try {
			const first = await session.submit("first prompt");
			await new Promise((resolve) => setTimeout(resolve, 20));
			const steer = await session.submit("steer this turn", { whenBusy: "steer" });
			releaseFirst!();
			expect((await first.wait()).text).toContain("first answer");
			expect((await steer.wait()).text).toContain("steered answer");
			expect(seenContext).toContain("steer this turn");
			expect(seenContext).toContain("first answer");
		} finally {
			await session.close();
			await storage.close(BACKGROUND_CONTEXT);
			await store.close(BACKGROUND_CONTEXT);
			await rm(dir, { recursive: true, force: true });
			await rm(cwd, { recursive: true, force: true });
		}
	});

	it("honours the harness steering and follow-up queue modes", async () => {
		const dir = await tempDir();
		const cwd = await tempDir();
		directories.add(cwd);
		const store = await openStore(
			sqliteBackend(await openNodeSqliteDatabase(join(dir, "store.sqlite"))),
			BACKGROUND_CONTEXT,
		);
		const storage = await StoreStorage.open(store, "test.queue-modes", BACKGROUND_CONTEXT);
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
			() => fauxAssistantMessage("third answer"),
		]);
		const session = await openDurableSession({
			storage,
			runId: "session-queue-modes",
			models,
			model: { provider: "faux", id: "faux-1" },
			cwd,
			settings: { steeringMode: "all", followUpMode: "all" },
		});
		try {
			const first = await session.submit("first prompt");
			await new Promise((resolve) => setTimeout(resolve, 20));
			const a = await session.submit("follow-up a", { whenBusy: "followUp" });
			const b = await session.submit("follow-up b", { whenBusy: "followUp" });
			releaseFirst!();
			expect((await first.wait()).text).toContain("first answer");
			// `followUpMode: "all"` places both queued prompts in one run, which one answer settles.
			expect((await a.wait()).text).toContain("second answer");
			expect((await b.wait()).text).toContain("second answer");
		} finally {
			await session.close();
			await storage.close(BACKGROUND_CONTEXT);
			await store.close(BACKGROUND_CONTEXT);
			await rm(dir, { recursive: true, force: true });
			await rm(cwd, { recursive: true, force: true });
		}
	});

	it("manually compacts the conversation and places a summary entry", async () => {
		const dir = await tempDir();
		const cwd = await tempDir();
		directories.add(cwd);
		const store = await openStore(
			sqliteBackend(await openNodeSqliteDatabase(join(dir, "store.sqlite"))),
			BACKGROUND_CONTEXT,
		);
		const storage = await StoreStorage.open(store, "test.compact", BACKGROUND_CONTEXT);
		const faux = fauxProvider();
		const models = createModels();
		models.setProvider(faux.provider);
		faux.setResponses([
			() => fauxAssistantMessage("a1"),
			() => fauxAssistantMessage("a2"),
			() => fauxAssistantMessage("a3"),
		]);
		const session = await openDurableSession({
			storage,
			runId: "session-compact",
			models,
			model: { provider: "faux", id: "faux-1" },
			cwd,
			settings: {
				compaction: { enabled: false, reserveTokens: 1000, keepRecentTokens: 10, backgroundTokens: 0 },
			},
		});
		try {
			for (const prompt of ["u1", "u2", "u3"]) {
				await (await session.submit(prompt)).wait();
			}
			faux.setResponses([() => fauxAssistantMessage("SUMMARY TEXT")]);
			const outcome = await session.compact("focus on files");
			expect(outcome.status).toBe("completed");
			const entries = await session.entries(200);
			expect(entries.some((entry) => entry.kind === "pi.compaction")).toBe(true);
		} finally {
			await session.close();
			await storage.close(BACKGROUND_CONTEXT);
			await store.close(BACKGROUND_CONTEXT);
			await rm(dir, { recursive: true, force: true });
			await rm(cwd, { recursive: true, force: true });
		}
	});

	it("cancels a running compaction and reports false when none runs", async () => {
		const dir = await tempDir();
		const cwd = await tempDir();
		directories.add(cwd);
		const store = await openStore(
			sqliteBackend(await openNodeSqliteDatabase(join(dir, "store.sqlite"))),
			BACKGROUND_CONTEXT,
		);
		const storage = await StoreStorage.open(store, "test.cancel-compact", BACKGROUND_CONTEXT);
		const faux = fauxProvider();
		const models = createModels();
		models.setProvider(faux.provider);
		faux.setResponses([
			() => fauxAssistantMessage("a1"),
			() => fauxAssistantMessage("a2"),
			() => fauxAssistantMessage("a3"),
		]);
		const session = await openDurableSession({
			storage,
			runId: "session-cancel-compact",
			models,
			model: { provider: "faux", id: "faux-1" },
			cwd,
			settings: {
				compaction: { enabled: false, reserveTokens: 1000, keepRecentTokens: 10, backgroundTokens: 0 },
			},
		});
		try {
			for (const prompt of ["u1", "u2", "u3"]) {
				await (await session.submit(prompt)).wait();
			}
			expect(await session.cancelCompaction()).toBe(false);
			faux.setResponses([
				async () => {
					await new Promise((resolve) => setTimeout(resolve, 150));
					return fauxAssistantMessage("SUMMARY TEXT");
				},
			]);
			const pending = session.compact("focus on files");
			let cancelled = false;
			for (let attempt = 0; attempt < 100 && !cancelled; attempt += 1) {
				await new Promise((resolve) => setTimeout(resolve, 10));
				cancelled = await session.cancelCompaction();
			}
			expect(cancelled).toBe(true);
			expect((await pending).status).toBe("aborted");
		} finally {
			await session.close();
			await storage.close(BACKGROUND_CONTEXT);
			await store.close(BACKGROUND_CONTEXT);
			await rm(dir, { recursive: true, force: true });
			await rm(cwd, { recursive: true, force: true });
		}
	});
});
