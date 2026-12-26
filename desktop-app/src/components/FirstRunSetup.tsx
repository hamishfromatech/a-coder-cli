/**
 * Post-connect first-run setup: pick a model from the providers the engine can
 * see, then optionally start the first turn with a guided prompt. Skippable.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Settings } from "lucide-react";
import type { Api, Model } from "@earendil-works/pi-ai";
import { Button } from "./ui/Button";
import * as rpc from "../lib/rpc";
import { useSessionStore } from "../stores/session-store";
import { markFirstRunSetupComplete } from "../lib/onboarding";

const GUIDED_PROMPT =
	"Give me a tour of this project: what are the main packages, how do I run the tests, and where should I start?";

export function FirstRunSetup({
	onClose,
	onOpenSettings,
}: {
	onClose: () => void;
	onOpenSettings: () => void;
}) {
	const [models, setModels] = useState<Model<Api>[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [provider, setProvider] = useState("");
	const [modelId, setModelId] = useState("");
	const [prompt, setPrompt] = useState(GUIDED_PROMPT);
	const [busy, setBusy] = useState<"model" | "prompt" | null>(null);
	const applied = useRef(false);

	useEffect(() => {
		let cancelled = false;
		void rpc
			.getAvailableModels()
			.then((result) => {
				if (cancelled) return;
				setModels(result.models ?? []);
			})
			.catch((reason) => {
				if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason));
			});
		return () => {
			cancelled = true;
		};
	}, []);

	const providers = useMemo(() => {
		const grouped = new Map<string, Model<Api>[]>();
		for (const model of models ?? []) {
			const list = grouped.get(model.provider) ?? [];
			list.push(model);
			grouped.set(model.provider, list);
		}
		return [...grouped.entries()]
			.map(([id, list]) => ({ id, models: list }))
			.sort((a, b) => a.id.localeCompare(b.id));
	}, [models]);

	useEffect(() => {
		if (applied.current || providers.length === 0) return;
		applied.current = true;
		const current = useSessionStore.getState().model;
		const preferred = providers.find((entry) => entry.id === current?.provider) ?? providers[0];
		setProvider(preferred.id);
		const first = preferred.models.find((entry) => entry.id === current?.id) ?? preferred.models[0];
		setModelId(first?.id ?? "");
	}, [providers]);

	const selectedProvider = providers.find((entry) => entry.id === provider);
	const selectedModel = selectedProvider?.models.find((entry) => entry.id === modelId);

	const useModel = async () => {
		if (!selectedModel) return false;
		setBusy("model");
		try {
			await rpc.sendCommand({
				type: "set_model",
				provider: selectedModel.provider,
				modelId: selectedModel.id,
			});
			useSessionStore.getState().setModel(selectedModel as never);
			return true;
		} catch (reason) {
			setError(reason instanceof Error ? reason.message : String(reason));
			return false;
		} finally {
			setBusy(null);
		}
	};

	const finish = (sendPrompt: boolean) => {
		void (async () => {
			if (sendPrompt) {
				setBusy("prompt");
				if (selectedModel && !(await useModel())) return;
				try {
					await rpc.sendCommand({ type: "prompt", message: prompt.trim() || GUIDED_PROMPT });
				} catch (reason) {
					setError(reason instanceof Error ? reason.message : String(reason));
					return;
				}
			}
			markFirstRunSetupComplete();
			onClose();
		})();
	};

	return (
		<div
			aria-label="First-run setup"
			className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto bg-pi-bg px-8 py-10 text-pi-text"
		>
			<div className="mx-auto w-full max-w-lg">
				<div className="pi-eyebrow text-pi-text-faint">Setup · model &amp; first turn</div>
				<h1 className="mt-2.5 font-serif text-[36px] font-semibold leading-none tracking-tight text-pi-text">
					One last step.
				</h1>
				<p className="mt-3 text-xs leading-relaxed text-pi-text-muted">
					Pick a model and start your first turn. You can change both later.
				</p>

				<div className="mt-7 space-y-4">
					{error && (
						<div className="rounded-pi-md bg-pi-error-soft px-3 py-2 text-2xs text-pi-error">
							{error}
						</div>
					)}
					{models === null && (
						<div className="flex items-center gap-2 text-2xs text-pi-text-muted">
							<Loader2 className="h-3 w-3 animate-spin" />
							Loading models…
						</div>
					)}
					{models !== null && providers.length === 0 && (
						<div className="flex flex-wrap items-center justify-between gap-3 rounded-pi-lg bg-pi-surface-raised px-3.5 py-3 text-2xs leading-relaxed text-pi-text-muted shadow-ring">
							<span className="min-w-0 flex-1">
								No providers are signed in yet. Add a provider key or sign in, then come
								back.
							</span>
							<Button variant="secondary" size="xs" icon={Settings} onClick={onOpenSettings}>
								Configure providers
							</Button>
						</div>
					)}
					{providers.length > 0 && (
						<div className="grid gap-4 sm:grid-cols-2">
							<label className="space-y-1.5">
								<span className="block font-mono text-4xs uppercase tracking-[0.16em] text-pi-text-faint">
									Provider
								</span>
								<select
									value={provider}
									onChange={(event) => {
										const next = event.target.value;
										setProvider(next);
										const first = providers.find((entry) => entry.id === next)?.models[0];
										setModelId(first?.id ?? "");
									}}
									className="h-8 w-full rounded-pi-md bg-pi-surface-raised px-2.5 text-xs text-pi-text shadow-ring transition-smooth focus:shadow-focus focus:outline-none"
								>
									{providers.map((entry) => (
										<option key={entry.id} value={entry.id}>
											{entry.id}
										</option>
									))}
								</select>
							</label>
							<label className="space-y-1.5">
								<span className="block font-mono text-4xs uppercase tracking-[0.16em] text-pi-text-faint">
									Model
								</span>
								<select
									value={modelId}
									onChange={(event) => setModelId(event.target.value)}
									className="h-8 w-full rounded-pi-md bg-pi-surface-raised px-2.5 text-xs text-pi-text shadow-ring transition-smooth focus:shadow-focus focus:outline-none"
								>
									{selectedProvider?.models.map((entry) => (
										<option key={entry.id} value={entry.id}>
											{entry.name || entry.id}
										</option>
									))}
								</select>
							</label>
						</div>
					)}

					<label className="block space-y-1.5">
						<span className="block font-mono text-4xs uppercase tracking-[0.16em] text-pi-text-faint">
							First prompt
						</span>
						<textarea
							value={prompt}
							onChange={(event) => setPrompt(event.target.value)}
							rows={3}
							className="w-full resize-y rounded-pi-md bg-pi-surface-raised px-3 py-2 text-xs leading-relaxed text-pi-text shadow-ring transition-smooth placeholder:text-pi-text-faint focus:shadow-focus focus:outline-none"
						/>
					</label>
				</div>

				<div className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-pi-border pt-4">
					<div className="flex items-center gap-1">
						<Button variant="ghost" size="sm" onClick={() => finish(false)}>
							Just open the app
						</Button>
						<Button variant="ghost" size="xs" icon={Settings} onClick={onOpenSettings}>
							Providers &amp; keys
						</Button>
					</div>
					<Button
						variant="primary"
						size="sm"
						loading={busy === "prompt"}
						disabled={!prompt.trim() && providers.length > 0}
						onClick={() => finish(true)}
					>
						Start with this prompt
					</Button>
				</div>
			</div>
		</div>
	);
}
