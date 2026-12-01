import { useEffect, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import { useSessionStore } from "../stores/session-store";
import { useSessionViewStore } from "../stores/session-view-store";
import {
	reasoningLabel,
	reasoningText,
	shouldRenderReasoning,
	type ReasoningPart,
} from "../lib/reasoning";

/** Distance from the bottom of a live preview that still counts as "following
 *  the newest tokens". Any further up and the reader is re-reading, so the
 *  preview stops pinning until they return to the bottom. */
const PREVIEW_RELOCK_THRESHOLD_PX = 24;

/**
 * One disclosure row per reasoning block, interleaved with the prose and tool
 * rows it sits between. The row is deliberately quiet: no card, no fill, one
 * line of tertiary text, and a caret that only appears on hover, focus or
 * while open. It carries no copy control — thinking text is not a deliverable.
 *
 * A live block is open and follows new tokens until the reader scrolls up.
 * A finished block settles collapsed unless the user toggled it in this
 * session; that toggle lives in the session view store so it survives the
 * streaming row becoming a committed one.
 */
export function ReasoningRow({
	part,
	live,
	rowKey,
}: {
	part: ReasoningPart;
	live: boolean;
	rowKey: string;
}) {
	const sessionFile = useSessionStore((s) => s.sessionFile);
	const stored = useSessionViewStore((s) =>
		sessionFile ? s.reasoningExpanded[sessionFile]?.[rowKey] : undefined,
	);
	// Fallback for a transcript with no session identity (preview renders).
	const [localOverride, setLocalOverride] = useState<boolean | undefined>(undefined);
	const override = sessionFile ? stored : localOverride;
	const open = override ?? live;

	const label = reasoningLabel(part, live);
	const body = reasoningText(part);
	const hidden = part.redacted === true;

	const bodyRef = useRef<HTMLDivElement>(null);
	const [following, setFollowing] = useState(true);

	useEffect(() => {
		if (!live || !open || !following) return;
		const el = bodyRef.current;
		if (!el) return;
		el.scrollTop = el.scrollHeight;
	}, [body, live, open, following]);

	const onScroll = () => {
		const el = bodyRef.current;
		if (!el) return;
		setFollowing(el.scrollHeight - el.scrollTop - el.clientHeight < PREVIEW_RELOCK_THRESHOLD_PX);
	};

	const toggle = () => {
		const next = !open;
		if (sessionFile) useSessionViewStore.getState().setReasoningExpanded(sessionFile, rowKey, next);
		else setLocalOverride(next);
	};

	if (!shouldRenderReasoning(part)) return null;

	// A redacted block has nothing to disclose: one quiet line that names the
	// cause, no caret and no body (and therefore no copy control).
	if (hidden) {
		return (
			<div
				className="flex min-w-0 flex-col text-2xs text-pi-text-faint"
				data-reasoning-row={rowKey}
			>
				<span className="max-w-fit truncate py-1.5 pl-2 pr-1.5">{label}</span>
			</div>
		);
	}

	return (
		<div className="group/think flex min-w-0 flex-col" data-reasoning-row={rowKey}>
			<button
				type="button"
				aria-expanded={open}
				onClick={toggle}
				className="flex min-w-0 max-w-fit items-center gap-1.5 rounded-md py-1.5 pl-2 pr-1.5 text-left text-2xs text-pi-text-faint transition-hover hover:bg-pi-surface-overlay/60 hover:text-pi-text focus-visible:bg-pi-surface-overlay/60 focus-visible:text-pi-text focus-visible:shadow-focus focus-visible:outline-none"
			>
				<span className="truncate">{label}</span>
				<span
					aria-hidden
					className={`flex h-4 shrink-0 items-center justify-center transition-opacity duration-150 ${
						open
							? "opacity-80"
							: "opacity-0 group-hover/think:opacity-80 group-has-[:focus-visible]/think:opacity-80"
					}`}
				>
					<ChevronRight
						className={`h-3 w-3 transition-transform duration-150 ${open ? "rotate-90" : ""}`}
					/>
				</span>
			</button>
			{open && (
				<div
					ref={bodyRef}
					onScroll={onScroll}
					className={`mt-0.5 w-full min-w-0 overflow-y-auto pb-1.5 pl-2 pr-2 font-mono text-2xs leading-relaxed text-pi-text-muted ${
						live ? "max-h-40" : ""
					}`}
				>
					<p className="m-0 whitespace-pre-wrap">{body}</p>
				</div>
			)}
		</div>
	);
}
