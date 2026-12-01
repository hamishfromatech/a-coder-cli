import { Children, cloneElement, isValidElement, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";

/** Chain of thought.
 *
 *  One vertical rail runs through the steps; each step is a row whose leading
 *  marker swaps to a chevron on hover and rotates while open. Body content
 *  hangs to the right of the rail, never inside a card. This is the shape the
 *  thinking blocks use, and tool calls adopt it too so a turn reads as one
 *  reasoning trace instead of a stack of bordered panels. */
export function Chain({ children }: { children: ReactNode }) {
	const items = Children.toArray(children);
	return (
		<div className="flex flex-col">
			{items.map((child, index) =>
				isValidElement(child)
					? cloneElement(child as React.ReactElement<{ isLast?: boolean }>, {
							isLast: index === items.length - 1,
						})
					: child,
			)}
		</div>
	);
}

export function ChainStep({
	icon,
	label,
	open,
	onToggle,
	children,
	isLast = false,
	meta,
}: {
	icon?: ReactNode;
	label: ReactNode;
	open: boolean;
	onToggle: () => void;
	children?: ReactNode;
	isLast?: boolean;
	/** Right-aligned, appears on hover or while open. */
	meta?: ReactNode;
}) {
	return (
		<div className="group/cot">
			<div className="flex items-start gap-2">
				<button
					type="button"
					onClick={onToggle}
					aria-expanded={open}
					className="flex min-w-0 flex-1 items-start gap-2 py-1 text-left focus-visible:outline-none"
				>
					<span className="relative mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center">
						{icon ? (
							<span
								className={`flex items-center justify-center transition-opacity ${
									open ? "opacity-0" : "opacity-100 group-hover/cot:opacity-0"
								}`}
							>
								{icon}
							</span>
						) : (
							<span
								className={`h-1.5 w-1.5 rounded-full bg-pi-text-faint transition-opacity ${
									open ? "opacity-0" : "opacity-100 group-hover/cot:opacity-0"
								}`}
							/>
						)}
						<ChevronRight
							aria-hidden
							className={`absolute h-3 w-3 text-pi-text-muted transition-all ${
								open
									? "rotate-90 opacity-100"
									: "opacity-0 group-hover/cot:opacity-100 group-focus-within/cot:opacity-100"
							}`}
						/>
					</span>
					<span className="min-w-0 flex-1 text-xs leading-5 text-pi-text-muted transition-colors group-hover/cot:text-pi-text">
						{label}
					</span>
					{meta && (
						<span
							className={`shrink-0 text-3xs text-pi-text-faint transition-opacity ${
								open ? "opacity-100" : "opacity-0 group-hover/cot:opacity-100"
							}`}
						>
							{meta}
						</span>
					)}
				</button>
			</div>

			<div className="grid grid-cols-[1px_minmax(0,1fr)] gap-x-3">
				<div className={`ml-[7px] w-px bg-pi-border ${isLast && !open ? "hidden" : ""}`} />
				<div className="min-w-0">
					{open && children ? <div className="py-1.5 pr-1">{children}</div> : null}
					{!isLast && <div className="h-2" />}
				</div>
			</div>
		</div>
	);
}
