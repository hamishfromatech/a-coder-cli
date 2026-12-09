/**
 * Transcript image frames: reserve the exact box from the image's intrinsic
 * size before its bytes arrive, cap it at one place, and never upscale.
 *
 * The cap mirrors the `--image-preview-height` / `--image-preview-max-width`
 * tokens in `index.css`; component styles also read those tokens so a theme can
 * move the cap without touching call sites.
 */

export interface ImageFrameCap {
	maxWidthPx: number;
	maxHeightPx: number;
}

/** Must match `--image-preview-max-width` / `--image-preview-height`. */
export const IMAGE_FRAME_CAP: ImageFrameCap = { maxWidthPx: 544, maxHeightPx: 416 };

export interface ImageFrame {
	width: number;
	height: number;
	aspect: number;
}

function validSize(width?: number, height?: number): boolean {
	return Number.isFinite(width) && Number.isFinite(height) && (width ?? 0) > 0 && (height ?? 0) > 0;
}

/**
 * Fit a known intrinsic size into the cap without upscaling. A 9:16 photo is
 * capped by the frame height; a 16:9 photo is capped by the frame width.
 */
export function fitImageFrame(
	width?: number,
	height?: number,
	cap: ImageFrameCap = IMAGE_FRAME_CAP,
): ImageFrame | undefined {
	if (!validSize(width, height)) return undefined;
	const w = width as number;
	const h = height as number;
	const scale = Math.min(1, cap.maxWidthPx / w, cap.maxHeightPx / h);
	return {
		width: Math.round(w * scale),
		height: Math.round(h * scale),
		aspect: w / h,
	};
}

/**
 * Frame for a ratio hint without an intrinsic size (a generated image that has
 * not arrived yet). The height is the cap; the width follows the ratio.
 */
export function fitAspectFrame(aspect: number, cap: ImageFrameCap = IMAGE_FRAME_CAP): ImageFrame {
	const ratio = Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9;
	const width = Math.round(Math.min(cap.maxWidthPx, cap.maxHeightPx * ratio));
	const height = Math.round(width / ratio);
	return { width, height, aspect: ratio };
}

/** `1024×768` — the mono dimension signal on chips and captions. */
export function formatDimensions(width?: number, height?: number): string | undefined {
	if (!validSize(width, height)) return undefined;
	return `${Math.round(width as number)}×${Math.round(height as number)}`;
}
