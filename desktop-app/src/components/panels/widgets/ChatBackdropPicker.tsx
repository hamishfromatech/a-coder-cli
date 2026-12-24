import { triggerHaptic } from "../../../lib/haptics";
import { useSettingsStore } from "../../../stores/settings-store";
import { Switch } from "../../ui/Switch";

/**
 * Wallpaper / chat backdrop control (Settings → Appearance). A local UI pref:
 * enable the image behind the conversation and choose how much of it shows.
 */
export function ChatBackdropPicker() {
	const enabled = useSettingsStore((s) => s.chatBackdrop);
	const setEnabled = useSettingsStore((s) => s.setChatBackdrop);
	const opacity = useSettingsStore((s) => s.chatBackdropOpacity);
	const setOpacity = useSettingsStore((s) => s.setChatBackdropOpacity);
	const percent = Math.round(opacity * 1000) / 10;

	return (
		<div className="space-y-2.5">
			<div className="flex items-center justify-between gap-4">
				<label htmlFor="chat-backdrop-enable" className="text-xs font-medium text-pi-text-secondary">
					Show backdrop
				</label>
				<Switch
					id="chat-backdrop-enable"
					checked={enabled}
					onChange={() => {
						triggerHaptic("selection");
						setEnabled(!enabled);
					}}
				/>
			</div>

			<div className={`space-y-1.5 transition-opacity ${enabled ? "" : "opacity-45"}`}>
				<div className="flex items-center gap-3">
					<label
						htmlFor="chat-backdrop-opacity"
						className="w-16 shrink-0 text-2xs text-pi-text-muted"
					>
						Opacity
					</label>
					<input
						id="chat-backdrop-opacity"
						type="range"
						min={0}
						max={100}
						step={0.5}
						value={Math.round(opacity * 1000) / 10}
						disabled={!enabled}
						aria-valuetext={`${percent}%`}
						onChange={(e) => {
							triggerHaptic("selection");
							setOpacity(Number(e.target.value) / 100);
						}}
						className="h-1 min-w-0 flex-1 pi-range disabled:cursor-not-allowed"
					/>
					<span className="w-12 shrink-0 text-right font-mono text-2xs pi-tabular text-pi-text-secondary">
						{percent}%
					</span>
				</div>
				<p className="text-2xs leading-relaxed text-pi-text-faint">
					How much of the wallpaper image shows behind the conversation. 0% hides it without
					turning the setting off.
				</p>
			</div>
		</div>
	);
}
