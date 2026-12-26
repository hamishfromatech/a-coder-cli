import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import { createPlatformToolsExtension } from "../src/extensions/platform/index.ts";
import { createHarness, getToolResult, type Harness } from "./suite/harness.ts";

interface RecordedRequest {
	readonly method: string;
	readonly path: string;
	readonly authorization: string | undefined;
	readonly body: unknown;
}

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
	while (cleanups.length > 0) await cleanups.pop()?.();
});

function readRequestBody(request: IncomingMessage): Promise<string> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		request.on("data", (chunk: Buffer) => chunks.push(chunk));
		request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
		request.on("error", reject);
	});
}

function sendJson(response: ServerResponse, status: number, value: unknown): void {
	response.writeHead(status, { "content-type": "application/json" });
	response.end(JSON.stringify(value));
}

async function startFakePlatform(): Promise<{
	readonly dataDir: string;
	readonly requests: RecordedRequest[];
}> {
	const root = await mkdtemp(join(tmpdir(), "acoder-platform-tools-"));
	cleanups.push(() => rm(root, { recursive: true, force: true }));
	const dataDir = join(root, "data");
	await mkdir(dataDir, { recursive: true });
	const requests: RecordedRequest[] = [];
	const server = createServer((request, response) => {
		void (async () => {
			const raw = await readRequestBody(request);
			let body: unknown;
			if (raw !== "") {
				try {
					body = JSON.parse(raw);
				} catch {
					body = raw;
				}
			}
			const path = request.url ?? "/";
			requests.push({
				method: request.method ?? "GET",
				path,
				authorization: request.headers.authorization,
				body,
			});
			if (request.method === "POST" && path === "/api/widgets") {
				const input = body as { readonly workspace?: string; readonly name?: string };
				sendJson(response, 200, {
					widget: { id: "widget-1", workspace: input.workspace, name: input.name, currentVersion: 1 },
					version: 1,
				});
				return;
			}
			if (request.method === "PUT" && path === "/api/widgets/widget-1") {
				sendJson(response, 200, { widget: { id: "widget-1", currentVersion: 2 }, version: 2 });
				return;
			}
			if (request.method === "POST" && path === "/api/canvases") {
				const input = body as { readonly name?: string };
				sendJson(response, 200, {
					canvas: { id: "canvas-created", name: input.name ?? "Blank" },
					revision: 1,
					state: { elements: [] },
				});
				return;
			}
			if (request.method === "GET" && path === "/api/canvases/canvas-1") {
				sendJson(response, 200, {
					canvas: { id: "canvas-1", name: "Board" },
					revision: 1,
					state: { elements: [] },
				});
				return;
			}
			if (request.method === "PUT" && path === "/api/canvases/canvas-1") {
				const input = body as {
					readonly elementOps?: { readonly upsert?: unknown[]; readonly remove?: string[] };
				};
				sendJson(response, 200, {
					canvas: { id: "canvas-1", name: "Board" },
					revision: 2,
					state: { elements: input.elementOps?.upsert ?? [] },
				});
				return;
			}
			if (request.method === "POST" && path === "/api/canvases/canvas-1/presence") {
				sendJson(response, 200, { people: [] });
				return;
			}
			if (request.method === "POST" && path === "/api/documents") {
				const input = body as { readonly name?: string; readonly text?: string };
				sendJson(response, 200, {
					document: { id: "doc-1", name: input.name, revision: 1 },
					revision: 1,
					text: input.text ?? "",
				});
				return;
			}
			sendJson(response, 404, { message: `unexpected ${request.method} ${path}` });
		})();
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
	const address = server.address();
	if (address === null || typeof address === "string") throw new Error("fake platform server has no port");
	const tokenPath = join(dataDir, "owner-token");
	await writeFile(tokenPath, "owner-secret\n", "utf8");
	await writeFile(
		join(dataDir, "server.json"),
		`${JSON.stringify({ url: `http://127.0.0.1:${address.port}`, ownerTokenFile: tokenPath })}\n`,
		"utf8",
	);
	return { dataDir, requests };
}

describe("platform tools extension", () => {
	it("registers widget/canvas/document/project tools and drives the loopback content API", async () => {
		const { dataDir, requests } = await startFakePlatform();
		const harness: Harness = await createHarness({
			initialActiveToolNames: ["widget", "canvas", "document", "project"],
			extensionFactories: [
				createPlatformToolsExtension({
					dataDir,
					workspaceId: "w1",
				}),
			],
		});
		cleanups.push(() => harness.cleanup());
		expect(harness.session.getAllTools().map((tool) => tool.name)).toEqual(
			expect.arrayContaining(["widget", "canvas", "document", "project"]),
		);

		harness.setResponses([
			fauxAssistantMessage(
				[
					fauxToolCall("widget", {
						action: "create",
						name: "Release Pulse",
						html: "<!doctype html><p>Release Pulse</p>",
					}),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage("widget created"),
		]);
		await harness.session.prompt("make a widget");
		const widgetResult = getToolResult(harness, "widget");
		expect(widgetResult.isError, JSON.stringify(widgetResult.content)).toBe(false);
		expect(JSON.stringify(widgetResult.content)).toContain("widget-1");

		harness.setResponses([
			fauxAssistantMessage(
				[
					fauxToolCall("canvas", {
						action: "add",
						canvas: "canvas-1",
						elements: [
							{ type: "note", text: "Agent note", x: 120, y: 80 },
							{
								type: "rect",
								x: 40,
								y: 40,
								width: 220,
								height: 64,
								text: "Sign in",
								color: "#34d399",
								fill: "#34d399",
								fillOpacity: 0.18,
								textColor: "#ffffff",
								fontSize: 18,
								radius: 32,
								strokeWidth: 2,
								dashed: false,
							},
							{
								type: "stroke",
								x: 200,
								y: 120,
								width: 30,
								height: 20,
								points: [
									{ x: 0, y: 0 },
									{ x: 30, y: 20 },
								],
								color: "#60a5fa",
								strokeWidth: 3,
							},
						],
					}),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage("canvas updated"),
		]);
		await harness.session.prompt("draw on the canvas");
		const canvasResult = getToolResult(harness, "canvas");
		expect(canvasResult.isError, JSON.stringify(canvasResult.content)).toBe(false);
		expect(canvasResult.details).toMatchObject({ kind: "canvas", canvasId: "canvas-1", canvasName: "Board" });

		harness.setResponses([
			fauxAssistantMessage([fauxToolCall("canvas", { action: "create", name: "Blank" })], { stopReason: "toolUse" }),
			fauxAssistantMessage("canvas created"),
		]);
		await harness.session.prompt("make a blank canvas");
		const createdCanvasResult = getToolResult(harness, "canvas");
		expect(createdCanvasResult.isError, JSON.stringify(createdCanvasResult.content)).toBe(false);
		expect(createdCanvasResult.details).toEqual({
			kind: "canvas",
			canvasId: "canvas-created",
			canvasName: "Blank",
		});

		harness.setResponses([
			fauxAssistantMessage([fauxToolCall("document", { action: "create", name: "Notes", text: "# Notes" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("document created"),
		]);
		await harness.session.prompt("write a document");
		const documentResult = getToolResult(harness, "document");
		expect(documentResult.isError, JSON.stringify(documentResult.content)).toBe(false);

		const createdWidget = requests.find((request) => request.method === "POST" && request.path === "/api/widgets");
		expect(createdWidget?.authorization).toBe("Bearer owner-secret");
		expect(createdWidget?.body).toMatchObject({ workspace: "w1", name: "Release Pulse" });
		const canvasRead = requests.find(
			(request) => request.method === "GET" && request.path === "/api/canvases/canvas-1",
		);
		expect(canvasRead).toBeDefined();
		const canvasUpdate = requests.find(
			(request) => request.method === "PUT" && request.path === "/api/canvases/canvas-1",
		);
		const elementOps = (
			canvasUpdate?.body as { readonly elementOps?: { readonly upsert?: Array<Record<string, unknown>> } }
		)?.elementOps;
		expect(elementOps?.upsert?.[0]).toMatchObject({ type: "note", text: "Agent note", x: 120, y: 80 });
		expect(typeof elementOps?.upsert?.[0]?.id).toBe("string");
		expect(elementOps?.upsert?.[1]).toMatchObject({
			type: "rect",
			text: "Sign in",
			color: "#34d399",
			fill: "#34d399",
			fillOpacity: 0.18,
			textColor: "#ffffff",
			fontSize: 18,
			radius: 32,
			dashed: false,
			strokeWidth: 2,
		});
		expect(elementOps?.upsert?.[2]).toMatchObject({
			type: "stroke",
			points: [
				{ x: 0, y: 0 },
				{ x: 30, y: 20 },
			],
			strokeWidth: 3,
		});
		const presence = requests.find(
			(request) => request.method === "POST" && request.path === "/api/canvases/canvas-1/presence",
		);
		expect(presence?.body).toMatchObject({ name: "A-Coder" });
		const createdDocument = requests.find(
			(request) => request.method === "POST" && request.path === "/api/documents",
		);
		expect(createdDocument?.body).toMatchObject({ workspace: "w1", name: "Notes", text: "# Notes" });
	});

	it("creates, lists, updates the plan of and removes durable projects through the project tool", async () => {
		const projectsRoot = await mkdtemp(join(tmpdir(), "acoder-project-tool-"));
		cleanups.push(() => rm(projectsRoot, { recursive: true, force: true }));
		const harness: Harness = await createHarness({
			initialActiveToolNames: ["project"],
			extensionFactories: [
				createPlatformToolsExtension({
					projectsDir: projectsRoot,
					agentDir: join(projectsRoot, "agent"),
				}),
			],
		});
		cleanups.push(() => harness.cleanup());

		harness.setResponses([
			fauxAssistantMessage(
				[
					fauxToolCall("project", {
						action: "create",
						title: "Roadmap",
						goal: "Ship the roadmap",
						plan: "# Plan\n- [ ] First step\n- [ ] Second step",
						run: false,
					}),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage("project created"),
		]);
		await harness.session.prompt("create a durable project");
		const createResult = getToolResult(harness, "project");
		expect(createResult.isError, JSON.stringify(createResult.content)).toBe(false);
		const createText = createResult.content.map((block) => (block.type === "text" ? block.text : "")).join("\n");
		const projectId = (/"(?:id)": "([^"]+)"/.exec(createText)?.[1] ?? "") as string;
		expect(projectId).not.toBe("");
		const meta = JSON.parse(await readFile(join(projectsRoot, projectId, "meta.json"), "utf8")) as {
			readonly status: string;
			readonly runStarted?: boolean;
		};
		expect(meta.status).toBe("idle");

		harness.setResponses([
			fauxAssistantMessage(
				[fauxToolCall("project", { action: "update_plan", project: projectId, item: "First step" })],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage("plan updated"),
		]);
		await harness.session.prompt("check off the first step");
		const updateResult = getToolResult(harness, "project");
		expect(updateResult.isError, JSON.stringify(updateResult.content)).toBe(false);
		const updateText = updateResult.content.map((block) => (block.type === "text" ? block.text : "")).join("\n");
		expect(updateText).toContain('"done": true');

		harness.setResponses([
			fauxAssistantMessage([fauxToolCall("project", { action: "list" })], { stopReason: "toolUse" }),
			fauxAssistantMessage("listed"),
		]);
		await harness.session.prompt("list projects");
		expect(JSON.stringify(getToolResult(harness, "project").content)).toContain(projectId);

		harness.setResponses([
			fauxAssistantMessage([fauxToolCall("project", { action: "remove", project: projectId })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("removed"),
		]);
		await harness.session.prompt("remove the project");
		const removedText = getToolResult(harness, "project")
			.content.map((block) => (block.type === "text" ? block.text : ""))
			.join("\n");
		expect(removedText).toContain('"removed": true');
	});
});
