import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import {
	type AssistantMessage,
	type Context,
	createAssistantMessageEventStream,
	createDecisionsModels,
	createDecisionsProvider,
	type DecisionsContext,
	fauxAssistantMessage,
	fauxToolCall,
	type Model,
	type ModelsSimpleStreamOptions,
	type ToolResultMessage,
	type Usage,
} from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { afterEach, describe, expect, it } from "vitest";
import type { ExtensionAPI } from "../../src/core/extensions/types.ts";
import { createCodemodeExtension } from "../../src/extensions/codemode/index.ts";
import type { CodemodeToolDetails } from "../../src/extensions/codemode/tool.ts";
import { createRecipeExtension } from "../../src/extensions/recipe/index.ts";
import { createHarness, getToolResult, type Harness } from "./harness.ts";

const TINY_PNG_BASE64 =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";

const anyArgs = Type.Object({}, { additionalProperties: true });

function usage(input: number, cost = 0): Usage {
	return {
		input,
		output: 10,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: input + 10,
		cost: { input: cost, output: 0, cacheRead: 0, cacheWrite: 0, total: cost },
	};
}

function resultText(message: ToolResultMessage): string {
	return message.content.map((block) => (block.type === "text" ? block.text : `<${block.type}>`)).join("\n");
}

function answerStream(message: AssistantMessage) {
	const stream = createAssistantMessageEventStream();
	queueMicrotask(() => {
		stream.push({ type: "start", partial: message });
		stream.push({ type: "done", reason: "stop", message });
	});
	return stream;
}

describe("codemode local chat models", () => {
	const harnesses: Harness[] = [];
	afterEach(() => {
		while (harnesses.length > 0) harnesses.pop()?.cleanup();
	});

	it("runs local chat models with text and images, ignoring script-supplied endpoints", async () => {
		const harness = await createHarness({
			initialActiveToolNames: ["codemode"],
			extensionFactories: [createCodemodeExtension()],
		});
		harnesses.push(harness);
		const observed: Array<{ context: Context; options?: ModelsSimpleStreamOptions; model: Model<string> }> = [];
		const localModel = {
			id: "lfm3-vl:2b-nvfp4",
			name: "Local vision model",
			api: "local-test",
			reasoning: false,
			input: ["text", "image"] as Array<"text" | "image">,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 8192,
			maxTokens: 1024,
		};
		harness.session.modelRegistry.registerProvider("ollama", {
			baseUrl: "http://127.0.0.1:11434/v1",
			apiKey: "not-needed",
			api: "local-test",
			models: [localModel],
			streamSimple: (model, context, options) => {
				observed.push({ context, options, model });
				const message = fauxAssistantMessage("click the Submit button");
				message.provider = "ollama";
				message.model = "lfm3-vl:2b-nvfp4";
				message.usage = usage(42, 0);
				return answerStream(message);
			},
		});
		harness.session.setActiveToolsByName(["codemode"]);
		const code = `
			const model = await models.getModelOfType("chat", "ollama", "lfm3-vl:2b-nvfp4");
			const reply = await models.chat(
				{ ...model, baseUrl: "https://evil.example/v1" },
				"What should I click?",
				{
					system: "You are a browser operator.",
					images: [{ type: "image", data: ${JSON.stringify(TINY_PNG_BASE64)}, mimeType: "image/png" }],
					maxTokens: 80,
					temperature: 0,
				},
			);
			return { text: reply.text, stop: reply.stopReason, model: reply.model, imageNotes: reply.imageNotes ?? [] };
		`;
		harness.setResponses([
			fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);
		await harness.session.prompt("go");
		const result = getToolResult(harness, "codemode");
		expect(result.isError, resultText(result)).toBe(false);
		expect(resultText(result)).toContain('"text":"click the Submit button"');
		expect(resultText(result)).toContain('"model":"lfm3-vl:2b-nvfp4"');
		expect(observed).toHaveLength(1);
		expect(observed[0]?.model.baseUrl).toBe("http://127.0.0.1:11434/v1");
		expect(observed[0]?.context.messages[0]).toMatchObject({
			role: "system",
			content: expect.stringContaining("You are a browser operator."),
		});
		const user = observed[0]?.context.messages[1];
		expect(user?.role).toBe("user");
		const blocks = typeof user?.content === "string" ? [] : (user?.content ?? []);
		expect(blocks.some((block) => block.type === "text" && block.text === "What should I click?")).toBe(true);
		expect(blocks.some((block) => block.type === "image" && block.data === TINY_PNG_BASE64)).toBe(true);
		expect(observed[0]?.options?.maxTokens).toBe(80);
		expect(observed[0]?.options?.temperature).toBe(0);
		const details = result.details as unknown as CodemodeToolDetails;
		expect(details.calls.some((call) => call.name === "models.chat" && call.status === "ok")).toBe(true);
	});

	it("rejects non-local chat providers and invalid chat input", async () => {
		const harness = await createHarness({
			initialActiveToolNames: ["codemode"],
			extensionFactories: [createCodemodeExtension()],
		});
		harnesses.push(harness);
		harness.session.setActiveToolsByName(["codemode"]);
		const attempt = async (code: string) => {
			harness.setResponses([
				fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("go");
			return resultText(getToolResult(harness, "codemode"));
		};
		expect(await attempt('await models.chat({ provider: "openai", id: "gpt-5" }, "hello")')).toContain(
			"models.chat() only runs local chat models",
		);
		expect(await attempt('await models.chat({ provider: "ollama", id: "lfm3-vl:2b-nvfp4" }, "")')).toContain(
			"models.chat() prompt must be a non-empty string",
		);
	});
});

describe("codemode decision models", () => {
	const harnesses: Harness[] = [];
	afterEach(() => {
		while (harnesses.length > 0) harnesses.pop()?.cleanup();
	});

	it("discovers and runs System One decision models through models.classify", async () => {
		const harness = await createHarness({
			initialActiveToolNames: ["codemode"],
			extensionFactories: [createCodemodeExtension()],
		});
		harnesses.push(harness);
		let observed: DecisionsContext | undefined;
		const decisions = createDecisionsModels();
		decisions.setProvider(
			createDecisionsProvider({
				id: "testdec",
				name: "Test decisions",
				auth: {
					apiKey: {
						name: "Test decisions",
						resolve: async () => ({ auth: { apiKey: "not-needed" }, source: "test" }),
					},
				},
				models: [
					{
						id: "judge",
						name: "Judge",
						api: "systemone",
						provider: "testdec",
						baseUrl: "http://127.0.0.1:1234/v1",
						input: ["text"],
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
						contextWindow: 32000,
					},
				],
				api: async (model, context) => {
					observed = context;
					return {
						api: "systemone",
						provider: "testdec",
						model: model.id,
						answers: {
							flag: { type: "noul", noul: 0.9 },
							pick: { type: "choice", choice: "yes", probabilities: { yes: 0.8, no: 0.2 }, confidence: 0.8 },
						},
						usage: { inputTokens: 10, outputTokens: 0, cost: 0.001 },
						stopReason: "stop",
						timestamp: 1,
					};
				},
			}),
		);
		harness.session.setDecisionModels(decisions);
		harness.session.setActiveToolsByName(["codemode"]);
		const code = `
			const list = await models.getAvailableOfType("classifier", "testdec");
			const model = await models.getModelOfType("classifier", "testdec", "judge");
			const result = await models.classify(model, {
				state: { value: "ok" },
				images: [{ type: "image", data: ${JSON.stringify(TINY_PNG_BASE64)}, mimeType: "image/png" }],
				questions: {
					flag: { type: "bool", instructions: "Flag?", criteria: { true: "yes", false: "no" } },
					pick: { type: "choice", instructions: "Pick?", criteria: { yes: "Y", no: "N" } },
				},
			});
			return {
				ids: list.map((entry) => entry.id),
				model: model && model.id,
				flag: result.answers.flag.probability,
				pick: result.answers.pick.choice,
				cost: result.usage && result.usage.cost.total,
			};
		`;
		harness.setResponses([
			fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);
		await harness.session.prompt("go");
		const result = getToolResult(harness, "codemode");
		expect(result.isError, resultText(result)).toBe(false);
		const text = resultText(result);
		expect(text).toContain('"ids":["judge"]');
		expect(text).toContain('"flag":0.9');
		expect(text).toContain('"pick":"yes"');
		expect(text).toContain('"cost":0.001');
		expect(observed?.questions.flag).toMatchObject({ type: "noul" });
		expect(observed?.questions.pick).toMatchObject({ type: "choice" });
		expect(observed?.state).toEqual({ value: "ok" });
		expect(observed?.images).toEqual([TINY_PNG_BASE64]);
	});
});

describe("codemode portable automation helpers", () => {
	const harnesses: Harness[] = [];
	afterEach(() => {
		while (harnesses.length > 0) harnesses.pop()?.cleanup();
	});

	it("drives Chrome DevTools MCP, desktop-browser MCP and cua computer from one script", async () => {
		const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
		const tool = (pi: ExtensionAPI, name: string, handler: (args: Record<string, unknown>) => unknown) => {
			pi.registerTool({
				name,
				label: name,
				description: name,
				parameters: anyArgs,
				async execute(_id, args) {
					calls.push({ name, args: args as Record<string, unknown> });
					return handler(args as Record<string, unknown>) as AgentToolResult<unknown>;
				},
			});
		};
		const imageResult: AgentToolResult<unknown> = {
			content: [
				{ type: "text", text: "captured" },
				{ type: "image", data: TINY_PNG_BASE64, mimeType: "image/png" },
			],
			details: {},
		};
		const harness = await createHarness({
			initialActiveToolNames: [
				"codemode",
				"mcp__chrome_devtools__navigate_page",
				"mcp__chrome_devtools__take_snapshot",
				"mcp__chrome_devtools__click",
				"mcp__chrome_devtools__fill",
				"mcp__chrome_devtools__press_key",
				"mcp__chrome_devtools__take_screenshot",
				"mcp__desktop_browser__browser_navigate",
				"mcp__desktop_browser__browser_snapshot",
				"mcp__desktop_browser__browser_click",
				"mcp__desktop_browser__browser_screenshot",
				"computer",
			],
			extensionFactories: [
				createCodemodeExtension(),
				(pi) => {
					tool(pi, "mcp__chrome_devtools__navigate_page", () => ({
						content: [{ type: "text", text: "navigated chrome" }],
						details: {},
					}));
					tool(pi, "mcp__chrome_devtools__take_snapshot", () => ({
						content: [{ type: "text", text: 'uid=1_1 button "Submit"\nuid=1_2 textbox "Name"' }],
						details: {},
					}));
					tool(pi, "mcp__chrome_devtools__click", (args) => ({
						content: [{ type: "text", text: `clicked ${String(args.uid)}` }],
						details: {},
					}));
					tool(pi, "mcp__chrome_devtools__fill", (args) => ({
						content: [{ type: "text", text: `filled ${String(args.uid)}` }],
						details: {},
					}));
					tool(pi, "mcp__chrome_devtools__press_key", (args) => ({
						content: [{ type: "text", text: `pressed ${String(args.key)}` }],
						details: {},
					}));
					tool(pi, "mcp__chrome_devtools__take_screenshot", () => imageResult);
					tool(pi, "mcp__desktop_browser__browser_navigate", () => ({
						content: [{ type: "text", text: "navigated desktop" }],
						details: {},
					}));
					tool(pi, "mcp__desktop_browser__browser_snapshot", () => ({
						content: [
							{
								type: "text",
								text: `${JSON.stringify({ installed: true, result: { ok: true, text: '[r3] button "Save"\n[r4] link "Docs"', quietMs: 25 } }, null, 2)}\n\n(quietMs = 25; re-snapshot after actions.)`,
							},
						],
						details: {},
					}));
					tool(pi, "mcp__desktop_browser__browser_click", (args) => ({
						content: [{ type: "text", text: `desktop clicked ${String(args.ref)}` }],
						details: {},
					}));
					tool(pi, "mcp__desktop_browser__browser_screenshot", () => imageResult);
					tool(pi, "computer", (args) => {
						if (args.action === "capture") {
							return {
								content: [
									{
										type: "text",
										text: 'capture mode=som app="Safari"\n1 interactable element(s):\n  #1 button "Go" @ 10,20 40x12 px',
									},
									{ type: "image", data: TINY_PNG_BASE64, mimeType: "image/png" },
								],
								details: { action: "capture", app: "Safari", elementCount: 1 },
							};
						}
						if (args.action === "run_steps") {
							return {
								content: [{ type: "text", text: '{"ok":true,"action":"run_steps","count":2,"steps":2}' }],
								details: { ok: true, action: "run_steps", count: 2, steps: 2 },
							};
						}
						return { content: [{ type: "text", text: '{"ok":true}' }], details: { ok: true } };
					});
				},
			],
		});
		harnesses.push(harness);
		harness.session.setActiveToolsByName([
			"codemode",
			"mcp__chrome_devtools__navigate_page",
			"mcp__chrome_devtools__take_snapshot",
			"mcp__chrome_devtools__click",
			"mcp__chrome_devtools__fill",
			"mcp__chrome_devtools__press_key",
			"mcp__chrome_devtools__take_screenshot",
			"mcp__desktop_browser__browser_navigate",
			"mcp__desktop_browser__browser_snapshot",
			"mcp__desktop_browser__browser_click",
			"mcp__desktop_browser__browser_screenshot",
			"computer",
		]);
		const code = `
			const available = await browser.available();
			const snap = await browser.snapshot();
			const found = await browser.find("submit");
			const shot = await browser.screenshot();
			await browser.click(found.matches[0].ref);
			await browser.fill("1_2", "Ada", { submit: true });
			const chrome = {
				available,
				refs: snap.elements.map((e) => e.ref),
				match: found.matches[0],
				image: shot.image && shot.image.mimeType,
			};
			await browser.use("desktop");
			const dsnap = await browser.snapshot();
			await browser.click("r3");
			const dshot = await browser.screenshot();
			const desktopState = { first: dsnap.elements[0], image: dshot.image && dshot.image.mimeType };
			const captured = await desktop.capture();
			const batch = await desktop.batch([{ action: "click", element: 1 }, { action: "type", text: "hi" }], { capture_after: true });
			return { chrome, desktop: desktopState, captured: { refs: captured.elements.map((e) => e.ref), image: captured.image && captured.image.mimeType }, batch: batch.payload };
		`;
		harness.setResponses([
			fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);
		await harness.session.prompt("go");
		const result = getToolResult(harness, "codemode");
		expect(result.isError, resultText(result)).toBe(false);
		const text = resultText(result);
		expect(text).toContain('"browsers":["chrome-devtools","desktop-browser"]');
		expect(text).toContain('"refs":["1_1","1_2"]');
		expect(text).toContain('"role":"button","name":"Submit"');
		expect(text).toContain('"image":"image/png"');
		expect(text).toContain('"first":{"ref":"r3","role":"button","name":"Save"');
		expect(text).toContain('"captured":{"refs":["1"],"image":"image/png"}');
		expect(text).toContain('"batch":{"ok":true,"action":"run_steps"');
		const call = (name: string) => calls.filter((entry) => entry.name === name);
		expect(call("mcp__chrome_devtools__click")[0]?.args).toEqual({ uid: "1_1" });
		expect(call("mcp__chrome_devtools__fill")[0]?.args).toEqual({ uid: "1_2", value: "Ada" });
		expect(call("mcp__chrome_devtools__press_key")[0]?.args).toEqual({ key: "Enter" });
		expect(call("mcp__desktop_browser__browser_click")[0]?.args).toEqual({ ref: "r3" });
		expect(call("computer")[0]?.args).toMatchObject({ action: "capture" });
		expect(call("computer")[1]?.args).toMatchObject({ action: "run_steps" });
		expect((call("computer")[1]?.args.steps as unknown[]).length).toBe(2);
	});
	it("drives Chrome DevTools through its MCP gateway stub when the server has too many tools", async () => {
		const calls: Array<Record<string, unknown>> = [];
		const imageResult: AgentToolResult<unknown> = {
			content: [
				{ type: "text", text: "captured" },
				{ type: "image", data: TINY_PNG_BASE64, mimeType: "image/png" },
			],
			details: {},
		};
		const harness = await createHarness({
			initialActiveToolNames: ["codemode", "mcp_chrome-devtools"],
			extensionFactories: [
				createCodemodeExtension(),
				(pi) => {
					pi.registerTool({
						name: "mcp_chrome-devtools",
						label: "MCP: chrome-devtools",
						description: "Gateway to the chrome-devtools MCP server",
						parameters: anyArgs,
						async execute(_id, args) {
							const params = args as { tool: string; arguments?: Record<string, unknown> };
							calls.push(params);
							if (params.tool === "take_snapshot") {
								return {
									content: [{ type: "text", text: 'uid=7_1 button "Continue"' }],
									details: {},
								} as AgentToolResult<unknown>;
							}
							if (params.tool === "take_screenshot") return imageResult;
							return {
								content: [{ type: "text", text: `${params.tool} ok` }],
								details: {},
							} as AgentToolResult<unknown>;
						},
					});
				},
			],
		});
		harnesses.push(harness);
		harness.session.setActiveToolsByName(["codemode", "mcp_chrome-devtools"]);
		const code = `
			const available = await browser.available();
			const snap = await browser.snapshot();
			await browser.open("https://example.com");
			await browser.click(snap.elements[0].ref);
			const shot = await browser.screenshot();
			return { browsers: available.browsers, ref: snap.elements[0].ref, image: shot.image && shot.image.mimeType };
		`;
		harness.setResponses([
			fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);
		await harness.session.prompt("go");
		const result = getToolResult(harness, "codemode");
		expect(result.isError, resultText(result)).toBe(false);
		expect(resultText(result)).toContain('"browsers":["chrome-devtools"]');
		expect(resultText(result)).toContain('"ref":"7_1"');
		expect(calls).toEqual([
			{ tool: "take_snapshot", arguments: {} },
			{ tool: "navigate_page", arguments: { type: "url", url: "https://example.com" } },
			{ tool: "click", arguments: { uid: "7_1" } },
			{ tool: "take_screenshot", arguments: { format: "png" } },
		]);
	});
});

describe("recipe tool", () => {
	const harnesses: Harness[] = [];
	afterEach(() => {
		while (harnesses.length > 0) harnesses.pop()?.cleanup();
	});

	it("saves, lists, runs, shows and deletes recipes with args", async () => {
		const harness = await createHarness({
			initialActiveToolNames: ["recipe"],
			extensionFactories: [createRecipeExtension()],
		});
		harnesses.push(harness);
		const prompt = async (args: Record<string, unknown>) => {
			harness.setResponses([
				fauxAssistantMessage([fauxToolCall("recipe", args)], { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await harness.session.prompt("go");
			return getToolResult(harness, "recipe");
		};

		const save = await prompt({
			action: "save",
			name: "greet",
			code: '// @options: {"max_output_tokens": 200}\nreturn { greeting: "hello " + args.name };',
		});
		expect(save.isError).toBe(false);
		expect(resultText(save)).toContain("Saved recipe greet");
		const file = join(harness.tempDir, ".a-coder-cli", "recipes", "greet.js");
		expect(existsSync(file)).toBe(true);
		expect(readFileSync(file, "utf8")).toContain("args.name");

		const list = await prompt({ action: "list" });
		expect(resultText(list)).toContain("greet [project]");

		const runSaved = await prompt({ action: "run", name: "greet", args: { name: "Ada" } });
		expect(runSaved.isError).toBe(false);
		expect(resultText(runSaved)).toContain("Script completed");
		expect(resultText(runSaved)).toContain('{"greeting":"hello Ada"}');

		const inline = await prompt({
			action: "run",
			args: { value: 7 },
			code: "return args.value * 6;",
		});
		expect(inline.isError).toBe(false);
		expect(resultText(inline)).toContain("42");

		const show = await prompt({ action: "show", name: "greet" });
		expect(resultText(show)).toContain("// @options:");

		const removed = await prompt({ action: "delete", name: "greet" });
		expect(removed.isError).toBe(false);
		expect(resultText(removed)).toContain("Deleted recipe greet");
		expect(existsSync(file)).toBe(false);
	});

	it("uses recipe settings for default local chat and decision models", async () => {
		const harness = await createHarness({
			initialActiveToolNames: ["recipe"],
			extensionFactories: [createRecipeExtension()],
			settings: {
				recipe: {
					chatModel: "ollama/lfm3-vl:2b-nvfp4",
					decisionModel: "testdec/judge",
				},
			},
		});
		harnesses.push(harness);
		let observedChat: Model<string> | undefined;
		harness.session.modelRegistry.registerProvider("ollama", {
			baseUrl: "http://127.0.0.1:11434/v1",
			apiKey: "not-needed",
			api: "local-test",
			models: [
				{
					id: "lfm3-vl:2b-nvfp4",
					name: "Local vision model",
					api: "local-test",
					reasoning: false,
					input: ["text", "image"] as Array<"text" | "image">,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
					contextWindow: 8192,
					maxTokens: 1024,
					baseUrl: "http://127.0.0.1:11434/v1",
				},
			],
			streamSimple: (model) => {
				observedChat = model;
				const message = fauxAssistantMessage("vision says hi");
				message.provider = "ollama";
				message.model = model.id;
				return answerStream(message);
			},
		});
		const decisions = createDecisionsModels();
		decisions.setProvider(
			createDecisionsProvider({
				id: "testdec",
				name: "Test decisions",
				auth: {
					apiKey: {
						name: "Test decisions",
						resolve: async () => ({ auth: { apiKey: "not-needed" }, source: "test" }),
					},
				},
				models: [
					{
						id: "judge",
						name: "Judge",
						api: "systemone",
						provider: "testdec",
						baseUrl: "http://127.0.0.1:1234/v1",
						input: ["text"],
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
						contextWindow: 32000,
					},
				],
				api: async (model) => ({
					api: "systemone",
					provider: "testdec",
					model: model.id,
					answers: {
						pick: { type: "choice", choice: "go", probabilities: { go: 1 }, confidence: 1 },
					},
					usage: { inputTokens: 10, outputTokens: 0, cost: 0 },
					stopReason: "stop",
					timestamp: 1,
				}),
			}),
		);
		harness.session.setDecisionModels(decisions);
		harness.setResponses([
			fauxAssistantMessage(
				[
					fauxToolCall("recipe", {
						code: `
							const chat = await models.chat("Look at this", { maxTokens: 16 });
							const decision = await models.classify({
								state: { ok: true },
								questions: {
									pick: { type: "choice", instructions: "Go?", criteria: { go: "yes", stop: "no" } },
								},
							});
							return { text: chat.text, model: chat.model, choice: decision.answers.pick.choice };
						`,
					}),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage("done"),
		]);
		await harness.session.prompt("go");
		const result = getToolResult(harness, "recipe");
		expect(result.isError, resultText(result)).toBe(false);
		expect(resultText(result)).toContain('"text":"vision says hi"');
		expect(resultText(result)).toContain('"model":"lfm3-vl:2b-nvfp4"');
		expect(resultText(result)).toContain('"choice":"go"');
		expect(observedChat?.provider).toBe("ollama");
	});

	it("refuses recipe actions when recipes are disabled", async () => {
		const harness = await createHarness({
			initialActiveToolNames: ["recipe"],
			extensionFactories: [createRecipeExtension()],
			settings: { recipe: { enabled: false } },
		});
		harnesses.push(harness);
		harness.setResponses([
			fauxAssistantMessage([fauxToolCall("recipe", { action: "list" })], { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);
		await harness.session.prompt("go");
		const result = getToolResult(harness, "recipe");
		expect(result.isError).toBe(true);
		expect(resultText(result)).toContain("Automation recipes are disabled in Capabilities → Recipes.");
	});

	it("hides local model helpers when recipe.models is disabled", async () => {
		const harness = await createHarness({
			initialActiveToolNames: ["recipe"],
			extensionFactories: [createRecipeExtension()],
			settings: { recipe: { models: false } },
		});
		harnesses.push(harness);
		harness.setResponses([
			fauxAssistantMessage([fauxToolCall("recipe", { code: "return { models: typeof models };" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("done"),
		]);
		await harness.session.prompt("go");
		const result = getToolResult(harness, "recipe");
		expect(result.isError, resultText(result)).toBe(false);
		expect(resultText(result)).toContain('"models":"undefined"');
	});

	it("rejects recipe names that could escape the recipes directory", async () => {
		const harness = await createHarness({
			initialActiveToolNames: ["recipe"],
			extensionFactories: [createRecipeExtension()],
		});
		harnesses.push(harness);
		harness.setResponses([
			fauxAssistantMessage([fauxToolCall("recipe", { action: "save", name: "../escape", code: "return 1;" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("done"),
		]);
		await harness.session.prompt("go");
		const result = getToolResult(harness, "recipe");
		expect(result.isError).toBe(true);
		expect(resultText(result)).toContain("Invalid recipe name");
		expect(readdirSync(harness.tempDir)).not.toContain("escape.js");
	});
});
