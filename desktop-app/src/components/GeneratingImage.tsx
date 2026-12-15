import { useEffect, useRef, useState } from "react";
import { cn } from "../lib/cn";
import { fitAspectFrame } from "../lib/image-frame";

/**
 * A generated image that has not arrived yet. The frame is reserved from the
 * tool's aspect hint, so the transcript never reflows when the bytes land; the
 * placeholder only fills it.
 *
 * The content is a mono bar-ladder: rows of short vertical ticks, accented on
 * the leading edge, lighting in sequence. It reads as activity, not as progress
 * we do not have. Under reduced motion the ladder is static.
 *
 * Cost: CSS animation only, no per-frame React state. The sequence pauses while
 * the window is hidden or the frame is off-screen.
 */

const ROWS = 5;
const TICKS_PER_ROW = 26;

export interface GeneratingImageProps {
	/** Ratio from the tool call's aspect hint; defaults to 16:9. */
	aspect?: number;
	/** `16:9` label from the hint; omitted from the caption when unavailable. */
	ratioLabel?: string;
	className?: string;
}

export function GeneratingImage({ aspect, ratioLabel, className }: GeneratingImageProps) {
	const frame = fitAspectFrame(aspect ?? 16 / 9);
	const ref = useRef<HTMLDivElement>(null);
	const [paused, setPaused] = useState(false);

	useEffect(() => {
		const element = ref.current;
		const update = () => {
			const visible = document.visibilityState !== "hidden";
			const onScreen = element ? element.dataset.onscreen === "true" : true;
			setPaused(!visible || !onScreen);
		};
		const observer =
			element && typeof IntersectionObserver === "function"
				? new IntersectionObserver((entries) => {
						const entry = entries[0];
						if (element) element.dataset.onscreen = entry?.isIntersecting ? "true" : "false";
						update();
					})
				: undefined;
		observer?.observe(element!);
		document.addEventListener("visibilitychange", update);
		update();
		return () => {
			observer?.disconnect();
			document.removeEventListener("visibilitychange", update);
		};
	}, []);

	return (
		<div
			ref={ref}
			role="status"
			aria-live="polite"
			aria-label={`Generating image${ratioLabel ? ` ${ratioLabel}` : ""}`}
			className={cn(
				"relative overflow-hidden rounded-pi-sm border border-pi-border bg-pi-surface-raised",
				className,
			)}
			style={{ width: frame.width, height: frame.height }}
		>
			<div aria-hidden className={`pi-gen-ladder${paused ? " is-paused" : ""}`}>
				{Array.from({ length: ROWS }, (_, row) => {
					const ticks = TICKS_PER_ROW - (row % 3) * 4;
					return (
						<div
							key={row}
							className="pi-gen-row"
							style={{ "--row": row } as React.CSSProperties}
						>
							{Array.from({ length: ticks }, (_, tick) => (
								<span key={tick} className="pi-gen-tick" />
							))}
						</div>
					);
				})}
			</div>
			<div className="absolute inset-x-0 bottom-0 flex items-center gap-2 px-2 pb-1.5">
				<span className="pi-meta text-pi-text-muted">
					generating{ratioLabel ? ` · ${ratioLabel}` : ""}
				</span>
			</div>
		</div>
	);
}
