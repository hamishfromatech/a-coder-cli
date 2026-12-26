import { ChevronDown, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import * as rpc from "../../../lib/rpc";

/** Keyless local chat providers; scripts are not allowed to call cloud chat models. */
const LOCAL_CHAT_PROVIDERS = new Set([
	"lm-studio",
	"llama-cpp",
	"ollama",
	"unsloth",
	"vllm",
	"sglang",
]);

interface RawModel {
	id: string;
	name?: string;
	provider: string;
}

interface Option {
	provider: string;
	id: string;
	name: string;
	detail?: string;
}

interface Props {
	kind: "chat" | "decision";
	/** "provider/modelId", or undefined for automatic. */
	value: string | undefined;
	onChange: (value: string | undefined) => void;
	disabled?: boolean;
}

/** Model picker for recipe defaults. Chat lists only local providers; decision lists System One models. */
export function RecipeModelPicker({ kind, value, onChange, disabled }: Props) {
	const [models, setModels] = useState<Option[]>([]);
	const [loading, setLoading] = useState(true);
	const [refreshing, setRefreshing] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(
		async (force = false) => {
			if (force) setRefreshing(true);
			setError(null);
			try {
				if (force) await rpc.refreshModels();
				if (kind === "chat") {
					const result = await rpc.getAvailableModels();
					const raw = (result?.models ?? []) as RawModel[];
					setModels(
						raw
							.filter((model) => LOCAL_CHAT_PROVIDERS.has(model.provider))
							.map((model) => ({ provider: model.provider, id: model.id, name: model.name ?? model.id })),
					);
				} else {
					const result = await rpc.getDecisionModels();
					setModels(
						(result.models ?? []).map((model) => ({
							provider: model.provider,
							id: model.id,
							name: model.name,
							detail: `${(model.contextWindow / 1000).toFixed(0)}K${model.input.includes("image") ? " · vision" : ""}`,
						})),
					);
				}
			} catch (caught) {
				setError(caught instanceof Error ? caught.message : String(caught));
			} finally {
				setLoading(false);
				setRefreshing(false);
			}
		},
		[kind],
	);

	useEffect(() => {
		void load(false);
	}, [load]);

	useEffect(() => {
		const onAuthChanged = () => void load(false);
		window.addEventListener("a-coder:auth-changed", onAuthChanged);
		return () => window.removeEventListener("a-coder:auth-changed", onAuthChanged);
	}, [load]);

	const grouped = useMemo(() => {
		const byProvider = new Map<string, Option[]>();
		for (const model of models) {
			const list = byProvider.get(model.provider) ?? [];
			list.push(model);
			byProvider.set(model.provider, list);
		}
		const entries = Array.from(byProvider.entries()).sort(([a], [b]) => a.localeCompare(b));
		for (const [, list] of entries) list.sort((a, b) => a.name.localeCompare(b.name));
		return entries;
	}, [models]);

	const selected = value ?? "";
	const known = models.some((model) => `${model.provider}/${model.id}` === selected);
	const missing = selected !== "" && !loading && !known;
	const label = kind === "chat" ? "Recipe local model" : "Recipe decision model";
	const automaticLabel = kind === "chat" ? "Automatic (first local model)" : "Automatic (first available)";

	return (
		<div className="space-y-1.5">
			<div className="relative w-72 max-w-full">
				<select
					value={selected}
					onChange={(event) => onChange(event.target.value || undefined)}
					disabled={disabled}
					aria-label={label}
					className="w-full appearance-none rounded-md bg-pi-surface-raised px-3 py-1.5 pr-14 text-xs font-medium text-pi-text shadow-ring transition-smooth focus:shadow-focus focus:outline-none disabled:opacity-50"
				>
					<option value="">{automaticLabel}</option>
					{missing && <option value={selected}>{selected} (not available)</option>}
					{grouped.map(([provider, list]) => (
						<optgroup key={provider} label={provider}>
							{list.map((model) => {
								const optionValue = `${model.provider}/${model.id}`;
								return (
									<option key={optionValue} value={optionValue}>
										{model.name}
										{model.detail ? ` · ${model.detail}` : ""}
									</option>
								);
							})}
						</optgroup>
					))}
				</select>
				<ChevronDown className="pointer-events-none absolute right-9 top-1/2 h-3 w-3 -translate-y-1/2 text-pi-text-muted" />
				<button
					type="button"
					onClick={() => void load(true)}
					disabled={disabled || refreshing}
					aria-label={`Refresh ${label.toLowerCase()} options`}
					title={`Refresh ${label.toLowerCase()} options`}
					className="absolute right-1 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded text-pi-text-muted transition-hover hover:bg-pi-surface-overlay hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none disabled:opacity-50"
				>
					<RefreshCw className={`h-3 w-3 ${refreshing ? "animate-spin" : ""}`} />
				</button>
			</div>
			{error && <p className="max-w-72 break-all text-2xs text-pi-error">Couldn't load models: {error}</p>}
			{!error && !loading && models.length === 0 && (
				<p className="max-w-72 text-2xs leading-relaxed text-pi-text-muted">
					{kind === "chat"
						? "No local chat models found. Start Ollama / LM Studio, or refresh after pulling one."
						: "No decision models found. Pull a local System One model or configure a decision provider."}
				</p>
			)}
		</div>
	);
}
