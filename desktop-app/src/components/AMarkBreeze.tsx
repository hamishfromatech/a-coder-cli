import { useEffect, useMemo, useRef } from "react";
import aMarkUrl from "../assets/a-mark.png";
import { useBrandInk } from "../lib/wing-breeze/brand-ink";
import {
	A_MARK_DISSOLVE_MS,
	A_MARK_REST_DISSOLVE,
	A_MARK_SETTINGS,
} from "../lib/wing-breeze/a-mark";
import type { MountedWingBreeze } from "../lib/wing-breeze/dom";
import { WingBreeze } from "../lib/wing-breeze/wing-breeze";

/**
 * The A-Coder mark as a dissolving dot field. The host sets its own size and
 * colour; `dissolving` drives the whole mark to 100% and calls `onDissolveEnd`
 * on the same clock the parent uses for its phase change.
 */
export function AMarkBreeze({
	className,
	dissolving = false,
	onDissolveEnd,
}: {
	className?: string;
	dissolving?: boolean;
	onDissolveEnd?: () => void;
}) {
	const hostRef = useRef<HTMLDivElement | null>(null);
	const apiRef = useRef<MountedWingBreeze | null>(null);
	const ink = useBrandInk(hostRef);
	const settings = useMemo(() => ({ ...A_MARK_SETTINGS, ink }), [ink]);
	const doneRef = useRef(onDissolveEnd);
	doneRef.current = onDissolveEnd;

	useEffect(() => {
		if (!dissolving) {
			apiRef.current?.update({ dissolve: { strengthPct: A_MARK_REST_DISSOLVE } });
			return;
		}
		const api = apiRef.current;
		let raf = 0;
		if (api) {
			const startedAt = performance.now();
			const step = (now: number) => {
				const k = Math.min(1, (now - startedAt) / A_MARK_DISSOLVE_MS);
				const eased = k * k * (3 - 2 * k);
				api.update({
					dissolve: {
						strengthPct: A_MARK_REST_DISSOLVE + (100 - A_MARK_REST_DISSOLVE) * eased,
					},
				});
				if (k < 1) raf = requestAnimationFrame(step);
			};
			raf = requestAnimationFrame(step);
		}
		const id = window.setTimeout(() => doneRef.current?.(), A_MARK_DISSOLVE_MS + 50);
		return () => {
			cancelAnimationFrame(raf);
			window.clearTimeout(id);
		};
	}, [dissolving]);

	return (
		<div
			ref={hostRef}
			aria-hidden
			className={className}
			style={{ color: "var(--pi-accent)" }}
		>
			<WingBreeze
				className="block h-full w-full"
				onReady={(api) => {
					apiRef.current = api;
				}}
				settings={settings}
				src={aMarkUrl}
			/>
		</div>
	);
}
