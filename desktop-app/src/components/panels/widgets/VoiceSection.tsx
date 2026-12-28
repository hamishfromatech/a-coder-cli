import { Mic, Volume2, Eye, EyeOff, Loader2, Check, AlertCircle, Phone, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { useSettingsStore } from "../../../stores/settings-store";
import {
	createMicRecorder,
	transcribe,
	synthesize,
	playAudioBlob,
	listVoiceModels,
	listVoiceVoices,
	type VoiceSettings,
} from "../../../lib/voice";
import { Button } from "../../ui/Button";
import { IconButton } from "../../ui/Button";
import { Input } from "../../ui/Input";
import { Switch } from "../../ui/Switch";
import { platformRequest } from "../../../lib/platform-server";
import * as rpc from "../../../lib/rpc";
import { toast } from "../../../stores/toast-store";

/**
 * Voice mode settings. Users supply OpenAI-compatible STT/TTS endpoints so
 * any provider works. Fields persist in the local UI settings store.
 */

function Toggle({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
	return (
		<Switch size="sm" checked={checked} onChange={() => onChange(!checked)} />
	);
}

const CUSTOM_OPTION = "__custom__";

/**
 * A model/voice picker for a voice endpoint: fetches the catalog from
 * {base}/models or {base}/voices on open (through the Rust CORS bridge),
 * renders a dropdown, and falls back to a manual text input when the
 * endpoint has no catalog (or the user picks "Custom…").
 */
function CatalogSelect({
	label,
	value,
	onChange,
	baseUrl,
	apiKey,
	route,
	mono = true,
placeholder,
}: {
	label: string;
	value: string;
	onChange: (v: string) => void;
	baseUrl: string;
	apiKey: string;
	route: "models" | "voices";
	mono?: boolean;
	placeholder?: string;
}) {
	const [options, setOptions] = useState<string[] | null>(null); // null = not fetched
	const [fetching, setFetching] = useState(false);
	const [fetchError, setFetchError] = useState<string>("");
	const custom = !options || options.includes(value) === false;
	const selectValue = custom && value ? CUSTOM_OPTION : value || "";

	async function fetchOptions() {
		setFetching(true);
		setFetchError("");
		try {
			const list = route === "models" ? await listVoiceModels(baseUrl, apiKey) : await listVoiceVoices(baseUrl, apiKey);
			setOptions(list);
			if (!list.length) setFetchError("Endpoint returned no " + route + "; using manual entry.");
		} catch (e) {
			setOptions([]);
			setFetchError(e instanceof Error ? e.message : String(e));
		} finally {
			setFetching(false);
		}
	}

	const hasCatalog = Boolean(options && options.length);
	return (
		<label className="block space-y-1">
			<span className="text-3xs font-semibold uppercase tracking-wider text-pi-text-faint">{label}</span>
			<div className="space-y-1">
				<div className="flex items-center gap-1">
					<select
						value={selectValue}
						onChange={(e) => {
							const v = e.target.value;
							if (v === CUSTOM_OPTION) {
								// Switch to manual entry, keeping the box editable with a blank
								onChange("");
							} else {
								onChange(v);
							}
						}}
						onFocus={() => {
							if (!options && !fetching && baseUrl.trim()) void fetchOptions();
						}}
						disabled={fetching || !baseUrl.trim()}
						className="w-full cursor-pointer rounded-md border border-pi-border bg-pi-surface px-2 py-1.5 text-xs text-pi-text disabled:opacity-50"
					>
						{!baseUrl.trim() && <option value="">Configure base URL first</option>}
						{baseUrl.trim() && fetching && <option value="">Loading…</option>}
						{baseUrl.trim() && !fetching && options === null && <option value="">Click to load {route}…</option>}
						{options && !options.length && <option value={value || ""}>{value || "No entries — type manually"}</option>}
						{options?.map((o) => (
							<option key={o} value={o}>
								{o}
							</option>
						))}
						{hasCatalog && <option value={CUSTOM_OPTION}>Custom…</option>}
					</select>
					<IconButton
						variant="ghost"
						size="sm"
						icon={fetching ? Loader2 : RefreshCw}
						loading={fetching}
						aria-label={`Refresh ${label} options`}
						onClick={() => void fetchOptions()}
					/>
				</div>
				{(custom || !hasCatalog) && (
					<Input
						type="text"
						value={value}
						onChange={(e) => onChange(e.target.value)}
						placeholder={placeholder}
						spellCheck={false}
						autoComplete="off"
						scale="sm"
						mono={mono}
					/>
				)}
				{fetchError && <span className="block text-3xs text-pi-text-faint">{fetchError}</span>}
			</div>
		</label>
	);
}

function LabeledInput({
	label,
	value,
	onChange,
	placeholder,
	type = "text",
	mono = false,
	hint,
}: {
	label: string;
	value: string;
	onChange: (v: string) => void;
	placeholder?: string;
	type?: "text" | "password";
	mono?: boolean;
	hint?: string;
}) {
	const [show, setShow] = useState(false);
	const isPassword = type === "password";
	return (
		<label className="block space-y-1">
			<span className="text-3xs font-semibold uppercase tracking-wider text-pi-text-faint">{label}</span>
			<div className="relative">
				<Input
					type={isPassword && !show ? "password" : "text"}
					value={value}
					onChange={(e) => onChange(e.target.value)}
					placeholder={placeholder}
					spellCheck={false}
					autoComplete="off"
					scale="sm"
					mono={mono}
					className={isPassword ? "pr-9" : undefined}
				/>
				{isPassword && (
					<IconButton
						variant="ghost"
						size="sm"
						icon={show ? EyeOff : Eye}
						onClick={() => setShow((s) => !s)}
						aria-label={show ? "Hide" : "Show"}
						className="absolute right-1 top-1/2 -translate-y-1/2 text-pi-text-faint hover:text-pi-text"
						style={{ transform: "translateY(-50%)" }}
					/>
				)}
			</div>
			{hint && <span className="block text-3xs text-pi-text-faint">{hint}</span>}
		</label>
	);
}

/** Pick a voice from the platform server's on-device PTTS catalog. */
function LocalVoicePicker({
	value,
	onChange,
}: {
	value: string;
	onChange: (v: string) => void;
}) {
	const [voices, setVoices] = useState<string[] | null>(null);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState("");
	const selected = value.trim() === "" || value === "alloy" ? "default" : value;

	async function fetchVoices() {
		setLoading(true);
		setError("");
		try {
			const response = await platformRequest<{ readonly voices?: unknown }>("GET", "/api/voice/local/voices");
			if (response.status < 200 || response.status >= 300) {
				const body = response.body as { readonly message?: unknown; readonly error?: unknown } | null;
				const message = body?.message ?? body?.error;
				throw new Error(typeof message === "string" && message !== "" ? message : `Local voices failed (${response.status}).`);
			}
			const list = Array.isArray(response.body?.voices)
				? response.body.voices.filter((voice): voice is string => typeof voice === "string" && voice !== "")
				: [];
			setVoices(list.length > 0 ? list : ["default"]);
		} catch (e) {
			setVoices(["default"]);
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setLoading(false);
		}
	}

	useEffect(() => {
		void fetchVoices();
	}, []);

	const options = voices ?? ["default"];
	const all = options.includes(selected) ? options : [selected, ...options];
	return (
		<label className="block space-y-1">
			<span className="text-3xs font-semibold uppercase tracking-wider text-pi-text-faint">Voice</span>
			<div className="space-y-1">
				<div className="flex items-center gap-1">
					<select
						value={selected}
						onChange={(e) => onChange(e.target.value)}
						disabled={loading}
						aria-label="Local PTTS voice"
						className="w-full cursor-pointer rounded-md border border-pi-border bg-pi-surface px-2 py-1.5 text-xs text-pi-text disabled:opacity-50"
					>
						{loading && voices === null && <option value="default">Loading voices…</option>}
						{all.map((voice) => (
							<option key={voice} value={voice}>
								{voice === "default" ? "Default (Phonon)" : voice}
							</option>
						))}
					</select>
					<IconButton
						variant="ghost"
						size="sm"
						icon={loading ? Loader2 : RefreshCw}
						loading={loading}
						aria-label="Refresh local voices"
						onClick={() => void fetchVoices()}
					/>
				</div>
				<span className="block text-3xs text-pi-text-faint">
					Runs Phonon with ptts on this device; the model downloads and caches on first use.
				</span>
				{error && <span className="block text-3xs text-pi-error">{error}</span>}
			</div>
		</label>
	);
}

function formatBytes(bytes: number): string {
	if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
	return `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MiB`;
}

type LocalSttModelInfo = {
	readonly id: string;
	readonly name: string;
	readonly description: string;
	readonly size: number;
	readonly languages?: readonly string[];
	readonly downloaded: boolean;
	readonly downloading: boolean;
	readonly downloadedBytes: number;
	readonly totalBytes: number;
	readonly error?: string;
};

/** Pick and download a pi-voice transcribe.cpp model through the platform voice service. */
function LocalSttModelPicker({
	value,
	onChange,
}: {
	value: string;
	onChange: (modelId: string) => void;
}) {
	const [models, setModels] = useState<LocalSttModelInfo[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);

	async function fetchModels() {
		try {
			const response = await platformRequest<{ readonly models?: unknown }>(
				"GET",
				"/api/voice/local/stt/models",
			);
			if (response.status < 200 || response.status >= 300) {
				const body = response.body as { readonly message?: unknown; readonly error?: unknown } | null;
				const message = body?.message ?? body?.error;
				throw new Error(typeof message === "string" && message !== "" ? message : `Local models failed (${response.status}).`);
			}
			const rows = Array.isArray(response.body?.models) ? (response.body.models as LocalSttModelInfo[]) : [];
			setModels(rows);
			setError("");
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setLoading(false);
		}
	}

	useEffect(() => {
		void fetchModels();
	}, []);

	const downloading = models.some((model) => model.downloading);
	useEffect(() => {
		if (!downloading) return;
		const timer = window.setInterval(() => void fetchModels(), 1000);
		return () => window.clearInterval(timer);
	}, [downloading]);

	const selected = models.find((model) => model.id === value) ?? null;

	async function download() {
		setBusy(true);
		setError("");
		try {
			const response = await platformRequest("POST", "/api/voice/local/stt/download", { model: value });
			if (response.status < 200 || response.status >= 300) {
				const body = response.body as { readonly message?: unknown; readonly error?: unknown } | null;
				const message = body?.message ?? body?.error;
				throw new Error(typeof message === "string" && message !== "" ? message : `Download failed (${response.status}).`);
			}
			await fetchModels();
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	}

	const progress = selected !== null && selected.totalBytes > 0
		? Math.min(100, Math.round((selected.downloadedBytes / selected.totalBytes) * 100))
		: 0;
	return (
		<div className="space-y-2">
			<label className="block space-y-1">
				<span className="text-3xs font-semibold uppercase tracking-wider text-pi-text-faint">Local model</span>
				<select
					value={value}
					onChange={(e) => onChange(e.target.value)}
					disabled={loading || busy}
					aria-label="Local STT model"
					className="w-full cursor-pointer rounded-md border border-pi-border bg-pi-surface px-2 py-1.5 text-xs text-pi-text disabled:opacity-50"
				>
					{models.length === 0 && <option value={value}>{loading ? "Loading models…" : value}</option>}
					{models.map((model) => (
						<option key={model.id} value={model.id}>
							{model.name} · {formatBytes(model.size)}
							{model.downloaded ? " · Downloaded" : ""}
						</option>
					))}
				</select>
			</label>
			{selected !== null && (
				<div className="space-y-1.5 rounded-md border border-pi-border bg-pi-surface-raised px-3 py-2">
					<p className="text-2xs leading-relaxed text-pi-text-muted">{selected.description}</p>
					<div className="flex items-center justify-between gap-2">
						<span className="text-3xs text-pi-text-faint">
							{selected.downloaded
								? "Model ready for local transcription."
								: selected.downloading
									? `Downloading ${progress}% (${formatBytes(selected.downloadedBytes)} / ${formatBytes(selected.totalBytes)})`
									: `Not downloaded (${formatBytes(selected.size)})`}
						</span>
						{!selected.downloaded && (
							<Button
								variant="secondary"
								size="xs"
								icon={selected.downloading || busy ? Loader2 : undefined}
								loading={selected.downloading || busy}
								disabled={selected.downloading || busy}
								onClick={() => void download()}
							>
								{selected.downloading ? "Downloading…" : "Download"}
							</Button>
						)}
					</div>
					{selected.downloading && (
						<div className="h-1 overflow-hidden rounded-full bg-pi-border" role="progressbar" aria-label="Local STT model download" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}>
							<div className="h-full rounded-full bg-pi-accent transition-[width]" style={{ width: `${progress}%` }} />
						</div>
					)}
					{selected.error && <p className="text-3xs text-pi-error">{selected.error}</p>}
				</div>
			)}
			<span className="block text-3xs text-pi-text-faint">
				Uses pi-voice's transcribe.cpp engine on this device. Model download is verified; ffmpeg decodes recorded audio.
			</span>
			{error && <span className="block text-3xs text-pi-error">{error}</span>}
		</div>
	);
}

import { Card, CardHeader, CardBody } from "../../ui/Card";

function SectionCard({ title, icon, children }: { title: string; icon: React.ReactNode; children: React.ReactNode }) {
	return (
		<Card>
			<CardHeader className="flex items-center gap-2 py-2.5">
				{icon}
				<h3 className="text-xs font-semibold text-pi-text">{title}</h3>
			</CardHeader>
			<CardBody className="space-y-3 py-3">{children}</CardBody>
		</Card>
	);
}

/**
 * Voice-turn model: spoken turns are latency-sensitive, so they can answer on
 * a dedicated fast model while typed turns and background work stay on the
 * user's model. Stored in the CLI's settings.json (`voiceTurnModel`) because
 * the engine performs the per-turn bind; empty means "same as the main model".
 */
function VoiceTurnModelPicker() {
	const [models, setModels] = useState<Array<{ provider: string; id: string; name?: string }>>([]);
	const [value, setValue] = useState("");
	const [ready, setReady] = useState(false);

	useEffect(() => {
		void (async () => {
			try {
				const [res, settings] = await Promise.all([
					rpc.getAvailableModels(),
					rpc.readSettingsFile({ scope: "global" }),
				]);
				setModels((res.models ?? []) as Array<{ provider: string; id: string; name?: string }>);
				const configured = settings.voiceTurnModel;
				setValue(typeof configured === "string" ? configured : "");
			} catch {
				// Engine not running yet: the select stays empty until Settings is reopened.
			} finally {
				setReady(true);
			}
		})();
	}, []);

	const commit = async (next: string) => {
		const previous = value;
		setValue(next);
		try {
			const settings = await rpc.readSettingsFile({ scope: "global" });
			const updated = { ...settings };
			if (next) updated.voiceTurnModel = next;
			else delete updated.voiceTurnModel;
			await rpc.writeSettingsFile({ scope: "global", value: updated });
			toast.success("Voice model saved", next ? "Voice calls will use it for their turns." : "Voice calls use your main model.");
		} catch (e) {
			setValue(previous);
			toast.error("Failed to save voice model", e instanceof Error ? e.message : String(e));
		}
	};

	return (
		<div className="flex items-center justify-between gap-4">
			<div className="pr-4">
				<p className="text-xs font-medium text-pi-text">Model for voice turns</p>
				<p className="text-2xs text-pi-text-muted">
					Spoken turns can use a faster model than typed work. Background tasks keep your main model. Realtime
					Computer Use also plans with this model, and asks the System One decision model.
				</p>
			</div>
			<select
				value={value}
				disabled={!ready}
				onChange={(e) => void commit(e.target.value)}
				className="h-7 max-w-[14rem] shrink-0 rounded-md border border-pi-border bg-pi-surface px-2 text-2xs text-pi-text focus:border-pi-accent focus:outline-none disabled:opacity-50"
				aria-label="Model for voice turns"
			>
				<option value="">Same as main model</option>
				{models.map((m) => (
					<option key={`${m.provider}/${m.id}`} value={`${m.provider}/${m.id}`}>
						{m.name ?? m.id} ({m.provider})
					</option>
				))}
			</select>
		</div>
	);
}

export function VoiceSection() {
	const s = useSettingsStore();
	const [testing, setTesting] = useState(false);
	const [testStatus, setTestStatus] = useState<{ kind: "idle" | "ok" | "error"; message?: string }>({ kind: "idle" });

	// The Voice plugin starts calls through the platform server (speech providers and session turns), so mirror the voice
	// settings edited here into its server-side copy. Best effort: without a platform server the shell keeps its own.
	const voiceSttProvider = s.voiceSttProvider;
	const voiceSttLocalModel = s.voiceSttLocalModel;
	const voiceSttBaseUrl = s.voiceSttBaseUrl;
	const voiceSttApiKey = s.voiceSttApiKey;
	const voiceSttModel = s.voiceSttModel;
	const voiceTtsProvider = s.voiceTtsProvider;
	const voiceTtsBaseUrl = s.voiceTtsBaseUrl;
	const voiceTtsApiKey = s.voiceTtsApiKey;
	const voiceTtsModel = s.voiceTtsModel;
	const voiceTtsVoice = s.voiceTtsVoice;
	const voiceCallSilenceMs = s.voiceCallSilenceMs;
	const voiceCallMaxUtteranceMs = s.voiceCallMaxUtteranceMs;
	const voiceBargeIn = s.voiceBargeIn;
	const voiceMicSensitivity = s.voiceMicSensitivity;
	const voiceSpeechMode = s.voiceSpeechMode;
	const voiceMaxSpokenChars = s.voiceMaxSpokenChars;
	const voiceCallCues = s.voiceCallCues;
	useEffect(() => {
		void platformRequest("PUT", "/api/voice/settings", {
			voiceSttProvider,
			voiceSttLocalModel,
			voiceSttBaseUrl,
			voiceSttApiKey,
			voiceSttModel,
			voiceTtsProvider,
			voiceTtsBaseUrl,
			voiceTtsApiKey,
			voiceTtsModel,
			voiceTtsVoice,
			voiceCallSilenceMs,
			voiceCallMaxUtteranceMs,
			voiceBargeIn,
			voiceMicSensitivity,
			voiceSpeechMode,
			voiceMaxSpokenChars,
			voiceCallCues,
		}).catch(() => undefined);
	}, [
		voiceSttProvider,
		voiceSttLocalModel,
		voiceSttBaseUrl,
		voiceSttApiKey,
		voiceSttModel,
		voiceTtsBaseUrl,
		voiceTtsApiKey,
		voiceTtsModel,
		voiceTtsVoice,
		voiceCallSilenceMs,
		voiceCallMaxUtteranceMs,
		voiceBargeIn,
		voiceMicSensitivity,
		voiceSpeechMode,
		voiceMaxSpokenChars,
		voiceCallCues,
	]);

	const settings: VoiceSettings = {
		voiceSttProvider: s.voiceSttProvider,
		voiceSttLocalModel: s.voiceSttLocalModel,
		voiceSttBaseUrl: s.voiceSttBaseUrl,
		voiceSttApiKey: s.voiceSttApiKey,
		voiceSttModel: s.voiceSttModel,
		voiceTtsProvider: s.voiceTtsProvider,
		voiceTtsBaseUrl: s.voiceTtsBaseUrl,
		voiceTtsApiKey: s.voiceTtsApiKey,
		voiceTtsModel: s.voiceTtsModel,
		voiceTtsVoice: s.voiceTtsVoice,
	};

	async function runTest() {
		setTesting(true);
		setTestStatus({ kind: "idle" });
		try {
			const mic = await createMicRecorder();
			await mic.start();
			// Record ~2.5s for the test.
			await new Promise((r) => setTimeout(r, 2500));
			const blob = await mic.stop();
			const text = await transcribe(blob, settings);
			if (!text.trim()) {
				setTestStatus({ kind: "error", message: "Transcription returned empty text." });
				return;
			}
			const audio = await synthesize(`I heard: ${text}`, settings);
			playAudioBlob(audio);
			setTestStatus({ kind: "ok", message: `Heard: "${text.slice(0, 80)}"` });
		} catch (e) {
			setTestStatus({ kind: "error", message: e instanceof Error ? e.message : String(e) });
		} finally {
			setTesting(false);
		}
	}

	return (
		<section className="space-y-3">
			<p className="rounded-lg border border-pi-border bg-pi-surface-raised px-3.5 py-2.5 text-2xs leading-relaxed text-pi-text-muted shadow-ring">
				Speech-to-text runs locally with pi-voice's transcribe.cpp engine or an OpenAI-compatible{" "}
				<code className="font-mono text-pi-text">/v1/audio/transcriptions</code> endpoint. For TTS, use on-device
				PTTS/Phonon or your own OpenAI-compatible <code className="font-mono text-pi-text">/v1/audio/speech</code>{" "}
				endpoint.
			</p>

			{/* Master enable */}
			<div className="flex items-center justify-between rounded-lg bg-pi-surface-raised px-4 py-3 shadow-ring">
				<div className="pr-4">
					<p className="text-xs font-semibold text-pi-text">Enable voice mode</p>
					<p className="text-2xs text-pi-text-muted">Show the mic button and auto-speak replies.</p>
				</div>
				<Toggle checked={s.voiceEnabled} onChange={s.setVoiceEnabled} />
			</div>

			<SectionCard title="Speech-to-text" icon={<Mic className="h-4 w-4 text-pi-text-muted" />}>
				<div className="space-y-1">
					<span className="text-3xs font-semibold uppercase tracking-wider text-pi-text-faint">Provider</span>
					<div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Speech-to-text provider">
						<button
							type="button"
							role="radio"
							aria-checked={voiceSttProvider === "local"}
							onClick={() => s.setVoiceSttProvider("local")}
							className={`h-8 rounded-md border px-3 text-xs font-medium transition-hover focus-visible:outline-none ${
								voiceSttProvider === "local"
									? "border-pi-accent bg-pi-accent-soft text-pi-accent"
									: "border-pi-border bg-pi-surface text-pi-text-muted hover:text-pi-text"
							}`}
						>
							Local (pi-voice)
						</button>
						<button
							type="button"
							role="radio"
							aria-checked={voiceSttProvider === "custom"}
							onClick={() => s.setVoiceSttProvider("custom")}
							className={`h-8 rounded-md border px-3 text-xs font-medium transition-hover focus-visible:outline-none ${
								voiceSttProvider === "custom"
									? "border-pi-accent bg-pi-accent-soft text-pi-accent"
									: "border-pi-border bg-pi-surface text-pi-text-muted hover:text-pi-text"
							}`}
						>
							Custom endpoint
						</button>
					</div>
				</div>
				{voiceSttProvider === "local" ? (
					<LocalSttModelPicker value={s.voiceSttLocalModel} onChange={s.setVoiceSttLocalModel} />
				) : (
					<>
						<LabeledInput
							label="Base URL"
							value={s.voiceSttBaseUrl}
							onChange={s.setVoiceSttBaseUrl}
							placeholder="https://api.openai.com/v1"
							mono
							hint="Base URL; /v1 is appended automatically if missing."
						/>
						<LabeledInput
							label="API key"
							value={s.voiceSttApiKey}
							onChange={s.setVoiceSttApiKey}
							placeholder="sk-... (leave blank for keyless local servers)"
							type="password"
						/>
						<CatalogSelect
							label="Model"
							value={s.voiceSttModel}
							onChange={s.setVoiceSttModel}
							baseUrl={s.voiceSttBaseUrl}
							apiKey={s.voiceSttApiKey}
							route="models"
							placeholder="whisper-1"
						/>
					</>
				)}
			</SectionCard>

			<SectionCard title="Text-to-speech" icon={<Volume2 className="h-4 w-4 text-pi-text-muted" />}>
				<div className="space-y-1">
					<span className="text-3xs font-semibold uppercase tracking-wider text-pi-text-faint">Provider</span>
					<div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Text-to-speech provider">
						<button
							type="button"
							role="radio"
							aria-checked={voiceTtsProvider === "local"}
							onClick={() => {
								s.setVoiceTtsProvider("local");
								if (s.voiceTtsVoice.trim() === "" || s.voiceTtsVoice === "alloy") s.setVoiceTtsVoice("default");
							}}
							className={`h-8 rounded-md border px-3 text-xs font-medium transition-hover focus-visible:outline-none ${
								voiceTtsProvider === "local"
									? "border-pi-accent bg-pi-accent-soft text-pi-accent"
									: "border-pi-border bg-pi-surface text-pi-text-muted hover:text-pi-text"
							}`}
						>
							Local (PTTS)
						</button>
						<button
							type="button"
							role="radio"
							aria-checked={voiceTtsProvider === "custom"}
							onClick={() => s.setVoiceTtsProvider("custom")}
							className={`h-8 rounded-md border px-3 text-xs font-medium transition-hover focus-visible:outline-none ${
								voiceTtsProvider === "custom"
									? "border-pi-accent bg-pi-accent-soft text-pi-accent"
									: "border-pi-border bg-pi-surface text-pi-text-muted hover:text-pi-text"
							}`}
						>
							Custom endpoint
						</button>
					</div>
				</div>
				{voiceTtsProvider === "local" ? (
					<LocalVoicePicker value={s.voiceTtsVoice} onChange={s.setVoiceTtsVoice} />
				) : (
					<>
						<LabeledInput
							label="Base URL"
							value={s.voiceTtsBaseUrl}
							onChange={s.setVoiceTtsBaseUrl}
							placeholder="https://api.openai.com/v1"
							mono
							hint="Base URL; /v1 is appended automatically if missing."
						/>
						<LabeledInput
							label="API key"
							value={s.voiceTtsApiKey}
							onChange={s.setVoiceTtsApiKey}
							placeholder="sk-... (leave blank for keyless local servers)"
							type="password"
						/>
						<div className="grid grid-cols-2 gap-3">
							<CatalogSelect
								label="Model"
								value={s.voiceTtsModel}
								onChange={s.setVoiceTtsModel}
								baseUrl={s.voiceTtsBaseUrl}
								apiKey={s.voiceTtsApiKey}
								route="models"
								placeholder="gpt-4o-mini-tts"
							/>
							<CatalogSelect
								label="Voice"
								value={s.voiceTtsVoice}
								onChange={s.setVoiceTtsVoice}
								baseUrl={s.voiceTtsBaseUrl}
								apiKey={s.voiceTtsApiKey}
								route="voices"
								mono={false}
								placeholder="alloy"
							/>
						</div>
					</>
				)}
			</SectionCard>

			<SectionCard title="Behaviour" icon={<Volume2 className="h-4 w-4 text-pi-text-muted" />}>
				<div className="flex items-center justify-between">
					<div className="pr-4">
						<p className="text-xs font-medium text-pi-text">Auto-send transcribed text</p>
						<p className="text-2xs text-pi-text-muted">Send each transcription as a prompt immediately.</p>
					</div>
					<Toggle checked={s.voiceAutoSubmit} onChange={s.setVoiceAutoSubmit} />
				</div>
				<div className="flex items-center justify-between">
					<div className="pr-4">
						<p className="text-xs font-medium text-pi-text">Auto-speak replies</p>
						<p className="text-2xs text-pi-text-muted">Read assistant responses aloud automatically.</p>
					</div>
					<Toggle checked={s.voiceAutoSpeak} onChange={s.setVoiceAutoSpeak} />
				</div>
				<div className="flex items-center justify-between gap-4">
					<div className="pr-4">
						<p className="text-xs font-medium text-pi-text">Spoken replies</p>
						<p className="text-2xs text-pi-text-muted">
							Concise strips markdown, links, file paths and code before speaking. Verbatim reads the text exactly as written.
						</p>
					</div>
					<select
						value={s.voiceSpeechMode}
						onChange={(e) => s.setVoiceSpeechMode(e.target.value === "verbatim" ? "verbatim" : "concise")}
						className="h-7 shrink-0 rounded-md border border-pi-border bg-pi-surface px-2 text-2xs text-pi-text focus:border-pi-accent focus:outline-none"
						aria-label="Spoken reply style"
					>
						<option value="concise">Concise</option>
						<option value="verbatim">Verbatim</option>
					</select>
				</div>
			</SectionCard>

			<SectionCard title="Call mode" icon={<Phone className="h-4 w-4 text-pi-text-muted" />}>
				<p className="-mt-1 mb-1 text-2xs text-pi-text-muted">
					Hands-free mode: speak, pause, and the app sends and replies aloud automatically.
				</p>
				<VoiceTurnModelPicker />
				<div className="flex items-center justify-between">
					<div className="pr-4">
						<p className="text-xs font-medium text-pi-text">Auto-barge into replies</p>
						<p className="text-2xs text-pi-text-muted">
							Speak over the agent to interrupt. Best with headphones; without them the reply's own sound can trigger it.
						</p>
					</div>
					<Toggle checked={s.voiceBargeIn} onChange={s.setVoiceBargeIn} />
				</div>
				<div className="flex items-center justify-between">
					<div className="pr-4">
						<p className="text-xs font-medium text-pi-text">Status sounds</p>
						<p className="text-2xs text-pi-text-muted">
							Connected, thinking, tool ticks and hang-up cues from the same sound bank as turn-end chimes.
						</p>
					</div>
					<Toggle checked={s.voiceCallCues} onChange={s.setVoiceCallCues} />
				</div>
				<div className="flex items-center justify-between gap-4">
					<div className="pr-4">
						<p className="text-xs font-medium text-pi-text">Mic sensitivity</p>
						<p className="text-2xs text-pi-text-muted">
							Higher opens on quieter speech. Calibrated against the room's noise floor when a call starts.
						</p>
					</div>
					<div className="flex shrink-0 items-center gap-2">
						<input
							type="range"
							min={0}
							max={1}
							step={0.05}
							value={s.voiceMicSensitivity}
							onChange={(event) => s.setVoiceMicSensitivity(Number(event.target.value))}
							aria-label="Mic sensitivity"
							className="w-24 accent-pi-accent"
						/>
						<span className="w-8 text-right font-mono text-2xs text-pi-text-muted">
							{Math.round(s.voiceMicSensitivity * 100)}%
						</span>
					</div>
				</div>
				<div className="grid grid-cols-3 gap-3">
					<LabeledInput
						label="Silence (ms)"
						value={String(s.voiceCallSilenceMs)}
						onChange={(v) => {
							const n = Number.parseInt(v, 10);
							if (!Number.isNaN(n) && n >= 300 && n <= 5000) s.setVoiceCallSilenceMs(n);
						}}
						mono
						hint="Quiet before sending (300–5000)."
					/>
					<LabeledInput
						label="Max utterance (s)"
						value={String(Math.round(s.voiceCallMaxUtteranceMs / 1000))}
						onChange={(v) => {
							const n = Number.parseInt(v, 10);
							if (!Number.isNaN(n) && n >= 3 && n <= 120) s.setVoiceCallMaxUtteranceMs(n * 1000);
						}}
						mono
						hint="Hard cap (3–120s)."
					/>
					<LabeledInput
						label="Spoken limit (chars)"
						value={String(s.voiceMaxSpokenChars)}
						onChange={(v) => {
							const n = Number.parseInt(v, 10);
							if (!Number.isNaN(n) && n >= 0) s.setVoiceMaxSpokenChars(n);
						}}
						mono
						hint="0 replies fully."
					/>
				</div>
			</SectionCard>

			<div className="space-y-2">
				<Button
					variant="primary"
					size="md"
					icon={testing ? Loader2 : Mic}
					loading={testing}
					onClick={() => void runTest()}
					disabled={
						testing ||
						(s.voiceSttProvider === "custom" && !s.voiceSttBaseUrl) ||
						(s.voiceTtsProvider === "custom" && !s.voiceTtsBaseUrl)
					}
				>
					{testing ? "Listening…" : "Test voice (2.5s)"}
				</Button>
				{testStatus.kind === "ok" && (
					<p className="flex items-start gap-1.5 text-2xs text-pi-success">
						<Check className="mt-0.5 h-3.5 w-3.5 shrink-0" />
						<span>{testStatus.message}</span>
					</p>
				)}
				{testStatus.kind === "error" && (
					<p className="flex items-start gap-1.5 text-2xs text-pi-error">
						<AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
						<span className="break-all">{testStatus.message}</span>
					</p>
				)}
			</div>
		</section>
	);
}