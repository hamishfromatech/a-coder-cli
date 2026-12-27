import { Check, Search, Sparkles, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import * as rpc from "../../../lib/rpc";

interface RawModel {
	id: string;
	name?: string;
	provider: string;
	reasoning?: boolean;
	contextWindow?: number;
	maxTokens?: number;
}

interface Props {
	enabled: string[] | undefined;
	onChange: (next: string[]) => void;
}

function modelKey(model: RawModel): string {
	return `${model.provider}/${model.id}`;
}

/** Match an enabledModels pattern (`provider/model`, bare id, or `*` glob). */
function matchesPattern(pattern: string, ref: string, id: string): boolean {
	const values = [ref.toLowerCase(), id.toLowerCase()];
	const candidates = [pattern.toLowerCase()];
	// Older builds of this picker wrote `provider:id`; accept that form too
	// without breaking bare model ids that contain colons.
	if (/^[^/:]+:[^/]+$/.test(pattern)) {
		candidates.push(pattern.replace(":", "/").toLowerCase());
	}
	return candidates.some((needle) => {
		if (values.includes(needle)) return true;
		return needle.includes("*") && values.some((value) => globMatch(needle, value));
	});
}

function globMatch(pattern: string, value: string): boolean {
	let p = 0;
	let v = 0;
	let star = -1;
	let matched = 0;
	while (v < value.length) {
		if (p < pattern.length && pattern[p] === value[v]) {
			p += 1;
			v += 1;
		} else if (p < pattern.length && pattern[p] === "*") {
			star = p;
			p += 1;
			matched = v;
		} else if (star !== -1) {
			p = star + 1;
			matched += 1;
			v = matched;
		} else {
			return false;
		}
	}
	while (p < pattern.length && pattern[p] === "*") p += 1;
	return p === pattern.length;
}

/**
 * Searchable multi-select over the cli engine's available models. Replaces the
 * raw text-list of `enabledModels` patterns with a checkable list.
 *
 * Saving writes `provider/id` strings back to settings.json. An empty list is
 * the engine's "no filter" state — every available model stays enabled.
 */
export function ModelsPicker({ enabled, onChange }: Props) {
	const [models, setModels] = useState<RawModel[]>([]);
	const [query, setQuery] = useState("");
	const [loadError, setLoadError] = useState<string | null>(null);

	// Read once on mount and whenever the engine reconnects. Re-fetch via the
	// /reload flow if the user reopens settings later.
	const refresh = useCallback(() => {
		let cancelled = false;
		setLoadError(null);
		rpc
			.getAvailableModels()
			.then((res) => {
				if (cancelled) return;
				const list = (res?.models ?? []) as RawModel[];
				setModels(list);
			})
			.catch((e) => {
				if (cancelled) return;
				setLoadError(String(e));
			});
		return () => {
			cancelled = true;
		};
	}, []);

	useEffect(refresh, [refresh]);

	useEffect(() => {
		const onAuthChanged = () => refresh();
		window.addEventListener("a-coder:auth-changed", onAuthChanged);
		return () => window.removeEventListener("a-coder:auth-changed", onAuthChanged);
	}, [refresh]);

	const patterns = useMemo(() => enabled ?? [], [enabled]);
	const unrestricted = patterns.length === 0;

	const enabledModel = useCallback(
		(model: RawModel): boolean => {
			if (unrestricted) return true;
			const ref = modelKey(model);
			return patterns.some((pattern) => matchesPattern(pattern, ref, model.id));
		},
		[patterns, unrestricted],
	);

	const enabledCount = useMemo(
		() => (unrestricted ? models.length : models.filter((model) => enabledModel(model)).length),
		[enabledModel, models, unrestricted],
	);

	const filtered = useMemo(() => {
		const q = query.trim().toLowerCase();
		if (!q) return models;
		return models.filter((m) => {
			return (
				m.id.toLowerCase().includes(q) ||
				(m.name ?? "").toLowerCase().includes(q) ||
				m.provider.toLowerCase().includes(q)
			);
		});
	}, [models, query]);

	const toggle = (model: RawModel) => {
		if (models.length === 0) return;
		const next = new Set(models.filter((entry) => enabledModel(entry)).map(modelKey));
		const key = modelKey(model);
		if (next.has(key)) next.delete(key);
		else next.add(key);
		onChange(next.size === models.length ? [] : Array.from(next).sort());
	};

	const enableAll = () => {
		onChange([]);
	};

	const clearSearch = () => setQuery("");

	return (
		<div className="space-y-3">
			<div className="relative">
				<Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-pi-text-faint transition-smooth" />
				<input
					type="text"
					value={query}
					onChange={(e) => setQuery(e.target.value)}
					placeholder="Search models…"
					aria-label="Search models"
					className="w-full rounded-md bg-pi-surface-raised py-1.5 pl-8 pr-8 text-xs text-pi-text placeholder:text-pi-text-faint shadow-ring transition-smooth focus:shadow-focus focus:outline-none"
				/>
				{query && (
					<button
						type="button"
						onClick={clearSearch}
						aria-label="Clear model search"
						className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-pi-text-faint transition-hover active-press hover:text-pi-text"
					>
						<X className="h-3 w-3" />
					</button>
				)}
			</div>

			<div className="flex flex-wrap items-center justify-between gap-2 text-2xs text-pi-text-muted">
				<span>
					{models.length === 0
						? "No models"
						: unrestricted
							? `All ${models.length} model${models.length === 1 ? "" : "s"} enabled`
							: `${enabledCount} of ${models.length} enabled`}
				</span>
				<button
					type="button"
					onClick={enableAll}
					disabled={models.length === 0 || unrestricted}
					className="rounded px-1.5 py-0.5 text-3xs font-medium transition-hover active-press hover:bg-pi-accent-soft disabled:cursor-default disabled:opacity-40"
				>
					Enable all
				</button>
			</div>

			{loadError ? (
				<div className="rounded-md bg-pi-error-soft px-3 py-2 text-2xs text-pi-error transition-smooth">
					Couldn't load models: {loadError}
				</div>
			) : models.length === 0 ? (
				<div className="rounded-md bg-pi-surface-raised px-3 py-3 text-center text-2xs text-pi-text-muted shadow-ring transition-smooth">
					No models found. Sign in to a provider first.
				</div>
			) : filtered.length === 0 ? (
				<div className="rounded-md bg-pi-surface-raised px-3 py-3 text-center text-2xs text-pi-text-muted shadow-ring transition-smooth">
					No models match your search.
				</div>
			) : (
				<ul className="max-h-72 space-y-1 overflow-y-auto rounded-md bg-pi-surface-raised p-1 shadow-ring transition-smooth hover:shadow-card-hover">
					{filtered.map((m) => {
						const key = modelKey(m);
						const enabled = enabledModel(m);
						return (
							<li key={key}>
								<button
									type="button"
									onClick={() => toggle(m)}
									aria-pressed={enabled}
									className={`group flex w-full items-center gap-2 rounded px-2 py-1.5 text-left transition-hover active-press hover:bg-pi-surface-overlay focus-visible:shadow-focus focus-visible:outline-none`}
								>
									<span
										className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-smooth ${
											enabled
												? "border-pi-accent bg-pi-accent text-pi-accent-foreground"
												: "border-pi-border bg-pi-bg text-transparent group-hover:border-pi-text-faint"
										}`}
									>
										<Check className="h-2.5 w-2.5" />
									</span>
									<div className="min-w-0 flex-1">
										<div className="truncate text-xs font-medium text-pi-text transition-smooth hover:text-pi-text-secondary">
											{m.name ?? m.id}
										</div>
										<div className="truncate font-mono text-3xs text-pi-text-muted">
											{m.provider} · {m.id}
										</div>
									</div>
									{m.reasoning && (
										<span title="Reasoning-capable" className="transition-smooth group-hover:text-pi-accent">
											<Sparkles className="h-3 w-3 text-pi-accent" />
										</span>
									)}
								</button>
							</li>
						);
					})}
				</ul>
			)}
		</div>
	);
}
