/**
 * Composer attachments: images ride the prompt as native vision content;
 * text-like files are inlined as `<file>` blocks; everything else becomes a
 * path reference the agent can read with its normal tools.
 *
 * Image bytes never live in composer state. The record carries only the path
 * (or a browser `File` held aside), the mime type, the byte count and the
 * intrinsic size; the payload is read once at send time inside
 * `buildAttachmentPrompt` and released immediately after.
 */

import type { ImageContent } from "@earendil-works/pi-ai";
import { getFileKind, isTextFile } from "./files";
import { fileInfo, readFileBase64, readTextFile } from "./rpc";
import { cacheThumbnail, createThumbnail, probeImage } from "./composer-thumbnails";
import { formatDimensions } from "./image-frame";
import { base64ByteLength, rememberImageSize } from "./image-sizes";

export const FILE_ATTACHMENT_MIME = "application/x-a-coder-path";
export const MAX_COMPOSER_ATTACHMENTS = 8;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_TOTAL_IMAGE_BYTES = 24 * 1024 * 1024;
export const MAX_TEXT_FILE_BYTES = 1024 * 1024;
export const MAX_INLINE_TEXT_CHARS = 60_000;
export const MAX_TOTAL_INLINE_TEXT_CHARS = 120_000;

export type ComposerAttachmentKind = "image" | "text" | "file" | "comment";

/** A line-anchored review comment travelling with the prompt as a card. */
export interface ReviewCommentPayload {
	path: string;
	line: number;
	body: string;
}

/** A chip is preparing while its size, dimensions or preview resolve. */
export type ComposerAttachmentStatus = "preparing" | "ready" | "failed";

export interface ComposerAttachment {
	id: string;
	kind: ComposerAttachmentKind;
	name: string;
	path?: string;
	mimeType?: string;
	bytes: number;
	/** Intrinsic size, when the renderer could decode the image header. */
	width?: number;
	height?: number;
	/** Inline UTF-8 text for `text` attachments (bounded at 1 MB). */
	text?: string;
	/** Line count for inline text, cheap because the text is already in hand. */
	lines?: number;
	status: ComposerAttachmentStatus;
	/** Failure reason for a chip that could not be prepared. */
	error?: string;
	/** Present when `kind === "comment"`: the review comment this card carries. */
	comment?: ReviewCommentPayload;
}

const SUPPORTED_IMAGE_MIME = new Set([
	"image/png",
	"image/jpeg",
	"image/gif",
	"image/webp",
	"image/bmp",
]);

/**
 * Browser `File` payloads (paste, dev-server drop) have no path to re-read, so
 * the blob is retained out of band until the prompt is built or the chip is
 * removed. This map is never part of React state.
 */
const attachmentBlobs = new Map<string, Blob>();

let nextAttachmentId = 1;

function mintAttachmentId(): string {
	return `attachment-${nextAttachmentId++}`;
}

export function attachmentName(path: string): string {
	return path.split(/[/\\]/).pop() || path;
}

export function formatAttachmentBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes <= 0) return "";
	if (bytes < 1024) return `${bytes} B`;
	const trim = (value: string) => value.replace(/\.0$/, "");
	if (bytes < 1024 * 1024) return `${trim((bytes / 1024).toFixed(1))} KB`;
	return `${trim((bytes / (1024 * 1024)).toFixed(1))} MB`;
}

export function countLines(text: string): number {
	if (text.length === 0) return 0;
	return text.split("\n").length;
}

function hasNul(text: string): boolean {
	return text.includes("\u0000");
}

function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
	const binary = atob(base64);
	const buffer = new ArrayBuffer(binary.length);
	const bytes = new Uint8Array(buffer);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

function readBlobAsDataUrl(blob: Blob): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result ?? ""));
		reader.onerror = () => reject(reader.error ?? new Error("Could not read file"));
		reader.readAsDataURL(blob);
	});
}

async function blobToBase64(blob: Blob): Promise<string> {
	const dataUrl = await readBlobAsDataUrl(blob);
	return dataUrl.split(",")[1] ?? "";
}

/** Downscale images larger than 2048 px before sending them to a provider. */
async function normalizeImageData(
	data: string,
	mimeType: string,
): Promise<{ data: string; mimeType: string }> {
	if (mimeType === "image/gif") return { data, mimeType };
	try {
		const blob = new Blob([base64ToBytes(data)], { type: mimeType });
		const bitmap = await createImageBitmap(blob);
		const maxEdge = Math.max(bitmap.width, bitmap.height);
		if (maxEdge <= 2048) {
			bitmap.close();
			return { data, mimeType };
		}
		const scale = 2048 / maxEdge;
		const canvas = document.createElement("canvas");
		canvas.width = Math.max(1, Math.round(bitmap.width * scale));
		canvas.height = Math.max(1, Math.round(bitmap.height * scale));
		const context = canvas.getContext("2d");
		if (!context) {
			bitmap.close();
			return { data, mimeType };
		}
		context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
		bitmap.close();
		const outputMime = mimeType === "image/png" ? "image/png" : "image/jpeg";
		const url = canvas.toDataURL(outputMime, 0.86);
		return { data: url.split(",")[1] ?? data, mimeType: outputMime };
	} catch {
		return { data, mimeType };
	}
}

function imageAttachment(
	id: string,
	name: string,
	mimeType: string,
	bytes: number,
	size: { width: number; height: number } | undefined,
	path?: string,
): ComposerAttachment {
	return {
		id,
		kind: "image",
		name,
		path,
		mimeType,
		bytes,
		...(size ? { width: size.width, height: size.height } : {}),
		status: "ready",
	};
}

function textAttachment(name: string, text: string, bytes: number, path?: string): ComposerAttachment {
	return {
		id: mintAttachmentId(),
		kind: "text",
		name,
		path,
		mimeType: "text/plain",
		bytes,
		text,
		lines: countLines(text),
		status: "ready",
	};
}

function fileAttachment(
	name: string,
	mimeType: string | undefined,
	bytes: number,
	path?: string,
): ComposerAttachment {
	return {
		id: mintAttachmentId(),
		kind: "file",
		name,
		path,
		mimeType,
		bytes,
		status: "ready",
	};
}

/**
 * A chip that paints immediately while its payload is being resolved. The
 * placeholder carries the id the composer will replace it under.
 */
export function preparingAttachment(
	name: string,
	kind: ComposerAttachmentKind,
	bytes = 0,
	path?: string,
): ComposerAttachment {
	return {
		id: mintAttachmentId(),
		kind,
		name,
		path,
		bytes,
		status: "preparing",
	};
}

/** Build a review-comment attachment card from a line comment. */
export function reviewCommentAttachment(comment: ReviewCommentPayload): ComposerAttachment {
	return {
		id: mintAttachmentId(),
		kind: "comment",
		name: `${comment.path}:${comment.line}`,
		bytes: 0,
		status: "ready",
		comment: { path: comment.path, line: comment.line, body: comment.body },
	};
}

/** Kind hint for a path before the bridge has reported its mime type. */
export function pathKindHint(path: string): ComposerAttachmentKind {
	const kind = getFileKind(path);
	if (kind === "image") return "image";
	if (isTextFile(kind)) return "text";
	return "file";
}

/** Load a native path through the desktop bridge. */
export async function attachmentFromPath(path: string): Promise<ComposerAttachment> {
	const name = attachmentName(path);
	const kind = getFileKind(path);
	const info = await fileInfo(path);

	if (kind === "image" && SUPPORTED_IMAGE_MIME.has(info.mimeType)) {
		if (info.size > MAX_IMAGE_BYTES) {
			throw new Error(`"${name}" is larger than ${formatAttachmentBytes(MAX_IMAGE_BYTES)}.`);
		}
		// Transient: the base64 and the decoded bytes are local to this call and
		// dropped before the record reaches composer state.
		const file = await readFileBase64(path);
		const mimeType = file.mimeType || info.mimeType;
		const payload = file.content;
		const bytes = base64ToBytes(payload);
		const size = await probeImage(bytes, mimeType);
		const thumbnail = await createThumbnail(bytes, mimeType);
		const id = mintAttachmentId();
		if (thumbnail) cacheThumbnail(id, thumbnail);
		return imageAttachment(id, name, mimeType, base64ByteLength(payload), size, path);
	}

	if (isTextFile(kind) && info.size <= MAX_TEXT_FILE_BYTES) {
		const text = await readTextFile(path);
		if (!hasNul(text)) {
			if (text.length <= MAX_INLINE_TEXT_CHARS) {
				return textAttachment(name, text, info.size, path);
			}
			return fileAttachment(name, info.mimeType, info.size, path);
		}
	}

	return fileAttachment(name, info.mimeType, info.size, path);
}

/**
 * Full-resolution data URL for a chip's lightbox and save action. Reads the
 * original once, on demand: the path for a native attachment, the retained
 * blob for a pasted/browser one. Never used to paint the 36px tile.
 */
export async function resolveAttachmentDataUrl(
	attachment: ComposerAttachment,
): Promise<string | undefined> {
	if (attachment.kind !== "image" || attachment.status === "failed") return undefined;
	const mimeType = attachment.mimeType ?? "image/png";
	if (attachment.path) {
		try {
			const file = await readFileBase64(attachment.path);
			return `data:${file.mimeType || mimeType};base64,${file.content}`;
		} catch {
			return undefined;
		}
	}
	const blob = attachmentBlobs.get(attachment.id);
	if (!blob) return undefined;
	try {
		return await readBlobAsDataUrl(blob);
	} catch {
		return undefined;
	}
}

export function hasAttachmentBlob(id: string): boolean {
	return attachmentBlobs.has(id);
}

export function releaseAttachmentBlob(id: string): void {
	attachmentBlobs.delete(id);
}

export function clearAttachmentBlobs(): void {
	attachmentBlobs.clear();
}

/** Load a browser `File` (paste, or a drop the native layer did not intercept). */
export async function attachmentFromFile(file: File): Promise<ComposerAttachment> {
	const kind = getFileKind(file.name);
	if (kind === "image" && SUPPORTED_IMAGE_MIME.has(file.type)) {
		if (file.size > MAX_IMAGE_BYTES) {
			throw new Error(`"${file.name}" is larger than ${formatAttachmentBytes(MAX_IMAGE_BYTES)}.`);
		}
		const size = await probeImage(file, file.type);
		const thumbnail = await createThumbnail(file, file.type);
		const attachment = imageAttachment(
			mintAttachmentId(),
			file.name,
			file.type,
			file.size,
			size,
		);
		attachmentBlobs.set(attachment.id, file);
		if (thumbnail) cacheThumbnail(attachment.id, thumbnail);
		return attachment;
	}

	if (isTextFile(kind) && file.size <= MAX_TEXT_FILE_BYTES) {
		const text = await file.text();
		if (!hasNul(text)) {
			if (text.length <= MAX_INLINE_TEXT_CHARS) {
				return textAttachment(file.name, text, file.size);
			}
			return fileAttachment(file.name, file.type || "text/plain", file.size);
		}
	}

	return fileAttachment(file.name, file.type || "application/octet-stream", file.size);
}

function escapeAttribute(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function fileReferenceBlock(attachment: ComposerAttachment, reason?: string): string {
	const label = attachment.path ?? attachment.name;
	const type = attachment.mimeType ?? "application/octet-stream";
	const note = reason
		? `${reason} It is available at the path above; use the read tool if you need its contents.`
		: attachment.path
			? "Use the read tool with this absolute path if you need its contents."
			: "The file was attached from the composer.";
	return `<file name="${escapeAttribute(label)}" type="${escapeAttribute(type)}" bytes="${attachment.bytes}">[${note}]</file>`;
}

interface ResolvedImagePayload {
	data: string;
	mimeType: string;
}

/** Read an image's bytes for this turn only. Never retained on the record. */
async function resolveImagePayload(
	attachment: ComposerAttachment,
): Promise<ResolvedImagePayload | undefined> {
	const mimeType = attachment.mimeType ?? "image/png";
	if (attachment.path) {
		try {
			const file = await readFileBase64(attachment.path);
			return { data: file.content, mimeType: file.mimeType || mimeType };
		} catch {
			return undefined;
		}
	}
	const blob = attachmentBlobs.get(attachment.id);
	if (!blob) return undefined;
	try {
		return { data: await blobToBase64(blob), mimeType: attachment.mimeType ?? blob.type };
	} catch {
		return undefined;
	}
}

/**
 * Build the prompt text and native image content for the next turn. Image
 * payloads are read here, at send time, and released when this resolves.
 * Inline text is bounded so a dropped 1 MB source file cannot swamp the
 * context.
 */
export async function buildAttachmentPrompt(
	text: string,
	attachments: ComposerAttachment[],
): Promise<{ text: string; images: ImageContent[] }> {
	const images: ImageContent[] = [];
	const blocks: string[] = [];
	let remainingInline = MAX_TOTAL_INLINE_TEXT_CHARS;

	for (const attachment of attachments) {
		const label = attachment.path ?? attachment.name;
		if (attachment.kind === "comment" && attachment.comment) {
			const { path, line, body } = attachment.comment;
			blocks.push(
				`<review_comment path="${escapeAttribute(path)}" line="${line}">\n${body}\n</review_comment>`,
			);
			continue;
		}
		if (attachment.kind === "image") {
			if (attachment.status === "failed") {
				blocks.push(fileReferenceBlock(attachment, "This image could not be read."));
				continue;
			}
			const payload = await resolveImagePayload(attachment);
			if (!payload) {
				blocks.push(fileReferenceBlock(attachment, "This image could not be read."));
				continue;
			}
			const normalized = await normalizeImageData(payload.data, payload.mimeType);
			if (attachment.width && attachment.height) {
				rememberImageSize(normalized.mimeType, normalized.data, attachment.bytes, {
					width: attachment.width,
					height: attachment.height,
				});
			}
			images.push({ type: "image", mimeType: normalized.mimeType, data: normalized.data });
			blocks.push(`<file name="${escapeAttribute(label)}" type="${escapeAttribute(normalized.mimeType)}"></file>`);
			continue;
		}
		if (attachment.kind === "text" && attachment.text !== undefined) {
			if (attachment.text.length <= remainingInline) {
				blocks.push(`<file name="${escapeAttribute(label)}">\n${attachment.text}\n</file>`);
				remainingInline -= attachment.text.length;
				continue;
			}
			blocks.push(fileReferenceBlock(attachment, "This file is too large to inline."));
			continue;
		}
		blocks.push(fileReferenceBlock(attachment));
	}

	const prompt = [blocks.join("\n"), text.trim()].filter(Boolean).join("\n\n");
	return { text: prompt, images };
}

/** Whether adding `candidate` would exceed the composer's attachment budget. */
export function attachmentBudgetError(
	existing: ComposerAttachment[],
	candidate: ComposerAttachment,
): string | null {
	if (existing.length >= MAX_COMPOSER_ATTACHMENTS) {
		return `At most ${MAX_COMPOSER_ATTACHMENTS} attachments are allowed per message.`;
	}
	if (
		candidate.kind !== "comment" &&
		existing.some((item) => item.path && item.path === candidate.path)
	) {
		return `"${candidate.name}" is already attached.`;
	}
	if (candidate.kind === "image") {
		const imageBytes =
			existing.reduce((sum, item) => sum + (item.kind === "image" ? item.bytes : 0), 0) +
			candidate.bytes;
		if (imageBytes > MAX_TOTAL_IMAGE_BYTES) {
			return `Images exceed the ${formatAttachmentBytes(MAX_TOTAL_IMAGE_BYTES)} message limit.`;
		}
	}
	return null;
}

function fileKindLabel(attachment: ComposerAttachment): string {
	if (attachment.mimeType && attachment.mimeType !== "application/octet-stream") {
		const subtype = attachment.mimeType.split("/")[1]?.split(";")[0];
		if (subtype && subtype !== "octet-stream") return subtype;
	}
	return getFileKind(attachment.path ?? attachment.name);
}

/**
 * Second line of an attachment chip, in the mono meta role: dimensions and
 * size for images, size and line count for inline text, file kind for path
 * references. Pending and failed chips speak for themselves.
 */
export function attachmentMetaLine(attachment: ComposerAttachment): string {
	if (attachment.status === "preparing") return "preparing";
	if (attachment.status === "failed") return "unavailable";
	if (attachment.kind === "comment" && attachment.comment) {
		return `line ${attachment.comment.line}`;
	}
	const size = formatAttachmentBytes(attachment.bytes);
	if (attachment.kind === "image") {
		const dimensions = formatDimensions(attachment.width, attachment.height);
		return [dimensions, size].filter(Boolean).join(" · ") || "image";
	}
	if (attachment.kind === "text") {
		const lines = attachment.lines !== undefined ? `${attachment.lines} lines` : undefined;
		return [size, lines].filter(Boolean).join(" · ");
	}
	return [fileKindLabel(attachment), size].filter(Boolean).join(" · ");
}
