import { Check, ChevronRight, RefreshCw, Search, Star } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Api, Model } from "@earendil-works/pi-ai";
import * as rpc from "../lib/rpc";
import { ESCAPE_PRIORITY, isTopEscapeLayer, pushEscapeLayer } from "../lib/escape-layers";
import { triggerHaptic } from "../lib/haptics";
import { modelKey, readRecentModels, recordRecentModel } from "../lib/model-recents";
import { readModelEffort, rememberModelEffort } from "../lib/model-effort";
import { useSessionStore } from "../stores/session-store";
import { Switch } from "./ui/Switch";
import { Tip } from "./ui/Tip";

type AnyModel = Model<Api>;

interface ModelRow {
	model: AnyModel;
	groupLabel: string;
	startsGroup: boolean;
}

const PANEL_WIDTH = 288;
const MAX_HEIGHT = 420;

const THINKING_OPTIONS = [
	{ value: "off", label: "Off", detail: "No extended reasoning" },
	{ value: "minimal", label: "Minimal", detail: "Quickest reasoning" },
	{ value: "low", label: "Low", detail: "Light reasoning" },
	{ value: "medium", label: "Medium", detail: "Balanced" },
	{ value: "high", label: "High", detail: "Deeper reasoning" },
	{ value: "xhigh", label: "Max", detail: "Most reasoning" },
] as const;
type ThinkingValue = (typeof THINKING_OPTIONS)[number]["value"];

function compactContext(value: number): string {
	if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}m`;
	if (value >= 1_000) return `${Math.round(value / 1_000)}k`;
	return String(value);
}

function money(value: number): string {
	return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

/**
 * The model picker as a dropdown anchored to its trigger (composer model pill,
 * Home model chip, ⌘P, `/model`). One implementation for every entry point;
 * it replaces the old centered modal.
 */
export function ModelDropdown({
	anchor,
	onClose,
	onSelect,
}: {
	/** Viewport rect of the trigger control; null centres above the composer. */
	anchor: DOMRect | null;
	onClose: () => void;
	onSelect: (model: AnyModel) => void;
}) {
	const [models, setModels] = useState<AnyModel[]>([]);
	const [loading, setLoading] = useState(true);
	const [refreshing, setRefreshing] = useState(false);
	const [refreshError, setRefreshError] = useState<string | null>(null);
	const [filter, setFilter] = useState("");
	const refreshingRef = useRef(false);
	const refreshSeq = useRef(0);
	const mountedRef = useRef(true);
	const onCloseRef = useRef(onClose);
	onCloseRef.current = onClose;
	const [highlight, setHighlight] = useState(0);
	const [recentKeys, setRecentKeys] = useState<string[]>([]);
	const currentModel = useSessionStore((s) => s.model);
	const thinkingLevel = useSessionStore((s) => s.thinkingLevel);
	const setThinkingLevel = useSessionStore((s) => s.setThinkingLevel);
	const activeThinking: ThinkingValue = THINKING_OPTIONS.some((option) => option.value === thinkingLevel)
		? (thinkingLevel as ThinkingValue)
		: "off";
	// Per-row hover flyout (Hermes pattern): the hovered model's options —
	// Thinking switch + Effort list — open beside the list.
	const [hovered, setHovered] = useState<{ model: AnyModel; top: number } | null>(null);
	const [presetTick, setPresetTick] = useState(0);
	const closeTimer = useRef<number | null>(null);
	const cancelClose = () => {
		if (closeTimer.current !== null) {
			window.clearTimeout(closeTimer.current);
			closeTimer.current = null;
		}
	};
	const scheduleClose = () => {
		cancelClose();
		closeTimer.current = window.setTimeout(() => setHovered(null), 300);
	};
	useEffect(() => cancelClose, []);
	const panelRef = useRef<HTMLDivElement | null>(null);
	const flyoutRef = useRef<HTMLDivElement | null>(null);
	const filterRef = useRef<HTMLInputElement | null>(null);
	const listRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
		};
	}, []);

	const loadAvailable = useCallback(async (): Promise<AnyModel[]> => {
		const result = (await rpc.sendCommand({ type: "get_available_models" })) as {
			models?: AnyModel[];
		};
		return result.models ?? [];
	}, []);

	const refreshModelsNow = useCallback(
		async (reportError: boolean) => {
			if (refreshingRef.current) return;
			refreshingRef.current = true;
			const seq = ++refreshSeq.current;
			if (mountedRef.current) {
				setRefreshing(true);
				setRefreshError(null);
			}
			let message: string | null = null;
			try {
				await rpc.refreshModels();
			} catch (error) {
				message = error instanceof Error ? error.message : String(error);
			}
			// Always re-read the catalog: a partial provider failure still updates the
			// providers that succeeded, and the engine keeps last-known models.
			try {
				const list = await loadAvailable();
				if (mountedRef.current && seq === refreshSeq.current) setModels(list);
			} catch (error) {
				message ??= error instanceof Error ? error.message : String(error);
			}
			if (mountedRef.current && seq === refreshSeq.current) {
				setRefreshError(reportError ? message : null);
				setRefreshing(false);
			}
			refreshingRef.current = false;
		},
		[loadAvailable],
	);

	// Open: cached list instantly, refresh dynamic providers in the background.
	useEffect(() => {
		let cancelled = false;
		const load = async () => {
			try {
				const list = await loadAvailable();
				if (!cancelled) setModels(list);
			} catch (e) {
				console.error("Model list failed", e);
			} finally {
				if (!cancelled) setLoading(false);
			}
			if (!cancelled) void refreshModelsNow(false);
		};
		void load();
		setRecentKeys(readRecentModels().map((entry) => modelKey(entry.provider, entry.id)));
		requestAnimationFrame(() => filterRef.current?.focus());

		const unregister = pushEscapeLayer(ESCAPE_PRIORITY.picker);
		const onDown = (event: MouseEvent) => {
			const target = event.target as Node;
			if (panelRef.current?.contains(target) || flyoutRef.current?.contains(target)) return;
			// The trigger's own click toggles; let it re-open rather than close+open.
			if ((target as HTMLElement | null)?.closest?.("[data-model-trigger]")) return;
			onCloseRef.current();
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			if (event.defaultPrevented || !isTopEscapeLayer(ESCAPE_PRIORITY.picker)) return;
			event.preventDefault();
			onCloseRef.current();
		};
		document.addEventListener("mousedown", onDown);
		document.addEventListener("keydown", onKey);
		return () => {
			cancelClose();
			cancelled = true;
			unregister();
			document.removeEventListener("mousedown", onDown);
			document.removeEventListener("keydown", onKey);
		};
	}, [loadAvailable, refreshModelsNow]);

	const refreshNow = async () => {
		await refreshModelsNow(true);
	};

	const filtered = useMemo(() => {
		const q = filter.trim().toLowerCase();
		return models
			.filter((model) => `${model.provider} ${model.name} ${model.id}`.toLowerCase().includes(q))
			.sort((a, b) => a.provider.localeCompare(b.provider) || a.name.localeCompare(b.name));
	}, [models, filter]);

	const recentModels = useMemo(() => {
		const byKey = new Map(models.map((model) => [modelKey(model.provider, model.id), model]));
		return recentKeys
			.map((key) => byKey.get(key))
			.filter((model): model is AnyModel => Boolean(model));
	}, [models, recentKeys]);

	const rows = useMemo<ModelRow[]>(() => {
		const searching = filter.trim().length > 0;
		const recent = searching ? [] : recentModels;
		const recentSet = new Set(recent.map((model) => modelKey(model.provider, model.id)));
		const rest = filtered.filter((model) => !recentSet.has(modelKey(model.provider, model.id)));
		const providers = [...new Set(rest.map((model) => model.provider))];
		const flat: ModelRow[] = [];
		for (const model of recent) {
			flat.push({ model, groupLabel: "Recent", startsGroup: flat.length === 0 });
		}
		for (const provider of providers) {
			const providerModels = rest.filter((model) => model.provider === provider);
			providerModels.forEach((model, index) => {
				flat.push({ model, groupLabel: provider, startsGroup: index === 0 });
			});
		}
		return flat;
	}, [filtered, filter, recentModels]);

	useEffect(() => {
		setHighlight(0);
	}, [filter]);

	useEffect(() => {
		const active = listRef.current?.querySelector(`[data-model-idx="${highlight}"]`);
		active?.scrollIntoView({ block: "nearest" });
	}, [highlight, rows.length]);

	const choose = (model: AnyModel) => {
		triggerHaptic("selection");
		recordRecentModel(model.provider, model.id);
		// Per-model preset: picking a model brings back the effort it last used.
		const preset = readModelEffort(model.provider, model.id);
		onSelect(model);
		if (preset && preset !== activeThinking) {
			setThinkingLevel(preset);
			void rpc.setThinkingLevel(preset).catch((e) => {
				console.error("Failed to apply model effort preset", e);
			});
		}
	};

	const isCurrentModel = (model: AnyModel): boolean =>
		currentModel?.provider === model.provider && currentModel?.id === model.id;

	/** Stored preset, else the level the model would inherit from the session. */
	const effortForModel = (model: AnyModel): ThinkingValue => {
		void presetTick;
		const preset = readModelEffort(model.provider, model.id);
		if (preset) return preset;
		return activeThinking;
	};

	const levelSupportedFor = (model: AnyModel, level: ThinkingValue): boolean => {
		if (model.reasoning === false) return false;
		if (!model.thinkingLevelMap) return true;
		const map = model.thinkingLevelMap as Record<string, unknown>;
		return !(level in map) || map[level] !== null;
	};

	/** Set effort on the hovered model: remembered as its preset, and applied
	 *  to the session immediately when it is the active model. */
	const setEffortForModel = (model: AnyModel, level: ThinkingValue) => {
		triggerHaptic("selection");
		rememberModelEffort(model.provider, model.id, level);
		setPresetTick((tick) => tick + 1);
		if (!isCurrentModel(model) || level === activeThinking) return;
		setThinkingLevel(level);
		void rpc.setThinkingLevel(level).catch((e) => {
			console.error("Failed to set thinking level", e);
			setThinkingLevel(activeThinking);
		});
	};

	const toggleThinkingForModel = (model: AnyModel) => {
		const effort = effortForModel(model);
		if (effort !== "off") {
			setEffortForModel(model, "off");
			return;
		}
		// Turning reasoning back on restores the model's non-off preset (High by default).
		const preset = readModelEffort(model.provider, model.id);
		setEffortForModel(model, preset && preset !== "off" ? preset : "high");
	};

	const isActive = (model: AnyModel): boolean =>
		currentModel?.id === model.id && currentModel?.provider === model.provider;

	// Placement: above when the trigger sits in the lower half (composer, Home),
	// below when it is near the top; fall back to centred above the composer.
	const style: React.CSSProperties = anchor
		? (() => {
				const openAbove = anchor.top > window.innerHeight * 0.5;
				if (openAbove) {
					// A trigger inside the composer footer opens immediately above the
					// composer surface, aligned to the trigger and clamped to the
					// composer column instead of drifting up into the transcript.
					const composer = document.querySelector("[data-tour-id='tour-composer']");
					const composerRect = composer?.getBoundingClientRect();
					const surfaceRect = composer
						?.querySelector(".chat-column > .pi-glass")
						?.getBoundingClientRect();
					const insideComposer =
						composerRect !== undefined &&
						anchor.top >= composerRect.top &&
						anchor.bottom <= composerRect.bottom + 24;
					const topEdge = insideComposer ? (surfaceRect?.top ?? composerRect.top) : anchor.top;
					const minLeft = insideComposer && composerRect ? composerRect.left + 8 : 8;
					const maxLeft = Math.min(
						window.innerWidth - PANEL_WIDTH - 8,
						(insideComposer && composerRect ? composerRect.right : window.innerWidth) - PANEL_WIDTH - 8,
					);
					const left = Math.max(8, Math.min(Math.max(anchor.left, minLeft), Math.max(minLeft, maxLeft)));
					return {
						left,
						bottom: window.innerHeight - topEdge + 8,
						maxHeight: Math.min(MAX_HEIGHT, Math.max(200, topEdge - 16)),
					};
				}
				const left = Math.max(8, Math.min(anchor.left, window.innerWidth - PANEL_WIDTH - 8));
				return {
					left,
					top: anchor.bottom + 6,
					maxHeight: Math.min(MAX_HEIGHT, Math.max(200, window.innerHeight - anchor.bottom - 16)),
				};
			})()
		: {
				left: Math.max(8, (window.innerWidth - PANEL_WIDTH) / 2),
				bottom: 64,
				maxHeight: MAX_HEIGHT,
			};
	const maxPanelHeight = typeof style.maxHeight === "number" ? style.maxHeight : MAX_HEIGHT;
	const chromeHeight = 37 + (refreshError ? 30 : 0);
	const estimatedListHeight = rows.reduce(
		(sum, row) => sum + 36 + (row.startsGroup ? 20 : 0),
		8,
	);
	const panelHeight = Math.min(maxPanelHeight, Math.max(120, chromeHeight + estimatedListHeight));
	const listHeight = Math.max(0, panelHeight - chromeHeight);

	// Flyout placement: to the right of the list, or to its left when there is
	// no room; top clamped so the panel stays inside the viewport.
	const flyoutStyle: React.CSSProperties | null =
		hovered && panelRef.current
			? (() => {
					const panelRect = panelRef.current.getBoundingClientRect();
					const width = 184;
					const openRight = panelRect.right + 8 + width <= window.innerWidth - 8;
					const left = openRight
						? panelRect.right + 6
						: Math.max(8, panelRect.left - width - 6);
					const top = Math.max(8, Math.min(hovered.top - 8, window.innerHeight - 236));
					return { left, top, width };
				})()
			: null;
	const hoveredEffort = hovered ? effortForModel(hovered.model) : "off";
	const hoveredReasoning = hovered ? hovered.model.reasoning !== false : false;

	return (
		<>
		<div
			ref={panelRef}
			role="listbox"
			aria-label="Available models"
			style={{ ...style, height: panelHeight }}
			className="fixed z-popover flex w-72 flex-col overflow-hidden rounded-pi-xl border border-pi-border bg-pi-surface-overlay shadow-overlay"
		>
			<div className="flex shrink-0 items-center gap-2 border-b border-pi-border px-2.5 py-2">
				<Search className="h-3 w-3 shrink-0 text-pi-text-muted" aria-hidden />
				<input
					ref={filterRef}
					type="text"
					placeholder="Search models…"
					aria-label="Search models"
					value={filter}
					onChange={(event) => setFilter(event.target.value)}
					onKeyDown={(event) => {
						if (event.key === "ArrowDown") {
							event.preventDefault();
							setHighlight((h) => Math.min(h + 1, Math.max(rows.length - 1, 0)));
						} else if (event.key === "ArrowUp") {
							event.preventDefault();
							setHighlight((h) => Math.max(h - 1, 0));
						} else if (event.key === "Enter") {
							event.preventDefault();
							const row = rows[highlight];
							if (row) choose(row.model);
						}
					}}
					className="w-full bg-transparent text-2xs text-pi-text placeholder:text-pi-text-faint focus:outline-none"
				/>
				<Tip content="Refresh models" placement="control">
					<button
						type="button"
						aria-label={refreshing ? "Refreshing models" : "Refresh models"}
						disabled={refreshing}
						onClick={() => void refreshNow()}
						className="shrink-0 rounded-sm p-0.5 text-pi-text-faint hover-paint hover:bg-pi-surface-raised hover:text-pi-text focus-visible:shadow-focus focus-visible:outline-none disabled:opacity-60"
					>
						<RefreshCw className={`h-3 w-3 ${refreshing ? "animate-spin" : ""}`} aria-hidden />
					</button>
				</Tip>
			</div>

			{refreshError && (
				<div
					role="status"
					title={refreshError}
					className="shrink-0 border-b border-pi-border bg-pi-warning/15 px-2.5 py-1.5 text-3xs leading-snug text-pi-warning"
				>
					Some providers couldn't refresh — showing the latest available models.
				</div>
			)}

			{loading && models.length === 0 ? (
				<div className="px-2.5 py-3 text-2xs text-pi-text-muted">Loading models…</div>
			) : rows.length === 0 ? (
				<div className="px-2.5 py-3 text-2xs text-pi-text-muted">No models found</div>
			) : (
				<div
					ref={listRef}
					style={{ height: listHeight }}
					className="min-h-0 overflow-y-auto py-1"
					onScroll={() => setHovered(null)}
				>
					{rows.map((row, index) => {
						const model = row.model;
						const active = isActive(model);
						const cost =
							model.cost && (model.cost.input > 0 || model.cost.output > 0)
								? `${money(model.cost.input)}/${money(model.cost.output)}`
								: null;
						const reasoning = model.reasoning !== false;
						const effort = effortForModel(model);
						const effortLabel = THINKING_OPTIONS.find((option) => option.value === effort)?.label ?? "Off";
						return (
							<div
								key={`${model.provider}/${model.id}`}
								onMouseEnter={(event) => {
									setHighlight(index);
									if (!reasoning) {
										scheduleClose();
										return;
									}
									cancelClose();
									setHovered({ model, top: event.currentTarget.getBoundingClientRect().top });
								}}
								onMouseLeave={scheduleClose}
							>
								{row.startsGroup && (
									<div className="sticky top-0 z-10 bg-pi-surface-overlay px-2.5 pb-0.5 pt-1.5 text-4xs font-semibold uppercase tracking-[0.08em] text-pi-text-faint">
										{row.groupLabel}
									</div>
								)}
								<button
									type="button"
									role="option"
									aria-selected={index === highlight}
									data-model-idx={index}
									onClick={() => choose(model)}
									className={`flex w-full items-start gap-2 px-2.5 py-1.5 text-left hover-paint ${
										index === highlight ? "bg-pi-surface-raised" : "hover:bg-pi-surface-raised"
									}`}
								>
									{active && (
										<Star
											className="mt-0.5 h-3 w-3 shrink-0 fill-current text-pi-accent"
											aria-hidden
										/>
									)}
									<div className="min-w-0 flex-1">
										<div className="flex items-center justify-between gap-2 text-2xs">
											<span className="truncate font-medium text-pi-text">{model.name}</span>
											<span className="flex shrink-0 items-center gap-1">
												{active && (
													<>
														<span className="rounded-pi-sm border border-pi-border px-1 py-px font-mono text-4xs uppercase tracking-[0.06em] text-pi-text-muted">
															{effortLabel}
														</span>
														<Check className="h-3 w-3 text-pi-accent" aria-hidden />
													</>
												)}
												{!active && reasoning && (
													<ChevronRight className="h-3 w-3 text-pi-text-faint" aria-hidden />
												)}
											</span>
										</div>
										<div className="mt-0.5 truncate font-mono text-3xs text-pi-text-muted">
											{model.provider} · {compactContext(model.contextWindow)} ctx
											{cost ? ` · $${cost} / Mtok` : " · free"}
										</div>
									</div>
								</button>
							</div>
						);
					})}
				</div>
			)}
		</div>
		{hovered && flyoutStyle && hoveredReasoning && (
			<div
				ref={flyoutRef}
				role="dialog"
				aria-label={`Options for ${hovered.model.name}`}
				style={flyoutStyle}
				onMouseEnter={cancelClose}
				onMouseLeave={scheduleClose}
				className="fixed z-popover rounded-pi-lg border border-pi-border bg-pi-surface-overlay p-2 shadow-overlay"
			>
				<div className="px-0.5 pb-1.5 font-mono text-4xs uppercase tracking-[0.14em] text-pi-text-faint">
					Options
				</div>
				<div className="flex items-center justify-between gap-2 px-0.5 pb-1.5">
					<span className="text-2xs text-pi-text">Thinking</span>
					<Switch
						size="sm"
						checked={hoveredEffort !== "off"}
						onChange={() => toggleThinkingForModel(hovered.model)}
						ariaLabel={`Thinking for ${hovered.model.name}`}
					/>
				</div>
				<div className="mt-0.5 border-t border-pi-border pt-1.5">
					<div className="px-1.5 pb-1 font-mono text-4xs uppercase tracking-[0.14em] text-pi-text-faint">
						Effort
					</div>
					<div className="flex flex-col gap-px" role="listbox" aria-label="Reasoning effort">
						{THINKING_OPTIONS.filter((option) => option.value !== "off").map((option) => {
							const active = hoveredEffort === option.value;
							const supported = levelSupportedFor(hovered.model, option.value);
							return (
								<button
									key={option.value}
									type="button"
									role="option"
									aria-selected={active}
									disabled={!supported}
									title={supported ? option.detail : "Not supported by this model"}
									onClick={() => setEffortForModel(hovered.model, option.value)}
									className={`flex items-center justify-between rounded-pi-sm px-1.5 py-1 text-left text-2xs hover-paint focus-visible:shadow-focus focus-visible:outline-none disabled:cursor-default disabled:opacity-35 disabled:hover:bg-transparent ${
										active
											? "text-pi-text"
											: "text-pi-text-secondary hover:bg-pi-surface-raised hover:text-pi-text"
									}`}
								>
									<span>{option.label}</span>
									{active && <Check className="h-3 w-3 text-pi-accent" aria-hidden />}
								</button>
							);
						})}
					</div>
				</div>
			</div>
		)}
		</>
	);
}
