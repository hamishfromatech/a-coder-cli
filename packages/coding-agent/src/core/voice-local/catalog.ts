// Local STT model catalog, adapted from @earendil-works/pi-voice 0.2.0
// (MIT, Earendil Works). The catalog pins model revisions, file sizes and
// checksums so local speech-to-text downloads are verifiable and reproducible.

import catalog from "./catalog.json" with { type: "json" };

export type LocalSttModelCapabilities = {
	readonly streaming: boolean;
	readonly translate: boolean;
	readonly languageDetection: boolean;
};

export type LocalSttModel = {
	readonly id: string;
	readonly name: string;
	readonly description: string;
	readonly repository: string;
	readonly revision: string;
	readonly license: string;
	readonly family: string;
	readonly parameters: string | null;
	readonly languages: readonly string[];
	readonly capabilities: LocalSttModelCapabilities;
	readonly quant: string;
	readonly filename: string;
	readonly size: number;
	readonly sha256: string;
};

export const LOCAL_STT_MODELS: readonly LocalSttModel[] = catalog.models as readonly LocalSttModel[];
export const DEFAULT_LOCAL_STT_MODEL_ID = "parakeet-unified-en-0.6b";

export function getLocalSttModel(id: string): LocalSttModel | undefined {
	return LOCAL_STT_MODELS.find((model) => model.id === id);
}

export function formatModelSize(bytes: number): string {
	if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(bytes >= 10 * 1024 ** 3 ? 0 : 1)} GiB`;
	return `${Math.round(bytes / (1024 * 1024))} MiB`;
}
