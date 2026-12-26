import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { openNodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { openStore, sqliteBackend } from "@earendil-works/chord/store";
import {
	type AssistantMessage,
	createModels,
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
	getCurrentTools,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { createRegistry } from "@earendil-works/pi-durable";
import { StoreStorage } from "@earendil-works/pi-durable/storage/store";
import { afterAll, describe, expect, it } from "vitest";
import { openDurableSession } from "../../src/core/durable/session.ts";
import { DURABLE_TEAM_TOOLS, DURABLE_TEAMS_EXTENSION, installDurableTeams } from "../../src/core/durable/teams.ts";

const directories = new Set<string>();

async function tempDir(): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), "durable-teams-"));
	directories.add(directory);
	return directory;
}

afterAll(async () => {
	for (const directory of directories) await rm(directory, { recursive: true, force: true });
});

async function openSession(runId: string, options: { teams?: boolean } = {}) {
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
		...(options.teams === undefined ? {} : { teams: options.teams }),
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

/** A scripted model step: a function that answers each request by its last non-system message. */
type Step = (context: TranscriptContext) => AssistantMessage;

function contentText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.flatMap((part: { type?: string; text?: string }) => (part.text === undefined ? [] : [part.text]))
		.join("");
}

function lastMessage(context: TranscriptContext) {
	return context.messages.findLast((message) => message.role !== "system");
}

function toolCall(name: string, args: Record<string, unknown>, id: string): AssistantMessage {
	return fauxAssistantMessage([fauxToolCall(name, args, { id })], { stopReason: "toolUse" });
}

/** Wait until the lead's transcript contains an assistant message with `text`, up to ten seconds. */
async function waitForAnswer(session: Awaited<ReturnType<typeof openSession>>["session"], text: string): Promise<void> {
	const deadline = Date.now() + 10_000;
	while (Date.now() < deadline) {
		const entries = await session.entries(200);
		if (entries.some((entry) => entry.kind === "pi.assistant" && entry.text.includes(text))) return;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	throw new Error(`Timed out waiting for the lead to answer "${text}"`);
}

function useRouter(faux: ReturnType<typeof fauxProvider>, route: Step, count = 30): void {
	faux.setResponses(Array.from({ length: count }, () => route));
}

describe("durable team tools", () => {
	it("installs the teams extension and tools unless turned off", () => {
		const registry = createRegistry();
		const installed = installDurableTeams(registry);
		expect(installed).toEqual({ installed: true, toolNames: [...DURABLE_TEAM_TOOLS] });
		expect(registry.snapshot().extension(DURABLE_TEAMS_EXTENSION)).toBeDefined();
		expect(
			registry
				.snapshot()
				.tools()
				.map((entry) => entry.tool.name),
		).toEqual([...DURABLE_TEAM_TOOLS]);

		const off = createRegistry();
		expect(installDurableTeams(off, false)).toEqual({ installed: false, toolNames: [] });
		expect(off.snapshot().extension(DURABLE_TEAMS_EXTENSION)).toBeUndefined();
		expect(off.snapshot().tools()).toEqual([]);
	});

	it("starts named teammates, reports their answers back, and routes later messages to them", async () => {
		const { session, faux, cleanup } = await openSession("teams-flow");
		try {
			let teammateTools: string[] = [];
			let teammateContext = "";
			let teammateRequests = 0;
			let leadTeamSection = "";
			let reportRequests = 0;

			const route: Step = (context) => {
				const system = JSON.stringify(context.messages.filter((message) => message.role === "system"))
					.replace(/\\n/g, "\n")
					.replace(/\\"/g, '"');
				if (system.includes('Team "alpha"')) leadTeamSection = system;
				const last = lastMessage(context);
				const role = last?.role;
				const text = contentText(last?.content);
				if (role === "toolResult") {
					if (text.includes('Team "alpha" created')) return fauxAssistantMessage("Team alpha is on it.");
					if (text.includes("Message sent to reader")) return fauxAssistantMessage("Asked.");
					if (text.includes('Team "alpha" disbanded')) return fauxAssistantMessage("Done.");
					return fauxAssistantMessage(`Unhandled tool result: ${text}`);
				}
				if (role === "user") {
					if (text.includes("Start the team")) {
						return toolCall(
							"team_create",
							{
								team_name: "alpha",
								description: "ship it",
								teammates: [{ name: "reader", task: "Read the note" }],
							},
							"call-1",
						);
					}
					if (text.includes("Ask reader to check page two")) {
						return toolCall("send_message", { to: "reader", message: "Check page two" }, "call-2");
					}
					if (text.includes("Disband the team")) {
						return toolCall("team_delete", {}, "call-3");
					}
					if (text.includes("[teammate reader]")) {
						reportRequests++;
						return fauxAssistantMessage(text.includes("The note says hello.") ? "Thanks reader." : "Noted.");
					}
					if (text === "Read the note" || text === "Check page two") {
						teammateRequests++;
						teammateTools = getCurrentTools(context.messages).map((tool) => tool.name);
						teammateContext = JSON.stringify(context.messages);
						return fauxAssistantMessage(text === "Read the note" ? "The note says hello." : "Page two is fine.");
					}
				}
				return fauxAssistantMessage(`Unexpected request: ${String(role)} ${text.slice(0, 80)}`);
			};
			useRouter(faux, route);

			const first = await session.submit("Start the team and have reader read the note.");
			expect((await first.wait()).text).toBe("Team alpha is on it.");
			await waitForAnswer(session, "Thanks reader.");
			expect(teammateRequests).toBe(1);
			// The teammate keeps the coding tools but is not offered the team tools, so it reports back instead of
			// messaging the roster.
			expect(teammateTools).toContain("read");
			for (const tool of DURABLE_TEAM_TOOLS) expect(teammateTools).not.toContain(tool);
			expect(teammateContext).toContain('You are the teammate \\"reader\\" on the team \\"alpha\\"');

			// A later message goes to the same teammate conversation and its answer is reported back again.
			const second = await session.submit("Ask reader to check page two.");
			expect((await second.wait()).text).toBe("Asked.");
			await waitForAnswer(session, "Noted.");
			expect(teammateRequests).toBe(2);
			expect(reportRequests).toBe(2);

			// The lead's prompt carries the team roster section while the team is active.
			const third = await session.submit("Disband the team.");
			expect((await third.wait()).text).toBe("Done.");
			expect(leadTeamSection).toContain('Team "alpha" — ship it');
			expect(leadTeamSection).toContain("- reader: Read the note");

			const entries = await session.entries(200);
			const assistantTexts = entries.filter((entry) => entry.kind === "pi.assistant").map((entry) => entry.text);
			expect(assistantTexts).toContain("Thanks reader.");
			expect(assistantTexts).toContain("Noted.");
		} finally {
			await cleanup();
		}
	});

	it("rejects bad team calls and leaves the tools out when teams is false", async () => {
		const { session, faux, cleanup } = await openSession("teams-guards");
		try {
			const results: string[] = [];
			const route: Step = (context) => {
				const last = lastMessage(context);
				const text = contentText(last?.content);
				if (last?.role === "toolResult") {
					results.push(text);
					const step = results.length;
					if (step === 1)
						return toolCall(
							"team_create",
							{
								team_name: "alpha",
								teammates: [
									{ name: "reader", task: "a" },
									{ name: "reader", task: "b" },
								],
							},
							"call-2",
						);
					if (step === 2) return toolCall("team_create", { team_name: "alpha" }, "call-3");
					if (step === 3) return toolCall("team_create", { team_name: "beta" }, "call-4");
					if (step === 4) return toolCall("team_delete", {}, "call-5");
					return fauxAssistantMessage("all checked");
				}
				// First request: no team exists yet.
				return toolCall("send_message", { to: "reader", message: "hi" }, "call-1");
			};
			useRouter(faux, route);
			expect((await (await session.submit("probe the team tools")).wait()).text).toBe("all checked");
			expect(results[0]).toContain("No team is active. Call team_create first.");
			expect(results[1]).toContain('Duplicate teammate name "reader".');
			expect(results[2]).toContain('Team "alpha" created');
			expect(results[3]).toContain('already leading team "alpha"');
			expect(results[4]).toContain('Team "alpha" disbanded');
		} finally {
			await cleanup();
		}

		const off = await openSession("teams-off", { teams: false });
		try {
			let offered: string[] = [];
			off.faux.setResponses([
				(context) => {
					offered = getCurrentTools(context.messages).map((tool) => tool.name);
					return fauxAssistantMessage("no teams");
				},
			]);
			expect((await (await off.session.submit("hello")).wait()).text).toBe("no teams");
			expect(offered).toContain("read");
			for (const tool of DURABLE_TEAM_TOOLS) expect(offered).not.toContain(tool);
		} finally {
			await off.cleanup();
		}
	});
});
