import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CanvasBoard } from "./CanvasBoard.tsx";
import { MarkdownDocumentView } from "./MarkdownDocumentView.tsx";
import { documentCommentMessage, type CanvasClient, type DocumentClient } from "./client.ts";
import type {
	PlatformCanvasDetail,
	PlatformCanvasSummary,
	PlatformDocumentComment,
	PlatformDocumentDetail,
	PlatformDocumentSummary,
	PlatformPresence,
} from "../lib/platform-server.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
const containers: HTMLElement[] = [];

afterEach(() => {
	for (const root of roots.splice(0)) act(() => root.unmount());
	for (const container of containers.splice(0)) container.remove();
});

function mount(node: React.ReactNode): HTMLElement {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	roots.push(root);
	containers.push(container);
	act(() => root.render(node));
	return container;
}

function click(element: Element | null | undefined): void {
	expect(element).not.toBeNull();
	act(() => {
		element?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
	});
}

function typeInto(element: HTMLTextAreaElement | HTMLInputElement | null, value: string): void {
	expect(element).not.toBeNull();
	act(() => {
		const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
		const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
		setter?.call(element, value);
		element?.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

const docSummary: PlatformDocumentSummary = {
	id: "d1",
	workspace: "w1",
	name: "Design notes",
	revision: 1,
	createdAt: 1,
	updatedAt: 2,
};
const comment: PlatformDocumentComment = {
	id: "c1",
	doc: "d1",
	author: "Ada",
	body: "Tighten this",
	anchor: "draft",
	resolved: false,
	createdAt: 3,
};

function fakeDocumentClient(): DocumentClient & {
	update: ReturnType<typeof vi.fn>;
	addComment: ReturnType<typeof vi.fn>;
	touchPresence: ReturnType<typeof vi.fn>;
	leavePresence: ReturnType<typeof vi.fn>;
} {
	let detail: PlatformDocumentDetail = {
		document: docSummary,
		text: "# Notes\n\nFirst draft.",
		revision: 1,
		comments: [comment],
	};
	const presence: PlatformPresence = {
		people: [
			{ client: "other", name: "Ada", cursor: { line: 2, column: 3 }, selection: null, updatedAt: 5 },
		],
	};
	return {
		list: vi.fn(async () => [detail.document]),
		create: vi.fn(async () => ({ document: detail.document, revision: 1, text: detail.text })),
		get: vi.fn(async () => detail),
		update: vi.fn(async (_id: string, input: { readonly text?: string; readonly baseRevision?: number }) => {
			detail = {
				...detail,
				text: input.text ?? detail.text,
				revision: (input.baseRevision ?? detail.revision) + 1,
				document: { ...detail.document, revision: detail.revision + 1 },
			};
			return { document: detail.document, revision: detail.revision, text: detail.text };
		}),
		remove: vi.fn(async () => ({ deleted: true })),
		addComment: vi.fn(async (_id: string, input: { readonly body: string; readonly author?: string; readonly anchor?: string }) => {
			const created: PlatformDocumentComment = {
				id: `c-${detail.comments.length + 1}`,
				doc: "d1",
				author: input.author ?? "owner",
				body: input.body,
				anchor: input.anchor ?? "",
				resolved: false,
				createdAt: 10,
			};
			detail = { ...detail, comments: [...detail.comments, created] };
			return { comment: created };
		}),
		updateComment: vi.fn(async (_id: string, commentId: string, input: { readonly resolved?: boolean }) => {
			detail = {
				...detail,
				comments: detail.comments.map((item) =>
					item.id === commentId ? { ...item, resolved: input.resolved ?? item.resolved } : item,
				),
			};
			return { updated: true };
		}),
		deleteComment: vi.fn(async (_id: string, commentId: string) => {
			detail = { ...detail, comments: detail.comments.filter((item) => item.id !== commentId) };
			return { deleted: true };
		}),
		presence: vi.fn(async () => presence),
		touchPresence: vi.fn(async () => presence),
		leavePresence: vi.fn(async () => ({ people: [] })),
	};
}

describe("MarkdownDocumentView", () => {
	it("edits with revision checks, shows cursor presence, adds comments and sends one to the agent", async () => {
		const client = fakeDocumentClient();
		const onSendComment = vi.fn(async () => {});
		const container = mount(
			<MarkdownDocumentView documentId="d1" client={client} onSendComment={onSendComment} />,
		);
		await vi.waitFor(() => {
			expect(container.querySelector("textarea[aria-label='Markdown document']")).not.toBeNull();
		});
		const editor = container.querySelector<HTMLTextAreaElement>("textarea[aria-label='Markdown document']");
		expect(editor?.value).toBe("# Notes\n\nFirst draft.");
		await vi.waitFor(() => {
			expect(container.querySelector("[data-document-presence]")?.textContent).toContain("Ada · L2:3");
		});
		expect(client.touchPresence).toHaveBeenCalledWith(
			"d1",
			expect.objectContaining({ client: expect.any(String), name: "You" }),
		);

		typeInto(editor, "# Notes\n\nSecond draft.");
		// The Save button is the first button in the header row.
		const save = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Save"));
		click(save);
		await vi.waitFor(() => {
			expect(client.update).toHaveBeenCalledWith("d1", {
				text: "# Notes\n\nSecond draft.",
				baseRevision: 1,
			});
		});
		await vi.waitFor(() => {
			expect(container.querySelector("[data-document-revision]")?.textContent).toBe("r2");
		});

		typeInto(container.querySelector<HTMLTextAreaElement>("textarea[aria-label='New comment']"), "Please expand this");
		const add = [...container.querySelectorAll("button")].find((button) => button.textContent === "Add comment");
		click(add);
		await vi.waitFor(() => {
			expect(container.textContent).toContain("Please expand this");
		});
		expect(client.addComment).toHaveBeenCalledWith("d1", {
			body: "Please expand this",
			anchor: "",
			author: "You",
		});

		const send = [...container.querySelectorAll("button")].find((button) =>
			button.textContent?.includes("Send to agent"),
		);
		click(send);
		await vi.waitFor(() => {
			expect(onSendComment).toHaveBeenCalledWith(
				expect.objectContaining({ id: "d1", name: "Design notes" }),
				expect.objectContaining({ id: "c1", body: "Tighten this", anchor: "draft" }),
			);
		});
		expect(documentCommentMessage({ name: "Design notes" }, comment)).toBe(
			'Comment on "Design notes" (on: draft) from Ada:\nTighten this',
		);
	});
});

const canvasSummary: PlatformCanvasSummary = {
	id: "k1",
	workspace: "w1",
	name: "Roadmap",
	revision: 1,
	createdAt: 1,
	updatedAt: 2,
};

function fakeCanvasClient(): CanvasClient & {
	update: ReturnType<typeof vi.fn>;
	touchPresence: ReturnType<typeof vi.fn>;
	presence: ReturnType<typeof vi.fn>;
} {
	let detail: PlatformCanvasDetail = {
		canvas: canvasSummary,
		revision: 1,
		state: { elements: [] },
	};
	const people: PlatformPresence = {
		people: [{ client: "other", name: "Grace", cursor: { x: 50, y: 60 }, selection: null, updatedAt: 5 }],
	};
	return {
		list: vi.fn(async () => [detail.canvas]),
		create: vi.fn(async () => ({ canvas: detail.canvas, revision: 1, state: detail.state })),
		get: vi.fn(async () => detail),
		update: vi.fn(
			async (
				_id: string,
				input: {
					readonly state?: unknown;
					readonly elementOps?: { readonly upsert?: readonly unknown[]; readonly remove?: readonly string[] };
					readonly baseRevision?: number;
				},
			) => {
				let state = detail.state as { elements?: Record<string, unknown>[] };
				if (input.elementOps !== undefined) {
					let elements = [...(state.elements ?? [])];
					for (const raw of input.elementOps.upsert ?? []) {
						const element = raw as Record<string, unknown>;
						const index = elements.findIndex((entry) => entry.id === element.id);
						if (index >= 0) elements[index] = { ...elements[index], ...element };
						else elements.push(element);
					}
					const removed = new Set(input.elementOps.remove ?? []);
					if (removed.size > 0) elements = elements.filter((entry) => !removed.has(String(entry.id)));
					state = { ...state, elements };
				} else if (input.state !== undefined) {
					state = input.state as { elements?: Record<string, unknown>[] };
				}
				detail = {
					canvas: { ...detail.canvas, revision: detail.revision + 1 },
					revision: detail.revision + 1,
					state,
				};
				return { canvas: detail.canvas, revision: detail.revision, state: detail.state };
			},
		),
		remove: vi.fn(async () => ({ deleted: true })),
		presence: vi.fn(async () => people),
		touchPresence: vi.fn(async () => people),
		leavePresence: vi.fn(async () => ({ people: [] })),
	};
}

describe("CanvasBoard", () => {
	it("adds, edits and deletes notes with revision-checked saves and shows peer cursors", async () => {
		const client = fakeCanvasClient();
		const container = mount(<CanvasBoard canvasId="k1" client={client} />);
		await vi.waitFor(() => {
			expect(container.querySelector("svg[aria-label='Canvas Roadmap']")).not.toBeNull();
		});
		await vi.waitFor(() => {
			expect(container.querySelector("[data-presence-client='other']")?.textContent).toContain("Grace");
		});
		expect(client.touchPresence).toHaveBeenCalledWith(
			"k1",
			expect.objectContaining({ client: expect.any(String), name: "You" }),
		);

		const addNote = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("+ Note"));
		click(addNote);
		await vi.waitFor(() => {
			expect(client.update).toHaveBeenCalledWith("k1", {
				elementOps: {
					upsert: [expect.objectContaining({ type: "note", text: "New note" })],
				},
			});
		});
		await vi.waitFor(() => {
			expect(container.querySelector("[data-element-type='note']")).not.toBeNull();
		});
		await vi.waitFor(() => {
			expect(container.querySelector("[data-canvas-revision]")?.getAttribute("data-canvas-revision")).toBe("2");
		});

		const editor = container.querySelector<HTMLTextAreaElement>("textarea[aria-label='Selected element text']");
		expect(editor?.value).toBe("New note");
		typeInto(editor, "Roadmap idea");
		act(() => {
			editor?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
		});
		await vi.waitFor(() => {
			expect(client.update).toHaveBeenLastCalledWith("k1", {
				elementOps: {
					upsert: [expect.objectContaining({ text: "Roadmap idea" })],
				},
			});
		});
		expect(container.querySelector("[data-element-type='note'] text")?.textContent).toBe("Roadmap idea");

		const remove = [...container.querySelectorAll("button")].find((button) => button.textContent === "Delete");
		click(remove);
		await vi.waitFor(() => {
			expect(client.update).toHaveBeenLastCalledWith("k1", {
				elementOps: { remove: [expect.any(String)] },
			});
		});
		expect(container.querySelector("[data-element-type='note']")).toBeNull();

		const svg = container.querySelector<SVGSVGElement>("svg[aria-label='Canvas Roadmap']");
		expect(svg).not.toBeNull();
		act(() => {
			svg?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 100, clientY: 100, button: 0 }));
			svg?.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 160, clientY: 135, button: 0 }));
		});
		await vi.waitFor(() => {
			expect(container.querySelector("[data-canvas-content]")?.getAttribute("transform")).toBe("translate(60,35)");
			expect(container.querySelector("pattern")?.getAttribute("patternTransform")).toBe("translate(12,11)");
		});
		act(() => {
			svg?.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 160, clientY: 135, button: 0 }));
		});
		const reset = [...container.querySelectorAll("button")].find((button) => button.textContent === "Reset view");
		click(reset);
		await vi.waitFor(() => {
			expect(container.querySelector("[data-canvas-content]")?.getAttribute("transform")).toBe("translate(0,0)");
		});
	});

	it("draws freehand pen strokes and shapes with the canvas tools", async () => {
		const client = fakeCanvasClient();
		const container = mount(<CanvasBoard canvasId="k1" client={client} />);
		await vi.waitFor(() => {
			expect(container.querySelector("svg[aria-label='Canvas Roadmap']")).not.toBeNull();
		});
		const svg = container.querySelector<SVGSVGElement>("svg[aria-label='Canvas Roadmap']");
		expect(svg).not.toBeNull();
		const dispatchPointer = (type: string, x: number, y: number) => {
			act(() => {
				svg?.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 }));
			});
		};
		for (const name of ["select", "pen", "rect", "ellipse", "line", "arrow", "eraser"]) {
			expect(container.querySelector(`[data-canvas-tool='${name}']`)).not.toBeNull();
		}

		click(container.querySelector("[data-canvas-tool='pen']"));
		dispatchPointer("pointerdown", 100, 100);
		dispatchPointer("pointermove", 120, 110);
		dispatchPointer("pointermove", 140, 130);
		dispatchPointer("pointerup", 140, 130);
		await vi.waitFor(() => {
			expect(client.update).toHaveBeenLastCalledWith("k1", {
				elementOps: {
					upsert: [
						expect.objectContaining({
							type: "stroke",
							x: 100,
							y: 100,
							width: 40,
							height: 30,
							points: [
								{ x: 0, y: 0 },
								{ x: 20, y: 10 },
								{ x: 40, y: 30 },
							],
						}),
					],
				},
			});
		});
		await vi.waitFor(() => {
			expect(container.querySelector("[data-element-type='stroke'] polyline")).not.toBeNull();
		});

		click(container.querySelector("[data-canvas-tool='ellipse']"));
		dispatchPointer("pointerdown", 200, 200);
		dispatchPointer("pointermove", 260, 240);
		dispatchPointer("pointerup", 260, 240);
		await vi.waitFor(() => {
			expect(client.update).toHaveBeenLastCalledWith("k1", {
				elementOps: {
					upsert: [
						expect.objectContaining({ type: "ellipse", x: 200, y: 200, width: 60, height: 40 }),
					],
				},
			});
		});

		click(container.querySelector("[data-canvas-tool='arrow']"));
		dispatchPointer("pointerdown", 300, 300);
		dispatchPointer("pointermove", 380, 340);
		dispatchPointer("pointerup", 380, 340);
		await vi.waitFor(() => {
			expect(client.update).toHaveBeenLastCalledWith("k1", {
				elementOps: {
					upsert: [
						expect.objectContaining({
							type: "arrow",
							x: 300,
							y: 300,
							width: 80,
							height: 40,
							points: [
								{ x: 0, y: 0 },
								{ x: 80, y: 40 },
							],
						}),
					],
				},
			});
		});

		click(container.querySelector("[data-canvas-tool='eraser']"));
		dispatchPointer("pointerdown", 340, 320);
		expect(container.querySelector("[data-canvas-eraser]")).not.toBeNull();
		dispatchPointer("pointermove", 360, 330);
		dispatchPointer("pointerup", 360, 330);
		await vi.waitFor(() => {
			expect(client.update).toHaveBeenLastCalledWith("k1", {
				elementOps: { remove: [expect.any(String)] },
			});
				expect(container.querySelector("[data-element-type='arrow']")).toBeNull();
		});
	});
});
