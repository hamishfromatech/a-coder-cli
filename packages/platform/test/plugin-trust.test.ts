import { generateKeyPairSync } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadPluginTrust, publicKeyPemOf, signPluginFolder, verifyPluginFolder } from "../src/plugin-trust.ts";

const dirs: string[] = [];
afterEach(async () => {
	for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function tempPlugin(): Promise<string> {
	const base = await mkdtemp(join(tmpdir(), "acoder-trust-test-"));
	dirs.push(base);
	const dir = join(base, "plugin");
	await mkdir(dir, { recursive: true });
	await writeFile(join(dir, "package.json"), JSON.stringify({ name: "@acoder/signed", version: "1.0.0" }));
	await writeFile(join(dir, "server.ts"), "export default null;\n");
	return dir;
}

describe("plugin signing and trust", () => {
	it("signs a folder, verifies trusted keys and rejects tampering or untrusted keys", async () => {
		const dir = await tempPlugin();
		const pair = generateKeyPairSync("ed25519");
		const privateKey = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
		const publicKey = publicKeyPemOf(privateKey);
		await signPluginFolder(dir, privateKey, "owner-1");
		const keys = [{ keyId: "owner-1", publicKey }];
		expect(await verifyPluginFolder(dir, keys)).toEqual({ trusted: true, keyId: "owner-1" });
		expect(await verifyPluginFolder(dir, [])).toEqual({
			trusted: false,
			keyId: "owner-1",
			reason: 'key "owner-1" is not trusted',
		});
		await writeFile(join(dir, "server.ts"), "export default 'tampered';\n");
		expect(await verifyPluginFolder(dir, keys)).toEqual({
			trusted: false,
			keyId: "owner-1",
			reason: "plugin files changed after signing",
		});
	}, 60_000);

	it("loads trusted keys from plugin-trust.json and treats missing config as no keys", async () => {
		const base = await mkdtemp(join(tmpdir(), "acoder-trust-config-"));
		dirs.push(base);
		expect(await loadPluginTrust(base)).toEqual([]);
		const pair = generateKeyPairSync("ed25519");
		const publicKey = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
		await writeFile(
			join(base, "plugin-trust.json"),
			JSON.stringify({ version: 1, keys: [{ keyId: "k1", publicKey, note: "owner" }] }),
		);
		expect(await loadPluginTrust(base)).toEqual([{ keyId: "k1", publicKey, note: "owner" }]);
	}, 60_000);
});
