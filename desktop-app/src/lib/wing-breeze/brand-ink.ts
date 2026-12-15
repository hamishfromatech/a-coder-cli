import { useEffect, useState } from "react";

const FALLBACK_DARK = "#2e7fff";
const FALLBACK_LIGHT = "#0053fd";

/** Root attributes that can change the accent: theme, custom skin, or a style write. */
const INK_ATTRIBUTES = ["class", "style", "data-theme"];

function resolveBrandInk(element?: HTMLElement | null): string {
	if (typeof document === "undefined") return FALLBACK_LIGHT;

	// Resolve through a real element so color-mix(), hsl() and oklch() skins
	// become an rgb()/color(srgb ...) value the engine can parse.
	if (element) {
		const computed = getComputedStyle(element).color.trim();
		if (computed && computed !== "rgba(0, 0, 0, 0)" && computed !== "transparent") {
			return computed;
		}
	}

	const root = document.documentElement;
	const style = getComputedStyle(root);
	const accent = style.getPropertyValue("--pi-accent").trim();
	if (accent) return accent;
	return root.classList.contains("light") ? FALLBACK_LIGHT : FALLBACK_DARK;
}

/** The live accent ink, re-read when the theme or accent changes. */
export function useBrandInk(elementRef?: { current: HTMLElement | null }): string {
	const [ink, setInk] = useState(() => resolveBrandInk(elementRef?.current));

	useEffect(() => {
		const read = () => setInk(resolveBrandInk(elementRef?.current));
		read();
		if (typeof MutationObserver === "undefined") return;
		const observer = new MutationObserver(read);
		observer.observe(document.documentElement, { attributeFilter: INK_ATTRIBUTES, attributes: true });
		return () => observer.disconnect();
	}, [elementRef]);

	return ink;
}
