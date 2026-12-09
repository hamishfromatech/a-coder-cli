import {
	createContext,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
	type ComponentProps,
	type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Maximize2, Minus, Plus, RotateCcw, X } from "lucide-react";
import { cn } from "../../lib/cn";
import { fitImageFrame } from "../../lib/image-frame";
import { imageFileName, saveImageDataUrl } from "../../lib/image-save";
import { toast } from "../../stores/toast-store";

/**
 * An image resting on the page: the frame is reserved from the intrinsic size
 * the moment it is known (so the transcript never reflows), it never upscales,
 * and it opens a lightbox that paints the original at full resolution.
 */

export interface ImageLightboxEntry {
	src: string;
	zoomSrc: string;
	alt?: string;
	name?: string;
}

interface ImageGroupEntry extends ImageLightboxEntry {
	id: string;
}

interface ImageGroup {
	register(entry: Omit<ImageGroupEntry, "id">): { id: string; unregister: () => void };
	list: () => ImageGroupEntry[];
}

const ImageGroupContext = createContext<ImageGroup | null>(null);

/**
 * One lightbox group per message: arrow keys move between the images of the
 * message the reader opened. Markdown and attachment images under the same
 * provider share the group.
 */
export function ImageLightboxGroup({ children }: { children: ReactNode }) {
	const group = useMemo<ImageGroup>(() => {
		const entries: ImageGroupEntry[] = [];
		let nextId = 1;
		return {
			register(entry) {
				const id = `image-${nextId++}`;
				entries.push({ ...entry, id });
				return {
					id,
					unregister: () => {
						const index = entries.findIndex((item) => item.id === id);
						if (index !== -1) entries.splice(index, 1);
					},
				};
			},
			list: () => [...entries],
		};
	}, []);
	return <ImageGroupContext.Provider value={group}>{children}</ImageGroupContext.Provider>;
}

function numeric(value: string | number | undefined): number | undefined {
	if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : undefined;
	if (typeof value === "string") {
		const parsed = Number(value);
		return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
	}
	return undefined;
}

export interface ZoomableImageProps extends Omit<ComponentProps<"img">, "src" | "width" | "height"> {
	src: string;
	/** Original-resolution source for the lightbox and the save action. */
	zoomSrc?: string;
	/** Intrinsic size; reserves the frame before the bytes paint. */
	width?: number | string;
	height?: number | string;
	/** Name used for the saved file (usually the attachment's file name). */
	fileName?: string;
	frameClassName?: string;
}

function ZoomableImageImpl({
	src,
	zoomSrc,
	width,
	height,
	alt,
	fileName,
	className,
	frameClassName,
	...props
}: ZoomableImageProps) {
	const group = useContext(ImageGroupContext);
	const [open, setOpen] = useState(false);
	const [entries, setEntries] = useState<ImageGroupEntry[]>([]);
	const [startIndex, setStartIndex] = useState(0);
	const openerRef = useRef<HTMLButtonElement>(null);
	const resolvedZoomSrc = zoomSrc ?? src;

	const frame = fitImageFrame(numeric(width), numeric(height));

	useEffect(() => {
		if (!group) return;
		const registration = group.register({
			src,
			zoomSrc: resolvedZoomSrc,
			alt: typeof alt === "string" ? alt : undefined,
			name: fileName,
		});
		return registration.unregister;
	}, [group, src, resolvedZoomSrc, alt, fileName]);

	const openLightbox = () => {
		const list = group?.list() ?? [];
		const index = list.findIndex((entry) => entry.src === src && entry.zoomSrc === resolvedZoomSrc);
		setEntries(list.length > 0 ? list : [{ id: "single", src, zoomSrc: resolvedZoomSrc, alt, name: fileName }]);
		setStartIndex(index === -1 ? 0 : index);
		setOpen(true);
	};

	return (
		<>
			<div
				className={cn("group/image relative max-w-full w-fit", frameClassName)}
				style={
					frame
						? {
								width: frame.width,
								height: frame.height,
								maxWidth: "var(--image-preview-max-width)",
								maxHeight: "var(--image-preview-height)",
							}
						: undefined
				}
			>
				<button
					ref={openerRef}
					type="button"
					onClick={openLightbox}
					aria-label={typeof alt === "string" && alt ? `Open image: ${alt}` : "Open image"}
					className="flex h-full w-full cursor-zoom-in items-start justify-start overflow-hidden rounded-pi-sm focus-visible:shadow-focus focus-visible:outline-none"
				>
					<img
						alt={alt ?? ""}
						className={cn(
							"pi-image-rest m-0 block rounded-pi-sm object-scale-down",
							frame ? "h-full w-full" : "h-auto max-h-[var(--image-preview-height)] w-auto max-w-full",
							className,
						)}
						draggable={false}
						loading="lazy"
						src={src}
						{...props}
					/>
				</button>
				<div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between gap-2 p-1.5 opacity-0 transition-opacity group-hover/image:opacity-100 group-focus-within/image:opacity-100">
					{frame ? (
						<span className="pi-meta rounded-pi-xs bg-pi-bg/70 px-1 py-0.5 text-pi-text-muted">
							{frame.width}×{frame.height}
						</span>
					) : (
						<span />
					)}
					<span className="flex h-5 w-5 items-center justify-center rounded-pi-xs bg-pi-bg/70 text-pi-text-muted">
						<Maximize2 className="h-3 w-3" />
					</span>
				</div>
			</div>
			<ImageLightbox
				open={open}
				entries={entries}
				startIndex={startIndex}
				onClose={() => {
					setOpen(false);
					openerRef.current?.focus();
				}}
			/>
		</>
	);
}

/**
 * Controlled lightbox. `ZoomableImage` opens it from the transcript; composer
 * chips open it directly with their full-resolution original. One lightbox, two
 * entry points — do not fork it.
 */
export function ImageLightbox({
	open,
	entries,
	startIndex = 0,
	onClose,
}: {
	open: boolean;
	entries: ImageLightboxEntry[];
	startIndex?: number;
	onClose: () => void;
}) {
	if (!open || entries.length === 0) return null;
	return createPortal(<Lightbox entries={entries} startIndex={startIndex} onClose={onClose} />, document.body);
}

function Lightbox({
	entries,
	startIndex,
	onClose,
}: {
	entries: ImageLightboxEntry[];
	startIndex: number;
	onClose: () => void;
}) {
	const [index, setIndex] = useState(startIndex);
	const [scale, setScale] = useState(1);
	const [saving, setSaving] = useState(false);
	const entry = entries[index] ?? entries[0];

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			switch (event.key) {
				case "Escape":
					event.preventDefault();
					onClose();
					return;
				case "+":
				case "=":
					event.preventDefault();
					setScale((value) => Math.min(8, Number((value * 1.5).toFixed(2))));
					return;
				case "-":
				case "_":
					event.preventDefault();
					setScale((value) => Math.max(1, Number((value / 1.5).toFixed(2))));
					return;
				case "0":
					event.preventDefault();
					setScale(1);
					return;
				case "ArrowRight":
					if (entries.length < 2) return;
					event.preventDefault();
					setScale(1);
					setIndex((value) => (value + 1) % entries.length);
					return;
				case "ArrowLeft":
					if (entries.length < 2) return;
					event.preventDefault();
					setScale(1);
					setIndex((value) => (value - 1 + entries.length) % entries.length);
					return;
				default:
					return;
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [entries.length, onClose]);

	const onSave = async () => {
		if (!entry || saving) return;
		setSaving(true);
		try {
			const path = await saveImageDataUrl(entry.zoomSrc, imageFileName(entry.zoomSrc, entry.name));
			if (path) toast.success("Image saved", path);
		} catch (error) {
			toast.error("Could not save image", error instanceof Error ? error.message : String(error));
		} finally {
			setSaving(false);
		}
	};

	if (!entry) return null;
	// Only inline data has bytes this surface can write back; a remote or
	// relative markdown image has nothing to decode here.
	const canSave = entry.zoomSrc.startsWith("data:");

	return (
		<div
			role="dialog"
			aria-modal="true"
			aria-label="Image preview"
			className="fixed inset-0 z-zoom flex flex-col bg-black/90"
			onClick={onClose}
		>
			<div
				className="flex items-center justify-between gap-3 px-3 py-2"
				onClick={(event) => event.stopPropagation()}
			>
				<span className="pi-meta text-pi-text-muted">
					{entries.length > 1 ? `${index + 1} / ${entries.length}` : "image"}
					{scale > 1 ? ` · ${Math.round(scale * 100)}%` : ""}
				</span>
				<div className="flex items-center gap-1">
					<LightboxButton label="Zoom out" onClick={() => setScale((v) => Math.max(1, Number((v / 1.5).toFixed(2))))}>
						<Minus className="h-4 w-4" />
					</LightboxButton>
					<LightboxButton label="Reset zoom" onClick={() => setScale(1)}>
						<RotateCcw className="h-4 w-4" />
					</LightboxButton>
					<LightboxButton label="Zoom in" onClick={() => setScale((v) => Math.min(8, Number((v * 1.5).toFixed(2))))}>
						<Plus className="h-4 w-4" />
					</LightboxButton>
					<LightboxButton label="Save original" onClick={() => void onSave()} disabled={saving} hidden={!canSave}>
						<span className="pi-meta">save</span>
					</LightboxButton>
					<LightboxButton label="Close" onClick={onClose}>
						<X className="h-4 w-4" />
					</LightboxButton>
				</div>
			</div>
			<div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden p-4">
				<img
					src={entry.zoomSrc}
					alt={entry.alt ?? "Image"}
					draggable={false}
					onClick={(event) => event.stopPropagation()}
					className="max-h-full max-w-full origin-center object-contain transition-transform duration-150"
					style={{ transform: `scale(${scale})` }}
				/>
			</div>
		</div>
	);
}

function LightboxButton({
	label,
	onClick,
	disabled,
	hidden,
	children,
}: {
	label: string;
	onClick: () => void;
	disabled?: boolean;
	hidden?: boolean;
	children: ReactNode;
}) {
	if (hidden) return null;
	return (
		<button
			type="button"
			aria-label={label}
			title={label}
			disabled={disabled}
			onClick={onClick}
			className="flex h-7 min-w-7 items-center justify-center rounded-pi-sm border border-pi-border bg-pi-surface/80 px-1.5 text-pi-text-secondary transition-colors hover:border-pi-accent/40 hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none disabled:opacity-50"
		>
			{children}
		</button>
	);
}

/** Kept as a named export: the markdown component map keys off it. */
export function ZoomableImage(props: ZoomableImageProps) {
	return <ZoomableImageImpl {...props} />;
}
