/**
 * Credential bridge for decision models.
 *
 * The decisions layer defaults to an in-memory credential store, so a provider
 * whose key lives in `auth.json` (the CLI's sign-in store) fails with 401 while
 * the same provider works for chat. This adapter exposes the session's
 * AuthStorage with the `CredentialStore` shape the decisions models expect.
 * OAuth credentials are deliberately not bridged: System One endpoints take an
 * API key, and handing a refresh token to one would be a surprise.
 */

import type { AuthOperationOptions, Credential, CredentialInfo, CredentialStore } from "@earendil-works/pi-ai";
import type { AuthStorage } from "./auth-storage.ts";

export class AuthStorageCredentialStore implements CredentialStore {
	private readonly storage: AuthStorage;

	constructor(storage: AuthStorage) {
		this.storage = storage;
	}

	async read(providerId: string, options?: AuthOperationOptions): Promise<Credential | undefined> {
		options?.signal?.throwIfAborted();
		const entry = this.storage.get(providerId);
		if (!entry || entry.type !== "api_key") return undefined;
		return { type: "api_key", ...(entry.key ? { key: entry.key } : {}), ...(entry.env ? { env: entry.env } : {}) };
	}

	async list(options?: AuthOperationOptions): Promise<readonly CredentialInfo[]> {
		options?.signal?.throwIfAborted();
		const entries: CredentialInfo[] = [];
		for (const providerId of this.storage.list()) {
			const entry = this.storage.get(providerId);
			if (entry) entries.push({ providerId, type: entry.type });
		}
		return entries;
	}

	async modify(): Promise<Credential | undefined> {
		throw new Error("Decision credentials are read-only; sign in through the CLI auth flow instead.");
	}

	async delete(): Promise<void> {
		throw new Error("Decision credentials are read-only; sign out through the CLI auth flow instead.");
	}
}
