import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	DEFAULT_LOCAL_STT_MODEL_ID,
	downloadLocalSttModel,
	getLocalSttModel,
	isLocalSttModelDownloaded,
	LOCAL_STT_MODELS,
	type LocalSttModel,
	localSttModelPath,
} from "../src/core/voice-local/index.ts";

const dirs: string[] = [];
afterEach(async () => {
	for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe("local STT catalog and model cache", () => {
	it("includes the Parakeet default and the pi-voice catalog metadata", () => {
		expect(LOCAL_STT_MODELS.length).toBeGreaterThan(20);
		const model = getLocalSttModel(DEFAULT_LOCAL_STT_MODEL_ID);
		expect(model).toMatchObject({
			id: "parakeet-unified-en-0.6b",
			family: "parakeet",
			languages: ["en"],
			size: 731357568,
		});
		expect(model?.sha256).toMatch(/^[0-9a-f]{64}$/);
	});

	it("downloads a verified model file, reports progress and reuses the cache", async () => {
		const payload = Buffer.from("tiny local stt model bytes");
		const sha256 = createHash("sha256").update(payload).digest("hex");
		const server = createServer((_request, response) => {
			response.writeHead(200, { "content-length": String(payload.length) });
			response.end(payload);
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		try {
			const port = (server.address() as AddressInfo).port;
			const dir = await mkdtemp(join(tmpdir(), "acoder-stt-model-"));
			dirs.push(dir);
			const model: LocalSttModel = {
				id: "tiny-test-model",
				name: "Tiny",
				description: "test",
				repository: `127.0.0.1:${port}`,
				revision: "main",
				license: "MIT",
				family: "test",
				parameters: null,
				languages: ["en"],
				capabilities: { streaming: false, translate: false, languageDetection: false },
				quant: "q8_0",
				filename: "tiny.gguf",
				size: payload.length,
				sha256,
			};
			const progress: number[] = [];
			const path = await downloadLocalSttModel(model, {
				modelsDir: dir,
				onProgress: (value) => progress.push(value.downloaded),
				fetch: async () =>
					new Response(payload, { status: 200, headers: { "content-length": String(payload.length) } }),
			});
			expect(path).toBe(localSttModelPath(dir, model));
			expect(await readFile(path)).toEqual(payload);
			expect(isLocalSttModelDownloaded(dir, model)).toBe(true);
			expect(progress.at(-1)).toBe(payload.length);

			// Second call uses the verified cache without fetching again.
			let fetched = false;
			const again = await downloadLocalSttModel(model, {
				modelsDir: dir,
				fetch: async () => {
					fetched = true;
					return new Response(payload);
				},
			});
			expect(again).toBe(path);
			expect(fetched).toBe(false);
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});

	it("rejects a file whose checksum does not match the catalog", async () => {
		const dir = await mkdtemp(join(tmpdir(), "acoder-stt-bad-"));
		dirs.push(dir);
		const model: LocalSttModel = {
			id: "bad-model",
			name: "Bad",
			description: "test",
			repository: "example.invalid",
			revision: "main",
			license: "MIT",
			family: "test",
			parameters: null,
			languages: ["en"],
			capabilities: { streaming: false, translate: false, languageDetection: false },
			quant: "q8_0",
			filename: "bad.gguf",
			size: 5,
			sha256: "0".repeat(64),
		};
		await expect(
			downloadLocalSttModel(model, {
				modelsDir: dir,
				fetch: async () => new Response(Buffer.from("wrong"), { status: 200 }),
			}),
		).rejects.toThrow(/verification/);
	});
});
