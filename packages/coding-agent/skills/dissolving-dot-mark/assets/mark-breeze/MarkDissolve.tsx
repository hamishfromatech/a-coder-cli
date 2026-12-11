import { useEffect, useMemo, useRef } from "react";
import type { DeepPartial, WingBreezeSettings } from "./engine";
import type { MountedWingBreeze } from "./dom";
import { WingBreeze } from "./wing-breeze";

/**
 * Drop-in React wrapper. Give it a transparent mark, a preset, and a
 * `dissolving` flag; it holds the last frame and calls `onDissolveEnd` on the
 * same clock the caller uses to unmount the hero.
 */
export function MarkDissolve({
	src,
	settings,
	ink,
	className,
	dissolving = false,
	onDissolveEnd,
}: {
	src: string;
	settings: DeepPartial<WingBreezeSettings>;
	/** Optional tint; omit to use the source picture's own colour. */
	ink?: string;
	className?: string;
	dissolving?: boolean;
	onDissolveEnd?: () => void;
}) {
	const api = useRef<MountedWingBreeze | null>(null);
	const done = useRef(onDissolveEnd);
	done.current = onDissolveEnd;
	const merged = useMemo(
		() => (ink ? { ...settings, ink } : settings),
		[settings, ink],
	);
	const rest = settings.dissolve?.strengthPct ?? 0;

	useEffect(() => {
		if (!dissolving) {
			api.current?.update({ dissolve: { strengthPct: rest } });
			return;
		}
		let raf = 0;
		if (api.current) {
			const started = performance.now();
			const step = (now: number) => {
				const k = Math.min(1, (now - started) / 1100);
				const eased = k * k * (3 - 2 * k);
				api.current?.update({
					dissolve: { strengthPct: rest + (100 - rest) * eased },
				});
				if (k < 1) raf = requestAnimationFrame(step);
			};
			raf = requestAnimationFrame(step);
		}
		const id = window.setTimeout(() => done.current?.(), 1150);
		return () => {
			cancelAnimationFrame(raf);
			window.clearTimeout(id);
		};
	}, [dissolving, rest]);

	return (
		<WingBreeze
			className={className}
			onReady={(mounted) => {
				api.current = mounted;
			}}
			settings={merged}
			src={src}
		/>
	);
}
