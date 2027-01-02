import { open } from "@tauri-apps/plugin-dialog";
import { useState } from "react";
import { triggerHaptic } from "../../../lib/haptics";
import { useSettingsStore } from "../../../stores/settings-store";
import { Button } from "../../ui/Button";
import { Switch } from "../../ui/Switch";

/** Opacity a freshly picked photo opens at: 2.5% hides a photo as well as a texture. */
const CUSTOM_IMAGE_OPACITY = 0.15;

function imageName(path: string): string {
	return path.split(/[\\/]/).pop() || path;
}

/**
 * Wallpaper / chat backdrop control (Settings → Appearance). A local UI pref:
 * enable the image behind the conversation, choose the built-in texture or an
 * image from disk, and set how much of it shows.
 */
export function ChatBackdropPicker() {
	const enabled = useSettingsStore((s) => s.chatBackdrop);
	const setEnabled = useSettingsStore((s) => s.setChatBackdrop);
	const opacity = useSettingsStore((s) => s.chatBackdropOpacity);
	const setOpacity = useSettingsStore((s) => s.setChatBackdropOpacity);
	const image = useSettingsStore((s) => s.chatBackdropImage);
	const setImage = useSettingsStore((s) => s.setChatBackdropImage);
	const [picking, setPicking] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const percent = Math.round(opacity * 1000) / 10;

	const chooseImage = async () => {
		setError(null);
		setPicking(true);
		try {
			const picked = await open({
				multiple: false,
				directory: false,
				filters: [
					{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "gif", "avif", "bmp"] },
				],
			});
			if (typeof picked !== "string" || picked === "") return;
			triggerHaptic("selection");
			setImage(picked);
			if (!enabled) setEnabled(true);
			// A photo at the built-in texture's 2.5% reads as nothing on screen.
			if (opacity < 0.1) setOpacity(CUSTOM_IMAGE_OPACITY);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		} finally {
			setPicking(false);
		}
	};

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

			<div className="space-y-1.5">
				<div className="flex items-center gap-3">
					<span className="w-16 shrink-0 text-2xs text-pi-text-muted">Image</span>
					<span
						className="min-w-0 flex-1 truncate text-2xs text-pi-text-secondary"
					>
						{image ? imageName(image) : "Built-in texture"}
					</span>
					<Button size="sm" variant="outline" onClick={chooseImage} loading={picking}>
						Choose…
					</Button>
					{image && (
						<Button
							size="sm"
							variant="ghost"
							onClick={() => {
								triggerHaptic("selection");
								setImage(null);
							}}
						>
							Use default
						</Button>
					)}
				</div>
				{error ? (
					<p className="text-2xs text-pi-error">{error}</p>
				) : (
					<p className="text-2xs leading-relaxed text-pi-text-faint">
						Pick an image from this device, or use the built-in texture. Paths stay on your
						machine; if you move the file, choose it again.
					</p>
				)}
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
					How much of the image shows behind the conversation. 0% hides it without turning
					the setting off. Custom images keep their own colours.
				</p>
			</div>
		</div>
	);
}
