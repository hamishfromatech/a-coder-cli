import { AlertCircle, Check, Loader2 } from "lucide-react";
import { useCallback, useState } from "react";
import { platformSessionId } from "../lib/platform-chat";
import { platformCancelCompaction, platformCompact } from "../lib/platform-server";
import { useSessionStore } from "../stores/session-store";
import { useSettingsStore } from "../stores/settings-store";
import { toast } from "../stores/toast-store";

type CompactTone = "success" | "warning" | "error";

interface CompactStatus {
	readonly tone: CompactTone;
	readonly text: string;
}

/**
 * One-word compaction control for the active platform session, sitting in the
 * breadcrumb line above the composer. It is deliberately not a dialog: click,
 * a spinner replaces the label, and the worker's answer is echoed inline
 * (and toasted) so the chat never has to open a panel to compact itself.
 */
export function PlatformCompactAction() {
	const platformMode = useSettingsStore((state) => state.platformChat);
	const isStreaming = useSessionStore((state) => state.isStreaming);
	const [compacting, setCompacting] = useState(false);
	const [status, setStatus] = useState<CompactStatus | null>(null);

	const compact = useCallback(async () => {
		if (compacting) return;
		setCompacting(true);
		setStatus(null);
		try {
			const result = await platformCompact(platformSessionId());
			const text = result.status.trim() === "" ? "completed" : result.status.trim();
			if (text === "unsupported") {
				setStatus({ tone: "warning", text });
				toast.warning("Compaction unavailable", "This platform session worker cannot compact yet.");
			} else {
				setStatus({ tone: "success", text });
				toast.success("Context compacted", text);
			}
		} catch (error) {
			const text = error instanceof Error ? error.message : String(error);
			setStatus({ tone: "error", text });
			toast.error("Compaction failed", text);
		} finally {
			setCompacting(false);
		}
	}, [compacting]);

	const cancel = useCallback(async () => {
		try {
			await platformCancelCompaction(platformSessionId());
		} catch {
			// The pending compact call settles with the aborted status and reports it inline.
		}
	}, []);

	// Platform chat off means the engine owns compaction: stay invisible rather
	// than offer a control that would hit the wrong backend.
	if (!platformMode) return null;

	const blocked = compacting || isStreaming;
	const icon =
		status === null ? null : status.tone === "success" ? (
			<Check className="h-3 w-3 shrink-0 text-pi-success" aria-hidden />
		) : status.tone === "warning" ? (
			<AlertCircle className="h-3 w-3 shrink-0 text-pi-warning" aria-hidden />
		) : (
			<AlertCircle className="h-3 w-3 shrink-0 text-pi-error" aria-hidden />
		);

	return (
		<span className="flex min-w-0 items-center gap-1.5">
			<button
				type="button"
				onClick={() => void compact()}
				disabled={blocked}
				title={
					isStreaming
						? "Compact after this turn finishes"
						: "Compact this platform session's context"
				}
				aria-label="Compact platform session context"
				className="flex shrink-0 items-center gap-1 rounded px-1 py-0.5 font-medium text-pi-text-muted transition-hover hover:bg-pi-surface-raised hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-pi-text-muted"
			>
				{compacting && <Loader2 className="h-3 w-3 shrink-0 animate-spin text-pi-accent" aria-hidden />}
				{compacting ? "compacting" : "compact"}
			</button>
			{compacting && (
				<button
					type="button"
					onClick={() => void cancel()}
					title="Cancel the running compaction"
					aria-label="Cancel platform session compaction"
					className="flex shrink-0 items-center rounded px-1 py-0.5 font-medium text-pi-text-muted transition-hover hover:bg-pi-surface-raised hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none"
				>
					cancel
				</button>
			)}
			{status !== null && (
				<span
					className={`flex min-w-0 items-center gap-1 ${
						status.tone === "error" ? "text-pi-error" : "text-pi-text-muted"
					}`}
					role="status"
					title={status.text}
				>
					{icon}
					<span className="truncate">{status.text}</span>
				</span>
			)}
		</span>
	);
}
