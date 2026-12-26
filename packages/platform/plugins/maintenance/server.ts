// Backup/restore and the secrets vault. Snapshots copy user data (sessions, workers, plugins and state files) under
// `<dataDir>/backups/snapshots/<id>/`; live SQLite stores (`server/`), caches, logs and the owner credentials are left
// out. Secrets are AES-256-GCM encrypted with a per-data-directory key (`vault.key`, 0600); plaintext never hits disk.

import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AppInfo, defineFacet, type JsonValue } from "@earendil-works/a-coder-platform/v1";
import { Http, type HttpRoute, type HttpResponse } from "@earendil-works/a-coder-platform/v1/server";

type BackupMeta = {
	readonly id: string;
	readonly createdAt: number;
	readonly entries: readonly string[];
	readonly files: number;
	readonly bytes: number;
};

type SecretEntry = { readonly iv: string; readonly tag: string; readonly data: string; readonly updatedAt: number };
type VaultFile = { readonly version: 1; readonly secrets: Record<string, SecretEntry> };

const SKIP_TOP_LEVEL = new Set(["backups", "cache", "logs", "server", "server.json", "owner-token"]);

function bodyObject(value: unknown): Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("expected a JSON object");
	return value as Record<string, unknown>;
}

function statusError(message: string, status: number): Error {
	return Object.assign(new Error(message), { status });
}

function safeId(value: string): string {
	if (!/^[A-Za-z0-9._-]+$/.test(value) || value.includes("..")) throw new Error("invalid backup id");
	return value;
}

function safeSecretName(value: string): string {
	const name = value.trim();
	if (name === "" || name.length > 120 || /[\u0000-\u001f/\\]/.test(name)) {
		throw new Error("secret name must be 1-120 characters without slashes or control characters");
	}
	return name;
}

async function measure(path: string): Promise<{ files: number; bytes: number }> {
	const info = await stat(path);
	if (info.isDirectory()) {
		let files = 0;
		let bytes = 0;
		for (const entry of await readdir(path, { withFileTypes: true })) {
			const measured = await measure(join(path, entry.name)).catch(() => ({ files: 0, bytes: 0 }));
			files += measured.files;
			bytes += measured.bytes;
		}
		return { files, bytes };
	}
	return { files: 1, bytes: info.size };
}

async function readVault(dataDir: string): Promise<VaultFile> {
	try {
		const parsed: unknown = JSON.parse(await readFile(join(dataDir, "secrets.json"), "utf8"));
		if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
			const record = parsed as { readonly secrets?: unknown };
			if (record.secrets !== null && typeof record.secrets === "object" && !Array.isArray(record.secrets)) {
				return { version: 1, secrets: record.secrets as Record<string, SecretEntry> };
			}
		}
	} catch {
		// missing or corrupt vault starts empty
	}
	return { version: 1, secrets: {} };
}

async function writeVault(dataDir: string, vault: VaultFile): Promise<void> {
	const path = join(dataDir, "secrets.json");
	const temp = `${path}.${process.pid}.tmp`;
	await writeFile(temp, `${JSON.stringify(vault, null, 2)}\n`, { mode: 0o600 });
	await rename(temp, path);
}

async function vaultKey(dataDir: string): Promise<Buffer> {
	const path = join(dataDir, "vault.key");
	try {
		const text = (await readFile(path, "utf8")).trim();
		const key = Buffer.from(text, "hex");
		if (key.length === 32) return key;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	const generated = randomBytes(32);
	const temp = `${path}.${process.pid}.tmp`;
	await writeFile(temp, generated.toString("hex"), { mode: 0o600 });
	await rename(temp, path);
	return generated;
}

function route(
	handler: (request: Parameters<HttpRoute>[0], ctx: Parameters<HttpRoute>[1]) => Promise<HttpResponse>,
): HttpRoute {
	return async (request, ctx) => {
		try {
			return await handler(request, ctx);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			const explicit =
				typeof (error as { readonly status?: unknown } | null)?.status === "number"
					? (error as { readonly status: number }).status
					: undefined;
			return { kind: "error", status: explicit ?? (message === "not found" ? 404 : 400), message };
		}
	};
}

export default defineFacet((_host, self) => {
	let queue: Promise<unknown> = Promise.resolve();
	const mutateVault = async <T>(dataDir: string, change: (vault: VaultFile) => T | Promise<T>): Promise<T> => {
		const run = queue.then(async () => {
			const vault = await readVault(dataDir);
			const result = await change(vault);
			await writeVault(dataDir, vault);
			return result;
		});
		queue = run.then(
			() => undefined,
			() => undefined,
		);
		return await run;
	};
	const dataDirOf = async (ctx: Parameters<HttpRoute>[1]): Promise<string> =>
		join((await ctx.get(AppInfo, {})).dataDir.value);

	self.contribute(Http, {
		routes: {
			"GET /api/backup/list": route(async (_request, ctx) => {
				const dataDir = await dataDirOf(ctx);
				const root = join(dataDir, "backups", "snapshots");
				let entries: string[] = [];
				try {
					entries = await readdir(root);
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
				}
				const backups: BackupMeta[] = [];
				for (const id of entries) {
					try {
						const meta = JSON.parse(await readFile(join(root, id, "meta.json"), "utf8")) as BackupMeta;
						backups.push(meta);
					} catch {
						// incomplete snapshot
					}
				}
				backups.sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
				return { kind: "json", value: { backups } as unknown as JsonValue };
			}),
			"POST /api/backup/create": route(async (_request, ctx) => {
				const dataDir = await dataDirOf(ctx);
				const id = `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;
				const snapshot = join(dataDir, "backups", "snapshots", id);
				await mkdir(snapshot, { recursive: true, mode: 0o700 });
				const entries: string[] = [];
				let files = 0;
				let bytes = 0;
				for (const entry of await readdir(dataDir, { withFileTypes: true })) {
					if (SKIP_TOP_LEVEL.has(entry.name)) continue;
					const source = join(dataDir, entry.name);
					const destination = join(snapshot, entry.name);
					await cp(source, destination, { recursive: true, force: true, dereference: false });
					const measured = await measure(destination);
					entries.push(entry.name);
					files += measured.files;
					bytes += measured.bytes;
				}
				const meta: BackupMeta = { id, createdAt: Date.now(), entries, files, bytes };
				await writeFile(join(snapshot, "meta.json"), `${JSON.stringify(meta, null, 2)}\n`, { mode: 0o600 });
				return { kind: "json", value: { backup: meta } as unknown as JsonValue };
			}),
			"POST /api/backup/restore": route(async (request, ctx) => {
				const body = bodyObject(await request.json());
				if (typeof body.id !== "string") throw new Error("backup id is required");
				const id = safeId(body.id);
				const dataDir = await dataDirOf(ctx);
				const snapshot = join(dataDir, "backups", "snapshots", id);
				try {
					await stat(join(snapshot, "meta.json"));
				} catch {
					throw statusError("not found", 404);
				}
				let files = 0;
				for (const entry of await readdir(snapshot, { withFileTypes: true })) {
					if (entry.name === "meta.json") continue;
					await cp(join(snapshot, entry.name), join(dataDir, entry.name), {
						recursive: true,
						force: true,
						dereference: false,
					});
					files += (await measure(join(snapshot, entry.name))).files;
				}
				return { kind: "json", value: { restored: id, files } };
			}),
			"DELETE /api/backup/:id": route(async (request, ctx) => {
				const id = safeId(request.params.id ?? "");
				const dataDir = await dataDirOf(ctx);
				await rm(join(dataDir, "backups", "snapshots", id), { recursive: true, force: true });
				return { kind: "json", value: { deleted: true, id } };
			}),
			"GET /api/secrets": route(async (_request, ctx) => {
				const vault = await readVault(await dataDirOf(ctx));
				const secrets = Object.entries(vault.secrets)
					.map(([name, entry]) => ({ name, updatedAt: entry.updatedAt }))
					.sort((a, b) => a.name.localeCompare(b.name));
				return { kind: "json", value: { secrets } };
			}),
			"GET /api/secrets/:name": route(async (request, ctx) => {
				const name = safeSecretName(request.params.name ?? "");
				const dataDir = await dataDirOf(ctx);
				const vault = await readVault(dataDir);
				const entry = vault.secrets[name];
				if (entry === undefined) throw statusError("not found", 404);
				const key = await vaultKey(dataDir);
				const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(entry.iv, "base64"));
				decipher.setAuthTag(Buffer.from(entry.tag, "base64"));
				const value = Buffer.concat([
					decipher.update(Buffer.from(entry.data, "base64")),
					decipher.final(),
				]).toString("utf8");
				return { kind: "json", value: { name, value, updatedAt: entry.updatedAt } };
			}),
			"PUT /api/secrets/:name": route(async (request, ctx) => {
				const name = safeSecretName(request.params.name ?? "");
				const body = bodyObject(await request.json());
				if (typeof body.value !== "string") throw new Error("value must be a string");
				if (Buffer.byteLength(body.value, "utf8") > 64 * 1024) throw new Error("secret value is too large");
				const dataDir = await dataDirOf(ctx);
				const key = await vaultKey(dataDir);
				const iv = randomBytes(12);
				const cipher = createCipheriv("aes-256-gcm", key, iv);
				const data = Buffer.concat([cipher.update(body.value, "utf8"), cipher.final()]);
				const entry: SecretEntry = {
					iv: iv.toString("base64"),
					tag: cipher.getAuthTag().toString("base64"),
					data: data.toString("base64"),
					updatedAt: Date.now(),
				};
				await mutateVault(dataDir, (vault) => {
					vault.secrets[name] = entry;
				});
				return { kind: "json", value: { name, updatedAt: entry.updatedAt } };
			}),
			"DELETE /api/secrets/:name": route(async (request, ctx) => {
				const name = safeSecretName(request.params.name ?? "");
				const dataDir = await dataDirOf(ctx);
				const existed = await mutateVault(dataDir, (vault) => {
					const found = vault.secrets[name] !== undefined;
					delete vault.secrets[name];
					return found;
				});
				if (!existed) throw statusError("not found", 404);
				return { kind: "json", value: { deleted: true, name } };
			}),
		},
	});
});
