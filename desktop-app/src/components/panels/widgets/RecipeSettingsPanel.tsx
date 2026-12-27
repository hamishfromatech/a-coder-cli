import { useEffect, useState } from "react";
import * as rpc from "../../../lib/rpc";
import { loadCliSettings, useSettingsStore } from "../../../stores/settings-store";
import type { RecipeSettings, RecipeSettingsPatch } from "../../../lib/settings.types";
import { Select } from "../../ui/Input";
import { Switch } from "../../ui/Switch";
import { RecipeModelPicker } from "./RecipeModelPicker";

interface Props {
	cwd?: string;
}

function SettingRow({
	label,
	hint,
	children,
}: {
	label: string;
	hint: string;
	children: React.ReactNode;
}) {
	return (
		<div className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-start sm:justify-between">
			<div className="min-w-0 max-w-md">
				<p className="text-xs font-medium text-pi-text">{label}</p>
				<p className="mt-1 text-2xs leading-relaxed text-pi-text-muted">{hint}</p>
			</div>
			<div className="shrink-0 sm:pt-0.5">{children}</div>
		</div>
	);
}

/** Capabilities → Recipes: recipe switches, save scope and local/decision model defaults. */
export function RecipeSettingsPanel({ cwd }: Props) {
	const [scope, setScope] = useState<"global" | "project">("global");
	const [error, setError] = useState<string | null>(null);
	const globalSettings = useSettingsStore((state) => state.cliGlobalSettings);
	const projectSettings = useSettingsStore((state) => state.cliProjectSettings);
	const loaded = useSettingsStore((state) => state.cliSettingsLoaded);
	const settings = scope === "project" && cwd ? projectSettings : globalSettings;
	const recipe: RecipeSettings = settings.recipe ?? {};

	useEffect(() => {
		if (loaded) return;
		let cancelled = false;
		void loadCliSettings(cwd).then(({ global, project }) => {
			if (cancelled) return;
			useSettingsStore.getState().setCliSettings(global, project);
		});
		return () => {
			cancelled = true;
		};
	}, [cwd, loaded]);

	const update = (patch: RecipeSettingsPatch) => {
		const state = useSettingsStore.getState();
		const current = scope === "project" && cwd ? state.cliProjectSettings : state.cliGlobalSettings;
		const next: RecipeSettings = { ...(current.recipe ?? {}) };
		for (const key of ["enabled", "models", "defaultScope", "chatModel", "decisionModel"] as const) {
			if (!(key in patch)) continue;
			const value = patch[key];
			if (value === undefined) continue;
			if (value === null || value === "") {
				delete next[key];
			} else {
				(next as Record<string, unknown>)[key] = typeof value === "string" && key.endsWith("Model") ? value.trim() : value;
			}
		}
		useSettingsStore.setState(
			scope === "project" && cwd ? { cliProjectSettings: { ...current, recipe: next } } : { cliGlobalSettings: { ...current, recipe: next } },
		);
		setError(null);
		void rpc.setRecipeSettings(patch, scope).catch((caught: unknown) => {
			setError(caught instanceof Error ? caught.message : String(caught));
		});
	};

	return (
		<div className="max-w-3xl space-y-5">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div>
					<h3 className="text-sm font-semibold text-pi-text">Automation recipes — deterministic replays</h3>
					<p className="mt-0.5 max-w-xl text-2xs leading-relaxed text-pi-text-muted">
						Saved browser and desktop scripts for work that repeats exactly — scheduled jobs, batch runs, or a
						workflow the user wants to reuse. For interactive, visual or exploratory screen work, use the
						computer <span className="font-mono">task</span> planner loop instead; it observes, adapts and asks
						before risky steps.
					</p>
				</div>
				{cwd && (
					<div
						role="group"
						aria-label="Recipe settings scope"
						className="inline-flex rounded-md border border-pi-border bg-pi-surface p-0.5"
					>
						{(["global", "project"] as const).map((entry) => (
							<button
								key={entry}
								type="button"
								aria-pressed={scope === entry}
								onClick={() => setScope(entry)}
								className={`rounded px-2.5 py-1 text-3xs font-medium uppercase tracking-wider transition-colors ${
									scope === entry
										? "bg-pi-surface-overlay text-pi-text"
										: "text-pi-text-faint hover:text-pi-text"
								}`}
							>
								{entry === "global" ? "Global" : "Project"}
							</button>
						))}
					</div>
				)}
			</div>

			{error !== null && (
				<div className="rounded-md bg-pi-error/10 px-3 py-2 text-2xs text-pi-error">{error}</div>
			)}

			<div className="rounded-pi-lg border border-pi-border bg-pi-surface/40 px-4 py-3 text-2xs leading-relaxed text-pi-text-muted">
				<span className="font-medium text-pi-text">When to use recipes:</span> repeatable, deterministic or
				scheduled workflows the user asks to save or reuse. For one-off or changing screens, use the planner loop
				or normal computer/browser tools — don't auto-author a recipe for a single task.
			</div>

			<div className="divide-y divide-pi-border rounded-pi-lg border border-pi-border bg-pi-surface/50">
				<SettingRow
					label="Enable automation recipes"
					hint="Let the assistant save and run recipe scripts for repeatable browser or desktop work."
				>
					<Switch
						checked={recipe.enabled !== false}
						ariaLabel="Enable automation recipes"
						onChange={() => update({ enabled: recipe.enabled === false })}
					/>
				</SettingRow>

				<SettingRow
					label="Allow local model helpers"
					hint="Let recipes call models.chat and models.classify. Cloud chat models are never allowed from scripts."
				>
					<Switch
						checked={recipe.models !== false}
						ariaLabel="Allow local model helpers"
						onChange={() => update({ models: recipe.models === false })}
					/>
				</SettingRow>

				<SettingRow
					label="Save new recipes"
					hint="Where new recipes go when the assistant does not pick a scope. Project recipes live in .a-coder-cli/recipes."
				>
					<Select
						scale="sm"
						value={recipe.defaultScope === "user" ? "user" : "project"}
						aria-label="Save new recipes"
						onChange={(event) => update({ defaultScope: event.target.value === "user" ? "user" : "project" })}
						className="min-w-[150px] pr-8"
					>
						<option value="project">This project</option>
						<option value="user">This computer (user)</option>
					</Select>
				</SettingRow>

				<SettingRow
					label="Recipe local model"
					hint="Local chat/vision model used when a recipe calls models.chat without a model. Leave automatic to pick the first running local model."
				>
					<RecipeModelPicker
						kind="chat"
						value={recipe.chatModel}
						onChange={(next) => update({ chatModel: next ?? null })}
					/>
				</SettingRow>

				<SettingRow
					label="Recipe decision model"
					hint="System One decision model used when a recipe calls models.classify without a model. Leave automatic to follow the global decision model, then the first available one."
				>
					<RecipeModelPicker
						kind="decision"
						value={recipe.decisionModel}
						onChange={(next) => update({ decisionModel: next ?? null })}
					/>
				</SettingRow>
			</div>

			<p className="text-2xs text-pi-text-faint">Changes save automatically.</p>
		</div>
	);
}
