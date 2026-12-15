/**
 * Save an image from the transcript to disk at its original resolution.
 *
 * Tauri: ask for a path with the native save dialog, then write the decoded
 * bytes through the bridge. Browser/dev: fall back to an anchor download.
 *
 * Filename pattern: `a-coder-<slug>-<YYYYMMDD-HHmmss>.<ext>`, where `slug` is
 * the attachment name without its extension (or `image` for markdown images)
 * and `ext` comes from the mime type.
 */

import { save } from "@tauri-apps/plugin-dialog";
import { writeFileBase64 } from "./rpc";

const EXTENSIONS: Record<string, string> = {
	"image/png": "png",
	"image/jpeg": "jpg",
	"image/jpg": "jpg",
	"image/webp": "webp",
	"image/gif": "gif",
	"image/bmp": "bmp",
	"image/avif": "avif",
	"image/svg+xml": "svg",
};

export function dataUrlMime(src: string): string | undefined {
	const match = /^data:([^;,]+)[;,]/.exec(src);
	return match?.[1]?.toLowerCase();
}

export function imageExtension(src: string): string {
	const mime = dataUrlMime(src);
	if (mime && EXTENSIONS[mime]) return EXTENSIONS[mime];
	const path = src.split(/[?#]/)[0] ?? "";
	const match = /\.([a-z0-9]{2,5})$/i.exec(path);
	return match ? match[1].toLowerCase() : "png";
}

export function imageFileName(src: string, name?: string, now: Date = new Date()): string {
	const extension = imageExtension(src);
	const base = (name ?? "")
		.split(/[/\\]/)
		.pop()
		?.replace(/\.[^.]+$/, "")
		.replace(/[^a-z0-9._-]+/gi, "-")
		.replace(/^-+|-+$/g, "");
	const padding = (value: number) => String(value).padStart(2, "0");
	const stamp = `${now.getFullYear()}${padding(now.getMonth() + 1)}${padding(now.getDate())}-${padding(
		now.getHours(),
	)}${padding(now.getMinutes())}${padding(now.getSeconds())}`;
	return `a-coder-${base || "image"}-${stamp}.${extension}`;
}

export function dataUrlBase64(src: string): string {
	const comma = src.indexOf(",");
	return comma === -1 ? src : src.slice(comma + 1);
}

function anchorDownload(src: string, fileName: string): void {
	const anchor = document.createElement("a");
	anchor.href = src;
	anchor.download = fileName;
	anchor.rel = "noopener";
	document.body.appendChild(anchor);
	anchor.click();
	anchor.remove();
}

/**
 * Resolve and write `src` (a data URL) to `fileName`. Returns the chosen path
 * in Tauri, or the filename in the browser; null when the user cancels.
 */
export async function saveImageDataUrl(src: string, fileName: string): Promise<string | null> {
	if (!("__TAURI_INTERNALS__" in window)) {
		anchorDownload(src, fileName);
		return fileName;
	}
	const path = await save({ defaultPath: fileName });
	if (!path) return null;
	await writeFileBase64(path, dataUrlBase64(src));
	return path;
}
