import type { Config } from "tailwindcss";

const config: Config = {
	content: [
		"./index.html",
		"./src/**/*.{js,ts,jsx,tsx}",
		"../packages/platform/plugins/**/*.{js,ts,jsx,tsx}",
		"../virtual-office-ui/src/**/*.{js,ts,jsx,tsx}",
	],
	darkMode: "class",
	theme: {
		extend: {
			colors: {
				"pi-bg": "rgb(var(--pi-bg-rgb) / <alpha-value>)",
				"pi-surface": "rgb(var(--pi-surface-rgb) / <alpha-value>)",
				"pi-surface-raised": "rgb(var(--pi-surface-raised-rgb) / <alpha-value>)",
				"pi-surface-overlay": "rgb(var(--pi-surface-overlay-rgb) / <alpha-value>)",
				"pi-border": "var(--pi-border)",
				"pi-border-strong": "var(--pi-border-strong)",
				"pi-text": "rgb(var(--pi-text-rgb) / <alpha-value>)",
				"pi-text-secondary": "rgb(var(--pi-text-secondary-rgb) / <alpha-value>)",
				"pi-text-muted": "rgb(var(--pi-text-muted-rgb) / <alpha-value>)",
				"pi-text-faint": "rgb(var(--pi-text-faint-rgb) / <alpha-value>)",
				"pi-accent": "rgb(var(--pi-accent-rgb) / <alpha-value>)",
				"pi-accent-foreground": "rgb(var(--pi-accent-foreground-rgb) / <alpha-value>)",
				"pi-accent-hover": "rgb(var(--pi-accent-hover-rgb) / <alpha-value>)",
				"pi-accent-soft": "var(--pi-accent-soft)",
				"pi-accent-ring": "var(--pi-accent-ring)",
				"pi-user": "rgb(var(--pi-user-rgb) / <alpha-value>)",
				"pi-assistant": "rgb(var(--pi-assistant-rgb) / <alpha-value>)",
				"pi-tool": "rgb(var(--pi-tool-rgb) / <alpha-value>)",
				"pi-success": "rgb(var(--pi-success-rgb) / <alpha-value>)",
				"pi-warning": "rgb(var(--pi-warning-rgb) / <alpha-value>)",
				"pi-error": "rgb(var(--pi-error-rgb) / <alpha-value>)",
				"pi-error-soft": "var(--pi-error-soft)",
			},
			// One `borderRadius` block: a second one later in this object replaced this
			// whole scale, so every `rounded-pi-*` utility was silently dropped.
			borderRadius: {
				"pi-xs": "var(--pi-radius-xs)",
				"pi-sm": "var(--pi-radius-sm)",
				"pi-md": "var(--pi-radius-md)",
				"pi-lg": "var(--pi-radius-lg)",
				"pi-xl": "var(--pi-radius-xl)",
				"pi-2xl": "var(--pi-radius-2xl)",
				// Softer than Tailwind's defaults for panels and sheets.
				xl: "10px",
				"2xl": "12px",
			},
			fontFamily: {
				sans: ["var(--font-sans)"],
				mono: ["var(--font-mono)"],
				// Display face for page titles and names (themes may override the stack).
				serif: ["var(--font-display)"],
			},
			boxShadow: {
				// Flat, not boxed: in-panel structure is a hairline ring with only the
				// faintest ambient lift. Neutral, never warm-tinted.
				card: "0 0 0 1px var(--pi-border), 0 1px 2px rgba(0,0,0,0.06)",
				"card-hover":
					"0 0 0 1px var(--pi-border-strong), 0 4px 16px rgba(0,0,0,0.22)",
				// Borderless elevation — the overlay floats on a layered soft shadow,
				// no hard 1px ring. The shadow alone defines the edge.
				overlay:
					"0 1px 1px rgba(0,0,0,0.04), 0 4px 12px rgba(0,0,0,0.16), 0 16px 48px rgba(0,0,0,0.28)",
				// Accent focus ring.
				focus:
					"0 0 0 1px var(--pi-accent), 0 0 0 3px var(--pi-accent-ring)",
				"focus-inner": "0 0 0 1px var(--pi-accent-ring)",
				// Hairline rings used for controls and in-panel structure.
				ring: "0 0 0 1px var(--pi-border)",
				"ring-strong": "0 0 0 1px var(--pi-border-strong)",
				"ring-accent": "0 0 0 1px var(--pi-accent)",
				"ring-accent-2": "0 0 0 2px var(--pi-accent)",
				"ring-error": "0 0 0 1px var(--pi-error)",
			},
			fontSize: {
				// Slightly larger, business-readable UI scale. Tailwind's default
				// `xs` (12px) was too small for dense settings and capability pages.
				"4xs": ["10.5px", { lineHeight: "1.45" }],
				"3xs": ["11.5px", { lineHeight: "1.45" }],
				"2xs": ["12.5px", { lineHeight: "1.45" }],
				xs: ["13px", { lineHeight: "1.5" }],
				sm: ["15px", { lineHeight: "1.5" }],
			},
			maxWidth: {
				// Modal / panel widths.
				xs: "20rem",
				sm: "24rem",
				md: "28rem",
				lg: "32rem",
				xl: "40rem",
				"2xl": "48rem",
				"3xl": "56rem",
				"4xl": "64rem",
				chat: "48rem",
				toast: "24rem",
			},
			maxHeight: {
				overlay: "min(80vh, 48rem)",
				"overlay-sm": "min(60vh, 24rem)",
			},
			minHeight: {
				"git-empty": "7.5rem",
			},
			// Named z-order ladder. Floating surfaces take a rung from here,
			// never an ad-hoc z-50/z-[80]: overlay bugs came from two surfaces
			// picking the same arbitrary value.
			zIndex: {
				content: "2",
				backdrop: "60",
				modal: "70",
				popover: "80",
				"over-modal": "90",
				switcher: "100",
				toast: "110",
				boot: "1200",
				zoom: "2000",
			},
		},
	},
	plugins: [require("@tailwindcss/typography")],
};

export default config;
