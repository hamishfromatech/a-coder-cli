// Resumable, checksum-verified downloads for the local STT catalog. Models
// live under the platform data directory so the platform server owns the cache
// and never depends on the Hugging Face CLI or a specific cache layout.

import { createHash } from "node:crypto";
import { createReadStream, statSync } from "node:fs";
import { mkdir, open, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { LocalSttModel } from "./catalog.ts";

export type ModelDownloadProgress = {
	readonly downloaded: number;
	readonly total: number;
};

export type DownloadLocalSttModelOptions = {
	readonly modelsDir: string;
	readonly signal?: AbortSignal;
	readonly onProgress?: (progress: ModelDownloadProgress) => void;
	/** Overridable for tests; defaults to global fetch. */
	readonly fetch?: typeof fetch;
};

export function localSttModelPath(modelsDir: string, model: LocalSttModel): string {
	return join(modelsDir, model.id, model.filename);
}

function cachedSize(path: string): number {
	try {
		return statSync(path).size;
	} catch {
		return 0;
	}
}

export function isLocalSttModelDownloaded(modelsDir: string, model: LocalSttModel): boolean {
	return cachedSize(localSttModelPath(modelsDir, model)) === model.size;
}

function downloadUrl(model: LocalSttModel): string {
	return `https://huggingface.co/${model.repository}/resolve/${model.revision}/${encodeURIComponent(model.filename)}`;
}

export async function downloadLocalSttModel(
	model: LocalSttModel,
	options: DownloadLocalSttModelOptions,
): Promise<string> {
	const target = localSttModelPath(options.modelsDir, model);
	if (cachedSize(target) === model.size) {
		options.onProgress?.({ downloaded: model.size, total: model.size });
		return target;
	}
	await mkdir(dirname(target), { recursive: true });
	const partial = `${target}.download`;
	let offset = cachedSize(partial);
	if (offset > model.size) {
		await rm(partial, { force: true });
		offset = 0;
	}
	const headers: Record<string, string> = {};
	const token = process.env.HF_TOKEN?.trim();
	if (token) headers.authorization = `Bearer ${token}`;
	if (offset > 0) headers.range = `bytes=${offset}-`;
	const fetchImpl = options.fetch ?? fetch;
	const response = await fetchImpl(downloadUrl(model), {
		headers,
		redirect: "follow",
		...(options.signal === undefined ? {} : { signal: options.signal }),
	});
	let append = false;
	if (response.status === 206 && offset > 0) {
		append = true;
	} else if (!response.ok) {
		throw new Error(`Could not download ${model.name} (HTTP ${response.status}).`);
	}
	if (!append) {
		offset = 0;
		await rm(partial, { force: true });
	}
	const digest = createHash("sha256");
	if (append) {
		for await (const chunk of createReadStream(partial)) digest.update(chunk as Buffer);
	}
	if (response.body === null) throw new Error(`Could not download ${model.name}: empty response.`);
	const file = await open(partial, append ? "a" : "w");
	const reader = response.body.getReader();
	try {
		let lastReport = 0;
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			const chunk = Buffer.from(value);
			await file.write(chunk);
			digest.update(chunk);
			offset += chunk.length;
			const now = Date.now();
			if (now - lastReport >= 100 || offset === model.size) {
				lastReport = now;
				options.onProgress?.({ downloaded: Math.min(offset, model.size), total: model.size });
			}
		}
	} finally {
		reader.releaseLock();
		await file.close();
	}
	const written = await stat(partial).catch(() => undefined);
	if (written === undefined || written.size !== model.size || digest.digest("hex") !== model.sha256) {
		await rm(partial, { force: true });
		throw new Error(`${model.name} download failed verification and was removed.`);
	}
	await rename(partial, target);
	options.onProgress?.({ downloaded: model.size, total: model.size });
	return target;
}
