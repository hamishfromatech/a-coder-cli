import { useState } from "react";
import { ChevronDown, Clock3, CornerDownLeft, Send, X, Zap } from "lucide-react";
import { useSessionStore } from "../stores/session-store";
import { removeQueued, followUp as followUpRpc, prompt as promptRpc, steer as steerRpc } from "../lib/rpc";
import { toast } from "../stores/toast-store";
import { cn } from "../lib/cn";

export interface QueuePanelProps {
	/** Called when the user clicks a queued item to restore it into the composer.
	 * The item is removed from the queue first so it is not delivered twice. */
	onSend?: (text: string) => void;
}

interface QueueItem {
	text: string;
	kind: "steering" | "followUp";
	index: number;
}

// Queued steering/follow-up messages — same Hermes-style collapsible card as
// the TaskPanel (task graph) and RuntimePanel (sub-agents / background
// terminals), mounted in the same composer column above the composer.
export function QueuePanel({ onSend }: QueuePanelProps) {
	const steering = useSessionStore((s) => s.steering);
	const followUp = useSessionStore((s) => s.followUp);
	const [collapsed, setCollapsed] = useState(false);

	const items = [
		...steering.map((text, index) => ({ text, kind: "steering" as const, index })),
		...followUp.map((text, index) => ({ text, kind: "followUp" as const, index })),
	];

	if (items.length === 0) return null;

	const removeItem = async (item: QueueItem) => {
		try {
			const res = await removeQueued(item.kind, item.index);
			if (!res.removed) {
				toast.warning("Message may still be queued", "The engine reported nothing was removed");
			}
		} catch (e) {
			toast.error("Failed to remove queued message", e instanceof Error ? e.message : String(e));
		}
	};

	/** Send-now: pull the item out of the queue and deliver it immediately —
	 * steer while the session is running, a plain prompt otherwise (steering
	 * messages never drain while the agent is idle). Follow-ups do the same;
	 * they differ only in intent, not mechanics. */
	const sendNow = async (item: QueueItem) => {
		const { isStreaming } = useSessionStore.getState();
		try {
			const res = await removeQueued(item.kind, item.index);
			if (!res.removed) {
				toast.warning("Message may still be queued", "The engine reported nothing was removed");
			}
			if (isStreaming) {
				if (item.kind === "steering") await steerRpc(item.text);
				else await followUpRpc(item.text);
			} else {
				await promptRpc(item.text);
			}
			toast.success("Message sent");
		} catch (e) {
			toast.error("Failed to send queued message", e instanceof Error ? e.message : String(e));
		}
	};

	const restoreItem = async (item: QueueItem) => {
		// Remove from the queue first: restoring into the composer is meant for
		// edit-then-send, and leaving the item queued would deliver it twice.
		try {
			const res = await removeQueued(item.kind, item.index);
			if (!res.removed) {
				toast.warning("Message may still be queued", "The engine reported nothing was removed");
			}
		} catch (e) {
			toast.error("Failed to remove queued message", e instanceof Error ? e.message : String(e));
		}
		onSend?.(item.text);
	};

	return (
		<div className="chat-column pb-1.5">
			<div className="flex items-center gap-1.5 px-1.5 pb-1">
				<Clock3 className="h-3 w-3 shrink-0 text-pi-text-faint" aria-hidden />
				<span className="font-mono text-4xs uppercase tracking-[0.16em] text-pi-text-faint">
					Queued · {items.length}
				</span>
				<span className="pi-dot h-1 w-1 rounded-full bg-pi-accent" aria-hidden />
				<button
					type="button"
					onClick={() => setCollapsed((v) => !v)}
					aria-label={collapsed ? "Show queued messages" : "Hide queued messages"}
					aria-expanded={!collapsed}
					className="ml-auto flex h-5 w-5 items-center justify-center rounded-pi-sm text-pi-text-faint transition-hover hover:bg-pi-surface-raised hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none"
				>
					<ChevronDown
						className={cn(
							"h-3 w-3 transition-smooth",
							collapsed && "-rotate-90",
						)}
					/>
				</button>
			</div>

			{!collapsed && (
				<div className="flex flex-col gap-1">
					{items.map((item) => (
						<QueueRow
							key={`${item.kind}-${item.index}`}
							item={item}
							onRestore={() => void restoreItem(item)}
							onSendNow={() => void sendNow(item)}
							onRemove={() => void removeItem(item)}
						/>
					))}
				</div>
			)}
		</div>
	);
}

function QueueRow({
	item,
	onRestore,
	onSendNow,
	onRemove,
}: {
	item: QueueItem;
	onRestore: () => void;
	onSendNow: () => void;
	onRemove: () => void;
}) {
	const steering = item.kind === "steering";
	return (
		<div
			role="button"
			tabIndex={0}
			onClick={onRestore}
			onKeyDown={(e) => {
				if (e.key === "Enter" || e.key === " ") {
					e.preventDefault();
					onRestore();
				}
			}}
			className="group flex min-h-7 cursor-pointer items-center gap-2 rounded-pi-lg border border-pi-border bg-pi-surface-raised/70 px-2.5 py-1.5 text-left transition-hover hover:border-pi-border-strong hover:bg-pi-surface-raised focus-visible:shadow-focus focus-visible:outline-none"
		>
			<span className="flex size-3.5 shrink-0 items-center justify-center" aria-hidden>
				{steering ? (
					<Zap className="h-3 w-3 text-pi-accent" />
				) : (
					<Clock3 className="h-3 w-3 text-pi-text-faint" />
				)}
			</span>
			<span className="min-w-0 flex-1 truncate text-xs leading-4 text-pi-text">
				{item.text}
			</span>
			<span
				className={cn(
					"shrink-0 font-mono text-4xs uppercase tracking-[0.08em]",
					steering ? "text-pi-accent" : "text-pi-success",
				)}
			>
				{steering ? "steer" : "queue"}
			</span>
			<button
				type="button"
				tabIndex={-1}
				onClick={(e) => {
					e.stopPropagation();
					onSendNow();
				}}
				onKeyDown={(e) => e.stopPropagation()}
				className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-pi-text-faint opacity-0 transition-hover hover:text-pi-accent group-hover:opacity-100"
				aria-label="Send now"
				title="Send now (steers the running reply)"
			>
				<Send className="h-3 w-3" />
			</button>
			<CornerDownLeft
				className="h-3 w-3 shrink-0 text-pi-text-faint opacity-0 transition-smooth group-hover:opacity-100"
				aria-label="Restore to composer"
			/>
			<button
				type="button"
				tabIndex={-1}
				onClick={(e) => {
					e.stopPropagation();
					onRemove();
				}}
				onKeyDown={(e) => e.stopPropagation()}
				className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-pi-text-faint opacity-0 transition-hover hover:text-pi-error group-hover:opacity-100"
				aria-label="Remove queued message"
			>
				<X className="h-3 w-3" />
			</button>
		</div>
	);
}