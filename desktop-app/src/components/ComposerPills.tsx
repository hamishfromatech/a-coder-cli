import { ChevronDown, ChevronRight, Cpu } from "lucide-react";
import { type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import * as rpc from "../lib/rpc";
import { triggerHaptic } from "../lib/haptics";
import { readModelEffort } from "../lib/model-effort";
import { platformChatEnabled, platformChatSetModel, platformChatSetThinkingLevel } from "../lib/platform-chat";
import { thinkingLevelLabel } from "../lib/thinking-level";
import { useSessionStore } from "../stores/session-store";
import { Tip } from "./ui/Tip";

/** Model control lives at the composer, where it applies to the next turn,
 *  instead of occupying permanent width in the app header. The model dropdown
 *  also carries the reasoning-effort selector. */
export function ComposerPills() {
	const { setModel, setThinkingLevel } = useSessionStore(
		useShallow((s) => ({
			setModel: s.setModel,
			setThinkingLevel: s.setThinkingLevel,
		})),
	);

	const handleCycleModel = async () => {
		triggerHaptic("selection");
		try {
			if (platformChatEnabled()) {
				// The engine's cycle_model only moves the legacy session; cycle the platform session's own model list.
				const { models } = await rpc.getAvailableModels();
				if (models.length === 0) return;
				const current = useSessionStore.getState().model;
				const index = models.findIndex((m) => m.provider === current?.provider && m.id === current?.id);
				const next = models[(index + 1) % models.length];
				if (next === undefined) return;
				const result = await platformChatSetModel(next.provider, next.id);
				setModel(next as never);
				if (result.thinkingLevel) setThinkingLevel(result.thinkingLevel);
				return;
			}
			const res = (await rpc.sendCommand({ type: "cycle_model" })) as {
				model?: { provider: string; id: string; name?: string };
				thinkingLevel?: string;
			} | null;
			if (res?.model) {
				setModel(res.model as never);
				// A model's remembered effort wins over the cycled default.
				const preset = readModelEffort(res.model.provider, res.model.id);
				const nextLevel = preset ?? res.thinkingLevel;
				if (nextLevel) {
					setThinkingLevel(nextLevel);
					if (preset) {
						if (platformChatEnabled()) {
							void platformChatSetThinkingLevel(preset)
								.then((effective) => {
									if (effective) setThinkingLevel(effective);
								})
								.catch((e) => console.error("Failed to set thinking level", e));
						} else {
							void rpc.setThinkingLevel(preset).catch(() => {});
						}
					}
				}
			}
		} catch (e) {
			console.error(e);
		}
	};

	return (
		<div className="flex min-w-0 items-center gap-1">
			<ModelPill onCycle={() => void handleCycleModel()} />
		</div>
	);
}

/**
 * Model pill + cycle button. Clicking the pill opens the shared {@link ModelDropdown}
 * (App owns it, anchored to this trigger via `data-model-trigger`), so the
 * composer, Home chip, ⌘P and `/model` all use the same dropdown.
 */
function ModelPill({ onCycle }: { onCycle: () => void }): ReactNode {
	const currentModel = useSessionStore((s) => s.model);
	const thinkingLevel = useSessionStore((s) => s.thinkingLevel);
	return (
		<div className="relative inline-flex min-w-0 items-stretch overflow-visible rounded-md border border-pi-border bg-pi-surface-raised">
			<Tip content="Change model" placement="control">
				<button
					type="button"
					data-model-trigger=""
					onClick={() => {
						triggerHaptic("selection");
						window.dispatchEvent(new CustomEvent("a-coder:open-model-picker"));
					}}
					aria-haspopup="listbox"
					aria-label="Change model"
					className="flex h-6 min-w-0 cursor-pointer items-center gap-1 px-1.5 text-3xs font-medium text-pi-text-secondary hover-paint hover:bg-pi-surface-overlay hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none"
				>
					<Cpu className="h-3 w-3 shrink-0 text-pi-accent" />
					<span className="max-w-40 truncate">{currentModel?.name ?? "Select model"}</span>
					{thinkingLevel && thinkingLevel !== "off" && (
						<span className="shrink-0 font-mono text-4xs uppercase tracking-[0.08em] text-pi-text-faint">
							{thinkingLevelLabel(thinkingLevel)}
						</span>
					)}
					<ChevronDown className="h-2.5 w-2.5 shrink-0 opacity-60" />
				</button>
			</Tip>
			<Tip content="Cycle model" placement="control">
				<button
					type="button"
					onClick={onCycle}
					aria-label="Cycle model"
					className="flex w-5 cursor-pointer items-center justify-center border-l border-pi-border text-pi-text-muted hover-paint hover:bg-pi-surface-overlay hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none"
				>
					<ChevronRight className="h-3 w-3" />
				</button>
			</Tip>
		</div>
	);
}
