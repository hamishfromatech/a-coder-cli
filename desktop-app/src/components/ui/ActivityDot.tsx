/**
 * The one status dot.
 *
 * A fixed-size slot that always reserves its space, so a row never shifts when
 * its state changes; one dot while something is under way; nothing at all when
 * the subject is quiet. There is deliberately no idle ring — a quiet row draws
 * an empty slot and nothing else.
 *
 * Only the two "live" states breathe (`.pi-activity-dot`, one 2s opacity
 * breath). Everything else is still. Colours stay on our own palette: accent
 * for work in progress and for anything new, warning for "waiting on you",
 * success for "settled", error for "failed".
 */

export type ActivityDotState =
	/** Nothing drawn; the slot is still reserved. */
	| "idle"
	/** Work in progress — accent, breathing. */
	| "working"
	/** Waiting on the reader — warning, breathing. */
	| "waiting"
	/** Finished, nothing new — success, still. */
	| "settled"
	/** Something happened since the reader last looked — accent, still. */
	| "new"
	/** Broke — error, still. */
	| "failed"
	/** Informational, nothing to act on — faint, still. */
	| "quiet";

const DOT_CLASS: Record<ActivityDotState, string | null> = {
	idle: null,
	working: "bg-pi-accent pi-activity-dot",
	waiting: "bg-pi-warning pi-activity-dot",
	settled: "bg-pi-success",
	new: "bg-pi-accent",
	failed: "bg-pi-error",
	quiet: "bg-pi-text-faint",
};

const SIZE_CLASS = {
	xs: "size-1",
	sm: "size-1.5",
	md: "size-2",
} as const;

export type ActivityDotSize = keyof typeof SIZE_CLASS;

/**
 * `size` sets both the reserved slot and the dot, so the two never disagree.
 * `label` names the dot for assistive tech; without one the slot is decorative.
 */
export function ActivityDot({
	state = "idle",
	size = "sm",
	label,
	className,
}: {
	state?: ActivityDotState;
	size?: ActivityDotSize;
	label?: string;
	className?: string;
}) {
	const dot = DOT_CLASS[state];
	return (
		<span
			className={`inline-flex shrink-0 items-center justify-center ${SIZE_CLASS[size]}${className ? ` ${className}` : ""}`}
			{...(label === undefined ? { "aria-hidden": true } : { "aria-label": label })}
		>
			{dot && <span className={`size-full rounded-full ${dot}`} />}
		</span>
	);
}