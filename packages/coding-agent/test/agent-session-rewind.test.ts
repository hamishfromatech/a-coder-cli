import { existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, registerFauxProvider } from "@earendil-works/pi-ai/compat";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type CreateAgentSessionRuntimeFactory,
	clearAgentSessionServicesCache,
	createAgentSessionFromServices,
	createAgentSessionRuntime,
	createAgentSessionServices,
} from "../src/core/agent-session-runtime.ts";
import { AuthStorage } from "../src/core/auth-storage.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import type { ExtensionAPI } from "../src/index.ts";

/**
 * `rewindToEntry` is retry/edit-from-here: it moves the leaf inside the current
 * session file. `fork` keeps minting a new file for an explicit branch, but a
 * retry must not create a session.
 */
describe("rewindToEntry", () => {
	const cleanups: Array<() => Promise<void> | void> = [];

	beforeEach(() => {
		clearAgentSessionServicesCache();
	});

	afterEach(async () => {
		while (cleanups.length > 0) {
			await cleanups.pop()?.();
		}
	});

	async function createRuntimeForTest() {
		const tempDir = join(tmpdir(), `pi-rewind-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		mkdirSync(tempDir, { recursive: true });

		const faux = registerFauxProvider({ models: [{ id: "faux-1", reasoning: false }] });
		faux.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two"), fauxAssistantMessage("three")]);

		const authStorage = AuthStorage.inMemory();
		authStorage.setRuntimeApiKey(faux.getModel().provider, "faux-key");

		const runtimeOptions = {
			agentDir: tempDir,
			authStorage,
			model: faux.getModel(),
			resourceLoaderOptions: {
				extensionFactories: [
					(pi: ExtensionAPI) => {
						pi.registerProvider(faux.getModel().provider, {
							baseUrl: faux.getModel().baseUrl,
							apiKey: "faux-key",
							api: faux.api,
							models: faux.models.map((registeredModel) => ({
								id: registeredModel.id,
								name: registeredModel.name,
								api: registeredModel.api,
								reasoning: registeredModel.reasoning,
								input: registeredModel.input,
								cost: registeredModel.cost,
								contextWindow: registeredModel.contextWindow,
								maxTokens: registeredModel.maxTokens,
							})),
						});
					},
				],
				noSkills: true,
				noPromptTemplates: true,
				noThemes: true,
			},
		};
		const createRuntime: CreateAgentSessionRuntimeFactory = async ({ cwd, sessionManager, sessionStartEvent }) => {
			const services = await createAgentSessionServices({ ...runtimeOptions, cwd });
			return {
				...(await createAgentSessionFromServices({
					services,
					sessionManager,
					sessionStartEvent,
					model: runtimeOptions.model,
				})),
				services,
				diagnostics: services.diagnostics,
			};
		};
		const runtime = await createAgentSessionRuntime(createRuntime, {
			cwd: tempDir,
			agentDir: tempDir,
			sessionManager: SessionManager.create(tempDir),
		});
		await runtime.session.bindExtensions({});

		cleanups.push(async () => {
			await runtime.dispose();
			faux.unregister();
			if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true });
		});

		return { runtime, faux };
	}

	function branchIds(manager: SessionManager, fromId: string): Array<string | null> {
		const ids: Array<string | null> = [];
		let entry = manager.getEntry(fromId);
		while (entry) {
			ids.push(entry.id);
			entry = entry.parentId ? manager.getEntry(entry.parentId) : undefined;
		}
		return ids;
	}

	async function buildTwoTurns(runtime: Awaited<ReturnType<typeof createRuntimeForTest>>["runtime"]) {
		await runtime.session.prompt("first turn");
		await runtime.session.agent.waitForIdle();
		await runtime.session.prompt("second turn");
		await runtime.session.agent.waitForIdle();
		const userEntries = runtime.session.sessionManager
			.getEntries()
			.filter((entry) => entry.type === "message" && entry.message.role === "user");
		return { userEntries };
	}

	it("moves the leaf inside the same file and appends a sibling", async () => {
		const { runtime } = await createRuntimeForTest();
		const { userEntries } = await buildTwoTurns(runtime);
		const first = userEntries[0];
		const second = userEntries[1];
		expect(second).toBeDefined();

		const sessionFile = runtime.session.sessionFile;
		expect(sessionFile).toBeTruthy();

		const result = await runtime.rewindToEntry(second.id);
		expect(result.text).toBe("second turn");

		// Same session file, same id: nothing was branched off.
		expect(runtime.session.sessionFile).toBe(sessionFile);
		expect(runtime.session.sessionManager.getEntryCount()).toBeGreaterThan(0);
		// Leaf sits at the rewound message's parent, not at the message.
		expect(runtime.session.sessionManager.getLeafId()).toBe(second.parentId);
		expect(second.parentId).toBeTruthy();
		expect(first.id).toBeTruthy();

		// The next turn appends on the rewound branch: it descends from the same
		// parent as the rewound message and never passes through it. (A pre-turn
		// file-history snapshot may sit between the leaf and the new user entry.)
		await runtime.session.prompt("second turn, retried");
		await runtime.session.agent.waitForIdle();
		const retried = runtime.session.sessionManager
			.getEntries()
			.filter((entry) => entry.type === "message" && entry.message.role === "user")
			.find((entry) => entry.id !== first.id && entry.id !== second.id);
		expect(retried).toBeDefined();
		const ancestors = branchIds(runtime.session.sessionManager, retried!.id);
		expect(ancestors).toContain(second.parentId);
		expect(ancestors).not.toContain(second.id);
		expect(runtime.session.sessionFile).toBe(sessionFile);
	});

	it("rejects anything that is not a user message", async () => {
		const { runtime } = await createRuntimeForTest();
		await buildTwoTurns(runtime);
		const assistantEntry = runtime.session.sessionManager
			.getEntries()
			.find((entry) => entry.type === "message" && entry.message.role === "assistant");
		expect(assistantEntry).toBeDefined();

		await expect(runtime.rewindToEntry(assistantEntry!.id)).rejects.toThrow(/Only a user message can be rewound to/);
		await expect(runtime.rewindToEntry("missing-entry")).rejects.toThrow(/Only a user message can be rewound to/);
	});

	it("refuses while a turn is streaming", async () => {
		const { runtime } = await createRuntimeForTest();
		const { userEntries } = await buildTwoTurns(runtime);
		const spy = vi.spyOn(runtime.session, "isStreaming", "get").mockReturnValue(true);
		try {
			await expect(runtime.rewindToEntry(userEntries[1].id)).rejects.toThrow(
				/Wait for the current turn to finish before rewinding/,
			);
		} finally {
			spy.mockRestore();
		}
	});
});
