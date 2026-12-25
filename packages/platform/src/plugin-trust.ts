// Plugin signing and trust (Phase 6 ecosystem slice): a plugin folder's `plugin.sig.json` signs a content manifest of
// its package.json and facet files with an Ed25519 key; `plugin-trust.json` lists trusted public keys by key id. The
// verifier checks both the file hashes and the signature against the trusted key. No keys are bundled: the owner
// decides which keys to trust.

import { createHash, createPrivateKey, createPublicKey, sign as cryptoSign, verify as cryptoVerify } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";

export type PluginSignature = {
	readonly version: 1;
	readonly algorithm: "ed25519";
	readonly keyId: string;
	readonly files: Readonly<Record<string, string>>;
	readonly digest: string;
	readonly signature: string;
};

export type PluginTrustFile = {
	readonly version: 1;
	readonly keys: readonly { readonly keyId: string; readonly publicKey: string; readonly note?: string }[];
};

export type PluginVerifyResult = {
	readonly trusted: boolean;
	readonly keyId?: string;
	readonly reason?: string;
};

function canonicalJson(value: unknown): string {
	if (value === null || typeof value !== "object") return JSON.stringify(value);
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
	const record = value as Record<string, unknown>;
	return `{${Object.keys(record)
		.sort()
		.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
		.join(",")}}`;
}

function sha256(text: string | Buffer): string {
	return createHash("sha256").update(text).digest("hex");
}

async function pluginFiles(dir: string): Promise<string[]> {
	const root = resolve(dir);
	const found: string[] = [];
	const walk = async (current: string): Promise<void> => {
		const entries = await readdir(current, { withFileTypes: true });
		for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
			if (entry.name === "node_modules" || entry.name === ".git" || entry.name === "plugin.sig.json") continue;
			const path = join(current, entry.name);
			if (entry.isDirectory()) await walk(path);
			else if (entry.isFile()) found.push(relative(root, path).replaceAll("\\", "/"));
		}
	};
	await walk(root);
	return found.sort();
}

async function manifestOf(dir: string): Promise<{ files: Record<string, string>; digest: string }> {
	const files: Record<string, string> = {};
	for (const file of await pluginFiles(dir)) {
		files[file] = sha256(await readFile(join(dir, file)));
	}
	return { files, digest: sha256(canonicalJson(files)) };
}

/** Signs a plugin folder and writes `plugin.sig.json`. `privateKey` is a PEM (PKCS#8 or SEC1) Ed25519 key. */
export async function signPluginFolder(dir: string, privateKeyPem: string, keyId: string): Promise<PluginSignature> {
	if (keyId.trim() === "") throw new Error("keyId must not be empty");
	const { files, digest } = await manifestOf(dir);
	const signature = cryptoSign(null, Buffer.from(digest, "utf8"), createPrivateKey(privateKeyPem)).toString("base64");
	const result: PluginSignature = {
		version: 1,
		algorithm: "ed25519",
		keyId: keyId.trim(),
		files,
		digest,
		signature,
	};
	await writeFile(join(dir, "plugin.sig.json"), `${JSON.stringify(result, null, 2)}\n`, { mode: 0o644 });
	return result;
}

export function publicKeyPemOf(privateKeyPem: string): string {
	return createPublicKey(createPrivateKey(privateKeyPem)).export({ type: "spki", format: "pem" }).toString();
}

/** Verifies a plugin folder's signature and files against the trusted keys given. */
export async function verifyPluginFolder(dir: string, keys: PluginTrustFile["keys"]): Promise<PluginVerifyResult> {
	let signature: PluginSignature;
	try {
		const parsed: unknown = JSON.parse(await readFile(join(dir, "plugin.sig.json"), "utf8"));
		if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
			return { trusted: false, reason: "plugin.sig.json must be an object" };
		}
		signature = parsed as PluginSignature;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT")
			return { trusted: false, reason: "unsigned plugin (no plugin.sig.json)" };
		return {
			trusted: false,
			reason: `unreadable signature: ${error instanceof Error ? error.message : String(error)}`,
		};
	}
	if (signature.version !== 1 || signature.algorithm !== "ed25519" || typeof signature.keyId !== "string") {
		return { trusted: false, reason: "unsupported signature format" };
	}
	const key = keys.find((entry) => entry.keyId === signature.keyId);
	if (key === undefined)
		return { trusted: false, keyId: signature.keyId, reason: `key "${signature.keyId}" is not trusted` };
	const current = await manifestOf(dir);
	if (current.digest !== signature.digest || canonicalJson(current.files) !== canonicalJson(signature.files)) {
		return { trusted: false, keyId: signature.keyId, reason: "plugin files changed after signing" };
	}
	let valid = false;
	try {
		valid = cryptoVerify(
			null,
			Buffer.from(signature.digest, "utf8"),
			createPublicKey(key.publicKey),
			Buffer.from(signature.signature, "base64"),
		);
	} catch (error) {
		return {
			trusted: false,
			keyId: signature.keyId,
			reason: `invalid public key: ${error instanceof Error ? error.message : String(error)}`,
		};
	}
	return valid
		? { trusted: true, keyId: signature.keyId }
		: { trusted: false, keyId: signature.keyId, reason: "signature does not match" };
}

/** Loads `plugin-trust.json` from `configDir`; a missing file trusts no keys. */
export async function loadPluginTrust(configDir: string): Promise<PluginTrustFile["keys"]> {
	try {
		const parsed: unknown = JSON.parse(await readFile(join(configDir, "plugin-trust.json"), "utf8"));
		if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
			const keys = (parsed as { readonly keys?: unknown }).keys;
			if (Array.isArray(keys)) {
				return keys.filter(
					(entry): entry is { keyId: string; publicKey: string } =>
						entry !== null &&
						typeof entry === "object" &&
						typeof (entry as { keyId?: unknown }).keyId === "string" &&
						typeof (entry as { publicKey?: unknown }).publicKey === "string",
				);
			}
		}
	} catch {
		// missing or corrupt trust file means no trusted keys
	}
	return [];
}
