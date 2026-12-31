// Local speech-to-text using the transcribe.cpp bindings from Pi Voice, with
// ffmpeg decoding recorded webm/opus/wav audio into 16 kHz mono float32 PCM.

import { spawn } from "node:child_process";
import { accessSync, constants, existsSync } from "node:fs";
import type { TranscribeModel } from "transcribe-cpp";

// `transcribe-cpp` is a native addon: it loads when a model is first needed, not at import. A compiled binary (Bun
// `--compile`) can hold this module, but loads a native addon only from disk beside the executable; importing the
// bindings eagerly would make every importer of this module (the platform's voice plugin through the engine's
// `voice` export) fail to load where the addon is not installed.
async function transcribeCpp(): Promise<typeof import("transcribe-cpp")> {
	return import("transcribe-cpp");
}

export interface LocalSttTranscribeOptions {
	readonly language?: string;
	readonly signal?: AbortSignal;
}

function executable(path: string): boolean {
	try {
		accessSync(path, process.platform === "win32" ? constants.F_OK : constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

/** Locate ffmpeg for decoding browser recordings; desktop apps often need the Homebrew path. */
export function findFfmpegPath(env: Readonly<Record<string, string | undefined>> = process.env): string {
	for (const candidate of [env.A_CODER_FFMPEG_PATH, env.PI_VOICE_FFMPEG_PATH, env.FFMPEG_PATH]) {
		const trimmed = candidate?.trim();
		if (trimmed && executable(trimmed)) return trimmed;
	}
	const common =
		process.platform === "win32"
			? ["C:\\ffmpeg\\bin\\ffmpeg.exe", "C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe"]
			: process.platform === "darwin"
				? ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/usr/bin/ffmpeg"]
				: ["/usr/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/snap/bin/ffmpeg"];
	for (const candidate of common) {
		if (executable(candidate)) return candidate;
	}
	return process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
}

/** Decode a recorded audio blob (base64) to 16 kHz mono float32 samples. */
export function decodeAudioToPcm16k(
	audioBase64: string,
	options: { readonly mimeType?: string; readonly signal?: AbortSignal; readonly ffmpegPath?: string } = {},
): Promise<Float32Array> {
	const bytes = Buffer.from(audioBase64.trim(), "base64");
	if (bytes.length === 0) return Promise.reject(new Error("Audio recording is empty."));
	const ffmpeg = options.ffmpegPath ?? findFfmpegPath();
	if (ffmpeg.includes("/") || ffmpeg.includes("\\")) {
		if (!existsSync(ffmpeg)) {
			return Promise.reject(
				new Error(
					"Local speech-to-text needs ffmpeg. Install it (for example `brew install ffmpeg`) or set A_CODER_FFMPEG_PATH.",
				),
			);
		}
	}
	return new Promise((resolve, reject) => {
		const child = spawn(
			ffmpeg,
			["-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-f", "f32le", "-ac", "1", "-ar", "16000", "pipe:1"],
			{ stdio: ["pipe", "pipe", "pipe"] },
		);
		const stdout: Buffer[] = [];
		let stderr = "";
		let settled = false;
		const finish = (error: Error | undefined, pcm?: Float32Array) => {
			if (settled) return;
			settled = true;
			options.signal?.removeEventListener("abort", onAbort);
			if (error) reject(error);
			else resolve(pcm ?? new Float32Array());
		};
		const onAbort = () => {
			child.kill("SIGKILL");
			const reason = options.signal?.reason;
			finish(reason instanceof Error ? reason : new Error("Audio decoding cancelled."));
		};
		options.signal?.addEventListener("abort", onAbort, { once: true });
		child.once("error", (error) => {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") {
				finish(
					new Error(
						"Local speech-to-text needs ffmpeg. Install it (for example `brew install ffmpeg`) or set A_CODER_FFMPEG_PATH.",
					),
				);
				return;
			}
			finish(new Error(`Could not decode audio: ${error.message}`));
		});
		child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
		child.stderr.on("data", (chunk: Buffer) => {
			stderr = (stderr + chunk.toString("utf8")).slice(-4096);
		});
		child.once("close", (code) => {
			if (settled) return;
			if (code !== 0) {
				finish(
					new Error(
						`Could not decode audio${stderr.trim() === "" ? "" : `: ${stderr.trim().split(/\r?\n/).slice(-1)[0]}`}`,
					),
				);
				return;
			}
			const buffer = Buffer.concat(stdout);
			if (buffer.length < 4) {
				finish(new Error("No audio could be decoded from the recording."));
				return;
			}
			const samples = Math.floor(buffer.length / 4);
			const pcm = new Float32Array(samples);
			for (let index = 0; index < samples; index++) pcm[index] = buffer.readFloatLE(index * 4);
			finish(undefined, pcm);
		});
		child.stdin.on("error", () => {
			// ffmpeg may close stdin early on a bad recording; the close handler reports it.
		});
		child.stdin.end(bytes);
	});
}

let quietLoggingInstalled = false;

async function installQuietLogging(): Promise<void> {
	if (quietLoggingInstalled) return;
	quietLoggingInstalled = true;
	const { setLogHandler } = await transcribeCpp();
	setLogHandler((level, message) => {
		if (level >= 3) console.error(`[local-stt] ${message}`);
	});
}

/** Reusable transcribe.cpp model wrapper; calls are serialized because the native model is single-lane. */
export class LocalSttEngine {
	private model: TranscribeModel | undefined;
	private loadedPath: string | undefined;
	private loading: Promise<TranscribeModel> | undefined;
	private queue: Promise<void> = Promise.resolve();
	private disposed = false;

	constructor() {
		// The native bindings (and their quiet logging) load with the first model.
	}

	private async load(modelPath: string): Promise<TranscribeModel> {
		if (this.disposed) throw new Error("Local speech-to-text engine has been disposed.");
		if (this.model !== undefined && this.loadedPath === modelPath) return this.model;
		if (this.model !== undefined) {
			this.model.dispose();
			this.model = undefined;
			this.loadedPath = undefined;
		}
		if (this.loading === undefined) {
			this.loading = (async () => {
				await installQuietLogging();
				const { TranscribeModel } = await transcribeCpp();
				return TranscribeModel.load(modelPath);
			})()
				.then((model) => {
					if (this.disposed) {
						model.dispose();
						throw new Error("Local speech-to-text engine has been disposed.");
					}
					this.model = model;
					this.loadedPath = modelPath;
					return model;
				})
				.finally(() => {
					this.loading = undefined;
				});
		}
		return await this.loading;
	}

	async transcribe(modelPath: string, pcm: Float32Array, options: LocalSttTranscribeOptions = {}): Promise<string> {
		if (pcm.length === 0) throw new Error("No audio samples were provided.");
		const run = async (): Promise<string> => {
			if (options.signal?.aborted) {
				const reason = options.signal.reason;
				throw reason instanceof Error ? reason : new Error("Transcription cancelled.");
			}
			const model = await this.load(modelPath);
			const result = await model.transcribe(pcm, {
				timestamps: "none",
				...(options.signal === undefined ? {} : { signal: options.signal }),
				...(options.language === undefined || options.language === "" || options.language === "auto"
					? {}
					: { language: options.language }),
			});
			return result.text.trim();
		};
		const result = this.queue.then(run, run);
		this.queue = result.then(
			() => undefined,
			() => undefined,
		);
		return await result;
	}

	async dispose(): Promise<void> {
		this.disposed = true;
		await this.loading?.catch(() => undefined);
		this.model?.dispose();
		this.model = undefined;
		this.loadedPath = undefined;
	}
}
