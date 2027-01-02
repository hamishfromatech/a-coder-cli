/**
 * OfficeView — the 2D/3D switcher the desktop embeds.
 *
 * Renders the 2D floor by default; the 3D scene is lazy-loaded so the three.js
 * bundle only lands when the user switches views. One floor store is shared by
 * both renderers, so switching view keeps every coworker where they were
 * instead of replaying the walk-in. The toggle is a small floating segmented
 * control in the corner, tinted to match the active theme; the chosen view is
 * remembered per client.
 *
 * Also owns the user's look customisation (preset, per-surface colours,
 * backdrop) in a small popover beside the view toggle, persisted in
 * localStorage so it applies to both 2D and 3D.
 */

import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import {
	BACKDROP_PRESETS,
	buildPresetPalette,
	DEFAULT_OFFICE_STYLE,
	lighten,
	loadOfficeStyle,
	type OfficeStyle,
	OFFICE_PRESETS,
	rgbaFromHex,
	resolveOfficeBackdrop,
	resolveOfficePalette,
	saveOfficeStyle,
} from "./customize.ts";
import { STATUS_COLORS } from "./palette.ts";
import type { Palette } from "./palette.ts";
import { createFloorStore, type FloorStore } from "./store.ts";
import { VirtualOffice } from "./VirtualOffice.tsx";
import type { VirtualOfficeProps } from "./types.ts";

const Office3D = lazy(() => import("./office3d.tsx").then((m) => ({ default: m.Office3D })));

export type OfficeViewMode = "2d" | "3d";

const VIEW_STORAGE_KEY = "a-coder.office.view";

export interface OfficeViewProps extends VirtualOfficeProps {
	/** Controlled view mode; omit for internal state. */
	view?: OfficeViewMode;
	onViewChange?: (view: OfficeViewMode) => void;
	/** Host file picker for a backdrop image (returns a path or URL). Falls back to a file input. */
	onPickBackdropImage?: () => Promise<string | null>;
	/** Turns a stored image value (path or URL) into one the renderer can load. */
	resolveImageSrc?: (value: string) => string;
}

function readStoredView(): OfficeViewMode {
	if (typeof window === "undefined") return "2d";
	try {
		return window.localStorage.getItem(VIEW_STORAGE_KEY) === "3d" ? "3d" : "2d";
	} catch {
		return "2d";
	}
}

function storeView(view: OfficeViewMode): void {
	if (typeof window === "undefined") return;
	try {
		window.localStorage.setItem(VIEW_STORAGE_KEY, view);
	} catch {
		// Storage can be disabled; the in-memory view still works.
	}
}

const TOGGLE_SIZE = { width: 92 };

function Toggle({
	view,
	onChange,
	theme,
	floating = true,
}: {
	view: OfficeViewMode;
	onChange: (view: OfficeViewMode) => void;
	theme: "dark" | "light";
	floating?: boolean;
}) {
	const dark = theme === "dark";
	const base: React.CSSProperties = {
		padding: "3px 10px",
		fontSize: 11,
		fontFamily: "system-ui, sans-serif",
		border: "none",
		cursor: "pointer",
		borderRadius: 5,
		background: "transparent",
		color: "inherit",
		opacity: 0.72,
	};
	const active: React.CSSProperties = {
		...base,
		opacity: 1,
		fontWeight: 600,
		background: dark ? "rgba(56, 189, 248, 0.16)" : "rgba(2, 132, 199, 0.1)",
	};
	return (
		<div
			role="group"
			aria-label="Office view mode"
			style={{
				position: floating ? "absolute" : "static",
				top: 8,
				right: 8,
				width: TOGGLE_SIZE.width,
				boxSizing: "border-box",
				display: "flex",
				justifyContent: "center",
				gap: 2,
				padding: 2,
				borderRadius: 7,
				background: dark ? "rgba(10, 16, 28, 0.72)" : "rgba(255, 255, 255, 0.82)",
				backdropFilter: "blur(6px)",
				border: `1px solid ${dark ? "rgba(148, 163, 184, 0.25)" : "rgba(100, 116, 139, 0.28)"}`,
				color: dark ? "#dbe4f0" : "#26324a",
				zIndex: 10,
			}}
		>
			<button type="button" style={view === "2d" ? active : base} onClick={() => onChange("2d")}>
				2D
			</button>
			<button type="button" style={view === "3d" ? active : base} onClick={() => onChange("3d")}>
				3D
			</button>
		</div>
	);
}

/** One colour slot in the customiser: the palette keys it writes and the label it shows. */
interface ColourSlot {
	label: string;
	read: (p: Palette) => string;
	apply: (hex: string) => Partial<Palette>;
}

const COLOUR_SLOTS: readonly ColourSlot[] = [
	{
		label: "Floor",
		read: (p) => p.zoneDesk,
		apply: (hex) => ({
			floor: hex,
			zoneDesk: hex,
			zoneDeskEdge: lighten(hex, 0.14),
			corridor: hex,
		}),
	},
	{
		label: "Meeting carpet",
		read: (p) => p.zoneMeeting,
		apply: (hex) => ({ zoneMeeting: hex, zoneMeetingEdge: lighten(hex, 0.18) }),
	},
	{
		label: "Lounge area",
		read: (p) => p.zoneLounge,
		apply: (hex) => ({ zoneLounge: hex, zoneLoungeEdge: lighten(hex, 0.16) }),
	},
	{
		label: "Walls & surround",
		read: (p) => p.wallDeep,
		apply: (hex) => ({ wallDeep: hex, wall: lighten(hex, 0.12), wallEdge: lighten(hex, 0.3) }),
	},
	{
		label: "Wood furniture",
		read: (p) => p.wood,
		apply: (hex) => ({
			wood: hex,
			woodTop: lighten(hex, 0.28),
			table: hex,
			tableTop: lighten(hex, 0.28),
			counterTop: lighten(hex, 0.28),
		}),
	},
	{
		label: "Sofas",
		read: (p) => p.sofa,
		apply: (hex) => ({ sofa: hex }),
	},
	{
		label: "Accent",
		read: (p) => p.accent,
		apply: (hex) => ({ accent: hex, accentSoft: rgbaFromHex(hex, 0.16), link: hex }),
	},
	{
		label: "Light glow",
		read: (p) => p.lightPool,
		apply: (hex) => ({ lightPool: hex, lampGlow: hex }),
	},
];

function CustomizePanel({
	style,
	setStyle,
	theme,
	onPickBackdropImage,
	onClose,
}: {
	style: OfficeStyle;
	setStyle: React.Dispatch<React.SetStateAction<OfficeStyle>>;
	theme: "dark" | "light";
	onPickBackdropImage?: () => Promise<string | null>;
	onClose: () => void;
}) {
	const dark = theme === "dark";
	const palette = useMemo(() => resolveOfficePalette(theme, style), [theme, style]);
	const fileInputRef = useRef<HTMLInputElement | null>(null);
	const [picking, setPicking] = useState(false);

	const border = dark ? "rgba(148, 163, 184, 0.22)" : "rgba(100, 116, 139, 0.24)";
	const heading: React.CSSProperties = {
		margin: 0,
		fontSize: 10,
		fontWeight: 700,
		letterSpacing: 0.5,
		textTransform: "uppercase",
		color: dark ? "#94a3b8" : "#64748b",
	};
	const muted = dark ? "#94a3b8" : "#64748b";
	const surface = dark ? "rgba(30, 41, 59, 0.75)" : "rgba(248, 250, 252, 0.95)";

	const setOverride = (slot: ColourSlot, hex: string) => {
		setStyle((prev) => ({ ...prev, overrides: { ...prev.overrides, ...slot.apply(hex) } }));
	};

	const chooseImage = async () => {
		if (onPickBackdropImage) {
			setPicking(true);
			try {
				const picked = await onPickBackdropImage();
				if (picked) setStyle((prev) => ({ ...prev, backdrop: "image", backdropImage: picked }));
			} finally {
				setPicking(false);
			}
		} else {
			fileInputRef.current?.click();
		}
	};

	return (
		<div
			role="dialog"
			aria-label="Office appearance"
			style={{
				position: "absolute",
				top: 40,
				right: 8,
				width: 236,
				maxHeight: "calc(100% - 48px)",
				overflowY: "auto",
				boxSizing: "border-box",
				padding: 10,
				borderRadius: 8,
				background: dark ? "rgba(15, 23, 42, 0.96)" : "rgba(255, 255, 255, 0.97)",
				border: `1px solid ${border}`,
				boxShadow: "0 10px 30px rgba(0, 0, 0, 0.35)",
				color: dark ? "#e2e8f0" : "#1e293b",
				fontFamily: "system-ui, sans-serif",
				fontSize: 11,
				zIndex: 30,
			}}
		>
			<div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
				<span style={{ fontWeight: 600, fontSize: 12 }}>Office style</span>
				<div style={{ display: "flex", gap: 8, alignItems: "center" }}>
					<button
						type="button"
						onClick={() => setStyle({ ...DEFAULT_OFFICE_STYLE })}
						style={{ border: "none", background: "none", color: muted, cursor: "pointer", fontSize: 10, padding: 0 }}
					>
						Reset
					</button>
					<button
						type="button"
						aria-label="Close office style"
						onClick={onClose}
						style={{ border: "none", background: "none", color: muted, cursor: "pointer", fontSize: 14, lineHeight: 1, padding: 0 }}
					>
						×
					</button>
				</div>
			</div>

			<p style={{ ...heading, marginBottom: 6 }}>Look</p>
			<div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4, marginBottom: 10 }}>
				{OFFICE_PRESETS.map((preset) => {
					const preview = buildPresetPalette(preset[theme]);
					const active = style.preset === preset.id;
					return (
						<button
							key={preset.id}
							type="button"
							aria-pressed={active}
							onClick={() => setStyle((prev) => ({ ...prev, preset: preset.id, overrides: {} }))}
							style={{
								display: "flex",
								alignItems: "center",
								gap: 6,
								padding: "4px 6px",
								borderRadius: 5,
								border: `1px solid ${active ? preview.accent : border}`,
								background: active ? (dark ? "rgba(56, 189, 248, 0.12)" : "rgba(2, 132, 199, 0.08)") : "transparent",
								color: "inherit",
								cursor: "pointer",
								fontSize: 11,
								textAlign: "left",
							}}
						>
							<span style={{ display: "inline-flex", flexShrink: 0 }}>
								{[preview.zoneDesk, preview.woodTop, preview.accent].map((color, index) => (
									<span
										key={index}
										style={{
											width: 8,
											height: 8,
											borderRadius: 999,
											background: color,
											marginLeft: index === 0 ? 0 : -3,
											border: `1px solid ${dark ? "#0f172a" : "#ffffff"}`,
										}}
									/>
								))}
							</span>
							{preset.name}
						</button>
					);
				})}
			</div>

			<p style={{ ...heading, marginBottom: 4 }}>Colours</p>
			<div style={{ marginBottom: 10 }}>
				{COLOUR_SLOTS.map((slot) => (
					<label
						key={slot.label}
						style={{
							display: "flex",
							alignItems: "center",
							justifyContent: "space-between",
							gap: 8,
							padding: "2px 0",
							cursor: "pointer",
						}}
					>
						<span style={{ color: dark ? "#cbd5e1" : "#334155" }}>{slot.label}</span>
						<input
							type="color"
							aria-label={slot.label}
							value={toHex(slot.read(palette))}
							onChange={(e) => setOverride(slot, e.target.value)}
							style={{ width: 28, height: 20, padding: 0, border: `1px solid ${border}`, borderRadius: 3, cursor: "pointer" }}
						/>
					</label>
				))}
			</div>

			<p style={{ ...heading, marginBottom: 6 }}>Backdrop</p>
			<div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginBottom: 6 }}>
				{[{ id: "default", name: "Default" }, ...BACKDROP_PRESETS].map((preset) => {
					const active = style.backdrop === preset.id;
					return (
						<button
							key={preset.id}
							type="button"
							aria-pressed={active}
							onClick={() => setStyle((prev) => ({ ...prev, backdrop: preset.id }))}
							style={{
								padding: "3px 7px",
								borderRadius: 999,
								border: `1px solid ${active ? palette.accent : border}`,
								background: active ? palette.accentSoft : "transparent",
								color: "inherit",
								cursor: "pointer",
								fontSize: 10,
							}}
						>
							{preset.name}
						</button>
					);
				})}
			</div>
			<div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
				<input
					type="color"
					aria-label="Custom backdrop colour"
					value={toHex(style.backdropColor)}
					onChange={(e) => setStyle((prev) => ({ ...prev, backdrop: "custom", backdropColor: e.target.value }))}
					style={{ width: 30, height: 22, padding: 0, border: `1px solid ${border}`, borderRadius: 3, cursor: "pointer" }}
				/>
				<button
					type="button"
					onClick={() => void chooseImage()}
					disabled={picking}
					style={{
						flex: 1,
						padding: "3px 8px",
						borderRadius: 5,
						border: `1px solid ${border}`,
						background: surface,
						color: "inherit",
						cursor: "pointer",
						fontSize: 10.5,
					}}
				>
					{picking ? "Choosing…" : "Choose image…"}
				</button>
				<input
					ref={fileInputRef}
					type="file"
					accept="image/*"
					style={{ display: "none" }}
					onChange={(e) => {
						const file = e.target.files?.[0];
						e.target.value = "";
						if (!file) return;
						const reader = new FileReader();
						reader.onload = () => {
							if (typeof reader.result === "string") {
								setStyle((prev) => ({ ...prev, backdrop: "image", backdropImage: reader.result as string }));
							}
						};
						reader.readAsDataURL(file);
					}}
				/>
			</div>

			{style.backdrop === "image" && style.backdropImage !== "" && (
				<div style={{ marginBottom: 4 }}>
					<div style={{ display: "flex", justifyContent: "space-between", color: muted, fontSize: 10, marginBottom: 2 }}>
						<span>Backdrop strength</span>
						<span>{Math.round(style.backdropStrength * 100)}%</span>
					</div>
					<input
						type="range"
						aria-label="Backdrop strength"
						min={5}
						max={100}
						value={Math.round(style.backdropStrength * 100)}
						onChange={(e) => setStyle((prev) => ({ ...prev, backdropStrength: Number(e.target.value) / 100 }))}
						style={{ width: "100%", accentColor: palette.accent }}
					/>
				</div>
			)}
		</div>
	);
}

function toHex(value: string): string {
	if (value.startsWith("#") && value.length === 7) return value;
	if (value.startsWith("#") && value.length === 4) {
		return `#${value[1]}${value[1]}${value[2]}${value[2]}${value[3]}${value[3]}`;
	}
	const match = value.match(/\d+/g);
	if (match && match.length >= 3) {
		return `#${match
			.slice(0, 3)
			.map((n) => Number(n).toString(16).padStart(2, "0"))
			.join("")}`;
	}
	return "#888888";
}

const LEGEND: Array<{ label: string; color: string }> = [
	{ label: "idle", color: STATUS_COLORS.idle },
	{ label: "thinking", color: STATUS_COLORS.thinking },
	{ label: "tool", color: STATUS_COLORS.tool_calling },
	{ label: "speaking", color: STATUS_COLORS.speaking },
	{ label: "error", color: STATUS_COLORS.error },
];

function Legend({ theme, interactive }: { theme: "dark" | "light"; interactive: boolean }) {
	const dark = theme === "dark";
	return (
		<div
			aria-hidden="true"
			style={{
				position: "absolute",
				left: 8,
				top: 8,
				display: "flex",
				alignItems: "center",
				flexWrap: "wrap",
				rowGap: 2,
				maxWidth: "calc(100% - 200px)",
				gap: 8,
				padding: "3px 8px",
				borderRadius: 6,
				background: dark ? "rgba(10, 16, 28, 0.66)" : "rgba(255, 255, 255, 0.78)",
				border: `1px solid ${dark ? "rgba(148, 163, 184, 0.2)" : "rgba(100, 116, 139, 0.22)"}`,
				color: dark ? "#94a3b8" : "#475569",
				fontFamily: "system-ui, sans-serif",
				fontSize: 9,
				lineHeight: 1,
				pointerEvents: "none",
				zIndex: 10,
			}}
		>
			{LEGEND.map((item) => (
				<span key={item.label} style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
					<span
						style={{
							width: 5,
							height: 5,
							borderRadius: 999,
							background: item.color,
							boxShadow: `0 0 4px ${item.color}`,
						}}
					/>
					{item.label}
				</span>
			))}
			{interactive && <span style={{ opacity: 0.7 }}>· click a face to message</span>}
		</div>
	);
}

function CameraControls({ theme }: { theme: "dark" | "light" }) {
	const dark = theme === "dark";
	const button: React.CSSProperties = {
		width: 22,
		height: 22,
		border: "none",
		borderRadius: 4,
		background: "transparent",
		color: "inherit",
		cursor: "pointer",
		fontSize: 13,
		lineHeight: 1,
	};
	const send = (action: string): void => {
		window.dispatchEvent(new CustomEvent("a-coder:office-camera", { detail: { action } }));
	};
	return (
		<div
			role="group"
			aria-label="3D camera controls"
			style={{
				position: "absolute",
				right: 8,
				bottom: 8,
				display: "flex",
				gap: 1,
				padding: 2,
				borderRadius: 6,
				background: dark ? "rgba(10, 16, 28, 0.72)" : "rgba(255, 255, 255, 0.84)",
				backdropFilter: "blur(6px)",
				border: `1px solid ${dark ? "rgba(148, 163, 184, 0.25)" : "rgba(100, 116, 139, 0.28)"}`,
				color: dark ? "#dbe4f0" : "#26324a",
				zIndex: 10,
			}}
		>
			<button type="button" style={button} title="Zoom in" aria-label="Zoom in" onClick={() => send("zoom-in")}>+</button>
			<button type="button" style={button} title="Zoom out" aria-label="Zoom out" onClick={() => send("zoom-out")}>−</button>
			<button type="button" style={button} title="Reset camera" aria-label="Reset camera" onClick={() => send("reset")}>⟲</button>
		</div>
	);
}

export function OfficeView({
	view: controlled,
	onViewChange,
	theme = "dark",
	palette: paletteProp,
	backdrop: backdropProp,
	onPickBackdropImage,
	resolveImageSrc,
	...props
}: OfficeViewProps) {
	const [internal, setInternal] = useState<OfficeViewMode>(readStoredView);
	const view = controlled ?? internal;
	const [style, setStyle] = useState<OfficeStyle>(loadOfficeStyle);
	const [customizeOpen, setCustomizeOpen] = useState(false);
	const storeRef = useRef<FloorStore | null>(null);
	if (storeRef.current === null) {
		storeRef.current = createFloorStore();
	}
	useEffect(() => {
		const store = storeRef.current;
		return () => store?.dispose();
	}, []);

	useEffect(() => {
		saveOfficeStyle(style);
	}, [style]);

	const palette = useMemo(
		() => ({ ...resolveOfficePalette(theme, style), ...(paletteProp ?? {}) }),
		[theme, style, paletteProp],
	);
	const backdrop = useMemo(
		() => backdropProp ?? resolveOfficeBackdrop(theme, style, resolveImageSrc),
		[theme, style, backdropProp, resolveImageSrc],
	);
	const dark = theme === "dark";

	const setView = (next: OfficeViewMode) => {
		setInternal(next);
		storeView(next);
		onViewChange?.(next);
	};

	const store = storeRef.current as FloorStore;
	return (
		<div style={{ position: "relative", width: "100%", height: "100%", display: "flex" }}>
			<div style={{ position: "absolute", top: 8, right: 8, display: "flex", gap: 6, alignItems: "center", zIndex: 20 }}>
				<button
					type="button"
					aria-label="Customize office"
					aria-expanded={customizeOpen}
					onClick={() => setCustomizeOpen((open) => !open)}
					style={{
						display: "inline-flex",
						alignItems: "center",
						gap: 5,
						height: 27,
						padding: "0 9px",
						boxSizing: "border-box",
						borderRadius: 7,
						background: customizeOpen
							? (dark ? "rgba(56, 189, 248, 0.2)" : "rgba(2, 132, 199, 0.14)")
							: (dark ? "rgba(10, 16, 28, 0.72)" : "rgba(255, 255, 255, 0.82)"),
						backdropFilter: "blur(6px)",
						border: `1px solid ${dark ? "rgba(148, 163, 184, 0.25)" : "rgba(100, 116, 139, 0.28)"}`,
						color: dark ? "#dbe4f0" : "#26324a",
						cursor: "pointer",
						fontFamily: "system-ui, sans-serif",
						fontSize: 11,
					}}
				>
					<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
						<circle cx="13.5" cy="6.5" r="1" />
						<circle cx="17.5" cy="10.5" r="1" />
						<circle cx="8.5" cy="7.5" r="1" />
						<circle cx="6.5" cy="12.5" r="1" />
						<path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z" />
					</svg>
					Style
				</button>
				<Toggle view={view} onChange={setView} theme={theme} floating={false} />
			</div>
			{customizeOpen && (
				<CustomizePanel
					style={style}
					setStyle={setStyle}
					theme={theme}
					onPickBackdropImage={onPickBackdropImage}
					onClose={() => setCustomizeOpen(false)}
				/>
			)}
			{view === "2d" ? (
				<VirtualOffice {...props} store={store} theme={theme} palette={palette} backdrop={backdrop} />
			) : (
				<Suspense
					fallback={
						<div
							style={{
								flex: 1,
								display: "grid",
								placeItems: "center",
								color: theme === "dark" ? "#64748b" : "#94a3b8",
								fontFamily: "system-ui, sans-serif",
								fontSize: 13,
							}}
						>
							building the 3D office…
						</div>
					}
				>
					<Office3D
						{...props}
						store={store}
						theme={theme}
						palette={palette}
						backdrop={backdrop}
						style={{ flex: 1, minHeight: 0, minWidth: 0 }}
					/>
				</Suspense>
			)}
			{view === "3d" && <CameraControls theme={theme} />}
			<Legend theme={theme} interactive={Boolean(props.onCoworkerClick)} />
		</div>
	);
}
