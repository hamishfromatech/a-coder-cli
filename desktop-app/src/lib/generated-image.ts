/**
 * Generated-image tools: recognising them, and reading the aspect hint from
 * their arguments so a pending frame can be reserved before the image exists.
 *
 * No aspect is invented: when the call carries none, the placeholder uses the
 * frame default and omits the ratio from its caption.
 */

const IMAGE_GENERATION_TOOL = /(generate|create|make|render|draw)[_-]?(an[_-]?)?image|image[_-]?(gen|generation|create|render)|text[_-]?to[_-]?image|comfy|flux|diffusion|imagen|dall-?e|stable[_-]?diffusion|stable-diffusion/i;

export function isImageGenerationTool(name: string | undefined): boolean {
	return typeof name === "string" && IMAGE_GENERATION_TOOL.test(name);
}

export interface AspectHint {
	aspect: number;
	/** `16:9` when the ratio came from a named hint. */
	label?: string;
}

function ratioFromString(value: string): AspectHint | undefined {
	const match = /^\s*(\d+(?:\.\d+)?)\s*[:x/]\s*(\d+(?:\.\d+)?)\s*$/i.exec(value);
	if (!match) return undefined;
	const width = Number(match[1]);
	const height = Number(match[2]);
	if (!(width > 0 && height > 0)) return undefined;
	return { aspect: width / height, label: `${width}:${height}` };
}

/** Read `aspect_ratio` / `aspectRatio` / `ratio` / `size` / `width`+`height`. */
export function imageAspectHint(args: Record<string, unknown> | undefined): AspectHint | undefined {
	if (!args) return undefined;
	for (const key of ["aspect_ratio", "aspectRatio", "ratio"]) {
		const value = args[key];
		if (typeof value === "string") {
			const hint = ratioFromString(value);
			if (hint) return hint;
		}
	}
	const size = args.size;
	if (typeof size === "string") {
		const hint = ratioFromString(size);
		if (hint) return hint;
	}
	const width = args.width;
	const height = args.height;
	if (typeof width === "number" && typeof height === "number" && width > 0 && height > 0) {
		return { aspect: width / height, label: `${width}:${height}` };
	}
	return undefined;
}
