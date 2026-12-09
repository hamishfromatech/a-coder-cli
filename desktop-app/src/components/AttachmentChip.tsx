import { useRef, useState } from "react";
import {
	File as FileIcon,
	FileText,
	FolderOpen,
	Image as ImageIcon,
} from "lucide-react";
import { Tip } from "./ui/Tip";
import { ImageLightbox, type ImageLightboxEntry } from "./markdown/ZoomableImage";
import {
	attachmentMetaLine,
	resolveAttachmentDataUrl,
	type ComposerAttachment,
} from "../lib/composer-attachments";
import { thumbnailFor } from "../lib/composer-thumbnails";
import { getFileKind } from "../lib/files";

/**
 * One composer attachment as a specimen label.
 *
 * The 36px tile is the primary action: an image opens the lightbox at full
 * resolution, everything else reveals the file. Reveal survives for images as
 * the secondary corner action, next to the remove bracket. Both corner actions
 * stay invisible and untabbable until the chip is hovered or focused.
 */
export function AttachmentChip({
	attachment,
	onRemove,
	onReveal,
	removeButtonRef,
}: {
	attachment: ComposerAttachment;
	onRemove: (attachment: ComposerAttachment) => void;
	onReveal: (attachment: ComposerAttachment) => void;
	removeButtonRef?: (node: HTMLButtonElement | null) => void;
}) {
	const kind = getFileKind(attachment.path ?? attachment.name);
	const FileTypeIcon =
		attachment.kind === "image"
			? ImageIcon
			: kind === "code" ||
				  kind === "markdown" ||
				  kind === "mermaid" ||
				  kind === "html" ||
				  kind === "csv" ||
				  kind === "svg"
				? FileText
				: FileIcon;
	const thumbnail = thumbnailFor(attachment.id);
	const status = attachment.status;
	const label = attachment.path ?? attachment.name;

	const thumbRef = useRef<HTMLButtonElement>(null);
	const [previewSrc, setPreviewSrc] = useState<string | null>(null);
	const [resolving, setResolving] = useState(false);

	const isImage = attachment.kind === "image";
	const previewable = isImage && status !== "failed";
	const canActivate = previewable || Boolean(attachment.path);

	const activate = async () => {
		if (!canActivate || resolving) return;
		if (!previewable) {
			onReveal(attachment);
			return;
		}
		// Read the original only now, on demand; the tile keeps the thumbnail.
		setResolving(true);
		try {
			const src = await resolveAttachmentDataUrl(attachment);
			if (src) setPreviewSrc(src);
			else if (attachment.path) onReveal(attachment);
		} finally {
			setResolving(false);
		}
	};

	const entries: ImageLightboxEntry[] = previewSrc
		? [{ src: previewSrc, zoomSrc: previewSrc, alt: attachment.name, name: attachment.name }]
		: [];

	return (
		<>
			<Tip
				placement="control"
				content={
					<span className="break-all">
						{label}
						{attachment.error ? ` — ${attachment.error}` : ""}
					</span>
				}
			>
				<div
					className={`group relative flex w-fit max-w-56 items-center gap-2 rounded-pi-sm border bg-pi-surface px-2 py-1.5 hover-paint hover:border-pi-accent/40 hover:bg-pi-surface-raised ${
						status === "failed" ? "border-pi-error/50" : "border-pi-border"
					}`}
				>
					<button
						ref={thumbRef}
						type="button"
						onClick={() => void activate()}
						disabled={!canActivate}
						tabIndex={canActivate ? 0 : -1}
						aria-label={
							previewable ? `Preview ${attachment.name}` : `Reveal ${attachment.name} in file manager`
						}
						className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-pi-xs border border-pi-border bg-pi-surface-raised focus-visible:shadow-focus focus-visible:outline-none disabled:cursor-default"
					>
						{thumbnail ? (
							<img
								src={thumbnail}
								alt=""
								draggable={false}
								className="h-full w-full object-cover"
							/>
						) : (
							<FileTypeIcon aria-hidden className="h-4 w-4 text-pi-text-muted" />
						)}
					</button>
					<div className="min-w-0 flex-1">
						<div className="truncate text-[12px] text-pi-text-secondary">{attachment.name}</div>
						<div
							className={`pi-meta mt-0.5 truncate ${
								status === "failed" ? "text-pi-error" : "text-pi-text-faint"
							}`}
						>
							{attachmentMetaLine(attachment)}
						</div>
					</div>
					{status !== "ready" && (
						<span
							aria-hidden
							className="pi-media-progress"
							data-state={status === "failed" ? "failed" : "pending"}
						/>
					)}
					{/* Corner actions: reveal (secondary) then the remove bracket. */}
					<div data-chip-actions className="invisible pointer-events-none absolute -right-px -top-px flex items-start gap-px opacity-0 group-hover:visible group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:visible group-focus-within:pointer-events-auto group-focus-within:opacity-100">
						{attachment.path && (
							<Tip content="Reveal in file manager" placement="control">
								<button
									type="button"
									onClick={() => onReveal(attachment)}
									aria-label={`Reveal ${attachment.name} in file manager`}
									className="flex h-[18px] w-[18px] items-center justify-center rounded-pi-xs text-pi-text-muted hover-paint hover:bg-pi-surface-overlay hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none"
								>
									<FolderOpen aria-hidden className="h-3 w-3" />
								</button>
							</Tip>
						)}
						<button
							ref={removeButtonRef}
							type="button"
							onClick={() => onRemove(attachment)}
							aria-label={`Remove ${attachment.name}`}
							className="relative flex h-[18px] w-[18px] items-center justify-center rounded-pi-xs hover-paint focus-visible:shadow-focus focus-visible:outline-none"
						>
							<span
								aria-hidden
								className="absolute right-[3px] top-0 h-[6px] w-px bg-pi-text-muted"
							/>
							<span
								aria-hidden
								className="absolute right-0 top-[3px] h-px w-[6px] bg-pi-text-muted"
							/>
						</button>
					</div>
				</div>
			</Tip>
			<ImageLightbox
				open={previewSrc !== null}
				entries={entries}
				startIndex={0}
				onClose={() => {
					setPreviewSrc(null);
					thumbRef.current?.focus();
				}}
			/>
		</>
	);
}
