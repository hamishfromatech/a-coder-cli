// Local speech-to-text primitives adapted from @earendil-works/pi-voice's
// transcribe.cpp engine, exposed as @earendil-works/pi-coding-agent/voice.

export {
	DEFAULT_LOCAL_STT_MODEL_ID,
	formatModelSize,
	getLocalSttModel,
	LOCAL_STT_MODELS,
	type LocalSttModel,
	type LocalSttModelCapabilities,
} from "./catalog.ts";
export {
	type DownloadLocalSttModelOptions,
	downloadLocalSttModel,
	isLocalSttModelDownloaded,
	localSttModelPath,
	type ModelDownloadProgress,
} from "./models.ts";
export {
	decodeAudioToPcm16k,
	findFfmpegPath,
	LocalSttEngine,
	type LocalSttTranscribeOptions,
} from "./transcribe.ts";
