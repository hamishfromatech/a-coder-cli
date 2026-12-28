import { useCallback, useEffect, useRef, useState } from "react";
import * as rpc from "../lib/rpc";
import { refreshModelCatalog } from "../lib/model-catalog";

export interface AvailableModel {
	readonly id: string;
	readonly name?: string;
	readonly provider: string;
	readonly reasoning?: boolean;
	readonly contextWindow?: number;
}

/**
 * Available engine models with a live catalog refresh. Cached models paint
 * immediately, then a shared dynamic-provider refresh updates the list; a
 * manual refresh forces a fresh provider pass.
 */
export function useAvailableModels() {
	const [models, setModels] = useState<AvailableModel[]>([]);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [refreshing, setRefreshing] = useState(false);
	const mountedRef = useRef(true);
	const requestSeq = useRef(0);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
		};
	}, []);

	const readCatalog = useCallback(async (): Promise<AvailableModel[]> => {
		const result = await rpc.getAvailableModels();
		return [...((result?.models ?? []) as AvailableModel[])].sort(
			(a, b) =>
				a.provider.localeCompare(b.provider) ||
				(a.name ?? a.id).localeCompare(b.name ?? b.id),
		);
	}, []);

	const refresh = useCallback(
		(force = false) => {
			const seq = ++requestSeq.current;
			if (force && mountedRef.current) {
				setRefreshing(true);
				setLoadError(null);
			}
			void (async () => {
				try {
					if (force) {
						await refreshModelCatalog(true);
					} else {
						// Paint the cached catalog first, then update from the live pass.
						try {
							const cached = await readCatalog();
							if (mountedRef.current && seq === requestSeq.current) setModels(cached);
						} catch {
							// The re-read below reports a persistent error.
						}
						await refreshModelCatalog(false);
					}
					const list = await readCatalog();
					if (mountedRef.current && seq === requestSeq.current) {
						setModels(list);
						setLoadError(null);
					}
				} catch (error) {
					if (mountedRef.current && seq === requestSeq.current) {
						setLoadError(error instanceof Error ? error.message : String(error));
					}
				} finally {
					if (mountedRef.current && seq === requestSeq.current) setRefreshing(false);
				}
			})();
		},
		[readCatalog],
	);

	useEffect(() => {
		refresh(false);
		const onAuthChanged = () => refresh(true);
		const onFocus = () => refresh(false);
		window.addEventListener("a-coder:auth-changed", onAuthChanged);
		window.addEventListener("focus", onFocus);
		return () => {
			window.removeEventListener("a-coder:auth-changed", onAuthChanged);
			window.removeEventListener("focus", onFocus);
			requestSeq.current++;
		};
	}, [refresh]);

	return {
		models,
		loadError,
		refreshing,
		refresh: () => refresh(true),
	};
}
