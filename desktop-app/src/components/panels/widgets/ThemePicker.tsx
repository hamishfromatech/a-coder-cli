import { useCallback, useEffect, useMemo } from "react";
import { Check, Monitor, Moon, Sun } from "lucide-react";
import {
	persistCliSettings,
	type Theme,
	useSettingsStore,
} from "../../../stores/settings-store";
import { applyNamedTheme, normalizeSkin, SKIN_LIST } from "../../../lib/themes";
import { getSkinPalette, resolveMode, type ResolvedMode } from "../../../lib/apply-theme";
import { triggerHaptic } from "../../../lib/haptics";
import type { SkinMode } from "../../../lib/apply-theme";

interface ModeOption {
	value: Theme;
	label: string;
	description: string;
	icon: typeof Sun;
}

/**
 * Two-part appearance picker:
 *   1. Mode — light/dark/system brightness, always the first control.
 *   2. Skin — the accent/identity palette, grouped into classic working
 *      palettes and expressive artistic ones.
 *
 * Both apply instantly to the document and persist to settings.json.
 */
export function ThemePicker() {
	const theme = useSettingsStore((s) => s.theme);
	const setTheme = useSettingsStore((s) => s.setTheme);
	const skin = useSettingsStore((s) => s.skin);
	const setSkin = useSettingsStore((s) => s.setSkin);

	const modeOptions: ModeOption[] = useMemo(
		() => [
			{
				value: "light",
				label: "Light",
				description: "Bright paper background for daytime work.",
				icon: Sun,
			},
			{
				value: "dark",
				label: "Dark",
				description: "Deep chrome for late-night sessions.",
				icon: Moon,
			},
			{
				value: "system",
				label: "Match system",
				description: "Follow your system's appearance setting.",
				icon: Monitor,
			},
		],
		[],
	);

	// Keep the document root in sync on mount and whenever skin/mode changes.
	useEffect(() => {
		applyNamedTheme(skin, theme);
	}, [skin, theme]);

	const chooseSkin = useCallback(
		(next: string) => {
			const normalized = normalizeSkin(next);
			setSkin(normalized);
			applyNamedTheme(normalized, theme);
			triggerHaptic("crisp");
			void persistCliSettings("global", {
				...useSettingsStore.getState().cliGlobalSettings,
				skin: normalized,
			}).catch(() => {});
		},
		[setSkin, theme],
	);

	const classicSkins = useMemo(() => SKIN_LIST.filter((opt) => opt.group !== "artistic"), []);
	const artisticSkins = useMemo(() => SKIN_LIST.filter((opt) => opt.group === "artistic"), []);

	const chooseMode = useCallback(
		(next: Theme) => {
			setTheme(next);
			applyNamedTheme(skin, next);
			triggerHaptic("crisp");
			const { patchCliSettings } = useSettingsStore.getState();
			patchCliSettings("global", { theme: next });
			void persistCliSettings("global", {
				...useSettingsStore.getState().cliGlobalSettings,
				theme: next,
			}).catch(() => {});
		},
		[setTheme, skin],
	);

	return (
		<div className="flex flex-col gap-5">
			{/* ─── Mode ─────────────────────────────────────────── */}
			<section>
				<h4 className="mb-2 text-2xs font-semibold uppercase tracking-wider text-pi-text-muted">
					Mode
				</h4>
				<div
					role="radiogroup"
					aria-label="Mode"
					className="grid grid-cols-1 gap-2 sm:grid-cols-3"
				>
					{modeOptions.map((opt) => {
						const Icon = opt.icon;
						const active = theme === opt.value;
						return (
							<button
								key={opt.value}
								type="button"
								role="radio"
								aria-checked={active}
								onClick={() => chooseMode(opt.value)}
								className={`group flex flex-col gap-2 rounded-lg p-3 text-left transition-hover active-press focus-visible:shadow-focus focus-visible:outline-none ${
									active
										? "bg-pi-accent-soft shadow-ring-accent-2 hover:bg-pi-accent-soft"
										: "bg-pi-surface-raised shadow-ring hover:shadow-card-hover hover:bg-pi-surface-overlay"
								}`}
							>
								<div className="flex items-center justify-between">
									<Icon
										className={`h-4 w-4 transition-smooth ${
											active
												? "text-pi-accent"
												: "text-pi-text-muted group-hover:text-pi-text-secondary"
										}`}
									/>
									<span
										className={`text-3xs font-semibold uppercase tracking-wider transition-smooth ${
											active ? "text-pi-accent" : "text-pi-text-faint opacity-0 group-hover:opacity-100"
										}`}
									>
										{active ? "Selected" : ""}
									</span>
								</div>
								<div>
									<div
										className={`text-xs font-semibold transition-smooth ${
											active ? "text-pi-text" : "text-pi-text group-hover:text-pi-text-secondary"
										}`}
									>
										{opt.label}
									</div>
									<div className="mt-0.5 text-2xs leading-snug text-pi-text-muted">
										{opt.description}
									</div>
								</div>
							</button>
						);
					})}
				</div>
			</section>

			{/* ─── Skin ─────────────────────────────────────────── */}
			<section>
				<div className="mb-2 flex items-baseline justify-between">
					<h4 className="text-2xs font-semibold uppercase tracking-wider text-pi-text-muted">
						Skin
					</h4>
					<span className="text-3xs text-pi-text-faint">
						{SKIN_LIST.length} themes
					</span>
				</div>
				<SkinGroup
					title="Classic"
					hint="Neutral palettes for everyday work"
					skins={classicSkins}
					skin={skin}
					mode={resolveMode(theme as SkinMode)}
					onChoose={chooseSkin}
				/>
				<div className="mt-4">
					<SkinGroup
						title="Artistic & modern"
						hint="Expressive color, still tuned for readability"
						skins={artisticSkins}
						skin={skin}
						mode={resolveMode(theme as SkinMode)}
						onChoose={chooseSkin}
					/>
				</div>
			</section>
		</div>
	);
}

function SkinGroup({
	title,
	hint,
	skins,
	skin,
	mode,
	onChoose,
}: {
	title: string;
	hint: string;
	skins: typeof SKIN_LIST;
	skin: string;
	mode: ResolvedMode;
	onChoose: (name: string) => void;
}): React.ReactNode {
	if (skins.length === 0) return null;
	return (
		<div>
			<div className="mb-1.5 flex items-baseline justify-between">
				<span className="text-3xs font-semibold uppercase tracking-wider text-pi-text-faint">
					{title}
				</span>
				<span className="text-3xs text-pi-text-faint">{hint}</span>
			</div>
			<div role="radiogroup" aria-label={`${title} skins`} className="grid grid-cols-2 gap-2 sm:grid-cols-3">
				{skins.map((opt) => {
					const active = skin === opt.name;
					return (
						<button
							key={opt.name}
							type="button"
							role="radio"
							aria-checked={active}
							onClick={() => onChoose(opt.name)}
							className={`group flex flex-col gap-2 rounded-lg p-2.5 text-left transition-hover active-press focus-visible:shadow-focus focus-visible:outline-none ${
								active
									? "bg-pi-accent-soft shadow-ring-accent-2 hover:bg-pi-accent-soft"
									: "bg-pi-surface-raised shadow-ring hover:bg-pi-surface-overlay hover:shadow-card-hover"
							}`}
						>
							<div className="flex items-center justify-between">
								<SkinPreview skin={opt.name} mode={mode} />
								{active && <Check className="h-3.5 w-3.5 text-pi-accent" aria-hidden />}
							</div>
							<div>
								<div
									className={`text-xs font-semibold transition-smooth ${
										active ? "text-pi-accent" : "text-pi-text"
									}`}
								>
									{opt.label}
								</div>
								<div className="mt-0.5 text-3xs leading-snug text-pi-text-muted">
									{opt.description}
								</div>
							</div>
						</button>
					);
				})}
			</div>
		</div>
	);
}

/**
 * Mini swatch strip that paints the skin's real bg / surface / accent / text
 * chips using the resolved palette, so the preview matches what lands on the
 * document when the skin is selected.
 */
function SkinPreview({ skin, mode }: { skin: string; mode: ResolvedMode }) {
	const palette = useMemo(() => getSkinPalette(normalizeSkin(skin), mode), [skin, mode]);
	return (
		<div
			className="flex h-5 w-full max-w-24 items-center gap-1 overflow-hidden rounded-sm transition-smooth group-hover:scale-[1.03]"
			style={{ background: palette.bg, border: `1px solid ${palette.textFaint}33` }}
			aria-hidden
		>
			<span
				className="ml-1 h-2.5 w-2.5 rounded-sm"
				style={{ background: palette.surface }}
			/>
			<span
				className="h-1.5 flex-1 rounded-sm"
				style={{ background: palette.textMuted, opacity: 0.5 }}
			/>
			<span
				className="mr-1 h-2.5 w-2.5 rounded-full"
				style={{ background: palette.accent }}
			/>
		</div>
	);
}