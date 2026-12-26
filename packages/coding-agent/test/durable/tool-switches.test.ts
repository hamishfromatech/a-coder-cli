import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { openNodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { openStore, sqliteBackend } from "@earendil-works/chord/store";
import { createModels, fauxAssistantMessage, fauxProvider, getCurrentTools } from "@earendil-works/pi-ai";
import { StoreStorage } from "@earendil-works/pi-durable/storage/store";
import { describe, expect, it } from "vitest";
import { openDurableSession } from "../../src/core/durable/session.ts";

const directories = new Set<string>();

async function tempDir(): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), "durable-tool-switches-"));
	directories.add(directory);
	return directory;
}

type FamilySwitches = {
	readonly subagent?: boolean;
	readonly workflows?: boolean;
	readonly tasks?: boolean;
	readonly teams?: boolean;
};

/** Opens a session with the given family switches and reports the tool names offered to the model on its first turn. */
async function offeredTools(switches: FamilySwitches): Promise<string[]> {
	const dir = await tempDir();
	const cwd = await tempDir();
	const store = await openStore(
		sqliteBackend(await openNodeSqliteDatabase(join(dir, "store.sqlite"))),
		BACKGROUND_CONTEXT,
	);
	const storage = await StoreStorage.open(store, "test.tool-switches", BACKGROUND_CONTEXT);
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	let offered: string[] = [];
	faux.setResponses([
		(context) => {
			offered = getCurrentTools(context.messages).map((tool) => tool.name);
			return fauxAssistantMessage("ok");
		},
	]);
	const session = await openDurableSession({
		storage,
		runId: "tool-switches",
		models,
		model: { provider: "faux", id: "faux-1" },
		cwd,
		...(switches.subagent === undefined ? {} : { subagent: switches.subagent }),
		...(switches.workflows === undefined ? {} : { workflows: switches.workflows }),
		...(switches.tasks === undefined ? {} : { tasks: switches.tasks }),
		...(switches.teams === undefined ? {} : { teams: switches.teams }),
	});
	try {
		const submission = await session.submit("hi");
		expect((await submission.wait()).text).toContain("ok");
	} finally {
		await session.close();
		await storage.close(BACKGROUND_CONTEXT);
		await store.close(BACKGROUND_CONTEXT);
		await rm(dir, { recursive: true, force: true });
		await rm(cwd, { recursive: true, force: true });
	}
	return offered;
}

describe("durable tool family switches", () => {
	it("exposes the tool families by default", async () => {
		const tools = await offeredTools({});
		expect(tools).toContain("read");
		expect(tools).toContain("subagent");
		expect(tools).toContain("workflow");
		expect(tools).toContain("task_create");
		expect(tools).toContain("team_create");
	});

	it("hides the families switched off", async () => {
		const tools = await offeredTools({ subagent: false, workflows: false, tasks: false, teams: false });
		expect(tools).toContain("read");
		expect(tools).not.toContain("subagent");
		expect(tools).not.toContain("workflow");
		expect(tools).not.toContain("task_create");
		expect(tools).not.toContain("team_create");
	});
});
