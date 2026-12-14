import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AttachmentChip } from "./AttachmentChip";
import type { ComposerAttachment } from "../lib/composer-attachments";
import { cacheThumbnail, clearThumbnails } from "../lib/composer-thumbnails";
import { readFileBase64 } from "../lib/rpc";

vi.mock("../lib/rpc", () => ({
	fileInfo: vi.fn(),
	readTextFile: vi.fn(),
	readFileBase64: vi.fn(),
}));

const mockedReadFileBase64 = vi.mocked(readFileBase64);

function imageAttachment(overrides: Partial<ComposerAttachment> = {}): ComposerAttachment {
	return {
		id: "image-1",
		kind: "image",
		name: "shot.png",
		path: "/tmp/shot.png",
		mimeType: "image/png",
		bytes: 8,
		width: 1024,
		height: 768,
		status: "ready",
		...overrides,
	};
}

function textAttachment(overrides: Partial<ComposerAttachment> = {}): ComposerAttachment {
	return {
		id: "text-1",
		kind: "text",
		name: "main.ts",
		path: "/tmp/main.ts",
		mimeType: "text/plain",
		bytes: 12 * 1024,
		text: "const x = 1;",
		lines: 340,
		status: "ready",
		...overrides,
	};
}

let container: HTMLDivElement;
let root: Root;
let onRemove: ReturnType<typeof vi.fn<(attachment: ComposerAttachment) => void>>;
let onReveal: ReturnType<typeof vi.fn<(attachment: ComposerAttachment) => void>>;

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	onRemove = vi.fn<(attachment: ComposerAttachment) => void>();
	onReveal = vi.fn<(attachment: ComposerAttachment) => void>();
	clearThumbnails();
	vi.clearAllMocks();
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	document.body.querySelectorAll('[role="dialog"]').forEach((node) => node.remove());
});

async function renderChip(attachment: ComposerAttachment) {
	await act(async () => {
		root.render(
			<AttachmentChip attachment={attachment} onRemove={onRemove} onReveal={onReveal} />,
		);
	});
}

function tile(): HTMLButtonElement {
	return container.querySelector<HTMLButtonElement>("button")!;
}

function lightbox(): HTMLElement | null {
	return document.body.querySelector<HTMLElement>('[role="dialog"][aria-label="Image preview"]');
}

async function click(element: Element | null | undefined) {
	await act(async () => {
		element?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

describe("attachment chip", () => {
	it("previews an image at full resolution when the thumbnail is clicked", async () => {
		cacheThumbnail("image-1", "data:image/webp;base64,THUMB");
		mockedReadFileBase64.mockResolvedValue({ content: "ORIGINAL", mimeType: "image/png" });

		await renderChip(imageAttachment());
		const thumb = tile();
		expect(thumb.getAttribute("aria-label")).toBe("Preview shot.png");
		expect(thumb.querySelector("img")?.getAttribute("src")).toBe("data:image/webp;base64,THUMB");

		await click(thumb);

		const dialog = lightbox();
		expect(dialog).not.toBeNull();
		// The lightbox paints the original; the tile keeps the bounded thumbnail.
		expect(dialog!.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,ORIGINAL");
		expect(thumb.querySelector("img")?.getAttribute("src")).toBe("data:image/webp;base64,THUMB");
		expect(onReveal).not.toHaveBeenCalled();
	});

	it("keeps revealing for a non-image chip", async () => {
		const attachment = textAttachment();
		await renderChip(attachment);

		expect(tile().getAttribute("aria-label")).toBe("Reveal main.ts in file manager");
		await click(tile());

		expect(onReveal).toHaveBeenCalledWith(attachment);
		expect(lightbox()).toBeNull();
	});

	it("keeps the corner actions hidden and untabbable until the chip is revealed", async () => {
		await renderChip(imageAttachment());

		const actions = container.querySelector<HTMLElement>("[data-chip-actions]")!;
		expect(actions.className).toContain("invisible");
		expect(actions.className).toContain("pointer-events-none");
		// Reveal is secondary; remove keeps its bracket at the corner.
		const reveal = actions.querySelector<HTMLButtonElement>(
			'button[aria-label="Reveal shot.png in file manager"]',
		);
		expect(reveal).not.toBeNull();
		expect(actions.querySelectorAll("button")).toHaveLength(2);
		expect(actions.querySelector('button[aria-label="Remove shot.png"]')).not.toBeNull();
	});

	it("omits the reveal action when the attachment has no path", async () => {
		await renderChip(imageAttachment({ path: undefined }));

		const actions = container.querySelector<HTMLElement>("[data-chip-actions]")!;
		expect(actions.querySelectorAll("button")).toHaveLength(1);
		expect(actions.querySelector('button[aria-label^="Reveal"]')).toBeNull();
	});

	it("returns focus to the thumbnail when the lightbox closes", async () => {
		mockedReadFileBase64.mockResolvedValue({ content: "ORIGINAL", mimeType: "image/png" });
		await renderChip(imageAttachment());
		const thumb = tile();

		await click(thumb);
		expect(lightbox()).not.toBeNull();

		await act(async () => {
			window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
		});

		expect(lightbox()).toBeNull();
		expect(document.activeElement).toBe(thumb);
	});

	it("opens nothing for a failed attachment and stays removable", async () => {
		mockedReadFileBase64.mockResolvedValue({ content: "ORIGINAL", mimeType: "image/png" });
		await renderChip(imageAttachment({ status: "failed" }));

		await click(tile());

		expect(lightbox()).toBeNull();
		expect(mockedReadFileBase64).not.toHaveBeenCalled();
		expect(container.querySelector('button[aria-label="Remove shot.png"]')).not.toBeNull();
	});
});
