import { ChevronDown, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import * as rpc from "../../../lib/rpc";

interface Props {
	/** "provider/modelId", or empty/undefined to follow the chat model. */
	value: string | undefined;
	onChange: (value: string) => void;
	disabled?: boolean;
}

/**
 * Model picker for inline completions.
 *
 * The engine filters this list to providers with a real fill-in-the-middle endpoint
 * (Mistral, DeepSeek beta, Ollama, llama.cpp, LM Studio, vLLM, LiteLLM, Unsloth, SGLang),
 * because picking a chat model here would be accepted and then refused on every keystroke.
 * The list comes from the engine rather than a copied table, so it stays correct.
 */
export function FimModelPicker({ value, onChange, disabled }: Props) {
	const [models, setModels] = useState<rpc.FimModel[]>([]);
	const [sessionModel, setSessionModel] = useState<string | null>(null);
	const [loading, setLoading] = useState(true);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [refreshing, setRefreshing] = useState(false);

	const refresh = useCallback((force = false) => {
		if (force) setRefreshing(true);
		setLoadError(null);
		const load = force ? rpc.refreshModels().then(() => rpc.getFimModels()) : rpc.getFimModels();
		load
			.then((result) => {
				setModels(result.models ?? []);
				setSessionModel(result.sessionModel ?? null);
			})
			.catch((error: unknown) => setLoadError(error instanceof Error ? error.message : String(error)))
			.finally(() => {
				setLoading(false);
				setRefreshing(false);
			});
	}, []);

	useEffect(() => refresh(false), [refresh]);

	useEffect(() => {
		const onAuthChanged = () => refresh(false);
		window.addEventListener("a-coder:auth-changed", onAuthChanged);
		return () => window.removeEventListener("a-coder:auth-changed", onAuthChanged);
	}, [refresh]);

	const grouped = useMemo(() => {
		const byProvider = new Map<string, rpc.FimModel[]>();
		for (const model of models) {
			const list = byProvider.get(model.provider) ?? [];
			list.push(model);
			byProvider.set(model.provider, list);
		}
		const entries = Array.from(byProvider.entries()).sort(([a], [b]) => a.localeCompare(b));
		for (const [, list] of entries) list.sort((a, b) => (a.name ?? a.id).localeCompare(b.name ?? b.id));
		return entries;
	}, [models]);

	const selected = value ?? "";
	const sessionSupportsFim = sessionModel !== null && models.some((m) => `${m.provider}/${m.id}` === sessionModel);
	// A selection that is not in the list is still worth showing: the provider may be
	// momentarily signed out or its model catalog still loading, and silently switching
	// the user to "follow the chat model" would change what answers their completions.
	const selectionMissing = selected !== "" && models.length > 0 && !models.some((m) => `${m.provider}/${m.id}` === selected);

	return (
		<div className="space-y-2">
			<div className="relative">
				<select
					value={selected}
					onChange={(event) => onChange(event.target.value)}
					disabled={disabled}
					aria-label="Completion model"
					className="w-full appearance-none rounded-md bg-pi-surface-raised px-3 py-1.5 pr-16 text-xs font-medium text-pi-text shadow-ring transition-smooth focus:shadow-focus focus:outline-none disabled:opacity-50"
				>
					<option value="">Follow the chat model</option>
					{selectionMissing && <option value={selected}>{selected} (not available)</option>}
					{grouped.map(([provider, list]) => (
						<optgroup key={provider} label={provider}>
							{list.map((model) => {
								const optionValue = `${model.provider}/${model.id}`;
								return (
									<option key={optionValue} value={optionValue}>
										{model.name ?? model.id}
									</option>
								);
							})}
						</optgroup>
					))}
				</select>
				<ChevronDown className="pointer-events-none absolute right-9 top-1/2 h-3 w-3 -translate-y-1/2 text-pi-text-muted transition-smooth" />
				<button
					type="button"
					onClick={() => refresh(true)}
					disabled={disabled || refreshing}
					aria-label="Refresh completion models"
					title="Refresh completion models"
					className="absolute right-1 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded text-pi-text-muted transition-hover hover:bg-pi-surface-overlay hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none disabled:opacity-50"
				>
					<RefreshCw className={`h-3 w-3 ${refreshing ? "animate-spin" : ""}`} />
				</button>
			</div>

			{loadError && (
				<p className="text-2xs leading-relaxed text-pi-error">Couldn't load completion models: {loadError}</p>
			)}
			{!loadError && !loading && models.length === 0 && (
				<p className="text-2xs leading-relaxed text-pi-text-muted">
					No FIM-capable model is available. Add a key for Mistral or DeepSeek, or point the
					Ollama / llama.cpp / LM Studio address at a running local server.
				</p>
			)}
			{loading && models.length === 0 && (
				<p className="text-2xs leading-relaxed text-pi-text-muted">Loading completion models…</p>
			)}
			{!selected && sessionModel && !sessionSupportsFim && (
				<p className="text-2xs leading-relaxed text-pi-warning">
					The chat model ({sessionModel}) has no fill-in-the-middle endpoint, so completions stay
					silent until you pick one here.
				</p>
			)}
			{selectionMissing && (
				<p className="text-2xs leading-relaxed text-pi-text-muted">
					The saved model is not in the current list; it may need a sign-in or the provider's
					catalog may still be loading.
				</p>
			)}
			{selected && !selectionMissing && (
				<p className="text-2xs leading-relaxed text-pi-text-muted">
					Used only for inline completions; the chat still uses its own model.
				</p>
			)}
		</div>
	);
}
