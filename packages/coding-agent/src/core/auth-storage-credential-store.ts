/**
 * Writable `CredentialStore` view over the CLI's `AuthStorage` (auth.json).
 *
 * `AuthStorage` uses a synchronous `get`/`set`/`remove` API; this adapter exposes the async
 * `CredentialStore` shape the model runtime expects, delegating writes through `set`/`remove`.
 * Runtime-only API key overrides (`setRuntimeApiKey`) take precedence over stored credentials,
 * matching `AuthStorage.getApiKey`.
 */

import type { AuthOperationOptions, Credential, CredentialInfo, CredentialStore } from "@earendil-works/pi-ai";
import type { AuthStorage } from "./auth-storage.ts";

function runtimeApiKeyCredential(storage: AuthStorage, providerId: string): Credential | undefined {
	const key = storage.getRuntimeApiKey(providerId);
	return key === undefined ? undefined : ({ type: "api_key", key } as Credential);
}

export class AuthStorageCredentialStore implements CredentialStore {
	private readonly storage: AuthStorage;

	constructor(storage: AuthStorage) {
		this.storage = storage;
	}

	async read(providerId: string, options?: AuthOperationOptions): Promise<Credential | undefined> {
		options?.signal?.throwIfAborted();
		return (
			runtimeApiKeyCredential(this.storage, providerId) ?? (this.storage.get(providerId) as Credential | undefined)
		);
	}

	async list(options?: AuthOperationOptions): Promise<readonly CredentialInfo[]> {
		options?.signal?.throwIfAborted();
		const providerIds = new Set(this.storage.list());
		for (const providerId of this.storage.listRuntimeApiKeys()) providerIds.add(providerId);
		return [...providerIds].map((providerId) => ({
			providerId,
			type:
				runtimeApiKeyCredential(this.storage, providerId)?.type ?? this.storage.get(providerId)?.type ?? "api_key",
		}));
	}

	async modify(
		providerId: string,
		fn: (current: Credential | undefined) => Promise<Credential | undefined>,
		options?: AuthOperationOptions,
	): Promise<Credential | undefined> {
		options?.signal?.throwIfAborted();
		const current =
			runtimeApiKeyCredential(this.storage, providerId) ?? (this.storage.get(providerId) as Credential | undefined);
		const next = await fn(current);
		if (next === undefined) return undefined;
		this.storage.removeRuntimeApiKey(providerId);
		this.storage.set(providerId, next as never);
		return next;
	}

	async delete(providerId: string, options?: AuthOperationOptions): Promise<void> {
		options?.signal?.throwIfAborted();
		this.storage.removeRuntimeApiKey(providerId);
		this.storage.remove(providerId);
	}
}
