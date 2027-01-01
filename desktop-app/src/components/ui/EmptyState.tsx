import type { ComponentType, ReactNode } from "react";
import { cn } from "../../lib/cn";

export interface EmptyStateProps {
	/** Optional leading glyph. Never drawn in the `inline` form. */
	icon?: ComponentType<{ className?: string }>;
	/** The one sentence. Guidance for what puts something here belongs in it. */
	message: ReactNode;
	/** Optional control: under the sentence in the block form, beside it inline. */
	action?: ReactNode;
	/**
	 * Draw as an ordinary row of the list it stands in for — the height and the
	 * text position of the rows around it, muted, no card outline, no icon.
	 * Use it in dense panels, where a centred block would be the loudest thing
	 * on the screen.
	 */
	inline?: boolean;
	className?: string;
}

/**
 * The one empty state.
 *
 * An optional icon, one sentence, an optional action — nothing else. Every
 * "there is nothing here" in the app is worded the same way and drawn the same
 * way, so a reader learns the shape once: `Nothing here yet.` for a list that
 * has never had anything, `No matches.` for a list a filter has emptied.
 *
 * Shape adapted from Void (MIT, Glass Devtools, Inc.).
 */
export function EmptyState({ icon: Icon, message, action, inline = false, className }: EmptyStateProps) {
	if (inline) {
		return (
			<div className={cn("flex min-h-7 items-center gap-2 px-3.5 text-2xs text-pi-text-muted", className)}>
				<p className="min-w-0 leading-relaxed">{message}</p>
				{action}
			</div>
		);
	}
	return (
		<div className={cn("flex flex-col items-center gap-2 px-6 py-10 text-center", className)}>
			{Icon && <Icon className="h-5 w-5 text-pi-text-faint" aria-hidden />}
			<p className="max-w-xs text-2xs leading-relaxed text-pi-text-muted">{message}</p>
			{action}
		</div>
	);
}