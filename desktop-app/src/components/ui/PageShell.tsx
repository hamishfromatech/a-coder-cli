import type { ReactNode } from "react";
import { ArrowLeft, X } from "lucide-react";
import { cn } from "../../lib/cn";
import { IconButton } from "./Button";

/**
 * Full-surface page shell for app destinations rendered in the main column
 * (Memory, Changelog, Sessions, Teams, Command Center). Pages are not modals:
 * no backdrop, no floating card — the surface replaces the column and the
 * header carries the only exit control.
 */
export function PageShell({
	eyebrow,
	title,
	description,
	onClose,
	back = false,
	closeLabel,
	actions,
	children,
	bodyClassName,
	innerClassName,
	scroll = true,
}: {
	eyebrow?: string;
	title: string;
	description?: string;
	onClose?: () => void;
	/** Show a back arrow instead of a close × in the header. */
	back?: boolean;
	closeLabel?: string;
	actions?: ReactNode;
	children: ReactNode;
	bodyClassName?: string;
	innerClassName?: string;
	/** When false the body is a non-scrolling flex column (children manage scroll). */
	scroll?: boolean;
}) {
	return (
		<div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-pi-bg text-pi-text">
			<header className="flex shrink-0 items-start justify-between gap-6 border-b border-pi-border px-8 pb-5 pt-6">
				<div className="min-w-0">
					{eyebrow && <div className="pi-eyebrow mb-2 text-pi-text-faint">{eyebrow}</div>}
					<h1 className="font-serif text-[32px] font-semibold leading-none tracking-tight text-pi-text">
						{title}
					</h1>
					{description && (
						<p className="mt-2.5 max-w-xl text-xs leading-relaxed text-pi-text-muted">
							{description}
						</p>
					)}
				</div>
				<div className="flex shrink-0 items-center gap-2">
					{actions}
					{onClose && (
						<IconButton
							variant="ghost"
							size="md"
							icon={back ? ArrowLeft : X}
							onClick={onClose}
							aria-label={closeLabel ?? (back ? "Back" : "Close")}
						/>
					)}
				</div>
			</header>
			<div
				className={cn(
					"min-h-0 flex-1",
					scroll ? "overflow-y-auto" : "flex flex-col overflow-hidden",
					bodyClassName ?? "px-8 py-6",
				)}
			>
				<div className={cn("mx-auto flex w-full flex-col", innerClassName ?? "max-w-3xl")}>
					{children}
				</div>
			</div>
		</div>
	);
}
