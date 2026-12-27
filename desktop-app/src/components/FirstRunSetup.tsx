/**
 * First-run onboarding: a simulated chat with A-Coder Desktop that asks one
 * question at a time (model provider/model, voice, then the user's work and
 * links). It browses supplied links with the desktop browser, proposes setup
 * cards, applies the selected extensions and installs a tailored profile
 * Claude plugin, then hands off to the guided tour.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { Api, Model } from "@earendil-works/pi-ai";
import {
	ArrowUp,
	CalendarClock,
	Check,
	CheckCircle2,
	Code2,
	EyeOff,
	FileText,
	Globe,
	LayoutGrid,
	Loader2,
	Mic,
	Sparkles,
	Square,
	Users,
} from "lucide-react";
import { markFirstRunSetupComplete } from "../lib/onboarding";
import { browseProfileLinks, type BrowseProgressStatus } from "../lib/onboarding-browse";
import {
	buildOnboardingSuggestions,
	extractProfileUrls,
	type OnboardingProfileInput,
	type OnboardingSuggestion,
	type SuggestionCategory,
} from "../lib/onboarding-plan";
import {
	applyOnboardingSetup,
	type OnboardingSetupResult,
	type SetupProgressItem,
} from "../lib/onboarding-setup";
import { platformRequest } from "../lib/platform-server";
import * as rpc from "../lib/rpc";
import { createMicRecorder, transcribe, type MicRecorder, type VoiceSettings } from "../lib/voice";
import { useSessionStore } from "../stores/session-store";
import { useSettingsStore } from "../stores/settings-store";
import { Button } from "./ui/Button";

type Phase =
	| "boot"
	| "no-model"
	| "provider"
	| "model"
	| "voice"
	| "profile"
	| "browsing"
	| "suggestions"
	| "setup"
	| "done";

type VoicePreference = "local" | "custom" | "skip";

interface Message {
	readonly id: number;
	readonly role: "assistant" | "user";
	readonly text: string;
}

interface ChoiceOption {
	readonly id: string;
	readonly label: string;
	readonly description?: string;
	readonly status?: "ok" | "error" | "loading";
	readonly action: () => void;
}

interface BrowseItem {
	readonly url: string;
	readonly status: BrowseProgressStatus;
	readonly detail?: string;
}

interface ProviderGroup {
	readonly id: string;
	readonly models: readonly Model<Api>[];
}

const CATEGORY_ICONS: Record<SuggestionCategory, typeof Sparkles> = {
	workspace: LayoutGrid,
	automation: CalendarClock,
	content: FileText,
	development: Code2,
	communication: Users,
	research: Globe,
	focus: EyeOff,
};

function optionLetter(index: number): string {
	return index < 26 ? String.fromCharCode(65 + index) : "•";
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function voiceSettingsFromStore(): VoiceSettings {
	const store = useSettingsStore.getState();
	return {
		voiceSttProvider: store.voiceSttProvider,
		voiceSttLocalModel: store.voiceSttLocalModel,
		voiceSttBaseUrl: store.voiceSttBaseUrl,
		voiceSttApiKey: store.voiceSttApiKey,
		voiceSttModel: store.voiceSttModel,
		voiceTtsProvider: store.voiceTtsProvider,
		voiceTtsBaseUrl: store.voiceTtsBaseUrl,
		voiceTtsApiKey: store.voiceTtsApiKey,
		voiceTtsModel: store.voiceTtsModel,
		voiceTtsVoice: store.voiceTtsVoice,
	};
}

async function applyVoicePreference(preference: VoicePreference): Promise<void> {
	const settings = useSettingsStore.getState();
	if (preference === "skip") {
		settings.setVoiceEnabled(false);
		return;
	}
	const provider = preference === "local" ? "local" : "custom";
	settings.setVoiceEnabled(true);
	settings.setVoiceSttProvider(provider);
	settings.setVoiceTtsProvider(provider);
	const next = useSettingsStore.getState();
	await platformRequest("PUT", "/api/voice/settings", {
		voiceSttProvider: provider,
		voiceTtsProvider: provider,
		voiceSttLocalModel: next.voiceSttLocalModel,
		voiceSttBaseUrl: next.voiceSttBaseUrl,
		voiceSttApiKey: next.voiceSttApiKey,
		voiceSttModel: next.voiceSttModel,
		voiceTtsBaseUrl: next.voiceTtsBaseUrl,
		voiceTtsApiKey: next.voiceTtsApiKey,
		voiceTtsModel: next.voiceTtsModel,
		voiceTtsVoice: next.voiceTtsVoice,
	}).catch(() => undefined);
}

/** Load the provider/model list for onboarding. The platform server answers
 *  immediately; the legacy engine RPC can still be starting MCP servers, so
 *  race it with a short timeout and fall back to the platform model list. */
async function loadOnboardingModels(): Promise<Model<Api>[]> {
	const platformTask = Promise.race([
		platformRequest<{ readonly models?: Model<Api>[] }>("GET", "/api/office/models")
			.then((response) =>
				response.status >= 200 && response.status < 300 && Array.isArray(response.body?.models)
					? response.body.models
					: [],
			)
			.catch(() => [] as Model<Api>[]),
		sleep(2500).then(() => [] as Model<Api>[]),
	]);
	const rpcTask = Promise.race([
		rpc
			.getAvailableModels()
			.then((result) => result.models ?? [])
			.catch(() => [] as Model<Api>[]),
		sleep(2000).then(() => [] as Model<Api>[]),
	]);
	const [platformModels, rpcModels] = await Promise.all([platformTask, rpcTask]);
	return rpcModels.length > 0 ? rpcModels : platformModels;
}

function AssistantRow({ text, children }: { text?: string; children?: React.ReactNode }) {
	return (
		<div className="flex items-start gap-3">
			<div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-pi-accent text-[11px] font-semibold text-pi-accent-foreground shadow-ring">
				A
			</div>
			<div className="min-w-0 flex-1">
				<div className="font-mono text-4xs uppercase tracking-[0.16em] text-pi-text-faint">
					A-Coder Desktop
				</div>
				{text && (
					<div className="mt-1 whitespace-pre-wrap text-[13px] leading-relaxed text-pi-text">{text}</div>
				)}
				{children}
			</div>
		</div>
	);
}

function TypingRow({ label }: { label: string }) {
	return (
		<AssistantRow>
			<div className="mt-1.5 flex items-center gap-2 text-xs text-pi-text-muted">
				<span className="flex items-center gap-1">
					<span className="h-1.5 w-1.5 animate-pulse rounded-full bg-pi-accent [animation-delay:-200ms]" />
					<span className="h-1.5 w-1.5 animate-pulse rounded-full bg-pi-accent [animation-delay:-100ms]" />
					<span className="h-1.5 w-1.5 animate-pulse rounded-full bg-pi-accent" />
				</span>
				{label}
			</div>
		</AssistantRow>
	);
}

function BrowseProgress({ items }: { items: readonly BrowseItem[] }) {
	if (items.length === 0) return null;
	return (
		<AssistantRow>
			<div className="mt-2 space-y-1.5 rounded-pi-lg bg-pi-surface-raised px-3 py-2 shadow-ring">
				{items.map((item) => (
					<div key={item.url} className="flex items-center gap-2 text-2xs">
						{item.status === "loading" ? (
							<Loader2 className="h-3 w-3 shrink-0 animate-spin text-pi-accent" />
						) : item.status === "done" ? (
							<Check className="h-3 w-3 shrink-0 text-pi-success" />
						) : item.status === "error" ? (
							<span className="h-3 w-3 shrink-0 text-center font-semibold text-pi-warning">!</span>
						) : (
							<span className="h-1.5 w-1.5 shrink-0 rounded-full bg-pi-text-faint" />
						)}
						<span className="min-w-0 truncate font-mono text-pi-text-secondary" title={item.url}>
							{item.url}
						</span>
						<span className="ml-auto max-w-48 shrink-0 truncate text-pi-text-faint">
							{item.detail ?? (item.status === "loading" ? "Reading…" : item.status === "pending" ? "Queued" : "")}
						</span>
					</div>
				))}
			</div>
		</AssistantRow>
	);
}

function SetupProgress({ items }: { items: readonly SetupProgressItem[] }) {
	if (items.length === 0) return null;
	return (
		<AssistantRow>
			<div className="mt-2 space-y-1.5 rounded-pi-lg bg-pi-surface-raised px-3 py-2 shadow-ring">
				{items.map((item) => (
					<div key={item.id} className="flex items-start gap-2 text-2xs">
						{item.status === "running" ? (
							<Loader2 className="mt-0.5 h-3 w-3 shrink-0 animate-spin text-pi-accent" />
						) : item.status === "done" ? (
							<Check className="mt-0.5 h-3 w-3 shrink-0 text-pi-success" />
						) : item.status === "error" ? (
							<span className="mt-0.5 h-3 w-3 shrink-0 text-center font-semibold text-pi-warning">!</span>
						) : (
							<span className="mt-0.5 h-1.5 w-1.5 shrink-0 rounded-full bg-pi-text-faint" />
						)}
						<div className="min-w-0">
							<div className="text-pi-text-secondary">{item.label}</div>
							{item.detail && <div className="text-pi-text-faint">{item.detail}</div>}
						</div>
					</div>
				))}
			</div>
		</AssistantRow>
	);
}

function ChoiceList({
	options,
	busy,
	onPick,
}: {
	options: readonly ChoiceOption[];
	busy: boolean;
	onPick: (option: ChoiceOption) => void;
}) {
	if (options.length === 0) return null;
	return (
		<div className="ml-10 mt-2 space-y-1.5">
			{options.map((option, index) => (
				<button
					key={option.id}
					type="button"
					disabled={busy}
					onClick={() => onPick(option)}
					className="group flex w-full cursor-pointer items-start gap-3 rounded-pi-lg border border-pi-border bg-pi-surface px-3 py-2.5 text-left transition-hover hover:border-pi-border-strong hover:bg-pi-surface-raised disabled:cursor-default disabled:opacity-50 focus-visible:shadow-focus focus-visible:outline-none"
				>
					<kbd className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-pi-sm bg-pi-surface-raised font-mono text-3xs font-semibold text-pi-text-secondary shadow-ring group-hover:bg-pi-surface-overlay">
						{optionLetter(index)}
					</kbd>
					<span className="min-w-0 flex-1">
						<span className="block truncate text-[13px] font-medium text-pi-text">{option.label}</span>
						{option.description && (
							<span className="mt-0.5 block text-2xs leading-relaxed text-pi-text-muted">
								{option.description}
							</span>
						)}
					</span>
				</button>
			))}
			<p className="pl-1 pt-0.5 text-2xs text-pi-text-faint">
				Click a choice or press {options.length > 1 ? "A–" : ""}
				{optionLetter(Math.min(options.length, 26) - 1)} on your keyboard.
			</p>
		</div>
	);
}

export function FirstRunSetup({
	onClose,
	onOpenSettings,
}: {
	onClose: () => void;
	onOpenSettings: () => void;
}) {
	const [messages, setMessages] = useState<Message[]>(() => [
		{
			id: 1,
			role: "assistant",
			text: "Hi — I'm A-Coder Desktop. I'll ask you a few quick questions, one at a time, and set your workspace up around how you work.",
		},
	]);
	const nextMessageId = useRef(2);
	const pushMessage = useCallback((role: "assistant" | "user", text: string) => {
		const id = nextMessageId.current++;
		setMessages((previous) => [...previous, { id, role, text }]);
	}, []);

	const [phase, setPhase] = useState<Phase>("boot");
	const [busy, setBusy] = useState(false);
	const [providers, setProviders] = useState<ProviderGroup[]>([]);
	const [providerId, setProviderId] = useState("");
	const [voicePreference, setVoicePreference] = useState<VoicePreference | null>(null);
	const [profileText, setProfileText] = useState("");
	const [recording, setRecording] = useState(false);
	const [transcribing, setTranscribing] = useState(false);
	const [profileError, setProfileError] = useState<string | null>(null);
	const [browseItems, setBrowseItems] = useState<BrowseItem[]>([]);
	const [suggestions, setSuggestions] = useState<OnboardingSuggestion[]>([]);
	const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
	const [setupItems, setSetupItems] = useState<SetupProgressItem[]>([]);
	const [setupResult, setSetupResult] = useState<OnboardingSetupResult | null>(null);
	const [doneError, setDoneError] = useState<string | null>(null);
	const scrollRef = useRef<HTMLDivElement | null>(null);
	/** Anchor the choice list or suggestion grid so long lists start at the top. */
	const focusRef = useRef<HTMLDivElement | null>(null);
	const recorderRef = useRef<MicRecorder | null>(null);
	const profileRef = useRef<OnboardingProfileInput | null>(null);
	const finishedRef = useRef(false);
	const optionsRef = useRef<ChoiceOption[]>([]);

	const finish = useCallback(() => {
		if (finishedRef.current) return;
		finishedRef.current = true;
		recorderRef.current?.cancel();
		recorderRef.current = null;
		markFirstRunSetupComplete();
		onClose();
	}, [onClose]);

	// ---- boot: load available models --------------------------------------
	useEffect(() => {
		let cancelled = false;
		void (async () => {
			try {
				const availableModels = await loadOnboardingModels();
				if (cancelled) return;
				const grouped = new Map<string, Model<Api>[]>();
				for (const model of availableModels) {
					const list = grouped.get(model.provider) ?? [];
					list.push(model);
					grouped.set(model.provider, list);
				}
				const nextProviders = [...grouped.entries()]
					.map(([id, models]) => ({ id, models }))
					.sort((a, b) => a.id.localeCompare(b.id));
				setProviders(nextProviders);
				if (nextProviders.length === 0) {
					pushMessage(
						"assistant",
						"I don't see any model providers signed in yet. You can add a provider key in Settings, or skip model setup for now.",
					);
					setPhase("no-model");
					return;
				}
				if (nextProviders.length === 1) {
					const only = nextProviders[0]!;
					setProviderId(only.id);
					pushMessage("assistant", `Which model should I use from ${only.id}?`);
					setPhase("model");
					return;
				}
				pushMessage(
					"assistant",
					"First, which model provider should I use? Click a choice or press its letter on the keyboard.",
				);
				setPhase("provider");
			} catch (error) {
				if (cancelled) return;
				pushMessage(
					"assistant",
					`I couldn't load your models: ${errorText(error)}. You can open Settings to fix that, or skip for now.`,
				);
				setPhase("no-model");
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [pushMessage]);

	// Keep the newest exchange in view; when a long choice list or the
	// suggestion grid appears, start it near the top instead of scrolling past
	// most of the options to the bottom of the list.
	useEffect(() => {
		const el = scrollRef.current;
		if (!el) return;
		const anchor = focusRef.current;
		if (anchor) {
			const offset = anchor.getBoundingClientRect().top - el.getBoundingClientRect().top;
			el.scrollTop = Math.max(0, el.scrollTop + offset - 96);
			return;
		}
		el.scrollTop = el.scrollHeight;
	}, [messages, phase, browseItems, setupItems, suggestions]);

	// Clean up an active recording if the component unmounts.
	useEffect(() => {
		return () => {
			recorderRef.current?.cancel();
			recorderRef.current = null;
		};
	}, []);

	// Once setup has finished, hand off to the guided tour automatically.
	useEffect(() => {
		if (phase !== "done") return;
		const timer = window.setTimeout(() => finish(), 2400);
		return () => window.clearTimeout(timer);
	}, [phase, finish]);

	const askVoice = useCallback(() => {
		pushMessage(
			"assistant",
			"Would you like to use on-device voice, or bring your own provider? On-device keeps speech private and needs no keys; bring-your-own uses an OpenAI-compatible endpoint you configure later.",
		);
		setPhase("voice");
	}, [pushMessage]);

	const askProfile = useCallback(() => {
		pushMessage(
			"assistant",
			"Now tell me a little about you: what you do, how you'd like me to help in your day-to-day work, and any website or social profiles you'd like me to look at. You can type below or record a voice note.",
		);
		setPhase("profile");
	}, [pushMessage]);

	const chooseProvider = useCallback(
		(provider: ProviderGroup) => {
			if (busy) return;
			pushMessage("user", provider.id);
			setProviderId(provider.id);
			pushMessage("assistant", `Which model should I use from ${provider.id}?`);
			setPhase("model");
		},
		[busy, pushMessage],
	);

	const chooseModel = useCallback(
		async (model: Model<Api>) => {
			if (busy) return;
			pushMessage("user", model.name || model.id);
			setBusy(true);
			try {
				const apply = rpc
					.sendCommand({
						type: "set_model",
						provider: model.provider,
						modelId: model.id,
					})
					.catch(() => undefined);
				// Don't let a still-starting legacy engine block onboarding; the command
				// stays in flight if it is queued and the UI keeps the selection.
				await Promise.race([apply, sleep(1500)]);
				useSessionStore.getState().setModel(model as never);
				pushMessage("assistant", `Using ${model.name || model.id} (${model.provider}).`);
				askVoice();
			} finally {
				setBusy(false);
			}
		},
		[askVoice, busy, pushMessage],
	);

	const chooseVoice = useCallback(
		async (preference: VoicePreference) => {
			if (busy) return;
			const label =
				preference === "local"
					? "On-device voice"
					: preference === "custom"
						? "Bring my own voice provider"
						: "Skip voice for now";
			pushMessage("user", label);
			setVoicePreference(preference);
			setBusy(true);
			try {
				await applyVoicePreference(preference);
			} catch {
				// Keep going: the preference is also in the local settings store.
			} finally {
				setBusy(false);
			}
			pushMessage(
				"assistant",
				preference === "local"
					? "On-device voice is selected. You can download the speech model and pick a voice in Settings → Voice whenever you're ready."
					: preference === "custom"
						? "Got it — we'll use your own voice provider. You can add the endpoint and keys in Settings → Voice anytime."
						: "No problem — voice stays off for now. You can turn it on later in Settings → Voice.",
			);
			askProfile();
		},
		[askProfile, busy, pushMessage],
	);

	const toggleRecording = async () => {
		if (transcribing) return;
		if (recording) {
			const recorder = recorderRef.current;
			recorderRef.current = null;
			setRecording(false);
			if (!recorder) return;
			setTranscribing(true);
			setProfileError(null);
			try {
				const blob = await recorder.stop();
				const text = await transcribe(blob, voiceSettingsFromStore());
				if (text.trim()) {
					setProfileText((previous) => (previous.trim() ? `${previous.trim()}\n${text.trim()}` : text.trim()));
				} else {
					setProfileError("I couldn't hear anything in that recording — try again or type instead.");
				}
			} catch (error) {
				setProfileError(`Couldn't transcribe that voice note: ${errorText(error)}. Type it instead.`);
			} finally {
				setTranscribing(false);
			}
			return;
		}
		setProfileError(null);
		try {
			const recorder = await createMicRecorder();
			await recorder.start();
			recorderRef.current = recorder;
			setRecording(true);
		} catch (error) {
			setProfileError(`Couldn't start the microphone: ${errorText(error)}`);
		}
	};

	const submitProfile = async (raw: string) => {
		if (busy) return;
		const text = raw.trim();
		if (!text) return;
		pushMessage("user", text);
		setProfileText("");
		setProfileError(null);
		setPhase("browsing");
		setBusy(true);
		const links = extractProfileUrls(text).slice(0, 6);
		const baseProfile: OnboardingProfileInput = {
			text,
			links,
			snapshots: [],
			...(voicePreference ? { voicePreference } : {}),
		};
		profileRef.current = baseProfile;
		setBrowseItems(links.map((url) => ({ url, status: "pending" as const })));
		try {
			let snapshots = baseProfile.snapshots;
			if (links.length > 0) {
				pushMessage(
					"assistant",
					`I'll open ${links.length === 1 ? "that link" : `those ${links.length} links`} in the desktop browser and take a look.`,
				);
				try {
					snapshots = await browseProfileLinks(links, (url, status, detail) => {
						setBrowseItems((previous) =>
							previous.map((item) =>
								item.url === url
									? { ...item, status, ...(detail === undefined ? {} : { detail }) }
									: item,
							),
						);
					});
				} catch (error) {
					snapshots = links.map((url) => ({ url, error: errorText(error) }));
					setBrowseItems((previous) =>
						previous.map((item) => ({ ...item, status: "error", detail: errorText(error) })),
					);
				}
			} else {
				pushMessage("assistant", "No links to browse — I'll work from what you told me.");
				await sleep(350);
			}
			const profile: OnboardingProfileInput = { ...baseProfile, snapshots };
			profileRef.current = profile;
			const readable = snapshots.filter((snapshot) => !snapshot.error).length;
			if (links.length > 0) {
				pushMessage(
					"assistant",
					readable > 0
						? `I went through ${readable} of ${links.length} link${links.length === 1 ? "" : "s"}. Here's what I think I can help with — pick the cards that are relevant to you.`
						: "I couldn't read those pages clearly from here, so I'll work from what you told me. Here's what I think I can help with — pick the cards that are relevant to you.",
				);
			} else {
				pushMessage(
					"assistant",
					"Here's what I think I can help with. Pick the cards that are relevant to you — you can choose as many as you like.",
				);
			}
			const next = buildOnboardingSuggestions(profile);
			setSuggestions(next);
			setSelectedIds(new Set());
			setPhase("suggestions");
		} catch (error) {
			pushMessage("assistant", `I hit a problem while looking that over: ${errorText(error)}. You can still set up with defaults.`);
			const next = buildOnboardingSuggestions(baseProfile);
			setSuggestions(next);
			setPhase("suggestions");
		} finally {
			setBusy(false);
		}
	};

	const toggleSuggestion = (id: string) => {
		setSelectedIds((previous) => {
			const next = new Set(previous);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			return next;
		});
	};

	const toggleAllSuggestions = () => {
		if (selectedIds.size === suggestions.length) {
			setSelectedIds(new Set());
			return;
		}
		setSelectedIds(new Set(suggestions.map((suggestion) => suggestion.id)));
	};

	const startSetup = async () => {
		if (busy) return;
		const selected = suggestions.filter((suggestion) => selectedIds.has(suggestion.id));
		if (selected.length === 0) return;
		setPhase("setup");
		setBusy(true);
		setSetupItems([]);
		setSetupResult(null);
		setDoneError(null);
		pushMessage(
			"assistant",
			"Setting things up now — adjusting your extensions and creating your tailored profile plugin.",
		);
		const profile: OnboardingProfileInput = profileRef.current ?? {
			text: "",
			links: [],
			snapshots: [],
			...(voicePreference ? { voicePreference } : {}),
		};
		try {
			const result = await applyOnboardingSetup({
				profile,
				selected,
				onProgress: (items) => setSetupItems([...items]),
			});
			setSetupResult(result);
			setSetupItems([...result.items]);
			const parts: string[] = [];
			if (result.plugin) parts.push("installed your profile plugin");
			if (result.enabled.length > 0) parts.push(`enabled ${result.enabled.join(", ")}`);
			if (result.disabled.length > 0) parts.push(`hid ${result.disabled.join(", ")}`);
			if (parts.length === 0 && result.errors.length === 0) parts.push("saved your preferences");
			const errorNote =
				result.errors.length > 0
					? ` ${result.errors.length} step${result.errors.length === 1 ? "" : "s"} couldn't complete, but you can change anything in Capabilities.`
					: "";
			pushMessage(
				"assistant",
				parts.length > 0
					? `Done — I ${parts.join(", ")}.${errorNote} Starting your guided tour…`
					: `Setup finished.${errorNote} Starting your guided tour…`,
			);
			setPhase("done");
		} catch (error) {
			setDoneError(errorText(error));
			pushMessage(
				"assistant",
				`Setup hit a problem: ${errorText(error)}. You can change extensions anytime in Capabilities. Starting your guided tour…`,
			);
			setPhase("done");
		} finally {
			setBusy(false);
		}
	};

	// ---- active choices ----------------------------------------------------
	let options: ChoiceOption[] = [];
	if (phase === "provider") {
		options = providers.map((provider) => ({
			id: provider.id,
			label: provider.id,
			description: `${provider.models.length} model${provider.models.length === 1 ? "" : "s"} available`,
			action: () => chooseProvider(provider),
		}));
	} else if (phase === "model") {
		const provider = providers.find((entry) => entry.id === providerId);
		options = (provider?.models ?? []).map((model) => ({
			id: `${model.provider}/${model.id}`,
			label: model.name || model.id,
			description: [
				model.id,
				typeof model.contextWindow === "number" && model.contextWindow > 0
					? `${Math.round(model.contextWindow / 1000)}K context`
					: undefined,
				Array.isArray(model.input) && model.input.includes("image") ? "vision" : undefined,
			]
				.filter((part): part is string => Boolean(part))
				.join(" · "),
			action: () => void chooseModel(model),
		}));
	} else if (phase === "voice") {
		options = [
			{
				id: "local",
				label: "On-device voice",
				description: "Private speech-to-text and text-to-speech on this device — no API keys.",
				action: () => void chooseVoice("local"),
			},
			{
				id: "custom",
				label: "Bring your own provider",
				description: "Use an OpenAI-compatible STT/TTS endpoint; add its keys later in Settings → Voice.",
				action: () => void chooseVoice("custom"),
			},
			{
				id: "skip",
				label: "Skip voice for now",
				description: "Leave voice off; you can enable it later in Settings → Voice.",
				action: () => void chooseVoice("skip"),
			},
		];
	} else if (phase === "no-model") {
		options = [
			{
				id: "settings",
				label: "Open provider settings",
				description: "Add a provider key or sign in, then come back to onboarding.",
				action: onOpenSettings,
			},
			{
				id: "skip",
				label: "Skip model setup for now",
				description: "Continue with the current configuration.",
				action: () => {
					pushMessage("assistant", "No problem — we can pick a model later.");
					askVoice();
				},
			},
		];
	}
	optionsRef.current = options;

	// A–Z keyboard selection for the active choice list.
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || busy) return;
			const target = event.target;
			if (target instanceof HTMLElement) {
				const tag = target.tagName;
				if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable) return;
			}
			if (event.key.length !== 1) return;
			const index = event.key.toUpperCase().charCodeAt(0) - 65;
			const list = optionsRef.current;
			if (index < 0 || index >= list.length) return;
			event.preventDefault();
			list[index]?.action();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [busy]);

	const pickOption = (option: ChoiceOption) => {
		if (busy) return;
		option.action();
	};

	const selectedCount = selectedIds.size;
	const totalSuggestions = suggestions.length;

	return (
		<div
			aria-label="A-Coder Desktop onboarding"
			className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-pi-bg text-pi-text"
		>
			<header className="flex shrink-0 items-center justify-between gap-4 border-b border-pi-border px-5 py-3.5">
				<div className="min-w-0">
					<div className="pi-eyebrow text-pi-text-faint">A-Coder Desktop · Setup</div>
					<h1 className="mt-0.5 truncate text-[17px] font-semibold tracking-tight text-pi-text">
						Let's set things up
					</h1>
				</div>
				<Button variant="ghost" size="xs" onClick={finish}>
					Skip setup
				</Button>
			</header>

			<div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-8">
				<div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
					{messages.map((message) =>
						message.role === "user" ? (
							<div key={message.id} className="flex justify-end">
								<div className="max-w-[82%] whitespace-pre-wrap rounded-xl bg-pi-surface-raised px-3.5 py-2 text-[13px] leading-relaxed text-pi-text shadow-ring">
									{message.text}
								</div>
							</div>
						) : (
							<AssistantRow key={message.id} text={message.text} />
						),
					)}

					{phase === "boot" && <TypingRow label="Loading your models…" />}
					{phase === "browsing" && (
						<>
							<BrowseProgress items={browseItems} />
							<TypingRow label={browseItems.some((item) => item.status === "loading") ? "Reading pages…" : "Thinking through your profile…"} />
						</>
					)}
					{phase === "setup" && <SetupProgress items={setupItems} />}
					{phase === "model" && busy && <TypingRow label="Switching model…" />}

					{options.length > 0 && (
						<div ref={focusRef}>
							<ChoiceList options={options} busy={busy} onPick={pickOption} />
						</div>
					)}

					{phase === "browsing" && browseItems.length === 0 && (
						<TypingRow label="Thinking through your profile…" />
					)}

					{phase === "suggestions" && (
						<div ref={focusRef} className="ml-10 space-y-3">
							<div className="flex flex-wrap items-center justify-between gap-2">
								<div className="text-2xs text-pi-text-muted">
									{selectedCount} of {totalSuggestions} selected
								</div>
								<div className="flex items-center gap-2">
									<Button variant="ghost" size="xs" onClick={toggleAllSuggestions}>
										{selectedCount === totalSuggestions ? "Clear all" : "Select all"}
									</Button>
									<Button variant="ghost" size="xs" onClick={finish}>
										Skip setup
									</Button>
								</div>
							</div>
							<div className="grid gap-2.5 sm:grid-cols-2">
								{suggestions.map((suggestion) => {
									const Icon = CATEGORY_ICONS[suggestion.category];
									const selected = selectedIds.has(suggestion.id);
									return (
										<button
											key={suggestion.id}
											type="button"
											aria-pressed={selected}
											onClick={() => toggleSuggestion(suggestion.id)}
											className={`group flex h-full flex-col rounded-pi-lg border p-3 text-left transition-hover focus-visible:shadow-focus focus-visible:outline-none ${
												selected
													? "border-pi-accent bg-pi-accent-soft shadow-[inset_0_0_0_1px_var(--pi-accent)]"
													: "border-pi-border bg-pi-surface hover:border-pi-border-strong hover:bg-pi-surface-raised"
											}`}
										>
											<div className="flex items-start gap-2.5">
												<span
													className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-pi-md ${
														selected ? "bg-pi-accent text-pi-accent-foreground" : "bg-pi-surface-raised text-pi-text-secondary"
													}`}
												>
													<Icon className="h-3.5 w-3.5" />
												</span>
												<span className="min-w-0 flex-1 text-[13px] font-semibold leading-snug text-pi-text">
													{suggestion.title}
												</span>
												<span
													className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
														selected
															? "border-pi-accent bg-pi-accent text-pi-accent-foreground"
															: "border-pi-border-strong bg-pi-bg"
													}`}
												>
													{selected && <Check className="h-2.5 w-2.5" strokeWidth={3} />}
												</span>
											</div>
											<p className="mt-2 text-2xs leading-relaxed text-pi-text-muted">
												{suggestion.description}
											</p>
											<p className="mt-2.5 font-mono text-4xs uppercase tracking-[0.08em] text-pi-text-faint">
												{suggestion.why}
											</p>
										</button>
									);
								})}
							</div>
							<div className="flex items-center justify-between gap-3 border-t border-pi-border pt-3">
								<span className="text-2xs text-pi-text-faint">
									I'll enable the features you pick and create a profile plugin with your context.
								</span>
								<Button
									variant="primary"
									size="sm"
									disabled={selectedCount === 0 || busy}
									loading={busy}
									onClick={() => void startSetup()}
								>
									Set up {selectedCount > 0 ? `${selectedCount} selected` : "selected"}
								</Button>
							</div>
						</div>
					)}

					{phase === "done" && (
						<div className="ml-10 space-y-3">
							{setupResult && setupResult.items.length > 0 && (
								<div className="rounded-pi-lg border border-pi-border bg-pi-surface-raised px-3.5 py-3 shadow-ring">
									<div className="flex items-center gap-2 text-[13px] font-semibold text-pi-text">
										<CheckCircle2 className="h-4 w-4 text-pi-success" />
										Your setup
									</div>
									<ul className="mt-2 space-y-1 text-2xs text-pi-text-muted">
										{setupResult.plugin && (
											<li>• Installed the profile plugin with your work context.</li>
										)}
										{setupResult.enabled.length > 0 && (
											<li>• Enabled: {setupResult.enabled.join(", ")}.</li>
										)}
										{setupResult.disabled.length > 0 && (
											<li>• Hid: {setupResult.disabled.join(", ")}.</li>
										)}
										{setupResult.errors.length > 0 && (
											<li className="text-pi-warning">
												• {setupResult.errors.length} step{setupResult.errors.length === 1 ? "" : "s"} need attention in Capabilities.
											</li>
										)}
									</ul>
								</div>
							)}
							{doneError && (
								<p className="text-2xs text-pi-warning">Setup issue: {doneError}</p>
							)}
							<div className="flex items-center gap-2">
								<Button variant="primary" size="sm" icon={Sparkles} onClick={finish}>
									Start the guided tour
								</Button>
								<span className="text-2xs text-pi-text-faint">Starting automatically in a moment…</span>
							</div>
						</div>
					)}

					{phase === "profile" && (
						<div className="ml-10 space-y-2">
							{profileError && (
								<div className="rounded-pi-md bg-pi-error-soft px-3 py-2 text-2xs text-pi-error">
									{profileError}
								</div>
							)}
							<div className="rounded-pi-lg border border-pi-border bg-pi-surface p-3 shadow-ring">
								<textarea
									value={profileText}
									onChange={(event) => setProfileText(event.target.value)}
									rows={4}
									placeholder="I run a small design studio… I'd like help writing proposals, keeping client follow-ups on track, and posting to our site and Instagram. Our site is example.com."
									aria-label="Tell A-Coder about you and your work"
									className="w-full resize-y bg-transparent text-[13px] leading-relaxed text-pi-text placeholder:text-pi-text-faint focus:outline-none"
								/>
								<div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-pi-border pt-2.5">
									<div className="flex items-center gap-2">
										<Button
											variant={recording ? "secondary" : "ghost"}
											size="xs"
											icon={recording ? Square : transcribing ? Loader2 : Mic}
											loading={transcribing}
											onClick={() => void toggleRecording()}
										>
											{recording ? "Stop & transcribe" : transcribing ? "Transcribing…" : "Voice note"}
										</Button>
										{recording && (
											<span className="flex items-center gap-1.5 text-2xs text-pi-warning">
												<span className="h-1.5 w-1.5 animate-pulse rounded-full bg-pi-error" />
												Recording…
											</span>
										)}
									</div>
									<div className="flex items-center gap-2">
										<Button
											variant="ghost"
											size="xs"
											onClick={() => {
												void submitProfile("I'd rather fill this in later — set up sensible defaults.");
											}}
										>
											Skip
										</Button>
										<Button
											variant="primary"
											size="xs"
											icon={ArrowUp}
											disabled={!profileText.trim() || busy}
											onClick={() => void submitProfile(profileText)}
										>
											Send
										</Button>
									</div>
								</div>
							</div>
							<p className="pl-1 text-2xs text-pi-text-faint">
								Voice notes are transcribed with your selected speech settings; links are read in the desktop browser.
							</p>
						</div>
					)}
				</div>
			</div>
		</div>
	);
}
