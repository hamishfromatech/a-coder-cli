/**
 * User customisation of the virtual office — looks (palette presets plus
 * per-surface colour overrides) and backdrops (preset gradients, a solid
 * colour, or an image).
 *
 * Pure data + resolution helpers so both the 2D and 3D renderers and the
 * switcher's customisation popover share one source of truth. Persisted in
 * localStorage so the same setting serves the desktop facet and dev mode.
 */

import { THEMES, type FloorTheme, type Palette } from "./palette.ts";

export interface OfficeStyle {
	/** Preset id from OFFICE_PRESETS ("studio" = the theme's own palette). */
	preset: string;
	/** Explicit per-surface colour choices on top of the preset. */
	overrides: Partial<Palette>;
	/** Backdrop preset id ("default"), or "custom", or "image". */
	backdrop: string;
	/** Colour used when `backdrop === "custom"`. */
	backdropColor: string;
	/** Image URL or local path used when `backdrop === "image"`. */
	backdropImage: string;
	/** How strongly an image or gradient backdrop shows (0..1). */
	backdropStrength: number;
}

export const DEFAULT_OFFICE_STYLE: OfficeStyle = {
	preset: "studio",
	overrides: {},
	backdrop: "default",
	backdropColor: "#1e293b",
	backdropImage: "",
	backdropStrength: 0.6,
};

export const OFFICE_STYLE_STORAGE_KEY = "a-coder.office.style";

function clamp01(value: number): number {
	return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0.6;
}

export function loadOfficeStyle(): OfficeStyle {
	if (typeof window === "undefined") return { ...DEFAULT_OFFICE_STYLE };
	try {
		const raw = window.localStorage.getItem(OFFICE_STYLE_STORAGE_KEY);
		if (!raw) return { ...DEFAULT_OFFICE_STYLE };
		const parsed: unknown = JSON.parse(raw);
		if (parsed === null || typeof parsed !== "object") return { ...DEFAULT_OFFICE_STYLE };
		const record = parsed as Record<string, unknown>;
		const overrides: Partial<Palette> = {};
		if (record.overrides !== null && typeof record.overrides === "object") {
			for (const [key, value] of Object.entries(record.overrides as Record<string, unknown>)) {
				if (typeof value === "string" && value.startsWith("#")) {
					overrides[key as keyof Palette] = value;
				}
			}
		}
		return {
			preset: typeof record.preset === "string" ? record.preset : DEFAULT_OFFICE_STYLE.preset,
			overrides,
			backdrop: typeof record.backdrop === "string" ? record.backdrop : DEFAULT_OFFICE_STYLE.backdrop,
			backdropColor:
				typeof record.backdropColor === "string" && record.backdropColor.startsWith("#")
					? record.backdropColor
					: DEFAULT_OFFICE_STYLE.backdropColor,
			backdropImage: typeof record.backdropImage === "string" ? record.backdropImage : "",
			backdropStrength:
				typeof record.backdropStrength === "number"
					? clamp01(record.backdropStrength)
					: DEFAULT_OFFICE_STYLE.backdropStrength,
		};
	} catch {
		return { ...DEFAULT_OFFICE_STYLE };
	}
}

export function saveOfficeStyle(style: OfficeStyle): void {
	if (typeof window === "undefined") return;
	try {
		window.localStorage.setItem(OFFICE_STYLE_STORAGE_KEY, JSON.stringify(style));
	} catch {
		// Storage disabled or full (e.g. a large inline image) — the choice still applies in memory.
	}
}

// ── colour helpers ─────────────────────────────────────────────────────────

function hexToRgb(hex: string): [number, number, number] {
	const clean = hex.replace("#", "");
	const full =
		clean.length === 3
			? clean
					.split("")
					.map((c) => c + c)
					.join("")
			: clean;
	const n = Number.parseInt(full, 16);
	if (Number.isNaN(n)) return [128, 128, 128];
	return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function mixHex(a: string, b: string, t: number): string {
	const [r1, g1, b1] = hexToRgb(a);
	const [r2, g2, b2] = hexToRgb(b);
	const k = Math.max(0, Math.min(1, t));
	const c = (x: number, y: number) => Math.round(x + (y - x) * k);
	return `#${[c(r1, r2), c(g1, g2), c(b1, b2)].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

export function lighten(hex: string, amount: number): string {
	return mixHex(hex, "#ffffff", amount);
}

export function darken(hex: string, amount: number): string {
	return mixHex(hex, "#000000", amount);
}

export function rgbaFromHex(hex: string, alpha: number): string {
	const [r, g, b] = hexToRgb(hex);
	return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// ── looks ──────────────────────────────────────────────────────────────────

/** The handful of colours a preset names; everything else derives from them. */
interface LookCore {
	floor: string;
	wall: string;
	wood: string;
	accent: string;
	rug: string;
	sofa: string;
	glow: string;
}

export interface OfficePreset {
	id: string;
	name: string;
	dark: LookCore;
	light: LookCore;
}

const STUDIO_PRESET: OfficePreset = {
	id: "studio",
	name: "Studio",
	dark: { floor: "#172033", wall: "#1a2338", wood: "#8f6d48", accent: "#38bdf8", rug: "#24324e", sofa: "#42567d", glow: "#ffce8f" },
	light: { floor: "#e8e0d1", wall: "#7f90a6", wood: "#b8895a", accent: "#0284c7", rug: "#ead7bd", sofa: "#728ba8", glow: "#fff3d0" },
};

export const OFFICE_PRESETS: readonly OfficePreset[] = [
	STUDIO_PRESET,
	{
		id: "tokyo",
		name: "Tokyo",
		dark: { floor: "#1a1b2e", wall: "#151628", wood: "#7d5a50", accent: "#bb9af7", rug: "#2a2545", sofa: "#3f4d8a", glow: "#c0a0ff" },
		light: { floor: "#e5e7f3", wall: "#6e7396", wood: "#a8785c", accent: "#7a5af8", rug: "#e3daf5", sofa: "#7c88c8", glow: "#efe8ff" },
	},
	{
		id: "forest",
		name: "Forest",
		dark: { floor: "#16241d", wall: "#101b15", wood: "#94673d", accent: "#4ade80", rug: "#22382b", sofa: "#3b5e47", glow: "#ffd28a" },
		light: { floor: "#e6e5d2", wall: "#6f8370", wood: "#a77c4c", accent: "#15803d", rug: "#d7dfc4", sofa: "#6b8e6f", glow: "#fff6d6" },
	},
	{
		id: "sakura",
		name: "Sakura",
		dark: { floor: "#251a28", wall: "#1b1320", wood: "#9c6b52", accent: "#f472b6", rug: "#3b2340", sofa: "#8c4a73", glow: "#ffc2e0" },
		light: { floor: "#f4e8ea", wall: "#a48695", wood: "#bd8b6b", accent: "#db2777", rug: "#f2d7e3", sofa: "#c58aa6", glow: "#ffeef5" },
	},
	{
		id: "sunset",
		name: "Sunset",
		dark: { floor: "#291d22", wall: "#1e1418", wood: "#b57845", accent: "#fb923c", rug: "#45292b", sofa: "#8f4e3d", glow: "#ffb36b" },
		light: { floor: "#f3e4d3", wall: "#a68c78", wood: "#c48a52", accent: "#ea580c", rug: "#f0cfae", sofa: "#c77b5a", glow: "#ffe2b8" },
	},
	{
		id: "ocean",
		name: "Ocean",
		dark: { floor: "#102236", wall: "#0a1726", wood: "#8a7455", accent: "#22d3ee", rug: "#17364c", sofa: "#2b5b7a", glow: "#8be9fd" },
		light: { floor: "#dcebf5", wall: "#6b8aa6", wood: "#b89468", accent: "#0891b2", rug: "#cde6f2", sofa: "#5d97b8", glow: "#ffffff" },
	},
	{
		id: "cyber",
		name: "Neon",
		dark: { floor: "#111320", wall: "#0b0c16", wood: "#4b4668", accent: "#f0abfc", rug: "#1f1d3d", sofa: "#2d5f75", glow: "#f472b6" },
		light: { floor: "#e8e8f2", wall: "#5d607a", wood: "#7d739c", accent: "#c026d3", rug: "#e2d4f5", sofa: "#5fa3b8", glow: "#fae8ff" },
	},
];

export function buildPresetPalette(spec: LookCore): Partial<Palette> {
	return {
		floor: spec.floor,
		floorEdge: darken(spec.floor, 0.35),
		floorGlow: rgbaFromHex(spec.glow, 0.07),
		zoneDesk: lighten(spec.floor, 0.07),
		zoneDeskEdge: lighten(spec.floor, 0.2),
		zoneMeeting: mixHex(spec.floor, spec.accent, 0.18),
		zoneMeetingEdge: mixHex(spec.floor, spec.accent, 0.34),
		zoneLounge: mixHex(spec.floor, spec.rug, 0.5),
		zoneLoungeEdge: mixHex(spec.floor, spec.rug, 0.8),
		corridor: darken(spec.floor, 0.12),
		grid: lighten(spec.floor, 0.14),
		wall: lighten(spec.wall, 0.12),
		wallDeep: spec.wall,
		wallEdge: lighten(spec.wall, 0.3),
		baseboard: lighten(spec.wall, 0.2),
		partition: lighten(spec.wall, 0.1),
		wood: spec.wood,
		woodTop: lighten(spec.wood, 0.28),
		table: spec.wood,
		tableTop: lighten(spec.wood, 0.28),
		counter: lighten(spec.wood, 0.12),
		counterTop: lighten(spec.wood, 0.28),
		rug: spec.rug,
		rugRing: lighten(spec.rug, 0.2),
		sofa: spec.sofa,
		cushion: lighten(spec.accent, 0.15),
		accent: spec.accent,
		accentSoft: rgbaFromHex(spec.accent, 0.16),
		link: spec.accent,
		lightPool: spec.glow,
		lampGlow: spec.glow,
	};
}

/** Palette for a look before per-surface user overrides. */
export function presetPalette(base: FloorTheme, presetId: string): Palette {
	const preset = OFFICE_PRESETS.find((p) => p.id === presetId) ?? STUDIO_PRESET;
	const basePalette = THEMES[base];
	if (preset.id === "studio") return basePalette;
	return { ...basePalette, ...buildPresetPalette(preset[base]) };
}

export function resolveOfficePalette(base: FloorTheme, style: OfficeStyle): Palette {
	return { ...presetPalette(base, style.preset), ...style.overrides };
}

// ── backdrops ──────────────────────────────────────────────────────────────

export interface BackdropPreset {
	id: string;
	name: string;
	css: string;
	/** Solid colour used for fog and when only one colour is needed. */
	color: string;
}

export const BACKDROP_PRESETS: readonly BackdropPreset[] = [
	{
		id: "dusk",
		name: "Dusk",
		css: "linear-gradient(180deg, #241b38 0%, #6b3455 55%, #d97757 100%)",
		color: "#4b2c4c",
	},
	{
		id: "midnight",
		name: "Midnight",
		css: "linear-gradient(180deg, #070b1a 0%, #14294b 100%)",
		color: "#0d1c36",
	},
	{
		id: "forest",
		name: "Forest",
		css: "linear-gradient(180deg, #0e241b 0%, #28563e 100%)",
		color: "#1b3f2c",
	},
	{
		id: "sand",
		name: "Sand",
		css: "linear-gradient(180deg, #f5e7cf 0%, #d5b184 100%)",
		color: "#e8d4b3",
	},
	{
		id: "aurora",
		name: "Aurora",
		css: "linear-gradient(180deg, #0b1d2e 0%, #175452 60%, #4ba38b 100%)",
		color: "#173d40",
	},
];

export interface ResolvedBackdrop {
	kind: "default" | "solid" | "gradient" | "image";
	/** CSS background (colour or gradient). */
	css: string;
	/** Solid representative colour for scene fog and scrims. */
	color: string;
	/** Resolved image URL when kind === "image". */
	image?: string;
	/** How strongly the backdrop shows, 0..1. */
	strength: number;
}

export function resolveOfficeBackdrop(
	base: FloorTheme,
	style: OfficeStyle,
	resolveImageSrc?: (value: string) => string,
): ResolvedBackdrop {
	if (style.backdrop === "default") {
		return { kind: "default", css: "", color: THEMES[base].wallDeep, strength: 1 };
	}
	if (style.backdrop === "custom") {
		return {
			kind: "solid",
			css: style.backdropColor,
			color: style.backdropColor,
			strength: 1,
		};
	}
	if (style.backdrop === "image" && style.backdropImage !== "") {
		const resolved = resolveImageSrc ? resolveImageSrc(style.backdropImage) : style.backdropImage;
		return {
			kind: "image",
			css: "",
			color: THEMES[base].wallDeep,
			image: resolved,
			strength: style.backdropStrength,
		};
	}
	const preset = BACKDROP_PRESETS.find((p) => p.id === style.backdrop);
	if (preset) {
		return { kind: "gradient", css: preset.css, color: preset.color, strength: 1 };
	}
	return { kind: "default", css: "", color: THEMES[base].wallDeep, strength: 1 };
}
