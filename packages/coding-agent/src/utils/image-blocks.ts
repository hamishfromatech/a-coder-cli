import { applyExifOrientation } from "./exif-orientation.ts";
import { loadPhoton } from "./photon.ts";

/** Decoded pixels in RGBA order. */
export interface RawImage {
	width: number;
	height: number;
	pixels: Uint8Array;
}

export interface RenderImageBlocksOptions {
	/** Maximum number of terminal columns to use. */
	maxWidthCells: number;
	/** Maximum number of terminal rows to use. Defaults to 12. */
	maxHeightCells?: number;
	/** Terminal cell width in pixels, from the TUI. Defaults to 9. */
	cellWidthPx?: number;
	/** Terminal cell height in pixels, from the TUI. Defaults to 18. */
	cellHeightPx?: number;
	/** Use 24-bit ANSI colours instead of the xterm 256-colour cube. */
	trueColor?: boolean;
	/** Colour used for transparent pixels. Defaults to black. */
	background?: readonly [number, number, number];
}

const DEFAULT_MAX_ROWS = 12;
const MIN_COLUMNS = 1;

/**
 * Decode an image to raw RGBA pixels for the block-art fallback.
 * Returns null when Photon is unavailable or the image cannot be decoded.
 */
export async function decodeImageForBlocks(base64Data: string, _mimeType: string): Promise<RawImage | null> {
	const photon = await loadPhoton();
	if (!photon) return null;

	const bytes = new Uint8Array(Buffer.from(base64Data, "base64"));
	let raw: ReturnType<typeof photon.PhotonImage.new_from_byteslice> | undefined;
	let image: ReturnType<typeof photon.PhotonImage.new_from_byteslice> | undefined;
	let preview: ReturnType<typeof photon.PhotonImage.new_from_byteslice> | undefined;
	try {
		raw = photon.PhotonImage.new_from_byteslice(bytes);
		image = applyExifOrientation(photon, raw, bytes);
		let width = image.get_width();
		let height = image.get_height();
		if (width <= 0 || height <= 0) return null;

		// Block art needs at most a few samples per terminal cell. Keep the
		// decoded preview small so a long session does not retain full-size
		// RGBA buffers for every image in the transcript.
		const maxDimension = 160;
		if (width > maxDimension || height > maxDimension) {
			const scale = Math.min(maxDimension / width, maxDimension / height);
			width = Math.max(1, Math.round(width * scale));
			height = Math.max(1, Math.round(height * scale));
			preview = photon.resize(image, width, height, photon.SamplingFilter.Lanczos3);
		}
		const source = preview ?? image;
		return { width, height, pixels: new Uint8Array(source.get_raw_pixels()) };
	} catch {
		// Unsupported format or corrupt image: keep the text fallback.
		return null;
	} finally {
		if (preview && preview !== image) preview.free();
		if (image && image !== raw) image.free();
		raw?.free();
	}
}

/**
 * Render an image as coloured upper-half blocks. Each character carries two
 * vertically stacked pixels (foreground = top, background = bottom), which
 * gives every terminal a low-resolution preview without a graphics protocol.
 */
export function renderImageBlocks(image: RawImage, options: RenderImageBlocksOptions): string[] {
	const { width, height, pixels } = image;
	if (width <= 0 || height <= 0) return [];

	const cellWidth = options.cellWidthPx && options.cellWidthPx > 0 ? options.cellWidthPx : 9;
	const cellHeight = options.cellHeightPx && options.cellHeightPx > 0 ? options.cellHeightPx : 18;
	const cellRatio = cellWidth / cellHeight;
	const maxWidth = Math.max(1, Math.floor(options.maxWidthCells));
	const maxRows = Math.max(1, Math.floor(options.maxHeightCells ?? DEFAULT_MAX_ROWS));

	let columns = Math.max(MIN_COLUMNS, Math.min(maxWidth, 80));
	let rows = Math.max(1, Math.round((columns * cellRatio * height) / width));
	if (rows > maxRows) {
		rows = maxRows;
		columns = Math.max(MIN_COLUMNS, Math.round((rows * width) / (cellRatio * height)));
	}
	columns = Math.max(1, Math.min(columns, maxWidth));

	const background = options.background ?? ([0, 0, 0] as const);
	const trueColor = options.trueColor ?? true;
	const channels = Math.max(3, Math.round(pixels.length / (width * height)));
	const lines: string[] = [];

	for (let row = 0; row < rows; row++) {
		let line = "";
		for (let column = 0; column < columns; column++) {
			const x = Math.min(width - 1, Math.floor(((column + 0.5) * width) / columns));
			const topY = Math.min(height - 1, Math.floor(((row * 2 + 0.5) * height) / (rows * 2)));
			const bottomY = Math.min(height - 1, Math.floor(((row * 2 + 1.5) * height) / (rows * 2)));
			const top = colorAt(pixels, width, x, topY, channels, background);
			const bottom = colorAt(pixels, width, x, bottomY, channels, background);
			line += `${foreground(top, trueColor)}${backgroundCode(bottom, trueColor)}▀`;
		}
		lines.push(`${line}\x1b[0m`);
	}

	return lines;
}

function colorAt(
	pixels: Uint8Array,
	width: number,
	x: number,
	y: number,
	channels: number,
	background: readonly [number, number, number],
): readonly [number, number, number] {
	const offset = (y * width + x) * channels;
	const alpha = channels >= 4 ? pixels[offset + 3] / 255 : 1;
	const blend = (value: number, fallback: number) => Math.round(value * alpha + fallback * (1 - alpha));
	return [
		blend(pixels[offset] ?? 0, background[0]),
		blend(pixels[offset + 1] ?? 0, background[1]),
		blend(pixels[offset + 2] ?? 0, background[2]),
	];
}

function foreground(color: readonly [number, number, number], trueColor: boolean): string {
	return trueColor ? `\x1b[38;2;${color[0]};${color[1]};${color[2]}m` : `\x1b[38;5;${toXterm256(color)}m`;
}

function backgroundCode(color: readonly [number, number, number], trueColor: boolean): string {
	return trueColor ? `\x1b[48;2;${color[0]};${color[1]};${color[2]}m` : `\x1b[48;5;${toXterm256(color)}m`;
}

function toXterm256(color: readonly [number, number, number]): number {
	const scale = (value: number) => Math.max(0, Math.min(5, Math.round((value / 255) * 5)));
	return 16 + 36 * scale(color[0]) + 6 * scale(color[1]) + scale(color[2]);
}
