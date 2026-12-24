import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	attachmentBudgetError,
	attachmentFromPath,
	attachmentFromFile,
	attachmentMetaLine,
	attachmentName,
	buildAttachmentPrompt,
	countLines,
	preparingAttachment,
	resolveAttachmentDataUrl,
	reviewCommentAttachment,
	type ComposerAttachment,
} from "./composer-attachments";
import {
	cacheThumbnail,
	cachedThumbnailCount,
	clearThumbnails,
	evictThumbnail,
	thumbnailFor,
} from "./composer-thumbnails";
import { fileInfo, readFileBase64, readTextFile } from "./rpc";

vi.mock("./rpc", () => ({
	fileInfo: vi.fn(),
	readTextFile: vi.fn(),
	readFileBase64: vi.fn(),
}));

const mockedFileInfo = vi.mocked(fileInfo);
const mockedReadTextFile = vi.mocked(readTextFile);
const mockedReadFileBase64 = vi.mocked(readFileBase64);

function imageAttachment(overrides: Partial<ComposerAttachment> = {}): ComposerAttachment {
	return {
		id: "image-1",
		kind: "image",
		name: "shot.png",
		path: "/tmp/shot.png",
		mimeType: "image/png",
		bytes: 4,
		width: 1024,
		height: 768,
		status: "ready",
		...overrides,
	};
}

describe("composer attachments", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		clearThumbnails();
	});

	it("extracts a display name from POSIX and Windows paths", () => {
		expect(attachmentName("/tmp/report.pdf")).toBe("report.pdf");
		expect(attachmentName("C:\\Users\\a\\notes.md")).toBe("notes.md");
	});

	it("inlines text, reads images at send time, and references binary files", async () => {
		mockedReadFileBase64.mockResolvedValue({ content: "iVBORw0KGgo=", mimeType: "image/png" });
		const text: ComposerAttachment = {
			id: "text-1",
			kind: "text",
			name: "main.ts",
			path: "/tmp/main.ts",
			mimeType: "text/plain",
			bytes: 15,
			text: "const x = 1;",
			lines: 1,
			status: "ready",
		};
		const file: ComposerAttachment = {
			id: "file-1",
			kind: "file",
			name: "manual.pdf",
			path: "/tmp/manual.pdf",
			mimeType: "application/pdf",
			bytes: 2048,
			status: "ready",
		};

		const result = await buildAttachmentPrompt("Explain these", [imageAttachment(), text, file]);

		expect(result.images).toEqual([
			{ type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" },
		]);
		expect(result.text).toContain('<file name="/tmp/shot.png" type="image/png"></file>');
		expect(result.text).toContain('<file name="/tmp/main.ts">\nconst x = 1;\n</file>');
		expect(result.text).toContain("manual.pdf");
		expect(result.text).toContain("Use the read tool");
		expect(result.text.endsWith("Explain these")).toBe(true);
	});

	it("falls back to a path reference when inline text exceeds the budget", async () => {
		const text: ComposerAttachment = {
			id: "text-1",
			kind: "text",
			name: "huge.txt",
			path: "/tmp/huge.txt",
			mimeType: "text/plain",
			bytes: 500_000,
			text: "x".repeat(200_000),
			lines: 1,
			status: "ready",
		};

		const result = await buildAttachmentPrompt("", [text]);

		expect(result.text).toContain("too large to inline");
		expect(result.text).not.toContain("\nx".repeat(10));
	});

	it("keeps no image payload on the attachment record", async () => {
		mockedFileInfo.mockResolvedValue({ size: 11, mimeType: "image/png" });
		mockedReadFileBase64.mockResolvedValue({
			content: "iVBORw0KGgo=",
			mimeType: "image/png",
		});

		const attachment = await attachmentFromPath("/tmp/shot.png");

		expect(attachment).toMatchObject({
			kind: "image",
			name: "shot.png",
			mimeType: "image/png",
			status: "ready",
		});
		expect("data" in attachment).toBe(false);
		expect(attachment.bytes).toBe(8);
	});

	it("reads the payload only when the prompt is built", async () => {
		mockedFileInfo.mockResolvedValue({ size: 11, mimeType: "image/png" });
		mockedReadFileBase64.mockResolvedValue({ content: "AAAA", mimeType: "image/png" });
		const attachment = await attachmentFromPath("/tmp/shot.png");
		expect(mockedReadFileBase64).toHaveBeenCalledTimes(1);
		// The probe path consumes the transient read; building the prompt reads
		// the file again, and the record still holds no payload.
		await buildAttachmentPrompt("look", [attachment]);
		expect(mockedReadFileBase64).toHaveBeenCalledTimes(2);
		expect("data" in attachment).toBe(false);
	});

	it("loads text-like paths", async () => {
		mockedFileInfo.mockResolvedValue({ size: 5, mimeType: "application/octet-stream" });
		mockedReadTextFile.mockResolvedValue("hello");

		const attachment = await attachmentFromPath("/tmp/hello.ts");

		expect(attachment).toMatchObject({ kind: "text", name: "hello.ts", text: "hello" });
		expect(attachment.lines).toBe(1);
	});

	it("keeps large text and binary files as path references", async () => {
		mockedFileInfo.mockResolvedValue({ size: 2 * 1024 * 1024, mimeType: "text/plain" });
		const large = await attachmentFromPath("/tmp/large.txt");
		expect(large).toMatchObject({ kind: "file", path: "/tmp/large.txt" });

		mockedFileInfo.mockResolvedValue({ size: 2048, mimeType: "application/pdf" });
		const binary = await attachmentFromPath("/tmp/manual.pdf");
		expect(binary).toMatchObject({ kind: "file", mimeType: "application/pdf" });
	});

	it("rejects too many attachments and duplicate paths", () => {
		const eight = Array.from({ length: 8 }, (_, index) =>
			imageAttachment({ id: `image-${index}`, path: `/tmp/${index}.png` }),
		);
		expect(
			attachmentBudgetError(eight, imageAttachment({ id: "new", path: "/tmp/new.png" })),
		).toContain("At most 8");

		expect(
			attachmentBudgetError(
				[imageAttachment({ path: "/tmp/shot.png" })],
				imageAttachment({ id: "dupe", path: "/tmp/shot.png" }),
			),
		).toContain("already attached");
	});

	it("resolves a chip's full-resolution preview on demand, never for the tile", async () => {
		mockedReadFileBase64.mockResolvedValue({ content: "ORIGINAL", mimeType: "image/png" });

		const url = await resolveAttachmentDataUrl(imageAttachment());

		expect(url).toBe("data:image/png;base64,ORIGINAL");
		expect(mockedReadFileBase64).toHaveBeenCalledWith("/tmp/shot.png");
		// Text and failed chips have nothing to preview.
		expect(
			await resolveAttachmentDataUrl({
				id: "text-1",
				kind: "text",
				name: "main.ts",
				mimeType: "text/plain",
				bytes: 3,
				text: "abc",
				lines: 1,
				status: "ready",
			}),
		).toBeUndefined();
		expect(
			await resolveAttachmentDataUrl(imageAttachment({ status: "failed" })),
		).toBeUndefined();
	});

	it("previews a browser attachment from its retained blob", async () => {
		const file = new File([new Uint8Array([1, 2, 3])], "paste.png", { type: "image/png" });
		const attachment = await attachmentFromFile(file);
		expect(attachment.kind).toBe("image");

		const url = await resolveAttachmentDataUrl(attachment);

		expect(url?.startsWith("data:image/png;base64,")).toBe(true);
	});

	it("speaks preparing, unavailable, and measured meta lines", () => {
		expect(attachmentMetaLine(preparingAttachment("shot.png", "image"))).toBe("preparing");
		expect(
			attachmentMetaLine({
				...imageAttachment(),
				status: "failed",
				error: "nope",
			}),
		).toBe("unavailable");
		expect(attachmentMetaLine(imageAttachment({ bytes: 412 * 1024 }))).toBe("1024×768 · 412 KB");
		expect(countLines("a\nb\nc")).toBe(3);
		expect(
			attachmentMetaLine({
				id: "text-1",
				kind: "text",
				name: "main.ts",
				bytes: 12 * 1024,
				text: "x",
				lines: 340,
				status: "ready",
			}),
		).toBe("12 KB · 340 lines");
		expect(
			attachmentMetaLine({
				id: "file-1",
				kind: "file",
				name: "manual.pdf",
				mimeType: "application/pdf",
				bytes: 2048,
				status: "ready",
			}),
		).toBe("pdf · 2 KB");
	});
});

describe("composer thumbnail cache", () => {
	beforeEach(() => {
		clearThumbnails();
	});

	it("keeps one bounded preview per attachment and evicts on remove", () => {
		cacheThumbnail("attachment-1", "data:image/webp;base64,AAAA");
		cacheThumbnail("attachment-1", "data:image/webp;base64,BBBB");
		expect(cachedThumbnailCount()).toBe(1);
		expect(thumbnailFor("attachment-1")).toBe("data:image/webp;base64,BBBB");

		evictThumbnail("attachment-1");
		expect(thumbnailFor("attachment-1")).toBeUndefined();
		expect(cachedThumbnailCount()).toBe(0);
	});

	it("caps the cache so removed chips cannot pin previews", () => {
		for (let index = 0; index < 40; index++) {
			cacheThumbnail(`attachment-${index}`, `data:image/webp;base64,${index}`);
		}
		expect(cachedThumbnailCount()).toBeLessThanOrEqual(16);
	});
});

describe("review comment attachments", () => {
	it("serializes a comment as a review_comment block alongside the prompt", async () => {
		const comment = reviewCommentAttachment({
			path: "src/stores/tabs-store.ts",
			line: 10,
			body: "Rename this to persistTabs",
		});
		expect(comment.kind).toBe("comment");
		expect(comment.name).toBe("src/stores/tabs-store.ts:10");
		expect(attachmentMetaLine(comment)).toBe("line 10");

		const payload = await buildAttachmentPrompt("Apply that and re-run tests.", [comment]);
		expect(payload.text).toContain(
			'<review_comment path="src/stores/tabs-store.ts" line="10">\nRename this to persistTabs\n</review_comment>',
		);
		expect(payload.text.endsWith("Apply that and re-run tests.")).toBe(true);
		expect(payload.images).toEqual([]);
	});
});
