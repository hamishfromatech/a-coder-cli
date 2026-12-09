/**
 * Intrinsic sizes for images seen in the transcript.
 *
 * The engine records image blocks as base64 (live) or as attachment refs
 * (`{ id, mimeType, bytes }`, history) and carries no dimensions. The composer
 * knows each image's size when it sends it; this bounded registry hands that
 * size to the transcript so the frame is reserved before the bytes paint.
 *
 * Keys are content-derived, never the payload itself: a data key from the
 * base64 envelope, plus a byte-count key that covers history refs.
 */

export interface ImageSize {
	width: number;
	height: number;
}

const MAX_ENTRIES = 64;
const sizes = new Map<string, ImageSize>();

/** Base64 length → decoded byte count (same accounting as the composer). */
export function base64ByteLength(base64: string): number {
	const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
	return Math.floor((base64.length * 3) / 4) - padding;
}

function dataKey(mimeType: string, data: string): string {
	return `d|${mimeType}|${data.length}|${data.slice(0, 32)}|${data.slice(-32)}`;
}

function bytesKey(mimeType: string, bytes: number): string {
	return `b|${mimeType}|${bytes}`;
}

function remember(key: string, size: ImageSize): void {
	sizes.delete(key);
	sizes.set(key, size);
	while (sizes.size > MAX_ENTRIES) {
		const oldest = sizes.keys().next().value;
		if (oldest === undefined) break;
		sizes.delete(oldest);
	}
}

/** Record an image's size under both its data key and its byte-count key. */
export function rememberImageSize(
	mimeType: string,
	data: string | undefined,
	bytes: number | undefined,
	size: ImageSize,
): void {
	if (!(size.width > 0 && size.height > 0)) return;
	if (data) {
		remember(dataKey(mimeType, data), size);
		remember(bytesKey(mimeType, base64ByteLength(data)), size);
	}
	if (bytes && bytes > 0) remember(bytesKey(mimeType, bytes), size);
}

export function knownImageSize(ref: {
	mimeType?: string;
	data?: string;
	bytes?: number;
}): ImageSize | undefined {
	const mimeType = ref.mimeType ?? "image/png";
	if (ref.data) {
		const hit = sizes.get(dataKey(mimeType, ref.data));
		if (hit) return hit;
	}
	if (ref.bytes && ref.bytes > 0) return sizes.get(bytesKey(mimeType, ref.bytes));
	return undefined;
}

export function clearImageSizes(): void {
	sizes.clear();
}
