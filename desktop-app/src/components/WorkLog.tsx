import { useEffect, useMemo, useState } from "react";
import { ChevronRight } from "lucide-react";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import type { AssistantTimelineItem } from "../lib/reasoning";
import { formatReasoningDuration } from "../lib/reasoning";
import { useSessionStore } from "../stores/session-store";
import { useSessionViewStore } from "../stores/session-view-store";
import type { UiRequest } from "../stores/session-store";
import { ReasoningRow } from "./ReasoningRow";
import { RichToolCall } from "./tool-renderers";
import { artifactPathFromToolCall } from "../lib/artifacts.ts";

/**
 * One disclosure for a turn's work.
 *
 * While the agent runs, the log is open and its header counts up
 * ("Working · 6s"); when the turn settles it folds to a single quiet line
 * ("Worked for 6s") that the reader can reopen. A row the reader opened stays
 * open across the streaming row becoming the committed one (keyed in the
 * session view store), and reopening is remembered per session.
 *
 * Tool rows here use the compact `row` variant: no per-row card, no rail — the
 * fold itself is the grouping.
 */
export function WorkLog({
	items,
	toolResults,
	messageTimestamp,
	live,
	rowKeyPrefix,
	approvalToolCallId,
	approvalRequest,
}: {
	items: AssistantTimelineItem[];
	toolResults: Map<string, ToolResultMessage>;
	messageTimestamp: number;
	live: boolean;
	rowKeyPrefix: string;
	approvalToolCallId?: string;
	approvalRequest?: UiRequest;
}) {
	const sessionFile = useSessionStore((s) => s.sessionFile);
	const rowKey = `${rowKeyPrefix}:work`;
	// `undefined` means no explicit toggle yet, so the default (open while live or
	// while an approval is pending) still applies. A closed row records an empty
	// array for the session, which is a real override.
	const stored = useSessionViewStore((s) => {
		if (!sessionFile) return undefined;
		const rows = s.expanded[sessionFile];
		if (!rows) return undefined;
		return rows.includes(rowKey);
	});
	const [localOpen, setLocalOpen] = useState<boolean | undefined>(undefined);
	const override = sessionFile ? stored : localOpen;
	// A pending approval must never hide behind the fold.
	const hasApproval = items.some(
		(item) => item.kind === "tool" && item.toolCall.id === approvalToolCallId,
	);
	// Nor should a finished artifact. The whole point of writing a page or a clip is to look at it,
	// and a folded row leaves the transcript reporting work it cannot show. Only counts once the
	// result exists: a call still running has nothing to look at yet.
	const hasArtifact = items.some((item) => {
		if (item.kind !== "tool" || !item.toolCall.id) return false;
		if (!toolResults.has(item.toolCall.id)) return false;
		return artifactPathFromToolCall(item.toolCall.name, item.toolCall.arguments) !== null;
	});
	const open = override ?? (live || hasApproval || hasArtifact);

	const now = useNow(live);

	// Turn duration: from the assistant row's own start to the last tool result.
	// Older transcripts carry no result timestamps; the header then omits time.
	const durationMs = useMemo(() => {
		let end: number | undefined;
		for (const item of items) {
			if (item.kind !== "tool" || !item.toolCall.id) continue;
			const result = toolResults.get(item.toolCall.id);
			if (typeof result?.timestamp === "number") {
				end = Math.max(end ?? 0, result.timestamp);
			}
		}
		if (live) return Math.max(0, now - messageTimestamp);
		if (end === undefined) return undefined;
		return Math.max(0, end - messageTimestamp);
	}, [items, toolResults, messageTimestamp, live, now]);

	const label = live
		? durationMs !== undefined && durationMs >= 1000
			? `Working · ${formatReasoningDuration(durationMs)}`
			: "Working"
		: durationMs !== undefined && durationMs >= 1000
			? `Worked for ${formatReasoningDuration(durationMs)}`
			: "Worked";

	const toggle = () => {
		const next = !open;
		if (sessionFile) useSessionViewStore.getState().setToolExpanded(sessionFile, rowKey, next);
		else setLocalOpen(next);
	};

	return (
		<div className="min-w-0" data-work-log={rowKey}>
			<button
				type="button"
				onClick={toggle}
				aria-expanded={open}
				className="group/work -mx-1.5 flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-left hover-paint hover:bg-pi-surface-raised/40 focus-visible:shadow-focus focus-visible:outline-none"
			>
				<span className="pi-meta shrink-0 text-pi-text-muted hover-paint group-hover/work:text-pi-text group-focus-visible/work:text-pi-text">
					{label}
				</span>
				<ChevronRight
					aria-hidden
					className={`h-3 w-3 shrink-0 text-pi-text-faint transition-transform duration-[var(--pi-motion-base)] ${
						open ? "rotate-90" : ""
					}`}
				/>
				{live && <span className="pi-dot h-1 w-1 shrink-0 rounded-full bg-pi-accent" />}
			</button>
			{open && (
				<div className="mt-0.5 flex min-w-0 flex-col gap-0.5 pb-0.5">
					{items.map((item) =>
						item.kind === "reasoning" ? (
							<ReasoningRow
								key={item.key}
								part={item.part}
								live={live && item.part.completedAt === undefined}
								rowKey={`${rowKeyPrefix}:${item.key}`}
							/>
						) : item.kind === "tool" ? (
							<RichToolCall
								key={item.key}
								variant="row"
								toolCall={item.toolCall}
								result={item.toolCall.id ? toolResults.get(item.toolCall.id) : undefined}
								approvalRequest={
									approvalToolCallId && item.toolCall.id === approvalToolCallId
										? approvalRequest
										: undefined
								}
							/>
						) : null,
					)}
				</div>
			)}
		</div>
	);
}

/** One clock tick per second, only while something is live. */
function useNow(active: boolean): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!active) return;
		setNow(Date.now());
		const id = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(id);
	}, [active]);
	return now;
}
