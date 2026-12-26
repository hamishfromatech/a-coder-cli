import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { openNodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { openStore, sqliteBackend } from "@earendil-works/chord/store";
import {
	createModels,
	type FauxResponseFactory,
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
	getCurrentTools,
} from "@earendil-works/pi-ai";
import { createRegistry } from "@earendil-works/pi-durable";
import { StoreStorage } from "@earendil-works/pi-durable/storage/store";
import { afterAll, describe, expect, it } from "vitest";
import { openDurableSession } from "../../src/core/durable/session.ts";
import {
	DURABLE_WORKFLOW_EXTENSION,
	DURABLE_WORKFLOW_TOOL,
	installDurableWorkflow,
} from "../../src/core/durable/workflow.ts";

const directories = new Set<string>();

async function tempDir(): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), "durable-workflow-"));
	directories.add(directory);
	return directory;
}

afterAll(async () => {
	for (const directory of directories) await rm(directory, { recursive: true, force: true });
});

async function openSession(runId: string, options: { workflows?: boolean } = {}) {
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
		...(options.workflows === undefined ? {} : { workflows: options.workflows }),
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

const GREET_SCRIPT = `export const meta = {
	name: "greet",
	description: "Fan out greetings",
	phases: ["fan"],
};

const first = await agent("Say the greeting", { label: "greeter" });
const rest = await pipeline(["x", "y"], async (item) => agent(\`Echo \${item}\`, { label: \`echo-\${item}\` }));
return { first, rest };
`;

describe("durable workflow tool", () => {
	it("installs the workflow extension and tool unless turned off", () => {
		const registry = createRegistry();
		const installed = installDurableWorkflow(registry);
		expect(installed).toEqual({ installed: true, toolNames: [DURABLE_WORKFLOW_TOOL] });
		expect(registry.snapshot().extension(DURABLE_WORKFLOW_EXTENSION)).toBeDefined();
		expect(
			registry
				.snapshot()
				.tools()
				.map((entry) => entry.tool.name),
		).toContain(DURABLE_WORKFLOW_TOOL);

		const off = createRegistry();
		expect(installDurableWorkflow(off, false)).toEqual({ installed: false, toolNames: [] });
		expect(off.snapshot().extension(DURABLE_WORKFLOW_EXTENSION)).toBeUndefined();
		expect(off.snapshot().tools()).toEqual([]);
	});

	it("runs each agent() call on its own child conversation and returns the report", async () => {
		const { session, faux, cleanup } = await openSession("workflow-run");
		try {
			let parentTools: string[] = [];
			const childTools: string[][] = [];
			const childPrompts: string[] = [];
			let parentAnswerContext = "";
			const childResponses: FauxResponseFactory[] = ["hello there", "echo x", "echo y"].map(
				(answer): FauxResponseFactory =>
					(context) => {
						childTools.push(getCurrentTools(context.messages).map((tool) => tool.name));
						childPrompts.push(JSON.stringify(context.messages));
						return fauxAssistantMessage(answer);
					},
			);
			faux.setResponses([
				(context) => {
					parentTools = getCurrentTools(context.messages).map((tool) => tool.name);
					return fauxAssistantMessage(
						[fauxToolCall(DURABLE_WORKFLOW_TOOL, { script: GREET_SCRIPT }, { id: "call-1" })],
						{ stopReason: "toolUse" },
					);
				},
				...childResponses,
				(context) => {
					parentAnswerContext = JSON.stringify(context.messages);
					return fauxAssistantMessage("workflow finished");
				},
			]);
			const submission = await session.submit("run the greeting workflow");
			expect((await submission.wait()).text).toBe("workflow finished");
			expect(parentTools).toContain(DURABLE_WORKFLOW_TOOL);
			expect(childTools).toHaveLength(3);
			for (const tools of childTools) {
				// Children inherit the coding tools but not the workflow tool, so they cannot start another run.
				expect(tools).toContain("read");
				expect(tools).not.toContain(DURABLE_WORKFLOW_TOOL);
			}
			expect(childPrompts[0]).toContain("Say the greeting");
			expect(childPrompts[1]).toContain("Echo x");
			expect(childPrompts[2]).toContain("Echo y");
			expect(parentAnswerContext).toContain("hello there");
			expect(parentAnswerContext).toContain("echo y");
			expect(parentAnswerContext).toContain('\\"greet\\"');
		} finally {
			await cleanup();
		}
	});

	it("retries a structured output that fails schema validation", async () => {
		const script = `export const meta = { name: "rate" };
const verdict = await agent("Rate the change", {
	schema: { type: "object", required: ["ok"], properties: { ok: { type: "boolean" } } },
	label: "rater",
});
return verdict;
`;
		const { session, faux, cleanup } = await openSession("workflow-schema");
		try {
			let retryPrompt = "";
			faux.setResponses([
				(context) => {
					expect(getCurrentTools(context.messages).map((tool) => tool.name)).toContain(DURABLE_WORKFLOW_TOOL);
					return fauxAssistantMessage([fauxToolCall(DURABLE_WORKFLOW_TOOL, { script }, { id: "call-1" })], {
						stopReason: "toolUse",
					});
				},
				() => fauxAssistantMessage("looks fine to me"),
				(context) => {
					retryPrompt = JSON.stringify(context.messages);
					return fauxAssistantMessage('{"ok": true}');
				},
				() => fauxAssistantMessage("the verdict is ok"),
			]);
			const submission = await session.submit("rate the change");
			expect((await submission.wait()).text).toBe("the verdict is ok");
			expect(retryPrompt).toContain("could not be parsed as JSON");
			expect(retryPrompt).toContain("Rate the change");
		} finally {
			await cleanup();
		}
	});

	it("reports a missing saved workflow without failing the turn", async () => {
		const { session, faux, cleanup } = await openSession("workflow-missing");
		try {
			let toolResult = "";
			faux.setResponses([
				() =>
					fauxAssistantMessage(
						[fauxToolCall(DURABLE_WORKFLOW_TOOL, { name: "does-not-exist" }, { id: "call-1" })],
						{ stopReason: "toolUse" },
					),
				(context) => {
					toolResult = JSON.stringify(context.messages);
					return fauxAssistantMessage("no such workflow");
				},
			]);
			const submission = await session.submit("run a missing workflow");
			expect((await submission.wait()).text).toBe("no such workflow");
			expect(toolResult).toContain("does-not-exist");
			expect(toolResult).toContain("not found");
		} finally {
			await cleanup();
		}
	});

	it("leaves the tool out of the model's tools when workflows is false", async () => {
		const { session, faux, cleanup } = await openSession("workflow-off", { workflows: false });
		try {
			let offered: string[] = [];
			faux.setResponses([
				(context) => {
					offered = getCurrentTools(context.messages).map((tool) => tool.name);
					return fauxAssistantMessage("no workflows");
				},
			]);
			const submission = await session.submit("hello");
			expect((await submission.wait()).text).toBe("no workflows");
			expect(offered).toContain("read");
			expect(offered).not.toContain(DURABLE_WORKFLOW_TOOL);
		} finally {
			await cleanup();
		}
	});
});
