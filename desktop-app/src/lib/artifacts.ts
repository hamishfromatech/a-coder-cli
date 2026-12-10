/**
 * Which files an agent writes are worth *showing*, rather than just reporting.
 *
 * Writing `src/app.tsx` produces a diff card and nothing else; writing `index.html`, a rendered
 * PNG, or an MP4 produces something the author wants to look at. Those are the ones that open the
 * preview pane and render inline in the chat.
 *
 * Deliberately narrower than `canPreview`: Markdown and Mermaid are documents, and a README write
 * popping a pane over the conversation would be noise. The preview still renders them when opened
 * by hand.
 */

import { getFileKind, type FileKind } from "./files.ts";

/** Kinds that justify interrupting the conversation. */
const ARTIFACT_KINDS: ReadonlySet<FileKind> = new Set([
	"html",
	"svg",
	"image",
	"audio",
	"video",
	"pdf",
	"csv",
]);

/** Tools whose arguments name a file they write. */
export const ARTIFACT_WRITING_TOOLS: ReadonlySet<string> = new Set(["write", "edit", "multiedit"]);

/** The kind to show for `path`, or null when it is not worth showing. */
export function artifactKindOfPath(path: string | undefined | null): FileKind | null {
	if (!path) return null;
	const kind = getFileKind(path);
	return ARTIFACT_KINDS.has(kind) ? kind : null;
}

/** Is this a file the agent should open a preview for after writing it? */
export function isArtifactPath(path: string | undefined | null): boolean {
	return artifactKindOfPath(path) !== null;
}

/**
 * The file a tool call wrote, if it is one worth showing.
 *
 * Tool paths are relative to the session cwd or absolute; this normalises both to something the
 * caller can join with a project path. Returns null for anything that is not an artifact, so a
 * caller can never accidentally preview a source file.
 */
export function artifactPathFromToolCall(
	toolName: string,
	args: Record<string, unknown> | undefined,
): string | null {
	if (!ARTIFACT_WRITING_TOOLS.has(toolName)) return null;
	const path = args?.path;
	return typeof path === "string" && isArtifactPath(path) ? path : null;
}

/**
 * Join a tool-supplied path to the session cwd.
 *
 * Absolute paths pass through untouched — a tool may write outside the workspace, and rewriting
 * those would point the viewer at a file that does not exist.
 */
export function absoluteArtifactPath(cwd: string | null | undefined, path: string): string {
	if (!path) return path;
	const absolute = path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path);
	if (absolute || !cwd) return path;
	// Both separators are accepted on input; the cwd's own style is used on output.
	const separator = cwd.includes("\\") && !cwd.includes("/") ? "\\" : "/";
	return cwd.replace(/[\\/]+$/, "") + separator + path.replace(/^[\\/]+/, "");
}

/**
 * Workspace-relative form of an absolute path, for the preview pane.
 *
 * `ArtifactViewer` joins its own project path, so handing it an absolute path would produce
 * `/workspace//workspace/file.png`. Returns null when the file is outside the workspace, in which
 * case the pane cannot show it and the caller should fall back to the inline card only.
 */
export function workspaceRelativePath(cwd: string | null | undefined, absolute: string): string | null {
	if (!cwd) return null;
	const normalize = (value: string): string => value.replace(/\\/g, "/").replace(/\/+$/, "");
	const base = normalize(cwd);
	const target = normalize(absolute);
	if (target === base) return null;
	if (!target.startsWith(`${base}/`)) return null;
	return target.slice(base.length + 1);
}
