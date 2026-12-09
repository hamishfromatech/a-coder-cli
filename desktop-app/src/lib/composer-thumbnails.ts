/**
 * Composer thumbnails: a bounded in-memory cache of downscaled previews for
 * attached images.
 *
 * The composer keeps no base64 payload in React state. A chip paints its 72 px
 * preview from this cache by attachment id, and the full-resolution bytes are
 * read from disk again only when the prompt is built.
 *
 * There is no native downscale call in the desktop bridge (`file_info` and
 * `read_file_base64` only), so previews are decoded and downscaled in the
 * renderer with `createImageBitmap` + a canvas. Where that is unavailable
 * (jsdom, an unsupported codec) the chip falls back to its kind icon.
 */

export const THUMBNAIL_MAX_EDGE = 72;
const MAX_THUMBNAILS = 16;

const thumbnails = new Map<string, string>();

export interface ImageProbe {
	width: number;
	height: number;
}

type ImageSource = Blob | Uint8Array<ArrayBuffer>;

function toBlob(source: ImageSource, mimeType: string): Blob {
	return source instanceof Blob ? source : new Blob([source], { type: mimeType });
}

async function decode(source: ImageSource, mimeType: string): Promise<ImageBitmap | undefined> {
	if (typeof createImageBitmap !== "function") return undefined;
	try {
		return await createImageBitmap(toBlob(source, mimeType));
	} catch {
		return undefined;
	}
}

/** Natural dimensions of an image, or undefined when it cannot be decoded. */
export async function probeImage(
	source: ImageSource,
	mimeType: string,
): Promise<ImageProbe | undefined> {
	const bitmap = await decode(source, mimeType);
	if (!bitmap) return undefined;
	const size = { width: bitmap.width, height: bitmap.height };
	bitmap.close();
	return size;
}

function createCanvas(width: number, height: number): OffscreenCanvas | HTMLCanvasElement | undefined {
	if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(width, height);
	if (typeof document !== "undefined") {
		const canvas = document.createElement("canvas");
		canvas.width = width;
		canvas.height = height;
		return canvas;
	}
	return undefined;
}

function blobToDataUrl(blob: Blob): Promise<string | undefined> {
	if (typeof FileReader === "function") {
		return new Promise((resolve) => {
			const reader = new FileReader();
			reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : undefined);
			reader.onerror = () => resolve(undefined);
			reader.readAsDataURL(blob);
		});
	}
	return Promise.resolve(undefined);
}

async function encodeCanvas(
	canvas: OffscreenCanvas | HTMLCanvasElement,
): Promise<string | undefined> {
	if ("convertToBlob" in canvas) {
		try {
			const blob = await canvas.convertToBlob({ type: "image/webp", quality: 0.82 });
			return await blobToDataUrl(blob);
		} catch {
			return undefined;
		}
	}
	try {
		const url = canvas.toDataURL("image/webp", 0.82);
		return url && url !== "data:," ? url : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Decode `source` once and encode a preview no larger than `maxEdge` on its
 * longest edge. Returns a small data URL, never the original bytes.
 */
export async function createThumbnail(
	source: ImageSource,
	mimeType: string,
	maxEdge = THUMBNAIL_MAX_EDGE,
): Promise<string | undefined> {
	const bitmap = await decode(source, mimeType);
	if (!bitmap) return undefined;
	try {
		const edge = Math.max(bitmap.width, bitmap.height);
		if (edge <= 0) return undefined;
		const scale = Math.min(1, maxEdge / edge);
		const width = Math.max(1, Math.round(bitmap.width * scale));
		const height = Math.max(1, Math.round(bitmap.height * scale));
		const canvas = createCanvas(width, height);
		if (!canvas) return undefined;
		const context = canvas.getContext("2d") as
			| CanvasRenderingContext2D
			| OffscreenCanvasRenderingContext2D
			| null;
		if (!context) return undefined;
		context.drawImage(bitmap, 0, 0, width, height);
		return await encodeCanvas(canvas);
	} finally {
		bitmap.close();
	}
}

/** Store (at most) one preview per attachment id. */
export function cacheThumbnail(id: string, dataUrl: string): void {
	thumbnails.delete(id);
	thumbnails.set(id, dataUrl);
	while (thumbnails.size > MAX_THUMBNAILS) {
		const oldest = thumbnails.keys().next().value;
		if (oldest === undefined) break;
		thumbnails.delete(oldest);
	}
}

export function thumbnailFor(id: string): string | undefined {
	return thumbnails.get(id);
}

/** Drop an attachment's preview when the chip is removed or sent. */
export function evictThumbnail(id: string): void {
	thumbnails.delete(id);
}

export function clearThumbnails(): void {
	thumbnails.clear();
}

export function cachedThumbnailCount(): number {
	return thumbnails.size;
}

/** Transcript inline previews paint at a bounded edge; the lightbox keeps the original. */
export const TRANSCRIPT_PREVIEW_MAX_EDGE = 720;

export function dataUrlBytes(dataUrl: string): { mimeType: string; bytes: Uint8Array<ArrayBuffer> } | undefined {
	const match = /^data:([^;,]+)[^,]*,(.*)$/s.exec(dataUrl);
	if (!match) return undefined;
	const mimeType = match[1];
	try {
		const binary = atob(match[2]);
		const buffer = new ArrayBuffer(binary.length);
		const bytes = new Uint8Array(buffer);
		for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
		return { mimeType, bytes };
	} catch {
		return undefined;
	}
}

/** Downscale a data URL for inline paint. Undefined when decoding is unavailable. */
export async function downscaleDataUrl(
	dataUrl: string,
	maxEdge = TRANSCRIPT_PREVIEW_MAX_EDGE,
): Promise<string | undefined> {
	if (!dataUrl.startsWith("data:")) return undefined;
	const decoded = dataUrlBytes(dataUrl);
	if (!decoded) return undefined;
	return createThumbnail(decoded.bytes, decoded.mimeType, maxEdge);
}
