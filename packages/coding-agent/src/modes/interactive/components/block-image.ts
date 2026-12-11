import { type Component, getCapabilities, getCellDimensions } from "@earendil-works/pi-tui";
import { type RawImage, renderImageBlocks } from "../../../utils/image-blocks.ts";
import { theme } from "../theme/theme.ts";

/** Inline image preview for terminals without Kitty or iTerm2 graphics. */
export class BlockImage implements Component {
	private readonly image: RawImage;
	private readonly maxWidthCells: number;
	private cachedWidth?: number;
	private cachedLines?: string[];

	constructor(image: RawImage, maxWidthCells: number) {
		this.image = image;
		this.maxWidthCells = Math.max(1, Math.floor(maxWidthCells));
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
			cellWidthPx: cells.widthPx,
			cellHeightPx: cells.heightPx,
			trueColor,
			background: toolBackground(),
		});
		this.cachedWidth = columns;
		return this.cachedLines;
	}
}

/** Use the card background for transparent pixels when the theme exposes RGB. */
function toolBackground(): [number, number, number] {
	const ansi = theme.getBgAnsi("toolPendingBg");
	const match = /\x1b\[48;2;(\d+);(\d+);(\d+)m/.exec(ansi);
	if (match) return [Number(match[1]), Number(match[2]), Number(match[3])];
	return [0, 0, 0];
}
