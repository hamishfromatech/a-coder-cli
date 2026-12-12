import { type Component, getCapabilities, getCellDimensions } from "@earendil-works/pi-tui";
import { type RawImage, renderImageBlocks } from "../../../utils/image-blocks.ts";

/** Inline image preview for terminals without Kitty or iTerm2 graphics. */
export class BlockImage implements Component {
	private readonly image: RawImage;
	private readonly maxWidthCells: number;
	private readonly maxHeightCells: number;
	private readonly background: readonly [number, number, number];
	private cachedWidth?: number;
	private cachedLines?: string[];

	constructor(
		image: RawImage,
		maxWidthCells: number,
		maxHeightCells = 12,
		background: readonly [number, number, number] = [0, 0, 0],
	) {
		this.image = image;
		this.maxWidthCells = Math.max(1, Math.floor(maxWidthCells));
		this.maxHeightCells = Math.max(1, Math.floor(maxHeightCells));
		this.background = background;
	}

	invalidate(): void {
		this.cachedWidth = undefined;
		this.cachedLines = undefined;
	}

	render(width: number): string[] {
		const available = Math.max(1, width - 2);
		const columns = Math.min(available, this.maxWidthCells);
		if (this.cachedLines && this.cachedWidth === columns) return this.cachedLines;

		const caps = getCapabilities();
		const cells = getCellDimensions();
		const trueColor = caps.trueColor && process.env.TERM_PROGRAM !== "Apple_Terminal";
		this.cachedLines = renderImageBlocks(this.image, {
			maxWidthCells: columns,
			maxHeightCells: this.maxHeightCells,
			cellWidthPx: cells.widthPx,
			cellHeightPx: cells.heightPx,
			trueColor,
			background: this.background,
		});
		this.cachedWidth = columns;
		return this.cachedLines;
	}
}
