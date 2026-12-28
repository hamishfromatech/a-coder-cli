import { ChevronDown, RefreshCw } from "lucide-react";
import { useMemo } from "react";
import { useAvailableModels } from "../../../hooks/useAvailableModels";

interface Props {
	provider: string | undefined;
	modelId: string | undefined;
	onUpdateField: (path: string, value: unknown) => void;
}

/**
 * Single grouped dropdown that sets both `defaultProvider` and `defaultModel`
 * at once. Backed by `rpc.getAvailableModels()` so users pick from what the
 * engine actually supports — no typing raw IDs.
 */
export function DefaultModelPicker({
	provider,
	modelId,
	onUpdateField,
}: Props) {
	const { models, loadError, refreshing, refresh } = useAvailableModels();

	const grouped = useMemo(() => {
		const byProvider = new Map<string, Array<(typeof models)[number]>>();
		for (const m of models) {
			const list = byProvider.get(m.provider) ?? [];
			list.push(m);
			byProvider.set(m.provider, list);
		}
		// Sort providers alphabetically; sort models within by name.
		const entries = Array.from(byProvider.entries()).sort(([a], [b]) =>
			a.localeCompare(b),
		);
		for (const [, list] of entries) {
			list.sort((a, b) =>
				(a.name ?? a.id).localeCompare(b.name ?? b.id),
			);
		}
		return entries;
	}, [models]);

	const currentValue = provider && modelId ? `${provider}:${modelId}` : "";

	function handleChange(e: React.ChangeEvent<HTMLSelectElement>) {
		const value = e.target.value;
		if (!value) return;
		const sep = value.indexOf(":");
		if (sep === -1) return;
		const nextProvider = value.slice(0, sep);
		const nextId = value.slice(sep + 1);
		onUpdateField("defaultProvider", nextProvider);
		onUpdateField("defaultModel", nextId);
	}

	if (loadError) {
		return (
			<div className="rounded-md bg-pi-error-soft px-3 py-2 text-2xs text-pi-error transition-smooth">
				Couldn't load models: {loadError}
			</div>
		);
	}

	if (models.length === 0) {
		return (
			<div className="rounded-md bg-pi-surface-raised px-3 py-2 text-2xs text-pi-text-muted shadow-ring transition-smooth">
				Loading models…
			</div>
		);
	}

	// Find the display label of the current selection (if any).
	const currentLabel = (() => {
		if (!provider || !modelId) return "Pick a model…";
		const m = models.find(
			(x) => x.provider === provider && x.id === modelId,
		);
		if (m) return `${provider} · ${m.name ?? m.id}`;
		// The current value isn't in the list — still show it but flag it.
		return `${provider} · ${modelId} (not available)`;
	})();

	return (
		<div className="relative w-72 max-w-full">
			<select
				value={currentValue}
				onChange={handleChange}
				aria-label="Default model"
				className={`w-full appearance-none rounded-md bg-pi-surface-raised px-3 py-1.5 pr-14 text-xs font-medium text-pi-text shadow-ring transition-smooth focus:shadow-focus focus:outline-none`}
			>
				{!currentValue && <option value="">{currentLabel}</option>}
				{grouped.map(([prov, list]) => (
					<optgroup key={prov} label={prov}>
						{list.map((m) => {
							const value = `${m.provider}:${m.id}`;
							return (
								<option key={value} value={value}>
									{m.name ?? m.id}
									{m.reasoning ? "  ✦" : ""}
								</option>
							);
						})}
					</optgroup>
				))}
			</select>
			<ChevronDown className="pointer-events-none absolute right-8 top-1/2 h-3 w-3 -translate-y-1/2 text-pi-text-muted transition-smooth" />
			<button
				type="button"
				onClick={() => refresh()}
				disabled={refreshing}
				aria-label={refreshing ? "Refreshing models" : "Refresh models"}
				title="Refresh models"
				className="absolute right-1 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded text-pi-text-muted transition-hover hover:bg-pi-surface-overlay hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none disabled:opacity-50"
			>
				<RefreshCw className={`h-3 w-3 ${refreshing ? "animate-spin" : ""}`} aria-hidden />
			</button>
		</div>
	);
}
