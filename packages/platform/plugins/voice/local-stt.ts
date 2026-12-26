// Local speech-to-text through the pi-voice transcription core
// (@earendil-works/pi-voice's transcribe-cpp catalog and models). The platform
// voice facet owns model downloads under `<dataDir>/voice-models/` and decodes
// browser recordings with ffmpeg before passing 16 kHz PCM to transcribe.cpp.

import {
	decodeAudioToPcm16k,
	downloadLocalSttModel,
	getLocalSttModel,
	isLocalSttModelDownloaded,
	LOCAL_STT_MODELS,
	type LocalSttModel,
	type LocalSttModelCapabilities,
	localSttModelPath,
	LocalSttEngine,
} from "@earendil-works/pi-coding-agent/voice";

export interface LocalSttDownloadStatus {
	readonly modelId: string;
	readonly downloaded: boolean;
	readonly downloading: boolean;
	readonly downloadedBytes: number;
	readonly totalBytes: number;
	readonly error?: string;
}

export interface LocalSttModelInfo extends LocalSttDownloadStatus {
	readonly id: string;
	readonly name: string;
	readonly description: string;
	readonly size: number;
	readonly languages: readonly string[];
	readonly capabilities: LocalSttModelCapabilities;
}

type DownloadEntry = {
	downloading: boolean;
	downloadedBytes: number;
	totalBytes: number;
	error?: string;
};

function modelOrThrow(modelId: string): LocalSttModel {
	const model = getLocalSttModel(modelId);
	if (model === undefined) throw new Error(`Unknown local speech-to-text model: ${modelId}`);
	return model;
}

export class LocalSttManager {
	private readonly modelsDir: string;
	private readonly engine = new LocalSttEngine();
	private readonly downloads = new Map<string, DownloadEntry>();

	constructor(modelsDir: string) {
		this.modelsDir = modelsDir;
	}

	status(modelId: string): LocalSttDownloadStatus {
		const model = modelOrThrow(modelId);
		const entry = this.downloads.get(modelId);
		const downloaded = isLocalSttModelDownloaded(this.modelsDir, model);
		return {
			modelId: model.id,
			downloaded,
			downloading: entry?.downloading ?? false,
			downloadedBytes: downloaded ? model.size : Math.min(model.size, entry?.downloadedBytes ?? 0),
			totalBytes: model.size,
			...(entry?.error === undefined ? {} : { error: entry.error }),
		};
	}

	models(): LocalSttModelInfo[] {
		return LOCAL_STT_MODELS.map((model) => ({
			id: model.id,
			name: model.name,
			description: model.description,
			size: model.size,
			languages: model.languages,
			capabilities: model.capabilities,
			...this.status(model.id),
		}));
	}

	startDownload(modelId: string): LocalSttDownloadStatus {
		const model = modelOrThrow(modelId);
		if (isLocalSttModelDownloaded(this.modelsDir, model)) return this.status(modelId);
		const existing = this.downloads.get(modelId);
		if (existing?.downloading === true) return this.status(modelId);
		const entry: DownloadEntry = {
			downloading: true,
			downloadedBytes: 0,
			totalBytes: model.size,
		};
		this.downloads.set(modelId, entry);
		void downloadLocalSttModel(model, {
			modelsDir: this.modelsDir,
			onProgress: (progress) => {
				entry.downloadedBytes = progress.downloaded;
				entry.totalBytes = progress.total;
			},
		})
			.then(() => {
				entry.downloading = false;
				entry.downloadedBytes = model.size;
				entry.error = undefined;
			})
			.catch((error: unknown) => {
				entry.downloading = false;
				entry.error = error instanceof Error ? error.message : String(error);
			});
		return this.status(modelId);
	}

	async transcribe(
		modelId: string,
		audioBase64: string,
		mimeType: string,
		options: { readonly signal?: AbortSignal } = {},
	): Promise<string> {
		const model = modelOrThrow(modelId);
		const entry = this.downloads.get(modelId);
		if (!isLocalSttModelDownloaded(this.modelsDir, model)) {
			if (entry?.downloading === true) {
				throw new Error(`Local speech-to-text model ${model.name} is still downloading.`);
			}
			throw new Error(
				`Local speech-to-text model ${model.name} is not downloaded. Open Settings → Voice and download it first.`,
			);
		}
		const pcm = await decodeAudioToPcm16k(audioBase64, {
			mimeType,
			...(options.signal === undefined ? {} : { signal: options.signal }),
		});
		return await this.engine.transcribe(localSttModelPath(this.modelsDir, model), pcm);
	}

	async dispose(): Promise<void> {
		await this.engine.dispose();
	}
}

const managers = new Map<string, LocalSttManager>();

export function localSttFor(modelsDir: string): LocalSttManager {
	let manager = managers.get(modelsDir);
	if (manager === undefined) {
		manager = new LocalSttManager(modelsDir);
		managers.set(modelsDir, manager);
	}
	return manager;
}
