/**
 * Media an agent produced, shown in the transcript.
 *
 * A `write` of `site/index.html` or a rendered `chart.png` produces a file the author wants to look
 * at, and a diff card cannot show any of it. This renders the artifact inline so the conversation
 * carries the result, with a button to open the same file in the preview pane at full size.
 *
 * Streaming is done by the Tauri asset protocol (`convertFileSrc`) rather than reading the bytes:
 * video seeks with Range requests and a 500 MB clip never becomes a base64 string in the renderer.
 */

import { convertFileSrc } from "@tauri-apps/api/core";
import { ExternalLink, Film, Music, FileText } from "lucide-react";
import type { ReactNode } from "react";

import type { FileKind } from "../../lib/files";

interface Props {
	/** Absolute path on disk. */
	path: string;
	kind: FileKind;
	/** Opens the preview pane; omitted when the file is outside the workspace. */
	onOpen?: () => void;
}

/** Sandbox flags match the preview pane: scripts and forms run, but the frame gets no origin of
 *  its own, so it cannot reach the app. CDN assets stay blocked — the pane says the same. */
const HTML_SANDBOX = "allow-scripts allow-forms allow-popups allow-modals allow-downloads";

export function ArtifactInline({ path, kind, onOpen }: Props): ReactNode {
	const url = convertFileSrc(path);

	const header = (icon: ReactNode, label: string) => (
		<div className="flex items-center justify-between gap-2 border-b border-pi-border/50 px-2 py-1">
			<span className="flex min-w-0 items-center gap-1.5 text-3xs text-pi-text-faint">
				{icon}
				<span className="truncate font-mono">{label}</span>
			</span>
			{onOpen && (
				<button
					type="button"
					onClick={onOpen}
					className="flex shrink-0 items-center gap-1 rounded-pi-sm px-1.5 py-0.5 text-3xs text-pi-text-muted transition-hover hover:bg-pi-surface-raised hover:text-pi-text"
				>
					<ExternalLink className="h-3 w-3" />
					Preview
				</button>
			)}
		</div>
	);

	const fileName = path.split(/[/\\]/).pop() ?? path;

	if (kind === "image" || kind === "svg") {
		return (
			<div className="mx-1 my-1 overflow-hidden rounded-pi-md border border-pi-border/60">
				{header(null, fileName)}
				<img
					src={url}
					alt={fileName}
					// Checkerboard behind transparency, so a transparent PNG is visible on a light theme.
					className="max-h-72 w-full bg-[repeating-conic-gradient(#0001_0%_25%,transparent_0%_50%)] bg-[length:16px_16px] object-contain"
				/>
			</div>
		);
	}

	if (kind === "video") {
		return (
			<div className="mx-1 my-1 overflow-hidden rounded-pi-md border border-pi-border/60">
				{header(<Film className="h-3 w-3" />, fileName)}
				{/* biome-ignore lint/a11y/useMediaCaption: generated clips have no caption track. */}
				<video src={url} controls preload="metadata" className="max-h-72 w-full bg-black" />
			</div>
		);
	}

	if (kind === "audio") {
		return (
			<div className="mx-1 my-1 overflow-hidden rounded-pi-md border border-pi-border/60">
				{header(<Music className="h-3 w-3" />, fileName)}
				<audio src={url} controls preload="metadata" className="w-full px-2 py-1.5" />
			</div>
		);
	}

	if (kind === "html") {
		return (
			<div className="mx-1 my-1 overflow-hidden rounded-pi-md border border-pi-border/60">
				{header(null, fileName)}
				<iframe
					src={url}
					title={fileName}
					sandbox={HTML_SANDBOX}
					// Short by design: enough to see the design landed, not enough to push the
					// conversation off screen. The pane is one click away for the full page.
					className="h-48 w-full border-0 bg-white"
				/>
			</div>
		);
	}

	// PDF and CSV get no inline player: the first is a viewer, the second is a table that would be
	// unreadable squeezed into the transcript. The row is a link to the pane.
	return (
		<div className="mx-1 my-1 overflow-hidden rounded-pi-md border border-pi-border/60">
			{header(<FileText className="h-3 w-3" />, fileName)}
			<div className="px-2 py-1.5 text-3xs text-pi-text-muted">
				{onOpen ? "Worth a proper look — open the preview." : "Written outside the workspace."}
			</div>
		</div>
	);
}
